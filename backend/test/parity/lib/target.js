/**
 * A target is one running backend the scenarios talk to, plus its small control server:
 *   GET  <control>/session -> { token, approver: { token } }   a signed-in Super Admin (and a second one)
 *   POST <control>/reset   -> empties the database, seeds again, answers like /session
 * The current app provides it through main:backend/scripts/e2e-server.js (in-memory database, never a real one); the new
 * platform must provide the same two endpoints in its test mode.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitForSession = async (control, ms) => {
  const until = Date.now() + ms;
  for (;;) {
    try {
      const res = await fetch(`${control}/session`);
      const session = await res.json();
      if (session?.token) return session;
    } catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`No session from ${control} after ${ms / 1000}s`);
    await sleep(500);
  }
};

/** The current app on an in-memory database (its scripts/e2e-server.js; where its code is: test/old-app-dir.cjs) */
export const startOld = async ({ port = 4204 } = {}) => {
  const { oldAppDir: backend } = createRequire(import.meta.url)('../../old-app-dir.cjs');
  const child = spawn(process.execPath, ['scripts/e2e-server.js'], {
    cwd: backend,
    env: { ...process.env, E2E_PORT: String(port), LOG_LEVEL: 'error' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const control = `http://localhost:${port + 1}`;
  try {
    await waitForSession(control, 180000);
  } catch (e) {
    child.kill();
    throw new Error(`${e.message}\n${stderr}`);
  }
  return { name: 'old', baseUrl: `http://localhost:${port}/admin`, control, stop: () => child.kill() };
};

/** A backend that is already running (the new platform in test mode, or another copy of the current app) */
export const remote = async ({ name, baseUrl, control }) => {
  await waitForSession(control, 60000);
  return { name, baseUrl: baseUrl.replace(/\/$/, ''), control, stop: () => {} };
};

export const reset = async (target) => {
  const res = await fetch(`${target.control}/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`reset failed: ${res.status} ${await res.text()}`);
  return res.json();
};
