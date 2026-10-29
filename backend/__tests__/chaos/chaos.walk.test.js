/**
 * Chaos walk: seeded random forward / backward / concurrent actions over the whole inventory pipeline.
 * Opt-in (it takes minutes): runs only when CHAOS_SEEDS is set, e.g.
 * CHAOS_SEEDS=1,2,3 CHAOS_STEPS=200 npx jest __tests__/chaos/chaos.walk.test.js --forceExit
 * Results (stats, violations, logs) are written to CHAOS_OUT (default: /tmp/chaos-<seeds>.json).
 */
const fs = require('fs');
const db = require('../helpers/db');
const { runWalk } = require('./chaosWalk');

beforeAll(db.connect);
afterAll(db.disconnect);

const ENABLED = !!process.env.CHAOS_SEEDS;
const SEEDS = (process.env.CHAOS_SEEDS || '101').split(',').map(Number);
const STEPS = Number(process.env.CHAOS_STEPS || 200);
const OUT = process.env.CHAOS_OUT || `/tmp/chaos-${SEEDS.join('_')}.json`;
const results = [];

afterAll(() => {
  if (ENABLED) fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
});

(ENABLED ? test.each(SEEDS) : test.skip.each(SEEDS))('chaos seed %i: no 5xx, no broken invariant, no stuck document', async (seed) => {
  const res = await runWalk({ seed, steps: STEPS, verbose: !!process.env.CHAOS_VERBOSE });
  results.push(res);
  const summary = res.violations.map((v) => `[${v.kind}] step ${v.step} (${v.action}) ${v.key}`);
  console.log(`seed ${seed}: ${res.violations.length} violations\n${summary.join('\n')}`); // eslint-disable-line no-console
  expect(summary).toEqual([]);
}, 3600000);
