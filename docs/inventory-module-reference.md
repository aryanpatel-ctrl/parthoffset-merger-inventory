# Inventory & Manufacturing Module Reference

Code-level reference for the inventory module (and the job-work part now in manufacturing), built from a full read of every model, service, controller, route, validator and page on branch `new-invt`, 2026-10-13. Issue IDs (`GRN-03`, `X-02`…) are stable handles for change requests.

Paths: backend `backend/modules/inventory/{models,services,controllers,routes,validators}/<name>.*`; job work in `backend/modules/manufacturing/...`; frontend pages in `frontend/src/modules/inventory/pages` and `frontend/src/modules/manufacturing/pages`.

---

## 1. End-to-end flow

```
Job Card ──► Material Requisition (MR) ──► stock review
                                   │ shortfall: paper ─► Vendor RFQ ─► quotes ─► select ─► PO
                                   │ shortfall: other ─► Direct PO
                                   ▼
                       PO ─► GRN (QC) ─► post: +stock, PO receivedQty
                                   │ rejected qty ─► Purchase Return ─► Debit Note
                                   ▼
            MR approved ─► Material Issue (confirm: −stock) ─► Job Work Outward ─► Job Work Inward
                                                     └─► Material Return (+stock)
Stock Adjustment (± stock, approval)  ◄── Inventory Audit (count → generates adjustment)
```

Only these touch stock quantity: GRN post, Material Issue confirm/return, Stock Adjustment post, Job Work send/receive (both branches currently unreachable from the UI, see JW-01), and the direct `POST /inventory/stock/adjust`.

## 2. Cross-cutting facts (apply everywhere)

- **Validation strips unknown keys** (`core/middlewares/validate.middleware.js:12`, `stripUnknown: true`). Any field the validator doesn't list — including nested item keys — is silently dropped. Many "field not saving" bugs are this.
- **Two constants files.** Validators import `backend/config/constants.js`; services import `backend/core/config/constants.js`. The config copy lacks `MR_STATUS.UNDER_REVIEW`, `TRANSACTION_TYPE.PURCHASE_RETURN`, purchase-return and debit-note enums.
- **`BaseService.update` uses `findByIdAndUpdate`** → model `pre('save')` hooks don't run (totals, pendingQty, availableQty go stale). **`BaseService.delete`** soft-deletes (`status: 2`) with no status guard.
- **Soft delete flag** `status`: 0 inactive, 1 active, 2 deleted, on every document.
- **Numbers** come from a `Counter` collection (`<name>_<year>`, `$inc`, upsert) outside any transaction → gaps on failure. Calendar year, not financial year.
- **Pagination cap** 200 (`PAGINATION.MAX_LIMIT`); RFQ list caps at 100. Dropdowns asking for 500/1000 are silently cut.
- **`filter` query param** is raw Mongo JSON merged into queries (`core/utils/queryBuilder.js:58-68`) — any reader can override `status` or use operators.
- **Transactions** (Mongo sessions) used only in: GRN post, Stock Adjustment post, Inventory Audit generate, RFQ recordQuote/selectQuote/generatePO, Job Work send/receive (partially). Atlas replica set, so they work.
- **Permission checks**: backend `checkPermission` exact, case-sensitive, OR for arrays; Super Admin = role name containing "superadmin" (backend) vs exactly "Super Admin" (frontend). Route guards with arrays are OR (read-only users can open create pages). **ManagePermissions UI only has read/create/update/delete columns** — `_approve`, `_post`, `_settle`, `_adjust` can't be granted from the UI.

## 3. Documents

### 3.1 Stock, Ledger, Locations, Settings

**InventoryStock** — `itemType`(paper/ink/films/packing/other) · `item`+`itemModel`(Paper/InkAndChemical) · `itemCode` · `itemName`* · `specification` · `location` · `locationName` · `batchNumber` · `expiryDate` · `quantity`* · `reservedQty` · `availableQty` (pre-save = max(0, qty − reserved)) · `unit`* · `rate` · `value` (pre-save = qty × rate) · `minLevel` `maxLevel` `reorderLevel` · `lastInDate` `lastOutDate` · `jobCardReservations[]{jobCard, materialIssue, reservedQty, sentQty, reservedAt}` · `locationBreakdown[]{locationType warehouse/production/at_vendor/in_transit, location, vendorId, vendorName, quantity, challanRef}` · `status`. Unique index `{item, itemName, itemType, location, batchNumber}` (includes soft-deleted rows). No stock number field.

**InventoryTransaction** (ledger, append-only) — `transactionId` (`TXN-YYYY-NNNNN`; Material Issue writes `TXN-<ms>-<rand>`) · `transactionType` grn/issue/return/adjustment/job_work_out/job_work_in/transfer/opening · `referenceType` GRN/GoodsReceiptNote/MaterialIssue/JobWorkChallan/StockAdjustment/InventoryAudit/Opening · `referenceId` · `referenceNumber` · `inventoryStock` · `itemType` `itemName` `batchNumber` · `fromLocation(+Name)` `toLocation(+Name)` · `quantity` (signed) · `unit` · `balanceBefore` `balanceAfter` · `rate` `value` · `transactionDate` · `transactionBy` · `remarks`.

**InventoryLocation** — `locationCode` (`LOC-001`) · `warehouse`* · `zone` `rack` `shelf` `bin` · `fullName` · `capacity` `capacityUnit` · `allowedItemTypes` · `isActive`. No UI, no seed → location dropdowns are empty on a fresh DB.

**InventorySettings** — key/value (`settingKey`, `settingValue`, `category`, `valueType`, `isEditable`). Only `po_approval_threshold` (50000) and `adjustment_approval_threshold` (not seeded → 10000) are read. No UI.

API `/admin/inventory/stock`: `GET /low-stock`, `GET /summary`, `GET /`, `GET /:id`, `GET /:id/transactions`, `GET /item/:itemType/:itemId`, `POST /adjust` (`inventoryStock_adjust`, sets qty directly, no approval), `PUT /:id/levels`. `/transaction`: `GET /stats`, `/by-item/:stockId`, `/`, `/:id`. `/locations` CRUD + `/dropdown` + `/grouped` + `/:id/toggle-active`. `/settings` read/update + `/seed-defaults`.

Pages: Inventory Tracking (`/admin/manufacturing/tracking`), Stock Detail (`/admin/inventory/stock/view/:id`), Transactions (`/admin/inventory/transactions`, no menu entry).

### 3.2 Material Requisition (MR) — `MR-YYYY-NNNN`

Fields: `requisitionNo` · `jobCard` · `requestedBy` (always req.user) · `department` / `requestingDepartment` · `customerName` · `requiredDate`* · `urgencyLevel` normal/high/critical · `items[]{itemType, item, itemModel, itemCode, itemName*, specification, size, length, width, gsm, paperType, finish, color, colour, packing, plateType, filmType, description, noOfColours, availableStock, quantity*, unit*, issuedQty, poQty, pendingQty, remarks}` · `mrStatus` · `reviewStartedAt/reviewedBy` · `submittedAt` · `approvedBy/At` · `rejectedBy/At/rejectionReason` · `purchaseOrders[]` · `materialIssues[]`.

Status: `draft` →submit→ `pending_approval` →start-review (`_approve`)→ `under_review` →approve (only if stock covers every item; sets Job Card `stock_available`)→ `approved`; under_review →reject→ `rejected` (resets Job Card `mrCreated`). `partially_fulfilled` / `fulfilled` are set by PO `linkToMR`, Material Issue confirm and `sync-po-qty` with **no status guard**. `cancel` exists (draft/pending/approved) but no UI.

Created by: manual form; `POST /from-job-card/:id` (needs Job Card `stock_shortfall`); `POST /simple-from-job-card/:id` (from paper + CMYK/Pantone).

API `/admin/inventory/material-requisition`: `/dropdown-for-po`, `/pending-approvals`, `/approved`, `/stats`, `POST /sync-po-qty`, `/by-job-card/:id`, `POST /from-job-card/:id`, `POST /simple-from-job-card/:id`, CRUD, `/:id/submit`, `/:id/start-review`, `GET /:id/stock-review` (`_approve`), `/:id/approve`, `/:id/reject` (reason ≥10), `/:id/cancel`.

Stock check sums `quantity` (not `availableQty`), matches paper by name regex (no GSM/size), never reserves, no unit conversion.

**Review flow (Inventory > Review, 2026-10-13)** — the reviewer's only actions are **Approve** and **Reject**, each with a required comment (approve ≥ 3 chars `approveSchema.comment`, reject ≥ 10 chars `rejectSchema.reason`). There is no Start Review step any more (`start-review` endpoint kept, unused by the UI).
- Approve works from `pending_approval` (and legacy `under_review` / unapproved `partially_fulfilled`), is **allowed with a stock shortfall**, saves `approvalComment`, and returns `{ mr, stockShortfalls }`. The Job Card becomes `stock_available` only when nothing is short. Short items are then sent to Vendor RFQ (paper) / Direct PO (others) from the MR screen; the RFQ MR picker and `dropdown-for-po` list approved MRs only.
- Reject sets `rejected` + `rejectionReason` and **keeps the Job Card linked**. The requester edits the same MR (items unlocked) and resubmits: `submit` accepts `draft` and `rejected`; resubmit clears the current rejection fields.
- Every decision is appended to `reviewHistory[] {action: approved|rejected|resubmitted, comment, by, at}`.
- After approval, **fulfilled means issued**: `refreshFulfillmentStatus()` (used by PO `linkToMR`, `syncPoQty`, Material Issue `updateMRFulfillment`) ignores `poQty` for approved MRs → `approved` → `partially_fulfilled` (partly issued) → `fulfilled`. The Material Issue dropdown (`/approved`) lists approved + partly issued MRs.
- API `GET /material-requisition/review-queue?reviewStatus=pending|approved|rejected|all` and `GET /review-stats` (both `materialRequisition_approve`); scopes in `REVIEW_SCOPES`, drafts / cancelled / deleted never included, scope AND-ed with any client filter. Pages `MaterialReview.jsx` (KPI + tabs, Approve/Reject dialog `ReviewDecisionDialog`) and `MaterialReviewDetail.jsx` (renders `MaterialRequisitionForm` with `reviewMode`: read-only stock check + Approve/Reject).

**MR → Vendor RFQ (2026-10-13)** — after approval, buying happens only through Vendor RFQ, for **all item types** (the paper-only rule was removed; the MR screen no longer offers Direct PO).
- `GET /material-requisition/:id/rfq-plan` (`materialRequisition_read` or `vendorRFQ_read`): per item `need` (Job Card MR: remaining-to-issue minus stock; advance purchase / no Job Card: full quantity), `rfqQty` (active RFQs, matched by `items.mrItemIndex`, legacy by type+name), `poQty`, `toRfq = need − poQty − rfqQty`; plus the MR's RFQs. Advance purchase is decided from the raw `jobCard` link, not the populated one.
- `GET /rfq/ready-for-rfq` (`vendorRFQ_read`): approved MRs with `itemsToRfq > 0` (used for the "Waiting for RFQ" KPI and the Create RFQ form's MR picker).
- `GET /rfq?rfqStatus=a,b,c`: one RFQ table with status filters. **Open** (default) = waiting_for_rfq, draft, sent, partially_received, all_received, closed; **Waiting for RFQ**; **PO Created** = po_generated (Purchase Order column links to the PO); **Cancelled**; **All**. Unknown status values match nothing. Rows include `purchaseOrder {poNumber, poStatus}`.
- `waiting_for_rfq` is a list-only status: approved MRs that still need an RFQ are returned as the first rows (`rowType: 'mr_waiting'`, `itemsToRfq`, `totalItems`, `approvedBy`, `approvedAt`), oldest approval first, then the RFQs. Pagination and search (MR number / item name) cover both; `pagination.waiting` gives their count. Supplier and date filters leave them out. Their only row action is **Create RFQ** (opens the form with the MR filled in).
- RFQ create/update (`validateAgainstMR`): MR must be approved; each line's quantity ≤ its `toRfq` (own RFQ excluded on update) → no duplicate RFQs. RFQ items store `mrItemIndex`. Cancel allowed until a supplier is selected (incl. `all_received`) and frees the quantities.
- Concurrency: approve / reject are one atomic `findOneAndUpdate` valid only while pending (two reviewers can't both decide); RFQ create / update run in a transaction that first bumps `MaterialRequisition.rfqLock`, so simultaneous RFQs for one MR are validated one at a time. Covered by an API test (98+ checks, races repeated 5×).
- Read access: MR detail, stock check and RFQ plan accept `materialRequisition_read`, `materialRequisition_approve` or `vendorRFQ_read`.
- MR list / review rows of approved MRs carry `rfqSummary {count, latest, isOpen, itemsToRfq, readyForIssue}`. It is used only to decide whether the Material Issue action shows. Each list shows only its own status (MR list: MR status; Review list: review status). RFQ and PO progress is shown in the MR detail (Vendor RFQ section and Activity), not as list badges.
- MR screen (approved): Vendor RFQ section (to buy / in RFQ / still to RFQ + linked RFQs) and **Create RFQ** (`/vendor-rfq/create?mrId=`); **Create Material Issue** only when a Job Card MR's stock covers everything.

### 3.3 Vendor RFQ & Quotes — `RFQ-YYYY-NNNN`, `QT-YYYY-NNNN`

Paper items only. RFQ fields: `materialRequisition` · `rfqDate` · `validUntil`* · `expectedDeliveryDate` · `suppliers[]{supplier, sentAt, sentVia, quoteReceived, quoteId}` · `items[]{itemType, item, itemModel, itemName*, itemCode, specification, description, requestedGsm, requestedSizeLength/Width, quantity*, unit*, deliveryLocation, remarks}` · `paymentTerms` `deliveryTerms` `specialInstructions` · `rfqStatus` · `selectedSupplier/Quote/Reason/At/By` · `purchaseOrderGenerated` · `purchaseOrder`.

Quote fields: `vendorRFQ` · `supplier` · `supplierRefNumber` · `quoteDate` · `validUntil` · `items[]{rfqItemIndex, itemName, requestedGsm/Size, hasAlternateSpec, offeredGsm/SizeLength/Width, alternateSpecReason, requestedQty, quotedQty*, unit, rate*, gstPercent(18), amount, gstAmount, totalAmount, deliveryDays, isAvailable, remarks}` · `subtotal` `totalGst` `grandTotal` (pre-save) · `freightCharges` `packingCharges` `otherCharges` · `quoteStatus` received/selected/rejected. Unique `{vendorRFQ, supplier}`.

Status: `draft` →send→ `sent` →quote→ `partially_received` / `all_received` →select-quote (`_approve`)→ `closed` →generate-po (`_approve`)→ `po_generated`; draft/sent/partial →cancel→ `cancelled` (no UI). Sending sends nothing (email TODO).

API `/admin/inventory/rfq`: `/pending`, `/by-supplier/:id`, `GET|PUT /quote/:quoteId`, `/stats`, CRUD, `/:id/send`, `/:id/quote`, `/:id/compare` (unused), `/:id/select-quote`, `/:id/generate-po`, `/:id/cancel`.

### 3.4 Purchase Order — `PO-YYYY-NNNN`

Fields: `supplier`* + copies `supplierGstNo` `supplierAddress` `contactPerson` `contactPhone` · `materialRequisition` · `linkedRfq` · `items[]{itemType*, item, itemModel, itemCode, itemName*, specification, hsnCode, quantity*, unit*, rate*, gstPercent(18), cgstAmount, sgstAmount, igstAmount, amount*, receivedQty, pendingQty, mrItemIndex, remarks}` · `subtotal` · `discountPercent/Amount` · `taxableAmount` · `cgst/sgst/igst/totalGstAmount` · `totalAmount` · `expectedDeliveryDate`* · `deliveryAddress` · `modeOfTransport` · `paymentTerms` · `termsAndConditions` `specialInstructions` `remarks` · `authorizedSignatory` · `poValidity` · `poStatus` · `requiresApproval` `approvalThreshold` · timestamps/actors · `vendorReferenceNo` · `grns[]`.

Status: `draft` →submit→ `pending_approval` (if total > threshold) or straight `approved` (approvedBy = submitter) → `sent_to_vendor` → `acknowledged` (no UI) → `partially_received` / `received` (set by GRN post, no guard); reject → back to `draft`; cancel (no UI) blocked only if receivedQty > 0.

Totals: backend applies the **average** GST % of all items to the taxable total; frontend applies per-line GST.

API `/admin/inventory/purchase-order`: `/dropdown-for-grn`, `/pending-approvals`, `/pending-receipt`, `/by-supplier/:id`, `/stats`, CRUD, `/:id/submit`, `/:id/approve`, `/:id/reject` (`reason` ≥10), `/:id/send-to-vendor`, `/:id/acknowledge`, `/:id/cancel`.

Hand-offs: create → `linkToMR` adds `poQty` to MR items (never reversed). RFQ `generate-po` builds the PO directly and skips this.

### 3.5 GRN — `GRN-YYYY-NNNN`

Fields: `purchaseOrder`* · `supplier`* · `receiptDate`* · `challanNumber/Date` · `supplierInvoiceNo/Date`* · `vehicleNumber` `transporterName` `driverName`* `lrNumber` `lotNumber` · `dcChallan{name,path}` · `receivingWarehouse`* · `numberOfPackages`* · `receivedBy`* · `items[]{poItemIndex*, itemType, item, itemModel, itemCode, itemName, specification, orderedQty, receivedQty, acceptedQty, rejectedQty, shortageQty, previousReceivedQty, pendingQty, weight*, weightUnit*, rejectionReason, rejectionReasonCode, batchNumber, expiryDate, manufacturingDate, storageLocation, locationName, unit, rate, amount, qcStatus pending/passed/failed/partial, qcRemarks}` · `subtotal` · `totalGstAmount` (never computed) · `totalAmount` · QC fields · `grnStatus` · `postedToInventory/At/By` · `inventoryTransactions[]` · `purchaseReturn` · `attachments[]`. (* = stripped by validator, can never be saved.)

Status: `draft` →submit-qc→ `pending_qc` →complete-qc→ `qc_passed` / `qc_failed`; skip-qc → `qc_passed`; reset-qc → `pending_qc`; `qc_passed` →post (`grn_post`)→ `posted`; cancel (not posted). Delete has no guard.

Post (transaction): per accepted item, match stock row by `{item or itemName+itemType, location, batch}`, `quantity += accepted`, **overwrite `rate`** with GRN rate, write `grn` ledger row; then PO `updateReceivedQty` (outside the session).

API `/admin/inventory/grn`: `/pending-qc`, `/ready-to-post`, `/by-po/:id`, `/by-supplier/:id`, `/stats`, CRUD (DELETE uses `grn_update`), `/:id/submit-qc`, `/:id/complete-qc`, `/:id/skip-qc`, `/:id/post`, `/:id/cancel`, `/:id/reset-qc`.

### 3.6 Material Issue — `ISS-YYYY-NNNN`

Fields: `materialRequisition` · `jobCard` · `issueDate`* · `issueType` · `issuedTo`* · `operator` · `department` · `items[]{itemType*, item, itemModel, itemCode, itemName*, specification, requestedQty, issuedQty*, returnedQty, consumedQty, unit*, inventoryStock, batchNumber, fromLocation, locationName, rate, amount, mrItemIndex, remarks, sentToJobWorkQty, reservationStatus}` · `totalAmount` · `issueStatus` draft/issued/partially_returned/returned/cancelled · `issuedAt/By` · `returns[]{returnDate, itemIndex, returnedQty, returnedBy, reason, transactionId}` · `inventoryTransactions[]` (never filled).

Status: `draft` →`POST /:id/issue`→ `issued` (deducts stock, updates MR issuedQty) →return→ `partially_returned` / `returned`; draft → cancel (no UI). No way to reverse an issued MI.

API `/admin/inventory/material-issue`: `/pending`, `/pending-returns`, `/by-job-card/:id`, `/by-mr/:id`, `/stats`, CRUD (DELETE uses `_update`), `/:id/issue`, `/:id/return`, `/:id/cancel`. Pages include `/material-issue/return/:id`.

### 3.7 Job Work Challan (manufacturing) — `JWO-YYYY-NNNN` / `JWI-YYYY-NNNN`

Fields: `challanType` outward/inward · `outwardChallanRef` · `jobCard` · `materialIssue` (not settable) · `vendor`* · `process`* · `processType` (enum, `''` fails) · `processDescription` · `wastagePercent` · `challanDate`* · `expectedReturnDate` · `actualReturnDate` · `items[]{itemType, itemName*, specification, batchNumber, sentQty, receivedQty, goodQty, rejectedQty, shortageQty, unit*, inventoryStock, fromLocation, toLocation, rate, amount, remarks, materialIssueRef, materialIssueItemIndex, wastageQty, wastagePercent, wastageReason}` · `totalAmount` · `jobWorkCharges` · `totalWastageQty` `totalShortageQty` `overallWastagePercent` · `challanStatus` · `sentAt/By` · `vendorAcknowledgedAt` · `receivedAt/By` · `closedAt/By` · `inwardChallans[]` · `inventoryTransactions[]`.

Outward: `draft` →send→ `sent` →acknowledge→ `acknowledged` →update-status→ `in_process` → `ready` → auto `closed` when fully received. Inward: `draft` →receive→ `received` →close→ `closed`. Cancel from draft. Only send/receive have UI buttons.

API `/admin/manufacturing/job-work` (all `jobWork_*`): `/pending-outward`, `/ready-for-inward`, `/by-vendor/:id`, `/by-job-card/:id`, `/job-cards-with-items`, `/available-items/:jobCardId`, `/material-issues/:jobCardId`, `POST /outward`, `POST /inward`, `GET /`, `GET|PUT|DELETE /:id`, `/:id/send`, `/:id/validate`, `/:id/acknowledge`, `/:id/update-status`, `/:id/receive`, `/:id/close`, `/:id/cancel`.

### 3.8 Stock Adjustment — `ADJ-YYYY-NNNN`

Fields: `adjustmentDate` · `adjustmentType` increase/decrease/write_off/correction/opening/audit (label only) · `reasonCode`* damaged/lost/found/expired/correction/opening/transfer/audit/other · `reasonDescription` · `inventoryAudit` · `items[]{itemType, item, itemModel, itemName*, itemCode, specification, inventoryStock, location, locationName, batchNumber, systemQty, adjustmentQty* (signed), newQty, unit*, rate, value, remarks, transactionId}` · `totalValue` · `adjustmentStatus` · `requiresApproval` `approvalThreshold` · approve/reject/post actors · `postedToInventory`.

Status: `draft` →submit→ `pending_approval` (value > threshold) or `approved` (auto) →approve/reject (`_approve`)→ `approved` / `rejected`; `approved` →post (`_post`, transaction)→ `posted`; cancel draft/pending (no UI).

API `/admin/inventory/adjustments`: `/pending-approvals`, `/summary-by-reason`, `/by-audit/:id`, CRUD, `/:id/submit`, `/:id/approve`, `/:id/reject` (`reason`), `/:id/post`, `/:id/cancel`. Page `/admin/inventory/stock-adjustment`.

### 3.9 Inventory Audit — `AUD-YYYY-NNNN` (backend only, no UI)

`draft` →initialize (snapshot stock)→ start → `in_progress` → count/recount/bulk-count → submit → `pending_review` → complete (`_approve`) → `completed` → generate-adjustments (one draft Stock Adjustment with variances). Never touches stock directly. API `/admin/inventory/audits/...`.

### 3.10 Purchase Return — `PR-YYYY-NNNN`

Fields: `grn`* · `purchaseOrder`* · `supplier`* · `returnDate`* · `returnType` rejection/excess/damaged_in_transit/wrong_item · `items[]{grnItemIndex (stores PO index), itemType, item, itemModel, itemCode, itemName, specification, unit, rejectedQty, returnQty, rejectionReason, rejectionReasonCode, rate, gstPercent, hsnCode, cgst/sgst/igstAmount, amount, remarks}` · totals · `returnStatus` draft/submitted/sent_to_vendor/acknowledged/credit_received/replacement_received/closed/cancelled · `disposition` return_to_vendor/scrap/rework/hold · dispatch fields · `vendorResponse` · `resolutionType` credit_note/replacement/price_adjustment/rejected/scrap · `debitNote` · `replacementGRN` · `stockAdjustment` (never set).

Never touches stock or ledger (correct: rejected qty never entered stock) and never updates the PO. Status flow submit → send-to-vendor → acknowledge → resolve; close/cancel have no UI.

API `/admin/inventory/purchase-return`: `/pending`, `/stats`, `/by-grn/:id`, `/by-supplier/:id`, `/can-create/:grnId`, `POST /from-grn/:grnId` (broken), CRUD, `/:id/submit`, `/:id/send-to-vendor`, `/:id/acknowledge`, `/:id/resolve`, `/:id/generate-debit-note`, `/:id/close`, `/:id/cancel`.

### 3.11 Debit Note — `DN-YYYY-NNNN`

Fields: `purchaseReturn`* · `vendor`* (ref **Vendor**, not Supplier) · `purchaseOrder` · `grn` · `debitNoteDate`* · `dueDate` · `debitNoteType` goods_return/price_difference/quality_claim/shortage · `items[]{description, quantity, unit, rate, hsnCode, gstPercent, cgst/sgst/igstAmount, amount}` · totals · `debitNoteStatus` draft/sent/accepted/partially_settled/settled/disputed/cancelled · `settledAmount` `pendingAmount` · `settlementHistory[]` · `bankDetails`.

API `/admin/inventory/debit-note`: `/pending`, `/stats`, `/by-vendor/:id`, `/by-purchase-return/:id`, `POST /from-purchase-return/:prId`, CRUD, `/:id/send`, `/:id/accept`, `/:id/settle` (`debitNote_settle`), `/:id/dispute`, `/:id/cancel`. No menu entry.

### 3.12 Dashboard & Reports

Dashboard `GET /admin/inventory/dashboard` (needs `inventoryStock_read`; page gate is `inventoryDashboard_read`). KPIs: stock value, low stock (by `reorderLevel`), pending approvals (MR/PO/adjustment `pending_approval`), GRNs pending QC, job work in process, today's activity, recent transactions, stock by category. `backend/modules/dashboard/.../inventoryDashboard.*` is a dead duplicate.

Reports `/admin/inventory/reports/*` (stock-summary, stock-movement, low-stock, dead-stock, transaction-history, supplier-purchase, consumption) have **no UI**.

---

## 3A. Supplier quotations by email (RFQ)

**Supplier page.** Same layout and styling as the staff *Record Quote* form (Poppins, same fields and defaults): Supplier Ref. No., Quote Date, Valid Until, Payment Terms; Quote Items table (Item, Req. Qty, Quote Qty, Unit, Rate, GST %, Amount incl. GST, Lead Time, Available) with the alternate-specification row for paper items; Additional Charges + Remarks and the Quote Summary. Submit asks for a confirmation; afterwards the form is read-only with a status bar and *Change Quote* until the deadline. The contact name defaults to the supplier's contact person; documents can still be sent by the API but are not on the form. Asset links carry `?v=N` (bump when app.css / app.js change).

**Flow.** Create RFQ → **Send** asks: *Email the RFQ to the suppliers* or *I will send it myself*.
Email: every supplier gets the RFQ with a private link `{PUBLIC_APP_URL}/vendor-quote/{token}`. The supplier opens the page (no login), enters per item: available yes/no, quantity, rate, GST %, delivery days, an optional different specification, plus freight / packing / other charges, terms, quote validity, contact and up to 5 attachments (PDF, image, Excel, Word; 10 MB each). The quote is stored as a normal `VendorQuote` (`submittedVia: 'vendor_link'`), so comparison and selection work unchanged. The supplier can revise until the deadline (`revision` counts versions) or press *Not able to quote* (reason required); a declined supplier can still quote before the deadline. After the deadline, selection or cancellation the page is read-only.

**RFQ status from responses.** No quote yet → `sent`; some quoted → `partially_received`; every supplier quoted or declined (at least one quote) → `all_received`.

**Buyer tools (Supplier Responses panel on the RFQ).** Per supplier: email status (emailed / failed with the error / no email / not emailed), link opened (first/last/count), response (quoted online or manual, declined with reason, awaiting, no response), total and lead time. Actions: copy link, send link on WhatsApp (uses the supplier phone), open the supplier page, send reminder, (re)send the RFQ email, replace link (old link stops working), enter / edit a quote manually. Header: remind all awaiting, change deadline (reason + optional email to suppliers that did not decline).

**Automatic reminder.** Every 30 minutes the server checks open RFQs whose deadline is within 24 hours and emails one reminder to suppliers that have not responded (emailed at least 12 hours earlier). Once per RFQ; runs again after a deadline change. Disable with `RFQ_AUTO_REMINDERS=false`.

**Security.** Token = 32 random bytes; stored as a SHA-256 hash plus an AES-256-GCM copy (to rebuild the link for reminders) in `rfqvendorlinks`, never in the RFQ or its audit history. One active link per supplier entry (unique partial index). Unknown, replaced and malformed links give the same 404 message. The page shows only our company, the RFQ number, items, terms, the buyer's name and the supplier's own quote: never other suppliers, prices, the MR or Job Card. Item names, specs and totals are always taken from the RFQ / computed on the server. Rate limits: 300 reads / 15 min per IP; 30 submissions / hour per link and 200 / hour per IP. Page served with a strict CSP, `Referrer-Policy: no-referrer`, `noindex`, `no-store`. Attachments get random file names under `uploads/vendor-quotes/<rfqId>/`.

**Audit / Activity.** Emails, reminders, failures, link opened, quotes submitted / revised online, declines, deadline changes and link replacements go to `VendorRFQ.communicationLog` (excluded from the audit diff) and show in the RFQ Activity, with the supplier contact as the actor for online responses. The buyer (RFQ creator) gets an email when a supplier submits, revises or declines.

**Settings (`backend/.env`).**

| Key | Purpose |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | Mail server (Office 365: smtp.office365.com / 587 / false; Gmail: smtp.gmail.com / 465 / true with an app password) |
| `SMTP_USER`, `SMTP_PASS` | Mailbox login |
| `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME` | Sender shown to suppliers (email defaults to `SMTP_USER`) |
| `PUBLIC_APP_URL` | Address suppliers can reach for this backend, e.g. the ngrok https URL of port 4004 (no trailing slash needed) |
| `ADMIN_APP_URL` | ERP address used in the buyer's alert email (e.g. http://localhost:3004) |
| `COMPANY_NAME`, `COMPANY_ADDRESS`, `COMPANY_PHONE`, `COMPANY_EMAIL`, `COMPANY_GSTIN` | Shown on emails and the supplier page (currently Shridaay Technolabs) |
| `VENDOR_LINK_SECRET` | Optional key for stored links (defaults to one derived from `JWT_SECRET`). Set once before going live; changing it (or `JWT_SECRET`) makes existing links get replaced on next use |
| `RFQ_AUTO_REMINDERS` | `false` turns the automatic reminder off |
| `BUYER_ALERT_TO` | Optional: send every "supplier responded" alert to this inbox instead of the RFQ creator |
| `RFQ_REPLY_TO` | Optional: Reply-To for supplier emails instead of the RFQ creator |
| `TRUST_PROXY` | Proxy setting for real client IPs (default `loopback`, right for ngrok on the same machine) |

`GET /admin/inventory/rfq/email-status` tells whether emailing is possible; *Send by email* is refused with a clear message until SMTP and `PUBLIC_APP_URL` are set (the RFQ stays a draft). The supplier link contains the public address, so if the ngrok address changes, links in emails already sent stop working: use a fixed ngrok domain, or resend / copy the links after a change.

**Endpoints.** Staff (`/admin/inventory/rfq`): `GET /email-status`, `POST /:id/send {sendVia: email|manual}`, `POST /:id/remind {entryIds?}`, `PATCH /:id/deadline {validUntil, reason, notifySuppliers}`, `POST /:id/suppliers/:entryId/resend`, `GET /:id/suppliers/:entryId/link`, `POST /:id/suppliers/:entryId/regenerate-link {sendEmail}`, `POST /:id/suppliers {supplierIds, sendVia, validUntil?, deadlineReason?, notifyExisting?}`, `POST /:id/suppliers/:entryId/withdraw {reason?, notifySupplier?}`. Public (`/vendor-quote`): `GET /:token` (page), `GET /api/:token`, `POST /api/:token/quote` (multipart: `payload` JSON + `attachments`), `POST /api/:token/decline`, `GET /api/:token/attachments/:id`.

**Changing the supplier list after sending (2026-10-14).** While the RFQ is Sent / Partially received / All received:
- *Add supplier* (a supplier was missed): only active suppliers not already on the RFQ; same items, quantities and deadline; emailed (own link) or "I'll send it myself". The entry is marked `addedAfterSend`. If the deadline has passed a new one is required (it is changed first, and the other waiting suppliers can be emailed the new date). All received → Partially received.
- *Withdraw* (sent to the wrong supplier): only a supplier that has not quoted or declined, and never the last one. The entry gets `responseStatus: 'withdrawn'` (+ who/when/reason); their page says no quotation is needed and refuses quotes/declines; reminders, deadline emails, links and manual quote entry skip them; they drop out of the response count and the RFQ status. Optional "no longer needed" email when they had been emailed. *Add back* reuses the same entry and link.
- Every write that changes the supplier list or a response bumps `responseRev`; status writes check it, so simultaneous changes (e.g. withdraw while the supplier submits) can't leave a wrong status. Logged as `supplier_added` / `supplier_withdrawn` in Activity.

## 3B. Purchase Order rules (2026-10-14)

**Money (one formula, `services/poCalc.js`, mirrored in `frontend/.../utils/poCalc.js`).** Per line: base = qty × rate; discount = line % then PO %; taxable = base − discount; GST = taxable × the line's own % (0% stays 0%; only a missing value defaults to 18%). Supplier state ≠ `COMPANY_STATE` (default Gujarat) → IGST, else CGST + SGST (supplier without a state → CGST + SGST). Charges (freight, packing, other) are final amounts added after GST. Total = taxable + GST + charges, rounded to paise. The server always recalculates; totals sent by a screen are ignored.

**From an RFQ (Convert to PO).** Only available, priced quote lines; each keeps `mrItemIndex` and `quotedQty`; `sourceQuote` set; freight/packing/other from the quote; delivery = today + longest quoted lead time (7 days if none); approval threshold applied. Supplier, items, rate and GST are locked to the quote; quantities can only be lowered (never above the quoted qty); dates, terms and charges can change. Manual create with `linkedRfq` is refused (use Convert to PO).

**MR quantities.** The PO owns the ordered quantity: after every create / update / cancel / delete / Convert to PO, the MR's `poQty` per line is recalculated from its active POs (not cancelled, not deleted), matched by `mrItemIndex` (or type + name for old POs). RFQs that became a PO (`po_generated`) no longer reserve quantity in the RFQ plan. Result: cancelling a PO or ordering less frees the quantity for a new RFQ.

**Workflow guards.** Every status change is one conditional update (double clicks / two users apply it once). Submit: above `po_approval_threshold` (default ₹50,000) → Pending Approval, else approved at once; refuses ₹0 totals, zero quantities and a past delivery date. The creator cannot approve their own PO unless the setting `po_allow_self_approval` is true. Reject needs a reason (≥ 10 characters, field `reason`). Edit and delete: drafts only (deleting an RFQ PO returns the RFQ to Supplier Selected). Cancel: reason required (≥ 5); refused after any receipt or while a GRN for the PO is not cancelled; releases the MR quantities. GRN posting updates the PO inside the GRN transaction and is refused for POs not with the supplier (e.g. cancelled) and for receipts above the ordered quantity.

**Screens.** PO list: Cancel (reason) and Supplier confirmed (optional reference) actions; edit/delete only for drafts; KPIs per status. PO form: live totals with the server formula, freight/packing/other inputs, IGST shown for other-state suppliers, quote-locked fields on RFQ POs.

**Data update applied 2026-10-14.** MR `poQty` recalculated for MR-2026-0001 and MR-2026-0007; draft RFQ POs PO-2026-0003 / 0004 re-priced (totals unchanged, charges now in their own fields, `sourceQuote` set). Received POs were not changed.

## 3C. Sending the PO to the supplier (2026-10-14)

**Send to Supplier** (approved POs) asks: *Email the PO* or *I will send it myself*. Email is checked before the status changes (SMTP, `PUBLIC_APP_URL`, supplier email), so a PO is never marked sent when it cannot be emailed; three clicks at once send one email.
**Email**: company header, PO / deliver-by / total strip, lines with GST, totals with CGST+SGST or IGST and charges, payment terms, **PDF attached** (`PO-xxxx.pdf`, built by `poPdf.service` with pdf-lib: header, supplier, order details, lines, taxes, charges, amount in Indian words, terms, signatory, page numbers), button *View & confirm order*. Reply-To = buyer (or `RFQ_REPLY_TO`).
**Supplier page** `/vendor-po/:token` (private link in `poSupplierLinks`, hashed + encrypted like RFQ links): PO details, items, summary, Download PDF; **Confirm order** (delivery date required, order / reference no., name, remarks) → status *Acknowledged* with `confirmedDeliveryDate`, `vendorReferenceNo`, `supplierResponse`; **Can't accept** (reason) → status **Rejected by Supplier** (`supplier_rejected`); the supplier can no longer confirm that version (see 3D). Both alert the buyer (or `BUYER_ALERT_TO`). Cancelled POs show a cancelled notice.
**Buyer tools** (PO screen, Supplier panel): email status, opened, supplier's answer; PDF, Email PO again, Copy link, WhatsApp. PO list badge shows *Confirmed by Supplier* / *Rejected by Supplier* / *Revision N: …*. Staff can still record a confirmation by hand (manual POs).
**Cancel** of a PO that was emailed sends the supplier a cancellation email. **Activity** for POs (`/activity/po/:id`): created, submitted / approved / rejected, sent, emails, opened, supplier confirmed / declined (attributed to the supplier contact), received, cancelled.
Endpoints: `POST /purchase-order/:id/send-to-vendor {sendVia}`, `POST /:id/resend-email`, `GET /:id/supplier-link`, `GET /:id/pdf`; public `GET /vendor-po/:token`, `GET /vendor-po/api/:token`, `GET /vendor-po/api/:token/pdf`, `POST /vendor-po/api/:token/confirm`, `POST /vendor-po/api/:token/decline`.

## 3D. Rejected POs and revisions (change orders) (2026-10-14)

Standard flow (as in SAP Ariba / Oracle / Coupa): once the supplier rejects a PO, the buyer acts.
- **Rejected by Supplier**: no confirm on the supplier page ("the buyer will send a revised order or cancel it"), no goods receipt. The PO screen shows the reason and three actions:
  - **Revise PO** (reason ≥ 10 chars): the current version is stored in `revisions[]` (full snapshot + total, sent date, supplier answer, why it was replaced, who, when) and the PO reopens as a **draft of revision N+1**. Supplier and requisition are fixed; for RFQ POs the rate and GST may change, quantity stays ≤ quoted. **Submit**: approval is needed again only if the new total is **higher than the version the supplier has and above the approval limit**; otherwise approved automatically. **Send** resets the supplier's answer; email subject *Revised Purchase Order PO-x (Revision N)*, explains it replaces the earlier version (old total + reason), PDF `PO-x-RN.pdf` with "Rev N" in the header; same supplier link, which now shows revision N.
  - **Send again unchanged** (note ≥ 5 chars, `POST /:id/reopen`): back to *Sent*, answer reset, emailed again with the buyer's note.
  - **Cancel PO** (as before; supplier emailed).
- **Revise PO** is also available on a PO that is *Sent* or *Confirmed* (change order), until goods are received (blocked by received qty or an open GRN).
- While a revision is not sent yet, the supplier page says the order is being revised and keeps showing the **last sent version**; **Discard revision** restores that version exactly (status, amounts, answer). A revision draft cannot be deleted.
- History: Supplier panel *Versions* table; Activity shows revision started (reason), discarded, sent revision N, submitted revision N for approval, sent again unchanged, and Total changes in ₹.
Endpoints: `POST /purchase-order/:id/revise {reason}`, `POST /:id/discard-revision`, `POST /:id/reopen {note}`.

## 3E. WhatsApp for RFQs and POs (2026-10-15)

Official Meta WhatsApp Business Platform (Cloud API); no unofficial tools. Off until the keys are in `backend/.env`; everything falls back to email.
- **Settings (.env):** `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_APP_ID` (only to submit the PDF templates), `WHATSAPP_VERIFY_TOKEN` (generated; enter the same text in Meta's webhook settings), `WHATSAPP_TEMPLATE_LANGUAGE` (en), `WHATSAPP_MONTHLY_LIMIT` (500; 0 = none). Code: `core/utils/whatsapp.js`.
- **Supplier master:** `whatsappNumber` (stored as country code + digits; 10 digits get 91) and `whatsappConsent {given, at, by}`. A supplier gets WhatsApp only with a valid number **and** consent, and only while the monthly limit is not reached.
- **Send dialogs (RFQ, Add supplier, PO):** Email + WhatsApp (recommended) / Email / WhatsApp / I will send it myself, with per-supplier channel chips. Checks run before the status changes. WhatsApp-only: a supplier not reachable on WhatsApp (no number, no consent, limit, Meta error) gets the email instead.
- **Templates** (`services/whatsappTemplates.js`, Utility, English): `rfq_request`, `rfq_reminder`, `rfq_deadline_changed`, `rfq_withdrawn`, `po_order` (PDF header), `po_revised` (PDF header), `po_cancelled`. URL buttons = `PUBLIC_APP_URL/vendor-quote/{{1}}` or `/vendor-po/{{1}}` with the supplier's private token; **if the public address changes, the templates must be submitted again**. Submit: `npm run whatsapp templates` (or POST `/admin/inventory/whatsapp/templates`); check: `npm run whatsapp status`; test: `npm run whatsapp test <number>` (Meta's `hello_world`).
- **Follow-ups go where the supplier was reached:** reminders (manual + automatic), deadline changes, withdrawal notice, PO resend / send again unchanged / revision / cancellation.
- **Delivery reports:** webhook `PUBLIC_APP_URL/webhooks/whatsapp` (GET verify with the verify token; POST checked with `X-Hub-Signature-256` + app secret, raw body, mounted before the rate limiter). Statuses sent → delivered → read (never backwards) / failed with Meta's reason, stored in `WhatsAppMessage` and on the RFQ line (`waStatus`…) or PO (`waStatus`…). A WhatsApp-only message that fails later → the email goes once (`fallbackEmailed`). Supplier replies → Activity + email alert to the buyer (no free-form replies from the ERP).
- **Screens:** Supplier panel ticks (✓ sent, ✓✓ delivered, blue ✓✓ read, failed with reason), "Send RFQ on WhatsApp", "WhatsApp PO again"; the old click-to-chat button is now "Share link from my WhatsApp" / "Share on my WhatsApp". Activity: messaged on WhatsApp, could not reach, read, replied.
- Endpoints: `POST /rfq/:id/suppliers/:entryId/whatsapp`, `POST /purchase-order/:id/resend-whatsapp`, `GET /whatsapp/status`, `POST /whatsapp/test {to}`, `POST /whatsapp/templates`; `sendVia` accepts `email|whatsapp|both|manual`.

## 4. Issue register

Severity: **C** critical (feature broken or stock/money wrong) · **H** high · **M** medium · **L** low.

### Cross-cutting
| ID | Sev | Issue | Where |
|---|---|---|---|
| X-01 | C | Stock writers do read-modify-save on `quantity` (no `$inc`); concurrent writes lose updates; six different writers with different formulas | grn, materialIssue, stockAdjustment, inventoryStock services; jobWorkChallan |
| X-02 | C | **Fixed 2026-10-16 in inventoryAudit.service and stockAdjustment.service** (vendorRFQ already clean): `new ApiError(HTTP_STATUS.X, msg)` — arguments swapped (signature is `(message, statusCode)`); guard errors become HTML 500s | inventoryAudit.service ×16, stockAdjustment.service ×8, vendorRFQ.service ×2 |
| X-03 | H | **Fixed 2026-10-15** (PO list, PO form, Stock Adjustment now send `reason`): Reject endpoints get `{rejectionReason}` but validators require `reason` → reject always 400 | PO (PurchaseOrderPage:166, Form:962), Stock Adjustment (StockAdjustment.jsx:129) |
| X-04 | H | **Fixed 2026-10-15 for PO** (validator allows null when the line has no master item; MaterialIssue validator still open): `itemModel: null` sent for films/packing/other; validators only accept Paper/InkAndChemical → 400 | PurchaseOrderForm:869, MaterialIssueForm:361 |
| X-05 | H | **Fixed 2026-10-13**: ManagePermissions now has an "Other" column for approve/post/settle/adjust/… (from `GET /permission/all` `actions`) | ManagePermissions.jsx |
| X-06 | H | Unescaped user text in `$regex` → 500 on `(`, `[`, `+`. **MR stock check fixed 2026-10-13**; still open in RFQ search, adjustment/audit/ledger search, reports | — |
| X-07 | M | Update via `findByIdAndUpdate` skips pre-save → stale totals/pendingQty | GRN, MR, PR, DN, JWC updates |
| X-08 | M | **Fixed 2026-10-16 for MR, JWC, DN** (MR: edit / delete only draft / pending / rejected, delete refused while RFQs / POs / issues exist; JWC: edit / delete drafts only; DN: delete drafts only, never one from a purchase return). GRN / MI / PR still open: No backend status guard on PUT/DELETE for MR, PO, GRN, MI, JWC, PR, DN | BaseService |
| X-09 | M | Two constants files drift (`backend/config` vs `backend/core/config`) | validators vs services |
| X-10 | M | Raw `filter` JSON from client merged into Mongo queries | core/utils/queryBuilder.js:58 |
| X-11 | M | `po.grns` ref `'GoodsReceiptNote'` but model is `'GRN'`; dead `{vendor:1}` indexes on PO/GRN/PR | models |
| X-12 | L | Dropdown limits 500/1000 silently capped at 200 (10 for GRN's PO list, see GRN-08) | various forms |

### Stock / ledger / locations
| ID | Sev | Issue | Where |
|---|---|---|---|
| STK-01 | C | `reserveStockForIssue` never called → no job-card reservations ever exist (job work send would throw "No reservation found") | materialIssue.service:306 |
| STK-02 | H | GRN post overwrites stock `rate` with latest price → whole stock revalued | grn.service:491 |
| STK-03 | H | `POST /stock/adjust` sets any quantity with no approval and no document | inventoryStock.service:237 |
| STK-04 | H | **Fixed 2026-10-15** (also a hook called after an early return that crashed the page; Back goes to /manufacturing/tracking): Stock Detail page uses wrong field names everywhere (shows 0 stock, empty history, Back → 404) | StockDetailView.jsx |
| STK-05 | M | No UI or seed for Locations and Settings → location dropdowns empty | — |
| STK-06 | M | Three different "low stock" rules (dashboard, tracking KPI, low-stock tab) | dashboard svc:150, inventoryStock.service:347/472 |
| STK-07 | M | "Adjust Stock" buttons gated on `inventorystock_update` (wrong case) / `stock_adjust` (doesn't exist) | InventoryTracking:246, StockDetailView:146 |
| STK-08 | L | Tracking "Level" bar uses `maxLevel || 100` → items ≥ 90 show "Overstocked" | InventoryTracking:211 |
| STK-09 | L | Ledger populate selects non-existent `name` on locations | inventoryTransaction.service:62 |
| STK-10 | H | **Fixed 2026-10-15**: paper stock lookup by GSM matched 170 GSM for 70 GSM (no boundary); pattern is now a whole number followed by GSM. Size filter is still OR + fallback (not changed) | inventoryStock.service getByItem |
| STK-11 | H | **Fixed 2026-10-15**: settings stored any value ("abc" threshold → every adjustment auto-approved; 0 became 10000 via `||`). `setSetting` keeps the type (number ≥ 0 / boolean / …) and refuses non-editable settings; thresholds read with `numberSetting` (0 kept) | inventorySettings.service, stockAdjustment / purchaseOrder thresholds |

### Material Requisition
| ID | Sev | Issue | Where |
|---|---|---|---|
| MR-01 | C | **Fixed 2026-10-13 for unapproved MRs**: PO coverage now keeps an unapproved MR in review (`partially_fulfilled`), via `MaterialRequisition.refreshFulfillmentStatus()` used by `linkToMR` and `syncPoQty`. MRs already stuck as `fulfilled` without approval need a data fix | MR model, purchaseOrder.service |
| MR-02 | C | Partial issue → `partially_fulfilled` → drops out of `/approved`; re-approve checks full qty → rest can't be issued | materialIssue.service:584 |
| MR-03 | H | **`sync-po-qty` fixed 2026-10-16** (reuses `recomputeMrPoQty`, cancelled POs excluded; needs `inventorySettings_update`): MR `poQty` never reversed on PO delete/cancel/edit; `sync-po-qty` counts cancelled POs | purchaseOrder.service, MR svc:1216 |
| MR-04 | H | Stock check: sums `quantity` not available, paper matched by name only (ignores GSM/size), no reservation, no units | MR svc:150-435 |
| MR-05 | H | Job-card MRs store `requestingDepartment: 'Production'` which the validator rejects → can't save from edit page; qty can be 0 with inputs locked | MR svc:925/1138/1029 |
| MR-06 | H | **Fixed 2026-10-16 for delete** (deleting a Job Card MR frees the Job Card; cancel still open). Create MR from a Job Card claims `mrCreated` in the same transaction as the MR, so a double click makes one MR: Delete/cancel never resets Job Card `mrCreated` → no new MR possible for that Job Card | MR svc:496, BaseService.delete |
| MR-07 | H | **Fixed 2026-10-13**: a PO no longer changes the status of draft / pending / closed MRs; approve also refuses an already-approved MR | refreshFulfillmentStatus, MR approve |
| MR-08 | M | **Fixed 2026-10-16**: MR `update()` keeps poQty / issuedQty of unchanged lines; after approval only remarks / required date change and item changes are refused: PUT strips `issuedQty`/`poQty` (not in item schema) → wipes fulfilment | MR validator |
| MR-09 | M | Films `filmType`/`width`, packing `specification`, other `description` entered but dropped | MRForm transformData:1119 |
| MR-10 | M | **Fixed 2026-10-13**: list Submit now accepts `department` or `requestingDepartment` | MaterialRequisition.jsx |
| MR-11 | L | List columns read non-existent `machine`, `mrNumber`, `urgency` (open); `under_review` badge **fixed 2026-10-13** | MaterialRequisition.jsx |
| MR-12 | C | **Fixed 2026-10-15**: a cancelled approved MR came back to life (any later PO / issue recount reset it to approved). `refreshFulfillmentStatus` now keeps cancelled / rejected; cancel is one conditional update and is refused while the MR has an open RFQ or a PO ("Cancel RFQ-… / PO-… first"); RFQ → PO is refused for an MR that is no longer orderable | MR model, materialRequisition.service cancel, vendorRFQ.service generatePurchaseOrder |
| MR-13 | H | **Fixed 2026-10-15**: RFQ plan counted received goods twice for a Job Card MR (as stock and as `poQty`), so the rest was never put out for RFQ. Plan now subtracts only what is still to arrive on its POs (`onOrder` = poQty − received); advance-purchase MRs unchanged | getRfqPlans |

### Vendor RFQ
| ID | Sev | Issue | Where |
|---|---|---|---|
| RFQ-01 | C | Generated PO skips `requiresApproval` (auto-approves any amount) and `linkToMR` (MR can be ordered twice) | vendorRFQ.service:557 |
| RFQ-02 | H | **Fixed 2026-10-13 in quotes** (0% kept); PO generation still uses `|| 18` (svc:523, PO stage) | vendorRFQ.service generatePurchaseOrder |
| RFQ-03 | H | Ranking **fixed 2026-10-13** (incomplete quotes ranked after complete ones, marked "Incomplete x/y"); PO generation still copies unavailable / ₹0 lines (PO stage) | vendorRFQ.service:521 |
| RFQ-04 | H | **Fixed 2026-10-13**: RFQ quantities come from the MR RFQ plan (`toRfq`) | rfq-plan |
| RFQ-05 | M | **Fixed 2026-10-13**: duplicate quantities blocked on the server via `mrItemIndex` | vendorRFQ.service validateAgainstMR |
| RFQ-06 | M | **Fixed 2026-10-13**: Cancel RFQ action (with reason) until a supplier is selected; delete only drafts | VendorRFQPage |
| RFQ-07 | M | PO item `amount` includes GST (normal POs exclude it); always CGST/SGST; alternate spec lost | svc:521-588 |
| RFQ-08 | L | List badges **fixed 2026-10-13**; `?editId=` redirect after Create PO still not handled | VendorRFQPage:87 |
| RFQ-09 | M | **Fixed 2026-10-15**: RFQ / PO lines without `mrItemIndex` skipped the MR quantity check; they are now matched to the MR line (`matchMrLine`: index, item, or type + name) and keep the index | validateAgainstMR, assertWithinMr |
| RFQ-10 | M | **Fixed 2026-10-15**: quoted quantity had no upper limit; supplier page and staff quote entry / edit now refuse a quantity above the RFQ line (less = partial supply is fine) | vendorPortal submit, assertQuoteQuantities |

### Purchase Order
| ID | Sev | Issue | Where |
|---|---|---|---|
| PO-01 | H | **Fixed 2026-10-14**: GST is calculated line by line in poCalc (server) and utils/poCalc (form preview) |
| PO-02 | H | **Fixed 2026-10-14**: delivery date today is accepted; earlier days refused |
| PO-03 | H | **Fixed 2026-10-14**: receipts only for POs with the supplier, inside the GRN transaction; over-receipt refused |
| PO-04 | M | Selecting a Job Card whose MR isn't under_review fails ("Failed to load MR data") | PurchaseOrderForm:431 |
| PO-05 | M | **Fixed 2026-10-14**: 0% GST kept everywhere |
| PO-06 | M | **Fixed 2026-10-14**: print shows supplier name, payment terms in words, GST %, charges |
| PO-07 | L | **Fixed 2026-10-14**: stats per status (aggregate), KPI labels and Received badge |
| PO-08 | H | **Fixed 2026-10-15**: a direct PO for an MR was not limited (two POs of 1000 for a 1000 line). `assertWithinMr` now allows only what the MR still needs bought — same rule as RFQ (`toRfq`), the PO's own saved lines counted on edit. PO form takes its default quantities from `GET /material-requisition/:id/rfq-plan` and sends `mrItemIndex` | purchaseOrder.service create/update, PurchaseOrderForm fetchMRData |

### GRN
| ID | Sev | Issue | Where |
|---|---|---|---|
| GRN-01 | C | Over-receipt: cap uses PO receivedQty which only changes on post → two draft GRNs can both receive full qty | grn.service:110 |
| GRN-12 | C | **Fixed 2026-10-15**: a multi-line PO could not be received in part (form sent every PO line, 0-qty lines refused). Form now sends only lines with qty > 0 and pre-fills ordered − received − closed short; GRN edit matches lines by `poItemIndex`; an edit during QC keeps lines it doesn't mention | GoodsReceiptNoteForm, grn.service update |
| GRN-02 | H | PO update outside the post transaction | grn.service:575 |
| GRN-03 | H | Posted GRN can be soft-deleted | BaseService.delete |
| GRN-04 | H | All stock lands in a location-less row (no storage location input) | GRNForm:337/522 |
| GRN-05 | H | Draft PUT accepts `grnStatus` and `purchaseOrder` (skip QC / swap PO) | grn.service:249 |
| GRN-06 | M | Reset QC / cancel allowed after a Purchase Return exists | grn.service:611/650 |
| GRN-07 | M | Soft-deleted stock row or `""` batch → duplicate-key error blocks posting | grn.service:467 |
| GRN-08 | M | PO dropdown shows only 10 POs (params `{}` overrides limit) | GRNForm:146 |
| GRN-09 | M | Supplier invoice no/date, driver, packages, weight never saved (not in validator) | grn.validator |
| GRN-10 | M | QC notes bound to general `remarks`; QC inspector/date never sent | GRNForm |
| GRN-11 | L | Print reads `vendor.name`; delete button uses unseeded `grn_delete`; GST never computed | GRNPrintTemplate:63 |
| GRN-13 | M | **Fixed 2026-10-15**: GRN rate (stock value) was the PO rate before discount while returns / debit notes use the discounted rate. GRN line rate is now the PO line's taxable value per unit (`priceLine`) | grn.service enrichItemsFromPO, GoodsReceiptNoteForm |

### Material Issue
| ID | Sev | Issue | Where |
|---|---|---|---|
| MI-01 | C | Deduct is silent-partial: `min(issued, stock)`; issue says 100, stock drops 30, MR credited 100 | materialIssue.service:413 |
| MI-02 | C | No transaction: partial failure leaves stock deducted with issue still draft; retry deducts again | confirmIssue |
| MI-03 | H | Item reference always null (reads `mrItem.itemId`, field is `item`) → stock found by exact name only | MaterialIssueForm:235 |
| MI-04 | H | Editing a draft issue always fails (remaining qty not loaded) | MaterialIssueForm:150-171/345 |
| MI-05 | H | Return action only for `issued`, not `partially_returned` | MaterialIssue.jsx:169 |
| MI-06 | M | Over-issue across drafts (MR issuedQty only updates at confirm); returns never reduce MR issuedQty | MI svc:44-89 |
| MI-07 | M | Return can add stock to a different row than it left | addStockOnReturn:481 |
| MI-08 | L | Toasts say "stock reserved" but stock is deducted; rate/totalAmount always 0 | MaterialIssueForm:430 |

### Job Work (manufacturing)
| ID | Sev | Issue | Where |
|---|---|---|---|
| JW-01 | C | Backend checks `jobWork_*` permissions that aren't seeded → unusable for everyone but Super Admin | jobWorkChallan.routes.js |
| JW-02 | C | Send/receive move no stock and no MI qty: validator strips `materialIssueRef`, frontend sends `inventoryStockRef` not `inventoryStock` | JWC validator, JobWorkChallanForm:340 |
| JW-03 | C | Reservation design contradicts issue (issue already deducts); fixing JW-02 naively double-deducts | see STK-01 |
| JW-04 | H | Editing a draft inward wipes received/good/rejected (validator alternatives pick outward schema) | JWC validator:141 |
| JW-05 | H | Manual outward can't be created (sentQty capped to availableQty 0); every Job Card row must be sent | JobWorkChallanForm:54/362 |
| JW-06 | H | Empty Expected Return Date / Process Type fail validation though the form doesn't require them | JWC validator:102, model:58 |
| JW-07 | H | Inward can't be created from the UI (no link generates `?outwardId=`) | JobWorkInward.jsx |
| JW-08 | M | Outward never closes if any rejection/wastage (receivedQty adds only goodQty); no manual close | receiveInward |
| JW-09 | M | Dashboard "Job Work In Process" filters `in_progress` (enum is `in_process`) and omits `ready` | inventoryDashboard.service:517 |
| JW-10 | L | Print template reads non-existent fields; list Quality column reads non-existent `qualityStatus` | JWCPrintTemplate |

### Stock Adjustment & Audit
| ID | Sev | Issue | Where |
|---|---|---|---|
| ADJ-01 | C | **Fixed 2026-10-16** (stock row created like GRN posting, matched by item / name + type, location, batch): Posting a positive adjustment with no stock row calls non-existent `InventoryStock.generateStockNumber()` → 500 (opening stock impossible) | stockAdjustment.service:405 |
| ADJ-02 | C | Editing an audit-generated (or any) correction turns negative qty positive (form only signs decrease/write_off) | StockAdjustmentForm:318 |
| ADJ-03 | H | **Fixed 2026-10-16**: status / approval / posting fields are not accepted by PUT (validator and service); the form saves then calls `POST /:id/submit`. Submit / approve / reject / post / cancel are conditional updates (run once); the creator cannot approve unless `adjustment_allow_self_approval` is true: PUT accepts `adjustmentStatus` → approval bypass (draft → approved/posted) | adjustment validator:83, svc:231 |
| ADJ-04 | H | Threshold dodge: rate is free text; audit adjustments never set `requiresApproval` | svc:48, audit svc:536 |
| ADJ-05 | M | Decreases can consume reserved stock; posting can hit soft-deleted rows | svc:389/435 |
| AUD-01 | M | No Inventory Audit UI at all | — |
| AUD-02 | M | Audit variance applied as a delta to current stock → wrong if stock moved during count | audit svc:526 |
| AUD-03 | L | Recount value overrides later counts forever | audit model:335 |

### Purchase Return & Debit Note
| ID | Sev | Issue | Where |
|---|---|---|---|
| DN-01 | C | Generate Debit Note crashes: populates `vendor` on PR (field is `supplier`) | debitNote.service:36/69 |
| DN-02 | C | **Resolved 2026-10-15 by removing manual create** (debit notes come only from a purchase return decision; POST / refuses, /debit-note/create redirects): Manual DN create / draft edit always fail (validator needs `vendor`, rejects nulls; no number/totals) | debitNote.validator, DebitNoteForm:310 |
| PR-01 | H | Can return/claim more than rejected (no `returnQty ≤ rejectedQty` check; qty and rate from client) | purchaseReturn.service:615 |
| PR-02 | H | GST forced to 18%, IGST never used, HSN not copied | PurchaseReturnForm:382 |
| PR-03 | H | Duplicate PRs per GRN via API; delete leaves GRN locked to a deleted PR | svc:672 |
| PR-04 | M | `POST /from-grn` always fails (missing required `totalAmount`) | svc:97 |
| PR-05 | M | PR GRN dropdown lists only `qc_failed`, backend `from-grn` needs `posted` | PurchaseReturnForm:154 |
| PR-06 | M | Cancelling a PR leaves its DN live; disputed DN has no exit; close/cancel no UI | services |
| PR-07 | L | Print buttons render nothing (no templates); no Debit Note menu entry; float rounding blocks settlement | PrintButton, Navbar |
| PR-08 | C | **Fixed 2026-10-15**: rule "replacement counts last": on a PO line, deliveries fill the normal balance first, so the open returns still wait for min(their qty, open qty on the line), shared oldest first (`allocateReplacements`, run after each GRN post, after the GRN's own return is created). A debit-note decision debits / re-orders only what is still owed (none → return complete); a replacement decision with everything already re-sent closes at once. Normal balance deliveries no longer close a waiting replacement. Debit note email lists the debited lines | purchaseReturnFlow.service |

### Dashboard, reports, wiring
| ID | Sev | Issue | Where |
|---|---|---|---|
| DASH-01 | M | Page gate `inventoryDashboard_read`, API needs `inventoryStock_read` | dashboard.routes |
| DASH-02 | M | No UI for any inventory report; `vendor-purchase` endpoint path wrong (`supplier-purchase`) | endpoints.js:367 |
| DASH-03 | M | Stock-movement totals count positive adjustments as OUT; dead-stock flags new stock; consumption ignores returns; `toDate` drops last day | inventoryReport.service |
| DASH-04 | L | StatusFlowStepper mutates shared step config (one rejected MR turns step 4 red for the session) | StatusFlowStepper.jsx:185 |
| DASH-05 | L | Dead code: InventoryNavbar, InventoryLayout, dashboard-module copy of inventory dashboard, unused `INVENTORY` route constants | — |
| PERM-01 | M | `grn_delete` / `materialIssue_delete` checked in UI but not seeded; backend DELETE checks `_update` | GoodsReceiptNote:373, MaterialIssue:257 |
| PERM-02 | M | `seed_comprehensive_data.js` wipes all collections including permissions/roles and re-creates none for inventory | backend root |
