# Order to Job Card: our flow against SAP, Dynamics 365 and the print MIS systems

*Checked 9 November 2026. The comparison covers SAP S/4HANA, Microsoft Dynamics 365 Supply Chain Management, and the print and packaging MIS systems: EFI Pace and Radius, PrintVis, Tharstern, Cerm, Esko WebCenter and Phoenix, and Heidelberg Prinect. Our side was read from the code with file and line references. The stage after Release is in the earlier report, "SAP and D365 production flow check". Detailed notes are in `research_notes/Order to Job Card ERP check/`.*

## The answer

**On data safety our flow is at the level of SAP and Dynamics 365, and in places ahead of them.** These are the controls that stop wrong data and double work:
- every status change goes through one locked transition with its allowed steps;
- reasons are recorded on every reversal;
- history can't be edited, because the database refuses updates and deletes;
- tenant isolation is checked on every table;
- the Job Card's calculation is frozen with what it came from, including the PDF's fingerprint;
- Release is a hard check that counts only stock actually held.

Dynamics 365 has no hard "no release while material is missing" rule at all; ours has one.

**For a carton printer, our flow already does things SAP and Dynamics 365 cannot do without add-ons.** Neither ERP has artwork approval, ganging, plates, dies or ink from the PDF. Companies buy PrintVis, Radius or Esko for those. We have:
- artwork approval through a tokenised client link;
- a Gang Job with seven checks and an approval;
- ink and plates read from the imposed PDF;
- per-product Job Cards under one print run.

**We are not yet at their level in three areas:**
1. **Commercial controls before the order:** credit limit, price approval, a promised delivery date, quotes.
2. **Change control after approval:** an approved SOB or ArtWork can change without a second approval.
3. **Planning intelligence:** finite scheduling with calendars and changeovers, gang optimisation with overs and unders, tooling life, and JDF to the press.

The first two are robustness gaps and should be fixed. The third is what separates a solid ERP from a print MIS like Radius or PrintVis, and is a later phase.

There are also **two security holes and four data-integrity gaps** that a robust system must not have. They are small to fix and come first. They're listed under "Fix now" below.

## Stage by stage

| Stage | SAP / D365 | Print MIS (Radius, PrintVis, Esko, Prinect) | Ours | Verdict |
|---|---|---|---|---|
| **Customer PO** | PO number and date on the sales order header. SAP blocks a duplicate PO per customer (message V4115). Credit check blocks the order until released, with the decision logged. Requested vs confirmed date, confirmed by ATP/CTP | Quote → Order → Production Order in one case. Quote versions lock at Order. Rejected quotes need a reason | Own document. Duplicate PO per client blocked by a unique index plus lock (ignores case and spaces). Accept is all-or-none, one Order per product. Cancel needs a reason and no live Orders | **Stronger on duplicates; missing credit and delivery promise.** No plant check on its routes (security hole). Line edits leave no history |
| **Order** | Lines rejected with a reason, never deleted. SAP incompletion log blocks follow-on steps. Order Change Management pushes changes into production orders | Repeat orders copy the old job but are recalculated at today's rates | Locked lifecycle. Client, product and plant fixed once complete. Quantity change with a reason flows to Job Sheets and Dispatch. GSM or rate change needs a reason from a fixed list | **At level on control; missing credit check, price approval and quotes.** A repeated submit can make two Orders |
| **SOB (process spec)** | Variant configuration allows only valid combinations. Spec frozen per line. Changes after release through engineering change (change number, approval) | Spec read-only by status; audit of attribute changes | Process checked against active options and inks. Optional approval by rule. Each approval frozen as V01, V02… The open Job Card follows an edit, refused once released | **Strong, with one real gap:** a change after approval skips approval (reason optional, editor recorded as approver), and the approved ArtWork is not sent back for re-approval when the printing changes |
| **ArtWork** | Neither has native artwork proofing. SAP's document system gives versions, a status network and digital signatures | Esko: approval tied to one file version; a new version restarts it; temporary links; due dates; an Approval Master; "Approved with condition". Pharma: e-signature, compare, barcode grading. Blocking production is the MIS's job | Versions; hashed tokens with expiry; device binding on first open; reminders; one decision per version, locked; revert needs a reason; Job Sheet and Job Card blocked until every ArtWork is approved at the same revision | **Ahead of SAP/D365, close to Esko.** Missing: a fingerprint of the approved file (a Drive link can change after approval), a stronger signature (OTP or IP), a second person when we approve ourselves, and a link from a repeat order to the earlier approved artwork |
| **Job Sheet** | One valid recipe chosen by rule; if none fits, an error, never a guess. BOM and routing copied into the order. Scrap from master data | Sheet size, ups and waste from die layout and imposition software (Phoenix, Metrix picks the cheapest press and layout). Plate reuse checked by PDF compare | Orders locked so two sheets can't plan the same quantity (tested). System picks the BOM; an override needs a reason; frozen at Complete. Ink and plates read from the PDF with its SHA-256 | **Strong on safety; behind a print MIS on planning.** Ups and waste are typed by hand; no imposition. No version check on edits (a stale form can overwrite). Reopen needs no reason |
| **Gang Job** | No native ganging in either. Nearest: SAP co-product orders with cost apportionment; D365 planning items | Phoenix: per-product quantity, min/max overrun %, priority, cheapest layout. MultiPress and printIQ: combination order with sub-orders; sheet cost split by layout; only the same paper and colours combine | Made from a complete sheet; seven checks; any Fail blocks; frozen at submit; approval by rule; a sheet can't be reopened while it is linked. Each product's own steps after printing | **Ahead of SAP/D365; behind Phoenix.** No suggestion of what to gang, overs only warn, no per-customer overrun tolerance, cost split by UPS only. With no approval rule it approves itself |
| **Job Card** | Production order with system and user statuses; each status says what is allowed | Job ticket with child tickets per product; separate production version after confirmation | One live card per sheet under lock. Frozen rows, process and figures. Calculation snapshot with revisions (PDF hash, BOM versions, calculator version). Job Material Demand per card. Cancel refused once issued | **At or above level.** Missing: version check on edits; a formal change order after Release; required-by date follows delivery, not the print day |
| **Release and scheduling** | SAP: availability check refuses release (parts, tools, capacity). Capacity board / PP-DS with setup matrices. D365: finite capacity job scheduling | PrintVis: schedulable only at an allowed status. Prinect Scheduler groups by colour and die to cut makeready and links milestones (PDF, approval) to the board. JDF presets out, counts back | Ready check re-run inside the lock; blocks on hold, artwork, plate, stock held, paper, demand, rates. Warnings need a reason. Unrelease needs a reason and nothing issued. Plan forward against machine hours; load vs capacity board | **Release gate stronger than D365, equal to SAP. Scheduling well behind:** day-level capacity only, no calendar or shifts, infinite by default, no setup by sequence, no backward scheduling, only released jobs reach the board, no JDF |

## Where we are ahead

- **Release cannot be forced.** No right and no setting lets a job go without its material (removed on purpose, commit 88532a82). Dynamics 365 only warns.
- **Artwork approval is part of the ERP.** SAP and Dynamics 365 need Esko or SharePoint, and Esko itself leaves blocking production to the MIS. Ours blocks the Job Sheet and Job Card directly.
- **Every calculation is frozen with its inputs.** The Job Card's snapshot keeps the PDF's SHA-256, BOM versions and calculator version, and makes a new revision only when content changes. That is closer to a pharma audit expectation than either ERP's default.
- **History can't be edited.** The app's database role has update and delete revoked on the change log and approval decisions.

## Fix now: security and data integrity

These are not features. A robust system must not have them, and each is small.

1. **Customer PO routes have no plant check** (`compat/admin/compat-customer-pos.controller.ts:75-113`). A user limited to one plant can read, change, accept or cancel another plant's PO, and Accept then creates Orders there. Confirmed in the code.
2. **Order create through the screens' route accepts any plant sent** (`compat/orders/orders-shared.ts:61-62`, `plantFor` returns a given plant without checking the right). Confirmed. It only matters once the company has more than one plant with limited users, but it is a hole.
3. **A change to an approved SOB skips approval** (`modules/sales/sob.service.ts:150, 159-160`). The reason is optional and the editor is recorded as the approver. It should need a reason, go back through the approval rule, and send the ArtWork back for re-approval when printing changes.
4. **The approved artwork file has no fingerprint.** Versions keep Drive links or file references with no content hash, so the approved design can change after approval unnoticed. Keep the file's SHA-256 at approval and refuse a Job Sheet whose file no longer matches.
5. **No version check on Customer PO, Order, SOB, ArtWork, Job Sheet or Job Card edits** (`compat/compat-version.ts:26` covers only MR, PO, GRN, gate entry, transfer and the Job Card plan). Two people editing at once means the second silently overwrites the first. SAP locks the object; Dynamics 365 checks a version.
6. **Plan forward books machine hours without locking the other jobs' load** (`modules/manufacturing/job-schedule.service.ts:222-228`). Two planners planning two jobs at once can book the same hours.

Smaller items from the same audit:
- a repeated submit can create two Orders (no request key);
- reopening a Job Sheet and recalling a Gang Job need no reason;
- a Customer PO line edit leaves no history;
- approving an ArtWork ourselves needs no reason.

## Should do: parity with SAP and Dynamics 365

- **Credit check on the Order.** Clients need a credit limit and terms, and an Order over the limit waits for someone with the right to release it, with the decision logged. Both ERPs have this; we have no credit fields at all.
- **Price approval.** Today an order taker's rate, or a Customer PO line's rate, rewrites the product's master price, and an Order can be completed with no rate. A rate outside a band, or no rate, should need approval.
- **A promised delivery date.** Today the due date is typed days (ETC). A robust ERP keeps the requested and the confirmed date apart and works out the confirmed one. A first step: warn when the press load for that week is already full.
- **Engineering change after Release.** A formal change order for a released Job Card (what changes, why, who approved, what it does to material), like SAP's Order Change Management. The plan's stop-row (E3) and reprint (E4) belong here.
- **Separate rights.** Release, hold and scheduling share one right (`jobcardgenerate_update`); accepting a Customer PO uses the create right. Split them so the person who edits a job is not automatically the one who releases it.

## Later: the print MIS level

This is what Radius, PrintVis and Prinect add on top of a generic ERP. It is the next level, not a robustness gap.

- **Estimating and quotes**: price from sheet size, ups, waste, press speed and makeready; quote versions that lock at order; repeat orders recalculated at today's rates.
- **Imposition and gang optimisation**: per-product overrun and underrun windows, a suggestion of which orders can gang (same paper and colours, a no-mix rule for pharma), cost split by the actual layout rather than UPS, and a remainder when a quantity doesn't fit.
- **Finite scheduling**: factory calendar and shifts, setup that depends on sequence (group by colours and dies, as the Prinect Scheduler does), prerequisites shown on the board before Release (PDF received, artwork approved, plate made), backward scheduling from the delivery date.
- **Tooling masters**: dies and plates as tools with life (impressions), condition, location and reuse history, checked out to a job.
- **JDF/JMF to prepress and press**: presets out (ink keys from the PDF we already read), counts and times back.

## Suggested order

1. **The six "fix now" items:** about one to two days each, with tests. Items 1, 2 and 5 first.
2. **Credit check, price approval, separate rights**, and SOB/ArtWork re-approval after a change.
3. **Change order after Release**, together with production entries (phase 14), since both touch a released job.
4. **Scheduling depth:** calendar and shifts first (the plan already holds them for later), then sequence and changeover.
5. **The print MIS features:** estimating, gang optimisation, tooling, JDF, one at a time.

## Two documents out of date

- "SAP and D365 production flow check" still describes the `jobcardgenerate_release_short` right. It was removed in commit 88532a82.
- `Backend_Verification_Report.md` still marks S17 (no rate check at Release) as failing. The check exists now (`manufacturing.release_needs_rates`, on by default).

## Sources

- SAP production order statuses: https://learning.sap.com/courses/manage-production-orders-in-sap-s-4hana-manufacturing/stating-the-functionality-of-system-and-user-statuses
- SAP availability check at release: https://learning.sap.com/courses/configuring-sap-s-4hana-cloud-public-edition-manufacturing-execution/configuring-material-availability-checks-for-production-orders_f4e899c7-b3f6-4748-928c-3579439b52dc
- SAP Order Change Management: https://help.sap.com/doc/7205b753128eb44ce10000000a174cb4/1610%20002/en-US/e0ffb753128eb44ce10000000a174cb4.html
- SAP duplicate customer PO check: https://userapps.support.sap.com/sap/support/knowledge/en/3580901
- SAP co-product cost apportionment: https://help.sap.com/doc/6297d7531a4d414de10000000a174cb4/1610%20002/en-US/3fbabf53f106b44ce10000000a174cb4.html
- D365 production order lifecycle: https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders
- D365 job scheduling: https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/job-scheduling
- D365 delivery dates by CTP: https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/calculate-delivery-dates-using-ctp
- D365 credit holds: https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/cm-sales-order-credit-holds
- D365 engineering change management: https://learn.microsoft.com/en-us/dynamics365/supply-chain/engineering-change-management/product-engineering-overview
- PrintVis status codes and versions: https://learn.printvis.com/Legacy/Workflow/StatusCodes/, https://learn.printvis.com/Legacy/Estimation/Version/
- Esko Share & Approve with Automation Engine: https://docs.esko.com/docs/en-us/automationengine/24.03/userguide/pdf/ae_AEINTegrationSnA.pdf
- Esko gang run printing: https://docs.esko.com/docs/en-us/automationengine/21.11/userguide/pdf/ae_GangRunPrinting.pdf
- Phoenix products and overruns: https://docs.tilialabs.com/phoenix/userguide/products/
- Heidelberg Prinect packaging workflow: https://www.heidelberg.com/global/media/de/global_media/products___prinect/prinect_2017/PI_2017_Packaging_workflow_EN.pdf
- MultiPress gang runs: https://dataline.eu/en/multipress/end-end-process-optimisation/gang-run
- printIQ gang module: https://printiq.com/modules/gang-module/
- EFI PrintFlow and Metrix (marketing): https://go.efi.com/rs/559-INV-406/images/eps_br_printflow_en.pdf, https://go.efi.com/rs/559-INV-406/images/eps_br_metrix_en.pdf
