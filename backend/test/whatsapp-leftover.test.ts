/**
 * The leftover browser (src/integration/whatsapp/web/leftover-browser): a hidden Chrome a killed backend left on the
 * login folder is closed; a running backend's browser, someone else's process and another machine's lock are not.
 * A small node process with the folder on its command line stands in for Chrome.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { closeLeftoverBrowser, OWNER_FILE } from '../src/integration/whatsapp/web/leftover-browser';

const started: number[] = [];
afterEach(() => { for (const pid of started.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } } });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const folders = () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-left-'));
  const profile = join(dir, 'session-client-one');
  mkdirSync(profile);
  return { dir, profile };
};
const lock = (profile: string, pid: number, host = hostname()) => symlinkSync(`${host}-${pid}`, join(profile, 'SingletonLock'));
const locked = (profile: string) => { try { lstatSync(join(profile, 'SingletonLock')); return true; } catch { return false; } };
const IDLE = 'setInterval(() => {}, 1000)';
/** An orphan: started by a shell that ends at once, as a browser whose backend was killed */
const orphan = async (profile: string) => {
  const pid = Number(execFileSync('sh', ['-c', `"${process.execPath}" -e "${IDLE}" -- "--user-data-dir=${profile}" >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).trim());
  started.push(pid);
  await new Promise((r) => setTimeout(r, 300));
  return pid;
};
/** One whose parent (this test, a running node) is alive: another backend's browser */
const owned = async (profile: string) => {
  const holder = spawn(process.execPath, ['-e', `require('node:child_process').spawn(process.execPath, ['-e', '${IDLE}', '--', '--user-data-dir=${profile}'], { stdio: 'ignore' }).pid; process.stdout.write(''); const c = require('node:child_process').spawn(process.execPath, ['-e', '${IDLE}', '--', '--user-data-dir=${profile}'], { stdio: 'ignore' }); console.log(c.pid); ${IDLE}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(holder.pid as number);
  const pid = await new Promise<number>((r) => holder.stdout.once('data', (d) => r(Number(String(d).trim()))));
  started.push(pid);
  await new Promise((r) => setTimeout(r, 300));
  return { pid, holder: holder.pid as number };
};

describe('a browser left over on the login folder', () => {
  test('no lock: nothing to do', async () => {
    const { dir, profile } = folders();
    expect(await closeLeftoverBrowser(dir, profile)).toBe('none');
  });

  test('an orphaned browser on this folder is closed and its lock removed', async () => {
    const { dir, profile } = folders();
    const pid = await orphan(profile);
    lock(profile, pid);
    writeFileSync(join(dir, OWNER_FILE), '999999'); // the backend that started it is gone
    expect(await closeLeftoverBrowser(dir, profile)).toBe('closed');
    expect(alive(pid)).toBe(false);
    expect(locked(profile)).toBe(false);
  });

  test('a lock of a browser that has ended is cleared', async () => {
    const { dir, profile } = folders();
    lock(profile, 999999);
    expect(await closeLeftoverBrowser(dir, profile)).toBe('cleared');
    expect(locked(profile)).toBe(false);
  });

  test('the browser of a backend that is still running is left alone', async () => {
    const { dir, profile } = folders();
    const { pid, holder } = await owned(profile);
    lock(profile, pid);
    writeFileSync(join(dir, OWNER_FILE), String(holder));
    expect(await closeLeftoverBrowser(dir, profile)).toBe('in_use');
    expect(alive(pid)).toBe(true);
    expect(locked(profile)).toBe(true);
  });

  test('a process that is not on this folder (the number reused, a person\'s own Chrome) is never closed', async () => {
    const { dir, profile } = folders();
    const other = await orphan(join(dir, 'somewhere-else'));
    lock(profile, other);
    expect(await closeLeftoverBrowser(dir, profile)).toBe('none');
    expect(alive(other)).toBe(true);
  });

  test('a lock written on another machine (a copied folder) closes nothing', async () => {
    const { dir, profile } = folders();
    const pid = await orphan(profile);
    lock(profile, pid, 'another-machine');
    expect(await closeLeftoverBrowser(dir, profile)).toBe('none');
    expect(alive(pid)).toBe(true);
    expect(existsSync(dir)).toBe(true);
  });
});
