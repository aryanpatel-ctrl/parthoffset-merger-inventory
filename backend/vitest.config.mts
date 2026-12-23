import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// swc compiles the tests: NestJS needs decorator metadata, which vitest's default compiler does not emit
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // After every file: the rules every document and stock posting keeps (test/invariants.ts)
    setupFiles: ['test/setup-invariants.ts'],
    // One throwaway database for the run; the files share it, one at a time (npm test runs several such processes:
    // scripts/test-parallel.mjs)
    fileParallelism: false,
    testTimeout: 60000,
    // The setup hooks (a fresh company with its users and logins per test) get as long as a test: on a busy machine
    // the default 10 s was not always enough
    hookTimeout: 60000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
