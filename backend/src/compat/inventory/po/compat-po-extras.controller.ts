import { Delete, Get, HttpCode, Param, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { eq } from 'drizzle-orm';
import type { Response } from 'express';
import { assertCan, Principal } from '../../../core/authz/authz';
import { AuditService } from '../../../core/audit/audit.service';
import { DbService, Tx } from '../../../db/db.service';
import { documents, materialRequisitions, purchaseOrders, rfqs, storedFiles } from '../../../db/schema';
import { FilesService, Upload } from '../../../integration/files/files.service';
import { Auth, RequirePermission, RightInService } from '../../../modules/auth/auth.guard';
import { PoService } from '../../../modules/purchasing/po.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { people, read, run } from '../shared';
import { oldPoActivity } from './old-po';

/**
 * The PO's activity timeline (the current app's GET /inventory/activity/po/:docId): the PO's change documents in the
 * current app's words (old-po.ts oldPoActivity); the readers of the PO (purchaseOrder_read for its company and plant).
 * The other document types' activity routes are their areas' (@CompatController('inventory/activity') each).
 */
@CompatController('inventory/activity')
export class CompatPoActivityController {
  constructor(private readonly db: DbService, private readonly pos: PoService, private readonly audit: AuditService) {}

  @Get('po/:docId')
  @RequirePermission('purchaseOrder_read')
  async po(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk('Activity', await read(this.db, who, async (ctx) => {
      const po = await this.pos.get(ctx, await platformId(ctx.tx, purchaseOrders, docId, 'Purchase Order not found'));
      assertCan(who, 'purchaseOrder_read', { companyId: po.companyId, plantId: po.plantId }, `see ${po.label}`);
      const history = await this.audit.history(ctx, po.id);
      const users = await people(ctx, history.map((h) => h.userId));
      const docNumber = async (id: string | null) => (id ? (await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, id)))[0]?.number ?? null : null);
      return oldPoActivity(history, {
        id: po.id, totalAmount: po.totalAmount, supplierName: (po.supplierSnapshot?.name as string | undefined) ?? po.supplierName,
        rfqNumber: po.source === 'rfq' ? await docNumber(po.rfqId) : null, mrNumber: null,
      }, (userId) => (userId ? { id: userId, name: users.get(userId)?.name ?? 'Unknown user' } : null));
    }));
  }
}

/**
 * Supplier terms (the current app's rate contracts, item terms and vendor rating): not on the platform. The screens
 * read them on every PO edit and quote comparison, so the reads answer what is TRUE there (no contract, no item terms,
 * no rating); the writes are refused.
 */
@CompatController('inventory/supplier-terms')
export class CompatSupplierTermsController {
  private static readonly NONE = 'Supplier terms (rate contracts and item terms) are not on the platform yet';

  @Get('contracts')
  @RequirePermission('purchaseOrder_read')
  contracts() { return oldOk('Rate contracts', []); }

  @Get('items')
  @RequirePermission('purchaseOrder_read')
  itemTerms() { return oldOk('Item terms', []); }

  /** ?suppliers=id1,id2: no supplier has a rating on the platform yet (owner: supplier scorecard later) */
  @Get('rating')
  @RequirePermission('purchaseOrder_read')
  rating() { return oldOk('Supplier rating', {}); }

  @Post('contracts')
  @RequirePermission('purchaseOrder_update')
  createContract() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Put('contracts/:id')
  @RequirePermission('purchaseOrder_update')
  saveContract() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Post('contracts/:id/activate')
  @RequirePermission('purchaseOrder_update')
  activateContract() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Post('contracts/:id/close')
  @RequirePermission('purchaseOrder_update')
  closeContract() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Post('items')
  @RequirePermission('purchaseOrder_update')
  createItemTerms() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Put('items/:id')
  @RequirePermission('purchaseOrder_update')
  saveItemTerms() { throw new CompatError(400, CompatSupplierTermsController.NONE); }

  @Delete('items/:id')
  @RequirePermission('purchaseOrder_update')
  deleteItemTerms() { throw new CompatError(400, CompatSupplierTermsController.NONE); }
}

/** The documents whose files the screens keep (AttachmentsPanel docType) */
const FILE_DOCS = { mr: materialRequisitions, rfq: rfqs, po: purchaseOrders } as const;
const READ = "the document type's read right for its company and plant (DocumentType.readRights)";
const WRITE = "the document type's file right for its company and plant (DOC_RIGHTS: write, or own on your own document)";
const READ_LIMIT = { limits: { fileSize: 100 * 1024 * 1024 + 1, files: 1 } };

type FileView = Awaited<ReturnType<FilesService['list']>>[number];
/** A file as the current app's attachment ({ _id, fileName, mimeType, size, uploadedBy: { name }, uploadedAt }) */
const oldFile = (f: FileView) => mongoIds({
  _id: f.id, fileName: f.fileName, mimeType: f.mimeType, size: f.sizeBytes, uploadedBy: f.uploadedBy ? { _id: f.uploadedBy, name: f.uploadedByName } : null, uploadedAt: f.createdAt,
});

/**
 * Files of an MR, RFQ or PO (the current app's /inventory/attachments/:docType/:id): the platform's FilesService,
 * which checks the document's own rights (its readers to list and download; its write right, or the own-document
 * right, to add and remove), as the platform's /admin/documents/:id/files and /admin/files/:fileId routes
 */
@CompatController('inventory/attachments')
export class CompatAttachmentsController {
  constructor(private readonly db: DbService, private readonly files: FilesService) {}

  private async docId(tx: Tx, docType: string, id: string) {
    const table = FILE_DOCS[docType as keyof typeof FILE_DOCS];
    if (!table) throw new CompatError(404, 'Unknown document type');
    return platformId(tx, table, id, 'Document not found');
  }

  /** A file of that document (another document's file is not found here) */
  private async fileId(tx: Tx, docId: string, attachmentId: string) {
    const fileId = await platformId(tx, storedFiles, attachmentId, 'File not found');
    const [f] = await tx.select({ ownerId: storedFiles.ownerId }).from(storedFiles).where(eq(storedFiles.id, fileId));
    if (!f || f.ownerId !== docId) throw new CompatError(404, 'File not found');
    return fileId;
  }

  @Get(':docType/:id')
  @RightInService(READ)
  async list(@Auth() who: Principal, @Param('docType') docType: string, @Param('id') id: string) {
    return oldOk('Attachments', await read(this.db, who, async (ctx) => (await this.files.list(ctx, who, await this.docId(ctx.tx, docType, id))).map(oldFile)));
  }

  /** multipart/form-data, field `file`; answers the document's files */
  @Post(':docType/:id')
  @HttpCode(200)
  @RightInService(WRITE)
  @UseInterceptors(FileInterceptor('file', READ_LIMIT))
  async upload(@Auth() who: Principal, @Param('docType') docType: string, @Param('id') id: string, @UploadedFile() file: Upload | undefined) {
    const list = await run(this.db, who, async (ctx) => {
      const docId = await this.docId(ctx.tx, docType, id);
      await this.files.attach(ctx, who, docId, file);
      return (await this.files.list(ctx, who, docId)).map(oldFile);
    });
    return oldOk(`${file?.originalname || 'The file'} attached`, list);
  }

  @Get(':docType/:id/:attachmentId/download')
  @RightInService(READ)
  async download(@Auth() who: Principal, @Param('docType') docType: string, @Param('id') id: string, @Param('attachmentId') attachmentId: string, @Res() res: Response) {
    const { file, content } = await read(this.db, who, async (ctx) => this.files.content(ctx, who, await this.fileId(ctx.tx, await this.docId(ctx.tx, docType, id), attachmentId)));
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  }

  @Delete(':docType/:id/:attachmentId')
  @RightInService(WRITE)
  async remove(@Auth() who: Principal, @Param('docType') docType: string, @Param('id') id: string, @Param('attachmentId') attachmentId: string) {
    const { list, storageKey } = await run(this.db, who, async (ctx) => {
      const docId = await this.docId(ctx.tx, docType, id);
      const { storageKey: key } = await this.files.remove(ctx, who, await this.fileId(ctx.tx, docId, attachmentId));
      return { list: (await this.files.list(ctx, who, docId)).map(oldFile), storageKey: key };
    });
    await this.files.purge(storageKey);
    return oldOk('File removed', list);
  }
}

