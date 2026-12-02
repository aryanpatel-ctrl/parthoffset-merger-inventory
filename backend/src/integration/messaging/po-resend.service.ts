import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx } from '../../db/db.service';
import { suppliers } from '../../db/schema';
import { PO, PoService } from '../../modules/purchasing/po.service';
import { PO_RESEND } from './notification-planner';
import { purchaseEmailsOf } from '../../modules/masters/address-contacts.service';
import { OutboundService, PO_ORDER } from './outbound.service';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The current app's "Email PO again" / "Send on WhatsApp again": a PO still with the supplier (sent or partly
 * received, not on hold) goes out once more, its email with the CC of the last one unless a new CC is given. Only
 * announced here (event PO.resend, the mailer's own); the PO itself is not changed.
 */
@Injectable()
export class PoResendService {
  constructor(
    private readonly pos: PoService,
    private readonly outbox: OutboxService,
    private readonly outbound: OutboundService,
  ) {}

  async resend(ctx: Ctx, who: Principal, poId: string, input: { via?: unknown; cc?: unknown; note?: unknown }) {
    await this.pos.lock(ctx, poId);
    const po = await this.pos.get(ctx, poId);
    assertCan(who, 'purchaseOrder_send', { companyId: po.companyId, plantId: po.plantId }, `send ${po.label} again`);
    if (!['sent', 'partially_received'].includes(po.status)) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: it can be sent again only while it is with the supplier`, 409);
    if (po.onHold) throw new DomainError(`${po.label} is on hold. Resume it before sending it again.`, 409);
    const via = input.via ?? 'email';
    if (via !== 'email' && via !== 'whatsapp') throw new DomainError('Send it again by email or whatsapp', 422);
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 500) : null;
    let cc: string[];
    if (input.cc === undefined || input.cc === null) {
      const [last] = (await this.outbound.reached(ctx, poId, 'email', po.supplierId, PO_ORDER)).filter((r) => r.status === 'sent');
      cc = last?.cc ?? [];
    } else {
      if (!Array.isArray(input.cc)) throw new DomainError('CC is a list of email addresses', 422);
      const [s] = await ctx.tx.select({ email: suppliers.email, contactEmail: suppliers.contactEmail }).from(suppliers).where(eq(suppliers.id, po.supplierId));
      // The supplier's own addresses (its purchase contacts' too: they get the PO anyway) are never copied
      const own = [s.email, s.contactEmail, (po.supplierSnapshot?.email as string) ?? null, ...(await purchaseEmailsOf(ctx, po.supplierId))].filter(Boolean).map((e) => (e as string).toLowerCase());
      cc = [];
      for (const raw of input.cc) {
        const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
        if (!EMAIL.test(email)) throw new DomainError(`Not an email address for CC: "${String(raw)}"`, 422);
        if (!own.includes(email) && !cc.includes(email)) cc.push(email);
      }
      if (cc.length > 10) throw new DomainError('At most 10 addresses in CC', 422);
    }
    if (via === 'whatsapp' && cc.length && input.cc !== undefined) throw new DomainError('Copies (CC) go only with an email', 422);
    await this.outbox.publish(ctx, { type: PO_RESEND, docType: PO, docId: poId, payload: { number: po.number, via, cc: via === 'email' ? cc : [], note } });
    return { po: po.number, via, cc: via === 'email' ? cc : [] };
  }
}
