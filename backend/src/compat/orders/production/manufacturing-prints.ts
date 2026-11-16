import type { Response } from 'express';
import { eq } from 'drizzle-orm';
import { Ctx } from '../../../db/db.service';
import { suppliers } from '../../../db/schema';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { Party } from '../../../integration/pdf/document-pdfs';

/**
 * What the manufacturing PDFs share (integration/pdf/manufacturing-pdfs.ts): the company's letterhead, logo and time
 * zone, a supplier as a party, and the file sent to be opened (inline: the screen opens it in a tab to print)
 */
export const headOf = async (ctx: Ctx, profiles: CompanyProfileService, companyId: string) => {
  const p = await profiles.of(ctx, companyId);
  return { company: p.letterhead, logo: await profiles.logo(ctx, p.logoFileId), timeZone: p.timeZone };
};

export const supplierParty = async (ctx: Ctx, supplierId: string): Promise<Party> => {
  const [s] = await ctx.tx.select({ name: suppliers.name, code: suppliers.code, address: suppliers.address, city: suppliers.city, state: suppliers.state, pincode: suppliers.pincode, gstin: suppliers.gstin, phone: suppliers.phone, email: suppliers.email })
    .from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
  return s ? { ...s } : { name: '-' };
};

export const fileNameOf = (label: string) => `${label.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

export const sendPdf = (res: Response, fileName: string, content: Buffer) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
  res.send(content);
};
