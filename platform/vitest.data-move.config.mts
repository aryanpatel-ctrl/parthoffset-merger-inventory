import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The data move's end-to-end test (npm run test:data-move): the current app on an in-memory MongoDB runs the parity
// scenarios, each scenario's data is moved into a throwaway local PostgreSQL and reconciled. Long: its own run
export default defineConfig({
  test: {
    include: ['test/data-move/**/*.e2e.ts'],
    fileParallelism: false,
    testTimeout: 600000,
    hookTimeout: 900000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
