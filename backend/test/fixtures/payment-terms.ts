import type { INestApplication } from '@nestjs/common';
import { Ctx } from '../../src/db/db.service';
import { PaymentTermsService } from '../../src/modules/masters/payment-terms.service';

/** A Payment Term and a Payment Terms Template of one 100% row of it, `days` after the invoice date (0216) */
export const addTemplate = async (app: INestApplication, ctx: Ctx, code: string, name: string, days = 0) => {
  const terms = app.get(PaymentTermsService);
  const term = await terms.createTerm(ctx, { paymentTermName: name, creditDays: days });
  return terms.createTemplate(ctx, { code, templateName: name, terms: [{ paymentTermId: term.id }] });
};
