/**
 * A throwaway database migrated up to (not including) migration `before`, for a test of the migrations after it on
 * data (item-masters-backfill, stock-erpnext-migration, holiday-lists-migration).
 *
 * Running some 230 migrations takes seconds alone but minutes while the other test processes load Postgres, so the
 * migrated state is kept as a template database, named by a hash of those migrations' files: made once, then copied
 * (CREATE DATABASE … TEMPLATE, a second or two). A changed migration before that point gives another hash, so a new
 * template is made and the old one for that point dropped. Made under an advisory lock: two test processes never build
 * the same template at once.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';

const DRIZZLE = path.join(__dirname, '..', 'drizzle');

const withAdmin = async <T>(adminUrl: string, work: (admin: Client) => Promise<T>): Promise<T> => {
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
};

export async function migratedDatabase(ownerUrl: string, before: number, prefix: string) {
  const u = new URL(ownerUrl);
  u.pathname = '/postgres';
  const adminUrl = u.toString();
  const journal = JSON.parse(readFileSync(path.join(DRIZZLE, 'meta', '_journal.json'), 'utf8')) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter((e) => e.idx < before);
  const hash = createHash('sha256');
  for (const e of entries) hash.update(e.tag).update(readFileSync(path.join(DRIZZLE, `${e.tag}.sql`)));
  const template = `tpl_mig_${before}_${hash.digest('hex').slice(0, 12)}`;
  const name = `${prefix}_${process.pid}_${Date.now()}`;

  await withAdmin(adminUrl, async (admin) => {
    await admin.query(`select pg_advisory_lock(hashtext($1))`, [`tpl_mig_${before}`]);
    try {
      const have = await admin.query(`select 1 from pg_database where datname = $1`, [template]);
      if (!have.rowCount) {
        // Older templates of this point (their migrations changed since), and a half-made one, go
        const old = await admin.query<{ datname: string }>(`select datname from pg_database where datname like $1 or datname = $2`, [`tpl_mig_${before}\\_%`, `${template}_making`]);
        for (const { datname } of old.rows) await admin.query(`drop database if exists ${datname} with (force)`);
        await admin.query(`create database ${template}_making`);
        const dir = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
        const pool = new Pool({ connectionString: Object.assign(new URL(ownerUrl), { pathname: `/${template}_making` }).toString(), max: 1 });
        try {
          cpSync(DRIZZLE, dir, { recursive: true });
          writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
          await migrate(drizzle(pool), { migrationsFolder: dir });
        } finally {
          await pool.end();
          rmSync(dir, { recursive: true, force: true });
        }
        // Named only once complete: a run stopped half-way never leaves a template that looks ready
        await admin.query(`alter database ${template}_making rename to ${template}`);
      }
      await admin.query(`create database ${name} template ${template}`);
    } finally {
      await admin.query(`select pg_advisory_unlock(hashtext($1))`, [`tpl_mig_${before}`]);
    }
  });

  return {
    url: Object.assign(new URL(ownerUrl), { pathname: `/${name}` }).toString(),
    drop: () => withAdmin(adminUrl, async (admin) => { await admin.query(`drop database if exists ${name} with (force)`); }),
  };
}
