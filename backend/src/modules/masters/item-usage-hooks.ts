import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { Ctx } from '../../db/db.service';

/**
 * Where the item master asks whether an item is used (SAP: the base unit of measure can't change once stock or
 * documents name the material) without knowing the modules above it (ARCHITECTURE.md: a lower module asks through a
 * hook). Each module that keeps quantities of an item provides its own documents (its module's onModuleInit).
 */
@Injectable()
export class ItemUsageHooks {
  private readonly sources: { where: string; usedOn: (ctx: Ctx, itemId: string) => Promise<boolean> }[] = [];

  provide(where: string, usedOn: (ctx: Ctx, itemId: string) => Promise<boolean>): void {
    if (this.sources.some((s) => s.where === where)) throw new Error(`Item usage on ${where} is provided twice`);
    this.sources.push({ where, usedOn });
  }

  /** The documents that name the item (none: it is not used yet) */
  async usedOn(ctx: Ctx, itemId: string): Promise<string[]> {
    const out: string[] = [];
    for (const s of this.sources) if (await s.usedOn(ctx, itemId)) out.push(s.where);
    return out;
  }
}

/** A provider for a module's own table: used when a row of it names the item */
export const rowsNaming = (table: PgTable, column: PgColumn) => async (ctx: Ctx, itemId: string): Promise<boolean> =>
  (await ctx.tx.select({ one: sql<number>`1` }).from(table).where(eq(column, itemId)).limit(1)).length > 0;
