import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { companies, documents, storedFiles, users } from '../../db/schema';
import { inApprovedDesign } from '../../modules/artwork/artwork-fingerprint.service';
import { assertRead, assertWrite, documentOf, FILE_DOC_TYPES } from '../document-rights';
import { FILE_STORE, FileStore } from './file-store';

/** The most files one document keeps (the current app's) */
export const MAX_FILES = 20;
/** What may be attached, and its type (from the extension, never the browser's word): the current app's list */
export const FILE_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.csv': 'text/csv', '.txt': 'text/plain',
  '.cdr': 'application/vnd.corel-draw', '.ai': 'application/postscript', '.eps': 'application/postscript', '.psd': 'image/vnd.adobe.photoshop', '.zip': 'application/zip',
};
/** A company's own files: its letterhead logo (on PDFs and emails) */
export const LOGO_TYPES = ['.png', '.jpg', '.jpeg'];
/** The company settings right that manages its logo */
export const COMPANY_FILES_RIGHT = 'settings_manage';
/** How long a file uploaded before its record is saved waits to be attached (lead decision 2026-10-31: 24 hours) */
export const STAGED_HOURS = 24;
/** The most files one person keeps staged at a time */
export const MAX_STAGED = 50;

export interface Upload { originalname?: string; size?: number; buffer?: Buffer }

/**
 * Every upload route's reading limit (the multer options of the whole app, IntegrationModule): one byte over FILE_MAX_MB,
 * so a file just over it is refused in words here, and a bigger one is stopped while it streams, never held in memory
 */
export const uploadOptions = (env: Pick<Env, 'FILE_MAX_MB'>) => ({ limits: { fileSize: Math.round(env.FILE_MAX_MB * 1024 * 1024) + 1 } });
type FileRow = typeof storedFiles.$inferSelect;

/** What a reader sees of a file (never where it is stored) */
const view = (f: FileRow & { uploadedByName?: string | null }) => ({
  id: f.id, ownerType: f.ownerType, ownerId: f.ownerId, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, sha256: f.sha256,
  uploadedBy: f.uploadedBy, uploadedByName: f.uploadedByName ?? null, createdAt: f.createdAt,
});

/**
 * Files kept for documents (MR, RFQ, PO: drawings, specifications, the supplier's own papers) and for a company (its
 * letterhead logo), the current app's attachments: up to 20 per document, FILE_MAX_MB each (10), the current app's
 * file types; none added or removed once the document is cancelled (it is frozen). The bytes are in the file store
 * (disk, or Cloudinary behind its setting), the record here; a removed file keeps its record (who, when) and leaves
 * the store after the transaction.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger('Files');

  constructor(
    private readonly db: DbService,
    @Inject(FILE_STORE) private readonly store: FileStore,
    @Inject(ENV) private readonly env: Env,
    private readonly docs: DocumentService,
  ) {}

  private checkUpload(file: Upload | undefined, allowed: string[]): { fileName: string; ext: string; content: Buffer } {
    if (this.store.kind === 'disabled') throw new DomainError('Files are not set up on this server (FILE_STORAGE=disabled)', 409);
    if (!file?.buffer?.length) throw new DomainError('Choose a file to attach', 422);
    const fileName = path.basename(String(file.originalname || 'file')).replace(/[\u0000-\u001f"\\]/g, '').trim().slice(0, 150) || 'file';
    const ext = path.extname(fileName).toLowerCase();
    if (!allowed.includes(ext)) {
      throw new DomainError(allowed === LOGO_TYPES
        ? `"${fileName}" can't be the logo: use a PNG or JPEG image`
        : `"${fileName}" cannot be attached: use PDF, a JPG / PNG / WEBP / GIF / TIFF image (not SVG or HEIC: save it as PNG or JPG), Word / Excel, CSV, text, CorelDRAW / Illustrator / Photoshop / EPS, or ZIP`, 422);
    }
    if (file.buffer.length > this.env.FILE_MAX_MB * 1024 * 1024) throw new DomainError(`"${fileName}" is larger than ${this.env.FILE_MAX_MB} MB`, 422);
    return { fileName, ext, content: file.buffer };
  }

  /** Keeps the bytes, then the record in the caller's transaction (the bytes are removed again when the record fails) */
  private async keep(ctx: Ctx, owner: { ownerType: 'document' | 'company' | 'staged'; ownerId: string; companyId: string; stagedUntil?: Date }, f: { fileName: string; ext: string; content: Buffer }) {
    const key = `${ctx.tenantId}/${owner.ownerType}/${owner.ownerId}/${randomUUID()}${f.ext}`;
    const mimeType = FILE_TYPES[f.ext];
    const storageKey = await this.store.put(key, f.content, mimeType);
    try {
      const [row] = await ctx.tx.insert(storedFiles).values({
        tenantId: ctx.tenantId, companyId: owner.companyId, ownerType: owner.ownerType, ownerId: owner.ownerId, fileName: f.fileName, mimeType,
        sizeBytes: f.content.length, sha256: createHash('sha256').update(f.content).digest('hex'), storage: this.store.kind, storageKey, uploadedBy: ctx.userId,
        stagedUntil: owner.stagedUntil ?? null,
      }).returning();
      return view(row);
    } catch (error) {
      await this.store.remove(storageKey).catch(() => undefined);
      throw error;
    }
  }

  private async documentFor(ctx: Ctx, docId: string) {
    const doc = await documentOf(ctx, docId);
    if (!FILE_DOC_TYPES.includes(doc.docType)) throw new DomainError(`Files are kept only for ${FILE_DOC_TYPES.join(', ')}`, 422);
    return doc;
  }

  /** The document's files, newest first, with who uploaded them */
  async list(ctx: Ctx, who: Principal, docId: string) {
    await assertRead(this.docs, ctx, who, await this.documentFor(ctx, docId));
    return this.rows(ctx, docId);
  }

  private async rows(ctx: Ctx, ownerId: string) {
    const rows = await ctx.tx.select({ f: storedFiles, name: users.name }).from(storedFiles).leftJoin(users, eq(users.id, storedFiles.uploadedBy))
      .where(and(eq(storedFiles.ownerId, ownerId), isNull(storedFiles.deletedAt))).orderBy(desc(storedFiles.createdAt), desc(storedFiles.id));
    return rows.map((r) => view({ ...r.f, uploadedByName: r.name }));
  }

  async attach(ctx: Ctx, who: Principal, docId: string, file: Upload | undefined) {
    const f = this.checkUpload(file, Object.keys(FILE_TYPES));
    await ctx.tx.execute(sql`select id from documents where id = ${docId} for update`);
    const doc = await this.documentFor(ctx, docId);
    assertWrite(who, doc);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.number ?? 'This document'} is cancelled: files cannot be attached any more`, 409);
    // A client's marked pages (kept from an approval link, no uploader) don't take the document's places
    const [{ n }] = await ctx.tx.select({ n: count() }).from(storedFiles).where(and(eq(storedFiles.ownerId, docId), isNull(storedFiles.deletedAt), isNotNull(storedFiles.uploadedBy)));
    if (n >= MAX_FILES) throw new DomainError(`At most ${MAX_FILES} files per document. Remove one first.`, 409);
    return this.keep(ctx, { ownerType: 'document', ownerId: doc.id, companyId: doc.companyId }, f);
  }

  /**
   * Files a client sends through a document's link (no sign-in: the link was checked by its caller), kept on the
   * document with no uploader: an ArtWork's marked pages. None kept when files are not set up on this server (the
   * caller keeps what it can without them)
   */
  async keepFromLink(ctx: Ctx, docId: string, pages: { fileName: string; ext: string; content: Buffer }[]) {
    if (!pages.length || this.store.kind === 'disabled') return [];
    const doc = await this.documentFor(ctx, docId);
    const kept = [];
    for (const p of pages) {
      if (!FILE_TYPES[p.ext]) throw new DomainError(`"${p.fileName}" is not a file kept here`, 422);
      kept.push(await this.keep(ctx, { ownerType: 'document', ownerId: doc.id, companyId: doc.companyId }, p));
    }
    return kept;
  }

  /**
   * A file uploaded before its record exists (the current screens' POST /upload: a GRN's challan, a QC's photos): kept
   * for its uploader for STAGED_HOURS, attached when the record is saved with the file's id (attachStaged), removed
   * after that time if no record took it (removeExpiredStaged). SAP: a GOS attachment made with its object
   */
  async stage(ctx: Ctx, file: Upload | undefined, now = new Date()) {
    const f = this.checkUpload(file, Object.keys(FILE_TYPES));
    if (!ctx.userId) throw new DomainError('Sign in to upload a file', 403);
    const [{ n }] = await ctx.tx.select({ n: count() }).from(storedFiles)
      .where(and(eq(storedFiles.ownerType, 'staged'), eq(storedFiles.ownerId, ctx.userId), isNull(storedFiles.deletedAt), sql`${storedFiles.stagedUntil} > ${now}`));
    if (n >= MAX_STAGED) throw new DomainError(`At most ${MAX_STAGED} files wait to be attached: save the records they are for first`, 409);
    // Kept under the tenant's first company until a record takes it (its company then)
    const [c] = await ctx.tx.select({ id: companies.id }).from(companies).orderBy(companies.code).limit(1);
    if (!c) throw new DomainError('No company is set up yet', 409);
    return this.keep(ctx, { ownerType: 'staged', ownerId: ctx.userId, companyId: c.id, stagedUntil: new Date(now.getTime() + STAGED_HOURS * 3600e3) }, f);
  }

  /** A staged file of this user's, attached to the document now saved (its write right, as any attachment) */
  async attachStaged(ctx: Ctx, who: Principal, docId: string, fileId: string, now = new Date()) {
    await ctx.tx.execute(sql`select id from documents where id = ${docId} for update`);
    const doc = await this.documentFor(ctx, docId);
    assertWrite(who, doc);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.number ?? 'This document'} is cancelled: files cannot be attached any more`, 409);
    const [f] = await ctx.tx.select().from(storedFiles).where(and(eq(storedFiles.id, fileId), isNull(storedFiles.deletedAt))).limit(1);
    if (f && f.ownerType === 'document' && f.ownerId === docId) return view(f);
    if (!f || f.ownerType !== 'staged' || f.ownerId !== who.userId) throw new DomainError('That uploaded file was not found: upload it again', 404);
    if (f.stagedUntil && f.stagedUntil <= now) throw new DomainError(`"${f.fileName}" was uploaded more than ${STAGED_HOURS} hours ago and is gone: upload it again`, 409);
    const [{ n }] = await ctx.tx.select({ n: count() }).from(storedFiles).where(and(eq(storedFiles.ownerId, docId), isNull(storedFiles.deletedAt)));
    if (n >= MAX_FILES) throw new DomainError(`At most ${MAX_FILES} files per document. Remove one first.`, 409);
    const [row] = await ctx.tx.update(storedFiles).set({ ownerType: 'document', ownerId: docId, companyId: doc.companyId, stagedUntil: null })
      .where(and(eq(storedFiles.id, fileId), eq(storedFiles.ownerType, 'staged'))).returning();
    return view(row);
  }

  /** Staged files no record took within their time: removed (recorded), their bytes out of the store */
  async removeExpiredStaged(ctx: Ctx, now = new Date()): Promise<number> {
    const rows = await ctx.tx.update(storedFiles).set({ deletedAt: now })
      .where(and(eq(storedFiles.ownerType, 'staged'), isNull(storedFiles.deletedAt), sql`${storedFiles.stagedUntil} <= ${now}`)).returning({ storageKey: storedFiles.storageKey });
    for (const r of rows) await this.purge(r.storageKey);
    return rows.length;
  }

  /** The company's logo file (PNG / JPEG), for its letterhead setting (logoFileId) */
  async attachCompanyFile(ctx: Ctx, who: Principal, companyId: string, file: Upload | undefined) {
    const f = this.checkUpload(file, LOGO_TYPES);
    const [c] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!c) throw new DomainError('Company not found', 404);
    assertCan(who, COMPANY_FILES_RIGHT, { companyId }, 'change the company\'s files');
    return this.keep(ctx, { ownerType: 'company', ownerId: companyId, companyId }, f);
  }

  /** One file's record, when this user may see it: a document's by its rights, a company's by any of its users */
  private async readable(ctx: Ctx, who: Principal, fileId: string): Promise<FileRow> {
    const [f] = await ctx.tx.select().from(storedFiles).where(and(eq(storedFiles.id, fileId), isNull(storedFiles.deletedAt))).limit(1);
    if (!f) throw new DomainError('File not found', 404);
    if (f.ownerType === 'document') await assertRead(this.docs, ctx, who, await documentOf(ctx, f.ownerId));
    // A staged file is its uploader's only until a record takes it
    if (f.ownerType === 'staged' && f.ownerId !== who.userId) throw new DomainError('File not found', 404);
    return f;
  }

  /**
   * A document's image named by its field ("files/<id>"), for a page opened by a link its caller checked: the operator's
   * phone shows the Job Sheet's picture. A Job Sheet copied from another names that one's image. Null: none, not an image,
   * or a file of another kind of document
   */
  async imageOf(ctx: Ctx, field: string | null): Promise<{ mimeType: string; content: Buffer } | null> {
    const id = /^files\/([0-9a-f-]{36})$/i.exec(field ?? '')?.[1];
    if (!id || this.store.kind === 'disabled') return null;
    const [f] = await ctx.tx.select({ mimeType: storedFiles.mimeType, storageKey: storedFiles.storageKey }).from(storedFiles)
      .innerJoin(documents, and(eq(documents.id, storedFiles.ownerId), eq(documents.docType, 'JS'))).where(and(eq(storedFiles.id, id), isNull(storedFiles.deletedAt))).limit(1);
    if (!f || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(f.mimeType)) return null;
    return { mimeType: f.mimeType, content: await this.store.get(f.storageKey) };
  }

  /** The bytes, for a download */
  async content(ctx: Ctx, who: Principal, fileId: string): Promise<{ file: ReturnType<typeof view>; content: Buffer }> {
    const f = await this.readable(ctx, who, fileId);
    return { file: view(f), content: await this.store.get(f.storageKey) };
  }

  /** Removed from its document (recorded, who and when); answers the stored key to take out of the store afterwards */
  async remove(ctx: Ctx, who: Principal, fileId: string): Promise<{ removed: ReturnType<typeof view>; storageKey: string }> {
    const [f] = await ctx.tx.select().from(storedFiles).where(and(eq(storedFiles.id, fileId), isNull(storedFiles.deletedAt))).limit(1);
    if (!f) throw new DomainError('File not found', 404);
    // Part of an approved design: it stays while the approval stands (revert the ArtWork first)
    const design = await inApprovedDesign(ctx, fileId);
    if (design) {
      const [d] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, design)).limit(1);
      throw new DomainError(`This file is part of ${d?.number ?? 'an ArtWork'}'s approved design: it stays while the approval stands`, 409);
    }
    if (f.ownerType === 'document') {
      const doc = await documentOf(ctx, f.ownerId);
      assertWrite(who, doc);
      if (doc.status === 'cancelled') throw new DomainError(`${doc.number ?? 'This document'} is cancelled: its files stay as they are`, 409);
    } else if (f.ownerType === 'staged') {
      if (f.ownerId !== who.userId) throw new DomainError('File not found', 404);
    } else {
      assertCan(who, COMPANY_FILES_RIGHT, { companyId: f.companyId }, 'change the company\'s files');
    }
    const [row] = await ctx.tx.update(storedFiles).set({ deletedAt: new Date(), deletedBy: ctx.userId }).where(and(eq(storedFiles.id, fileId), isNull(storedFiles.deletedAt))).returning();
    if (!row) throw new DomainError('File not found', 404);
    return { removed: view(row), storageKey: row.storageKey };
  }

  /** Takes a removed file's bytes out of the store (after its record is committed; a failure only leaves bytes behind) */
  async purge(storageKey: string): Promise<void> {
    try {
      await this.store.remove(storageKey);
    } catch (error) {
      this.logger.warn(`A removed file stays in the store (${storageKey}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
