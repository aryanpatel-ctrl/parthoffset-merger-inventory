# Purchasing module

Buying on stock's MRs and Purchase Requisitions: RFQs and the suppliers' quotes (with their public quote page and
links), quotation reviews (comparative statements), and POs made from a review, directly, from an earlier quote, or
proposed from a waiting MR. It imports `MastersModule` and `StockModule` (`purchasing.module.ts`). It tells stock what
is being bought for an MR (`ProcurementHooks`) and asks receiving through its own hook (`ReceiptHooks`). HTTP routes:
`rfq.controller.ts` (`admin/rfqs`, and `api/public/supplier-quote` for suppliers, no sign-in: the link is the key) and
`purchasing.controller.ts` (`admin/quotation-reviews`, `admin/purchase-orders`).

## Document types (registered in `purchasing.module.ts`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| RFQ | RFQ | RFQ-YYYY-#### | draft → sent (`send`) → sent_for_review (`send_for_review`) → closed (`close`); `reopen` (reason) back to sent; `reopen_review` from closed; `cancel` from draft, sent, closed |
| QT | Quote | QT-YYYY-#### | current → removed (`remove`, reason). Both statuses are closed: a quote never holds up its RFQ |
| QR | Quotation review | CS-YYYY-#### | pending → sent_for_po / sent_back (reason) / cancelled; `resend` sent_back → pending; `release` sent_for_po → pending |
| PO | PO | PO-YYYY-#### (numbered on `send`) | draft → (pending_approval → approved, or `reject` back to draft) → sent → partially_received / received; `close` (reason) from sent or partially received; `reopen_receipt`, `reopen_sent`, `reopen_received`; `cancel` from draft, pending_approval, approved, sent |

RFQ `cancel` and PO `cancel` need no open successor document. PO approval has no default step: it applies only when
an Approval Rule asks for it; otherwise Send sends. On hold is a flag on an open PO, not a status.

Route rights: `rfq_read`, `rfq_create`, `rfq_send`, `rfq_quote` (`EXTENSION_RIGHT`, quote extensions),
`quotationReview_read`, `quotationReview_approve`, `purchaseOrder_read`, `purchaseOrder_create`,
`purchaseOrder_update`, `purchaseOrder_send`.

## Tables (`src/db/schema/purchasing.ts`) and who writes them

| Table | Written by |
|---|---|
| rfqs, rfq_lines, rfq_suppliers, quote_lines | `RfqService` |
| quotes | `RfqService`, `QuoteExtensionService` |
| rfq_supplier_links | `QuoteLinkService` (only a link's SHA-256 is kept) |
| quote_extension_requests | `QuoteExtensionService` |
| quotation_reviews | `QuotationReviewService` |
| quotation_review_versions | `QuotationReviewService` (append-only) |
| review_awards | `QuotationReviewService`, `PoService` |
| purchase_orders, po_lines, po_versions | `PoService` |
| supply_moves | `IncomingSupplyService` |

The data move also inserts quotation_reviews (`src/data-move/steps/inventory.ts`). `src/db/migrate.ts` APPEND_ONLY:
the app's role may not update or delete `quotation_review_versions`. Purchasing posts no stock; receiving's GRNs do
(through `StockLedgerService`), and change PO quantities through `PoService.receive`, `unreceive`, `closeShort`,
`reopenShort`. `DirectPoService`, `EarlierQuotePoService` and `QuotationReviewService` make their POs through
`PoService`; `PoProposalService` through `DirectPoService`.

## Hooks

- `ProcurementHooks.provide(ProcurementQuantitiesService)` (stock's registry): per MR line, in open RFQs, on order,
  received, received lots, buying documents, open lines, reorder cover, spare supply. Read by stock's MR, reservation
  and projected-stock services, by planning, and by production.
- `ReceiptHooks` (`receipt-hooks.ts`, this module's registry): `inOpenGrns`, `owedOnReturns`, `debitedSuppliers`,
  `receivedLots`, `openGateEntries`. Provided by receiving (`ReceivingModule`); with none provided every answer is empty.
  Read by `PoService`, `ProcurementQuantitiesService`, `RfqService`.
- `ItemUsageHooks.provide` (masters): RFQs, POs.
- Direct call into stock: `PoService` calls `MrService.followReceipts` when a PO line's received quantity changes or a
  receipt is taken back (a Purchase Requisition is fulfilled once all it asks is received).

## Settings (`settings.define` in `purchasing.module.ts`)

| Key | What it does | Default |
|---|---|---|
| stock.value_includes_po_charges | Stock is valued with the PO's freight, packing and other charges | true |
| stock.gst_input_credit | GST on purchases is claimed back and kept out of the stock value | true |
| purchasing.default_mode_of_transport | Mode of transport a new PO takes when its supplier has no earlier PO (a Reasons code) | road |
| purchasing.default_gst_percent | GST % when neither the line nor its item has one | 18 |
| purchasing.default_payment_terms | Payment terms a new RFQ or PO starts with (a Reasons code) | net_30 |
| purchasing.coming_in_days | Review › Stock shows open POs due within this many days | 7 |
| purchasing.quote_validity_days | Days a new RFQ asks the quote to stay valid | 30 |
| purchasing.rfq_by_item_type | An RFQ is for one item type, sent only to that type's suppliers (tenant, company) | true |
| rfq.quote_link_grace_days | A quote link works this many days after the quote deadline (tenant, company) | 30 |

The others may be set per tenant, company and plant.

## Main entry points

- `RfqService`: `create`, `update`, `send`, suppliers added / withdrawn, `recordQuote`, `declineQuote`, `removeQuote`, `comparison`, `sendForReview`, `reopen`, `close`, `cancel`.
- `QuoteLinkService`: `issue`, `stop`, `byToken`. `SupplierQuotePageService`: the public page (`view`, `quote`, `decline`, `requestExtension`).
- `QuoteExtensionService`: a supplier's request for a longer validity; `accept`, `refuse`, `extendByBuyer`.
- `QuotationReviewService`: `sendRfqForReview`, `award`, `undo`, `sendForPo` (one draft PO per chosen supplier), `sendBack`, `cancel`.
- `PoService`: create (from review, earlier quote, direct, copy), `update`, `decide`, `send`, `revise`, `hold`, `resume`, `close`, `reopen`, `cancel`, `shortClose`, `receive` / `unreceive` / `closeShort` / `reopenShort` (receiving).
- `DirectPoService`, `EarlierQuotePoService`, `PoProposalService` (`propose`, `create`): the other ways to a draft PO.
- `ProcurementQuantitiesService`: the buying figures behind `ProcurementHooks`. `IncomingSupplyService`: take open PO supply for an urgent job.
- `PurchasingListsService`: read-only RFQ, review, PO and Waiting to buy lists.

## Tests

`test/rfq.test.ts`, `s5a-rfq`, `rfq-deadline`, `supplier-quote`, `quote-extension`, `review-po`, `s5c-awards`,
`s5c-po-from-mr`, `direct-po`, `earlier-quote-po`, `po-close-reopen`, `po-remind`, `po-short-close-delete`,
`waiting-to-buy`, `buying-cases`, `buying-in-kg`, `buying-fixes`, `erpnext-buying-flow`, `compat-po`, `compat-rfq`
(all `*.test.ts`); rules in `test/unit/quote-rules.test.ts` and `test/unit/buying-fixes.test.ts`.
