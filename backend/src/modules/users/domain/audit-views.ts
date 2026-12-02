import { Principal, scopesFor } from '../../../core/authz/authz';
import { CHANGE_ACTIONS } from '../../../core/audit/audit.service';
import { DomainError } from '../../../core/domain-error';
import { textOf } from '../../../common/fields';

/**
 * Who may read the change log, and the checks of its filters (domain: no database).
 *   deletelogs_read  the current app's right for its Audit Logs screen: your own changes (what the current app shows
 *                    everyone who is not an administrator); every route of the audit views needs it
 *   audit_read       everyone's changes, and the counts, for the whole tenant (the current app gave this to any role
 *                    whose name contains "admin"; here only the right does, never a role's name)
 * The change log is the tenant's (users, roles and masters belong to no company), so audit_read counts only for the
 * whole tenant; given for a company or plant, its holder reads their own changes as everyone else.
 */
export const DELETELOGS_READ = 'deletelogs_read';
export const AUDIT_READ = 'audit_read';

export type AuditScope = 'all' | 'own';

export const auditScope = (who: Pick<Principal, 'grants'>): AuditScope => (scopesFor(who, AUDIT_READ) === 'all' ? 'all' : 'own');

export const EVERYONES = `You may see only your own changes: everyone's need the right ${AUDIT_READ} for the whole tenant`;

/**
 * Asking for someone else's changes by name (?userId) is refused when the caller reads only their own: never silently
 * answered with their own (the Audit Logs routes, the platform's and the compatibility layer's)
 */
export const assertMayAskFor = (who: Pick<Principal, 'grants' | 'userId'>, userId?: unknown, scope: AuditScope = auditScope(who)): void => {
  if (typeof userId === 'string' && userId && userId.toLowerCase() !== who.userId && scope === 'own') throw new DomainError(EVERYONES, 403);
};
export const WHOLE_LOG = `The change log needs the right ${AUDIT_READ} for the whole tenant`;

/** The actions a change document records (core/audit) */
export const ACTIONS = CHANGE_ACTIONS;

/** "all", "All Actions", "All Modules" (the current screen's choices for no filter) or nothing: no filter */
const noFilter = (text: string) => !text || /^all( (actions|modules))?$/i.test(text);

/** The actions to filter by (one, or several: a list or "update,transition"), or null */
export const actionFilter = (value: unknown): string[] | null => {
  const asked = (Array.isArray(value) ? value : [value]).flatMap((v) => textOf(v).toLowerCase().split(',')).map((v) => v.trim()).filter(Boolean);
  if (!asked.length || asked.some(noFilter)) return null;
  const unknown = asked.find((a) => !(ACTIONS as readonly string[]).includes(a));
  if (unknown !== undefined) throw new DomainError(`The action is one of: ${ACTIONS.join(', ')}`, 422);
  return [...new Set(asked)];
};

/** A document type to filter by (MR, PO, USER …, case aside), or null */
export const docTypeFilter = (value: unknown): string | null => {
  const text = textOf(value);
  if (noFilter(text)) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(text)) throw new DomainError(`Not a document type: ${text}`, 422);
  return text.toUpperCase();
};

/** A day of a date range: YYYY-MM-DD, a real day, or null */
export const dayOf = (value: unknown, what: string): string | null => {
  const text = textOf(value);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`)) || new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) !== text) {
    throw new DomainError(`${what} is a date YYYY-MM-DD ("${text}")`, 422);
  }
  return text;
};

/** From and To as days, From not after To */
export const dayRange = (from: unknown, to: unknown): { from: string | null; to: string | null } => {
  const range = { from: dayOf(from, 'From'), to: dayOf(to, 'To') };
  if (range.from && range.to && range.from > range.to) throw new DomainError(`From (${range.from}) is after To (${range.to})`, 422);
  return range;
};

/**
 * Records that are not business documents, and the column that names each in the list (a business document is named
 * by its number). A type not listed shows no name; its changes are listed all the same.
 */
export const RECORD_NAMES: Record<string, { table: string; column: string }> = {
  USER: { table: 'users', column: 'user_name' },
  ROLE: { table: 'roles', column: 'name' },
  DEPARTMENT: { table: 'departments', column: 'name' },
  DESIGNATION: { table: 'designations', column: 'name' },
  COMPANY: { table: 'companies', column: 'name' },
  PLANT: { table: 'plants', column: 'name' },
  STORAGE_LOCATION: { table: 'storage_locations', column: 'name' },
  SETTING: { table: 'settings', column: 'key' },
  APPROVAL_RULE: { table: 'approval_rules', column: 'name' },
  ITEM: { table: 'items', column: 'name' },
  SUPPLIER: { table: 'suppliers', column: 'name' },
  CLIENT: { table: 'clients', column: 'name' },
  PRODUCT: { table: 'products', column: 'name' },
  CATEGORY: { table: 'categories', column: 'name' },
  PAPER_TYPE: { table: 'paper_types', column: 'name' },
  ORDER_MODE: { table: 'order_modes', column: 'name' },
  MACHINE: { table: 'machines', column: 'name' },
  TOOL: { table: 'tools', column: 'name' },
  PROCESS_OPTION: { table: 'process_options', column: 'name' },
  BATCH: { table: 'stock_batches', column: 'batch' },
};
