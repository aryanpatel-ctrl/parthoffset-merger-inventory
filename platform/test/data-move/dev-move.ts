/**
 * For working on the move by hand: one snapshot of the current app (the in-memory server of old-app/scenarios.mjs
 * --keep) moved into a throwaway database (dry run, apply, apply again), then reconciled.
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' node -r ts-node/register/transpile-only test/data-move/dev-move.ts \
 *     <mongo-uri> <snapshot-db> [--steps org,people,…] [--checks users,items,…] [--keep-db]
 */
import { createTestDatabase } from './pg';
import { runMove } from '../../src/data-move/run';
import { reportText } from '../../src/data-move/report';
import { reconcile, reconciliationText } from '../../src/data-move/reconcile';
import { MoveStopped } from '../../src/data-move/core';
import { TEST_CONFIG } from './config';

const main = async () => {
  const [uri, db] = process.argv.slice(2);
  const opt = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1].split(',') : undefined; };
  const onlySteps = opt('steps');
  const onlyChecks = opt('checks');
  if (!/^mongodb:\/\/127\.0\.0\.1:/.test(uri)) throw new Error('local in-memory MongoDB only');
  const pg = await createTestDatabase('dmdev');
  try {
    for (const apply of [false, true, true]) {
      try {
        const r = await runMove({ mongoUri: uri, mongoDb: db, confirmSource: db, apply, databaseUrl: pg.databaseUrl, config: TEST_CONFIG, onlySteps });
        console.log(reportText(r));
      } catch (e) {
        if (e instanceof MoveStopped) { console.log(e.message); return; }
        throw e;
      }
    }
    const rec = await reconcile({ mongoUri: uri, mongoDb: db, confirmSource: db, databaseUrl: pg.databaseUrl, config: TEST_CONFIG, onlyChecks });
    console.log(reconciliationText(rec));
  } finally {
    if (!process.argv.includes('--keep-db')) await pg.drop(); else console.log(`kept ${pg.dbName}`);
  }
};
main().catch((e) => { console.error(e); process.exit(1); });
