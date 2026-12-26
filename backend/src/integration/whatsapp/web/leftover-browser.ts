import { execFileSync } from 'node:child_process';
import { readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

/**
 * A backend that was killed or crashed can leave its hidden Chrome running; that Chrome keeps the WhatsApp login folder
 * and the next connection fails with "The browser is already running". Before connecting, such a leftover is closed.
 *
 * Only a leftover: the browser Chrome's own lock in this login folder names, started on this machine, whose command
 * line really is on this folder, and that no running backend owns (the owner file, else its parent process). The
 * browser of another backend that is still running is never touched. Nothing else (a person's own Chrome) can match.
 */

/** Which backend process has the login folder now (written when it connects) */
export const OWNER_FILE = 'owner.pid';
const LOCKS = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

export type Leftover = 'none' | 'cleared' | 'closed' | 'in_use';

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/** The parent and the command line of a process, or null when it can't be read */
const processInfo = (pid: number): { ppid: number; command: string } | null => {
  try {
    const out = execFileSync('ps', ['-ww', '-o', 'ppid=', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const m = /^(\d+)\s+([\s\S]*)$/.exec(out);
    return m ? { ppid: Number(m[1]), command: m[2] } : null;
  } catch {
    return null;
  }
};

const isNode = (pid: number): boolean => alive(pid) && /(^|\/)node(\s|$)/.test(processInfo(pid)?.command ?? '');

export const writeOwner = (sessionDir: string): void => writeFileSync(join(sessionDir, OWNER_FILE), String(process.pid), { mode: 0o600 });

export const closeLeftoverBrowser = async (sessionDir: string, profileDir: string, waitMs = 5000): Promise<Leftover> => {
  // Chrome's lock is a link whose target reads "<machine>-<pid>"
  let lock: string;
  try { lock = readlinkSync(join(profileDir, 'SingletonLock')); } catch { return 'none'; }
  const dash = lock.lastIndexOf('-');
  const host = lock.slice(0, dash);
  const pid = Number(lock.slice(dash + 1));
  if (!Number.isInteger(pid) || pid <= 1 || host !== hostname()) return 'none';
  const clearLocks = () => LOCKS.forEach((f) => rmSync(join(profileDir, f), { force: true }));

  if (!alive(pid)) { clearLocks(); return 'cleared'; }
  const browser = processInfo(pid);
  // The number now belongs to something else (or can't be read): not ours to close
  if (!browser || !browser.command.includes(profileDir)) return 'none';

  let owner = 0;
  try { owner = Number(readFileSync(join(sessionDir, OWNER_FILE), 'utf8').trim()); } catch { /* no owner kept */ }
  // Another backend that is running has it (also this one's own browser: it is not a leftover)
  if (browser.ppid === process.pid || (owner && owner !== process.pid && isNode(owner)) || (browser.ppid > 1 && browser.ppid !== process.pid && isNode(browser.ppid))) return 'in_use';

  const signal = (s: NodeJS.Signals) => { try { process.kill(pid, s); } catch { /* gone meanwhile */ } };
  const gone = async (ms: number) => {
    for (let waited = 0; waited < ms && alive(pid); waited += 100) await new Promise((r) => setTimeout(r, 100));
    return !alive(pid);
  };
  signal('SIGTERM');
  if (!(await gone(waitMs))) { signal('SIGKILL'); await gone(waitMs); }
  if (alive(pid)) return 'in_use';
  clearLocks();
  return 'closed';
};
