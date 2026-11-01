/**
 * The compatibility layer's helpers (src/compat): the current app's error bodies and codes, ids and field names, its
 * list shape and paging, its status words and codes, and the rights map both ways.
 */
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, test } from 'vitest';
import { CompatError, NO_PERMISSION, oldErrorBody } from '../../src/compat/compat-http';
import { LEGACY_ID, legacyId, legacyRange, movedUuid } from '../../src/compat/compat-ids';
import { collectPages, conditionsOn, mongoIds, oldCode, oldListQuery, oldPage, oldWord, renamed, snakeCase, withMongoId } from '../../src/compat/compat-shapes';
import { allCurrentKeys, RIGHT_PAIRS, SIGNED_IN_KEYS, toCurrentKeys, toPlatformRights, UNMAPPED_CURRENT_KEYS } from '../../src/compat/rights-map';
import { DomainError } from '../../src/core/domain-error';
import { isKnownRight, RIGHTS } from '../../src/modules/users/domain/permission-catalogue';

describe('errors in the current app\'s shape', () => {
  test('a platform refusal (422) is the current app\'s 400, with its error code', () => {
    expect(oldErrorBody(new DomainError('The quantity is more than asked', 422))).toEqual({ httpStatus: 400, body: { status: false, message: 'The quantity is more than asked', errorCode: 'ERR_2001' } });
  });

  test('a missing right: 403 with the current app\'s words, the platform\'s kept as detail; other 403s keep theirs', () => {
    const guard = oldErrorBody(new ForbiddenException('You do not have the right to do this (rfq_send)'));
    expect(guard).toEqual({ httpStatus: 403, body: { status: false, message: NO_PERMISSION, errorCode: 'ERR_1004', detail: 'You do not have the right to do this (rfq_send)' } });
    expect(oldErrorBody(new DomainError('You do not have the right to approve for this company / plant (x)', 403)).body.message).toBe(NO_PERMISSION);
    expect(oldErrorBody(new DomainError('You raised this MR: only a role with \'Approve own MR\' may decide it', 403)).body.message).toMatch(/^You raised this MR/);
  });

  test('401, 404, 409 keep their codes; an unknown error is a 500 without its details', () => {
    expect(oldErrorBody(new UnauthorizedException('Session expired: sign in again'))).toEqual({ httpStatus: 401, body: { status: false, message: 'Session expired: sign in again', errorCode: 'ERR_1001' } });
    expect(oldErrorBody(new DomainError('Role not found', 404)).httpStatus).toBe(404);
    expect(oldErrorBody(new DomainError('The user name x is already taken', 409))).toMatchObject({ httpStatus: 409, body: { errorCode: 'ERR_3003' } });
    expect(oldErrorBody(new Error('connection reset at 10.0.0.1'))).toEqual({ httpStatus: 500, body: { status: false, message: 'Internal Server Error', errorCode: 'ERR_5001' } });
  });

  test('a CompatError is answered exactly as given (its status, its extra fields)', () => {
    expect(oldErrorBody(new CompatError(409, 'Changed by someone else', { errorCode: 'ERR_3004' }))).toEqual({ httpStatus: 409, body: { status: false, message: 'Changed by someone else', errorCode: 'ERR_3004' } });
  });

});

describe('legacy ids (compat-ids.ts): the 24-hex ids the screens keep', () => {
  const uuid = '3eed1b97-1b49-4317-85b6-138c25079fcd';
  test('a UUID\'s legacy id is its first 24 hex characters; anything else stays as it is', () => {
    expect(legacyId(uuid)).toBe('3eed1b971b49431785b6138c');
    expect(legacyId(uuid.toUpperCase())).toBe('3eed1b971b49431785b6138c');
    expect(LEGACY_ID.test(legacyId(uuid) as string)).toBe(true);
    for (const other of ['MR-2026-0001', '6ae5d121e65943b755e3d722', 12, null]) expect(legacyId(other)).toBe(other);
  });

  test('back: a legacy id stands for the UUIDs from <legacy>00000000 to <legacy>ffffffff, its UUID among them', () => {
    const [low, high] = legacyRange(legacyId(uuid) as string);
    expect([low, high]).toEqual(['3eed1b97-1b49-4317-85b6-138c00000000', '3eed1b97-1b49-4317-85b6-138cffffffff']);
    expect(low <= uuid && uuid <= high).toBe(true);
  });

  test('a moved MongoDB record (<_id> + 00000000) answers its MongoDB id again', () => {
    const mongo = '6ae5d121e65943b755e3d722';
    expect(movedUuid(mongo)).toBe('6ae5d121-e659-43b7-55e3-d72200000000');
    expect(legacyId(movedUuid(mongo))).toBe(mongo);
  });
});

describe('ids, names and lists', () => {
  test('_id next to id, every UUID as its legacy id, one level or deep (dates and other text stay)', () => {
    const at = new Date('2026-10-31T10:00:00Z');
    const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const l = (n: number) => legacyId(u(n));
    expect(withMongoId({ id: u(1), supplierId: u(2), lineIds: [u(3)], name: 'x' })).toEqual({ _id: l(1), id: l(1), supplierId: l(2), lineIds: [l(3)], name: 'x' });
    expect(mongoIds({ id: u(1), at, number: 'MR-2026-0001', lines: [{ id: u(2), item: { id: u(3) }, createdBy: u(4) }], none: null }))
      .toEqual({ _id: l(1), id: l(1), at, number: 'MR-2026-0001', lines: [{ _id: l(2), id: l(2), item: { _id: l(3), id: l(3) }, createdBy: l(4) }], none: null });
  });

  test('renamed fields; the others stay', () => {
    expect(renamed({ name: 'Ravi', phone: '9' }, { phone: 'number' })).toEqual({ name: 'Ravi', number: '9' });
  });

  test('a page keeps the paging, its rows mapped', () => {
    const page = { data: [{ id: 'a' }], pagination: { total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false } };
    expect(oldPage(page, withMongoId)).toEqual({ ...page, data: [{ _id: 'a', id: 'a' }] });
  });

  test('a limit above the platform\'s 200 is read in pages of 200 (page 2 of 300 a page: rows 300-599 of 650)', async () => {
    const all = Array.from({ length: 650 }, (_, i) => i);
    const asked: number[][] = [];
    const fetchPage = async (p: number, limit: number) => {
      asked.push([p, limit]);
      const data = all.slice((p - 1) * limit, p * limit);
      return { data, pagination: { total: all.length, page: p, limit, totalPages: Math.ceil(all.length / limit), hasNextPage: p * limit < all.length, hasPrevPage: p > 1 } };
    };
    const got = await collectPages({ page: '2', limit: '300' }, fetchPage);
    expect(got.data).toEqual(all.slice(300, 600));
    expect(got.pagination).toEqual({ total: 650, page: 2, limit: 300, totalPages: 3, hasNextPage: true, hasPrevPage: true });
    expect(asked.every(([, l]) => l === 200)).toBe(true);
    const small = await collectPages({ limit: '5' }, fetchPage);
    expect(small.data).toEqual([0, 1, 2, 3, 4]);
    const everything = await collectPages({ limit: '20000' }, fetchPage);
    expect(everything.data).toHaveLength(650);
  });

  test('the list screens\' query: paging, sort, search and the MongoDB-style filter read (never run)', () => {
    const filter = JSON.stringify({ $and: [{ poStatus: { $in: ['draft', 'approved'] }, 'hold.active': { $ne: true } }, { supplier: 'abc' }] });
    const q = oldListQuery({ sort: '-updatedAt', status: 'all', page: '2', limit: '25', search: ' kraft ', searchFields: 'poNumber,supplierName', filter });
    expect(q).toMatchObject({ page: 2, limit: 25, search: 'kraft', searchFields: ['poNumber', 'supplierName'], sort: { field: 'updatedAt', desc: true }, status: 'all' });
    expect(conditionsOn(q.filter, 'poStatus')).toEqual({ in: ['draft', 'approved'] });
    expect(conditionsOn(q.filter, 'hold.active')).toEqual({ ne: true });
    expect(conditionsOn(q.filter, 'supplier')).toEqual({ eq: 'abc' });
    expect(oldListQuery({ filter: 'not json' }).filter).toBeNull();
  });
});

describe('status words and codes (common/display-words.ts)', () => {
  test('the current app\'s words, and its stored codes from them', () => {
    expect(oldWord('po', 'sent')).toBe('Sent to Vendor');
    expect(oldCode('po', 'sent')).toBe('sent_to_vendor');
    expect(oldCode('grn', 'sent_to_qc')).toBe('pending_qc');
    expect(oldCode('mr', 'pending_approval')).toBe('pending_approval');
    expect(snakeCase('Pending QC')).toBe('pending_qc');
  });
});

describe('rights: the platform\'s and the current app\'s keys', () => {
  test('every right named in the map is a platform right', () => {
    expect(RIGHT_PAIRS.map((p) => p.platform).filter((r) => !isKnownRight(r))).toEqual([]);
  });

  test('to the screens: a platform right as the current app\'s keys (the same name when it is the same)', () => {
    expect(toCurrentKeys(['rfq_read', 'rfq_send', 'stock_read', 'materialRequisition_read', 'grn_qc_own'])).toEqual(
      ['grn_qcOwn', 'inventoryStock_read', 'materialIssue_read', 'materialRequisition_read', 'stockTransfer_read', 'vendorRFQ_read', 'vendorRFQ_update'].sort(),
    );
  });

  test('from the current app\'s keys: its viewer and buyer read in as platform rights; keys the platform has no right for dropped', () => {
    expect(toPlatformRights(['materialRequisition_read', 'vendorRFQ_read', 'purchaseOrder_read', 'grn_read', 'inventoryStock_read', 'purchaseReturn_read']))
      .toEqual(['grn_read', 'materialRequisition_read', 'purchaseOrder_read', 'purchaseReturn_read', 'rfq_read', 'stock_read']);
    expect(toPlatformRights(['vendorRFQ_update', 'vendorRFQ_approve', 'grn_post', 'grn_qcOwn'])).toEqual(['grn_post', 'grn_qc_own', 'rfq_quote', 'rfq_send']);
    expect(Object.keys(UNMAPPED_CURRENT_KEYS).flatMap((k) => toPlatformRights([k]))).toEqual([]);
  });

  test('a Super Admin gets every current key of every platform right', () => {
    const all = allCurrentKeys();
    // Every platform right's keys, and the keys every signed-in user holds (the notifications)
    expect(all).toEqual([...new Set([...toCurrentKeys(RIGHTS.map((r) => r.key)), ...SIGNED_IN_KEYS])].sort());
    expect(all).toContain('notification_read');
    for (const k of ['vendorRFQ_read', 'inventoryStock_read', 'materialRequisition_approveOwn', 'user_read', 'dashboard_read']) expect(all).toContain(k);
    expect(all).not.toContain('rfq_read');
  });
});
