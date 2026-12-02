import { sql, SQL } from 'drizzle-orm';
import { DomainError } from '../domain-error';

/**
 * Racks and bins (ERPNext: the Warehouse tree; migration 0218). A plant's storage locations form a tree: a group
 * (Main store) holds racks, a rack holds bins. Stock is kept only in a location that is not a group; a report or a
 * count asked for a group takes everything under it.
 */
export interface TreeLocation { id: string; name: string; parentId: string | null; isGroup: boolean; plantId?: string }

/** Between the levels of a location's path: "Stores - AHD › Rack A › Bin 3" */
export const PATH_SEPARATOR = ' › ';

/** A warehouse's name as ERPNext shows it, with its plant's code: "Stores - AHD" (ERPNext: the company's abbreviation) */
export const warehouseName = (name: string, plantCode: string | null | undefined) => (plantCode ? `${name} - ${plantCode}` : name);

/**
 * Each location's path from its top-level group, by id (a parent not in the rows: the path starts there). The top level
 * carries its plant's code as ERPNext names a warehouse ("Stores - AHD › Rack A › Bin 3"); the levels under it don't
 * repeat it (one plant per branch: the database keeps a child in its parent's plant)
 */
export const locationPaths = (rows: readonly TreeLocation[], plantCodes: ReadonlyMap<string, string> = new Map()): Map<string, string> => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, string>();
  const pathOf = (r: TreeLocation, seen: Set<string>): string => {
    const known = out.get(r.id);
    if (known !== undefined) return known;
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    // (a loop can't be stored: the database refuses it; stop anyway rather than spin)
    const path = parent && !seen.has(parent.id)
      ? `${pathOf(parent, new Set([...seen, r.id]))}${PATH_SEPARATOR}${r.name}`
      : warehouseName(r.name, r.plantId ? plantCodes.get(r.plantId) : undefined);
    out.set(r.id, path);
    return path;
  };
  rows.forEach((r) => pathOf(r, new Set([r.id])));
  return out;
};

/** The ids of a location's racks and bins, at every depth (not the location itself) */
export const descendantsOf = (rows: readonly TreeLocation[], id: string): Set<string> => {
  const children = new Map<string, string[]>();
  rows.forEach((r) => { if (r.parentId) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.id]); });
  const out = new Set<string>();
  const walk = (at: string) => (children.get(at) ?? []).forEach((c) => { if (!out.has(c) && c !== id) { out.add(c); walk(c); } });
  walk(id);
  return out;
};

/** The refusal for a group named where stock is kept (a posting, a document's place, a storage policy's place) */
export const groupRefusal = (name: string, at?: string) =>
  new DomainError(`${at ? `${at}: ` : ''}${name} is a group warehouse: group warehouses can't be used in transactions. Choose one of its child warehouses`, 422);

/** Refused when the location is a group (see groupRefusal) */
export const assertNotGroup = (loc: { name: string; isGroup: boolean } | null | undefined, at?: string) => {
  if (loc?.isGroup) throw groupRefusal(loc.name, at);
};

/**
 * The SQL set of these locations and everything under them (storage_location_subtree): a filter by a group takes its
 * racks and bins, a filter by a bin only that bin
 */
export const locationSubtreeSql = (ids: readonly string[]): SQL =>
  sql`(select storage_location_subtree(array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]))`;
