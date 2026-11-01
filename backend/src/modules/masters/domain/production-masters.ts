import { DomainError } from '../../../core/domain-error';

/**
 * Rules of the production masters (domain: no database): supplier roles, machines' measures and the kinds of
 * reusable tools, each kind under the current app's own rights (offsetDie_*, embossBlock_*, foilsBlock_*).
 */

/** What a supplier is asked for: material (RFQs and POs) and / or tooling (plates, dies and blocks of the process steps) */
export const SUPPLIER_ROLES = ['material', 'tooling'] as const;
export type SupplierRole = (typeof SUPPLIER_ROLES)[number];

/** A supplier's roles: at least one, each once, in the order of the list (none given: material, as every supplier before) */
export const rolesOf = (value: unknown): SupplierRole[] => {
  if (value === undefined || value === null) return ['material'];
  if (!Array.isArray(value)) throw new DomainError(`A supplier's roles are a list of: ${SUPPLIER_ROLES.join(', ')}`, 422);
  const list = value.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v));
  const wrong = list.find((v) => !(SUPPLIER_ROLES as readonly unknown[]).includes(v));
  if (wrong !== undefined) throw new DomainError(`A supplier's role is one of: ${SUPPLIER_ROLES.join(', ')} (not ${String(wrong)})`, 422);
  if (!list.length) throw new DomainError(`A supplier needs at least one role: ${SUPPLIER_ROLES.join(', ')}`, 422);
  return SUPPLIER_ROLES.filter((r) => list.includes(r));
};

export const TOOL_KINDS = {
  offset_die: { label: 'Offset Die', right: 'offsetDie' },
  emboss_block: { label: 'Emboss Block', right: 'embossBlock' },
  foils_block: { label: 'Foils Block', right: 'foilsBlock' },
} as const;
export type ToolKind = keyof typeof TOOL_KINDS;

/** Every tool kind's read right (offsetDie_read, embossBlock_read, foilsBlock_read): the readers of tools */
export const TOOL_READ_RIGHTS: string[] = Object.values(TOOL_KINDS).map((k) => `${k.right}_read`);

/** A tool kind, in our words or the current app's (offsetDie, emboss-block …) */
export const toolKindOf = (value: unknown): ToolKind => {
  const v = typeof value === 'string' ? value.trim().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase() : '';
  if (!(v in TOOL_KINDS)) throw new DomainError(`The tool kind is one of: ${Object.keys(TOOL_KINDS).join(', ')}`, 422);
  return v as ToolKind;
};

const MAX_MM = 10000;

/** A measure in mm (a number, or digits as text as the current app kept them): more than 0 (0 allowed when `zero`), at most 10 m, two decimals */
export const mmOf = (value: unknown, what: string, zero = false): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n) || (zero ? n < 0 : n <= 0)) throw new DomainError(`${what} is a number of mm, ${zero ? '0 or more' : 'more than 0'}`, 422);
  if (n > MAX_MM) throw new DomainError(`${what} is at most ${MAX_MM} mm`, 422);
  if (Math.round(n * 100) !== n * 100) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};

/** A plate size: length and width together, or neither */
export const plateSizeOf = (length: unknown, width: unknown) => {
  const l = mmOf(length, 'The plate length');
  const w = mmOf(width, 'The plate width');
  if ((l === null) !== (w === null)) throw new DomainError('Give the plate size as length and width, both', 422);
  return { plateLengthMm: l, plateWidthMm: w };
};

/** A tool's UPS: a whole number from 1 (the current app: "Total Ups must be a positive whole number"), or none */
export const upsOf = (value: unknown, what = 'The UPS'): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isInteger(n) && n > 0)) throw new DomainError(`${what} is a whole number, more than 0`, 422);
  if (n > 99999) throw new DomainError(`${what} is at most 99999`, 422);
  return n;
};

export type ToolAction = 'create' | 'read' | 'update';

/** The right for one kind of tool: the current app's own (offsetDie_create, embossBlock_read, foilsBlock_update …) */
export const toolRight = (kind: ToolKind, action: ToolAction) => `${TOOL_KINDS[kind].right}_${action}`;
