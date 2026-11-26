import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { SettingsService } from '../core/settings/settings.service';
import { Ctx } from '../db/db.service';
import { companies, storedFiles } from '../db/schema';
import { FILE_STORE, FileStore } from './files/file-store';
import { DOCUMENT_WORDING, LETTERHEAD, LetterheadSetting } from './integration-settings';
import { DocumentWording, Letterhead } from './mail/letterhead';

/** The name, legal name and GSTIN a document froze for our company (a PO's companySnapshot) */
export interface CompanyCopy { name?: unknown; legalName?: unknown; gstin?: unknown }

export interface CompanyProfile {
  letterhead: Letterhead;
  timeZone: string;
  /** The logo file (PNG / JPEG of the company), when one is set and kept */
  logoFileId: string | null;
  /** An email's <img> loads a public URL (true) or the logo attached to the email (cid:logo, false) */
  logoIsUrl: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Our company as messages and PDFs show it, per tenant and company, never a fixed name: the company record (or the
 * copy a document froze when it was sent: the parties the order was placed with), and its letterhead setting for
 * the address, phone, email, website and logo.
 */
@Injectable()
export class CompanyProfileService {
  constructor(
    private readonly settings: SettingsService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  async of(ctx: Ctx, companyId: string, copy?: CompanyCopy | null): Promise<CompanyProfile> {
    const [c] = await ctx.tx.select().from(companies).where(eq(companies.id, companyId)).limit(1);
    const { value } = await this.settings.get<LetterheadSetting>(ctx, LETTERHEAD, { companyId });
    let logoFileId: string | null = null;
    if (value.logoFileId) {
      const [f] = await ctx.tx.select({ id: storedFiles.id, mime: storedFiles.mimeType }).from(storedFiles)
        .where(and(eq(storedFiles.id, value.logoFileId), eq(storedFiles.ownerType, 'company'), eq(storedFiles.ownerId, companyId), isNull(storedFiles.deletedAt))).limit(1);
      if (f && ['image/png', 'image/jpeg'].includes(f.mime) && this.files.kind !== 'disabled') logoFileId = f.id;
    }
    const logoSrc = value.logoUrl || (logoFileId ? 'cid:logo' : null);
    const { value: wording } = await this.settings.get<Partial<DocumentWording>>(ctx, DOCUMENT_WORDING, { companyId });
    return {
      letterhead: {
        name: str(copy?.name) || c.name,
        legalName: str(copy?.legalName) || c.legalName,
        gstin: str(copy?.gstin) || c.gstin,
        address: value.address || null,
        phone: value.phone || null,
        email: value.email || null,
        website: value.website || null,
        logoSrc,
        wording,
      },
      timeZone: c.timeZone,
      logoFileId,
      logoIsUrl: !!value.logoUrl,
    };
  }

  /** The logo's bytes (null: none, or it can't be read now: the document goes without it) */
  async logo(ctx: Ctx, fileId: string | null): Promise<{ content: Buffer; mimeType: string } | null> {
    if (!fileId) return null;
    const [f] = await ctx.tx.select().from(storedFiles).where(and(eq(storedFiles.id, fileId), isNull(storedFiles.deletedAt))).limit(1);
    if (!f) return null;
    try {
      return { content: await this.files.get(f.storageKey), mimeType: f.mimeType };
    } catch {
      return null;
    }
  }
}
