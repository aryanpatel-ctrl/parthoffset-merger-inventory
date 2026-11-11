# Count every sheet from release to dispatch

Every serious system, from SAP S/4HANA and Dynamics 365 to Heidelberg Prinect and Kiwiplan, runs the floor after release on the same loop: a released job is split into operations, each operation is started, worked, and confirmed with **good, waste (with a reason) and time**, the last operation puts finished goods into **quality stock, not saleable stock**, a quality decision splits that quantity into usable, blocked and rework, dispatch draws only from usable stock, and the job is closed in two layers, first logistics and then cost. What the print systems add, and what Parthoffset needs most, is three things the generic ERPs lack: time recorded as activities (make-ready, waiting for OK sheet, good production, wash-up, downtime), quantities counted in **sheets up to die-cut and pieces after**, with planned make-ready and running waste carried to every step, and a gang model where the shared sheet is printed once and **each product continues on its own stream**. Parthoffset already holds the hardest pieces: a frozen operation plan per routing step and product stream, a strict Release gate, Material Issue and returns. The missing middle is one document, the **Production Entry**, recorded per operation against that plan, plus readiness checks, quality gates, finished goods receipt, reconciliation, close and cost. The recommendation is to build the Production Entry first as a **desk form in the factory's existing list-and-sections style**, typed by supervisors from the printed step sheet, then add quality, finished goods and dispatch, then reconciliation, close and cost, and only then a touch terminal at the machines. Nineteen decisions belong to the owner, most of them settings with a safe default, and they are listed at the end.

## Six systems, one loop: start, report, confirm, receive into quality

**SAP's model is the confirmation.** In S/4HANA a confirmation is posted either for the whole order or per operation, never both on one order, and each operation confirmation carries **yield, scrap and rework quantities, actual start and finish, and setup, machine and labour time**, with the routing durations proposed and overwritable; operations move from partially confirmed (PCNF) to finally confirmed (CNF), and the order reaches CNF only when every operation is final ([SAP Learning: Confirming Production Orders](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)). SAP checks good plus rework plus scrap against the previous operation's good quantity and raises a message when a final confirmation comes in below what arrived, each message set to warn or stop ([SAP Help: Default for Yield](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/89ffb753128eb44ce10000000a174cb4.html?version=2025.002)). Every confirmation can be cancelled. Rework counts as yield again once repaired, and a scrap or rework confirmation can raise a quality notification automatically. On the newer SAP Digital Manufacturing side, the operator works a **Production Operator Dashboard**: queued work is listed at the work centre, **Start** makes it active, **Complete** routes it to the next work centre, **Sign Off** returns it to the queue at shift end, and at the last operation an inventory record is created ([SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)). Its Order POD carries tabs for **Phase Details, Work Instructions, Quantity Confirmation, Material Consumption and Activity Confirmation** ([SAP Learning: Using the Order Dashboard](https://learning.sap.com/courses/executing-processes-for-process-industries-in-sap-digital-manufacturing/using-the-order-dashboard_c1bca1e8-596e-4c01-a486-25c49439090f)). Supervisors sit in Manage Production Orders and Manage Production Operations, which show orders in their area with **dynamically detected issues** (missing components, holds, out-of-range inspection, a predecessor not finished) and actions such as Hold with a reason code, which blocks operator execution ([SAP Learning: Managing Shop Floor Orders](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/managing-shop-floor-orders)).

**Dynamics 365's model is the touch job list.** Production floor execution shows a job list with columns **Job ID, Order, Operation, Product, Requested, Started, Completed, Scrapped, Remaining, Unit**, and the worker's whole loop is Start job, Report progress (good quantity plus a new status of In progress, Stopped or Completed) and Report scrap (quantity plus a reason of None, Machine, Operator or Material) ([Microsoft Learn: How workers use the PFE interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)). A worker with an open job must stop or complete it before starting another, several jobs can be bundled with time split by allocation keys, and a machine can act as **pilot** with the crew as assistants, so a press and its helpers all receive the same registrations ([Microsoft Learn: Registration for manufacturing execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/registration-manufacturing-execution)). There is no dedicated pause button in the documentation; pausing is "Stopped", a break, or switching to an indirect activity, which ends automatically when the next job starts ([Microsoft Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)). Each device is configured, not each user: tabs of four regions (primary toolbar, secondary toolbar, job list, job details), a numpad, scan-to-find, and options such as "Default remaining quantity", "View materials" and "Adjust material" ([Microsoft Learn: Design the PFE interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-tabs)). The registrations become journals behind the scenes, and Microsoft states the rule Parthoffset's plan already follows: quantities are not inventory until the last operation reports them finished ([Microsoft Learn: Report as finished](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-finished-job-device)).

**Infor and Epicor confirm the shape and show two refinements.** Infor CloudSuite Industrial posts typed job transactions (Setup, Run, Move, Machine, Indirect) carrying **Completed, Scrapped and Moved** quantities, and a Moved quantity becomes the next operation's **Received**, which makes work between operations visible ([Infor CSI: Posted Job Transaction Calculations](https://docs.infor.com/csi/10.x/en-us/csbiolh/inventory_user_cl_sl/lsm1454144441986.html)); Factory Track warns when good plus scrap exceeds what was received ([Infor Factory Track: Moving Items to the Next Operation](https://docs.infor.com/factorytrack/2024.x/en-us/ftslolh/slmes_sub/lsm1455964707534.html)). Epicor MES records production, scrap with one reason and non-conformance at End Activity, and users complain they can attach only **one scrap reason per labour record** ([epiusers.help](https://www.epiusers.help/t/multiple-scrap-qtys-with-different-reason-codes-in-end-activity/118567/9)). These Epicor points come only from community forums, since the official Kinetic help sits behind a login. The lesson for Parthoffset is direct: waste must be entered as **several lines, each with its own reason**, not one number.

The table below aligns the loop across systems. It is the backbone of the design that follows.

| Stage after release | SAP S/4HANA + DM | Dynamics 365 SCM | Print MIS/MES (Prinect, Kiwiplan) | Parthoffset today |
|---|---|---|---|---|
| Material to the job | Reservation, goods issue 261, backflush at confirmation | Picking list or flushing at start or finish | Materials used dialog per operation | MR issue and returns built |
| Start / pause / stop | Start, Complete, Sign Off on the POD | Start job, Stopped status, indirect activity | Start, Interrupt, Break, each message ends the last | Not built |
| Good / waste / rework | Yield, scrap, rework, one variance reason | Good, scrap with 4 reasons | Cumulative good and waste per operation | Not built |
| Make-ready vs running | Setup vs machine time; scrap not split | Constant vs variable scrap on BOM line | Separate activities and planned waste per op | Planned per step at Release |
| Ganged sheet | Co-products or Order Combination | Batch order co-products, Previous/Next per output | Gang job prints and cuts, finishing stays with each job | Gang Job, print run plus product Job Cards, separation step |
| In-process QC | Inspection type 03, no stock effect | Quality association on route operation | OK sheet as "waiting for approval"; tests fired at setup | Not built |
| FG receipt | 101 on last op into quality stock, with tolerance | Report as finished, licence plate | Load tags at last op (Kiwiplan) | Not built |
| Final QC | Usage decision splits quantity | Quality order, event blocking | COC / COA (Kiwiplan) | Not built |
| Close and cost | DLV, TECO, variance, settlement, CLSD | Ended, actual cost, variance | Job cost vs estimate report | Not built |

## Print systems count sheets by activity and keep the gang together until it is cut

**Heidelberg's terminal is the best model for a sheet-fed floor.** The Prinect Data Terminal, the manual-entry terminal for presses and post-press machines that are not online, shows for each loaded operation the **planned amount (good, excluding waste), planned waste sheets, delivery quantity, setup time, total time, due date and quantity done so far as "good/waste"**, for example "500/20" ([Prinect Data Terminal User's Guide 2019, pp. 62–63](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)). The operator presses **messages grouped by operation group as tabs**, and in its main mode each message starts a new activity and closes the previous one. Heidelberg's own worked example for a sheet-fed press is the sequence Parthoffset's printers already live: start with "basic makeready, 4 units", report the make-ready waste as a partial complete, press "Waiting for customer approval", press "Good production", report 500 good sheets as a partial, enter ink used, and finish with total good sheets. Counts on that terminal are **cumulative, not additive**: the operator always types the whole amount so far, and a counter reset exists for sheets counted good that turn out to be waste. A work type marks who pays for the time (Normal, Customer, Internal), a setting decides whether an operator may start an operation not on the job, and a "Multiple Operator" can be signed in to several finishing machines at once. The guide also fixes **what each device counts**: presses record good and waste sheets, cutters record sheets fed rather than pieces out, die-cutters record **die-cut good and waste sheets, not blanks**, and shipping records products, not boxes. Converting sheets to blanks is therefore a calculation (sheets × ups), not a counter reading.

**Make-ready waste is a fixed count, running waste a percentage, and nobody publishes the norms.** Dynamics 365 models this exactly on a material line: **constant scrap** ("always the same for a single production run") plus **variable scrap** as a percentage, and route operations carry a cumulative scrap percentage so that three steps at 10% need 137 in for 100 out ([Microsoft Learn: Scrap calculations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/scrap-calculations)). SAP's operation scrap likewise lowers the quantity carried to later operations ([SAP Learning: Routing scrap](https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/routing-scrap)). Estimating guides quote 150–250 make-ready sheets and 3–5% running spoilage for 4-colour sheet-fed work ([PDFPress estimating guide](https://pdfpress.app/blog/print-estimating-imposition-guide)), but these are vendor-blog figures, and practitioners note that "neither PIA/GATF nor NAPL have ratios that show what levels of spoilage are common" ([PrintPlanet forum](https://printplanet.com/threads/spoilage-definition-ratio-w-sales-and-what-can-be-an-expected-amount.2465/)). No source found a published folding-carton spoilage table for die-cutting or folder-gluers. Parthoffset's operation standards therefore remain its own data, and the value of production entries is that they will, within months, give the factory **its own measured make-ready and running waste per machine** to replace guesses. Kiwiplan's machine data collection makes the same point from the other side: it records setup time, setup waste and "ghost waste (waste that seems to disappear between cost centers)" ([Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)). Ghost waste is precisely what a step-to-step check catches: sheets that left printing good but never arrived at die-cut.

**Ganging is solved the same way by Heidelberg, SAP and D365: print once, then distribute.** In Prinect Business Manager each customer job's print form carries a ganging flag, a separate gang job is created that **prints and cuts**, the customer jobs have printing disabled "to avoid double paper ordering and double scheduling", and "finishing after cutting always stays with the customer job"; processes needed before cutting that not every part shares are **blocked** from ganging ([Prinect Business Manager 7.27: Sheet-related finishing and ganging](https://onlinehelp.prinect-lounge.com/Prinect_Business_Manager/new_en7_27/Prinect/whats_new7_27/whats_new7_27-5.htm)). For packaging, Heidelberg builds jobs on shapes and imposed die-cut layouts and added a **status column for the carton die** in the job explorer ([Prinect Business 2021.10 Product Information](https://onlinehelp.prinect-lounge.com/Marketing/Version2021_10/PI2021-10-7.28PrinectBusinessEN.pdf)). SAP's closest match is Order Combination, where confirmations on the combined operation are **distributed to the original orders, the whole quantity must be distributed, and no stock is created for the combined order**, with costs settled back by quantity ([SAP Help: Confirming Combined Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6acec353b677b44ce10000000a174cb4.html?version=2025.002)); its joint-production alternative distributes header cost to co-products by equivalence numbers ([SAP Help: Preliminary Settlement for Co-Products](https://help.sap.com/saphelp_470/helpdata/en/38/0cf814ed9b11d29fa2080009b0db33/content.htm)). In D365 the worker selects which outputs to report and enters a quantity per output with Previous and Next ([Microsoft Learn: PFE use](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)). Parthoffset's design (one print run Job Card holding paper, ink, plates, MR, Release and printing, a product Job Card per product, and a Gang Separation step after which each product runs its own stream) is the Heidelberg and Order Combination pattern, and it follows Heidelberg's "blocked" logic for lamination: only products that are laminated get a lamination step after separation. **No vendor documents a formula for allocating gang cost**, so ups share, area or sales value must be a setting.

**Material is booked at the operation that uses it.** Prinect's "Materials used" dialog lists the materials planned for the job; the operator picks one and enters the quantity, which posts to the job and stock, and unplanned material is found by searching stock ([Prinect Data Terminal Guide 2019, pp. 74–77](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)). D365 offers four flushing principles (manual, at start, at finish, when picked), with high-variance or tracked items set to manual, and its Adjust material dialog shows a **proposal** (expected for the reported quantity) beside the **actual** consumption, which the worker can edit ([Microsoft Learn: Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)). For Parthoffset this means paper is consumed from the job's WIP by the first sheet step's good and waste, ink, film, foil and glue are typed at the step with the planned figure pre-filled and the batch named, and returns go back against the issue line. The plan's "Used From Floor" movement and Usage Waiting list (SAP's COGI idea) already cover the case where the floor is short.

## Quality decides quantities, and close happens in two layers

**In-process checks gate the next step; final inspection gates stock.** SAP's in-process inspection (type 03) is created at order release, results are recorded per operation, and its usage decision **posts no stock** ([SAP Learning: Executing an In-Process Inspection](https://learning.sap.com/learning-journeys/applying-sap-s-4hana-quality-management/executing-an-in-process-inspection_b4829228-b4aa-488a-9237-f50162062215)). Final inspection is separate: goods received from production sit in quality stock, and the usage decision records **how much goes to unrestricted and how much to blocked**, with SAP's worked example splitting 1,000 into 800 and 200 ([SAP Help: Making the Usage Decision](https://help.sap.com/saphelp_46c/helpdata/en/99/cba0dfeb5111d3b29d0050da4ceab0/content.htm)). D365 creates quality orders from **quality associations** on events such as "after an operation is reported finished" on a named resource, or "after report as finished", and can block the document until the quality order is closed ([Microsoft Learn: Quality associations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations)); from version 10.0.46 workers can record test results directly on the floor terminal. Print MES treat the OK sheet as an activity: Prinect's "Waiting for customer approval" sits between make-ready and good production, and Kiwiplan's quality module **fires the required tests when the machine enters setup**, alerts if one is skipped, escalates to supervisor and owner, and produces a certificate of compliance and a certificate of analysis ([Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)).

**The checks per carton operation are known; the tolerances are customer data.** Trade guidance lists die-cut dimensional error under about **±0.5 mm**, crease and cut quality, and fibre pull, and for the folder-gluer glue-line position and continuity, bond tests, squareness and fold quality ([Fetchingpack: key quality checks in folding cartons](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)). Glued carton opening force is tested to TAPPI T577 because it decides whether the customer's cartoning machine runs at speed ([Thwing-Albert: opening force](https://www.thwingalbert.com/product-category/products-by-test-property/opening-force/)). Colour is judged against ISO 12647-2 and ΔE, and density is not a colour metric ([ChromaChecker: realistic ΔE values](https://capture.chromachecker.com/manuals/en/show/realistic_e_values)). Inline cameras such as BOBST ACCUCHECK inspect blanks entering the folder-gluer at up to 275 m/min and eject failures ([BOBST ACCUCHECK](https://www.bobst.com/cn/en/products/folding-gluing/accucheck)). For pharma, ISO 15378 applies GMP to printed primary packaging ([DIN: ISO 15378 contents](https://www.din.de/de/mitwirken/normenausschuesse/nagesutech/veroeffentlichungen/wdc-beuth:din21:147783668/toc-1865568/download)), converters run pre-press artwork comparison against the approved proof and sample inspection during the run ([Packaging Europe](https://packagingeurope.com/professional-print-inspection-helps-with-pharma-sales/5371.article)), and 2D codes are graded to ISO 15415 ([Healthcare Packaging](https://www.healthcarepackaging.com/home/press-release/13294639/new-labeling-and-verification-system-helps-pharmaceutical-companies-comply-with-stricter-worldwide-serialization-regulations)). Final inspection usually follows ISO 2859-1: lot size and inspection level give a code letter, and the code letter and AQL give sample size and accept/reject numbers, for example a lot of 1,000 at level II gives **n = 80, accept 5, reject 6 at AQL 2.5** ([QualityInspection.org](https://qualityinspection.org/inspection-level/)). A **2026 edition of ISO 2859-1** now exists ([ANSI preview](https://webstore.ansi.org/preview-pages/ISO/preview_ISO+2859-1-2026.pdf)), so the tables must be master data, not code. The research found no primary source for India's Revised Schedule M wording on printed packaging, ECMA tolerances, Pharmacode verification, or a sourced critical/major/minor carton defect list; the defect master and its severities must come from Parthoffset's QA team and its pharma customers' quality agreements.

**Finished goods enter quality stock with a tolerance band.** SAP posts goods receipt automatically on the last operation's confirmation (and warns against more than one operation doing it), accepts a receipt inside the under- and over-delivery tolerance as full delivery, warns below it, and **errors above the over-delivery limit** ([SAP Help: GR checks](https://help.sap.com/saphelp_erp60_sp/helpdata/en/e3/03b753128eb44ce10000000a174cb4/content.htm)). D365's report-as-finished can generate a licence plate and print a label ([Microsoft Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)), and Kiwiplan's operator module generates load tags at the last operation ([Advantive](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)). For the move out, CGST Rule 138 requires an **e-way bill above ₹50,000 consignment value**, and inter-state movement to a job worker needs one whatever the value ([CBIC: Rule 138](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter16/rule138_v1.00.html)); job-work movements travel on a Rule 55 delivery challan ([CBIC: Rule 55](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule55_v1.00.html)).

**Close is logistics first, money second.** SAP sets DLV when goods are in, TECO to end logistics (reservations and capacity go, postings are still possible, and it is SAP's way to stop an order early) and CLSD only at zero balance with no open purchasing ([SAP Help: Technical Completion](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html?version=2025.002)). Variances are calculated against target cost and split into **input price, input quantity, resource usage, scrap and lot-size** categories, and settlement clears the balance to stock or price difference ([SAP Learning: Variance Calculation](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation); [SAP Learning: Settlement](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-settlement-of-final-delivered-manufacturing-orders)). D365's End replaces estimates with actuals, posts variances (lot size, quantity, price, substitution) and locks the order ([Microsoft Learn: End a production order](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tasks/end-production-order); [Microsoft Learn: Sources of production variances](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/common-sources-of-production-variances)). Print MIS keep it practical: EFI Pace creates estimated cost transactions when an estimate becomes a job and its Job Cost vs. Estimate report shows **in red every line where actual exceeds estimate** ([EFI Pace 33.0 release materials](https://pace-clientfiles.efi.com/releasematerials/project/pace/33-0/)), and every data-collection activity code carries a costing rate ([Pace help: cost centers and activity codes](http://epace.phoenixlitho.com/static/WebHelp/integrations/auto_count_setup/set_up_cost_centers_and_activity_codes_in_efi_pace.htm)). That last detail is the hinge for Parthoffset: if make-ready, running, waiting and downtime are separate activities with machine rates, job cost falls out of the entries with no extra typing.

## The flow Parthoffset should run after Release

The design below extends the existing plan (`backend/docs/manufacturing-plan.md`, documents D4 to D11) and keeps its rules: every floor quantity is a numbered document, mistakes are fixed by reversal latest first, statuses are worked out from documents, and in-between quantities are operation figures, not stock. It adds the activity model, the readiness gate and the quality gates the research shows are standard.

```
RELEASED JOB  (planned steps frozen: per routing step, per product stream after separation;
               planned in / out, make-ready waste, running waste, setup and run minutes)
   |
   |  1  MATERIAL ISSUE  MI-   store -> job WIP (paper, blank plates if issued)     RETURN MRT-  WIP -> store
   |
   |  2  STEP READY?  worked out, never typed:
   |        previous step has good sheets available | tool ready (die, foil block, coating plate)
   |        upstream check passed (OK sheet / first piece) | job not on hold | step's material held or on floor
   |
   |  3  PRODUCTION ENTRY  PE-  one per step per session (shift), against the planned step
   |        time lines: make-ready | waiting OK sheet | running | wash-up | downtime (reason)
   |        quantities: taken in | good | make-ready waste | running waste | waste lines by reason
   |                    | rework | held for QC
   |        material used at the step (ink, film, foil, glue, with batch); first sheet step consumes paper
   |        in-process check (QC-) OK sheet / first piece / patrol -> pass opens good production
   |
   |     Printing -> Coating -> GANG SEPARATION  (parent sheets in, each product's sheets out)
   |                                  |-> Product A: Lamination -> Die-cut -> Stripping -> Pasting -> Packing
   |                                  |-> Product B: Die-cut -> Stripping -> Pasting -> Packing
   |
   |  4  PACKING ENTRY = FG RECEIPT  into FG quality stock, per product, per FG batch,
   |        shippers x qty + loose, shipper / pallet labels
   |
   |  5  FINAL QC  FQC-  AQL sample -> usage decision split:
   |        accepted -> FG usable | rejected -> blocked | rework -> job WIP (rework step) | sample
   |
   |  6  DISPATCH  from FG usable lots only, <= ordered x (1 + over %), invoice / challan, e-way bill
   |        (can happen before close)
   |
   |  7  RECONCILE + TECHNICAL CLOSE  all steps final or skipped, job WIP 0 (return or write-off),
   |        no job work out, FG QC decided, no floor usage waiting
   |
   |  8  JOB COST  planned (frozen at release) vs actual -> variance by cause -> FG on hand revalued
   |        -> cost settled
```

**The Production Entry is the one new core document.** Each entry belongs to one planned step and one session (normally one shift on one machine), and records increments for that session, so reversal stays clean under rule 2; screens show running totals beside it, which gives the operator Prinect's cumulative view without making the document cumulative. An entry carries the actual machine (with a reason when it differs from the plan), date, shift that started it (night shifts take the start day), crew, and **time lines by activity**. Time lines are what separates make-ready from running: waste typed against make-ready lines is make-ready waste, waste typed against running lines is running waste, and the screen compares each to the frozen allowance. Waste is entered as lines with a reason, never as one number. A **rework** quantity returns to the flow at the same step, as in SAP, and a **held for QC** quantity is good-looking work that cannot move on until a check decides it. The final flag closes the step; a final entry that leaves sheets unaccounted (available minus good, waste, rework and held) raises a "sheets not accounted" message, which is how ghost waste is caught at the moment it happens rather than at close.

**Quantities flow in the unit each machine counts.** Printing, coating, separation, lamination and die-cut count **sheets**, following Prinect's device rules; stripping, pasting and packing count **pieces**. The die-cut entry shows the pieces it implies (good sheets × ups) and the stripping step takes those pieces as its available quantity. The check at every step is the Infor and SAP one: good + waste + rework + held ≤ available + tolerance, where available is the previous step's good out (converted) minus what this step already took. At Gang Separation the entry takes parent sheets and shows **one row per product** with its separated sheets and waste, and the rows must account for the whole input, as SAP's Order Combination requires the whole quantity to be distributed. If the owner ever runs a combination die across the whole sheet, the same per-product rows move to the die-cut entry instead.

**Readiness turns Release's single gate into a gate per step.** Release already freezes the plan; readiness is worked out every time a step is opened and shows why it cannot start, the same way SAP's Manage Production Operations explains a delay as missing components, an occupied resource or an unfinished predecessor. A step whose tool is not ready cannot take an entry, which closes the gap the earlier check found between a tool that warns at Release and the step that needs it. Hold, which already stops Release and issue, must also stop entries.

**Quality sits at three points.** The **OK sheet** at printing is a check record, signed by the printer and QC, and by the customer for new artwork if the owner wants that; until it passes, the press can record make-ready but not good production. **First piece** at die-cut and pasting works the same way. **Patrol checks** every N sheets or every hour are optional records whose failure puts the step's output on hold. The **final QC lot** is created from the FG receipt, calculates sample size from lot quantity using configured AQL tables, records defects by code and severity, and posts its decision by quantity. This mirrors SAP's split between in-process (no stock) and final (stock) inspection, and it is stricter than D365's default, which is right for pharma cartons.

## Screens with their tabs, in the factory's existing style

The screens follow the owner's three rules (at a glance, clarity over complexity, one clear primary action) and the patterns employees already know: **list pages with stat tiles and tabs**, and **document pages (DocPage) with a header, a primary action and tabs**, while entry forms use the older **form-with-sections** layout. This is also the SAP Fiori split between worklist and object page ([SAP Fiori: Object Page](https://www.sap.com/design-system/fiori-design-web/v1-148/page-types/floorplans/object-page/usage)). Only the machine terminal is a new kind of screen, and it is deliberately last. The table lists every screen; the wireframes follow.

| # | Screen | Kind | Tabs or sections | Who |
|---|---|---|---|---|
| 1 | Jobs on Floor (extend) | List | All, Running, Paused / Down, Waiting QC, On hold, Produced, Late | Supervisor, planner |
| 2 | Job page (extend) | DocPage | Flow, Products, Calculation, Release, Steps & Schedule, **Progress**, **Entries**, **Materials**, **Quality**, **Output**, **Close & Cost**, History | Everyone |
| 3 | Production Entries | List | Today, Draft, Posted, Reversed, Over allowance | Supervisor |
| 4 | Production Entry form | Form with sections | Step, Time, Quantities, Waste, Material used, Checks, Remarks | Supervisor, operator |
| 5 | Gang Separation entry | Form variant | Step, Time, Per product, Waste | Supervisor |
| 6 | Quality Checks (in-process) | List + form | Due, Failed / On hold, Passed; form: Check, Characteristics, Signatures | QC |
| 7 | Final QC lots | List + DocPage | To inspect, Decided, Rework; page: Lot, Sampling, Defects, Decision, Attachments | QC |
| 8 | Finished Goods | List | QC stock, Usable, Blocked, By product, Labels | Store, dispatch |
| 9 | Dispatch (rebuild on FG) | List + DocPage | Lines, Documents, Vehicle, Certificates, History | Dispatch |
| 10 | Reconciliation & Close | Tab on job page + list | Sheets, Pieces, Material, Time, Blockers | Supervisor, accounts |
| 11 | Job Cost | Tab on job page + report | Summary, By element, By step, Gang share, Variance | Accounts, owner |
| 12 | Machine Terminal (later) | Touch | My machine, Report, Materials, Checks, Instructions, Down | Operator |
| 13 | Settings and masters | Forms | Waste reasons, downtime reasons, defect codes, check plans, AQL tables, tolerances, terminals | Admin |

### Jobs on Floor shows what is running and what is stuck

The list already has stat tiles and stages. It gains running and paused states, a "Now at" column naming the current step and machine, and a Flag column that states the single reason a job needs attention.

```
+-- Manufacturing > Jobs on Floor ------------------------------------ [Plant: Unit 1 v] --+
| Running 5 | Paused/Down 1 | Waiting QC 2 | On hold 1 | Ready 4 | Produced 3 | Late 2      |
+------------------------------------------------------------------------------------------+
| [All] [Running] [Paused / Down] [Waiting QC] [On hold] [Produced] [Late]                 |
| Search [job, product, customer....]  Machine [All v]  Shift [All v]  Due [This week v]   |
+---------------+-------------------+-------------------+---------------+--------+---------+
| Job           | Product(s)        | Now at            | Good / Plan   | Due    | Flag    |
+---------------+-------------------+-------------------+---------------+--------+---------+
| JC-261107-G   | 3 products (gang) | Die-cut  DC-2  A  | 4,820 / 5,200 | 14 Nov | Running |
| JC-261104-3   | Cefix 200 carton  | Printing SM-102   |   0 / 6,400   | 13 Nov | OK sheet|
|               |                   |                   |               |        | waiting |
| JC-261101-7   | Azi 500 carton    | Pasting  FG-1     | 18,400/21,000 | 12 Nov | Late    |
| JC-261030-2   | Pantop 40 carton  | Die-cut           |   -           | 15 Nov | Die not |
|               |                   |                   |               |        | ready   |
+---------------+-------------------+-------------------+---------------+--------+---------+
```

### The job page gains six tabs, shown only when they have something

The header keeps the existing facts and gains a progress line. The **primary action changes with the job's state**: Release to the floor while open, **Record production** (for the next ready step) while released or in production, **Reconcile and close** once produced, and **Settle cost** once closed. Tabs with nothing to show stay hidden, following the "empty fields hidden" rule.

```
+-- JC-261107-G  Print run (Gang GJ-261107-G)  ------------------- [ Record production ] --+
| Customer ABC Pharma | PO ABC/PO/2026/105 | Due 14 Nov | In production                    |
| Sheets: from store 5,600 | good needed 5,200 | printed good 5,214 | at die-cut A 4,820   |
| Steps: 4 of 11 done | Waste so far 386 sheets (allowance 520) | No holds                |
| More: [Put on hold] [Unrelease] [Open Job Card] [Print step sheets]                      |
+------------------------------------------------------------------------------------------+
| Flow | Products | Calculation | Release | Steps & Schedule | PROGRESS | Entries |        |
| Materials | Quality | Output | Close & Cost | History                                   |
+------------------------------------------------------------------------------------------+
```

The **Progress** tab is the heart of the page: the frozen plan on the left, the actuals from entries on the right, with the gang branching visibly into product streams.

```
PROGRESS                                                 Unit: sheets until die-cut, then pieces
+----+------------------+--------+------+---------+---------+-------------+-------+--------+
| #  | Step             | Machine| Unit | Plan in | Good out| Waste MR+Run| Allow | Status |
+----+------------------+--------+------+---------+---------+-------------+-------+--------+
| 10 | Printing 4C+0    | SM-102 | sh   |  5,600  |  5,214  |  250 + 136  |  400  | Done   |
| 20 | Coating AQ       | inline | sh   |  5,214  |  5,214  |    0        |    0  | Done   |
| 30 | Gang separation  | GU-1   | sh   |  5,214  | A 5,200 | 14 per prod.|   20  | Done   |
|    |                  |        |      |         | B 5,200 |             |       |        |
|    |                  |        |      |         | C 5,200 |             |       |        |
+----+------------------+--------+------+---------+---------+-------------+-------+--------+
|    | Product A  JC-261107-G-1  Cefix 200 (6 ups)                                         |
| 40 | Lamination BOPP  | LM-1   | sh   |  5,200  |  5,160  |   20 + 20   |   60  | Done   |
| 50 | Die-cut          | DC-2   | sh   |  5,160  |  4,820  |   60 + 0    |  100  | Running|
| 60 | Stripping        | manual | pc   | 30,960  |    -    |    -        |  300  | Waiting|
| 70 | Pasting          | FG-1   | pc   | 30,660  |    -    |    -        |  600  | Waiting|
| 80 | Packing          | -      | pc   | 30,000  |    -    |    -        |    -  | Waiting|
|    | Product B  JC-261107-G-2  ...   (collapsed, click to open)                          |
+----+------------------+--------+------+---------+---------+-------------+-------+--------+
| ! Step 50: 280 sheets not yet accounted (in 5,160 - good 4,820 - waste 60). Still open.   |
+------------------------------------------------------------------------------------------+
```

The other new tabs follow the same table style. **Entries** lists every PE- for the job with date, shift, step, machine, good, waste, status and a Reverse action on the latest one. **Materials** extends the existing JobMaterials view into issued, used at steps, returned and still in WIP per line, with batches. **Quality** lists in-process checks and final lots with results. **Output** shows FG receipts, shippers and pallets per product, QC decision and quantity dispatched. **Close & Cost** appears once the job is produced.

### The Production Entry form is a desk form in the old sections style

The job page can already print a job's steps on paper, and that sheet can serve as the production slip the crew fills in per machine per shift. The first version of the entry is therefore a **desk form a supervisor types from that slip**, in the sections layout employees know; D365 and Prinect both treat manual entry for offline machines as normal. The form fills everything it can from the plan and computes the balances live.

```
+-- New Production Entry  PE-(draft) ------------------------------------------------------+
| 1. STEP                                                                                  |
|   Job        [JC-261107-G  v]      Product stream  [A  Cefix 200 (6 ups)  v]              |
|   Step       [50 Die-cut   v]      Planned machine DC-2   Actual machine [DC-2 v]         |
|   Date       [11-11-2026]          Shift [A v]   Crew [R. Patel (op), S. Shah (helper)]   |
|   Ready:  previous good 5,160 sh | die D-4471 in stock, rack 3 | first piece passed       |
+------------------------------------------------------------------------------------------+
| 2. TIME                                                       planned: setup 45 / run 210 |
|   Activity           From    To     Minutes   Reason                                     |
|   Make-ready         08:05   08:55    50                                                 |
|   Waiting QC         08:55   09:10    15      First piece                                |
|   Running            09:10   13:00   230                                                 |
|   Downtime           11:20   11:35    15      [Die blade change v]                       |
|   [+ Add line]                                                                           |
+------------------------------------------------------------------------------------------+
| 3. QUANTITIES (sheets)                                                                   |
|   Available 5,160   Taken earlier 0                                                       |
|   Good [ 4,820 ]  Make-ready waste [ 60 ]  Running waste [ 0 ]  Rework [ 0 ]  Held [ 0 ]  |
|   Pieces implied 28,920 (4,820 x 6)                                                       |
|   Not accounted after this entry: 280    Final for this step [ ] (leave open)            |
|   Waste vs allowance: 60 of 100  OK                                                       |
+------------------------------------------------------------------------------------------+
| 4. WASTE BY REASON                                                                       |
|   Reason                    Phase        Sheets                                          |
|   [Make-ready / setting v]  Make-ready     50                                            |
|   [Nick / uncut v]          Make-ready     10                                            |
|   [+ Add line]                                         Total 60 = MR 60 + Run 0  OK       |
+------------------------------------------------------------------------------------------+
| 5. MATERIAL USED AT THIS STEP   (none planned for die-cut)      [+ Add unplanned]        |
+------------------------------------------------------------------------------------------+
| 6. CHECKS    First piece QC-261111-014  Passed  by M. Iyer 09:08          [Open]         |
+------------------------------------------------------------------------------------------+
| 7. REMARKS  [ ............................................................ ]             |
+------------------------------------------------------------------------------------------+
|                                               [ Save draft ]   [ Post entry ]            |
+------------------------------------------------------------------------------------------+
```

On the **printing** step, section 5 shows the planned inks from the PDF with the planned quantity pre-filled for the good and waste typed, an ink batch picker restricted to floor stock, and section 3 also shows "paper consumed from WIP" equal to sheets taken. On **lamination** section 5 shows film by square metres from the separated sheet area. On **packing** section 3 becomes shippers × pieces per shipper plus loose pieces, and posting creates the FG receipt.

### Gang Separation shows one row per product and must balance

```
+-- New Production Entry  Step 30 Gang separation  GU-1 ----------------------------------+
| Parent sheets available 5,214      Taken now [ 5,214 ]                                   |
+-----------------+--------+--------------------+-----------+--------+--------------------+
| Product stream  | Ups    | Separated sheets   | Waste     | Plan   | Next step          |
+-----------------+--------+--------------------+-----------+--------+--------------------+
| A  Cefix 200    | 6      | [ 5,200 ]          | [ 14 ]    | 5,200  | 40 Lamination      |
| B  Azi 500      | 4      | [ 5,200 ]          | [ 14 ]    | 5,200  | 41 Die-cut         |
| C  Pantop 40    | 8      | [ 5,200 ]          | [ 14 ]    | 5,200  | 42 Die-cut         |
+-----------------+--------+--------------------+-----------+--------+--------------------+
| Each product sheet = one cut piece of the parent sheet: every row must account for the   |
| 5,214 parent sheets taken (good + waste per row = 5,214).   A OK   B OK   C OK            |
+------------------------------------------------------------------------------------------+
```

### Quality checks: one form for OK sheet, first piece and patrol

```
+-- Quality Check  QC-261111-009   OK sheet   JC-261104-3  Step 10 Printing  SM-102 -------+
| Plan: Pharma carton - print (v3)     Artwork ART-1182 v4 (approved)    Sheet no. 212     |
+------------------------------------------------------------------------------------------+
| Characteristic          Spec / reference           Actual         Result                 |
| Text vs approved art    No difference              No difference  [Pass v]                |
| Colour PMS 286 (dE00)   <= 2.0                     1.4            Pass (auto)             |
| Colour black (dE00)     <= 2.0                     2.6            Fail (auto)             |
| Registration            <= 0.1 mm                  0.05           Pass                    |
| 2D code grade           >= C (ISO 15415)           B              Pass                    |
| Hickeys / set-off       None                       None           [Pass v]                |
+------------------------------------------------------------------------------------------+
| Result: FAIL   -> good production blocked on this step until a new OK sheet passes       |
| Signed: Printer [R. Patel]  QC [M. Iyer]  Customer [ not needed for repeat artwork ]     |
| Photos [+ Add]                                 [ Save ]   [ Fail and re-check ]          |
+------------------------------------------------------------------------------------------+
```

### Final QC lot posts its decision by quantity

```
+-- Final QC  FQC-261114-003   Cefix 200 carton   FG batch 2611-0045 ------- [ Decide ] --+
| Lot 30,000 pcs | Level II | Code letter M | Sample 315 | Plan: Pharma carton final v2   |
| Critical AQL 0 (Ac 0 / Re 1) | Major AQL 0.65 (Ac 5 / Re 6) | Minor AQL 2.5 (Ac 14/Re 15)|
+------------------------------------------------------------------------------------------+
| Lot | Sampling | DEFECTS | Decision | Attachments | History                              |
+------------------------------------------------------------------------------------------+
| Defect code            Severity   Found   Limit   Result                                 |
| Text / code error      Critical     0       0      OK                                    |
| Glue skip / open seam  Major        2       5      OK                                    |
| Colour variation       Minor        6      14      OK                                    |
+------------------------------------------------------------------------------------------+
| DECISION   Accepted -> FG usable [ 29,700 ]   Rejected -> blocked [ 0 ]                  |
|            Rework -> job WIP     [    0 ]     Sample kept       [ 300 ]                  |
|            Total must equal lot 30,000    OK          Certificate of Analysis [Make]     |
+------------------------------------------------------------------------------------------+
```

### Finished Goods and Dispatch read only what QC released

```
+-- Inventory > Finished Goods -----------------------------------------------------------+
| QC stock 2 lots | Usable 41,200 pcs | Blocked 1 lot | Labels to print 6                  |
| [QC stock] [Usable] [Blocked] [By product] [Labels]                                      |
+--------------+------------------+-------------+--------+-----------+---------+----------+
| FG batch     | Product          | Job         | Pcs    | Shippers  | Status  | Expiry   |
| 2611-0045    | Cefix 200 carton | JC-261107-G | 29,700 | 59 x 500  | Usable  |    -     |
|              |                  |             |        | + 200     |         |          |
| 2611-0046    | Azi 500 carton   | JC-261107-G | 20,800 | 41 x 500  | In QC   |    -     |
+--------------+------------------+-------------+--------+-----------+---------+----------+

+-- Dispatch  DSP-261115-002   ABC Pharma ------------------------------ [ Dispatch ] ----+
| Lines | Documents | Vehicle | Certificates | History                                     |
+------------------------------------------------------------------------------------------+
| Order   | Product          | Ordered | Sent before | This dispatch | FG batch   | Limit  |
| OR-6    | Cefix 200 carton | 30,000  |      0      | [ 29,700 ]    | 2611-0045  | 31,500 |
+---------+------------------+---------+-------------+---------------+------------+--------+
| Value Rs 1,48,500  -> e-way bill required (over Rs 50,000)   E-way bill no. [ ....... ]  |
| Certificates: CoA FQC-261114-003 attached                                                |
+------------------------------------------------------------------------------------------+
```

### Reconciliation and close show every sheet and every blocker

```
CLOSE & COST  (appears when the job is produced)                         [ Technical close ]
+-- SHEETS ---------------------------------------------------------------------------------+
| Paper issued 5,600 | consumed at printing 5,600 | returned 0 | still in WIP 0      OK    |
| Printed good 5,214 -> each product 5,200 separated + 14 waste (A, B, C)             OK    |
+-- PIECES (Product A) --------------------------------------------------------------------+
| Die-cut 5,100 sh x 6 = 30,600 -> stripped 30,450 -> pasted 30,050 -> packed 30,000  OK    |
| Planned 30,000 | QC accepted 29,700 | Sample 300 | Dispatched 29,700 | Balance 0          |
+-- WASTE ----------------------------------------------------------------------------------+
| Step        Allow   Actual   MR    Run    Top reason                                     |
| Printing     400     386     250   136    Colour setting                                 |
| Die-cut A    100      60      60     0    Make-ready / setting                           |
+-- MATERIAL --------------------------------------------------------------------------------+
| Ink PMS 286  planned 2.1 kg  used 2.4 kg  batch I-2610-33  +14%                           |
| Film BOPP    planned 410 m2  used 402 m2                                                  |
+-- TIME -------------------------------------------------------------------------------------+
| Printing  setup plan 60 / actual 75   run plan 180 / actual 196   downtime 20 (2 reasons) |
+-- BLOCKERS (must be clear to close) -------------------------------------------------------+
| [x] All steps final or skipped   [x] Job WIP 0   [x] No job work out   [ ] FG QC decided  |
|     (batch 2611-0046 still in QC)                [x] No floor usage waiting               |
+------------------------------------------------------------------------------------------+
```

The **Job Cost** section below it shows planned cost frozen at Release against actual for each element (paper, plates, ink, film, foil, glue, machine time by activity, labour, job work), with SAP-style variance causes (price, quantity, scrap, lot size), and for a gang job the shared cost and each product's share under the configured basis. Lines where actual exceeds plan are red, as in Pace.

### The machine terminal comes last and reuses the same entry

The terminal is a per-machine page that writes the same PE- document through events: Start opens a draft entry with a make-ready line, Good production switches the line, Pause asks for a reason and adds a downtime or waiting line, Report adds quantities, Complete posts the entry with the final flag. It follows D365's four-region layout and per-device configuration, with the machine as pilot and the crew as assistants. Touch target guidance for gloved use varies from about 15 to 20 mm between sources, all vendor blogs ([Industrial Monitor Direct](https://industrialmonitordirect.com/blogs/knowledgebase/panel-pc-hmi-input-design-touchscreen-vs-rugged-keyboard)), so the factory should test with its own operators. No source covered offline behaviour for PFE or the SAP POD, so the terminal must at least keep a draft locally and say plainly when it is not saved.

```
+-- DC-2 Die-cutter   Shift A   Crew: R. Patel (op), S. Shah   11 Nov 10:42 ---------------+
|  NOW: JC-261107-G  Product A  Cefix 200 (6 ups)   Step 50 Die-cut      RUNNING 1h32m     |
|  Good 4,820 / 5,160 sheets   [##################------]   Waste 60 (MR 60, run 0)        |
|  Pieces 28,920   Allowance left 40 sheets   Next check: patrol at 6,000 sheets            |
+------------------------------------------------------------------------------------------+
|  [ PAUSE ]   [ REPORT GOOD ]   [ REPORT WASTE ]   [ COMPLETE STEP ]                        |
|  [ Materials ]  [ QC check ]  [ Job card / die drawing ]  [ Machine down ]               |
+------------------------------------------------------------------------------------------+
|  QUEUE (this machine)                         Ready?                                     |
|  JC-261107-G  Product B  Die-cut   5,200 sh   Previous OK | Die D-4472 OK | Check OK     |
|  JC-261030-2  Pantop     Die-cut   3,100 sh   Die not ready                              |
|  Scan job card barcode to start: [ ........ ]                                            |
+------------------------------------------------------------------------------------------+
```

## Build it in six phases, with job work slotted in when an outside step runs

The order below follows the plan's own phases 14 to 17 and milestones M2 to M7, and it keeps the plan's warning that material issue to WIP, returns and production entries must go live together, because entries consume from WIP. Each phase should end with the working example (ABC/PO/2026/105, the ganged print run and its product Job Cards) taken through the new steps on `parthoffset_dev`, and a browser test that uses every control on the new screens.

| Phase | Builds | Screens | Exit test |
|---|---|---|---|
| **P1 Entries core** (M2 + M3 core) | Issue to job WIP and return against MI line; PE- with time lines, good, make-ready and running waste, waste lines by reason, rework, held, final flag; step-to-step check and "not accounted" message; paper consumed at first sheet step; ink, film, glue used at the step with batch (Used From Floor, Usage Waiting); Gang Separation entry; reversal latest first; Hold stops entries; job status in_production and produced from entries; masters for waste and downtime reasons | Production Entry form, Gang Separation form, Production Entries list, job page Progress, Entries and Materials tabs | Print, separate and die-cut the gang job; reverse an entry; a held job refuses an entry |
| **P1b Job work essentials** (M5 core) | Only if any outside step runs: challan out and in as that step's entry, with its own quantity out, back and balance outside the stock ledger, vendor waste, Rule 55 fields, e-way bill when inter-state | Rebuild the existing Job Work Outward and Inward pages on the planned steps | Lamination sent out and received, balance zero |
| **P2 Readiness and in-process QC** (phase 15) | Step readiness worked out (previous good, tool ready, upstream check, hold, material); check plans per operation and product category; OK sheet, first piece and patrol check records; a failed check blocks good production on that step; Jobs on Floor gains Running, Paused / Down, Waiting QC tabs and the Flag column | Quality Checks list and form, Jobs on Floor extension | A failed OK sheet blocks good sheets; a missing die blocks die-cut |
| **P3 FG, final QC, dispatch** (M4, phase 17 part) | FG item per product; packing entry posts FG receipt into quality stock per FG batch with shippers and labels; FG over-receipt %; final QC lot with AQL tables and quantity decision; rework back to job WIP; dispatch from usable FG lots with the over-delivery limit, e-way bill and CoA | Finished Goods list, Final QC list and page, Dispatch rebuilt, job page Quality and Output tabs | Pack, inspect with a split decision, dispatch part, the rest stays |
| **P4 Reconcile and close** (M6, phase 16) | Reconciliation views for sheets, pieces, material and time; technical close with blockers; WIP write-off under an approval rule; a named "stop this job early" path; reprint and rework rounds | Close & Cost tab (close part), Jobs to close list | A job closes only at WIP 0; an early-stopped job closes with reasons |
| **P5 Cost and reports** (M7) | Planned cost frozen at Release; actual from ledger and entries at activity rates; variance by cause; gang cost split by the configured basis; FG on hand revalued, dispatched share expensed; reports for waste by machine and reason, make-ready time, planned vs actual | Close & Cost tab (cost part), cost and waste reports | Planned and actual cost agree with a hand calculation for the gang job |
| **P6 Machine terminal** (optional, M8) | Per-machine touch page writing the same PE- documents by events; device configuration; crew sign-in; barcode on the printed step sheet; draft kept locally | Machine Terminal, terminal settings | A press shift recorded from the terminal matches a desk entry of the same slip |

Two cautions carry over from the earlier check of the plan. First, if any job is released under the new flow before P1 is live, it cannot reach dispatch, so either hold new-flow releases until P1 or build the narrow, numbered bridge document described there and refuse it once P1 is live. Second, the rework field, the final-entry check and the per-product balance check belong in P1, because adding them after entries exist turns them into data clean-up.

## Nineteen decisions only the owner can make

Each decision below is written as a setting with a safe default where the factory has real alternatives, following the owner's rule that factory choices are configuration, not blocking questions. The recommended default is the one this research supports.

| # | Decision | Options | Recommended default |
|---|---|---|---|
| 1 | Where entries are typed first | Desk form by supervisors from the step sheet; terminals at machines | Desk form first; terminals in P6 for the press and die-cutters |
| 2 | Size of one entry | Per shift per step; per run session; per event | Per shift per step, more than one allowed |
| 3 | Count units per step | Die-cut in sheets or pieces; pasting by counter or by shipper count | Sheets until die-cut (as Prinect), pieces from stripping |
| 4 | Make-ready vs running waste | Operator types each; system splits by time lines | Typed against time lines, so the split is recorded, not guessed |
| 5 | Waste over allowance | Warn; needs approval; block | Warn with a reason now; approval once a few months of actuals exist |
| 6 | Tolerance between steps | 0% or a small % over available | 0% for sheets; small % for counted pieces |
| 7 | "Sheets not accounted" on a final entry | Warn; needs a reason line; block | Needs a reason line, posted as unexplained waste |
| 8 | OK sheet sign-off | Printer + QC; plus customer for new artwork; plus customer always | Printer + QC; customer for new or changed artwork |
| 9 | Failed in-process check | Blocks good production on the step; warns only | Blocks, for pharma customers at least |
| 10 | Rework at a step | Allowed, returns to flow; only after final QC | Allowed at a step and after final QC |
| 11 | Ink and glue usage | Typed per step with planned pre-filled; backflushed from plan at the final entry | Typed with plan pre-filled, batch required for pharma jobs |
| 12 | Final QC scope | Every FG receipt; per customer or category | Every pharma receipt; per category for others |
| 13 | AQL plan | Level and AQL per severity per customer | Level II; Critical 0, Major 0.65, Minor 2.5 as editable data (common pharma practice, not sourced here; confirm with customers) |
| 14 | FG over-receipt and dispatch over-delivery % | Per customer PO; per product category; one plant value | Per customer PO, defaulting from the customer |
| 15 | Gang cost basis | Ups share; sheet area; sales value; planned or actual pieces | Area share on planned pieces, as a setting |
| 16 | Waste cost | Stays in FG cost; expensed by reason | Normal waste in FG cost, abnormal (over allowance) expensed |
| 17 | Crew and labour | Record crew per entry for efficiency and pay; machine time only | Record crew; cost on machine rate with crew rate per machine |
| 18 | Stop early and write-off | Who may stop a job early; who approves WIP write-off | Production head stops, owner approves write-off over a value |
| 19 | Release model | Keep all-or-nothing Release; per-step start authorisation | Keep Release; readiness per step (P2) covers the need |

Three further facts are not owner choices but must come from outside before the matching phase: FG label and shipper requirements from each pharma customer's quality agreement (P3), defect codes with severities from QA (P2), and a tax adviser's answer on the challan value for printed sheets sent for job work (P1b).

## Conclusion

The research narrows the build to a single idea. Global ERPs and print MES differ in vocabulary, but all of them treat the operation confirmation as the one fact from which progress, material use, waste, quality holds, finished goods and cost are worked out. Parthoffset's earlier choices (frozen planned steps at Release, statuses derived from documents, in-between quantities kept out of stock) already put it on that path, so the remaining risk is not architecture but **the shape of the entry**. If the first Production Entry records time by activity, waste as reason lines split into make-ready and running, rework and held quantities, and per-product rows at separation, then reconciliation, close and cost become reports over data the factory already has. If it records one good and one waste number, every later phase will be estimating what the floor never said.

The second insight is about sequence and people. The print vendors' terminals look like the goal, but their own manuals treat manual entry for offline machines as normal, and Parthoffset's staff know list pages and sectioned forms. Starting with a supervisor's desk form fed by the step sheet the job page already prints gives the owner real make-ready and waste figures per machine within weeks, which in turn makes the allowances, the waste-over-allowance rule and the gang cost basis decisions grounded in the factory's own numbers rather than in estimating-guide figures that no industry body stands behind.
