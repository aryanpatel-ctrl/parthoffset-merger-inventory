# Folding-carton QC through production and dispatch, and shop-floor / supervisor UI patterns

Labels used below: **[STANDARD]** = from a published standard or regulation; **[VENDOR-DOC]** = official product documentation (SAP, Microsoft); **[COMMON PRACTICE]** = industry or trade-press practice; **[UNVERIFIED]** = practitioner experience or a single weak source; check before relying on it.

Research was capped at about 16 tool calls. Several sub-questions (ECMA tolerances, Pharmacode, Schedule M wording, pallet labels, OEE/kanban vendor screens) were searched without a good primary source and are listed under Gaps.

---

## (A1) Checks per operation in folding-carton production, defect codes, sampling, pharma requirements

### Takeaway
No single published standard lists checks per carton operation. Published material is vendor and trade guidance: print colour is judged against ISO 12647-2 / G7 using ΔE, die-cut dimensions are typically held to about ±0.5 mm, and folder-gluer quality is checked by vision systems, bond tests and opening-force tests. Final inspection usually follows ISO 2859-1 AQL tables. Pharma cartons add ISO 15378 (GMP for printed primary packaging), pre-press artwork comparison, and code verification (ISO 15415 grading for 2D codes).

### Cited Findings
**Printing / colour (OK sheet)**
- [STANDARD] ISO 12647-2 is the offset process-control standard. The 2004 edition set a ΔEab tolerance of 5 for CMYK solids, and the 2013 revision moved toward ΔE00. Sources disagree on which ΔE formula the current text uses, so check the text you hold. — [RIT thesis on tolerancing](https://s3.cad.rit.edu/cadgallery_production/storage/media/uploads/projects/1581/documents/304/yu-l_chung_myers_factors-influencing-tolerancing.pdf); [Caldera ISO 12647 interpretation](https://helpdesk.caldera.com/hc/en-us/articles/8167980762897-ISO-12647-Standard-Interpretation); [ISO 12647-2:2013 listing](https://www.evs.ee/en/iso-12647-2-2013)
- [COMMON PRACTICE] Density is not a colour metric. No fixed CMYK density standard exists; the right density is whatever gives the best match to the aim colour. Pass/fail metrics can fail while the sheet visually matches the proof. — [ChromaChecker: Realistic ΔE values](https://capture.chromachecker.com/manuals/en/show/realistic_e_values); [ChromaChecker Expectations deck](https://repo.chromachecker.com/files/EN/Home/CQC/Presentations/1_Expectations.pdf); [ChromaChecker pass/fail criteria](https://alder.chromachecker.com/pf-standards-matching)
- [COMMON PRACTICE] Brand-owner specs use ΔE00 for spot/line and CMYK colours, and allow density only for light spot colours such as greys and pastels. 3M is the example found. — [3M Print Quality Management CRD-1200](https://multimedia.3m.com/mws/media/2598614O/crd-1200-print-quality-management-pqm-english.pdf)
- [COMMON PRACTICE] OK sheets serve as the reference sheet for comparing later sheets, shifts and jobs. — [ChromaChecker: defining references and tolerances](https://capture.chromachecker.com/manuals/en/show/defining_references_and_tolerances)
- [COMMON PRACTICE] A carton printer used G7 colour-management approval to keep colour consistent across runs. — [Fetchingpack](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)

**Coating / varnish**
- [COMMON PRACTICE] UV coatings can stop glue adhering, so glue flaps need special adhesive or surface preparation, or the coating must be kept off them. — [Fetchingpack](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)

**Foil / emboss**
- [COMMON PRACTICE] Metallic print, embossing and debossing change board thickness and flexibility, which affects fold lines and glue bonding. — [Fetchingpack](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)

**Die-cutting**
- [COMMON PRACTICE] Dimensional error should be under 0.5 mm in every dimension. Checks include die inspection and maintenance, blade sharpness and edge quality, crease-rule position, complete cutting across the sheet, fibre pull-out, automated measurement, and SPC on length, width and fold-line position. Typical defects are partial cuts, size variation and crooked creases, caused by worn dies, wrong pressure or material variation. A sample review of dimensions, bond strength and visuals is done before the full run. — [Fetchingpack](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)
- [STANDARD] TAPPI T829 is a test method for score quality of paperboard. — [Thwing-Albert folding force](https://www.thwingalbert.com/product-category/folding-force/)

**Folder-gluer**
- [COMMON PRACTICE] Checks: fold-line depth and position, standard folding tests, tear resistance where folds meet, force readings, vision checks of glue-bead regularity and position, shear and peel bond tests, conditioning (temperature and humidity), and cure-time monitoring. Defects: weak bond, glue squeeze-out, misplaced glue, bond failure in processing or packing, adhesive breakdown in long storage, uneven fold lines. — [Fetchingpack](https://blog.fetchingpack.com/from-die-cutting-to-gluing-key-quality-checks-in-folding-cartons)
- [STANDARD] Opening force of a glued carton is tested to TAPPI T577. It matters because it decides whether the customer's cartoning machine runs at speed. Carton makers can set an opening-force value per carton type. — [Thwing-Albert opening force](https://www.thwingalbert.com/product-category/products-by-test-property/opening-force/); [US patent 4984409, testing of carton packs](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/4984409); [AICC: material testing](https://now.aiccbox.org/material-testing-and-why-you-need-it-now-2/)
- [UNVERIFIED] One practitioner's rule: the glue seam is the reference; the far score should match it, and the near score should be at or below it by 0.001–0.002 in, to keep stack height. — [AICC Now](https://now.aiccbox.org/?p=1730)
- [COMMON PRACTICE] Inline inspection on the folder-gluer: BOBST ACCUCHECK inspects blanks entering the folder-gluer at up to 275 m/min. It checks print and text, scratches, hickeys, oil and water stains, and print-to-cut registration, and ejects failing blanks. BOBST says it offered the first integrated inline QC on a folder-gluer in 2011. — [BOBST ACCUCHECK](https://www.bobst.com/cn/en/products/folding-gluing/accucheck); [BOBST zero-fault news](https://www.bobst.com/eu/en/news/1593672065-zero-fault-packaging-myth-or-reality); [Packaging Europe on KDS/BOBST](https://packagingeurope.com/kds-passion-and-bobsts-benchmark-technology-deliver-results/3947.article)
- [COMMON PRACTICE] ValcoMelton ClearVision uses line-scan cameras across a folder-gluer or die-cutter to inspect glue, codes, folds and print, and can be retrofitted. — [ValcoMelton](https://www.valcomelton.com/?p=12774); [ValcoMelton blog](https://blog.valcomelton.com/?p=13992)
- [COMMON PRACTICE] Heidelberg Diana Eye is an offline system that checks print, finishing and die-cutting on each carton. — [Heidelberg / Utah Paperbox](https://www.heidelberg.com/global/en/print_and_packaging/industries_and_applications/folding_box_production_1/packaging_news_1/utah_paperbox/utah_paperbox_1.jsp)

**AQL sampling (ISO 2859-1) for final inspection**
- [STANDARD] Lookup has two steps: lot size and inspection level give a code letter, and the code letter and AQL give sample size and Ac/Re (accept/reject) numbers. Level II is the usual default. Level III is one code letter higher; Level I is two letters lower for lots over 50. — [QualityInspection.org: inspection levels](https://qualityinspection.org/inspection-level/)
- [STANDARD, secondary sources] Level II examples: lot of 1,000 → J, n=80, at AQL 2.5 Ac 5 / Re 6; lot 3,201–10,000 → L, n=200; lot 10,001–35,000 → M, n=315. — [QualityInspection.org](https://qualityinspection.org/inspection-level/); [QIMA AQL](https://www.qima.com/aql-acceptable-quality-limit); [Symestic AQL calculator](https://www.symestic.com/en-us/tools/aql-calculator)
- [STANDARD] A new edition, ISO 2859-1:2026, exists (preview on ANSI webstore), so tables quoted by older guides may be from the 1999 edition plus amendments. Build the tables as configurable data. — [ANSI preview ISO 2859-1:2026](https://webstore.ansi.org/preview-pages/ISO/preview_ISO+2859-1-2026.pdf)

**Pharma packaging**
- [STANDARD] ISO 15378 sets particular requirements for applying ISO 9001 to primary packaging materials for medicinal products, with reference to GMP. Annex A covers GMP for printed primary packaging materials; Annex B (informative) covers verification and validation. — [DIN table of contents, ISO 15378](https://www.din.de/de/mitwirken/normenausschuesse/nagesutech/veroeffentlichungen/wdc-beuth:din21:147783668/toc-1865568/download)
- [COMMON PRACTICE] Pharma customers require inspection systems under GMP. One converter uses an EyeC offline system for pre-press artwork inspection (comparing the proof with the approved artwork) and for sample inspection during the run. The system is described as meeting ISO 9001, GMP, GAMP 5 and 21 CFR Part 11. — [Packaging Europe: professional print inspection for pharma](https://packagingeurope.com/professional-print-inspection-helps-with-pharma-sales/5371.article)
- [STANDARD + VENDOR] Serialised cartons: data-matrix print quality is graded to ISO 15415, failing cartons are rejected inline, and verification logs serve as GMP proof of quality. — [Healthcare Packaging: Mettler Toledo PCE](https://www.healthcarepackaging.com/home/press-release/13294639/new-labeling-and-verification-system-helps-pharmaceutical-companies-comply-with-stricter-worldwide-serialization-regulations)
- [UNVERIFIED] One trade source claims over 50% of recalls relate to labelling or packaging artwork. — [ProFood World](https://www.profoodworld.com/home/blog/13373110/how-to-avoid-the-5-common-pharma-packaging-artwork-hurdles)

### Inferences
- [UNVERIFIED, practitioner experience] A typical per-operation inspection plan for a converting ERP, to be configured per customer/product rather than hardcoded:
  - **Prepress:** artwork vs approved proof (text, barcode or Pharmacode value, colours, dieline match); plate check; customer approval reference.
  - **Printing:** OK sheet signed by printer and QC, and by the customer for new artwork; ΔE / density by colour; registration; hickeys, set-off, scumming; then patrol checks every N sheets.
  - **Coating:** coverage, UV cure / rub test, glue-flap knock-out.
  - **Lamination:** adhesion / peel, curl, bubbles / wrinkles.
  - **Foil / emboss:** foil coverage and adhesion (tape test), registration to print, emboss depth.
  - **Die-cut:** first-piece dimensions against the drawing (about ±0.5 mm), crease quality (fold test / cracking), nicks, cut-through, fibre pull.
  - **Stripping:** complete waste removal, no torn edges.
  - **Folder-gluer:** glue line position and continuity, bond (fibre-tear test), squareness / skew, opening force, fold-over.
  - **Packing:** count per shipper, labels, mixed-version check.
- [UNVERIFIED] Typical defect-code families for a defect master: colour variation, registration, hickey/spot, set-off, scumming/tinting, smudge/scuff, text/barcode error, mixed cartons, coating miss, lamination bubble/wrinkle/delam, foil miss/flake, emboss misregister, die-cut nick/burr, crease crack, oversize/undersize, stripping waste, glue skip/excess/misplaced, open seam, skew/fishtail, wrong count, damaged/crushed, wrong label. In pharma practice each code is graded **Critical / Major / Minor**, each with its own AQL (for example 0 / 0.65 / 2.5). This grading is common practice but has no source here.
- The ERP should store AQL tables and inspection levels as master data and calculate sample size from lot quantity. ISO 2859-1 has a 2026 edition, and customers differ.

### Gaps
- No primary ECMA / Pro Carton tolerance document was found (squareness, glue-flap or crease tolerances). ECMA's Code of Practice is behind a paywall or not indexed.
- No ISO 12647-2 numeric registration tolerance, and no current-edition ΔE00 values, were found from a primary source.
- No source was found for India Revised Schedule M (2023/24) wording on printed packaging material, line clearance, or Certificate of Analysis contents for packaging suppliers.
- No vendor documentation was found for Pharmacode (Laetus) verification.
- No sourced pharma critical/major/minor carton defect list or AQL values were found.

---

## (A2) How QC results control the flow in ERPs (inspection points, hold, rework, scrap, usage decision, release, complaints)

### Takeaway
The proven model (SAP QM) is an inspection lot against a quantity, followed by a **usage decision**. The decision posts quantity from "quality inspection" stock into unrestricted (released) stock or blocked stock, and can split one lot between them. Dynamics 365 lets operators record quality-order test results directly on the floor terminal (10.0.46+). Customer returns use a lot type that does not post stock.

### Cited Findings
- [VENDOR-DOC] In SAP the usage decision (QA11) records how much of a lot goes to unrestricted use and how much to blocked stock, and the system proposes the releasable quantity. SAP's worked example splits 1,000 into 800 unrestricted and 200 blocked. — [SAP Help: Making the Usage Decision](https://help.sap.com/saphelp_46c/helpdata/en/99/cba0dfeb5111d3b29d0050da4ceab0/content.htm); [SAP Help: Examples](https://help.sap.com/saphelp_46c/helpdata/en/c6/f842ad4afa11d182b90000e829fbfe/content.htm)
- [VENDOR-DOC] An acceptance code is usually set to post to unrestricted, and a rejection code to blocked. For in-between results, posting is often left manual because it is a business decision. A wrong automatic posting needs a manual transfer, for example unrestricted to blocked. — [SAP Learning: Executing a Usage Decision](https://learning.sap.com/courses/applying-sap-s-4hana-quality-management/executing-a-usage-decision_ba2ea755-2e7f-47fc-9aa2-97ae90e8a5be)
- [VENDOR-DOC] Where stock is held in warehouse bins, the usage decision creates a posting change that moves stock from category Q (quality inspection) to unrestricted. — [SAP Help: QM in Warehouse Management](https://help.sap.com/saphelp_46c/helpdata/en/6e/a1c6b8e60f11d3b2980050da4ceab0/content.htm)
- [VENDOR-DOC] Lean customer returns use inspection type 05, which is not stock-relevant, so its usage decision posts no stock. — [SAP KBA 3783374](https://userapps.support.sap.com/sap/support/knowledge/en/3783374)
- [VENDOR-DOC] Inspection at goods receipt is a separate process. — [SAP Learning: Processing Inspections at Goods Receipt](https://learning.sap.com/learning-journeys/applying-sap-s-4hana-quality-management/processing-inspections-at-good-receipt_bf84141a-43bd-4744-a9f8-988655750611)
- [VENDOR-DOC] Dynamics 365 SCM 10.0.46+ adds "Record test results from the production floor execution interface", which records quality-order test results on the terminal. The floor terminal also has report-scrap dialogs, with a list view for scrap on several jobs at once (10.0.44+). — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [COMMON PRACTICE] Inline cameras on the folder-gluer eject failing blanks automatically, so scrap is generated at the machine without a hold. — [BOBST ACCUCHECK](https://www.bobst.com/cn/en/products/folding-gluing/accucheck)

### Inferences
- Map for this ERP: each operation's production entry has three quantities: good, rejected (with defect code), and on hold / for QC. Good quantity goes to the next operation (WIP). The last operation (packing) puts quantity into **QC stock**, not FG. A final inspection lot (AQL) and a usage decision then post an accept quantity to **FG (unrestricted)**, a reject quantity to **blocked**, and a rework quantity back to a rework operation. Dispatch reads only FG unrestricted. This mirrors SAP's Q → unrestricted / blocked split.
- In-process holds (for example a failed OK sheet or first piece) should block the *next* operation's Start, not stock. This is the same pattern as the existing hold / Stock Complete gating in the repo.
- Customer complaints and returns: a return lot that does not post stock until a decision (SAP type 05 pattern), then rework, scrap, or return to FG, linked back to the job and its material batches.

### Gaps
- Dynamics 365 quality-order / quarantine-order documentation and SAP S/4HANA in-process inspection (inspection type 03) were not fetched in detail.

---

## (A3) Finished goods: count per shipper, pallet labels, traceability, partial dispatch, delivery challan / e-way bill (India)

### Takeaway
Under Indian GST, Rule 138 of the CGST Rules requires an e-way bill for any movement of goods with consignment value over ₹50,000. Inter-state movement to a job worker needs one whatever the value. Job-work and other non-sale movements travel on a Rule 55 delivery challan. The floor terminal pattern for FG is "report as finished → generate licence plate (pallet ID) → print label" (Dynamics 365). Traceability links output batches to the component batches consumed.

### Cited Findings
- [STANDARD] Under CGST Rule 138, every registered person who causes movement of goods of consignment value over ₹50,000 must furnish an e-way bill, even when the movement is not a supply. — [GST Council e-way bill doc](https://www.gstcouncil.gov.in/sites/default/files/2024-02/electronic-way-bill-050819.pdf); [Tally guide 2026](https://tallysolutions.com/gst/e-way-bill-under-gst)
- [STANDARD] Inter-state movement from principal to job worker requires an e-way bill whatever the value (third proviso to Rule 138(1)), generated by the principal or the registered job worker. — [TaxTMI](https://www.taxtmi.com/article/detailed?id=17002); [Tally: e-way bills for job work](https://awsstgpreprod.tallysolutions.com/business-guides/e-way-bills-generation-for-job-work-in-tallyprime-for-manufacturers/)
- [COMMON PRACTICE] For movement on a delivery challan (job work, branch transfer), the challan value is used for the threshold test. — [Busy: delivery challan vs tax invoice](https://busy.in/gst/e-way-bill-for-delivery-challan-vs-tax-invoice-which-document-should-you-use.md)
- [STANDARD] Rule 138(14) exempts movement up to 20 km to a weighbridge and back, if it carries a Rule 55 delivery challan. — [GoDigit: when e-way bill not required](https://www.godigit.com/gst/when-is-eway-bill-not-required)
- [COMMON PRACTICE] Intra-state thresholds vary by state; one table lists Bihar at ₹1,00,000 intra-state. The table is from 2025, so confirm current figures. — [Busy: state-wise thresholds](https://busy.in/gst/state-wise-threshold-limits-for-e-way-bills)
- [VENDOR-DOC] Dynamics 365 floor terminal, on report as finished: **Generate license plate** (new pallet ID from a number sequence), **Require existing license plate**, and **Print label** (licence-plate label via document routing). — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] Dynamics 365 "Tracked components" registers batch numbers of consumed materials against the batch of the finished product, and an item-tracing report follows them. Material consumption with batch numbers can also be registered on the terminal. — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)

### Inferences
- FG screen design: one record per shipper box or pallet, with ID, job, product, quantity per shipper, number of shippers, and loose quantity. A printed label carries job number, customer PO, product code / artwork version, quantity, batch/lot number, and pack date. Each FG batch links to its job, and through Material Issue to board, ink and foil batches, which gives backward traceability.
- Partial dispatch: dispatch lines pick FG pallets or shippers, so the balance stays against the order. The e-way bill is needed when invoice value is over ₹50,000. Job-work movements (for example lamination or foil sent outside) need a Rule 55 challan, plus an e-way bill when inter-state.

### Gaps
- No source was fetched for pallet-label standards (GS1 SSCC) or for pharma customers' shipper-label requirements.
- E-way bill Part-B and vehicle rules, and validity per distance, were not covered.

---

## (B1) Shop-floor terminal and supervisor screen patterns

### Takeaway
Both major vendors build the operator screen from a configurable shell around a **job list** and actions on the selected job. Microsoft: tabs, each with primary toolbar, secondary toolbar, main view (job list) and details view. SAP: a POD Designer layout of plugins (worklist, data collection, and so on), with templates per scenario. Sign-in uses badge or numpad, quantity entry uses a numpad, and the job is found by scanning its barcode. Desk screens follow Fiori's object page (header, then sections as tabs) and worklist floorplans. Touch targets for gloved use are usually given as about 15–20 mm, but those figures come from vendor blogs, not standards.

### Cited Findings
**Microsoft Dynamics 365 Production floor execution (PFE)**
- [VENDOR-DOC] Each tab has four parts: (1) primary toolbar, (2) secondary toolbar, (3) main view, (4) detailed view. The main view is one of the predefined job lists *Active jobs*, *All jobs*, *My jobs* or *My machine*. The details view is blank or *Job details*. Toolbar buttons are chosen and ordered per tab, and tabs are ordered per configuration. Different work cells get different configurations, for example one with a button for job instructions and one without. — [MS Learn: Design the PFE interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-tabs)
- [VENDOR-DOC] The configuration is tied to the **browser/device, not the user**, and is stored by a cookie ID. Records for devices inactive for 60 days are cleaned up. — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] Sign-in and crew options:
  - **Lock employee = No** signs the worker out after each registration, which suits shared terminals.
  - **Single worker** links the device user to one worker, with no badge.
  - **Use the actual time of registration**.
  - **Report quantity at clock-out** prompts for quantities on running jobs at clock-out.
  - **Clock in and out only** gives a time-clock-only device.
  - The Login tab can show a **numpad** for badge ID, and has a **Lock screen for sanitizing** with a 5–120 s countdown.
  — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] Finding jobs: **Enable search** lets workers find a job by job ID or order ID, typed on a keypad or **scanned from a barcode**. **Auto-open start dialog** and **Auto-open report progress dialog** open those dialogs straight after a scan. — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] The report-progress dialog can:
  - **Default remaining quantity**: pre-fill the remaining quantity.
  - **View materials**: show the job's materials.
  - **Enable adjust material**: adjust or add material lines.
  - Record batch / serial numbers.
  - Generate a licence plate and print a label.
  The numpad is the default for quantities (can be suppressed) and follows regional decimal settings (10.0.45). — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] Other features:
  - Indirect activities (cleaning, waiting) are added to the worker's active job list and stop automatically when the next job starts.
  - Multi-job progress in a list view.
  - Scrap reporting in list or detail view.
  - Colour themes, dark to light, set per device and overridable per worker.
  - An asset-management tab (for machine downtime / maintenance requests).
  - Secondary operations auto-completed with the primary.
  - Test results recorded on quality orders.
  — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [VENDOR-DOC] The terminal's registrations (start, report feedback, indirect activities, absence) drive order progress, cost, and the basis for pay. — [MS Learn: Configure PFE](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)

**SAP Digital Manufacturing — Production Operator Dashboard (POD)**
- [VENDOR-DOC] The POD is the operator screen for recording production work and viewing shop-floor data. It is built in POD Designer from **plugins**, in two kinds: execution plugins and view plugins. Plugins sit in layout containers, can be placed side by side, and are either single-instance or reusable. Standard plugins include an SFC (shop floor control) **worklist** and **data collection**. — [SAP Learning: Exploring the POD framework](https://learning.sap.com/courses/exploring-customization-in-sap-digital-manufacturing/exploring-the-pod-framework); [SAP Learning: Designing PODs](https://learning.sap.com/courses/exploring-customization-in-sap-digital-manufacturing/designing-production-operator-dashboards); [SAP blog: side-by-side plugins](https://blogs.sap.com/2023/11/29/side-by-side-pod-plugins-using-layout-containers-within-sap-digital-manufacturing/)
- [VENDOR-DOC] POD 2.0 templates:
  - **Blank**.
  - **Work Center POD**: one work centre, several operators at once, for example assembly + visual inspection + packing at one station.
  - **Operation Activity POD**: one operation, queued SFCs, several units processed together, for example a labelling work centre.
  - **Order POD**: ERP orders across several operations and work centres, with batch/lot handling and flexible material consumption.
  - **Electronic Batch Record POD**: regulated industries, with attached documents, role-based authorisation, version control, audit trail and e-signature.
  — [SAP Learning: Exploring POD templates](https://learning.sap.com/courses/exploring-customization-in-sap-digital-manufacturing/exploring-pod-templates)
- [VENDOR] Partners embed shift-handover ("shiftbook") plugins in the POD. — [SAP: Syntax Shiftbook](https://www.sap.com/products/scm/partners/syntax-systems-usa-lp-syntax-shiftbook-for-sap-digital-manufacturing.html)

**SAP Fiori floorplans (desk / supervisor screens)**
- [VENDOR-DOC] **Object page** shows, creates or edits one object:
  - A dynamic header holds key context and global actions. Avoid editable headers and put editable content in sections.
  - Header facets show key facts.
  - **Sections** form the navigation bar and can be shown as **tabs**, with subsections as tab content. Sections hold subsections, not controls.
  — [SAP Fiori: Object Page usage v1.148](https://www.sap.com/design-system/fiori-design-web/v1-148/page-types/floorplans/object-page/usage); [Fiori object page v1.96](https://experience.sap.com/fiori-design-web/v1-96/object-page)
- [VENDOR-DOC] **Worklist** is for *processing* a small set of items one by one. The **list report** is for finding and acting on items in a large dataset. The simplest worklist is a page with one table; tabs (for example by status) and a KPI are optional extensions. — [SAP Fiori: Worklist usage](https://www.sap.com/design-system/fiori-design-web/v1-71/page-types/floorplans/work-list/usage); [SAP Fiori: List report](https://www.sap.com/design-system/fiori-design-web/v1-84/page-types/floorplans/list-report-floorplan-sap-fiori-element/usage)

**Touch / HMI ergonomics**
- [COMMON PRACTICE, sources conflict] Gloved-touch target figures:
  - 44×44 px minimum for thin gloves and 60×60 px for heavy gloves, with 10–20 px gaps — [Industrial Monitor Direct: PanelView](https://industrialmonitordirect.com/blogs/knowledgebase/panelview-plus-7-hmi-design-best-practices-for-compactlogix)
  - 19 mm square with 12 mm spacing, attributed to ISO 9241-960 / MIL-STD-1472 — [Industrial Monitor Direct: touchscreen vs keyboard](https://industrialmonitordirect.com/blogs/knowledgebase/panel-pc-hmi-input-design-touchscreen-vs-rugged-keyboard)
  - 15 mm normal, 25 mm safety-critical, 12 mm data entry — [Industrial Monitor Direct: capacitive pointers](https://industrialmonitordirect.com/blogs/knowledgebase/capacitive-touch-screen-pointer-solutions-for-industrial-hmi)
  - Test with the real gloves — [TechBullion: gloved operation](https://techbullion.com/how-to-design-interfaces-for-gloved-operation/)
- [COMMON PRACTICE] An operator screen should answer three things: am I on target, is anything wrong, what do I do next. Views should be role-based, and navigation kept in the same place on every screen. — [iFactory: MES operator dashboard](https://ifactoryapp.com/blog/automotive-mes-operator-dashboard)

### Inferences
- Operator terminal mock (per machine / work centre):
  - Header: machine, shift, signed-in crew, clock.
  - **Active job card**: job no., product, operation, target / good / rejected sheets, progress bar, elapsed time, hold banner.
  - Primary toolbar: **Start / Pause (reason) / Report progress / Complete / Report scrap (defect code)**.
  - Secondary toolbar: materials, job card PDF / instructions, QC check (OK sheet, first piece), machine down.
  - Job queue below: next jobs for this machine, each with its material / plate / die ready flags.
  - Controls: barcode scan of the Job Card opens Start; numpad for quantities with remaining quantity pre-filled; ≥15–20 mm targets; dark theme option.
  This mirrors PFE's four-part tab and SAP's Work Center POD.
- Pause and down reasons should be a configurable reason master (setup, waiting material, waiting plate/die, waiting QC approval, breakdown, power, no operator). Indirect activities auto-stop when a job starts, as in PFE.
- Crew login: mirror PFE's "Lock employee" choice as a per-device setting. Shared terminal: sign out after each entry. Dedicated machine: crew stays signed in.
- Supervisor views:
  - (a) **Job board** by work centre: columns per machine, cards in queue order, colour by state (running, paused with reason, on hold, waiting QC, late).
  - (b) **Exceptions worklist** (Fiori worklist pattern), with tabs Holds / Waiting QC / Waiting material / Over-scrap / Late.
  - (c) **OEE / availability tiles** per machine. OEE is not sourced here.
- Desk object pages (Job, QC lot, Dispatch): header with status and key facts, then sections as tabs.

### Gaps
- No primary source was fetched for offline tolerance in PFE or SAP DM POD; neither page mentioned offline mode. Treat offline behaviour as an unresolved design choice.
- ISA-95 / MESA-11 function lists were not fetched, so they are not cited here.
- No primary vendor page for OEE or job-board / kanban supervisor screens (Dynamics 365 or SAP) was fetched.
- No converting-specific MES UX (for example EFI, Kiwiplan, CERM, Optimus) was researched.

---

## (B2) Screens a mid-size converting plant needs from release to dispatch, with tabs

### Takeaway
No source gives a canonical screen list for a converting plant. The list below is an inference built from the vendor patterns above (PFE tabs, POD templates, Fiori object page / worklist) and the QC flow in A2. Treat it as a design proposal, not a finding.

### Cited Findings
- [VENDOR-DOC] Floor screens split into per-device configurations of tabs with job lists (Active / All / My jobs / My machine). — [MS Learn: Design the PFE interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-tabs)
- [VENDOR-DOC] SAP scenarios: work-centre station, single operation, order across operations, electronic batch record for regulated (pharma) work. — [SAP Learning: POD templates](https://learning.sap.com/courses/exploring-customization-in-sap-digital-manufacturing/exploring-pod-templates)
- [VENDOR-DOC] Desk documents use the object page with section tabs; queues use the worklist. — [SAP Fiori: Object Page](https://www.sap.com/design-system/fiori-design-web/v1-148/page-types/floorplans/object-page/usage); [SAP Fiori: Worklist](https://www.sap.com/design-system/fiori-design-web/v1-71/page-types/floorplans/work-list/usage)

### Inferences (proposal, unverified)
1. **Jobs on Floor / Job Board** (supervisor). Tabs: By machine (board), Running, Paused / Down, On hold, Waiting QC, Late.
2. **Machine Terminal** (operator, one per work centre). Tabs: My machine (active job + queue), Report (good / reject / hold), Materials, QC checks, Instructions (job card, artwork, die drawing), Down / Indirect.
3. **Job page** (object page). Header: status, customer, due date, sheets planned / good. Tabs: Operations (route with progress per operation), Production entries, Materials (issued / consumed / returned, batches), QC (OK sheet, first piece, patrol checks, final lot), Holds and events, Output (FG shippers / pallets), Cost.
4. **QC Approval queue** (worklist). Tabs: OK sheets, First piece, Patrol due, Final inspection, Holds to decide.
5. **QC Inspection lot page.** Header: lot quantity, AQL level, sample size, Ac/Re. Tabs: Characteristics / results, Defects (code × count × severity), Usage decision (accept / reject / rework split), Attachments (photos, CoA), History.
6. **Rework / Scrap register.** Tabs: Open rework, Scrap by reason, By machine.
7. **Finished Goods / Packing.** Tabs: To pack, Shippers and pallets (labels), QC stock, FG stock, Blocked.
8. **Dispatch** (object page per dispatch). Tabs: Lines (pallets picked against the order, balance), Documents (invoice / delivery challan, e-way bill no.), Vehicle and transporter, CoA / CoC, Proof of delivery.
9. **Customer complaints / returns.** Tabs: Complaint, Investigation (trace to job, batches, machine, crew), Return receipt (non-stock lot), Decision, CAPA.
10. **Settings:** defect codes (with severity), pause / down reasons, inspection plans per operation, AQL tables, terminal configurations per device.

### Gaps
- No public example of a folding-carton MIS/MES screen set (for example Kiwiplan, CERM, EFI Radius / PrintStream, Optimus) was found to check this list against.
