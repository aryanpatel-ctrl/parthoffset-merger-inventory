import { EVERY_ROLE_RIGHTS, RIGHT_PAIRS, UNMAPPED_CURRENT_KEYS } from '../compat/rights-map';

/**
 * The pickers every role holds (the compatibility layer's EVERY_ROLE_RIGHTS): users, items, suppliers and the masters
 * the screens' app shell loads for everyone signed in (lead decisions 2026-10-31 and 2026-11-01)
 */
export const PICK_RIGHTS: readonly string[] = EVERY_ROLE_RIGHTS;
import { isKnownRight } from '../modules/users/domain/permission-catalogue';

/** The compatibility layer's pairs, read in: a current key → the platform rights that allow what it allowed */
const PAIRED = new Map<string, string[]>();
for (const p of RIGHT_PAIRS) for (const c of p.current) PAIRED.set(c, [...new Set([...(PAIRED.get(c) ?? []), p.platform])]);

/**
 * The current app's rights → the platform's (rule people.rights in docs/data-move-rules.md). A right the platform
 * knows by the same name is kept. The others are renamed here, or not carried (with why); a right in neither list
 * stops the move (it is named, the owner says what it becomes). Then the owner's rules add rights (people.added).
 */
export const RENAMED: Record<string, string[]> = {
  // Only the keys the compatibility layer's map (src/compat/rights-map.ts, approved by the lead 2026-10-31) leaves out
  inventoryReports_read: ['inventoryReport_read'],
  // Lead decision 2026-10-31: the inventory dashboard → the dashboard
  inventoryDashboard_read: ['dashboard_read'],
  // Report pages: the platform's reports are the documents' own lists (their read right)
  artWorkReport_read: ['artWork_read'], jobSheetPreparationReport_read: ['jobSheetPreparation_read'], jobcardgeneratereport_read: ['jobcardgenerate_read'],
  salesOrderBookingReport_read: ['salesOrderBooking_read'], printingPlateReport_read: ['printingPlate_read'], coatingPlateReport_read: ['coatingPlate_read'],
  dieDrawingReport_read: ['dieDrawing_read'], foilsReport_read: ['foils_read'], embossReport_read: ['emboss_read'],
  // A role holding the bare page name (the current menu accepts "dashboard" as dashboard_read)
  dashboard: ['dashboard_read'],
  grn_skip_qc: ['grn_qc'], purchaseReturn_create: ['purchaseReturn_update'],
};

/** Not carried, with why: the platform has no such screen or check (nothing to give) */
export const NOT_CARRIED: Record<string, string> = {};
const notCarried = (why: string, keys: string[]) => keys.forEach((k) => { NOT_CARRIED[k] = why; });
notCarried('masters are deactivated on the platform (their _update right), never deleted', [
  'paper_delete', 'inkAndChemical_delete', 'vendor_delete', 'supplier_delete', 'client_delete', 'product_delete', 'category_delete', 'paperType_delete',
  'orderMode_delete', 'machine_delete', 'coating_delete', 'lamination_delete', 'binding_delete', 'pesting_delete', 'offsetDie_delete', 'embossBlock_delete',
  'foilsBlock_delete', 'department_delete', 'designation_delete', 'role_delete', 'user_delete',
]);
notCarried('Job Work is not on the platform (it stays in the current app\'s manufacturing module, not moved)', [
  'jobWork_create', 'jobWork_read', 'jobWork_update', 'jobWorkChallan_close', 'jobWorkChallan_create', 'jobWorkChallan_delete', 'jobWorkChallan_read',
  'jobWorkChallan_receive', 'jobWorkChallan_update', 'jobWorkInward_create', 'jobWorkInward_delete', 'jobWorkInward_read', 'jobWorkInward_update',
  'jobWorkOutward_create', 'jobWorkOutward_delete', 'jobWorkOutward_read', 'jobWorkOutward_update', 'jobWorkInward', 'jobWorkOutward',
]);
notCarried('no such screen on the platform yet (material issue slips, stock transfers, supplier terms, gate entries)', [
  'materialIssue_cancel', 'materialIssue_create', 'materialIssue_issue', 'materialIssue_read', 'materialIssue_update',
  'stockTransfer_create', 'stockTransfer_delete', 'stockTransfer_post', 'stockTransfer_read', 'stockTransfer_update',
  'supplierTerms_approve', 'supplierTerms_manage', 'vendorManagement_read', 'vendorManagement_update', 'documentManagement_create',
  'documentManagement_delete', 'documentManagement_read', 'inventoryApprovals_read', 'inventoryApprovals_update',
  'jobcardgenerate_stock', 'jobcardgenerate_stock_update', 'materialRequisition_substitute_signoff',
]);
notCarried('storage locations are the organisation structure on the platform (org_manage), not given by this right', [
  'inventoryLocation_create', 'inventoryLocation_read', 'inventoryLocation_update', 'inventoryLocation_delete',
]);
notCarried('no PO approval on the platform (owner decision 2026-10-23); a PO is never deleted, it is cancelled (purchaseOrder_update)', ['purchaseOrder_approve', 'purchaseOrder_delete']);
notCarried('no RFQ approval on the platform; an RFQ is never deleted, it is cancelled', ['vendorRFQ_approve', 'vendorRFQ_delete']);
notCarried('no manual debit notes on the platform (owner decision); a debit note is never deleted', ['debitNote_create', 'debitNote_delete']);
notCarried('a purchase return is never deleted on the platform', ['purchaseReturn_delete']);
notCarried('the list of rights is part of the role screens on the platform (role_read)', ['permission_create', 'permission_read', 'permission_update', 'permission_delete', 'permission']);
notCarried('an SOB is made by its order on the platform, never by hand', ['salesOrderBooking_create']);
notCarried('the platform\'s notifications are each user\'s own inbox, open to every signed-in user', ['notification', 'notification_read']);

// The compatibility map's pairs win over a "not carried" here (lead decision 2026-10-31)
for (const k of PAIRED.keys()) delete NOT_CARRIED[k];

export interface RoleRights { kept: string[]; renamed: { from: string; to: string[] }[]; dropped: { right: string; why: string }[]; unknown: string[]; rights: string[] }

/** One role's rights on the platform (before the rights the owner's rules add) */
export const mapRights = (old: string[]): RoleRights => {
  const out: RoleRights = { kept: [], renamed: [], dropped: [], unknown: [], rights: [] };
  const rights = new Set<string>();
  for (const raw of [...new Set(old.map((r) => String(r).trim()).filter(Boolean))]) {
    // Lead decisions first, then the compatibility map's pairs (some give more: broadens), the same name, the extras
    const to = RENAMED[raw] ?? PAIRED.get(raw);
    if (to && !(to.length === 1 && to[0] === raw)) { out.renamed.push({ from: raw, to }); to.forEach((r) => rights.add(r)); continue; }
    if (isKnownRight(raw)) { out.kept.push(raw); rights.add(raw); continue; }
    const why = NOT_CARRIED[raw] ?? UNMAPPED_CURRENT_KEYS[raw];
    if (why) { out.dropped.push({ right: raw, why }); continue; }
    out.unknown.push(raw);
  }
  out.rights = [...rights].sort();
  return out;
};

/** The owner's rule (people.added): rights given to roles the current app lets in without one */
export const SCREEN_RIGHTS_DISPATCH = ['dispatch_read', 'dispatch_create', 'dispatch_update', 'dispatch_delete', 'shippingLabel_read', 'shippingLabel_create', 'shippingLabel_update', 'shippingLabel_delete'];
export const RIGHTS_BY_ROLE_NAME = ['pendingQty_update', 'productWiseProgress_read'];
export const ADMIN_ROLE_NAMES = ['admin', 'super admin'];
