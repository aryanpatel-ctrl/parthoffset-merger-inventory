import { can, Principal } from '../../../core/authz/authz';
import { platformListStatus } from '../../admin/admin-shapes';
import { CompatError, NO_PERMISSION } from '../../compat-http';

/**
 * The pickers (lead decision 2026-10-31): the current app's /paper, /ink-and-chemical, /supplier and /vendor
 * dropdowns were open to anyone signed in. On the platform they take item_pick / supplier_pick (every role) and then
 * answer each row's names and codes only (with its type and unit, which a form line needs); the full rows still need
 * item_read / supplier_read (held anywhere: the masters are the tenant's)
 */
// A paper's quality, GSM, size and mill are its name on the screens (the MR form's "Art Card - 300 GSM - 23×36 - ITC",
// S5c: without them a picker showed the paper's id)
const ITEM_FIELDS = ['_id', 'id', 'name', 'paperName', 'materialName', 'itemName', 'code', 'itemCode', 'paperCode', 'itemType', 'unit', 'unitSymbol', 'stockUom', 'status',
  'quality', 'gsm', 'sizeWidth', 'sizeLength', 'mill',
  // The unit it is bought in: a form line starts in it (report 2026-12-01)
  'purchaseUom', 'purchaseRateUom'];
const PARTY_FIELDS = ['_id', 'id', 'name', 'supplierName', 'vendorName', 'code', 'supplierCode', 'vendorCode', 'status'];

const only = (fields: string[]) => <T>(row: T): T => {
  if (!row || typeof row !== 'object') return row;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in (row as Record<string, unknown>)) out[f] = (row as Record<string, unknown>)[f];
  return out as T;
};

/** The rows a picker answers this user: full with the read right, else names and codes only */
export const pickedItems = <T>(who: Principal, rows: T[]): T[] => (can(who, 'item_read') ? rows : rows.map(only(ITEM_FIELDS)));
export const pickedParties = <T>(who: Principal, rows: T[]): T[] => (can(who, 'supplier_read') ? rows : rows.map(only(PARTY_FIELDS)));

/** Who may use a picker: its pick right (every role), or the master's read right */
export const ITEM_PICKERS = ['item_pick', 'item_read'];
export const PARTY_PICKERS = ['supplier_pick', 'supplier_read'];

/**
 * A master list asked by the screens' app shell (MasterDataContext: ?status=1&limit=…, the clients ?status=all), lead
 * decision 2026-11-01: with the master's read right, the list as asked; with its pick right only, the active rows
 * (its names and codes: the caller trims them), and its Deleted tab (status deleted / 0 / 3) still needs the read right
 */
export const pickerList = (who: Principal, readRight: string, query: Record<string, unknown>): { query: Record<string, unknown>; full: boolean } => {
  if (can(who, readRight)) return { query, full: true };
  if (platformListStatus(query.status) !== '1') throw new CompatError(403, NO_PERMISSION, { detail: `You do not have the right to do this (${readRight})` });
  return { query: { ...query, status: '1' }, full: false };
};

/** The department and designation pickers (names only either way): their pick right (every role), or their read right */
export const DEPARTMENT_PICKERS = ['department_pick', 'department_read'];
export const DESIGNATION_PICKERS = ['designation_pick', 'designation_read'];
