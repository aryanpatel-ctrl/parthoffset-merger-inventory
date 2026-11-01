import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { displayWord } from '../../common/display-words';
import { ok } from '../../common/http';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { DomainError } from '../../core/domain-error';
import { Auth, Public, RequirePermission, RightInService } from '../../modules/auth/auth.guard';
import { DebitNoteService } from '../../modules/receiving/debit-note.service';
import { PoService } from '../../modules/purchasing/po.service';
import { QuoteExtensionService } from '../../modules/purchasing/quote-extension.service';
import { RfqService } from '../../modules/purchasing/rfq.service';
import { documentOf } from '../document-rights';
import { sendXlsx, XLSX_MAX_ROWS, XlsxColumn } from '../excel/xlsx';
import { DocumentPdfService, PdfFile } from '../pdf/document-pdf.service';
import { PoViewLinkService } from '../po-view-links.service';
import { OutboundService } from './outbound.service';
import { PoResendService } from './po-resend.service';
import { RfqReminderService } from './rfq-reminders.service';

/** The right to read the whole message log (everything sent, for every document) */
export const MESSAGE_LOG_READ = 'messageLog_read';

type LogRow = Awaited<ReturnType<OutboundService['all']>>[number];
const LOG_COLUMNS: XlsxColumn<LogRow>[] = [
  { header: 'Queued at', value: 'createdAt', type: 'datetime' },
  // Statuses and channels in their words (the one display-words map)
  { header: 'Channel', value: (r) => displayWord('messageChannel', r.channel) },
  { header: 'Event', value: 'eventType' },
  { header: 'Purpose', value: 'purpose' },
  { header: 'To', value: 'recipient' },
  { header: 'CC', value: 'cc' },
  { header: 'Not sent to (allowed list)', value: 'blockedRecipients' },
  { header: 'Subject / template', value: 'subject' },
  { header: 'Status', value: (r) => displayWord('message', r.status) },
  { header: 'Tries', value: 'attempts', type: 'number' },
  { header: 'Error / reason', value: 'lastError' },
  { header: 'Sent at', value: 'sentAt', type: 'datetime' },
  { header: 'WhatsApp delivery', value: (r) => displayWord('messageDelivery', r.deliveryStatus) },
  { header: 'Delivered at', value: 'deliveredAt', type: 'datetime' },
  { header: 'Read at', value: 'readAt', type: 'datetime' },
];

const sendPdf = (res: Response, pdf: PdfFile) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdf.fileName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(pdf.content);
};

/** What was sent (the message log), a PO sent again, and the documents' PDFs */
@Controller('admin')
export class MessagesController {
  constructor(
    private readonly db: DbService,
    private readonly outbound: OutboundService,
    private readonly resends: PoResendService,
    private readonly pdfs: DocumentPdfService,
    private readonly pos: PoService,
    private readonly rfqs: RfqService,
    private readonly debitNotes: DebitNoteService,
    private readonly reminders: RfqReminderService,
    private readonly docs: DocumentService,
    private readonly extensions: QuoteExtensionService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('messages')
  @RequirePermission(MESSAGE_LOG_READ)
  async log(@Auth() who: Principal, @Query() query: { docId?: string; status?: string; channel?: string; eventType?: string; page?: string; limit?: string }) {
    return ok('Messages', await this.run(who, (ctx) => this.outbound.list(ctx, query)));
  }

  /** The log as an Excel file (same filters), with the generic exporter */
  @Get('messages/export')
  @RequirePermission(MESSAGE_LOG_READ)
  async exportLog(@Auth() who: Principal, @Query() query: { docId?: string; status?: string; channel?: string; eventType?: string }, @Res() res: Response) {
    const rows = await this.run(who, (ctx) => this.outbound.all(ctx, query, XLSX_MAX_ROWS));
    await sendXlsx(res, 'messages', LOG_COLUMNS, rows, { sheetName: 'Messages' });
  }

  /**
   * One document's messages (read only), for whoever may see the document: its type's read rights for its company and
   * plant (DocumentType.readRights), for every document type (owner decision 2026-10-31: a process step's vendor
   * emails with its kind's read right)
   */
  @Get('documents/:id/messages')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights)")
  async ofDocument(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: { page?: string; limit?: string }) {
    return ok('Messages', await this.run(who, async (ctx) => {
      await this.docs.assertRead(ctx, who, await documentOf(ctx, id));
      return this.outbound.list(ctx, { ...query, docId: id });
    }));
  }

  @Post('purchase-orders/:id/resend')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async resend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { via?: string; cc?: string[]; note?: string }) {
    return ok('PO queued to be sent again', await this.run(who, (ctx) => this.resends.resend(ctx, who, id, body || {})));
  }

  /** Remind the suppliers that have not answered (supplierIds: some of them; none: all), where each was reached */
  @Post('rfqs/:id/remind')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  async remind(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { supplierIds?: string[] }) {
    const out = await this.run(who, (ctx) => this.reminders.remind(ctx, who, id, body || {}));
    return ok(out.queued ? `Reminder queued for ${out.queued} supplier${out.queued === 1 ? '' : 's'}` : 'No reminder sent', out);
  }

  /** The PO's PDF; ?revision: an earlier version exactly as it was sent (its po_versions copy) */
  /**
   * S5c: ask the supplier to keep its quotation valid longer (the current app's "Ask to extend validity (email)"): an
   * email with its quote link, where it asks for the new date (accepted or refused on the RFQ). { reason? }. Refused
   * while email is off on this server (the buyer records an extension given by phone instead)
   */
  @Post('rfqs/:id/quotes/:quoteDocId/ask-extension')
  @HttpCode(200)
  @RequirePermission('rfq_quote')
  async askExtension(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('quoteDocId', ParseUUIDPipe) quoteDocId: string, @Body() body: { reason?: string }) {
    const off = this.outbound.emailOff();
    if (off) throw new DomainError(`${off}: confirm with the supplier another way and record the extension on the quote`, 409);
    const out = await this.run(who, (ctx) => this.extensions.askSupplier(ctx, who, id, quoteDocId, body || {}));
    return ok(`Extension request emailed to ${out.supplierName}`, out);
  }

  @Get('purchase-orders/:id/pdf')
  @RequirePermission('purchaseOrder_read')
  async poPdf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('revision') revision: string | undefined, @Res() res: Response) {
    if (revision !== undefined && revision !== '' && !/^\d{1,4}$/.test(revision)) throw new DomainError('revision is a revision number (0 the PO as first sent)', 422);
    sendPdf(res, await this.run(who, async (ctx) => {
      const po = await this.pos.get(ctx, id);
      assertCan(who, 'purchaseOrder_read', { companyId: po.companyId, plantId: po.plantId }, `see ${po.label}`);
      return this.pdfs.po(ctx, id, revision === undefined || revision === '' ? null : Number(revision));
    }));
  }

  @Get('rfqs/:id/pdf')
  @RequirePermission('rfq_read')
  async rfqPdf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('supplierId') supplierId: string | undefined, @Res() res: Response) {
    sendPdf(res, await this.run(who, async (ctx) => {
      const rfq = await this.rfqs.get(ctx, id);
      assertCan(who, 'rfq_read', { companyId: rfq.companyId, plantId: rfq.plantId }, `see ${rfq.number}`);
      return this.pdfs.rfq(ctx, id, supplierId || null);
    }));
  }

  @Get('debit-notes/:id/pdf')
  @RequirePermission('debitNote_read')
  async debitNotePdf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    sendPdf(res, await this.run(who, async (ctx) => {
      const dn = await this.debitNotes.get(ctx, id);
      assertCan(who, 'debitNote_read', { companyId: dn.companyId, plantId: dn.plantId }, `see ${dn.number}`);
      return this.pdfs.debitNote(ctx, id);
    }));
  }
}

/** The supplier's PO page (no sign-in: the link is the key; the company's code in the path) */
@Controller('api/public/purchase-order')
export class PublicPoController {
  constructor(private readonly links: PoViewLinkService) {}

  @Public()
  @Get(':company/:token')
  async view(@Param('company') company: string, @Param('token') token: string) {
    return ok('Purchase order', await this.links.view(company, token));
  }

  @Public()
  @Get(':company/:token/pdf')
  async pdf(@Param('company') company: string, @Param('token') token: string, @Res() res: Response) {
    sendPdf(res, await this.links.pdf(company, token));
  }
}

/**
 * The supplier's PO link for the buyer to pass on by hand (purchaseOrder_update, as the current app's supplier-link):
 * a new link for a PO sent and not finished, its full address
 */
@Controller('admin/purchase-orders')
export class PoSupplierLinkController {
  constructor(
    private readonly db: DbService,
    private readonly pos: PoService,
    private readonly links: PoViewLinkService,
  ) {}

  @Post(':id/supplier-link')
  @RequirePermission('purchaseOrder_update')
  @HttpCode(200)
  async copy(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Supplier link', await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const po = await this.pos.get(ctx, id);
      assertCan(who, 'purchaseOrder_update', { companyId: po.companyId, plantId: po.plantId }, `work on ${po.label}`);
      return this.links.copyLink(ctx, id);
    }));
  }
}
