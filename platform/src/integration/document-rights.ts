import { eq } from 'drizzle-orm';
import { can, Principal } from '../core/authz/authz';
import { DocumentService } from '../core/documents/documents.service';
import { DomainError } from '../core/domain-error';
import { Ctx } from '../db/db.service';
import { documents } from '../db/schema';

/**
 * Who may add or remove a document's files: the rights of the document's own type, for its company and plant (the
 * current app's attachment rights). Who may READ them (list the files, download one) is the type's read rights, named
 * where the type is registered (DocumentType.readRights): one list for its history, flow, messages and files. Every
 * document type's messages are shown to its readers (owner decision 2026-10-31: messages/document); files only for
 * FILE_DOC_TYPES. `write`: the right to add and remove files; `own`: a right that is enough on a document one made
 * oneself (an MR's requester with materialRequisition_create)
 */
export const DOC_RIGHTS: Record<string, { write: string; own?: string }> = {
  MR: { write: 'materialRequisition_update', own: 'materialRequisition_create' },
  RFQ: { write: 'rfq_create' },
  QR: { write: 'quotationReview_approve' },
  PO: { write: 'purchaseOrder_update' },
  GRN: { write: 'grn_create' },
  PRET: { write: 'purchaseReturn_update' },
  DN: { write: 'debitNote_settle' },
  AW: { write: 'artWork_update' },
};

/** The documents files are kept for: the current app's attachments (MR, RFQ and PO, owner decision 2026-10-24) */
export const FILE_DOC_TYPES = ['MR', 'RFQ', 'PO'];

export type DocRow = typeof documents.$inferSelect;

/** The document (any registered type), or 404 */
export const documentOf = async (ctx: Ctx, id: string): Promise<DocRow> => {
  const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new DomainError('Document not found', 404);
  return doc;
};

const rightsOf = (doc: DocRow) => {
  const rights = DOC_RIGHTS[doc.docType];
  if (!rights) throw new DomainError(`Files are not kept for this kind of document (${doc.docType})`, 422);
  return rights;
};

/** Its files are kept, and this user holds one of its type's read rights for its company and plant */
export const assertRead = async (docs: DocumentService, ctx: Ctx, who: Principal, doc: DocRow): Promise<void> => {
  rightsOf(doc);
  await docs.assertRead(ctx, who, doc);
};

/** The full write right, or the own-document right on a document this user made */
export const canWrite = (who: Principal, doc: DocRow): boolean => {
  const r = rightsOf(doc);
  const org = { companyId: doc.companyId, plantId: doc.plantId };
  return can(who, r.write, org) || (!!r.own && doc.createdBy === who.userId && can(who, r.own, org));
};

export const assertWrite = (who: Principal, doc: DocRow) => {
  if (!canWrite(who, doc)) {
    const r = rightsOf(doc);
    throw new DomainError(`You do not have the right to change the files of ${doc.number ?? 'this document'} for this company / plant (${r.write}${r.own ? `, or ${r.own} on your own` : ''})`, 403);
  }
};
