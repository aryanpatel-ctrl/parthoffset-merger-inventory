import { asc, eq } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { processOptions } from '../../db/schema';
import { NVZ_AREAS } from '../artwork/domain/artwork-rules';
import { BOX_STYLES, LABEL_TYPES } from '../sales/domain/order-rules';
import { PROCESS_OPTION_KINDS, ProcessOptionKind } from './process-options.service';

/** The kinds that were lists in the code: the list a company starts with (as the Reasons master's listed kinds) */
export const STARTING_OPTIONS: Partial<Record<ProcessOptionKind, readonly string[]>> = { box_style: BOX_STYLES, nvz: NVZ_AREAS, label_type: LABEL_TYPES };

/** A starting kind's list, as the company's own, when it has none of the kind yet: true when brought in now */
export const seedStartingOptions = async (ctx: Ctx, kind: ProcessOptionKind): Promise<boolean> => {
  const names = STARTING_OPTIONS[kind];
  if (!names?.length) return false;
  const [any] = await ctx.tx.select({ id: processOptions.id }).from(processOptions).where(eq(processOptions.kind, kind)).limit(1);
  if (any) return false;
  await ctx.tx.insert(processOptions).values(names.map((name) => ({ tenantId: ctx.tenantId, kind, name, createdBy: ctx.userId }))).onConflictDoNothing();
  return true;
};

/**
 * A kind's active names on Master › Process Options (owner 2026-11-21: box styles, NVZ areas … were lists in the code),
 * in name order; a company with none of a starting kind yet: its starting list. Any module reads them here (no service
 * to inject)
 */
export const optionNamesOf = async (ctx: Ctx, kind: ProcessOptionKind): Promise<string[]> => {
  const rows = await ctx.tx.select({ name: processOptions.name, status: processOptions.status }).from(processOptions)
    .where(eq(processOptions.kind, kind)).orderBy(asc(processOptions.name));
  if (!rows.length) return [...(STARTING_OPTIONS[kind] ?? [])];
  return rows.filter((r) => r.status === 1).map((r) => r.name);
};

/**
 * A name chosen from a kind kept by name on its document (a box style): the master's spelling of an active one (any
 * case); the one the document already has stays, made inactive since or not
 */
export const offeredName = (value: string | null, names: readonly string[], kept: string | null, what: string, kind: ProcessOptionKind): string | null => {
  if (!value) return null;
  if (kept && value.toLowerCase() === kept.toLowerCase()) return kept;
  const hit = names.find((n) => n.toLowerCase() === value.toLowerCase());
  if (!hit) throw new DomainError(`${what} ${value} is not in Master › Process Options › ${PROCESS_OPTION_KINDS[kind]}${names.length ? ` (one of: ${names.join(', ')})` : ': add it there first'}`, 422);
  return hit;
};
