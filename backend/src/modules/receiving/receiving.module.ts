import { sql } from 'drizzle-orm';
import { Module, OnModuleInit } from '@nestjs/common';
import { debitNoteLines, grnLines, purchaseReturnLines } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { PurchasingModule } from '../purchasing/purchasing.module';
import { ReceiptHooks } from '../purchasing/receipt-hooks';
import { ReturnHoldHooks } from '../stock/return-hold-hooks';
import { StockModule } from '../stock/stock.module';
import { CHARGES_GST, DebitNoteService, DN } from './debit-note.service';
import { GATE, GateEntryService, SUPPLIER_INVOICE_UNIQUE } from './gate-entry.service';
import { BATCH_REQUIRED, COUNT_TOLERANCE_PERCENT, GRN, GrnService, OVER_RECEIPT_PERCENT } from './grn.service';
import { PRET, PurchaseReturnService } from './purchase-return.service';
import { ReceivingListsService } from './receiving-lists.service';
import { receivedLotsOf } from './received-lots';
import { DebitNoteController, GateEntryController, GrnController, PurchaseReturnController } from './receiving.controller';

const SERVICES = [GateEntryService, GrnService, PurchaseReturnService, DebitNoteService, ReceivingListsService];

/**
 * Receiving and quality (SAP: goods receipt and QM's inspection lot 01; ERPNext: Purchase Receipt and Quality
 * Inspection): gate entries, GRNs and their QC, purchase returns of what QC rejected, debit notes, on purchasing's POs.
 * It tells stock what of a blocked lot its returns hold (ReturnHoldHooks), and purchasing what its open GRNs receive and
 * whose goods went back on a debit note (ReceiptHooks)
 */
@Module({
  imports: [MastersModule, StockModule, PurchasingModule],
  controllers: [GrnController, GateEntryController, PurchaseReturnController, DebitNoteController],
  providers: SERVICES,
  exports: SERVICES,
})
export class ReceivingModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly holds: ReturnHoldHooks,
    private readonly returns: PurchaseReturnService,
    private readonly receipts: ReceiptHooks,
    private readonly grns: GrnService,
    private readonly debitNotes: DebitNoteService,
    private readonly usage: ItemUsageHooks,
    private readonly gates: GateEntryService,
  ) {}

  onModuleInit(): void {
    this.usage.provide('GRNs', rowsNaming(grnLines, grnLines.itemId));
    this.usage.provide('purchase returns', rowsNaming(purchaseReturnLines, purchaseReturnLines.itemId));
    this.usage.provide('debit notes', rowsNaming(debitNoteLines, debitNoteLines.itemId));
    this.holds.provide((ctx, lots) => this.returns.heldInLots(ctx, lots));
    // A Lot Quality Hold names the supplier of its batch: the batch's last GRN not cancelled
    this.holds.provideSupplier(async (ctx, lot) => {
      const [grn] = (await ctx.tx.execute<{ supplier_id: string }>(sql`
        select g.supplier_id from grn_lines l join grns g on g.id = l.grn_id join documents d on d.id = g.id
        where l.item_id = ${lot.itemId} and l.batch = ${lot.batch} and g.company_id = ${lot.companyId} and d.status <> 'cancelled' order by d.created_at desc limit 1`)).rows;
      return grn?.supplier_id ?? null;
    });
    this.receipts.provide({ inOpenGrns: (ctx, poId) => this.grns.openGrnQuantities(ctx, poId), owedOnReturns: (ctx, poId) => this.returns.owedOn(ctx, poId), debitedSuppliers: (ctx, ids) => this.debitNotes.debitedSuppliers(ctx, ids), receivedLots: receivedLotsOf, openGateEntries: (ctx, poId) => this.gates.openNumbersForPo(ctx, poId), arrivedOn: (ctx, poIds) => this.grns.arrivedOn(ctx, poIds) });
    // The current app's over_receipt_tolerance_percent and require_batch_number (S5b)
    this.settings.define({ key: OVER_RECEIPT_PERCENT, label: 'A PO line may receive this % more than it ordered (over-receipt tolerance; 0: never more)', schema: z.number().min(0).max(100), default: 0, scopes: ['tenant', 'company', 'plant'] });
    // A delivery bought by weight and counted (catch weight): how far the count may be from the weight's figure
    this.settings.define({ key: COUNT_TOLERANCE_PERCENT, label: 'A delivery\'s count may be this % off what its weight gives (more: refused as a typing mistake)', schema: z.number().min(0).max(100), default: 10, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: SUPPLIER_INVOICE_UNIQUE, label: "Check supplier invoice number uniqueness: a supplier's invoice number is on one gate entry a financial year", schema: z.boolean(), default: true, scopes: ['tenant', 'company'] });
    this.settings.define({ key: BATCH_REQUIRED, label: "Every receipt names the supplier's batch / lot number", schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    // The current app's debit_note_recovered_charges_gst_percent (category general, default 0)
    this.settings.define({
      key: CHARGES_GST, label: 'GST % on the freight and charges of rejected goods recovered from the supplier on a debit note (0 = not creditable, the usual case)',
      schema: z.number().min(0).max(100), default: 0, scopes: ['tenant', 'company'],
    });
    // GRNs: draft (editable) → sent to QC (stock in quality inspection) → QC done (posted to stock); the QC is posted
    // with the QC itself when the inspector may post (grn_post), else it waits as QC passed / QC failed for someone who
    // may (post; the current app's Post to stock), and may be reset before it is posted (SAP: usage decision changed
    // before its stock posting); cancelled before the QC is posted only
    this.types.register({
      type: GRN,
      label: 'GRN',
      readRights: ['grn_read'],
      numberPattern: 'GRN-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['qc_done', 'cancelled'],
        actions: {
          send_to_qc: { from: ['draft'], to: 'sent_to_qc', label: 'send to QC' },
          record_qc: { from: ['sent_to_qc'], to: 'qc_done', label: 'record the QC of' },
          record_qc_passed: { from: ['sent_to_qc'], to: 'qc_passed', label: 'record the QC of' },
          record_qc_failed: { from: ['sent_to_qc'], to: 'qc_failed', label: 'record the QC of' },
          post: { from: ['qc_passed', 'qc_failed'], to: 'qc_done', label: 'post' },
          reset_qc: { from: ['qc_passed', 'qc_failed'], to: 'sent_to_qc', label: 'reset the QC of' },
          cancel: { from: ['draft', 'sent_to_qc', 'qc_passed', 'qc_failed'], to: 'cancelled', label: 'cancel', requiresReason: true },
          // A posted GRN cancelled (SAP 102: its receipt reversed while its stock is still there; grn_post)
          cancel_posted: { from: ['qc_done'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Gate entries: open (the lorry at the gate) → received (a GRN took it; open again when that GRN is cancelled) /
    // sent back at the gate / cancelled
    this.types.register({
      type: GATE,
      label: 'Gate entry',
      readRights: ['grn_read'],
      numberPattern: 'GE-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['received', 'returned', 'cancelled'],
        actions: {
          receive: { from: ['open'], to: 'received', label: 'receive' },
          release: { from: ['received'], to: 'open', label: 'open again' },
          return: { from: ['open'], to: 'returned', label: 'send back', requiresReason: true },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Purchase returns: draft (made by the QC; reviewed) → sent to the supplier → the supplier's decision
    // (replacement expected / debit note raised) → closed; closed early when nothing is left to return
    this.types.register({
      type: PRET,
      label: 'Purchase return',
      readRights: ['purchaseReturn_read'],
      numberPattern: 'PR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['closed', 'cancelled'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          // Cancelled with its GRN (a posted GRN cancelled before anything was done with its rejected goods)
          cancel: { from: ['draft'], to: 'cancelled', label: 'cancel', requiresReason: true },
          choose_replacement: { from: ['sent'], to: 'replacement_pending', label: 'record a replacement on' },
          choose_debit_note: { from: ['sent'], to: 'debit_note_raised', label: 'record a debit note on' },
          // The supplier's decision taken back (S5b): its debit note cancelled after a dispute, or a late replacement
          // switched to a debit note (the decision is recorded again)
          reopen_decision: { from: ['debit_note_raised', 'replacement_pending'], to: 'sent', label: 'take back the decision on', requiresReason: true },
          close: { from: ['draft', 'sent', 'replacement_pending', 'debit_note_raised'], to: 'closed', label: 'close' },
        },
      }),
    });
    // Debit notes: raised by a return's decision (never by hand) → settled; the supplier may dispute it (S5b): it agrees
    // after all (raised again) or the debit note is cancelled (its return waits for the supplier's decision again)
    this.types.register({
      type: DN,
      label: 'Debit note',
      readRights: ['debitNote_read'],
      numberPattern: 'DN-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'raised',
        closed: ['settled', 'cancelled'],
        actions: {
          settle: { from: ['raised'], to: 'settled', label: 'settle' },
          dispute: { from: ['raised'], to: 'disputed', label: 'record a dispute on', requiresReason: true },
          agree: { from: ['disputed'], to: 'raised', label: 'settle the dispute on' },
          cancel: { from: ['disputed'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
  }
}
