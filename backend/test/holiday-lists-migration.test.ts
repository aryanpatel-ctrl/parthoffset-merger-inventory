/**
 * Migration 0234 (Holiday List, as ERPNext) on a database that already has plant holidays (as dev and live do, with
 * more than dev's four): a throwaway database migrated up to the one before it, filled with plant_holidays rows over
 * two years, two plants of the same name, a holiday typed with only spaces, a plant with none; then 0234 applied
 * statement by statement. One Holiday List per plant that had holidays, named after the plant (the second of a name
 * takes its code), from 1 January of the earliest year to 31 December of the latest, its days in date order, the
 * plant's default; plant_holidays gone; the rights given as the machine master's and to the planners.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';

const DRIZZLE = path.join(__dirname, '..', 'drizzle');
let adminUrl: string;
let dbName: string;
let pool: Pool;
let dir: string;
let tenant: string;
const plantIds: Record<string, string> = {};

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as T[];

beforeAll(async () => {
  const u = new URL(inject('ownerUrl'));
  u.pathname = '/postgres';
  adminUrl = u.toString();
  dbName = `holidays_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  await admin.end();
  u.pathname = `/${dbName}`;
  pool = new Pool({ connectionString: u.toString(), max: 1 });
  dir = mkdtempSync(path.join(tmpdir(), 'holidays-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 234);
  writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
  await migrate(drizzle(pool), { migrationsFolder: dir });

  [{ id: tenant }] = await q<{ id: string }>(`insert into tenants (code, name) values ('old', 'Old') returning id`);
  const [{ id: company }] = await q<{ id: string }>(`insert into companies (tenant_id, code, name) values ($1, 'C1', 'Company') returning id`, [tenant]);
  for (const [code, name] of [['P1', 'Main  works'], ['P2', 'Main works'], ['P3', 'Vapi']]) {
    [{ id: plantIds[code] }] = await q<{ id: string }>(`insert into plants (tenant_id, company_id, code, name) values ($1, $2, $3, $4) returning id`, [tenant, company, code, name]);
  }
  const day = (plant: string, d: string, name: string) => q(`insert into plant_holidays (tenant_id, plant_id, day, name) values ($1, $2, $3, $4)`, [tenant, plantIds[plant], d, name]);
  await day('P1', '2026-01-26', 'Republic Day');
  await day('P1', '2025-10-20', 'Diwali');
  await day('P1', '2025-08-15', '   ');
  await day('P2', '2026-03-14', 'Holi');
  await q(`insert into roles (tenant_id, name, permissions) values ($1, 'Maint', array['machine_read', 'machine_update']), ($1, 'Planner', array['jobcardgenerate_update']), ($1, 'Desk', array['orderreceivedreport_read'])`, [tenant]);

  // 0234, statement by statement
  for (const statement of readFileSync(path.join(DRIZZLE, '0234_holiday_lists.sql'), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) await pool.query(statement);
}, 240_000);

afterAll(async () => {
  await pool?.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

describe('0234 on plant holidays', () => {
  test('one Holiday List per plant that had holidays, named after it, over the whole years of its days, the plant\'s default', async () => {
    const lists = await q<{ plant: string; name: string; from: string; to: string; total: number }>(`
      select p.code as plant, l.holiday_list_name as name, l.from_date::text as from, l.to_date::text as to, l.total_holidays as total
      from plants p left join holiday_lists l on l.id = p.default_holiday_list_id order by p.code`);
    expect(lists).toEqual([
      { plant: 'P1', name: 'Main works Holidays', from: '2025-01-01', to: '2026-12-31', total: 3 },
      { plant: 'P2', name: 'Main works Holidays (P2)', from: '2026-01-01', to: '2026-12-31', total: 1 },
      { plant: 'P3', name: null, from: null, to: null, total: null },
    ]);
  });

  test('each list\'s days in date order, numbered, described (a blank one as Holiday), none a weekly off', async () => {
    const days = await q<{ no: number; d: string; what: string; weekly: boolean }>(`
      select h.line_no as no, h.holiday_date::text as d, h.description as what, h.weekly_off as weekly from holidays h
      join plants p on p.default_holiday_list_id = h.holiday_list_id where p.code = 'P1' order by h.line_no`);
    expect(days).toEqual([
      { no: 1, d: '2025-08-15', what: 'Holiday', weekly: false },
      { no: 2, d: '2025-10-20', what: 'Diwali', weekly: false },
      { no: 3, d: '2026-01-26', what: 'Republic Day', weekly: false },
    ]);
  });

  test('plant_holidays is gone; the rights are the machine master\'s, the planners read and edit the lists', async () => {
    expect((await q(`select 1 from pg_tables where schemaname = 'public' and tablename = 'plant_holidays'`)).length).toBe(0);
    const rights = Object.fromEntries((await q<{ name: string; permissions: string[] }>(`select name, permissions from roles order by name`)).map((r) => [r.name, r.permissions.filter((p) => p.startsWith('holidayList_'))]));
    expect(rights).toEqual({ Desk: [], Maint: ['holidayList_read', 'holidayList_update'], Planner: ['holidayList_read', 'holidayList_update'] });
  });

  test('the database keeps a list\'s days inside its dates, once each, and its total', async () => {
    const [{ id }] = await q<{ id: string }>(`select default_holiday_list_id as id from plants where code = 'P2'`);
    await expect(q(`insert into holidays (tenant_id, holiday_list_id, holiday_date, description) values ($1, $2, '2027-01-01', 'Next year')`, [tenant, id])).rejects.toThrow(/is not between the From Date 2026-01-01 and the To Date 2026-12-31/);
    await expect(q(`insert into holidays (tenant_id, holiday_list_id, holiday_date, description) values ($1, $2, '2026-03-14', 'Again')`, [tenant, id])).rejects.toThrow(/holidays_day/);
    await q(`insert into holidays (tenant_id, holiday_list_id, holiday_date, description) values ($1, $2, '2026-08-15', 'Independence Day')`, [tenant, id]);
    expect((await q<{ total: number; no: number }>(`select l.total_holidays as total, (select max(line_no) from holidays where holiday_list_id = l.id) as no from holiday_lists l where l.id = $1`, [id]))[0]).toEqual({ total: 2, no: 2 });
    await expect(q(`update holiday_lists set to_date = '2026-06-30' where id = $1`, [id])).rejects.toThrow(/Holiday 2026-08-15 of .* would not be between/);
  });
});
