import { Injectable, OnModuleInit } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DocumentService } from '../../core/documents/documents.service';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { scheduledReminders } from '../../db/schema';
import type { ApprovalStep } from '../../core/workflow/rules';

export const APPROVAL_REMIND_HOURS = 'approvals.remind_hours';
export const APPROVAL_TELL_HOURS = 'approvals.tell_manager_hours';
/** Who is told when reminding the approver did not help: whoever sets the approval rules */
const MANAGER_RIGHT = 'workflow_manage';
export const APPROVAL_WAITING = 'APPROVAL.waiting';
const HOUR = 3600_000;

export interface WaitingApproval { requestId: string; docId: string; docType: string; number: string | null; companyId: string | null; plantId: string | null; step: ApprovalStep; stepNo: number; since: Date }

/**
 * An approval that waits too long (owner 2027-01-01): whoever may decide its step gets a notification after
 * approvals.remind_hours, and again each time as long passes; after approvals.tell_manager_hours the people who set the
 * approval rules are told too, once. Only the inbox on the screens: no email, no WhatsApp
 */
@Injectable()
export class ApprovalRemindersService implements OnModuleInit {
  constructor(private readonly settings: SettingsService, private readonly outbox: OutboxService, private readonly types: DocumentTypeRegistry, private readonly docs: DocumentService) {}

  onModuleInit(): void {
    this.settings.define({ key: APPROVAL_REMIND_HOURS, label: 'Approvals: remind the approver after this many hours, and again each time as many pass (0: never)', schema: z.number().int().min(0).max(720), default: 24, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: APPROVAL_TELL_HOURS, label: 'Approvals: after this many hours the people who set the approval rules are told too (0: never)', schema: z.number().int().min(0).max(2160), default: 48, scopes: ['tenant', 'company', 'plant'] });
  }

  async waiting(ctx: Ctx): Promise<WaitingApproval[]> {
    // A step waits since the one before it was decided (the first since the document was submitted)
    const rows = (await ctx.tx.execute<{ id: string; doc_id: string; doc_type: string; number: string | null; company_id: string | null; plant_id: string | null; steps: ApprovalStep[]; current_step: number; since: string }>(sql`
      select r.id, r.doc_id, d.doc_type, d.number, d.company_id, d.plant_id, r.steps, r.current_step, coalesce((select max(x.at) from approval_decisions x where x.request_id = r.id), r.created_at) as since
      from approval_requests r join documents d on d.id = r.doc_id where r.status = 'pending' order by r.created_at`)).rows;
    return rows.filter((r) => r.steps[r.current_step] && this.types.has(r.doc_type)).map((r) => ({
      requestId: r.id, docId: r.doc_id, docType: r.doc_type, number: r.number, companyId: r.company_id, plantId: r.plant_id, step: r.steps[r.current_step], stepNo: r.current_step, since: new Date(r.since),
    }));
  }

  private async tell(ctx: Ctx, w: WaitingApproval, cycle: string, no: number, right: string, message: string, now: Date) {
    const claimed = await ctx.tx.insert(scheduledReminders).values({ tenantId: ctx.tenantId, kind: 'approval', docId: w.docId, cycle, reminderNo: no, claimedAt: now }).onConflictDoNothing().returning({ n: scheduledReminders.reminderNo });
    if (!claimed.length) return false;
    await this.outbox.publish(ctx, { type: APPROVAL_WAITING, docType: w.docType, docId: w.docId, payload: { number: w.number, right, message } });
    return true;
  }

  /** What is due for one waiting approval now: whether anyone was told */
  async remind(ctx: Ctx, w: WaitingApproval, now: Date): Promise<boolean> {
    const at = { companyId: w.companyId ?? undefined, plantId: w.plantId ?? undefined };
    const remind = (await this.settings.get<number>(ctx, APPROVAL_REMIND_HOURS, at)).value ?? 0;
    const manager = (await this.settings.get<number>(ctx, APPROVAL_TELL_HOURS, at)).value ?? 0;
    const hours = Math.floor((now.getTime() - w.since.getTime()) / HOUR);
    const name = `${this.types.get(w.docType).label} ${this.docs.labelOf(w.docType, w.number)}`;
    const long = hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} hours`;
    let told = false;
    if (remind > 0 && hours >= remind) told = await this.tell(ctx, w, `${w.requestId}:${w.stepNo}`, Math.floor(hours / remind), w.step.permission, `${name} waits for your approval (${w.step.label}) for ${long}`, now);
    if (manager > 0 && hours >= manager) told = (await this.tell(ctx, w, `${w.requestId}:${w.stepNo}:manager`, 1, MANAGER_RIGHT, `${name} waits for approval (${w.step.label}) for ${long}: nobody has decided it`, now)) || told;
    return told;
  }
}
