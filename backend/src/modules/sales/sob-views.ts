import { SQL, sql } from 'drizzle-orm';

type Side = 'front' | 'back';

/**
 * An SOB's printing, as SQL over a row of sales_order_bookings (SAP: a released CDS view): what other modules ask of
 * the process in their own queries (a process step list: does this SOB need a plate, a die, foils) without knowing how
 * the SOB keeps it. Its print sides are PrintSide (db/schema/sales.ts), kept as jsonb; `b` is the query's alias of the
 * sales_order_bookings row. Only this file reads inside them
 */
const side = (b: string, s: Side) => sql.raw(`${b}.${s}`);

export const sobPrintSql = {
  /** Any colour printed on the side (process colours or Pantone) */
  anyColour: (b: string, s: Side): SQL => sql`exists (select 1 from jsonb_each(coalesce(${side(b, s)}->'colors', '{}'::jsonb)) e where e.value = 'true'::jsonb)`,
  /** One process colour printed on the side; `key` is a SQL text of c, m, y or k */
  colour: (b: string, s: Side, key: SQL): SQL => sql`coalesce((${side(b, s)}->'colors'->>${key})::boolean, false)`,
  /** The side's coatings, as a query of their ids (text) */
  coatingIds: (b: string, s: Side): SQL => sql`select jsonb_array_elements_text(coalesce(${side(b, s)}->'coatingIds', '[]'::jsonb))`,
  /** Foils on the side */
  foils: (b: string, s: Side): SQL => sql`coalesce((${side(b, s)}->>'foils')::boolean, false)`,
  /** The side's Pantone inks, as a set of their item ids (text), to join or cross join */
  pantoneInkIds: (b: string, s: Side): SQL => sql`jsonb_array_elements_text(coalesce(${side(b, s)}->'pantoneInkIds', '[]'::jsonb))`,
};
