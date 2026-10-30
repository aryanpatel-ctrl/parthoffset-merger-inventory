import { eq } from 'drizzle-orm';
import { assertCan, can, Principal } from '../core/authz/authz';
import { DomainError } from '../core/domain-error';
import { Ctx } from '../db/db.service';
import { documents } from '../db/schema';

/**
 * Who may see a document's files and messages, and add or remove its files: the rights of the document's own type,
 * for its company and plant (the current app's attachment rights: MR, RFQ, PO …). `own`: a right that is enough on
 * a document one made oneself (an MR's requester with materialRequisition_create)
 */
export const DOC_RIGHTS: Record<string, { read: string; write: string; own?: string }> = {
  MR: { read: 'materialRequisition_read', write: 'materialRequisition_update', own: 'materialRequisition_create' },
  RFQ: { read: 'rfq_read', write: 'rfq_create' },
  QR: { read: 'quotationReview_read', write: 'quotationReview_approve' },
  PO: { read: 'purchaseOrder_read', write: 'purchaseOrder_update' },
  GRN: { read: 'grn_read', write: 'grn_create' },
  PRET: { read: 'purchaseReturn_read', write: 'purchaseReturn_update' },
  DN: { read: 'debitNote_read', write: 'debitNote_settle' },
  ADJ: { read: 'stockAdjustment_read', write: 'stockAdjustment_update' },
  AUD: { read: 'inventoryAudit_read', write: 'inventoryAudit_update' },
  OR: { read: 'orderreceivedreport_read', write: 'orderreceivedreport_update' },
  SOB: { read: 'salesOrderBooking_read', write: 'salesOrderBooking_update' },
  AW: { read: 'artWork_read', write: 'artWork_update' },
  JS: { read: 'jobSheetPreparation_read', write: 'jobSheetPreparation_update' },
  JC: { read: 'jobcardgenerate_read', write: 'jobcardgenerate_update' },
};

export type DocRow = typeof documents.$inferSelect;

/** The document (any registered type), or 404 */
export const documentOf = async (ctx: Ctx, id: string): Promise<DocRow> => {
  const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new DomainError('Document not found', 404);
  return doc;
};

const rightsOf = (doc: DocRow) => {
  const rights = DOC_RIGHTS[doc.docType];
  if (!rights) throw new DomainError(`Files and messages are not kept for this kind of document (${doc.docType})`, 422);
  return rights;
};

export const assertRead = (who: Principal, doc: DocRow) => {
  assertCan(who, rightsOf(doc).read, { companyId: doc.companyId, plantId: doc.plantId }, `see ${doc.number ?? 'this document'}`);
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
