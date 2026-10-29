# Inbound edge-case tracker

One list for every inbound (procure-to-store) edge case, so none is missed. Sources:
- **Agreed standard:** *Designing a Custom Inventory Module* (Gemini chat PDF).
- **Code audit:** 2026-10-16. Every "In code" value was checked in the code, with file and line.

Last updated: **2026-10-16**

## Status legend

| Status | Meaning |
|---|---|
| ⬜ Pending | Not started |
| 🔍 Research done | Checked how SAP / Oracle / Dynamics / Odoo / ERPNext solve it; solution agreed with you |
| 🛠️ Under development | Being built |
| ✅ Completed | Built, and the automated tests pass |
| 🏁 Tested perfectly | Also tested live by you, step by step, with the database checked |

"**In code**" is what the code audit found *before* any fix: ✅ handled · 🟡 partly · ❌ missing.

## Summary

| Status | Count |
|---|---|
| ⬜ Pending | 1 |
| 🔍 Research done | 0 |
| 🛠️ Under development | 0 |
| ✅ Completed | 79 |
| 🏁 Tested perfectly | 8 |
| **Total** | **88** |

The total is 67 edge cases + 8 confirmed bugs + 10 reported findings + 1 test-maintenance item + 2 flow-polish items.

## Work order (agreed: one issue at a time, research the global standard first)

| # | Issue | Covers | Status |
|---|---|---|---|
| 1 | Same stock counted for every MR → reservation for Job Card MRs | B1, #3, #59 | ✅ Completed (needs your live test) |
| 2 | One MR per Job Card guard | B2, #5 | ✅ Completed (needs your live test) |
| 3 | Rejected replacement closes the wrong return | B3, #46 | ✅ Completed (needs your live test) |
| 4 | `shortClosedQty` wrong after debit-note cancel | B4, #64 | ✅ Completed (needs your live test) |
| 5 | Delivery tolerance (±%) | #25 | ⬜ Pending |
| 6 | Split award across vendors + L2 fallback | #13, #22 | ⬜ Pending |

---

## 1. Material Requisition (demand)

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 1 | MR must be approved before RFQ / PO | ✅ | ✅ Completed | |
| 2 | MR origins: Job Card / urgent Work Order / speculative with justification | 🟡 | ✅ Completed | MR `origin`: job_card / advance_purchase. Advance purchase needs a purpose (setting `mr_advance_purchase_purpose_required`, default on) and is never issued. **Changed 2026-10-17 (live test):** the factory buys only after the Job Card, so an MR for a Sales Order before its Job Card is refused ("Material is requested from the Job Card…") and the form option + SOB picker are removed. Test e2e-mr-items §8 |
| 3 | Net need = demand − **free** stock − open POs | 🟡 | ✅ Completed | Issue 1: free stock (not raw on-hand); other jobs' POs not counted (agreed) |
| 4 | Tiered approval by value; re-approval after revision | 🟡 | ✅ Completed | Not needed (your decision): built, then removed. MR approval stays one step, as before |
| 5 | Two MRs for the same Job Card line | 🟡 | ✅ Completed | One main MR per Job Card on every path; supplementary MR (reason + approval); paper limit = Job Card sheets (wastage / re-order exempt). Test 23/23. Needs your live test. |
| 6 | Job Card qty reduced / cancelled after MR / PO | ❌ | ✅ Completed | Job Card delete blocked while an MR is active; Job Card vs MR sheets shown as an exception; new Close / Re-open MR. Test 14/14. |
| 7 | MR edited after RFQ / PO | ✅ | ✅ Completed | Approved MR items locked |
| 8 | Substitute item (other GSM / brand) | 🟡 | ✅ Completed | MR "Accept substitute…" (MR approver): the line is split, the substitute gets its own line (`substituteOf` + reason), so RFQ / PO / GRN stock / reservation / issue use the real material. Only the free part moves (not ordered / issued / in an open RFQ). RFQ → PO with an alternate offer is refused until accepted; the Create PO dialog accepts it (needs MR approve permission). Test e2e-mr-items §7 22/22 |
| 9 | Several MRs in one RFQ / PO | ❌ | ✅ Completed | RFQ / PO lines carry `sources` (MR line + qty each); one combined line per item for the supplier. Each MR's share checked and locked; ordered / received / short-closed split over the MRs oldest first (derived, not stored). Substitutes and debit-note re-orders work per MR. RFQ form "Add another MR" (or `?mrIds=`). Test e2e-mr-items §9 23/23 |
| 10 | Work Order MR reconciled when the Job Card comes | ❌ | ✅ Completed | **Not needed in this factory (2026-10-17):** no MR is raised before the Job Card, so there is nothing to reconcile. The linking code stays only for safety and finds nothing. No second main MR per Job Card is still enforced (#5). |

## 2. RFQ / Quotations

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 11 | Compare on landed cost (rate + freight + non-creditable tax) | ✅ | ✅ Completed | Quotation lines carry `landedUnitCost` and the quote `landedTotal` (rate + share of charges + GST that cannot be claimed); "Landed cost" row in the comparison. e2e-f4 §2 |
| 12 | Expired quote blocked | ✅ | ✅ Completed | Gate at award, re-award AND Create PO (expired supplier skipped, others ordered). Options: supplier extends on its link (`POST /vendor-quote/api/:token/extend`), buyer records a confirmed extension or emails a request, buyer reopens one supplier for revision (`suppliers/:entryId/reopen`; awarded qty must stay offered; rate rise > `quote_revision_price_tolerance_percent` → PO approval), re-award by quotation, or release to a new RFQ. Test e2e-mr-items §17 |
| 13 | Split award to many vendors | ❌ | ✅ Completed | Award per RFQ line per supplier ("Split award" on the comparison; Select = one supplier as before). A line may be awarded in part; never above the line or above what the quote offered. Convert to PO makes one draft PO per supplier; the RFQ is "PO created" once every award has its PO. Test e2e-mr-items §14 |
| 14 | MOQ / pack size | ✅ | ✅ Completed | `ItemSupplier` terms (MOQ, pack size, lead time); PO lines refused below MOQ or not in whole packs (nearest quantities named); unit-aware. Supplier Terms page. e2e-f5 §1 |
| 15 | Tax cases (inter/intra-state ✅, rate change, unregistered / composition vendor) | ✅ | ✅ Completed | `supplierTax.js`: registration type registered / composition / unregistered / SEZ / overseas; place of supply from the GSTIN; composition / unregistered charge no GST (no ITC); SEZ = IGST. e2e-f4 §1 |
| 16 | Shortfall MR reuses the runner-up quote (RFQ ↔ MR many-to-many) | ✅ | ✅ Completed | Debit note releases the closed qty from the PO's award and re-points the RFQ line's source to the re-order MR; fallback panel offers the runner-up (re-award → PO sourced to the re-order MR) or "Release to new RFQ" (`POST /rfq/:id/drop-award`). Debit-note cancel re-attaches the award (refused once re-awarded). `mrLinks.remainingSources` decides which MR a new PO / open award serves. Test §16 |

## 3. Purchase Order

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 17 | Approval above a limit; creator can't approve | ✅ | ✅ Completed | |
| 18 | Supplier "can't accept" → revise / resend / cancel | ✅ | 🏁 Tested perfectly | Tested live 2026-10-14 |
| 19 | Revision history | ✅ | 🏁 Tested perfectly | PO-2026-0005 revision 1, tested live |
| 20 | No revision after goods arrive | ✅ | ✅ Completed | |
| 21 | Cancel before delivery: reason, MR qty released | ✅ | ✅ Completed | |
| 22 | Award to the L2 bidder after cancel | ❌ | ✅ Completed | A cancelled (or short-closed) PO's quantity is open again on its RFQ; "Give to another supplier" offers the other valid quotations (cheapest first); expired quotes blocked. Re-award, then Convert to PO. Test §14 |
| 23 | Vendor rating / on-time score | ✅ | ✅ Completed | Derived score (40% on time, 40% quality, 20% price vs lowest quote) from GRNs and awards; shown on the quote comparison. e2e-f5 §3 |
| 24 | Status per PO line | ✅ | ✅ Completed | Derived in the PO JSON (`lineStatus`: open / partially_received / received / closed_short / cancelled), never stored; shown in the PO view. Test e2e-phase1 §8 |
| 25 | Delivery tolerance (±%) | ❌ | ✅ Completed | Setting `over_receipt_tolerance_percent` (default 0): a PO line may receive up to (ordered − closed short) × (1 + %) in all, like ERPNext "Over Receipt Allowance". Checked on GRN create / edit, the PO recompute and the GRN form. The extra goes to FREE stock; the MR keeps only its own quantity. Test e2e-mr-items §13 10/10 |
| 26 | Delivery schedule per line | ✅ | ✅ Completed | `deliverySchedule[{date, quantity, remarks}]` per PO line (sum ≤ qty, validated); `nextDue` derived from receipts + short close; schedule editor in the PO form. §8 |
| 27 | Blanket PO / rate contract | ✅ | ✅ Completed | `RateContract` (RC-…): draft → active → closed; PO line draws on it and takes its rate / GST; validity, supplier and max quantity enforced; released qty derived. e2e-f5 §2 |
| 28 | GRN against a cancelled / short-closed PO refused | ✅ | ✅ Completed | |

## 4. Receiving (Gate / GRN)

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 29 | Gate entry before GRN | ✅ | ✅ Completed | `GateEntry` (GE-…): vehicle, driver, challan, bill, packages, challan lines; GRN made from it copies the header and challan quantities; one GRN per entry (reopened when the draft GRN is deleted); setting `gate_entry_required`. e2e-f2 §1 |
| 30 | Batch / lot at receipt | ✅ | ✅ Completed | Batch + expiry + re-test date on GRN lines → stock rows (FEFO uses them); setting `require_batch_number` makes the batch mandatory on every receipt. e2e-phase2b §6 |
| 31 | Not usable until QC passes | ✅ | 🏁 Tested perfectly | GRN-2026-0006: stock only after posting |
| 32 | Partial delivery; PO stays open | ✅ | 🏁 Tested perfectly | GRN-2026-0007 on PO-2026-0009 |
| 33 | Over-receipt blocked (incl. 2 open GRNs) | ✅ | ✅ Completed | |
| 34 | No-PO / wrong-item delivery | ✅ | ✅ Completed | Recorded at the gate as unordered (nothing in stock); linked to a PO (every line must be on it) before a GRN, or sent back at the gate with a reason. §2 |
| 35 | Challan qty ≠ actual (transit shortage) | ✅ | ✅ Completed | GRN line `challanQty` vs counted; a difference needs a reason (transit shortage / damage / excess / counting error); the 3-way match then flags a bill for the challan quantity. §3 |
| 36 | UoM conversion | ✅ | ✅ Completed | `services/uom.js`: item master `stockUom` + `purchaseUoms[{uom, factor}]`; every line gets `conversionFactor`/`stockUom`; paper Kg/Ton/Ream → Sheets from GSM × size; ledger converts at receipt, MR figures shown per line unit, issues in stock unit. Test e2e-phase2a §1–2 |
| 37 | Same challan on 2 GRNs | ✅ | ✅ Completed | Unique partial index `{supplier, challanNumber}` on live GRNs; friendly 409; allowed again after cancel; another supplier's same number is fine. §5 |
| 38 | GRN reversal after posting | ✅ | ✅ Completed | |
| 39 | Period lock | ✅ | ✅ Completed | Setting `stock_posting_locked_before` + permission `stock_backdate`; the ledger refuses postings dated before the lock. §3 |

## 5. Quality Check

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 40 | Accept / reject split with reason | ✅ | 🏁 Tested perfectly | GRN-2026-0006 (120 / 80), GRN-2026-0009 (800 / 200) |
| 41 | Everything rejected | ✅ | ✅ Completed | |
| 42 | Sample destroyed bucket | ✅ | ✅ Completed | QC line `sampleDestroyedQty`: received = accepted + rejected + sample; the sample enters stock at cost and leaves as `qc_sample_destroyed`; PO counts it received. §3 |
| 43 | Use with deviation (price debit note) | ✅ | ✅ Completed | **Removed 2026-10-17 at the user's request (not needed, too complex).** QC has no "accept with deviation" any more: goods are accepted, rejected or destroyed as a sample. No price debit note is raised at posting; a debit note again always belongs to a purchase return. e2e-f2 §4 checks it is gone. |
| 44 | QC changed after posting | ✅ | ✅ Completed | Verified: complete-QC / reset-QC / edit on a posted GRN are all refused; QC reset is one conditional write. §3 |
| 45 | Rejected later at the machine | ✅ | ✅ Completed | Material-issue return with `returnTo: quarantine` + reason → `to_quarantine` movement, the lot is not restocked. §4 |
| 46 | Replacement rejected again | 🟡 | ✅ Completed | A return is replaced only by goods accepted on its PO line AFTER it was raised, oldest return first. A rejected replacement lot replaces nothing and gets its own return. Test e2e-mr-items §12 |
| 47 | Vendor disputes rejection | ✅ | ✅ Completed | Supplier disputes once on its return page (reason); return `disputed` (no decision possible); buyer upholds (back to the supplier) or accepts (goods leave quarantine into stock, PO received). §5 |
| 48 | Quarantine aging / scrap | ✅ | ✅ Completed | Rejected goods post into the Quarantine bin (in stock, never available); `GET /stock/quarantine` lists them with age and source; sent back → `return_to_supplier`, kept → `from_quarantine`, scrapped → `scrap`; StockTransfer releases or scraps by hand. §1–2 |

## 6. Return / Settlement

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 49 | Replacement: next GRN counts automatically | ✅ | 🏁 Tested perfectly | PR-2026-0003: 50 of 80 replaced |
| 50 | Part replaced, rest switched to a debit note | ✅ | 🏁 Tested perfectly | PR-2026-0003 → DN-2026-0001 |
| 51 | Debit note + PO short-close + urgent MR | ✅ | 🏁 Tested perfectly | DN-2026-0001, MR-2026-0013, PO-2026-0009 short-closed by 30 |
| 52 | Urgent MR linked to Job Card; approval rule | 🟡 | ✅ Completed | Flat: linked to the Job Card and its MAIN MR (a re-order of a re-order too). Auto-approved by default (setting `reorder_mr_auto_approve`; off = normal MR approval). Line keeps the rejected PO rate; a re-order PO more than 5% dearer needs approval at any value (setting `reorder_price_tolerance_percent`). Test e2e-mr-items §6 11/11 |
| 53 | Goods sent back recorded | ✅ | ✅ Completed | Can be overwritten after close (see R10) |
| 54 | Debit note settlement closes the return | ✅ | ✅ Completed | Not yet tested live |
| 55 | Debit note after the vendor is paid | ✅ | ✅ Completed | Open debit notes stay a supplier credit, offered on the next supplier invoice and settled against it on approval (or settled as a refund). e2e-f4 §5 |
| 56 | 3-way match (vendor invoice) | ✅ | ✅ Completed | `SupplierInvoice` (SINV-…): per line billed ≤ received − already billed, rate ≤ PO rate (+tolerance), GST = PO; supplier total ±₹1; matched → approved, else on hold until released with a reason; duplicate bill no. refused; mark paid. e2e-f4 §4 |
| 57 | Freight spread into landed cost | ✅ | ✅ Completed | GRN posting values stock at landed cost (PO rate + share of PO charges + non-creditable GST), setting `include_po_charges_in_valuation`. e2e-f4 §3 |

## 7. Storage

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 58 | Putaway to bin | ✅ | ✅ Completed | `StockTransfer` document (TRF-…): putaway / transfer / release from quarantine / scrap; submit posts the ledger pair, cancel reverses; location types (receiving, warehouse, quarantine, …). §5 |
| 59 | Reservation (hard for Job Card / soft for Work Order / free pool) | ❌ | ✅ Completed | Issue 1: hard for Job Card + free pool. Soft for Work Order waits for #10. |
| 60 | Aging / FIFO / re-test | ✅ | ✅ Completed | FEFO: expiry / re-test date first, then oldest receipt; the line's bin / batch narrows the pick; quarantined bins never issue. §4 |
| 61 | Negative stock prevented | ✅ | ✅ Completed | |
| 62 | Adjustment while a GRN is open | ✅ | ✅ Completed | Adjustment lines show `pendingReceiptQty` (open GRNs into that row); posting stays additive. §6 |

## 8. Data integrity

| ID | Edge case | In code | Status | Notes |
|---|---|---|---|---|
| 63 | Two users at once (all flows protected) | ✅ | ✅ Completed | 3 layers: (1) optimistic version on edits — forms send the `__v` they loaded (attached centrally in `useDocActions`), stale save → 409 `VERSION_CONFLICT` + app-wide Reload dialog; MR / PO / GRN / RFQ / Stock Adjustment / Material Issue. (2) Transactions + conditional status claims (already there; GRN touches the PO = row lock; QC reset now one conditional write). (3) Unique partial indexes: one live debit note per return, one re-order MR per return, one quotation per RFQ+supplier; friendly 409 text. Test `e2e-concurrency` (20 parallel-request checks) |
| 64 | One number, one value (no drifting copies) | ✅ | ✅ Completed | Balance keyed item + bin + batch (partial unique index), ledger lookup aligned to it; derived figures everywhere (MR plan, PO line status, reservations). §5 |
| 65 | Reversal, never edit / delete posted docs | ✅ | ✅ Completed | |
| 66 | Every line linked to its source line | ✅ | ✅ Completed | `services/lineCopy.js` (item snapshot incl. HSN copied forward); short-close, return and GRN matching by line id (R9); position only for records made before ids existed. §6–7 |
| 67 | Automatic integrity check | ✅ | ✅ Completed | Daily ledger-vs-balance check (`startIntegrityScheduler`), `GET/POST /stock/integrity`, rebuild from ledger. §5 |

## 9. Confirmed bugs (verified in the code)

| ID | Bug | Where | Status | Notes |
|---|---|---|---|---|
| B1 | Same stock counted for every MR | `materialRequisition.service.js` | ✅ Completed | Issue 1, `stockReservation.service.js`, test 26/26 |
| B2 | New MR page skips the "one MR per Job Card" guard | `MaterialRequisitionDoc.jsx:277` | ✅ Completed | Guard now in the service for every create path (decided from active MRs, not the flag). Test 23/23. |
| B3 | Rejected replacement closes the first return as "Replaced" | `purchaseReturnFlow.service.js` `allocateReplacements` | ✅ Completed | Replacement counted from GRNs posted after the return, per line, oldest first |
| B4 | Debit-note cancel lowers `shortClosedQty` by too much | `purchaseReturnFlow.service.js:389` vs `:787` | ✅ Completed | Each return line stores what it closed short; cancel gives back exactly that |
| B5 | GRN supplier invoice no./date, driver, packages, warehouse never saved | `grn.validator.js`, GRN form | ✅ Completed | Fields accepted, saved and editable on a draft. e2e-phase1 §1 |
| B6 | HSN lost on RFQ → PO | masters, MR / RFQ / quote / GRN lines, `lineCopy.js` | ✅ Completed | HSN on Paper / Ink masters and every line; filled master → MR → RFQ → quote → PO → GRN → return → DN. §7 |
| B7 | Urgency sort backwards (text sort) | `materialRequisition.service.js` dropdown-for-PO | ✅ Completed | Sorted by urgency rank, then required date. Test 1/1. |
| B8 | Job-work outward fails: "No reservation found" | `inventoryStock.service.js:455` (Manufacturing flow) | ⬜ Pending | Manufacturing module; its own issue |

## 10. Reported findings, to verify first

These come from the code audit but haven't been re-checked line by line. Each gets verified before any fix.

| ID | Finding | Status |
|---|---|---|
| R1 | Expired quote can be selected / converted through the backend | ✅ Completed | Blocked at award, re-award and Create PO (see #12) |
| R2 | Supplier with no state silently treated as same-state (CGST + SGST) | ✅ Completed | Place of supply from GSTIN, else state; a registered supplier with neither is refused on the PO; supplier master checks GSTIN format and state agreement. e2e-f4 §1 |
| R3 | After an RFQ PO is cancelled, the RFQ can't be re-awarded or cancelled (dead end) | ✅ Completed | Fixed by #22: PO cancel / short-close releases the award; RFQ offers L2 fallback or can be cancelled once no live PO remains |
| R4 | RFQ / PO line can use another item's MR quantity if the line link is wrong | ✅ Completed — confirmed and fixed (link valid only for the same item, ERPNext rule); live data had 0 wrong links. Test 5/5. |
| R5 | Paper line without item link or paper type counts all paper stock | ✅ Completed — fixed by Issue 1 (exact type + name match). Test 2/2. |
| R6 | GRN creator can turn QC off and skip it with only `grn_update` | ✅ Completed | New permission `grn_skip_qc`; `qualityCheckRequired: false` refused (403) without it. §2 |
| R7 | Different unit added to the same stock row without conversion | ✅ Completed | Receipt in another unit needs a conversion factor (refused otherwise); stock kept in the item's stock unit. §1–2 |
| R8 | GRNs where everything was rejected missing from "ready to post" | ✅ Completed | Ready-to-post lists qc_passed and qc_failed GRNs. §3 |
| R9 | Short-close matches open GRN lines by position only | ✅ Completed | Matched by PO line id (`matchPoLine`), also for return lines and return pricing. §6 |
| R10 | "Goods sent back" can be overwritten after the return is closed | ✅ Completed | Refused once closed; conditional write on live statuses. §4 |

## 11. Maintenance

| ID | Item | Status | Notes |
|---|---|---|---|
| T1 | Update 5 older automated test suites to the new rules | ✅ Completed | Refreshed to the current rules: approved PO editable until sent (back to draft), QC not skippable without `grn_skip_qc`, quote qty ≤ RFQ qty, legacy `credit_note` → `debit_note`, RFQ cancel allowed after award until a PO exists, supplier confirm tied to the page revision, MR status changes shown as workflow steps. All five suites green: e2e-po 79/0 · vendor-quote 122/0 · review-rfq 136/0 · po-email 103/0 · grn-return 92/0 |

## Flow polish (from the flow review, 2026-10-17)

| ID | Item | Status | Notes |
|---|---|---|---|
| P1 | Production sign-off on a substitute (Stage 5) | ✅ Completed | Setting `substitute_signoff_required` (default off). When on, a substitute line is "pending" until a user with `materialRequisition_substitute_signoff` approves it (MR Actions → Sign off / Refuse); RFQ and PO refuse a pending or refused line; refusing reverts the split. Test e2e-mr-items §15 |
| P2 | Recovered freight / unloading on the debit note (Stage 9) | ✅ Completed | The debit-note decision takes recovered charges; the return proposes the PO's freight share (rejected qty ÷ ordered × PO freight), editable. Added as debit-note lines with the GST % of setting `debit_note_recovered_charges_gst_percent` (default 0). Test §15 |
