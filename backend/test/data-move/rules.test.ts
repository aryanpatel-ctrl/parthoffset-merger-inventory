import { describe, expect, it } from 'vitest';
import { compatId, movedUuid, Source } from '../../src/data-move/core';
import { Move } from '../../src/data-move/context';
import { checkConfirm } from '../../src/data-move/run';
import { mapRights, NOT_CARRIED, PICK_RIGHTS, RENAMED, SCREEN_RIGHTS_DISPATCH, RIGHTS_BY_ROLE_NAME } from '../../src/data-move/rights';
import { isKnownRight } from '../../src/modules/users/domain/permission-catalogue';
import { jobWorkerStepsOf } from '../../src/data-move/steps/items-suppliers';
import { pdfGlueFactorOf } from '../../src/modules/production/domain/glue-rules';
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

describe('data move: pasting glue (owner 2026-12-24)', () => {
  it("a pasting the PDF names gets its glue factor, spaces and case aside; any other stays unset", () => {
    expect(pdfGlueFactorOf('Side')).toBe(1);
    expect(pdfGlueFactorOf(' bottom ')).toBe(1.2);
    expect(pdfGlueFactorOf('Side+Bottom')).toBe(2.2);
    expect(pdfGlueFactorOf('Side + Bottom')).toBe(2.2);
    expect(pdfGlueFactorOf('Four Corner')).toBeNull();
    expect(pdfGlueFactorOf('Pocket Type')).toBeNull();
  });
});
