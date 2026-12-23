/**
 * Every document type checked the same way, from its definition (owner 2026-12-22: "test like ERPNext"; ERPNext reads
 * each doctype's JSON the same way: its links, its states, its naming). A type added to the registry is checked here
 * with no test written for it. What each document a test makes must satisfy is test/invariants.ts (run after every
 * test file); which lifecycle actions no test takes yet is the run's action coverage (scripts/test-parallel.mjs).
 *
 *   reachable     every status can be reached from the first one
 *   no dead end   from every open status a closed one can be reached (nothing stays open for ever)
 *   cancelled     a type that can be cancelled counts cancelled as closed, and its cancel waits for what was made from it
 *   rights        the rights that read it are rights the platform has
 *   numbers       two types never share a number prefix
 *   page          a type of inventory and manufacturing has a page its links open (frontend docPages.js)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { DocumentTypeRegistry, type DocumentType } from '../src/core/documents/document-types';
import { statusesOf } from '../src/core/documents/lifecycle';
import { RIGHTS } from '../src/modules/users/domain/permission-catalogue';
import { startApp } from './helpers';

let app: INestApplication;
let types: DocumentType[];

beforeAll(async () => {
  ({ app } = await startApp());
  types = app.get(DocumentTypeRegistry).list();
});
afterAll(async () => { await app?.close(); });

/**
 * Types whose cancel does not wait for what was made from them, and why (each one a decision, not an oversight). A new
 * type whose cancel does not wait fails until it is added here with its reason
 */
const STOCK_ONLY = 'nothing is made from it but its own stock posting, which its cancel reverses';
const CANCEL_WITHOUT_GUARD: Record<string, string> = {
  ADJ: STOCK_ONLY, STE: STOCK_ONLY, TRF: STOCK_ONLY, MI: STOCK_ONLY, DN: STOCK_ONLY, SCR: STOCK_ONLY, RJN: STOCK_ONLY, LCL: STOCK_ONLY,
  DTE: 'a downtime entry has nothing made from it',
  AUD: 'a stock audit has nothing made from it',
  GRN: 'its own check (GrnService.cancelPosted): refused while its goods are issued, used or held or its return was dealt with; its draft return is cancelled with it',
  JMD: 'cancelled with its Job Card; what was bought or issued for it is named on the job, not waited for (the passive material_demand link)',
  PRD: 'its own check (ProductionReceiptService.cancel): only the job\'s latest receipt, refused once inspected on an FG Quality Check or its packs held',
  JWC: 'its own check (JobWorkService.cancel): only while nothing came back on it, so no rework challan or rejection note exists',
  SCO: 'its own check (SubcontractingService.cancel): refused while a sent challan or a receipt is not cancelled; its draft challans go with it',
  // Sales and dispatch: outside the inventory and manufacturing work of 2026-12-22, as they are
  CPO: 'sales (its Orders are made automatically: owner 2026-12-22, unchanged)',
  DSP: 'dispatch', PS: 'dispatch', PAC: 'dispatch', DT: 'dispatch', SHP: 'dispatch',
};

/** Statuses kept only so old documents still read and move on (nothing new reaches them) */
const OLD_STATUSES: Record<string, string> = {
  'JMD: in_planning': 'sent to the Material Planning page, removed 2026-11-11',
};

/** Types of inventory and manufacturing with no page of their own, and why */
const NO_PAGE: Record<string, string> = {
  QT: 'a supplier\'s quotation is read on its RFQ\'s Responses step and its Quotation Review',
  MATDOC: 'a material document is read on the stock ledger and its document\'s page',
};

/** The types of inventory and manufacturing (their links open a page of the two modules) */
const OURS = ['MR', 'JMD', 'PRQ', 'RFQ', 'QR', 'QT', 'PO', 'GATE', 'GRN', 'MI', 'ADJ', 'STE', 'TRF', 'PR', 'DN', 'QH', 'MATDOC',
  'JC', 'OPC', 'PRD', 'FQC', 'PQC', 'JWC', 'DTE', 'RJN', 'LCL', 'SCO', 'SCR', 'IPQC', 'WTR', 'SCS'];

const reach = (t: DocumentType, from: string[]): Set<string> => {
  const seen = new Set(from);
  for (let grew = true; grew;) {
    grew = false;
    for (const a of Object.values(t.lifecycle.actions)) {
      if (a.from.some((s) => seen.has(s)) && !seen.has(a.to)) { seen.add(a.to); grew = true; }
    }
  }
  return seen;
};

describe('every document type', () => {
  test('is registered (the registry is read, not empty)', () => {
    expect(types.length).toBeGreaterThan(30);
  });

  test('reachable: every status can be reached from the first one', () => {
    const unreachable = types.flatMap((t) => {
      const got = reach(t, [t.lifecycle.initial]);
      return statusesOf(t.lifecycle).filter((s) => !got.has(s)).map((s) => `${t.type}: ${s}`);
    }).filter((s) => !(s in OLD_STATUSES));
    expect(unreachable).toEqual([]);
  });

  test('no dead end: from every open status a closed status can be reached', () => {
    const stuck = types.flatMap((t) => statusesOf(t.lifecycle)
      .filter((s) => !t.lifecycle.closed.includes(s))
      .filter((s) => ![...reach(t, [s])].some((r) => t.lifecycle.closed.includes(r)))
      .map((s) => `${t.type}: ${s}`));
    expect(stuck).toEqual([]);
  });

  test('cancelled: counted as closed; the cancel waits for what was made from it', () => {
    const notClosed = types.filter((t) => statusesOf(t.lifecycle).includes('cancelled') && !t.lifecycle.closed.includes('cancelled')).map((t) => t.type);
    expect(notClosed).toEqual([]);
    const unguarded = types.flatMap((t) => Object.entries(t.lifecycle.actions)
      // Cancelling a draft (nothing can be made from a draft) needs no guard
      .filter(([, a]) => a.to === 'cancelled' && !a.requiresNoOpenSuccessors && a.from.some((s) => s !== t.lifecycle.initial))
      .map(([name]) => `${t.type}.${name}`))
      .filter((a) => !(a.split('.')[0] in CANCEL_WITHOUT_GUARD));
    expect(unguarded).toEqual([]);
  });

  test('rights: the rights that read it exist', () => {
    const known = new Set(RIGHTS.map((r) => r.key));
    expect(types.flatMap((t) => t.readRights.filter((r) => !known.has(r)).map((r) => `${t.type}: ${r}`))).toEqual([]);
  });

  test('numbers: two types never share a number prefix', () => {
    const prefixOf = (p: string) => p.split('{')[0];
    const by = new Map<string, string[]>();
    for (const t of types) by.set(prefixOf(t.numberPattern), [...(by.get(prefixOf(t.numberPattern)) ?? []), t.type]);
    expect([...by.entries()].filter(([p, list]) => !p || list.length > 1).map(([p, list]) => `"${p}": ${list.join(', ')}`)).toEqual([]);
  });

  test('page: every inventory and manufacturing type has a page its links open', () => {
    const pages = readFileSync(join(__dirname, '../../frontend/src/shared/doc/docPages.js'), 'utf8');
    const block = pages.slice(pages.indexOf('const PAGES = {'), pages.indexOf('};', pages.indexOf('const PAGES = {')));
    const withPage = new Set([...block.matchAll(/^\s+([A-Z]+):/gm)].map((m) => m[1]));
    const registered = new Set(types.map((t) => t.type));
    expect(OURS.filter((t) => registered.has(t) && !withPage.has(t) && !(t in NO_PAGE))).toEqual([]);
    // The list above names every registered type of the two modules (a new one is added to it)
    expect(OURS.filter((t) => !registered.has(t))).toEqual([]);
  });
});
