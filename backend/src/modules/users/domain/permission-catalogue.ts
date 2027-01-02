import { TOOL_KINDS } from '../../masters/domain/production-masters';
import { PROCESS_OPTION_KINDS } from '../../masters/process-options.service';
import { STEP_KINDS } from '../../process-steps/domain/process-step-rules';

/**
 * The tool kinds with rights of their own: the plates' are their process steps' (printingPlate_*, coatingPlate_*), and
 * a kind kept under the Tool master's own rights (Spot UV Film: machine_*, listed with the machines) is not listed twice
 */
const MASTER_TOOL_KINDS = Object.values(TOOL_KINDS).filter((k) => k.right !== 'machine' && !Object.values(STEP_KINDS).some((st) => st.right === k.right));

/**
 * The rights the platform checks (domain: no database), for the role screens: each with its module and what it
 * allows, and an "_own" right with the right it goes with (acting on your own document: approving the MR you raised,
 * reviewing the quotation you sent, the QC of goods you received, approving your own stock adjustment). The names are
 * the current app's. A test reads the code and fails when a right is checked that is not listed here, or listed
 * but never checked (test/unit/permission-catalogue.test.ts). The rights of production options, tools and process
 * steps come from their kinds, so a new kind brings its rights.
 * '*' is not a right: the all-rights role (Super Admin) holds every one.
 */
export interface RightDef {
  key: string;
  module: string;
  label: string;
  /** An "_own" right: the right it goes with (needed as well) */
  base?: string;
}

type Action = 'create' | 'read' | 'update' | 'delete';
const VERB: Record<Action, string> = { read: 'See', create: 'Create', update: 'Edit', delete: 'Cancel' };

const rights = (module: string, list: [key: string, label: string][]): RightDef[] => list.map(([key, label]) => ({ key, module, label }));
const kindRights = (module: string, right: string, label: string, actions: Action[]): RightDef[] => actions
  .map((a) => ({ key: `${right}_${a}`, module, label: `${VERB[a]} ${label}` }));
const own = (module: string, base: string, label: string): RightDef => ({ key: `${base}_own`, module, label, base });

/** The masters with a pick right (their platform right and what they are): MASTER_PICK_RIGHTS */
export const MASTER_PICK_RIGHTS: readonly [string, string][] = [
  ['paperType', 'paper types'], ['category', 'categories'], ['orderMode', 'order modes'], ['client', 'clients'], ['product', 'products'], ['machine', 'machines'],
  // Owner 2026-11-21: the reasons a form offers (rate change, cancel …) are the Reasons master's
  ['reason', 'reasons'],
  ...Object.entries(PROCESS_OPTION_KINDS).map(([kind, label]): [string, string] => [kind, `${label.toLowerCase()}s`]),
  ...MASTER_TOOL_KINDS.map((k): [string, string] => [k.right, `${k.label.toLowerCase()}s`]),
];

export const RIGHTS: RightDef[] = [
  ...rights('Administration', [
    ['org_manage', 'Manage companies, plants and storage locations'],
    ['settings_read', 'See settings'],
    ['settings_manage', 'Change settings'],
    ['workflow_manage', 'Set approval rules'],
    ['access_manage', "Give and take away roles and a user's own extra or revoked rights (only rights you hold yourself)"],
    ['user_read', 'See users and their sessions'],
    ['user_pick', 'Pick users in forms: the names of active users'],
    ['user_create', 'Create users'],
    ['user_update', 'Edit users, deactivate them, set temporary passwords, end their sessions'],
    ['user_impersonate', 'Act as another user (never one with rights you do not hold)'],
    ['role_read', 'See roles and the list of rights'],
    ['role_create', 'Create roles'],
    ['role_update', 'Edit and deactivate roles'],
    ['department_read', 'See departments'],
    ['department_pick', 'Pick departments in forms: their names'],
    ['department_create', 'Create departments'],
    ['department_update', 'Edit and deactivate departments'],
    ['designation_read', 'See designations'],
    ['designation_pick', 'Pick designations in forms: their names'],
    ['designation_create', 'Create designations'],
    ['designation_update', 'Edit and deactivate designations'],
    ['deletelogs_read', 'Open Audit Logs: who changed what, your own changes'],
    ['audit_read', "Everyone's changes in Audit Logs (with deletelogs_read), every record's change history and the counts, for the whole tenant (a document's readers see its own history without it)"],
    ['messageLog_read', 'See the whole message log (every email and WhatsApp sent, not sent and why) and export it'],
    ['event_read', 'See the event monitor: events between modules and messages that failed, are retried or wait too long, with their errors'],
    ['event_retry', 'Send a failed event again from the event monitor'],
    // Owner 2026-11-30: everyone else's notifications are a right of their own (each user always reads their own)
    ['notification_read_all', "See everyone's notifications, and get the ones addressed to no one"],
  ]),
  ...rights('Masters', [
    ['item_read', 'See items'], ['item_pick', 'Pick items in forms: the codes and names of active items'], ['item_create', 'Create items'], ['item_update', 'Edit items'],
    // Master › Units (every unit box offers the active ones to everyone signed in; these are for the master itself)
    ['unit_read', 'See units of measure and their history'], ['unit_create', 'Create units of measure'], ['unit_update', 'Edit and deactivate units of measure'],
    // The item master's own masters (report 2026-12-01; the item forms' boxes offer their active rows to everyone who picks items)
    ['itemAttribute_read', 'See item attributes (paper quality, mill, GSM, size …) with their values and history'], ['itemAttribute_create', 'Create item attributes'],
    ['itemAttribute_update', 'Edit item attributes and their values, merge a value into another, and disable them'],
    ['itemTaxTemplate_read', 'See item tax templates (GST rates)'], ['itemTaxTemplate_create', 'Create item tax templates'], ['itemTaxTemplate_update', 'Edit and disable item tax templates'],
    ['hsn_read', 'See GST HSN codes and their taxes'], ['hsn_create', 'Create GST HSN codes'], ['hsn_update', 'Edit GST HSN codes\' words and taxes, and disable them'],
    ['itemGroup_read', 'See the item group tree'], ['itemGroup_create', 'Create item groups'], ['itemGroup_update', 'Edit, move and disable item groups, their defaults and taxes'],
    // Price List and Item Price (ERPNext's; the party forms' box offers the enabled lists to whoever edits clients or suppliers)
    ['priceList_read', 'See price lists'], ['priceList_create', 'Create price lists'], ['priceList_update', 'Edit, enable and disable price lists'],
    ['itemPrice_read', 'See item prices (a product\'s selling prices, an item\'s buying prices)'], ['itemPrice_create', 'Add item prices'], ['itemPrice_update', 'Change, end and remove item prices'],
    ['supplier_read', 'See suppliers'], ['supplier_pick', 'Pick suppliers in forms: the codes and names of active suppliers'], ['supplier_create', 'Create suppliers'], ['supplier_update', 'Edit suppliers'],
    // Payment Term and Payment Terms Template, as ERPNext (report 2026-12-01 item 12; the forms' boxes offer the active
    // templates to everyone signed in)
    ['paymentTerm_read', 'See Payment Terms and their history'], ['paymentTerm_create', 'Create Payment Terms'], ['paymentTerm_update', 'Edit and disable Payment Terms'],
    ['paymentTermsTemplate_read', 'See Payment Terms Templates and their history'], ['paymentTermsTemplate_create', 'Create Payment Terms Templates'],
    ['paymentTermsTemplate_update', 'Edit Payment Terms Templates (their schedule) and disable them'],
    ['paperType_read', 'See paper types'], ['paperType_create', 'Create paper types'], ['paperType_update', 'Edit paper types'],
    ['category_read', 'See categories'], ['category_create', 'Create categories'], ['category_update', 'Edit categories'],
    ['orderMode_read', 'See order modes'], ['orderMode_create', 'Create order modes'], ['orderMode_update', 'Edit order modes'],
    ['client_read', 'See clients'], ['client_create', 'Create clients'], ['client_update', 'Edit clients'],
    ['product_read', 'See products'], ['product_create', 'Create products'], ['product_update', 'Edit products'],
    ['machine_read', 'See machines'], ['machine_create', 'Create machines'], ['machine_update', 'Edit machines'],
    // A tool whose life is used up is refurbished first; who holds this may allow it so many uses more (Master › Tools)
    ['tool_life_allow', 'Allow a tool past its life to be used'],
    // Master › Machine Types (report 2026-12-01; the Machine form's box offers the active ones to whoever edits machines)
    ['machineType_read', 'See machine types and their history'], ['machineType_create', 'Create machine types'], ['machineType_update', 'Edit and deactivate machine types'],
    // Master › Holiday List (ERPNext: Holiday List; 0234): the days off capacity planning skips
    ['holidayList_read', 'See holiday lists and their history'], ['holidayList_create', 'Create holiday lists'], ['holidayList_update', 'Edit and deactivate holiday lists, add weekly holidays'],
    ['routing_read', 'See routings (the operations a category\'s jobs run through)'], ['routing_create', 'Create routings'], ['routing_update', 'Edit routings'],
    ['reason_read', 'See the shop floor\'s reasons (waste, downtime, QC reject, close short, reprint)'], ['reason_create', 'Create reasons'], ['reason_update', 'Edit reasons'],
    ['shift_read', 'See shifts'], ['shift_create', 'Create shifts'], ['shift_update', 'Edit shifts'],
    ['floorPerson_read', 'See shop-floor people'], ['floorPerson_create', 'Add shop-floor people'], ['floorPerson_update', 'Edit shop-floor people'],
    ['operationStandard_read', 'See the standard values per operation (speed, make-ready time and waste, running waste)'],
    ['operationStandard_update', 'Set the standard values per operation and load the manufacturing starting values'],
  ]),
  ...Object.entries(PROCESS_OPTION_KINDS).flatMap(([kind, label]) => kindRights('Masters', kind, `${label.toLowerCase()}s`, ['read', 'create', 'update'])),
  ...MASTER_TOOL_KINDS.flatMap((k) => kindRights('Masters', k.right, `${k.label.toLowerCase()}s`, ['read', 'create', 'update'])),
  // The masters the screens' app shell loads for everyone signed in (lead decision 2026-11-01, as item_pick and
  // supplier_pick): every role holds them; they give the active rows' names and codes only, the records still need _read
  ...MASTER_PICK_RIGHTS.map(([right, label]): RightDef => ({ key: `${right}_pick`, module: 'Masters', label: `Pick ${label} in forms: the names of active ones` })),
  ...rights('Sales', [
    ['orderreceivedreport_read', 'See orders received'], ['orderreceivedreport_create', 'Take orders'],
    // Edit and complete orders, and reopen one fully dispatched ("Reopen for dispatch", owner decision 2026-10-31)
    ['orderreceivedreport_update', 'Edit, complete and reopen orders'], ['orderreceivedreport_delete', 'Cancel orders'],
    // Owner 2026-11-22 (the ERPNext check: a Sales Order's Close): an order the customer needs no more of
    // Report 2026-12-01 item 17: also a Customer PO's Close / Re-open, and Hold / Resume of an order or a Customer PO
    ['orderreceivedreport_close', 'Close an order or Customer PO short, re-open it, or put it on hold and resume it'],
    // Owner 2026-11-22: was the Super Admin's only, on the form (an order's ETC: its days to deliver)
    ['orderreceivedreport_etc', 'Change an order\'s days to deliver (ETC) once it is saved'],
    ['orderreceivedreport_credit', 'Release an order over its client\'s credit limit'],
    ['salesOrderBooking_read', 'See SOBs'], ['salesOrderBooking_update', 'Edit and complete SOBs, update quantities'], ['salesOrderBooking_approve', 'Approve SOBs, when an approval rule asks it'], ['salesOrderBooking_delete', 'Cancel SOBs'],
    ['artWork_read', 'See ArtWorks'], ['artWork_create', 'Make ArtWorks'], ['artWork_update', 'Send ArtWorks and record decisions'],
    ['artWork_delete', 'Cancel ArtWorks'], ['artWork_revert', 'Revert an ArtWork approval'],
    // Rev3 §01 step 05: the prepress lead checks the approval evidence and locks the approved file for production
    ['artWork_lock', 'Lock an approved ArtWork for production (checks the approval evidence)'],
    // Rev3 §01 step 05 / §10: a change after the lock is a change request; it holds the order until it is decided and verified
    ['artWork_change', 'Raise a change request on a locked ArtWork (holds its order)'],
    ['artWork_changeApprove', 'Approve, reject or verify an ArtWork change request (takes the hold off)'],
    // Owner 2026-11-21: what was given by a role's name (Admin, Designer) is a right of its own
    ['completedOrder_edit', 'Change a completed SOB or ArtWork (with a reason)'],
    ['completedStep_edit', 'Change a completed plate, die, foils or emboss step'],
    ['designer_chooseAny', 'Choose any designer on an ArtWork or a process step (without it, a designer chooses only themselves)'],
  ]),
  ...rights('Production', [
    ['jobSheetPreparation_read', 'See Job Sheets'], ['jobSheetPreparation_create', 'Plan Job Sheets'],
    ['jobSheetPreparation_update', 'Edit and complete Job Sheets'], ['jobSheetPreparation_delete', 'Cancel Job Sheets'],
    // The production rights after the Job Sheet (the old team's Job Card rights, kept by name: roles hold them). The Job
    // Card was removed on 2026-12-24; manufacturing is built again step by step and checks these
    ['jobcardgenerate_read', 'See production after the Job Sheet (Job Plans, QC check lists)'], ['jobcardgenerate_create', 'Make a Job Plan from a completed Job Sheet'],
    ['jobcardgenerate_update', 'Change production work (a Job Plan while a draft) and QC check lists'], ['jobcardgenerate_delete', 'Cancel production work'],
    ['jobPlan_approve', 'Approve a Job Plan (not one they made themselves, unless the setting allows it)'],
    ['workOrder_release', 'Release a work order to stores and the shop floor (every release check passed), or take it back to scheduling'],
    ['workOrder_floor', 'Run operations on the shop floor: start, pause and resume, record output, finish, ask floor supply'],
    ['workOrder_qc', 'Record in-process QC: the first sheet of a run, each lot, the recheck of what was held or reworked, and what is decided on finished goods in quarantine'],
    ['workOrder_jobwork', 'Make, send, receive and close job work orders (an operation at a job worker, on a challan)'],
    ['workOrder_downtime', 'Record machine breakdowns and move them through repair, test and release'],
    ['workOrder_extra_issue', 'Approve extra material above the plan and resolve shift handover differences'],
    ['scrap_declare', 'Declare scrap into the scrap yard (a Scrap Note) and cancel one'],
    ['scrap_sell', 'Sell scrap out of the scrap yard (a Scrap Sale) and cancel one'],
    ['workOrder_complete', 'Receive a work order\'s finished goods, complete it, stop it for good and close it'],
  ]),
  ...Object.values(STEP_KINDS).flatMap((k) => kindRights('Production', k.right, `${k.label.toLowerCase()} steps`, ['read', 'create', 'update', 'delete'])),
  ...rights('Inventory', [
    ['stock_read', 'See stock'], ['stock_post', 'Post stock movements'], ['stock_update', 'Set reorder levels'],
    // Stock Settings (ERPNext; 0229, were the stock period's close and reopen)
    ['stock_backdate', 'Create or edit back-dated stock transactions (before the item\'s last movement in that place)'],
    ['stock_frozen_edit', 'Create or edit stock transactions in frozen stock (Stock Frozen Up To, Freeze Stocks Older Than)'],
    ['materialRequisition_read', 'See MRs'], ['materialRequisition_create', 'Raise MRs'], ['materialRequisition_update', 'Edit, submit, cancel and close MRs'],
    ['materialRequisition_approve', 'Review MRs and send them for RFQ'],
    // Owner 2027-01-01: another paper used instead is signed on its own before it is issued
    ['materialRequisition_substitute', 'Sign for another paper used instead of the one asked'],
    // Owner 2026-11-23: incoming material taken for a job no more urgent than the one it was promised to (Review › Stock ▸)
    ['supply_reassign', 'Take incoming material promised to another job, whatever its urgency'],
    ['rfq_read', 'See RFQs'], ['rfq_create', 'Make RFQs'], ['rfq_send', 'Send RFQs and quote links, remind suppliers, change the quote deadline'], ['rfq_quote', 'Record quotes'],
    ['quotationReview_read', 'See quotation reviews'], ['quotationReview_approve', 'Choose suppliers in quotation reviews'],
    ['purchaseOrder_read', 'See POs'], ['purchaseOrder_create', 'Make a PO from an earlier quote (no new RFQ)'], ['purchaseOrder_update', 'Edit, hold and cancel POs'],
    ['purchaseOrder_send', 'Send POs, send them again, remind the supplier of an overdue delivery'],
    ['purchaseOrder_approve', 'Approve POs an Approval Rule stops (e.g. above an amount)'],
    ['grn_read', 'See GRNs and gate entries'], ['grn_create', 'Receive goods (GRNs) and record deliveries at the gate'], ['grn_qc', 'Record QC (and reset a QC not posted), retests and expiry extensions'],
    ['grn_post', 'Post GRNs to stock after their QC'],
    // Owner 2026-12-21 (plan.txt step 25, authorised disposition): a lot is put on a Quality Hold with grn_qc; releasing or
    // rejecting it is its own right
    ['qualityHold_decide', 'Release or reject a lot on a Quality Hold (its disposition)'],
    // Report 2026-12-01 item 20 (ERPNext: Stock Settings' Role Allowed to Over Deliver/Receive): held by no role but the
    // all-rights one at first
    ['overDeliveryReceipt_allow', 'Over deliver or receive beyond the Over Delivery/Receipt Allowance (a GRN or a dispatch), with a reason'],
    ['purchaseReturn_read', 'See purchase returns'], ['purchaseReturn_update', 'Send purchase returns'], ['purchaseReturn_resolve', "Review rejected goods, record the supplier's decision"],
    ['debitNote_read', 'See debit notes'], ['debitNote_settle', 'Settle debit notes'],
    ['debitNote_update', "Record a supplier's dispute of a debit note and its outcome (cancel a disputed one), edit its remarks"],
    // ERPNext's Stock Reconciliation (it was the stock adjustment: its rights keep their names)
    ['stockAdjustment_read', 'See Stock Reconciliations'], ['stockAdjustment_create', 'Make Stock Reconciliations (Opening Stock too)'], ['stockAdjustment_update', 'Edit, submit and cancel Stock Reconciliations'],
    ['stockAdjustment_approve', 'Approve Stock Reconciliations'], ['stockAdjustment_post', 'Post approved Stock Reconciliations'],
    // ERPNext's Stock Entry (Material Receipt, Material Issue, Repack) and its Stock Entry Type master (0230, 0231)
    ['stockEntry_read', 'See Stock Entries'], ['stockEntry_create', 'Make Stock Entries'], ['stockEntry_update', 'Edit, submit and cancel Stock Entries'],
    ['stockEntry_approve', 'Approve Stock Entries'], ['stockEntry_post', 'Post approved Stock Entries'],
    ['stockEntryType_read', 'See Stock Entry Types'], ['stockEntryType_create', 'Add Stock Entry Types'], ['stockEntryType_update', 'Edit and deactivate Stock Entry Types'],
    ['inventoryAudit_read', 'See stock counts'], ['inventoryAudit_create', 'Start stock counts'], ['inventoryAudit_update', 'Count and submit stock counts'],
    ['inventoryAudit_approve', 'Complete stock counts and make their adjustment'],
  ]),
  own('Inventory', 'materialRequisition_approve', 'Review your own MRs'),
  own('Inventory', 'materialRequisition_substitute', 'Sign for another paper you chose yourself'),
  own('Inventory', 'quotationReview_approve', 'Choose suppliers on a quotation review you sent'),
  own('Inventory', 'grn_qc', 'Record the QC of goods you received'),
  own('Inventory', 'stockAdjustment_approve', 'Approve your own Stock Reconciliations'),
  own('Inventory', 'stockEntry_approve', 'Approve your own Stock Entries'),
  ...rights('Dispatch', [
    ['dispatch_read', 'See dispatches'], ['dispatch_create', 'Make dispatches and dispatch them'],
    ['dispatch_update', 'Edit dispatches (a dispatched one: its transport only)'], ['dispatch_delete', 'Cancel dispatches'],
    // Owner 2026-11-22 (the ERPNext check: a Delivery Note's return): pieces a customer sent back, and their cancel
    ['customerReturn_create', 'Record and cancel customer returns'],
    ['shippingLabel_read', 'See and print shipping labels'], ['shippingLabel_create', 'Make shipping labels'],
    ['shippingLabel_update', 'Edit shipping labels'], ['shippingLabel_delete', 'Withdraw shipping labels (kept, read only)'],
    // The old team's Certificate of Analysis (2026-12-21): its own rights, given with the dispatch's (0313)
    ['coa_read', 'See and print Certificates of Analysis'], ['coa_create', 'Make Certificates of Analysis'],
    ['coa_update', 'Edit Certificates of Analysis'], ['coa_delete', 'Cancel Certificates of Analysis (kept, read only)'],
  ]),
  ...rights('Dashboard', [
    ['dashboard_read', "Open the dashboard (each figure also needs its document's own read right)"],
  ]),
  ...rights('Reports', [
    ['pendingQty_read', 'See the Pending Qty report'],
    ['pendingQtyReportUpdated_read', "See the Pending Qty report (the current app's second right for it)"],
    ['pendingQty_update', 'Set a pending quantity to 0, with a reason'],
    ['productWiseProgress_read', 'See Product-Wise Progress'],
    ['inventoryReport_read', 'See stock aging and stock balance'],
  ]),
];

const BY_KEY = new Map(RIGHTS.map((r) => [r.key, r]));

export const isKnownRight = (key: string): boolean => BY_KEY.has(key);
export const rightOf = (key: string): RightDef | undefined => BY_KEY.get(key);

/** The catalogue by module (in the order above), each right with its "_own" right next to it */
export const catalogueByModule = () => {
  const modules: { module: string; rights: (RightDef & { own?: string })[] }[] = [];
  for (const r of RIGHTS.filter((x) => !x.base)) {
    let group = modules.find((m) => m.module === r.module);
    if (!group) modules.push(group = { module: r.module, rights: [] });
    group.rights.push({ ...r, own: BY_KEY.get(`${r.key}_own`)?.base === r.key ? `${r.key}_own` : undefined });
  }
  for (const r of RIGHTS.filter((x) => x.base)) {
    const group = modules.find((m) => m.module === r.module) as (typeof modules)[number];
    group.rights.splice(group.rights.findIndex((x) => x.key === r.base) + 1, 0, r);
  }
  return modules;
};
