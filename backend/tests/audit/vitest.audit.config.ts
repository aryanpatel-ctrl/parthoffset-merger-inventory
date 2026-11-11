/**
 * The backend verification audit's own runner: tests/audit/**\/*.audit.test.ts, on the same throwaway database the
 * existing tests use (test/global-setup.ts: a new database on the local PostgreSQL per run, dropped at the end; it
 * refuses any host but localhost). Nothing of the application is changed by it.
 * Run from backend/: npx vitest run --config tests/audit/vitest.audit.config.ts
 */
import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  test: {
    include: ['tests/audit/**/*.audit.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 120000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
