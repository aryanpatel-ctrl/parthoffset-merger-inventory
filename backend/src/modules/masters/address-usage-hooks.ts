import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/**
 * Where the client master asks which documents a client's address is on (robustness check 2026-11-03: an address an
 * order delivers to is never taken off its client) without knowing the modules above it (ARCHITECTURE.md: a lower
 * module asks through a hook). The modules whose documents name an address provide them: address id → their numbers
 */
@Injectable()
export class AddressUsageHooks {
  private readonly sources: ((ctx: Ctx, addressIds: string[]) => Promise<Map<string, string[]>>)[] = [];

  provide(source: (ctx: Ctx, addressIds: string[]) => Promise<Map<string, string[]>>): void {
    this.sources.push(source);
  }

  /** Each address that a document names, with those documents' numbers */
  async usedBy(ctx: Ctx, addressIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!addressIds.length) return out;
    for (const source of this.sources) {
      for (const [id, numbers] of await source(ctx, addressIds)) out.set(id, [...(out.get(id) ?? []), ...numbers]);
    }
    return out;
  }
}
