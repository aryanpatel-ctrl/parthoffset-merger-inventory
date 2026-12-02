# Ten orders, order to store stock: what each system did (2026-11-16)

Both systems ran the scenario of `scenario-10-orders.md`:

- **Ours:** `parthoffset_dev`, cleaned to its masters, through `scripts/scenario-10-orders.mjs`. That is the platform's own services and its HTTP API, as the user aryan.patel. The log is in the scratchpad.
- **ERPNext:** 16.37 with India Compliance, a site of its own. The scripts are in the scratchpad's `erpnext-run/`.

## Where we stand at the end (ours)

| Item | In the store | Held for |
|---|---|---|
| PA FBB 350 20×28 | 4,590 | JC-1 1,350, JC-2 1,080, JC-3 1,080, JC-10 (gang, order 9) 1,080: each its own share, from one PO |
| PB FBB 350 18×23 | 1,080 | JC-4: 300 from stock at its approval + 780 bought |
| PC FBB 350 19.5×25 | 2,000 | JC-5 1,080 (nothing bought), 920 free |
| PD Art Card 300 18×25 | 1,080 | JC-7 (two deliveries, 600 + 480) |
| PE FBB 350 17×23 | 1,940 | JC-6 960 and JC-8 980. 200 rejected went back (debit note DN-2026-0001, ₹3,728.80); the 100 + 100 short are re-asked on MR-2026-0001 and MR-2026-0002 |
| PF FBB 350 21×23 | 1,070 | nobody: free (order 10 cancelled, its PO received anyway) |
| Inks C M Y K | 20 Kg store + 5 Kg floor each | about 1 Kg a job held from both together |

All five POs are received. Every Job Card's MR is approved; JC-9's (order 10) is cancelled with its job.

## The same step, side by side

| Step | Ours | ERPNext |
|---|---|---|
| Material need from the order | Made by the Job Card's Create MR, from what the job prints: the Job Sheet's paper (sheets + wastage), the PDF's ink (order 9: 0.118 Kg a colour from the measured PDF), the material rules (CTP plates, packing boxes) | Cannot be worked out without a BOM. Every route (SO → MR, Request for Raw Materials, Production Plan) asks for the box itself or needs `bom_no`. The paper MR is typed by hand |
| A gang job (order 9) | Two orders on one sheet; its Gang Job is checked (imposed PDF, each product's separated sheet) and approved; its MR serves both | An MR line can point only to the whole SO, not to one of its products (`sales_order_item` must be the same item) |
| Stock held for an order | At the MR's approval, from free stock (PB: 300 held, 780 to buy; PC: all 1,080 held, nothing to buy). Goods arriving on its PO are held for it by themselves | A Stock Reservation Entry made by hand for paper. The SO's own reservation holds its items (the box) only. Goods arriving later are not added |
| The same paper for four orders | One RFQ and one PO, a line for each order's MR line (1,350 + 1,080 + 1,080 + 1,080) | The same: one row per MR row, never merged. Merging by hand breaks the MR link |
| Tracing the PO back to the order | PO line → MR line → Job Card → order, on every route | Kept on MR → PO, lost on RFQ → quotation → PO (`sales_order` empty on the PO rows) |
| GST on the PO | CGST + SGST for a Gujarat vendor; none for the unregistered one | The same (and IGST for the Maharashtra one). Made from code, the PO needs `append_taxes_from_master()` |
| Partial delivery | PO "partially received" 600/1,080, then received | "To Receive and Bill", 55.56%, then "To Bill" |
| QC rejection | 200 rejected to quarantine (QC Area, batch QC-GRN-…) at value; the PO line pending again; a draft purchase return made by itself | The inspection is all or nothing per row and blocks the receipt when Rejected; a partial rejection is `rejected_qty` into a Rejected warehouse at value 0 |
| Return and debit note | Sent back, debit note DN-2026-0001 (₹3,728.80 with GST), the PO short-closed, the 200 re-asked on urgent MRs linked to the jobs | The return re-opens the PO. The MR has the 200 taken off twice and stays partly received for good. The debit note is not linked to the invoice (`return_against` empty) |
| Order cancelled after its PO | Refused until its Job Card, Job Sheet, ArtWork and SOB are cancelled (each named). The Job Card's cancel cancels its MR. **The PO stays sent, with no word** | Refused from the top down (SO ← MR ← PO). The real route is to Close the SO and Stop the MR. The PO stays open too |
| The cancelled order's PO received | Free stock | Free stock |
| Store against floor | Floor-stock items held from store + floor together; nothing tops the floor up | Only warehouses; a reorder level per warehouse can raise a Transfer MR (its source left empty) |

## Our gaps to close (most important first)

1. **A cancelled job's PO is left open, with nothing said (high).** The Job Card's cancel cancels its MR, but the PO and RFQ bought only for it go on.
   - **Fix:** on the cancel, name every open RFQ and PO line bought for it.
   - Mark those lines "its job is cancelled" on the PO and RFQ.
   - Offer the buyer: cancel the line (the PO amended), or keep it as stock (it comes in free, as now).
2. **HSN is lost after the MR (high, GST).** Items and MR lines have it; PO, GRN, purchase return and debit note lines do not (the debit note's lines show none).
   - **Fix:** carry HSN (and the GST rate) on every buying document's line, printed on the PO and the debit note.
   - Add a setting for the HSN digits required (4, 6 or 8; ERPNext's GST Settings ask 6), with a check at the item.
3. **One shortage, two MRs (medium).** The PE debit note raised MR-2026-0001 and MR-2026-0002, 100 each: one a PO line.
   - **Fix:** one urgent MR a return, a line a job.
   - The job's MR should say "100 short, asked on MR-…" instead of showing nothing to buy.
4. **Floor-stock items (medium).** The inks are floor items, and the holds count the store's 20 Kg with the floor's 5 Kg: ten jobs hold about 9 Kg while the floor has 5.
   - **Fix:** the floor's min / max with a transfer from the store (the parked "floor min → transfer"; ERPNext: reorder level, type Transfer, by warehouse).
   - Hold floor items against the floor first.
5. **A changed Job Sheet keeps its Gang Job's approval (medium).** JS-2026-0009 was reopened and changed after GJ-2026-0001 was approved; the approval stood.
   - **Fix:** reopening a ganged sheet takes its Gang Job back to draft (approved again after the change).
6. **Two lists of QC reject reasons (medium).** The GRN's QC takes a fixed list in the code (`moisture_high`, `poor_surface`…), while the FG QC takes the Reasons master.
   - **Fix:** the GRN's reasons in the Reasons master (kind `grn_reject`).
7. **The PO the vendor sees (low).** Four lines of the same paper, one an order.
   - **Fix:** the printed PO (and its PDF) shows one line an item with its total, the orders' split as a note; the lines stay apart inside.
8. **Send for PO leaves the draft without a mode of transport (low).** Sending it then stops at "Fill in first: Mode of transport".
   - **Fix:** take it from the supplier or a plant default.
9. **Returning everything (low).** The return's review needs a keep, retest or scrap on one line; to return all, the review is skipped.
   - **Fix:** a "Return all" choice.
10. **Not tested here:**
    - Buying the CTP plates and packing boxes the material rules add to every job (no stock: each job asks its own).
    - The quote comparison with GST and freight (V3's IGST quote was not chosen).
    - Paying the vendor (we have no purchase invoice; ERPNext asks the supplier's bill number by its GST setting).

## Where ERPNext is weaker (keep ours)

- No material need without a BOM, and no per-product link for a ganged order.
- Holds are manual and only for the SO's own items; arriving goods are not held for the order.
- RFQ → PO loses the order on the PO line.
- The MR counts a return twice and stays partly received for good; the debit note is not linked to the bill.
- A rejected inspection blocks the receipt; rejected stock is valued at 0.

## What was done about each gap (2026-11-16)

Tests: `test/scenario-findings.test.ts` (1, 2, 3, 4, 6, 8, 9) and `test/production.test.ts`, Gang Jobs (5).

1. **Done.**
   - The Job Card's cancel names every open RFQ and PO line still buying for it (`openBuying`, and in the cancel message), and notes it on each document's change log.
   - The PO read marks those lines (`jobCancelled`). The PO page says what to do for the PO's state: close short (partly received), take the line off (revise), cancel the PO (nothing of it still needed), or let it come in as free stock. Nothing is cancelled for the buyer.
2. **Done.**
   - `po_lines`, `purchase_return_lines` and `debit_note_lines` keep `hsn_code`, frozen when the line is made: the PO from the item, the return and the debit note from the PO line. Printed on the PO (PDF and print) and on the debit note PDF.
   - Setting `masters.hsn_min_digits` (4, 6 or 8; default 4): checked when an item is made or its HSN changes, so old 4-digit items still edit.
3. **Done, one choice kept.**
   - The job's MR line names the re-order MRs asking again (`reorderedOn`); its page says "100 Sheets short, asked again on MR-…".
   - Still one re-order MR per job, not one per return. Each job's MR holds and cancels with its job: merged, a cancelled job's share would go on holding stock and being bought. The RFQ already puts both lines on one PO.
4. **Done.**
   - The storage policy's floor Min, Max and "filled from" are now read. A posting that moves a Floor Inventory item on the floor below its Min raises a draft stock transfer from the store up to the Max: the store's request, submitted when the goods move.
   - A draft already asking counts as coming, so nothing is asked twice. Setting `stock.floor_top_up`: request (default) or off.
   - The Storage Policies page lists what is below its Min, with "Ask the store".
   - Holds stay per item and plant (store and floor together): what a plant has is what it can hold. The floor is kept stocked instead.
5. **Done.** Reopening a sheet takes its Gang Job, if approved or waiting, back to draft (the approval request withdrawn, its reason in the log); it is approved again after the change. Before, the reopen was refused while the Gang Job stood.
6. **Done.**
   - Reason kind `grn_reject` in the Reasons master, seeded with the ten for each company. A company with none uses the ten; its first own reason brings the ten in with it.
   - The GRN QC, the screens' list, the debit note PDF and the mails read the company's.
7. **Done.** The printed PO merges lines of one item at one rate, with "4 requirements: 1,350 + 1,080 + …" under it, as the PDF already did. Inside, the lines stay one per job.
8. **Done.** A PO made without a mode of transport takes its supplier's last PO's, else setting `purchasing.default_mode_of_transport` (plant; default road; empty: filled by hand).
9. **Done.** "Return all" on the review of rejected goods: nothing kept, retested or scrapped; the note in the change log.

## Second run, after the fixes (2026-11-16)

`parthoffset_dev` cleaned to its masters again (backup `~/parthoffset-backups/parthoffset_dev-before-rerun-2026-11-16.dump`). The ten orders were run end to end with `node scripts/scenario-10-orders.mjs all`. Its `FIX` lines check each gap. 192 steps passed; the 10 refused are refused on purpose: the gang job's first try without its PDF, the extra "post" after a QC that already posts, and order 10 cancelled before its documents.

### The fixes, seen in the run

| Gap | What the run showed |
|---|---|
| 1 | Cancelling JC-2026-0009 named "PO-2026-0005 line 1: FBB 1070 Sheets". Its line on PO-2026-0005, and its lines on the plates and boxes POs, read "Its job JC-2026-0009 is cancelled" on the screen. |
| 2 | Every PO line carries its HSN (4810, 3701, 4819), and so do the debit note's goods lines. |
| 3 | JMD-2026-0006 and JMD-2026-0008 say "100 Sheets short, asked again on MR-2026-0001 / 0002". The two re-orders were then approved, bought on one RFQ and PO-2026-0008, and received. |
| 4 | The floor's 5 Kg of each process ink (Min 6, Max 10) raised draft TRF-2026-0001 by itself: 5 Kg of each from the store. On the Storage Policy screen, "Ask the store" made the next one. |
| 5 | The ganged sheet was reopened after its Gang Job's approval. The Gang Job went back to draft, and was approved again once the sheet was complete. |
| 6 | The QC rejects on "moisture_high" and "poor_surface" came from the Reasons master. The Reasons screen lists the ten. |
| 7 | The plates PO (10 lines, one per job) prints one line: 40 Nos, HSN 3701. |
| 8 | Every PO from Send for PO had "road". PO-2026-0008 got it from its supplier's last PO. |
| 9 | PR-2026-0002: Return all, from the review dialog on the screen. |

### Never tested before, now tested on both

**CTP plates and packing boxes**
- **Ours:** the material rules put them on every job's MR (4 plates, boxes by pieces). One RFQ an item took all ten jobs' lines; one PO each; received.
- **ERPNext:** no BOM, so the MR is typed by hand, a row per order; one PO per supplier, received.
- **Both:** the PO has a line per job's need. Ours prints one merged line; ERPNext prints 9 rows.

**Quotes with freight and IGST (PA)**
- V3 (Maharashtra) at ₹15.20 with ₹2,500 freight against V2 (Gujarat) at ₹16.00.
- **Ours:** the review shows each quote's subtotal, freight, GST total and landed cost (freight in, GST out, as it is claimed back). V3's landed cost is ₹72,268 against V2's ₹73,440. Choosing V2 needs a reason, which is kept.
- **ERPNext:** the comparison report shows the rate per unit only. Freight and IGST appear only in each quotation's grand total.

**The supplier's bill and payment** (ERPNext only)
- A Purchase Invoice from the receipt: Bill No is required by its GST setting.
- The PO and the receipt go to Completed, 100% billed. A Payment Entry marks the invoice Paid. A second invoice for the same receipt is refused.
- **We have no purchase invoice:** no supplier bill, no three-way match, no payment. This is a gap of the platform, not of the run: build it, or leave billing to the accounts software. The owner decides.

### Small gaps the second run found (fixed the same day)

- The PO PDF's Requisition box ran off with ten MRs. It now shows the first and how many more.
- The PO page's Connections named one MR of the ten. It now lists them all.
- The CTP plate and the packing box had no HSN. Given 3701 and 4819.

### Left as it is

- The plate and box suppliers in the masters ("Blank Plate Supplier", "Packing Supplier") are placeholders without a GSTIN, so their POs carry no GST. The real suppliers are for the owner to give.
