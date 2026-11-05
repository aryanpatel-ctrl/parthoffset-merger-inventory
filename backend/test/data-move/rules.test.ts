import { describe, expect, it } from 'vitest';
import { compatId, movedUuid, Source } from '../../src/data-move/core';
import { Move } from '../../src/data-move/context';
import { checkConfirm } from '../../src/data-move/run';
import { mapRights, NOT_CARRIED, PICK_RIGHTS, RENAMED, SCREEN_RIGHTS_DISPATCH, RIGHTS_BY_ROLE_NAME } from '../../src/data-move/rights';
import { isKnownRight } from '../../src/modules/users/domain/permission-catalogue';
import { finishedAtMove, finishedReason, jobDateOf, labelsByProduct } from '../../src/data-move/steps/order-flow';
import { jobWorkerStepsOf } from '../../src/data-move/steps/items-suppliers';
import { TEST_CONFIG } from './config';

/** The data move's own rules that need no database: ids, the source confirmation, the rights map */
describe('data move: ids', () => {
  it('a record with a MongoDB _id keeps it: the _id + 00000000 as a UUID (lead decision 2026-10-31)', () => {
    expect(movedUuid('6ae33a168421af3055df5a89')).toBe('6ae33a16-8421-af30-55df-5a8900000000');
    expect(movedUuid('6AE33A168421AF3055DF5A89')).toBe('6ae33a16-8421-af30-55df-5a8900000000');
    expect(() => movedUuid('not-an-object-id')).toThrow(/Not a MongoDB ObjectId/);
  });

  it("the compatibility layer's _id of a moved record is its old MongoDB _id", () => {
    const old = '6ae5d435d30b1c18f96f01f3';
    const move = new Move(new Source('x', new Map()), TEST_CONFIG, { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null });
    expect(compatId(move.id('materialrequisitions', old))).toBe(old);
    expect(move.id('materialrequisitions', old)).toBe(movedUuid(old));
  });

  it('a record without an _id (a line, a code) gets a v5 UUID of its key, the same on every run', () => {
    const t = { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null };
    const a = new Move(new Source('x', new Map()), TEST_CONFIG, t).id('clients.addresses', '6ae5d435d30b1c18f96f01f3:office');
    const b = new Move(new Source('x', new Map()), TEST_CONFIG, t).id('clients.addresses', '6ae5d435d30b1c18f96f01f3:office');
    expect(a).toBe(b);
    expect(a[14]).toBe('5');
    expect(a).not.toBe(new Move(new Source('x', new Map()), TEST_CONFIG, t).id('clients.addresses', '6ae5d435d30b1c18f96f01f3:factory'));
  });
});

describe('data move: old Job Cards the factory finished (rule jobcards.finished_at_move, owner 2026-11-05)', () => {
  const goLive = new Date('2026-11-05T00:00:00Z');
  const rows = [{ productName: 'Plaviz 40mg Box', orderQuantity: 10000 }];
  const label = (quantity: number | string, day: string, more: Record<string, unknown> = {}, productName = 'Plaviz 40mg Box') => ({ productName, quantity, status: 1, isRevoked: false, createdAt: new Date(`${day}T10:00:00Z`), ...more });
  const reason = (number: string, labels: Record<string, unknown>[] = [], jobRows: { productName: string; orderQuantity: number }[] = rows) => finishedReason({ number, rows: jobRows }, labelsByProduct(labels), goLive);

  it('the job date is in its number; a ganged job is as old as its latest part; a number with no real date has none', () => {
    expect(jobDateOf('260305-C')?.toISOString().slice(0, 10)).toBe('2026-03-05');
    expect(jobDateOf('260821-E/260908-B')?.toISOString().slice(0, 10)).toBe('2026-09-08');
    expect(jobDateOf('JC-PAR-2')).toBeNull();
    expect(jobDateOf('261345-A')).toBeNull();
    expect(jobDateOf('2603051-C')).toBeNull();
  });

  it('more than 60 days before go-live is finished; 60 days is not; no date in the number says nothing', () => {
    expect(reason('260906-A')).toBeNull();
    expect(reason('260905-A')).toBe('its job date is 61 days before go-live');
    expect(reason('JC-PAR-2')).toBeNull();
  });

  it('a younger job is finished only when labels from its date cover its quantity', () => {
    expect(reason('261010-A', [label('9000', '2026-10-20')])).toBe('shipping labels were printed for its quantity');
    expect(reason('261010-A', [label('8999', '2026-10-20')])).toBeNull();
    // Shipped in parts, and the label's name spelled a little differently
    expect(reason('261010-A', [label('5000', '2026-10-20'), label('4000', '2026-10-25', {}, 'PLAVIZ 40mg  box')])).not.toBeNull();
    // An earlier order's label, or one cancelled, is not this job's
    expect(reason('261010-A', [label('10000', '2026-10-05')])).toBeNull();
    expect(reason('261010-A', [label('10000', '2026-10-20', { status: 2 })])).toBeNull();
    expect(reason('261010-A', [label('10000', '2026-10-20', { isRevoked: true })])).toBeNull();
    // Every product of a ganged job; a row with no quantity is not shown shipped by nothing
    const two = [...rows, { productName: 'Other Box', orderQuantity: 500 }];
    expect(reason('261010-A', [label('10000', '2026-10-20')], two)).toBeNull();
    expect(reason('261010-A', [], [{ productName: 'Plaviz 40mg Box', orderQuantity: 0 }])).toBeNull();
    expect(reason('261010-A', [], [])).toBeNull();
  });

  const moved = (status: Record<string, unknown>, extra: Record<string, unknown[]> = {}, keepJobsOpen?: string[]) => {
    const card = { _id: '6ae5d435d30b1c18f96f01f3', jobCardNo: '6ae5d435d30b1c18f96f01f4', artWorkDetails: rows, ...status };
    const sheet = { _id: card.jobCardNo, jobCardNo: '260305-C', status: 1 };
    const source = new Source('x', new Map(Object.entries({ jobcardgenerates: [card], jobsheetpreparations: [sheet], ...extra })) as never);
    const move = new Move(source, { ...TEST_CONFIG, goLive, keepJobsOpen }, { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null });
    return finishedAtMove(move, card);
  };

  it('only an open card; one with an MR, or that the owner keeps open, stays open', () => {
    expect(moved({ status: 1, jobCardStatus: 'pending' })).toBe('its job date is 245 days before go-live');
    expect(moved({ status: 1, jobCardStatus: 'stock_shortfall' })).not.toBeNull();
    expect(moved({ status: 1, jobCardStatus: 'complete' })).toBeNull();
    expect(moved({ status: 3, jobCardStatus: 'pending' })).toBeNull();
    expect(moved({ status: 1, jobCardStatus: 'pending' }, { materialrequisitions: [{ _id: 'x', jobCard: '6ae5d435d30b1c18f96f01f3' }] })).toBeNull();
    expect(moved({ status: 1, jobCardStatus: 'pending' }, {}, ['260305-C'])).toBeNull();
  });
});

describe('data move: job workers among the vendors (rule suppliers.job_workers, owner 2026-11-05)', () => {
  it('their names say the step, spaces and case aside; "(Jobwork)" says only that it is one; anyone else is not', () => {
    expect(jobWorkerStepsOf('Parth Lamination Works')).toEqual(['lamination']);
    expect(jobWorkerStepsOf('  MAX FOIL  PRINT ')).toEqual(['foil']);
    expect(jobWorkerStepsOf('Mahalaxmi Printing & Binding')).toEqual(['binding']);
    expect(jobWorkerStepsOf('Boxpool LLP (Jobwork)')).toEqual(['die_cut', 'die_cut_emboss']);
    expect(jobWorkerStepsOf('DR Corporation(Jobwork)')).toEqual([]);
    expect(jobWorkerStepsOf('Boxpool LLP')).toBeNull();
    expect(jobWorkerStepsOf(undefined)).toBeNull();
  });
});

describe('data move: the source is named twice', () => {
  it('refuses unless --mongo-db is the same as --confirm-source', () => {
    expect(() => checkConfirm('parthoffset', 'parthoffset_live')).toThrow(/must be the same as --confirm-source/);
    expect(() => checkConfirm('parthoffset', '')).toThrow(/not given/);
    expect(() => checkConfirm('parthoffset', 'parthoffset')).not.toThrow();
  });
});

describe('data move: rights', () => {
  it('every right a rule gives is one the platform checks', () => {
    const given = [...Object.values(RENAMED).flat(), ...SCREEN_RIGHTS_DISPATCH, ...RIGHTS_BY_ROLE_NAME, ...PICK_RIGHTS, 'settings_read'];
    // The pickers on forms and the masters the app shell loads: a pick right each (lead decisions 2026-10-31, 2026-11-01)
    expect(PICK_RIGHTS).toEqual(expect.arrayContaining(['user_pick', 'item_pick', 'supplier_pick', 'department_pick', 'designation_pick', 'client_pick', 'product_pick', 'category_pick', 'paperType_pick', 'orderMode_pick', 'machine_pick', 'coating_pick', 'lamination_pick', 'binding_pick', 'pesting_pick', 'offsetDie_pick', 'embossBlock_pick', 'foilsBlock_pick']));
    expect(given.filter((r) => !isKnownRight(r))).toEqual([]);
  });

  it('no right is both renamed and not carried, and none of them is a platform right already', () => {
    expect(Object.keys(RENAMED).filter((r) => r in NOT_CARRIED)).toEqual([]);
    expect([...Object.keys(RENAMED), ...Object.keys(NOT_CARRIED)].filter((r) => isKnownRight(r))).toEqual([]);
  });

  it('keeps, renames, drops with why, and names what no rule covers', () => {
    const r = mapRights(['materialRequisition_read', 'vendorRFQ_read', 'paper_delete', 'grn_qcOwn', 'jobWork_read', 'notification_read', 'inventoryDashboard_read', 'something_new', 'vendorRFQ_read']);
    expect(r.kept).toEqual(['materialRequisition_read']);
    expect(r.renamed.map((x) => x.from)).toEqual(['vendorRFQ_read', 'paper_delete', 'grn_qcOwn', 'inventoryDashboard_read']);
    expect(r.dropped.map((x) => x.right)).toEqual(['jobWork_read', 'notification_read']);
    expect(r.unknown).toEqual(['something_new']);
    expect(r.rights).toEqual(['dashboard_read', 'grn_qc_own', 'item_update', 'materialRequisition_read', 'rfq_read']);
  });

  it("follows the compatibility layer's pairs (lead decision 2026-10-31), the broader ones too", () => {
    expect(mapRights(['inventoryStock_read']).rights).toEqual(['stock_read']);
    expect(mapRights(['materialIssue_read']).rights).toEqual(['stock_read']);
    expect(mapRights(['vendorRFQ_update']).rights).toEqual(['rfq_quote', 'rfq_send']);
  });
});
