import { can, Principal } from '../../../core/authz/authz';

/**
 * The pickers (lead decision 2026-10-31): the current app's /paper, /ink-and-chemical, /supplier and /vendor
 * dropdowns were open to anyone signed in. On the platform they take item_pick / supplier_pick (every role) and then
 * answer each row's names and codes only (with its type and unit, which a form line needs); the full rows still need
 * item_read / supplier_read (held anywhere: the masters are the tenant's)
 */
const ITEM_FIELDS = ['_id', 'id', 'name', 'paperName', 'materialName', 'itemName', 'code', 'itemCode', 'paperCode', 'itemType', 'unit', 'unitSymbol', 'stockUom', 'status'];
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
/** The department and designation pickers (names only either way): their pick right (every role), or their read right */
export const DEPARTMENT_PICKERS = ['department_pick', 'department_read'];
export const DESIGNATION_PICKERS = ['designation_pick', 'designation_read'];
