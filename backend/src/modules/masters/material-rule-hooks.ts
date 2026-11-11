import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** A material rule approved, or made inactive or active again: what jobs read of it changed */
export interface RulesChanged { ruleId: string; operation: string }

type Handler = (ctx: Ctx, event: RulesChanged) => Promise<void>;

/**
 * Where a change of the approved material rules reaches the jobs that read them, in the same transaction, without the
 * masters knowing the modules above (ARCHITECTURE.md: a lower module asks through a hook). Production registers: its
 * open Job Cards are calculated again, so their demand follows; a released job keeps what it was released with
 */
@Injectable()
export class MaterialRuleHooks {
  private readonly changed: Handler[] = [];

  onChanged(handler: Handler): void {
    this.changed.push(handler);
  }

  async runChanged(ctx: Ctx, event: RulesChanged): Promise<void> {
    for (const h of this.changed) await h(ctx, event);
  }
}
