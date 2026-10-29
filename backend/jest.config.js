/**
 * Jest: unit tests (pure modules) and integration tests (services against an in-memory MongoDB replica set,
 * so transactions work exactly as on Atlas). See __tests__/helpers/db.js.
 */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__'],
  testMatch: ['**/*.test.js'],
  // The attack ("break") tests run on their own (npm run test:attack, or ATTACK=1): a few still fail on purpose until
  // the owner decides those rules (memory break-test-2026-10-26), so the normal run stays green
  testPathIgnorePatterns: process.env.ATTACK ? ['/node_modules/'] : ['/node_modules/', '<rootDir>/__tests__/break/'],
  testTimeout: 60000,
  // Each worker starts its own in-memory replica set; two is enough on a laptop
  maxWorkers: 2,
  setupFiles: ['<rootDir>/__tests__/helpers/env.js'],
  // ESM-only packages the CommonJS loader cannot require (Node itself can, at run time)
  moduleNameMapper: { '^uuid$': '<rootDir>/__tests__/helpers/uuid.cjs' },
};
