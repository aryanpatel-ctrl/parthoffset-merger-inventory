import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The speed checks (npm run test:perf): factory-sized data in a throwaway local PostgreSQL, the main lists and pages
// timed, and the database's indexes audited. Long: its own run, never part of npm test
export default defineConfig({
  test: {
    include: ['test/perf/**/*.perf.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 1800000,
    hookTimeout: 1800000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
