import { createHash } from 'node:crypto';
import { RIGHTS } from '../../modules/users/domain/permission-catalogue';
import { CompatError } from '../compat-http';
import { allCurrentKeys, toCurrentKeys, toPlatformRights } from '../rights-map';

/**
 * Phase S4's answer shapes (pure: no database): users, roles, the rights list, departments and designations, audit
 * logs, as the current app's screens read them (main:backend/modules/auth, master, audit). Each mapping is a small function
 * from the platform's row to the current app's document; ids are turned into legacy ids by the controllers (mongoIds).
 */

type Row = Record<string, unknown>;

// ------------------------------------------------------------------ list status and edit bodies

/**
 * A list screen's ?status as the platform list's. The current app's Active tab (none, 'all') shows its active and
 * inactive rows but not the cancelled ones (status 3, the list's Cancel), and its Deleted tab ('deleted', Cancelled
 * Records) every row not active. The screens make a row inactive only with that Cancel (their forms send the status
 * as loaded), and the platform keeps one inactive state: so the Active tab is the platform's active rows and the
 * Deleted tab its inactive ones (a cancelled row leaves the list, as now). A number: that status. null: no row can
 * match (2 deleted: the platform keeps no such rows)
 */
export const platformListStatus = (status: unknown): 'all' | '0' | '1' | null => {
  const text = typeof status === 'string' ? status.trim().toLowerCase() : status === undefined || status === null ? '' : String(status);
  if (!text || text === 'all' || text === '1') return '1';
  if (text === 'deleted' || text === '0' || text === '3') return '0';
  if (text === '2') return null;
  return '1';
};

/**
 * The status a PUT asks for: 1 active (a Revoke from Cancelled Records too: { status: 1, isRevoked: true }); 0 for the
 * current app's 0 inactive, 2 deleted and 3 cancelled (the list's Cancel: { status: 3, cancelReason }): the platform
 * deactivates; undefined when not sent
 */
export const statusAsked = (status: unknown): 0 | 1 | undefined => {
  if (status === undefined || status === null || status === '') return undefined;
  const n = Number(status);
  if (n === 1) return 1;
  if (n === 0 || n === 2 || n === 3) return 0;
  throw new CompatError(400, '"status" must be one of [0, 1, 2, 3]');
};

/** The reason an edit or a cancel gives (cancelReason, editReasons as the list's dialog joins them, reason) */
export const reasonOf = (body: Row): string | undefined => {
  for (const v of [body.cancelReason, body.editReasons, body._editReasons, body.reasonForEdit, body.reason]) {
    const text = Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).join(' | ') : typeof v === 'string' ? v : '';
    // The platform keeps a reason of up to 500 characters (the list's dialog may join several)
    if (text.trim()) return text.trim().slice(0, 500);
  }
  return undefined;
};

/** A required text of a create (the current app's validator words) */
export const requiredText = (value: unknown, message: string): string => {
  if (typeof value !== 'string' || !value.trim()) throw new CompatError(400, message);
  return value;
};

/** An id sent as a string or as the populated object it was read as ({ _id }); null / '' for none */
export const sentId = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object') {
    const v = value as { _id?: unknown; id?: unknown };
    const id = v._id ?? v.id;
    return typeof id === 'string' && id ? id : null;
  }
  return typeof value === 'string' ? value : String(value);
};

/** A list of ids sent as strings or populated objects */
export const sentIds = (value: unknown): string[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value])
  .map(sentId).filter((v): v is string => !!v);

/** A list of the current app's permission keys as sent (strings only) */
export const sentKeys = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.trim()) : undefined);

// ------------------------------------------------------------------ rights both ways, without loss

/**
 * A role's (or a user's own) rights after an edit in the current screens, without losing what was not changed: the
 * screens edit the current app's keys (`shown`: the keys they were given, `sent`: the keys they send back), and one key
 * can stand for several platform rights (vendorRFQ_update: rfq_send and rfq_quote). Only the keys taken off take their
 * platform rights away, only the keys added give theirs (read in through rights-map.ts); every other right stays as
 * it is. null: nothing changed.
 */
export const rightsAfterEdit = (before: string[], shown: string[], sent: string[]): string[] | null => {
  const had = new Set(shown);
  const now = new Set(sent);
  const removed = new Set([...had].filter((k) => !now.has(k)));
  const added = [...now].filter((k) => !had.has(k));
  if (!removed.size && !added.length) return null;
  const kept = before.filter((r) => !toCurrentKeys([r]).some((k) => removed.has(k)));
  return [...new Set([...kept, ...toPlatformRights(added)])].sort();
};

/** The keys a role shows: the all-rights role (Super Admin) every key (as the current app lists every permission for it) */
export const roleKeys = (role: { allRights: boolean; permissions: string[] }): string[] => (role.allRights ? allCurrentKeys() : toCurrentKeys(role.permissions));

// ------------------------------------------------------------------ roles and users

export interface PlatformRole { id: string; name: string; permissions: string[]; allRights: boolean; status: number; createdAt?: Date | string; updatedAt?: Date | string }

/** A role as the current app's Role document (roleId: its sequence number, none here) */
export const oldRole = (r: PlatformRole) => ({
  id: r.id,
  roleId: null,
  roleName: r.name,
  // The system's own all-rights role (owner 2026-11-21: the screens read this flag, never the role's name)
  isSuperAdmin: r.allRights,
  permissions: roleKeys(r),
  status: r.status,
  createdAt: r.createdAt ?? null,
  updatedAt: r.updatedAt ?? null,
  createdBy: null,
});
export type OldRole = ReturnType<typeof oldRole>;

export interface PlatformUserRow {
  id: string; userName: string; name: string; email: string; phone: string | null; status: number; department: string | null; designation: string | null;
  departmentId: string | null; designationId: string | null; roles: string[]; roleIds: string[]; mustChangePassword: boolean; createdAt: Date | string; updatedAt: Date | string;
}

/** A row of the users list as the current app's (roles, department and designation populated) */
export const oldUserRow = (r: PlatformUserRow, rolesById: Map<string, OldRole>) => ({
  id: r.id,
  name: r.name,
  email: r.email,
  userName: r.userName,
  number: r.phone,
  companyId: null,
  status: r.status,
  isFirstLogin: r.mustChangePassword,
  department: r.departmentId ? { id: r.departmentId, name: r.department } : null,
  designation: r.designationId ? { id: r.designationId, name: r.designation } : null,
  roles: r.roleIds.map((id, i) => rolesById.get(id) ?? { id, roleName: r.roles[i] ?? null }),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  createdBy: null,
});

/** A department or designation as the current app's */
export const oldNamed = (r: { id: string; name: string; status: number; activeUsers?: number; createdAt?: Date | string; updatedAt?: Date | string }) => ({
  id: r.id, name: r.name, status: r.status, activeUsers: r.activeUsers ?? 0, createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null, createdBy: null,
});

// ------------------------------------------------------------------ the rights list (the current app's Permission records)

/** The current app's inventory modules (main:backend/modules/auth/services/permission.service.js INVENTORY_MODULES) */
const INVENTORY_MODULES = new Set([
  'inventoryDashboard', 'inventoryLocation', 'inventoryStock', 'materialRequisition', 'purchaseOrder', 'grn', 'materialIssue', 'jobWorkChallan', 'jobWorkOutward',
  'jobWorkInward', 'stockAdjustment', 'inventoryAudit', 'vendorRFQ', 'purchaseReturn', 'debitNote', 'inventoryReport', 'inventoryReports', 'inventorySettings',
  'vendorManagement', 'documentManagement', 'inventoryApprovals', 'materialRequisition_substitute', 'quotationReview', 'gateEntry', 'stockTransfer', 'supplierTerms', 'jobWork',
]);

/** "materialRequisition_approveOwn" → { base: 'materialRequisition', action: 'approveOwn' } (the last "_" splits) */
export const splitKey = (key: string): { base: string; action: string | null } => {
  const at = key.lastIndexOf('_');
  return at > 0 ? { base: key.slice(0, at), action: key.slice(at + 1) || null } : { base: key, action: null };
};

/** "materialRequisition" → "Material Requisition" */
export const moduleLabel = (base: string): string => base.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).trim();

/**
 * A right's id in the current screens' form (24 hex): the platform's rights are its code, not records, so the id is
 * made from the key (the same key, the same id)
 */
export const rightId = (key: string): string => createHash('sha256').update(`right:${key}`).digest('hex').slice(0, 24);

/** Every right the platform checks as the current app's Permission records, in its keys (rights-map.ts), by key */
export const oldRights = () => {
  const labelOf = new Map<string, string>();
  for (const r of RIGHTS) for (const k of toCurrentKeys([r.key])) if (!labelOf.has(k)) labelOf.set(k, r.label);
  return [...labelOf.keys()].sort().map((key) => {
    const { base, action } = splitKey(key);
    const name = `${moduleLabel(base)}${action ? ` ${action.charAt(0).toUpperCase()}${action.slice(1)}` : ''}`;
    return {
      _id: rightId(key), id: rightId(key), permissionName: name, permissionValue: key, moduleName: base, actionType: action, name, value: key,
      permissionCategory: INVENTORY_MODULES.has(base) ? 'inventory' : 'general', description: labelOf.get(key) as string, isActive: true, status: 1,
      createdAt: null, updatedAt: null, createdBy: null,
    };
  });
};

/** The rights by module for the role and user forms (GET /permission/all): { permissionCategory, value, name, actions } */
export const oldRightModules = () => {
  const modules = new Map<string, { permissionCategory: string; value: string; name: string; actions: Set<string> }>();
  for (const r of oldRights()) {
    const entry = modules.get(r.moduleName) ?? { permissionCategory: r.permissionCategory, value: r.moduleName, name: moduleLabel(r.moduleName), actions: new Set<string>() };
    if (r.actionType) entry.actions.add(r.actionType);
    modules.set(r.moduleName, entry);
  }
  return [...modules.values()].sort((a, b) => a.value.localeCompare(b.value)).map((m) => ({ ...m, actions: [...m.actions].sort() }));
};

// ------------------------------------------------------------------ audit logs

/**
 * The current app's module name (its model's name, AuditLog.moduleName) of each platform document type; a type not
 * listed is shown as its code in words
 */
export const MODULE_NAMES: Readonly<Record<string, string>> = {
  OR: 'OrderReceived', SOB: 'SalesOrderBooking', AW: 'ArtWork', JS: 'JobSheetPreparation', JC: 'JobCardGenerate', PS: 'ProcessStep', DSP: 'Dispatch',
  SHIPPING_LABEL: 'ShippingLabel', MATDOC: 'MaterialDocument', ADJ: 'StockAdjustment', AUD: 'InventoryAudit', MR: 'MaterialRequisition', RFQ: 'VendorRFQ',
  QT: 'VendorQuotation', QR: 'QuotationReview', PO: 'PurchaseOrder', GRN: 'GoodsReceiptNote', PRET: 'PurchaseReturn', DN: 'DebitNote', BATCH: 'Batch',
  REORDER_RULE: 'ReorderRule', ITEM: 'Item', SUPPLIER: 'Supplier', PAPER_TYPE: 'PaperType', CATEGORY: 'Category', ORDER_MODE: 'OrderMode', CLIENT: 'Client',
  PRODUCT: 'Product', MACHINE: 'Machine', TOOL: 'Tool', PROCESS_OPTION: 'ProcessOption', USER: 'User', ROLE: 'Role', DEPARTMENT: 'Department',
  DESIGNATION: 'Designation', COMPANY: 'Company', PLANT: 'Plant', STORAGE_LOCATION: 'InventoryLocation', SETTING: 'Setting', APPROVAL_RULE: 'ApprovalRule',
};
const DOC_TYPE_OF = new Map(Object.entries(MODULE_NAMES).map(([type, name]) => [name.toLowerCase(), type]));

/** A document type's module name: MR → MaterialRequisition; an unknown TOOL_KIND → ToolKind */
export const moduleNameOf = (docType: string): string => MODULE_NAMES[docType]
  ?? docType.toLowerCase().split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join('');

/** The module name the screen sends back (or a document type itself) as the platform's document type; none: no filter */
export const docTypeOfModule = (moduleName: unknown): string | undefined => {
  const text = typeof moduleName === 'string' ? moduleName.trim() : '';
  if (!text || /^all( modules)?$/i.test(text)) return undefined;
  return DOC_TYPE_OF.get(text.toLowerCase()) ?? text.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
};

/** The platform's actions in the current app's four (a status change and an impersonation are updates there) */
export const OLD_ACTIONS: Readonly<Record<string, string>> = { create: 'CREATE', update: 'UPDATE', transition: 'UPDATE', cancel: 'CANCEL', delete: 'DELETE', impersonate: 'UPDATE' };
export const oldAction = (action: string): string => OLD_ACTIONS[action] ?? action.toUpperCase();

/**
 * The action the screen filters by (CREATE, UPDATE, CANCEL, DELETE, EVENT, PRINT, any case; "All Actions": none) as the
 * platform's actions the list shows under that word (UPDATE: updates, status changes and impersonations)
 */
export const platformAction = (action: unknown): string[] | undefined => {
  const text = typeof action === 'string' ? action.trim() : '';
  if (!text || /^all( actions)?$/i.test(text)) return undefined;
  const covered = Object.keys(OLD_ACTIONS).filter((a) => OLD_ACTIONS[a] === text.toUpperCase());
  return covered.length ? covered : [text.toLowerCase()];
};

export interface ChangeView {
  id: string; at: Date; action: string; docType: string; docId: string; number: string | null; label: string | null;
  changes: { field: string; from: unknown; to: unknown }[]; changedFields: string[]; reason: string | null;
  user: { id: string; name: string | null; userName: string | null } | null;
  impersonatedBy: { id: string; name: string | null; userName: string | null } | null;
}

/** A change document as a row of the current app's audit-log list */
export const oldAuditRow = (c: ChangeView) => ({
  id: c.id,
  action: oldAction(c.action),
  moduleName: moduleNameOf(c.docType),
  documentId: c.docId,
  documentNumber: c.label,
  changedFields: c.changedFields,
  userId: c.user ? { id: c.user.id, name: c.user.name, userName: c.user.userName } : null,
  // A change with no user was made by the system (an event handler, a migration)
  userName: c.user ? c.user.userName : 'System',
  reason: c.reason,
  impersonatedBy: c.impersonatedBy,
  status: 1,
  createdAt: c.at,
  updatedAt: c.at,
});

/** One change document as the current app's audit-log detail: the fields' values before (previousData) and after (newData) */
export const oldAuditDetail = (c: ChangeView) => {
  const before: Row = {};
  const after: Row = {};
  for (const ch of c.changes) {
    before[ch.field] = ch.from;
    after[ch.field] = ch.to;
  }
  const action = oldAction(c.action);
  return { ...oldAuditRow(c), previousData: action === 'CREATE' ? null : before, newData: action === 'DELETE' ? null : after };
};
