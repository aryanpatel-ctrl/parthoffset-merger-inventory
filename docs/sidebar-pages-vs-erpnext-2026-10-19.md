# Every sidebar page compared with ERPNext (2026-10-19)

Read-only review of all 21 inventory sidebar pages against ERPNext v16.37.0 (source in
`freelancing/medical/frappe-bench/apps/erpnext`). Three parallel reviews read both codebases; the main claims were
re-checked by hand (marked **checked**). Items marked *reading only* were confirmed by reading the code path, not by
running it.

## 1. Broken today (fix first)

| # | Where | What goes wrong | Status |
|---|---|---|---|
| B1 | Purchase Order revise | A partly received PO under revision drops to `draft`, so no GRN can be posted until the revision is sent (`purchaseOrder.service.js` revise → `poStatus: draft`; GRN needs `OPEN_FOR_RECEIPT`). Introduced by the §14 change. ERPNext "Update Items" never stops receiving. | checked |
| B2 | Purchase Return / Debit Note | Settling the debit note in full closes the return even if the goods never left (`purchaseReturnFlow.onDebitNoteSettled`); "Goods dispatched" is then refused and the quarantine release guard ignores closed returns, so goods already debited can be released into usable stock. | checked |
| B3 | Purchase Return dispute | Goods can be dispatched while the return still awaits the supplier's decision; if the supplier then disputes and the buyer accepts ("kept"), the full return quantity is posted into stock although it is at the supplier. | reading only |
| B4 | Quarantine page | "Scrap" sends a scrap transfer out of the quarantine bin, which the server always refuses (`Quarantine.jsx` → `stockTransfer.service.js` HELD guard). | checked |
| B5 | Stock Adjustment form | The sign comes from the type: only Decrease / Write off subtract, so "Correction" and "Physical count" can only add. Opening an audit-generated (mixed-sign, type `correction`) adjustment with Edit and saving turns every decrease into an increase. | checked |
| B6 | Supplier Invoice | Release hold, Mark paid and Cancel are reachable only by typing the edit URL (list opens a read-only popup, edit is draft-only, no document page). The PO picker leaves out `closed` POs, so a PO closed short cannot be billed from the form. | checked |
| B7 | Inventory Dashboard | Page permission `inventoryDashboard_read`, API permission `inventoryStock_read`: a user with only the first sees an error. | checked |
| B8 | Material Issue | When the MR unit differs from the stock unit (Ream vs Sheets), the form sends the MR unit, the server refuses it, and the MR cap compares stock-unit quantity with MR-unit remaining. | reading only |
| B9 | Stock Aging | `lastInDate` is set to "now" on every inflow (a 5 kg return, a top-up GRN, a transfer), so a whole lot's age resets to 0 days. | checked |
| B10 | Stock Balance | "Adjust Stock" checks permission `inventorystock_update` (lower-case s), which does not exist: only Super Admin sees it. | checked |
| B11 | Stock Ledger | Column filters do nothing (the service never reads `query.filter`); locations populate an absent `name` field. | reading only |
| B12 | Material Requisition | The notice says "raise a supplementary MR" but no screen opens the form with the Job Card, so wastage extra material has no UI path. | checked |

## 2. Page-by-page verdict

| Section | Page | Verdict | Top changes |
|---|---|---|---|
| Inventory | Dashboard | Needs work | B7; replace the Job Work card with buyer queues (MRs to buy, overdue POs, POs to bill, RFQs past deadline) and make every card open a filtered list; low stock per item on projected qty; delete the dead copy in `backend/modules/dashboard`. |
| Inventory | Material Requisition | Mostly standard | Show ordering progress (Partly ordered / Ordered / Received) and let an advance-purchase MR finish; B12; per-line required-by date; delete the dead create branch in `MaterialRequisitionDoc` and dead branches in `MaterialRequisitionForm`; drop the ignored "Requested By" field. |
| Inventory | Review | Mostly standard | Remove inline Approve/Reject icons (decide on the page with stock shown); open `/material-requisition/:id` instead of the duplicate `/review/:id`, Approve as primary for approvers, hidden from the requester; remove the dead `under_review` step. |
| Inventory | Vendor RFQ | Mostly standard (richer than ERPNext) | "Lowest" on landed cost net of creditable GST, not grand total; show last purchase rate; make the document page the only quote / select / Create PO path (remove the form's compare + convert, `/quotes` and `/compare` routes, the list's Create PO); rename stored `closed` → awarded. |
| Inventory | Purchase Order | Needs work | B1; billing visibility (billed qty, "To bill", Create ▸ Supplier Invoice, invoices / returns / debit notes in Connections); On Hold and Re-open after Close; payment terms as codes + advance; remove unguarded list row actions; fix dialog minimums (Revise 10, Send again 5). |
| Inventory | Gate Entry | Needs work (justified, not in ERPNext) | Document page and stay on the record after "Record at gate"; one truck / challan over several POs; e-way bill no., weighbridge weights, own permission. |
| Inventory | Goods Receipt (GRN) | Mostly standard | Several batches / reels per PO line and a challan split over several POs; billing status + Create ▸ Supplier Invoice; refuse cancel while a bill covers it (decision 1); one status pill ("QC done", drop "In Process"); QC by item type and a QC permission. |
| Inventory | Supplier Invoice | Needs work | B6; one bill over several POs; bill-number uniqueness per financial year; due date and part payment. |
| Returns | Purchase Return | Needs work | B2, B3; return of accepted goods found bad later (S13); printable return challan with e-way bill; remove dead routes, statuses and `purchaseReturnStatus.js`. |
| Returns | Debit Note | Mostly standard | Remove `DebitNoteForm.jsx` and the unreachable draft / sent actions; supplier's original invoice no. and a printable note; decision on price-difference / shortage notes (conflicts with "no manual DN"). |
| Setup | Supplier Terms | Mostly standard | Apply MOQ / pack size / rate contracts on the RFQ → award → PO path too; pick items and units from the master; show contracts as expired, block overlaps. |
| Stores | Material Issue | Mostly standard | B8; separate, cancellable returns; pick lot / bin per line; issue without a Job Card for machine / department consumables. |
| Stores | Stock Transfer | Needs work | Document page with history; remove purpose "scrap" (bypasses adjustment approval); refuse plain transfers into scrap / in-transit / at-vendor bins. |
| Stores | Stock Adjustment | Needs work | B5; post a count as an absolute quantity on the count date; a count screen (the audit API has none); merge the overlapping "type" and "reason" lists. |
| Stock | Stock Balance | Needs work | Item-level balance with reserved / available / value, at `/inventory/stock-balance`; one low-stock definition with levels on the item, editable; fix the KPIs (rows vs items, held bins); B10. |
| Stock | Stock Ledger | Needs work | B11; bin, batch and value columns with item / bin / batch / date filters; link the voucher; mark cancelled rows; date every document the same way. |
| Stock | Stock Aging | Mostly standard | B9; per-item roll-up and bin filter; held bins out of the totals. |
| Tools | Quarantine | Mostly standard | B4; partial release / scrap; breadcrumb under Stock. |
| Tools | Ledger Check | Standard | Also check value and the running balance; persist the result; stronger permission to run it. |

## 3. Unnecessary or duplicate (remove)

- Two ways to do one thing: Review inline icons and "Open in review"; RFQ classic-form compare / convert paths and the list's Create PO; PO list row actions and the PO form's Approve / Reject; Debit Note form.
- Dead code and routes: `backend/modules/dashboard` inventory copy; `/vendor-rfq/quotes/:id`, `/vendor-rfq/compare/:id`, backend `GET /rfq/:id/compare`; purchase-return routes `/`, `/from-grn`, `/submit`, `/acknowledge`, `/close`, `/resolve`, `/generate-debit-note`; debit note `/from-purchase-return`; PO form `?rfqId=` / `?mrId=` paths; MR `under_review` / start-review; `origin: sales_order` leftovers.
- Labels that mean something else: RFQ `closed` shown as "Supplier selected"; GRN "QC passed" for partly rejected; list status maps that differ from the registry (GRN, Material Issue, Stock Transfer, Debit Note).
- Job Work card on the Inventory Dashboard (Manufacturing scope); KPI count cards on the Stock Ledger.

## 4. Missing pages a factory like this needs (ERPNext has them)

| Missing | Priority |
|---|---|
| Stores & bins (warehouse) master screen: bins can only be made by API or seed | Must |
| Stock count screen (physical audit has an API but no screen) | Must |
| Item-level stock balance with reserved / available / value | Must |
| Billing visibility from PO / GRN ("received, not billed") | Must |
| Item master for films and packing (today name-typed, a typo makes a new item) | Should |
| Reorder levels on the item, low-stock list | Should |
| Job Card consumption report (endpoint exists, no screen) | Should |

## 5. Decisions needed from the owner

1. Debit notes for price difference / shortage / quality claims: allow raising them by hand (conflicts with today's "no manual DN" rule)?
2. Should the PO form accept advance-purchase MRs too (today only Job Card MRs; others go through an RFQ)?
3. Should a Material Issue return reopen the MR line (today it does: a returned 5 kg shows "still to issue" again)?
4. Show the MR page's Connections tab again (removed earlier by request)?
5. Plus the four open decisions in `inventory-audit-2026-10-18.md` §15.

## 6. Fixed the same day (B1-B12)

| # | Fix | Tests |
|---|---|---|
| B1 | One "open for receipt" rule (`purchaseOrder.service.js` `isOpenForReceipt`): a sent PO whose revision is being prepared stays open for GRNs / gate entries; posting during a revision keeps the status; sending the revision lands on partly received / received; a revision line cannot go below received + closed short + quantity in unposted GRNs; discarding a revision keeps receipts made during it. PO page offers GRN during the revision. | `fixBatch1` |
| B2 | A return closes only when the debit note is settled AND the goods are dispatched (whichever comes last); dispatch is allowed on an older closed-but-never-dispatched return; the quarantine release guard counts every undispatched return. | `fixBatch1`, browser `supplier-links` |
| B3 | Once dispatched: supplier dispute refused (portal hides it), dispute acceptance refused, cancel "kept" refused. | `fixBatch1` |
| B4 | Scrap out of quarantine allowed, limited like a release by what open undispatched returns hold. | `fixBatch1` |
| B5 | Adjustment sign by type (increase +, decrease / write off −, correction / audit per line); Edit keeps stored signs; server refuses wrong signs; rate read-only on existing rows. | `fixBatch2`, `npm run test:adjustment` |
| B6 | Supplier bills have their own page (`/inventory/supplier-invoice/:id`), opened from the list, with Release hold / Mark paid / Cancel; Submit stays on the bill; closed POs can be billed; draft editing gated by permission. | browser `supplier-invoice` |
| B7 | Dashboard API accepts `inventoryDashboard_read` or `inventoryStock_read`. | — |
| B8 | Issue lines in the MR unit (e.g. Ream) convert to the stock unit (Sheets) for stock; MR cap and re-sum in the MR unit; the form's remaining matches the server's. | `fixBatch2`, `npm run test:issue` |
| B9 | `firstInDate` on stock rows (posting date, never moved by returns / top-ups / transfers); Stock Aging ages from it; held bins kept out of bucket totals (`summary.held`). | `fixBatch2`, `stockAging` |
| B10 | "Adjust Stock" checks `stockAdjustment_create`. | — |
| B11 | Stock Ledger column filters applied safely; bin, batch and cancelled / reversal shown. | `fixBatch2` |
| B12 | MR page Create ▸ "Supplementary MR (extra material)" for Job Card MRs. | browser `supplementary-mr` |
| extra | List column filters on every standard list were ignored (the safety filter dropped the `$and` group the lists send); groups are now kept with every clause sanitized. | `unit/queryBuilder`, `edgeCases` "list column filters" |

Results: backend 22 suites, 218 passed, 4 skipped (4 of 5 full runs clean; one run failed once in `stockFlows` "MR-A cancelled frees its reservation", never reproduced alone 6/6 — message not captured); browser 16 / 16; smoke tests and build pass.
Left open from the helpers: gate entry and PO list row "Create GRN" still use the plain status list for a PO under revision (gate entry form fixed); Job Work reads issue lines in one unit (out of scope); a migration to backfill `firstInDate` would give truer ages for old rows.

## 7. Leftovers closed and duplicates removed (same day)

**Leftovers:** "Create GRN" on the PO list and the PO form uses the same "can receive goods" rule as the PO page (`docLifecycle.isPoOpenForReceipt`) and needs `grn_create`. Old stock rows get their true age with `backend/scripts/backfill-first-in-date.js` (dry run by default, `--apply` to write; tested in `integration/backfillFirstInDate.test.js`).

**One path per action now:**
- Review list: no inline approve / reject; rows open the MR page, where an approver who is not the requester gets Approve as the main button. `/review/:id` redirects to the MR page. "All" includes closed / cancelled MRs.
- MR: "Open in review" removed from the list; Cancel for draft / pending and Delete for unsubmitted MRs on the page; the ignored "Requested By" removed; the create form trimmed to create only (2,871 → ~1,880 lines); the page's unreachable create branch removed; MR step bar Fill form → Submitted → Approved.
- RFQ: the classic form creates and edits drafts only (1,897 → ~1,140 lines); `/compare/:id` and `/quotes/:id` redirect to the RFQ page; the list's Create PO removed; list status words from the registry; backend `GET /rfq/:id/compare` removed; step-bar words match the pill.
- PO: list row Submit / Approve / Reject / Send removed (on the page); form Approve / Reject removed; dead `?rfqId=` / `?mrId=` paths removed; Revise needs 10 characters and "Send again unchanged" 5, like the server.
- Dashboard: Job Work card removed; approvals open the Review queue, PO approvals open the PO list filtered to pending; distinct items counted.
- Purchase return: 7 dead routes removed; the old view page and status file deleted; list Edit icon removed.
- Debit note: the 1,000-line form deleted (`/edit/:id` redirects to the page); "Edit remarks…" on the page; dead `from-purchase-return` route removed.
- GRN: one status pill ("QC done" for a completed check, also with rejections); the derived "In Process" status and QC column removed; Cancel on the list gated like the page; the QC grid's browser confirm replaced by a dialog.
- Lists for Material Issue, Stock Transfer and Debit Note use the status registry; the Stock Ledger KPI cards removed.
- MR "start review" removed (nothing called it); the unused inventory dashboard copy under `backend/modules/dashboard` deleted; dead endpoint constants removed; purchase-returns-by-supplier address fixed.
- Kept on purpose: enum values old documents may hold (`under_review`, `sales_order`, draft / sent debit notes); `select-quote` without a reason is still accepted by the API (tests and tools send none).

**Results:** frontend build, all smoke tests and 16 / 16 browser specs pass. Backend: 23 suites / 220 passed / 4 skipped in clean runs; under full parallel load an occasional single failure (a 60-second timeout, an in-memory database connection drop, a 401, a 404) that never reproduces when the suite runs alone. Treat as test-environment load; `npx jest --runInBand` runs serially.

**Atlas after deploy (cumulative):** `node seed_inventory_permissions.js`; `node scripts/grant-new-inventory-permissions.js --apply`; `node scripts/migrate-stock-indexes.js`; `node scripts/backfill-first-in-date.js` (check the dry run, then `--apply`).

**Added 2026-10-20 (live test fixes):** after deploy also run, once, *Material Requisition ▸ sync PO quantities* (`POST /admin/inventory/material-requisition/sync-po-qty`, an inventory-settings admin): it recounts every MR, so advance purchases that were already fully received show "Received". Check the Inventory setting `reorder_mr_auto_approve`: off (the new default) sends the urgent re-order MR after a debit note to Review; a saved "true" keeps the old automatic approval. `gst_rates` (default 0, 0.25, 3, 5, 12, 18, 28, 40) lists the GST % accepted on purchase documents.
