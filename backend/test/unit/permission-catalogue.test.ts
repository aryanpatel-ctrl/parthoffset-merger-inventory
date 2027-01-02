/**
 * The permission catalogue is exactly what the platform checks: the code is read (test/permission-scan.ts) and every
 * right it checks must be listed, and every right listed must be checked somewhere. A new right in the code fails
 * here until it is added to src/modules/users/domain/permission-catalogue.ts.
 */
import { describe, expect, test } from 'vitest';
import { PIPELINE, PROCESS_KINDS, STATUS_FIGURES } from '../../src/modules/dashboard/domain/dashboard-rules';
import { QR_READERS } from '../../src/modules/purchasing/quotation-review.service';
import { DEPARTMENT_PICKERS, DESIGNATION_PICKERS, ITEM_PICKERS, PARTY_PICKERS } from '../../src/compat/inventory/masters/pick';
import { QC_OR_RECEIVER } from '../../src/compat/inventory/receiving/compat-grn.controller';
import { BUYERS, MR_READERS } from '../../src/modules/stock/domain/mr-rules';
import { PROJECTED_READERS } from '../../src/modules/stock/reorder.service';
import { EARLIER_QUOTE_READERS } from '../../src/modules/purchasing/rfq.controller';
import { TOOL_KINDS, TOOL_READ_RIGHTS } from '../../src/modules/masters/domain/production-masters';
import { OPTION_READ_RIGHTS, PROCESS_OPTION_KINDS } from '../../src/modules/masters/process-options.service';
import { PENDING_READ } from '../../src/modules/reports/pending-qty.service';
import { DOC_RIGHTS } from '../../src/integration/document-rights';
import { STEP_KINDS, STEP_READ_RIGHTS } from '../../src/modules/process-steps/domain/process-step-rules';
import { catalogueByModule, isKnownRight, MASTER_PICK_RIGHTS, RIGHTS } from '../../src/modules/users/domain/permission-catalogue';
import { roleRightsOf } from '../../src/modules/users/domain/user-rules';
import { scanPermissions } from '../permission-scan';
import { PICKER_READERS } from '../../src/compat/orders/artwork/compat-artwork.controller';

const kindRights = (rights: string[], actions: string[]) => rights.flatMap((r) => actions.map((a) => `${r}_${a}`));
const optionRights = kindRights(Object.keys(PROCESS_OPTION_KINDS), ['create', 'read', 'update']);
const toolRights = kindRights(Object.values(TOOL_KINDS).map((k) => k.right), ['create', 'read', 'update']);
const stepRights = kindRights(Object.values(STEP_KINDS).map((k) => k.right), ['create', 'read', 'update', 'delete']);

const { sites, stepPermissions, readRights } = scanPermissions();

/**
 * Checks whose right is not written in the code: what each stands for. A new one fails the test until it is named
 * here (and its rights are in the catalogue).
 */
const DERIVED: Record<string, string[]> = {
  // The home page's cards (dashboard-rules.ts HOME_CARDS): each card's own read rights, and the approver's for requisitions
  'modules/dashboard/dashboard.service.ts: r': ['orderreceivedreport_read', 'salesOrderBooking_read', 'salesOrderBooking_approve', 'artWork_read', 'jobSheetPreparation_read', 'jobcardgenerate_read',
    'materialRequisition_approve', 'materialRequisition_read', 'stock_read', 'stockAdjustment_read', 'grn_read', 'quotationReview_read', 'quotationReview_approve', 'purchaseOrder_read', 'rfq_read', 'dispatch_read'],
  // The Planning Policy and Supplier Terms screens' item search and item terms, for whoever keeps either master
  "compat/inventory/stock/compat-planning-policies.controller.ts: [STOCK_READ, 'supplier_read']": ['stock_read', 'supplier_read'],
  "compat/inventory/po/compat-po-extras.controller.ts: ['purchaseOrder_read', 'supplier_read']": ['purchaseOrder_read', 'supplier_read'],
  // Stock at vendors (owner 2026-12-26): read with any of the five Process Approval kinds' read, or supplier read
  "compat/orders/process-steps/compat-vendor-stock.controller.ts: ['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read']": ['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read'],
  "compat/orders/process-steps/compat-vendor-stock.controller.ts: ['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read', 'stock_read', 'purchaseOrder_read']": ['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read', 'stock_read', 'purchaseOrder_read'],
  // The Shop Floor's own steps: the floor's right, and QC's for Blanking's Sorting pieces (owner 2026-12-28)
  'compat/orders/manufacturing/compat-shop-floor.controller.ts: right': ['workOrder_floor', 'workOrder_qc'],
  // The pallets' own calls (owner 2027-01-01): the route's right, asked again at the plant
  'compat/inventory/desk/compat-inventory-desk.controller.ts: right': ['stock_read', 'stock_post', 'stockAdjustment_create', 'grn_read', 'grn_create', 'grn_qc'],
  // A supplier's complaint (owner 2027-01-01): QC's right, or who handles purchase returns
  "compat/orders/manufacturing/compat-job-work.controller.ts: [READ, 'purchaseReturn_read']": ['jobcardgenerate_read', 'purchaseReturn_read'],
  "compat/orders/manufacturing/compat-job-work.controller.ts: can(who, READ) ? READ : 'purchaseReturn_read'": ['jobcardgenerate_read', 'purchaseReturn_read'],
  'compat/orders/manufacturing/compat-job-work.controller.ts: right': ['workOrder_qc', 'purchaseReturn_update'],
  'compat/orders/manufacturing/compat-job-work.controller.ts: [QC_RIGHT, RETURN_RIGHT]': ['workOrder_qc', 'purchaseReturn_update'],
  // Master Data Check (owner 2026-12-12): who reads the items or the machines it lists
  "compat/orders/masters/compat-master-check.controller.ts: ['item_read', 'machine_read']": ['item_read', 'machine_read'],
  "compat/orders/masters/compat-master-check.controller.ts: ['item_update', 'product_update', 'coating_update', 'lamination_update']": ['item_update', 'product_update', 'coating_update', 'lamination_update'],
  // The gap's own record right (master-check.service RETIRE_RIGHT)
  'compat/orders/masters/compat-master-check.controller.ts: right': ['item_update', 'product_update', 'coating_update', 'lamination_update'],
  // The reasons a form offers (owner 2026-11-21): the master's readers, or anyone choosing from it (reason_pick)
  "compat/inventory/stock/compat-floor-masters.controller.ts: ['reason_read', 'reason_pick']": ['reason_read', 'reason_pick'],
  // The job PDF's reader: either planning right
  'compat/orders/production/compat-production.controller.ts: [`${SHEET}_create`, `${SHEET}_update`]': ['jobSheetPreparation_create', 'jobSheetPreparation_update'],
  // A right of a production option kind: coating_create, lamination_read …
  'modules/masters/production-masters.controller.ts: permission': optionRights,
  'modules/masters/production-masters.controller.ts: `${k}_read`': optionRights,
  // A right of a tool kind: offsetDie_read …
  'modules/masters/tooling-masters.controller.ts: permission': toolRights,
  'modules/masters/tooling-masters.controller.ts: toolRight(k, \'read\')': toolRights,
  'modules/process-steps/process-steps.controller.ts: toolRight(toolKind, \'create\')': toolRights,
  // The inventory tools route: an offset die, emboss block or foils block also needs its own kind's create / update right
  'compat/inventory/stock/compat-tools.controller.ts: toolRight(kind, action)': toolRights,
  // A new paper type's code: for whoever adds or changes paper types
  "compat/orders/masters/compat-masters.controller.ts: ['paperType_create', 'paperType_update']": ['paperType_create', 'paperType_update'],
  "compat/orders/masters/compat-masters.controller.ts: ['coating_read', 'lamination_read', 'pesting_read', 'product_read']": ['coating_read', 'lamination_read', 'pesting_read', 'product_read'],
  // A right of a process step kind: printingPlate_update, dieDrawing_delete …
  'modules/process-steps/process-steps.controller.ts: stepRight(kind, action)': stepRights,
  'modules/process-steps/process-steps.controller.ts: stepRight(kind, \'create\')': stepRights,
  'modules/process-steps/process-steps.controller.ts: stepRight(k, \'read\')': stepRights,
  // An approval step's right (an approval rule names it), and its "_own" for your own document
  'core/workflow/workflow.service.ts: step.permission': stepPermissions,
  // An approved SOB's change is made by its approval rule's approver (owner 2026-11-09): the rule's step rights
  'modules/sales/sob.service.ts: s.permission': stepPermissions,
  'core/workflow/workflow.service.ts: `${step.permission}_own`': stepPermissions.map((p) => `${p}_own`),
  // The dashboard's figures: each needs its document's own read right (an order stage, a status figure, a process step kind)
  'modules/dashboard/dashboard.service.ts: p.right': PIPELINE.map((p) => p.right),
  'modules/dashboard/dashboard.service.ts: right': STATUS_FIGURES.flatMap((f) => f.rights),
  'modules/dashboard/dashboard.service.ts: `${k.right}_read`': PROCESS_KINDS.map((k) => `${k.right}_read`),
  // A document's readers (its history, flow, approvals, messages, files): the read rights its type names where it is
  // registered (readRights, read above), a process step's its kind's; a master's readers (its history): the read
  // rights its record type names (registerRecord), a tool's and a production option's their kind's
  'core/documents/documents.service.ts: r': [...readRights, ...STEP_READ_RIGHTS, ...TOOL_READ_RIGHTS, ...OPTION_READ_RIGHTS],
  'modules/process-steps/process-steps.module.ts: STEP_READ_RIGHTS': STEP_READ_RIGHTS,
  'modules/masters/masters.module.ts: TOOL_READ_RIGHTS': TOOL_READ_RIGHTS,
  'modules/masters/masters.module.ts: OPTION_READ_RIGHTS': OPTION_READ_RIGHTS,
  // A quotation review's page: its readers and its reviewers (its type's read rights)
  'modules/purchasing/purchasing.controller.ts: QR_READERS': QR_READERS,
  // Phase S2 (src/compat/inventory): the same rights as the platform routes they answer through
  'compat/inventory/mr/compat-mr.controller.ts: MR_READERS': MR_READERS,
  // S5c: the earlier-RFQ panel of a re-order / order-increase MR: the MR's readers
  'compat/inventory/rfq/compat-earlier-rfq.controller.ts: MR_READERS': MR_READERS,
  'compat/inventory/rfq/compat-earlier-rfq.controller.ts: r': MR_READERS,
  'compat/inventory/mr/compat-mr.controller.ts: BUYERS': BUYERS,
  'modules/stock/mr.controller.ts: BUYERS': BUYERS,
  'compat/inventory/rfq/compat-quotation-review.controller.ts: QR_READERS': QR_READERS,
  'compat/inventory/rfq/compat-rfq-activity.controller.ts: QR_READERS': QR_READERS,
  'compat/inventory/stock/compat-reorder.controller.ts: PROJECTED_READERS': PROJECTED_READERS,
  // S5c: the user pickers take the pick right or the read right; a review's fallback options its readers
  'compat/admin/compat-users.controller.ts: USER_PICKERS': ['user_pick', 'user_read'],
  'compat/inventory/whatsapp/compat-whatsapp-web.controller.ts: GROUP_READERS': ['settings_manage', 'supplier_create', 'supplier_update'],
  'modules/purchasing/quotation-review.service.ts: r': QR_READERS,
  'modules/purchasing/quotation-review.service.ts: QR_READERS[0]': [QR_READERS[0]],
  'compat/inventory/masters/compat-items.controller.ts: ITEM_PICKERS': ITEM_PICKERS,
  // Report 2026-12-01: the item forms' boxes of Paper Quality, Paper Mill, HSN Codes and Item Groups, for whoever picks items
  'compat/inventory/masters/compat-item-masters.controller.ts: ITEM_PICKERS': ITEM_PICKERS,
  // The Machine form's Machine Type box (0215): whoever reads or edits machines, or reads the type master
  "compat/inventory/masters/compat-machine-types.controller.ts: ['machine_read', 'machine_create', 'machine_update', 'machineType_read']": ['machine_read', 'machine_create', 'machine_update', 'machineType_read'],
  // A Holiday List box (0234): the list's readers, whoever reads or edits machines, or keeps the organisation (company, plant)
  "compat/inventory/masters/compat-holiday-lists.controller.ts: ['holidayList_read', 'machine_read', 'machine_create', 'machine_update', 'org_manage']": ['holidayList_read', 'machine_read', 'machine_create', 'machine_update', 'org_manage'],
  // A Stock Entry form's type box (P4): the entries' readers and makers, or the master's readers
  "compat/inventory/stock/compat-stock-entries.controller.ts: ['stockEntry_read', 'stockEntry_create', 'stockEntryType_read']": ['stockEntry_read', 'stockEntry_create', 'stockEntryType_read'],
  // A Stock Entry's steps (submit, approve, reject, post, cancel, amend): any of their rights at the route, each step's own in the service
  "compat/inventory/stock/compat-stock-entries.controller.ts: ['stockEntry_update', 'stockEntry_approve', 'stockEntry_post', 'stockEntry_create']": ['stockEntry_update', 'stockEntry_approve', 'stockEntry_post', 'stockEntry_create'],
  // A supplier's or client's Address & Contacts (0217): either party's right at the route, the kind's own in the controller
  'compat/inventory/masters/compat-party-masters.controller.ts: PARTY_READERS': ['supplier_read', 'client_read'],
  'compat/inventory/masters/compat-party-masters.controller.ts: PARTY_EDITORS': ['supplier_update', 'client_update'],
  // The Payment Term options (0216): the Payment Term and Payment Terms Template masters' readers and makers
  'compat/inventory/masters/compat-party-masters.controller.ts: TERM_OPTION_READERS': ['paymentTerm_read', 'paymentTerm_create', 'paymentTerm_update', 'paymentTermsTemplate_read', 'paymentTermsTemplate_create', 'paymentTermsTemplate_update'],
  // A Stock Entry form's boxes (its places, its items): whoever makes or changes the entries
  "compat/inventory/stock/compat-stock-entries.controller.ts: ['stockEntry_create', 'stockEntry_update']": ['stockEntry_create', 'stockEntry_update'],
  // The Price List box of the party, item group and item price forms (0219): the lists' readers, or whoever reads those forms
  "compat/inventory/masters/compat-item-masters.controller.ts: ['priceList_read', 'itemPrice_read', 'client_read', 'supplier_read', 'itemGroup_read']": ['priceList_read', 'itemPrice_read', 'client_read', 'supplier_read', 'itemGroup_read'],
  // A selling rate from the Item Prices (0219): their readers, the product's, or whoever takes customer POs
  "compat/inventory/masters/compat-item-masters.controller.ts: ['itemPrice_read', 'product_read', 'orderreceivedreport_create', 'orderreceivedreport_update']": ['itemPrice_read', 'product_read', 'orderreceivedreport_create', 'orderreceivedreport_update'],
  // The floor confirms a Material Issue (owner 2026-12-13): the store's posting right or production's
  "compat/inventory/stock/compat-stock-documents.controller.ts: [POST, 'jobcardgenerate_update']": ['stock_post', 'jobcardgenerate_update'],
  // S5b: the QC route reached by the inspector or the receiver (told why his own receipt is refused)
  'compat/inventory/receiving/compat-grn.controller.ts: QC_OR_RECEIVER': QC_OR_RECEIVER,
  // S5b: the department and designation pickers (lead decision 2026-10-31)
  'compat/admin/compat-people.controller.ts: DEPARTMENT_PICKERS': DEPARTMENT_PICKERS,
  'compat/admin/compat-people.controller.ts: DESIGNATION_PICKERS': DESIGNATION_PICKERS,
  'compat/inventory/masters/compat-supplier.controller.ts: PARTY_PICKERS': PARTY_PICKERS,
  'compat/inventory/masters/compat-vendor.controller.ts: PARTY_PICKERS': PARTY_PICKERS,
  // A document's files: the rights of its own type (write; own: on one's own)
  'integration/document-rights.ts: r.write': Object.values(DOC_RIGHTS).map((d) => d.write),
  'integration/document-rights.ts: r.own': Object.values(DOC_RIGHTS).flatMap((d) => (d.own ? [d.own] : [])),
  'integration/document-rights.ts: r.also': Object.values(DOC_RIGHTS).flatMap((d) => (d.also ? [d.also] : [])),
  // The Pending Qty report: any one of its rights, as the current app
  'modules/reports/reports.controller.ts: PENDING_READ': PENDING_READ,
  // The same through the current screens' paths (src/compat/admin)
  'compat/admin/compat-reports.controller.ts: PENDING_READ': PENDING_READ,
  // The forms' duplicate check: the users admin's collection's own read right
  'compat/admin/compat-other.controller.ts: check.right': ['user_read', 'role_read', 'department_read', 'designation_read'],
  // One item's projected stock: any one of its readers' rights, as the current app
  'modules/stock/reorder.controller.ts: PROJECTED_READERS': PROJECTED_READERS,
  // The MR and quotation review lists (and their exports): any one of their document type's read rights
  'modules/stock/mr.controller.ts: MR_READERS': MR_READERS,
  // An MR line's earlier quotes: any one of the buyers' rights, as the current app
  'modules/purchasing/rfq.controller.ts: EARLIER_QUOTE_READERS': EARLIER_QUOTE_READERS,
  // The app shell's master preload (lead decision 2026-11-01): each master's read right, or its pick right (every role)
  'compat/orders/masters/compat-masters.controller.ts: [`${spec.right}_read`, `${spec.right}_pick`]': MASTER_PICK_RIGHTS.flatMap(([r]) => [`${r}_read`, `${r}_pick`]),
  // A preload list with only the pick right: the master's read right decides whether the whole list is answered
  'compat/inventory/masters/pick.ts: readRight': ['item_read', 'supplier_read', ...MASTER_PICK_RIGHTS.map(([r]) => `${r}_read`)],
  // The current screens' masters (src/compat/orders): each master's own create / read / update right (paper types,
  // categories, order modes, clients, products, machines, a production option kind's, a tool kind's)
  'compat/orders/masters/compat-masters.controller.ts: `${spec.right}_read`': [...kindRights(['paperType', 'category', 'orderMode', 'client', 'product', 'machine'], ['read']), ...optionRights, ...toolRights],
  'compat/orders/masters/compat-masters.controller.ts: `${spec.right}_create`': [...kindRights(['paperType', 'category', 'orderMode', 'client', 'product', 'machine'], ['create']), ...optionRights, ...toolRights],
  'compat/orders/masters/compat-masters.controller.ts: `${spec.right}_update`': [...kindRights(['paperType', 'category', 'orderMode', 'client', 'product', 'machine'], ['update']), ...optionRights, ...toolRights],
  // The Job Sheet form's artwork picker of the current screens: any one of its readers' rights, as the current app
  'compat/orders/artwork/compat-artwork.controller.ts: PICKER_READERS': PICKER_READERS,
  // The current screens' process steps: the step kind's own rights (printingPlate_read, dieDrawing_delete …)
  'compat/orders/process-steps/compat-process-steps.controller.ts: stepRight(kind, action)': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: `${right}_read`': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: `${right}_create`': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: `${right}_update`': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: `${right}_delete`': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: stepRight(kind, \'create\')': stepRights,
  'compat/orders/process-steps/compat-process-steps.controller.ts: stepRight(\'die_drawing\', \'update\')': ['dieDrawing_update'],
  'compat/orders/production/compat-production.controller.ts: stepRight(kind, \'create\')': stepRights,
  // Not checks of their own: the right a route's @RequirePermission names (read above; several: any one of them), the
  // rights a report passes for its plant scope (the ones its route names), and comparing two people's grants
  'modules/auth/auth.guard.ts: p': [],
  'core/authz/data-scope.ts: r': [],
  'core/authz/grants.ts: t.permission': [],
  // Whether an editor holds the rights they put on a role (the rights given, not a check of a right)
  'modules/users/roles.service.ts: p': [],
};

const unresolved = sites.filter((s) => !s.values);
const keyOf = (s: { file: string; text: string }) => `${s.file}: ${s.text}`;
const checked = new Set([
  ...sites.flatMap((s) => s.values ?? []),
  ...unresolved.flatMap((s) => DERIVED[keyOf(s)] ?? []),
]);

describe('the permission catalogue', () => {
  test('the code is read: the rights of routes, services and helpers are found', () => {
    expect(sites.length).toBeGreaterThan(150);
    for (const right of ['materialRequisition_read', 'orderreceivedreport_update', 'grn_qc_own', 'stock_update', 'stockAdjustment_approve', 'user_impersonate', 'audit_read', 'deletelogs_read']) expect(checked).toContain(right);
    expect(stepPermissions).toEqual(expect.arrayContaining(['materialRequisition_approve', 'stockAdjustment_approve']));
    // Each document type's readers, where it is registered
    expect(readRights).toEqual(expect.arrayContaining(['materialRequisition_read', 'rfq_read', 'quotationReview_approve', 'stock_read', 'jobcardgenerate_read', 'dispatch_read']));
    // Each master's readers, where its record type is registered (registerRecord)
    expect(readRights).toEqual(expect.arrayContaining(['item_read', 'supplier_read', 'paperType_read', 'category_read', 'orderMode_read', 'client_read', 'product_read', 'machine_read']));
    for (const right of ['user_pick', 'settings_read', 'dieDrawing_read']) expect(checked).toContain(right);
  });

  test('every check the code makes is worked out, or named in DERIVED (with what it stands for)', () => {
    expect(unresolved.map(keyOf).filter((k) => !(k in DERIVED))).toEqual([]);
    // And DERIVED names only checks that still exist
    expect(Object.keys(DERIVED).filter((k) => !unresolved.some((s) => keyOf(s) === k))).toEqual([]);
  });

  test('every right the platform checks is in the catalogue', () => {
    expect([...checked].filter((p) => !isKnownRight(p)).sort()).toEqual([]);
  });

  test('the catalogue lists only rights the platform checks', () => {
    expect(RIGHTS.map((r) => r.key).filter((k) => !checked.has(k)).sort()).toEqual([]);
  });

  test('the words of a right say what it allows: the order\'s update right also reopens an order for dispatch (owner decision 2026-10-31)', () => {
    expect(RIGHTS.find((r) => r.key === 'orderreceivedreport_update')).toMatchObject({ module: 'Sales', label: 'Edit, complete and reopen orders' });
    // The route that reopens an order for dispatch is checked with it
    expect(sites.some((s) => s.file === 'modules/sales/sales.controller.ts' && (s.values ?? []).includes('orderreceivedreport_update'))).toBe(true);
  });

  test('each right once, a module and words for it; an "_own" right names the right it goes with, which is listed', () => {
    const keys = RIGHTS.map((r) => r.key);
    expect(keys.length).toBe(new Set(keys).size);
    expect(RIGHTS.filter((r) => !r.module || !r.label)).toEqual([]);
    const own = RIGHTS.filter((r) => r.key.endsWith('_own'));
    expect(own.map((r) => [r.key, r.base])).toEqual(own.map((r) => [r.key, r.key.replace(/_own$/, '')]));
    expect(own.filter((r) => !isKnownRight(r.base as string))).toEqual([]);
    expect(own.map((r) => r.key).sort()).toEqual(['grn_qc_own', 'materialRequisition_approve_own', 'materialRequisition_substitute_own', 'quotationReview_approve_own', 'stockAdjustment_approve_own', 'stockEntry_approve_own']);
  });

  test('by module: an "_own" right right after its base right; nothing lost', () => {
    const modules = catalogueByModule();
    expect(modules.map((m) => m.module)).toEqual(['Administration', 'Masters', 'Sales', 'Production', 'Inventory', 'Dispatch', 'Dashboard', 'Reports']);
    const inventory = modules.find((m) => m.module === 'Inventory')!.rights.map((r) => r.key);
    expect(inventory.slice(inventory.indexOf('grn_qc'), inventory.indexOf('grn_qc') + 2)).toEqual(['grn_qc', 'grn_qc_own']);
    expect(modules.find((m) => m.module === 'Inventory')!.rights.find((r) => r.key === 'grn_qc')).toMatchObject({ own: 'grn_qc_own' });
    expect(modules.flatMap((m) => m.rights).length).toBe(RIGHTS.length);
  });

  test("a role's rights: known ones only, never '*', once each", () => {
    expect(roleRightsOf([' stock_read', 'stock_read', 'grn_qc'])).toEqual(['grn_qc', 'stock_read']);
    expect(() => roleRightsOf(['*'])).toThrow('Every right ("*") comes only with the role named Super Admin');
    expect(() => roleRightsOf(['stock_read', 'stock_fly', 7])).toThrow('Not a right the platform checks: stock_fly, 7 (the list: GET /admin/permissions)');
    expect(() => roleRightsOf('stock_read')).toThrow("A role's rights are a list of right names");
  });
});
