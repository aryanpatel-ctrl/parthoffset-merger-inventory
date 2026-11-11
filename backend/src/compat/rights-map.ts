import { MASTER_PICK_RIGHTS, RIGHTS } from '../modules/users/domain/permission-catalogue';

/**
 * The platform's rights and the current app's permission keys (pure: no database). The screens build their menus,
 * route guards and buttons from the current keys (frontend/src/Admin/routesRegistry.js, navigation/inventoryMenu.js,
 * hooks/usePermission.js); the platform checks its own rights (src/modules/users/domain/permission-catalogue.ts).
 * Most names are the same; this map lists the ones that differ.
 *
 * One entry: holding the platform right lets a user do what each of the current keys allowed there. So
 *   - toCurrentKeys (the answer to the screens: GET /compat/admin/auth/currentUser): every held right becomes its
 *     entry's current keys (a right with no entry keeps its own name, the same in both apps);
 *   - toPlatformRights (current keys in: the browser-test server's /create-user, a role's rights in the current app's
 *     words): every current key becomes each platform right whose entry lists it (a key with no entry that is a
 *     platform right keeps its name; any other key is not a platform right and is dropped, see UNMAPPED_CURRENT_KEYS).
 * A current key listed under a platform right that also allows more (broadens: true) gives that more as well when
 * read in (e.g. vendorRFQ_cancel needs rfq_create, which also makes RFQs). These are named in docs/compat-routes.md for
 * the owner (data move).
 */
export interface RightPair {
  platform: string;
  current: string[];
  /** Reading the current keys in gives more than they allowed (the platform bundles the action with others) */
  broadens?: boolean;
  note: string;
}

/** Masters whose deactivation is their _update right on the platform (the current app's _delete) */
const MASTERS_WITH_STATUS = ['supplier', 'paperType', 'category', 'orderMode', 'client', 'product', 'machine', 'coating', 'lamination', 'binding', 'pesting', 'offsetDie', 'embossBlock', 'foilsBlock'];

export const RIGHT_PAIRS: RightPair[] = [
  // Administration
  { platform: 'settings_read', current: ['inventorySettings_read'], note: 'reading settings (data-move rule 2026-10-31)' },
  { platform: 'settings_manage', current: ['inventorySettings_update'], note: 'changing settings' },
  { platform: 'org_manage', current: ['inventoryLocation_read', 'inventoryLocation_create', 'inventoryLocation_update', 'inventoryLocation_delete'], broadens: true, note: 'storage locations are organisation levels (also companies and plants)' },
  { platform: 'shift_read', current: ['shift_read'], note: 'the Shifts screen' },
  { platform: 'reason_read', current: ['reason_read'], note: 'the Reasons screen' },
  { platform: 'reason_create', current: ['reason_create'], note: 'the Reasons screen' },
  { platform: 'reason_update', current: ['reason_update'], note: 'the Reasons screen' },
  { platform: 'floorPerson_read', current: ['floorPerson_read'], note: 'the Floor People screen' },
  { platform: 'floorPerson_create', current: ['floorPerson_create'], note: 'the Floor People screen' },
  { platform: 'floorPerson_update', current: ['floorPerson_update'], note: 'the Floor People screen' },
  { platform: 'operationStandard_read', current: ['operationStandard_read'], note: 'the Operation Standards screen' },
  { platform: 'operationStandard_update', current: ['operationStandard_update'], note: 'the Operation Standards screen' },
  { platform: 'materialRule_read', current: ['materialRule_read'], note: 'the Material Rules screen' },
  { platform: 'materialRule_create', current: ['materialRule_create'], note: 'the Material Rules screen' },
  { platform: 'materialRule_update', current: ['materialRule_update'], note: 'the Material Rules screen' },
  { platform: 'materialRule_approve', current: ['materialRule_approve'], note: 'the Material Rules screen' },
  { platform: 'routing_read', current: ['routing_read'], note: 'the Routings screen' },
  { platform: 'routing_create', current: ['routing_create'], note: 'the Routings screen' },
  { platform: 'routing_update', current: ['routing_update'], note: 'the Routings screen' },
  { platform: 'workflow_manage', current: ['workflow_manage'], note: 'the Approval Rules screen' },
  { platform: 'shift_create', current: ['shift_create'], note: 'the Shifts screen' },
  { platform: 'shift_update', current: ['shift_update'], note: 'the Shifts screen' },
  { platform: 'user_update', current: ['user_update', 'user_delete'], broadens: true, note: 'a user is deactivated, never deleted (user_update)' },
  { platform: 'role_read', current: ['role_read', 'permission_read'], note: 'the rights list is read with role_read (GET /admin/permissions)' },
  { platform: 'role_update', current: ['role_update', 'role_delete'], broadens: true, note: 'a role is deactivated, never deleted' },
  { platform: 'department_update', current: ['department_update', 'department_delete'], broadens: true, note: 'deactivated, never deleted' },
  { platform: 'designation_update', current: ['designation_update', 'designation_delete'], broadens: true, note: 'deactivated, never deleted' },
  { platform: 'deletelogs_read', current: ['deletelogs_read', 'deleteLogs_read'], note: 'the Audit Logs screen (both spellings of the current app)' },
  // Masters: one item master for every item type
  { platform: 'item_read', current: ['paper_read', 'inkAndChemical_read'], broadens: true, note: 'one item master (paper, ink & chemical, films, packing, other)' },
  { platform: 'item_create', current: ['paper_create', 'inkAndChemical_create'], broadens: true, note: 'one item master' },
  { platform: 'item_update', current: ['paper_update', 'paper_delete', 'inkAndChemical_update', 'inkAndChemical_delete'], broadens: true, note: 'one item master; deactivated with _update' },
  ...MASTERS_WITH_STATUS.map((m): RightPair => ({ platform: `${m}_update`, current: [`${m}_update`, `${m}_delete`], broadens: true, note: 'deactivated with _update (docs/masters-compat.md)' })),
  // A vendor (job work, tooling) is a supplier with the role tooling on the platform (owner decision 2026-10-30)
  { platform: 'supplier_read', current: ['vendor_read'], note: 'vendors are tooling suppliers (one supplier master)' },
  { platform: 'supplier_create', current: ['vendor_create'], note: 'vendors are tooling suppliers (one supplier master)' },
  { platform: 'supplier_update', current: ['vendor_update', 'vendor_delete', 'supplierTerms_manage'], broadens: true, note: 'vendors are tooling suppliers; deactivated with _update' },
  // Sales: the current app's two spellings of the order's rights
  ...['read', 'create', 'update', 'delete'].map((a): RightPair => ({ platform: `orderreceivedreport_${a}`, current: [`orderreceivedreport_${a}`, `orderReceived_${a}`], note: 'both spellings of the current app' })),
  // Inventory
  { platform: 'stock_read', current: ['inventoryStock_read', 'materialIssue_read', 'stockTransfer_read'], broadens: true, note: 'stock, the ledger, issues and transfers are read as stock' },
  {
    platform: 'stock_post',
    current: ['inventoryStock_adjust', 'materialIssue_create', 'materialIssue_update', 'materialIssue_issue', 'materialIssue_cancel', 'stockTransfer_create', 'stockTransfer_update', 'stockTransfer_post', 'stockTransfer_delete'],
    broadens: true,
    note: 'issues, returns from production, transfers and scrap are stock postings',
  },
  { platform: 'stock_update', current: ['inventoryStock_update'], note: 'reorder levels' },
  { platform: 'stockPeriod_close', current: ['stockPeriod_close'], note: 'closing stock periods (new: the current app had none)' },
  { platform: 'orderreceivedreport_credit', current: ['orderreceivedreport_credit'], note: 'releasing an order over its client\'s credit limit (new: the current app had none)' },
  { platform: 'stockPeriod_reopen', current: ['stockPeriod_reopen'], note: 'reopening a closed stock period (new)' },
  { platform: 'materialRequisition_update', current: ['materialRequisition_update', 'materialRequisition_cancel', 'materialRequisition_delete'], broadens: true, note: 'edit, submit, cancel and close MRs' },
  { platform: 'materialRequisition_approve_own', current: ['materialRequisition_approveOwn'], note: 'own-work right' },
  { platform: 'rfq_read', current: ['vendorRFQ_read'], note: 'RFQs' },
  { platform: 'rfq_create', current: ['vendorRFQ_create', 'vendorRFQ_cancel', 'vendorRFQ_delete'], broadens: true, note: 'making and cancelling RFQs' },
  { platform: 'rfq_send', current: ['vendorRFQ_update'], note: 'send, remind, deadline, suppliers (the current app\'s vendorRFQ_update)' },
  { platform: 'rfq_quote', current: ['vendorRFQ_update'], note: 'recording quotes (the current app\'s vendorRFQ_update)' },
  { platform: 'quotationReview_approve_own', current: ['quotationReview_approveOwn'], note: 'own-work right' },
  { platform: 'purchaseOrder_update', current: ['purchaseOrder_update', 'purchaseOrder_cancel', 'purchaseOrder_delete', 'purchaseOrder_approve'], broadens: true, note: 'edit, hold and cancel POs; no PO approval on the platform, so the current app\'s purchaseOrder_approve (its PO page\'s Close short and Hold) is this right (S5c)' },
  { platform: 'grn_create', current: ['grn_create', 'grn_update'], broadens: true, note: 'GRNs and gate entries: make, send to QC, cancel' },
  { platform: 'grn_qc_own', current: ['grn_qcOwn'], note: 'own-work right' },
  { platform: 'stockAdjustment_update', current: ['stockAdjustment_update', 'stockAdjustment_delete'], broadens: true, note: 'edit, submit, cancel' },
  { platform: 'stockAdjustment_approve_own', current: ['stockAdjustment_approveOwn'], note: 'own-work right' },
  { platform: 'inventoryAudit_update', current: ['inventoryAudit_update', 'inventoryAudit_delete'], broadens: true, note: 'stock counts: count, submit, cancel' },
  // Dashboard and reports (lead decisions 2026-10-31)
  { platform: 'dashboard_read', current: ['dashboard_read', 'inventoryDashboard_read'], broadens: true, note: "the inventory dashboard is the dashboard's inventory figures (each still under its document's read right)" },
  // The report pages are the documents' own lists (owner decision 2026-10-30): a report key is the document's read right
  ...[
    ['salesOrderBooking_read', ['salesOrderBookingReport_read']], ['artWork_read', ['artWorkReport_read']],
    ['jobSheetPreparation_read', ['jobSheetPreparationReport_read', 'jobSheetReport_read']], ['jobcardgenerate_read', ['jobcardgeneratereport_read']],
    ['foils_read', ['foilsReport_read']], ['emboss_read', ['embossReport_read']], ['dieDrawing_read', ['dieDrawingReport_read']],
    ['printingPlate_read', ['printingPlateReport_read']], ['coatingPlate_read', ['coatingPlateReport_read']],
  ].map(([platform, reports]): RightPair => ({ platform: platform as string, current: [platform as string, ...(reports as string[])], broadens: true, note: "the report is the document's own list: its read right (the documents' pages too)" })),
];

/**
 * Keys every signed-in user holds on the screens: what the platform opens to anyone signed in (the notifications,
 * lead decision 2026-10-31: the screens' /notifications route asks notification_read)
 */
export const SIGNED_IN_KEYS: readonly string[] = ['notification_read'];

/**
 * Current keys the platform has no right for (the feature works another way there, or waits for an owner decision):
 * dropped when read in, never answered to the screens
 */
export const UNMAPPED_CURRENT_KEYS: Record<string, string> = {
  vendorRFQ_approve: "the RFQ's own select / generate PO: the quotation review chooses (quotationReview_approve)",
  debitNote_create: 'no manual debit notes (owner rule)',
  salesOrderBooking_create: 'an SOB is made when its order is completed',
  materialRequisition_substitute_signoff: 'no substitutes on the platform yet',
  notification_read: 'anyone signed in reads their notifications (SIGNED_IN_KEYS: every user holds it on the screens)',
  impersonationLog_read: 'question: impersonations are in the user\'s change log (audit_read)',
};

/**
 * Rights every role gets when the current app's roles are moved (src/data-move/steps/org-people.ts, docs/data-move-rules.md):
 * the pickers on forms, open to anyone signed in in the current app. The browser-test server gives them to the roles it
 * makes from current keys too, as a moved role has them
 */
export const EVERY_ROLE_RIGHTS = ['user_pick', 'item_pick', 'supplier_pick', 'department_pick', 'designation_pick', ...MASTER_PICK_RIGHTS.map(([right]) => `${right}_pick`)];

const BY_PLATFORM = new Map<string, string[]>();
for (const p of RIGHT_PAIRS) BY_PLATFORM.set(p.platform, [...new Set([...(BY_PLATFORM.get(p.platform) ?? []), ...p.current])]);
const BY_CURRENT = new Map<string, string[]>();
for (const p of RIGHT_PAIRS) for (const c of p.current) BY_CURRENT.set(c, [...new Set([...(BY_CURRENT.get(c) ?? []), p.platform])]);
const PLATFORM_RIGHTS = new Set(RIGHTS.map((r) => r.key));

/** Platform rights → the current app's keys (sorted, no duplicates) */
export const toCurrentKeys = (rights: Iterable<string>): string[] => {
  const out = new Set<string>();
  for (const r of rights) for (const k of BY_PLATFORM.get(r) ?? [r]) out.add(k);
  return [...out].sort();
};

/** The current app's keys → platform rights (sorted, no duplicates; keys with no platform right dropped) */
export const toPlatformRights = (keys: Iterable<string>): string[] => {
  const out = new Set<string>();
  for (const k of keys) {
    const mapped = BY_CURRENT.get(k);
    if (mapped) mapped.forEach((r) => out.add(r));
    else if (PLATFORM_RIGHTS.has(k)) out.add(k);
  }
  return [...out].sort();
};

/** Every current key a Super Admin holds (the current app gives it every permission: auth.controller.js currentUser) */
export const allCurrentKeys = (): string[] => [...new Set([...toCurrentKeys(PLATFORM_RIGHTS), ...SIGNED_IN_KEYS])].sort();
