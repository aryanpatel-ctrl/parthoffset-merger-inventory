import { Body, Delete, Get, HttpCode, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Response } from 'express';
import { assertCan, Principal } from '../../../core/authz/authz';
import { AuditService } from '../../../core/audit/audit.service';
import { Ctx, DbService, Tx } from '../../../db/db.service';
import { customerPos, dispatches, documents, materialRequisitions, purchaseOrders, rfqs, storedFiles } from '../../../db/schema';
import { FilesService, Upload } from '../../../integration/files/files.service';
import { Auth, RequirePermission, RightInService } from '../../../modules/auth/auth.guard';
import { PoService } from '../../../modules/purchasing/po.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { localToday } from '../../../common/local-dates';
import { companies, items, itemUoms, supplierMaterialTerms, suppliers } from '../../../db/schema';
import { SupplierTermsService } from '../../../modules/masters/supplier-terms.service';
import { defaultOrg, idIn, itemByName, L, people, read, run } from '../shared';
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

const figure = (v: unknown, zeroIsNone = false) => (v === undefined || v === null || v === '' || (zeroIsNone && Number(v) === 0) ? null : Number(v));

/**
 * The Supplier Terms screen. Item terms (a supplier's MOQ, pack, unit and lead time for an item) are on the platform:
 * SupplierTermsService, a change a new version from today. Rate contracts and vendor rating are not (not in the first
 * release): the reads answer what is TRUE there, none, and the writes are refused.
 */
@CompatController('inventory/supplier-terms')
export class CompatSupplierTermsController {
  private static readonly NONE = 'Rate contracts are not on the platform yet';

  constructor(private readonly db: DbService, private readonly terms: SupplierTermsService) {}

  /** The screen sends the item by type and name, and the unit it is sold in; a pack or MOQ of 0 means none */
  private async itemTermsOf(ctx: Ctx, body: Record<string, unknown>, companyId: string) {
    const item = await itemByName(ctx, String(body?.itemType ?? ''), String(body?.itemName ?? ''));
    if (!item) throw new CompatError(400, `${String(body?.itemName ?? 'That item') || 'That item'} is not in the item master: add it there first`);
    return {
      companyId, supplierId: await idIn(ctx.tx, suppliers, body?.supplier, 'Choose the supplier'), itemId: item.id, purchaseUom: body?.uom, packSize: figure(body?.packSize, true), moq: figure(body?.moq), leadTimeDays: figure(body?.leadTimeDays),
    };
  }

  @Get('contracts')
  @RequirePermission('purchaseOrder_read')
  contracts() { return oldOk('Rate contracts', []); }

  @Get('items')
  @RequirePermission(['purchaseOrder_read', 'supplier_read'])
  async itemTerms(@Auth() who: Principal, @Query('history') history?: string) {
    return oldOk('Item terms', await read(this.db, who, async (ctx) => (await this.terms.list(ctx, (await defaultOrg(ctx)).companyId, { history: history === '1' })).map((r) => ({
      effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, state: r.state,
      _id: L(r.id), supplier: { _id: L(r.supplierId), supplierName: r.supplierName }, itemType: r.itemType, itemName: r.itemName, uom: r.purchaseUom ?? r.uom, moq: r.moq ?? 0, packSize: r.packSize ?? 0, leadTimeDays: r.leadTimeDays,
    }))));
  }

  /**
   * The items a term is for, of a type (owner 2026-11-21: chosen from the item master, never typed), each with the
   * units it is kept and bought in (its stock unit, then its other units): what the server accepts
   */
  @Get('item-options')
  @RequirePermission(['purchaseOrder_read', 'supplier_read'])
  async itemOptions(@Auth() who: Principal, @Query('itemType') itemType?: string) {
    return oldOk('Items', await read(this.db, who, async (ctx) => {
      const rows = await ctx.tx.select({ id: items.id, name: items.name, itemType: items.itemType, stockUom: items.stockUom }).from(items)
        .where(and(eq(items.status, 1), eq(items.hasVariants, false), itemType ? eq(items.itemType, itemType) : undefined)).orderBy(asc(items.name)).limit(2000);
      const uoms = rows.length ? await ctx.tx.select({ itemId: itemUoms.itemId, uom: itemUoms.uom }).from(itemUoms).where(inArray(itemUoms.itemId, rows.map((r) => r.id))) : [];
      return rows.map((r) => ({ _id: L(r.id), name: r.name, itemType: r.itemType, units: [...new Set([r.stockUom, ...uoms.filter((u) => u.itemId === r.id).map((u) => u.uom)])] }));
    }));
  }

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
  @RequirePermission('supplier_update')
  async createItemTerms(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Supplier terms saved', await run(this.db, who, async (ctx) => this.saveFromDate(ctx, who, body)));
  }

  /** Its figures from the start date given (none: today): the same row on the day it started, else a new version. The supplier and item stay */
  @Put('items/:id')
  @RequirePermission('supplier_update')
  async saveItemTerms(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Supplier terms saved', await run(this.db, who, async (ctx) => {
      const [row] = await ctx.tx.select().from(supplierMaterialTerms).where(eq(supplierMaterialTerms.id, await platformId(ctx.tx, supplierMaterialTerms, id, 'Terms not found (removed in the meantime?). Reload the page.')));
      if (!row) throw new CompatError(404, 'Terms not found (removed in the meantime?). Reload the page.');
      const given = await this.itemTermsOf(ctx, body, row.companyId);
      if (given.supplierId !== row.supplierId || given.itemId !== row.itemId) throw new CompatError(400, 'Terms stay with their supplier and item: remove these and add new ones');
      return this.saveFromDate(ctx, who, body);
    }));
  }

  private async saveFromDate(ctx: Ctx, who: Principal, body: Record<string, unknown>) {
    const { companyId } = await defaultOrg(ctx);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return mongoIds(await this.terms.save(ctx, who, { ...await this.itemTermsOf(ctx, body, companyId), effectiveFrom: body?.effectiveFrom || localToday(company.timeZone) }));
  }

  @Delete('items/:id')
  @RequirePermission('supplier_update')
  async deleteItemTerms(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Supplier terms removed', await run(this.db, who, async (ctx) => {
      await this.terms.remove(ctx, who, await platformId(ctx.tx, supplierMaterialTerms, id, 'Terms not found (removed in the meantime?). Reload the page.'));
      return null;
    }));
  }
}

/** The documents whose files the screens keep (AttachmentsPanel docType) */
const FILE_DOCS = { mr: materialRequisitions, rfq: rfqs, po: purchaseOrders, cpo: customerPos, dsp: dispatches } as const;
const READ = "the document type's read right for its company and plant (DocumentType.readRights)";
const WRITE = "the document type's file right for its company and plant (DOC_RIGHTS: write, or own on your own document)";
// One file, read to FILE_MAX_MB at most (the app's upload limit, uploadOptions)
const READ_LIMIT = { limits: { files: 1 } };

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

