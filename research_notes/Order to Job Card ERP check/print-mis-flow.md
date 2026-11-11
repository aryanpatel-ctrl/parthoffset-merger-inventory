# How leading print / packaging MIS run Order to scheduled Job

Research date: 2026-11-09. Purpose: compare our flow (Customer PO and Order, SOB, ArtWork, Job Sheet, Gang Job, Job Card, Job Card Scheduling) with the print-specific MIS/ERP used by offset and folding-carton plants.

How to read this:
- **[Doc]** means vendor user documentation or a technical product sheet. It is the strongest evidence.
- **[Mkt]** means a vendor marketing page, brochure or press release. Treat it as a claim.
- **[Press]** means trade press. These pieces often quote vendors.
- Gaps are stated. Some things could not be confirmed from public material:
  - ePS Radius and Pace documentation sits behind customer logins.
  - Tharstern publishes little detail.
  - Kiwiplan detail is mostly marketing.

---

## 0. Systems covered and what each is

| System | What it is | Best public evidence |
|---|---|---|
| ePS (ex-EFI) **Radius** | Packaging ERP (folding carton, labels, flexibles). Covers estimate to cash, MRP, tooling, scheduling via PrintFlow, shop floor via Auto-Count. | [Mkt] https://epssw.com/industries/folding-carton ; [Press] A&R Carton case study https://go.efi.com/rs/559-INV-406/images/eps_cs_packaging_suite_ar_carton_en.pdf |
| ePS **Pace** | Mid-market commercial print MIS. Gang imposition through **Metrix**. | [Press] https://www.labelsandlabeling.com/news/workflow-and-inspection/efi-acquires-metrix-software |
| ePS **Metrix** | Database-driven, cost-based layout, ganging and imposition engine. Exports JDF. | [Mkt] https://go.efi.com/rs/559-INV-406/images/eps_br_metrix_en.pdf |
| ePS **PrintFlow 4D** | Rules-based dynamic (TOC) scheduler. | [Mkt] https://go.efi.com/rs/559-INV-406/images/eps_br_printflow_en.pdf |
| **PrintVis** | Print MIS built inside Microsoft Dynamics 365 Business Central. | [Doc] https://learn.printvis.com (legacy docs) |
| **Tharstern** (now ePS Tharstern) | UK MIS. Acquired by ePS in March 2023. | [Mkt] https://printepssw.com/tharstern-print-mis ; [Press] https://www.labelsandlabeling.com/news/ma/eproductivity-software-acquires-tharstern-group |
| **CERM** | MIS for labels, with releases for folding carton and corrugated. Its technology was the basis of Heidelberg Prinect Business Manager. | [Mkt] https://www.cerm.net/cerm-mis-for-folding-carton ; https://www.cerm.net/blog/taking-guesswork-out-impositioning |
| **Kiwiplan** (Advantive) | Corrugated ERP/MES. ESP covers sales, estimating and orders. Also scheduling and tooling. | [Mkt] https://www.advantive.com/products/kiwiplan/ |
| **Optimus dash Packaging** | UK MIS (Koenig & Bauer) with a folding-carton module. | [Press] https://printbusiness.co.uk/optimus-expands-dash-to-cover-packaging/ |
| **HiFlow** | New (2026) AI estimating and ERP for converters, with a die library. | [Press] https://www.packagingstrategies.com/articles/106336-hiflow-solutions-launches-estimating-software-for-packaging-converters |
| **Esko** WebCenter, Share & Approve, Automation Engine, Phoenix, ArtiosCAD | Artwork approval, specifications, prepress automation, gang imposition, die design. | [Doc] docs.esko.com and docs.tilialabs.com (Phoenix) |
| **Heidelberg Prinect** | Business Manager (MIS), Production/Prepress Manager, Scheduler, Signa Station Packaging Pro, Package Designer, Data Terminal / Data Capture. All on JDF/JMF. | [Doc] Product information "Prinect Verpackungsworkflow" (2016, German) https://www.heidelberg.com/global/media/de/global_media/products___prinect/prinect_2017/PI_2017_Packaging_workflow_EN.pdf ; Prinect 2019 suite https://www.heidelberg.com/id/media/local_media/news_and_events/promo_pdf/2018_2/prinect-software-suite-2019.pdf |
| MultiPress (Dataline) | Benelux MIS with a documented "combination order" (gang run) cost split. | [Mkt] https://dataline.eu/en/multipress/end-end-process-optimisation/gang-run |
| printIQ | Cloud MIS with a gang module (parent and sub jobs). | [Mkt] https://printiq.com/modules/gang-module/ |
| Avanti Slingshot | Commercial MIS. JDF certified. Finite-capacity board. | [Mkt] https://avantisystems.com/avanti-slingshot-print-mis |

---

## 1. Enquiry / estimate / quote to order  [our: Customer PO and Order]

### (a) What leading MIS do

**PrintVis**
- **Request and Case.** Every enquiry is a **Case** in system status *Request*. Pricing moves it to *Quote*, which gets a quote number. Customer acceptance moves it to *Order*, which gets an order number and an Order DateTime.
- **Production Order status.** There is a separate *Production Order* status: "a separate version used for planner changes after order confirmation, so the confirmed order version stays unchanged".
- **Jobs and sheets.** A Case holds Jobs. Each Job holds sheets / job items. Each item has a sheet type and a *List of Units*, meaning the press.
- **Estimating.** The Estimating window starts with the first three **calculation units** from the chosen press, and the estimator adds the rest (for example prepress time). Calculation units are "definitions of production processes linked to cost center operations and items". Prices are built from those calculation lines.
- **Versions.** Price breaks and alternatives are **versions** of a job. *Copy Alternatives* creates several versions at once, each with its own quantity, pages and colours front/back.
- Sources:
  - https://learn.printvis.com/Legacy/Estimation/Estimate
  - https://learn.printvis.com/Legacy/Workflow/StatusCodes/

**PrintVis repeat jobs**
- *Copy to…* and *Copy from…* make a 1:1 copy of a case or job, filtered by customer by default.
- **Recalculation is explicit.** The copy does not refresh master data or rates ("a recalculation is needed").
- *Lookup on Copy* on a calculation unit drops it and re-inserts it from current setup, so current speeds and prices apply.
- *Copy Protected Cases* blocks copying from jobs flagged as bad templates (unprofitable jobs, special setups).
- Source: https://learn.printvis.com/Pages/pvscasecopy/

**Heidelberg Prinect**
- **Gang run at quote time.** "Prinect Business already identifies the appropriate gang run in the quotation phase in combination with the Prinect production workflow" [Mkt].
  - Source: https://www.heidelberg.com/us/en/software/workflow/prinect_business_1/prinect_business.jsp
- **CAD-driven estimating** [Doc].
  - Package Designer or Signa Station Packaging Pro returns exact values to the MIS: the unfolded 1-up size, the glued 1-up size, box outer dimensions, sheet size including die margin, number of ups, die margin, waste % of sheet, and total crease and cut rule length.
  - With these, the estimate uses real die geometry, not typed guesses.
  - Source: the Prinect packaging workflow PI, section 3.
- **Repeat orders** [Doc].
  - "Up to 80% of jobs are repeat orders" at some carton printers.
  - Prinect copies the first order "with all process information in the JDF, whether 2 weeks or 2 years ago".
  - At estimate time the estimator can look at the first order's actual data.
  - Source: same PI, section 10.

**ePS Radius / iQuote**
- Standard **ECMA carton outline library** for fast estimating.
- "Master estimate logic".
- Gang-run optimisation is claimed [Mkt].
- Kiwiplan ESP "determines achievable due dates" based on plant availability [Mkt].
- Sources:
  - https://epssw.com/industries/folding-carton
  - https://www.advantive.com/products/kiwiplan/

**Avanti Slingshot**
- Accepted estimates become a sales order and job ticket carrying JDF data.
- "If the estimate is not accurate and complete, neither is the job plan" [Mkt].
- Source: https://avantisystems.com/avanti-slingshot-print-mis

**Optimus dash Packaging**
- Die-knife database (knife size, shapes on knife, board).
- Product database with shape options.
- Cost breakdown is shown live while quoting [Press].

**HiFlow Quote (2026)**
- AI pulls dimensions, substrate, colours, quantities and finishes from emailed / PDF RFQs.
- Has a die library [Press].

### (b) Robustness controls seen
- **One record from enquiry to order.** The status changes; it is not a new record each time. A case cannot go back from Order to Quote (PrintVis).
- **Status-gated editing.** Request and Quote versions lock once the case becomes an Order (PrintVis *Version Management* tab). Planner changes go to a separate Production Order version.
- **Quote rejection reason.** PrintVis has a "Check Reason for Rejection" requirement on Quote Rejected (used for CRM lost-opportunity reporting).
- **User limits by status code.** Users can be restricted so some cannot create orders or quotes.
- **Repeat order.** Copy the previous job, then force a recalculation at today's rates. Optionally block copying from flagged jobs.
- **Die-driven sheet/ups data** comes from CAD/imposition, not manual entry (Prinect, CERM + ArtiosCAD, Phoenix).
- Credit checks and delivery promise are standard in the Radius / Kiwiplan / PrintVis ERP layer.
  - PrintVis uses Business Central customer credit limits.
  - No print-specific detail was found publicly.

---

## 2. Job specification  [our: SOB]

### (a) What leading MIS do
- **Spec lives on the job item, linked to standard products.**
  - PrintVis: each sheet / job item has format, colours front/back, paper and units.
  - *Working with templates* and *List of Components* expand a template into job items (including PartSheet layout).
  - Source: https://learn.printvis.com/Legacy/Estimation/Combinedsheets/
- **Product (article) master separate from the order.**
  - Prinect says packaging printers need it because there are "many regular customers with various products (articles), production orders and many repeat orders that need to access the same data" [Doc, PI section 3].
  - The structural **contour** (1-up cut / crease) "can be used for several articles".
  - The **sheet layout** is managed as a *tool set* (Werkzeugsatz) "so it can be uniquely assigned to the tools". A tool set can contain several contours and serve several articles.
- **Per-article spec and finishing.**
  - CERM folding carton "tracks versioning, coatings, and specialty finishes" and "multi-part packaging modules" [Mkt].
  - Source: https://www.cerm.net/cerm-mis-for-folding-carton
- **Spec in WebCenter.**
  - Esko WebCenter projects carry **attributes** that come from a project template and the customer company.
  - Automation Engine maps job parameters (Order ID, SubOrder ID, custom parameters) to WebCenter project attributes.
  - Source: https://docs.esko.com/docs/en-us/automationengine/22.11/userguide/pdf/ae_AEINTegrationWCR.pdf

### (b) Controls
- Spec edits are locked by status, and post-confirmation changes go into a separate version (PrintVis Editable flag and Production Order version).
- Structural data (contour, tool set) is shared by reference. It is not copied per order, so a die change shows on every article that uses it (Prinect).
- WebCenter audit trail records **attribute changes**.
  - Source: https://docs.esko.com/docs/en-us/webcenter/23.07/whatsnew/WhatsNew_WebCenter_2307.pdf
- PrintVis shows a warning when the job quantity changes ("a message prompts you to verify the plate change quantities"). This is a re-validation prompt after a spec change.

---

## 3. Artwork / proof approval  [our: ArtWork]

### (a) What leading systems do (Esko is the reference)

**Esko WebCenter / Share & Approve (S&A)** [Doc]
- Source: https://docs.esko.com/docs/en-us/automationengine/24.03/userguide/pdf/ae_AEINTegrationSnA.pdf
- **Versions.** Uploading the same file again creates a **new version**. "When you upload a new version of a file while its approval cycle is still ongoing, then the first cycle will be stopped immediately and a new one will be started."
- **Two kinds of approver.**
  - Registered users sign in and get the *Approver* role.
  - Unregistered e-mail recipients get a **temporary "unguessable" link** that opens only that file in the viewer, with the *Reviewer* role. This is the link-expiry pattern.
- **Approval Master** can **force approve / force reject** a cycle.
- **Due Date.** If the cycle is still open at the due date, S&A sends an overdue notification and shows the date in red.
- **End states** are routed separately: Approved, Approved with Condition, Force Approved, Force Approved with Condition, Rejected, Force Rejected. Each has its own output pin. The comments JSON travels with the file.
- **Two important warnings in the docs.**
  - "Make sure that the local files for which you started an approval cycle are not changed during that approval cycle."
  - "An approval cycle that ends in rejecting the file has no further influence in Automation Engine. You could for example still output or expose that file."
  - So **blocking production is the job of the workflow / MIS**. The proofing tool does not do it.
- **Version tracking.** "Automation Engine does not keep track of versions of files. WebCenter does." WebCenter is the central store of approved prepress data (AE-WebCenter guide).
- **Rejection rules.** Hotfix notes show configurable rules such as "no rejection without annotations". Project Manager and Approval Master can force-reject.
  - Source: https://mysoftware.esko.com/Hotfixes/Details/202311060/23.11
- **Compare.** S&A 23.11 added an HSV compare mode that highlights differences between versions.
  - Source: https://site.esko.com/en/company/blog/23-11-release-notes

**WebCenter for pharma (WebCenter Go Life Sciences)** [Mkt]
- Source: https://www.esko.com/products/webcenter-go/life-sciences ; https://www.esko.com/en/blog/ensure-total-21-cfr-compliance
- e-signatures carry the printed name, date and time. They are "permanently linked to the record". They are unique to one person, with two components (ID and password).
- Unique logins only, role-based access, inactivity time-out.
- Audit trail "including user details, timestamps, and all transitions".
- Gates: "no step can be skipped or reordered".
- Pixel-by-pixel graphics compare. Character-level text compare (including QRD templates and SPL).
- Spell check in 44 languages with medical dictionaries.
- Barcode/QR grading to ANSI/ISO/CEN.
- Esko says audit trails must be kept as long as the records, and someone must review them by SOP.

**Heidelberg Prinect**
- Prepress Manager covers "data acceptance, checks [preflight], preparation, impositioning, proofing, the approval cycle and platesetting".
- Prinect Portal has *Web Approval*, which offers double-page view, a local printout with comments, and approval of versioned jobs [Doc 2019 suite].
- Prinect Scheduler checkpoints can be tied to milestones "such as incoming PDF data or customer acceptance".

**Tharstern**
- Lists "automated artwork pre-flighting", proofing integrations and a web portal [Mkt].
- Source: https://printepssw.com/tharstern-print-mis

### (b) Controls
- **New version restarts approval.** An approval belongs to one exact file version; a new upload ends the open cycle (S&A).
- **Hold the approved file fixed.** Esko tells you not to change the file during a cycle; WebCenter keeps the versions.
  - No vendor page we found states SHA checksums. Esko pins approval by version node in WebCenter / Esko Cloud, and writes an Esko Cloud link into the PDF metadata.
  - Note that adding that link changes the file modification date. So if *we* hash, hash the exact bytes that were approved and that go to platemaking.
- **Explicit forced decisions** (force approve / reject) by a named Approval Master, kept apart from normal approval.
- **Conditional approval is its own state.** "Approved with Condition" is not the same as Approved.
- **Due dates with overdue alerts.** Temporary links for external reviewers.
- **The production gate lives outside the proofing tool.** The MIS / workflow must refuse plate output when the state is not Approved. Esko is explicit that a rejected file can still be output.
- **Pharma:** e-signature with meaning, name and time; no shared logins; audit trail kept as long as the records.

---

## 4. Job planning  [our: Job Sheet]

### (a) What leading systems do

**Sheet / ups / waste from geometry**
- Prinect Package Designer / Signa Station Packaging Pro "compare different sheet formats depending on the printer's machine park (absolute and percentage waste, run length etc.) and calculate the optimal paper format to minimise cost" [Doc PI 5.7].
- The sheet layout is made "at the latest when the production order exists, to order the cutting dies".

**Metrix (ePS)**
- A **Plant database** of presses, finishing equipment, stocks, folds and standards, plus resource costs.
- Metrix "automatically and dynamically determines how many press sheets you need, the optimum layout for each press sheet, and the most cost-effective printing method, press, and sheet size".
- Exports JDF imposition and JDF/CIP3 cutting and folding data [Mkt brochure].

**Phoenix (Esko / Tilia)** [Doc]
- Products carry: stock, grain (Horizontal / Vertical / Consistent / None), allowed rotation, die (rectangle / irregular / CAD), front and back ink lists, and **bundle size** (run lengths in multiples).
- **Color Analysis** (Fast or Raster) computes **ink coverage automatically** from the artwork.
- Source: https://docs.tilialabs.com/phoenix/userguide/products/

**PrintVis**
- Calculates impressions from ups and quantity.
- **Plate changes** per job item. Front and back changes per line are "considered in the plate calculation", and the line quantities must sum to the item quantity.
- Residual sheets handle odd page counts.
- Sources:
  - https://learn.printvis.com/Legacy/Estimation/Plates/
  - https://learn.printvis.com/Legacy/Estimation/ResidualSheets/

**Ink presetting from the imposed PDF**
- Prinect computes ink-zone presets from the separations (CIP3/PPF style) "so that ink zones can be set faster".
- The colour bar is ink-zone based [Doc PI section 7].

**Plate reuse**
- Prinect 2019 adds "Define Plate Re-use…" plus PDF Compare to check "to what extent the selected plates differ and why they possibly cannot be re-used".
- Plate Pilot makes sure "offset printing plates are available in the required quantity and sequence" for the Scheduler.
- A "Plate Remake" widget lets the press request a re-image [Doc 2019 suite].

### (b) Controls
- Sheet, ups and waste come from the die layout file, not typed numbers (Prinect, CERM + ArtiosCAD, Phoenix, Metrix).
- Sheet size must exist in the stock / press master. Phoenix CSV import requires stock that "must match a stock in the Stock Library".
- Changing the quantity triggers a re-check of plate-change split (PrintVis).
- Plate reuse is decided with a PDF compare, not assumed (Prinect).

---

## 5. Ganging  [our: Gang Job]

### (a) What leading systems do

**Optimiser inputs per product (Phoenix)** [Doc]
- Source: https://docs.tilialabs.com/phoenix/userguide/products/ ; https://docs.tilialabs.com/phoenix/userguide/impositionai/
- **Quantity** = ordered quantity.
- **Min Overruns %**: default 0%. It "can be negative", which allows unders.
- **Max Overruns %**: default 100%. It caps overs during ganging.
- **Priority**: 1 is highest.
- **Group**: products with the same group are imposed on the same layouts.
- **Due Date**: layouts are organised by due date.
- Per product the result shows **Placed** (ups on the layout), **Total** (produced), **Overrun** and **Overrun %** (total / quantity).
- **Sheet-fill modes**
  - *Balanced* uses "the best ratios of products to avoid making too many products above the order quantities".
  - *Max* fills up to the max overrun.
  - *Min* places only the minimum.
- **Spanning.** By default "each product is on only one layout". Enabling span lets a product go across several layouts, which is cheaper to print but adds post-press / shipping overhead.
- Plan searches for the "most cost effective layouts". Ties are broken by fewer sheet turns.
- **Die cost.** Phoenix 24.03 costs a new die once and reuses it across layouts. Earlier versions wrongly added the die cost to every layout. Dies can be ganged (small dies on a larger sheet).
  - Source: https://docs.esko.com/docs/en-us/phoenix/24.03/whatsnew/Whatsnew_Phoenix_24_03.pdf

**CERM + Phoenix** [Mkt]
- Used in **estimating** (nest shapes for paper sizes, operator picks a strategy: least waste, lowest time, lowest cost, fewest sheets).
- Used in **job management** ("products are ganged based on an existing die cut tool layout", or new nested impositions are proposed).
- The output is stored in CERM and used for platemaking.
- Source: https://www.cerm.net/blog/taking-guesswork-out-impositioning

**CERM + ArtiosCAD** [Mkt]
- The chosen layout "is the basis for the creation of carton die tooling in the CERM MIS".
- Tooling IDs sync with ArtiosCAD.
- Output files go into a tooling folder structure.
- The same tooling drives automatic artwork placement into die stations in step-and-repeat.
- Source: https://cerm.net/partnerintegrations/packagingtooling/esko

**How the MIS records a gang**
- **MultiPress.** A *combination order* holds *sub-orders* (partial orders). The combination is planned and produced as a whole; each sub-order keeps its own finishing and delivery data. Only orders with the same parameters (substrate, colour set) combine.
  - **Cost split:** "The cost of the sheet is then divided among the sub-orders according to the chosen layout". All combination costs are re-allocated pro rata, so post-calculation is right.
  - Workflower splits the combined price "based on a surface area ratio" [Mkt].
  - Source: https://dataline.eu/en/multipress/end-end-process-optimisation/gang-run ; https://dataline.eu/en/multipress-workflower
- **printIQ.** A **parent job** with **sub jobs**. Gang operations run from printing through cutting (plus shared embellishments). Sub jobs "automatically revert to a standard job once ganged operations are completed". Phoenix / Impostrip results are imported to build the gang automatically [Mkt].
  - Source: https://printiq.com/modules/gang-module/
- **PrintVis.** *Versions / Product Parts* plus **Combined Sheets**.
  - Each part (name and quantity) gets ups on each sheet.
  - The goal is "Ups remaining = 0 so the sheet isn't overbooked".
  - PrintVis "will automatically calculate the needed plate changes for each sheet".
  - Parts can be marked "From Stock" with a finished-good item number, so overs go to stock.
  - Source: https://learn.printvis.com/Legacy/Estimation/Version/
- **Heidelberg.** Gang forms (Sammelformen), "several articles of one customer on one sheet", are a key packaging need. "But in the folder-gluer they must again be run one article at a time" (sortenrein) [Doc PI section 3].
  - Signa Station gives an evaluated gang job a **ProductCode** "depending on the evaluation of the gang sheet", so the job can be processed further automatically [Doc 2019].
  - New variables per gang part include `$[GangPartOneUpCount]` and `$[CopiesOfGangPartOneUp]`.
- **Esko Automation Engine (gang run).** If not all copies fit an efficient layout, the server outputs the quantity that fits and **leaves the rest in the queue** ("10 ordered, 8 fit → 2 stay in the substrate queue").
  - Per one-up it tracks **Quantity, Remaining Quantity, Placed Quantity, Resulting Quantity**.
  - It reports back to the MIS in XML for production status and post-calculation (material use / waste).
  - The MIS can also ask for layouts "for estimation purpose only".
  - Source: https://docs.esko.com/docs/en-us/automationengine/21.11/userguide/pdf/ae_GangRunPrinting.pdf

**Pharma / FMCG caution** [Press]
- Regulated products may not be ganged.
- InSoft Imp has a "No-Mix Ganging" feature.
- Mixing and sorting errors are the main reason shops avoid ganging. Barcodes on the sheet help sorting.
- Source: https://www.piworld.com/article/how-smart-job-ganging-cuts-costs-and-reduces-waste

### (b) Controls
- **Per-product overrun window.** Each product has a min and max overrun %, so overs and unders are bounded. Planned produced quantity and overrun % are stored per product (Phoenix).
- **Only compatible products combine.** Same substrate and colour set (MultiPress), or the same Group (Phoenix).
- **Gang cost split by layout.** Sheet cost goes to each product by its share of the layout: ups or area. MultiPress re-allocates all costs pro rata.
- **Die cost counted once** even when one die is used across layouts (Phoenix 24.03 fix). Reusing an existing die layout is preferred (CERM job management).
- **Children keep their own identity.** Sub-orders keep their own finishing and delivery and revert to normal jobs after the shared operations (MultiPress, printIQ). Folder-gluing runs one article at a time (Prinect).
- **Unplaced remainder stays open** as a remaining quantity. It is not silently dropped (AE gang run).
- **"No-mix" rule** for products that must not share a sheet (pharma).
- **When one product changes** (artwork, quantity), no vendor page we found documents it in detail. Based on the above, the pattern is:
  - Re-run the optimisation.
  - The new artwork version restarts approval for that product (S&A rule), which in turn holds the shared plate.
  - PrintVis re-checks plate-change quantities when quantity changes.

---

## 6. Job ticket and scheduling  [our: Job Card and Job Card Scheduling]

### (a) What leading systems do

**Job ticket**
- PrintVis has *Job Ticket Setup* and *Job Ticket and Estimate Reports*. The job ticket dataset is built from the job: sheets, units, materials.
- The Labels & Labeling MIS primer describes the **job bag**: works instructions, printing information and outwork requirements.
  - Source: https://labelsandlabeling.com/europe/label-academy/article/order-processing-and-job-management
- Prinect: the **JDF** is the central electronic job ticket.
  - The MIS sends the job in JDF. JMF status comes back from each step, so "an exact post-calculation in the MIS is possible".
  - Prinect needs "just a single central JDF/JMF interface to each MIS" regardless of machine count.
  - Integration depth varies; for example, not every MIS sends StrippingParams or reads JMF.
  - Sources: PI section 3 ; https://packagingimpressions.com/article/mis-digital-printing-drive-prinect-workflow-integration-25021736/3
- Package Designer sends **folder-gluer presets** (box type and dimensions) by JDF to the Data Terminal [Doc PI 5.7].

**Scheduling**
- **PrintVis.**
  - **Planning units** are "generated by the system once a job reaches a status that allows scheduling". Each is tied to a Capacity (machine).
  - Tools: Planning Board, Production Plan, Auto Scheduling, Capacity Calendar (shifts, overtime), Capacity Statistics.
  - The case status **auto-advances** when the planning units for a step are complete. Example: PRESSPRINT after the prior lines finish.
  - PrintVis 26 adds job-level planning options *Can Be Planned / Milestones Only / Wait*, with defaults per product group [Press].
  - Sources:
    - https://learn.printvis.com/Legacy/Planning/ProductionPlan/
    - https://learn.printvis.com/Legacy/Planning/NextStatus
    - https://whattheythink.com/news/126584-raising-bar-print-business-management-powerful-new-features-enhancements-printvis-26/
- **Prinect Scheduler.**
  - An electronic planning board.
  - Groups jobs "by colours, tools [dies] and box types" to cut makeready [Doc PI].
  - Checkpoints tie milestones ("incoming PDF data or customer acceptance") to the board.
  - Every milestone can carry a due date (2019).
  - Plate Pilot sequences plates to the schedule.
  - "Application & Approval" can run automatically [Doc 2019].
  - Source: https://www.heidelberg.com/global/en/about_heidelberg/press_relations/press_release/press_release_details/press_release_147008.jsp
- **PrintFlow 4D (ePS).**
  - Rules-based, TOC ("Theory of Global Optimization").
  - Considers **employee availability, tooling availability, scheduling constraints, job requirements, machine capabilities, material availability**.
  - Auto-calculates production-stage due dates. Manual overrides, **freezing** and grouping. What-if scenarios. Splitting long runs across machines.
  - Paired with Auto-Count 4D for real-time shop floor data [Mkt brochure].
  - An older EFI release says the schedule "will take into account critical dates for steps such as proof approval, paper delivery" and warns if a date is missed.
  - Source: https://whattheythink.com/news/23391-efi-previews-next-version-industry-leading-scheduling/
- **Kiwiplan (corrugated).** "Every 15 minutes, the schedule is adjusted automatically for hot order inserts, board and tooling availability, setup savings opportunities" [Mkt].
- **Avanti.** Two modes: digital FIFO with priority, and a finite-capacity board [Mkt].

**Shop floor data collection**
- Prinect Data Terminal (start/stop and counters), now the Data Capture app.
- ePS Auto-Count 4D.
- Tharstern: tablets and barcode scanners [Mkt].
- JMF counts and times flow back for post-calculation (Prinect).

### (b) Controls
- **Scheduling needs the right status.** Schedulable rows exist only once the job reaches a scheduling-allowed status (PrintVis).
- **Readiness is shown on the board, not kept in someone's head.** Prinect checkpoints and milestones (PDF in, customer approval), PrintVis milestones, PrintFlow critical dates (proof approval, paper delivery) and Kiwiplan tooling / board availability are all visible on the board.
- **Freeze** the near-term schedule so automation doesn't reshuffle what is already set up (PrintFlow).
- **Status moves from completion data** (PrintVis auto status; JMF in Prinect), not manual ticking.
- **Plates sequenced to the schedule** (Plate Pilot).

---

## 7. Robustness controls across the flow

### Status model
- PrintVis system statuses are Request → Quote → Order → Production Order. User sub-statuses cover prepress, print, finishing, shipping, job costing, invoicing and archive.
- Each status can be read-only (*Editable*), can check completeness before changing, can name a responsibility area, and can be limited to certain users.
- A case cannot go back from Order to Quote.
- An end-of-production status completes the planning units.
- Source: https://learn.printvis.com/Legacy/Workflow/StatusCodes/

### Change after confirmation
- PrintVis keeps the confirmed **Order** version and lets planners work in a **Production Order** version, so order vs production change is visible.
- No public Pace or Radius change-order documentation was found.

### Material allocation and double ordering
- **PrintVis "Item Reservations"** reserve paper against a specific production order and suggest similar paper when stock is short [Press].
  - Source: https://whattheythink.com/news/111869-paper-reservations-make-most-your-inventory
- PrintVis creates Business Central reservations either manually (stock on hand) or when purchase lines are received.
- PrintVis adds job **Material Requirements** to the BC requisition worksheet *Calculate Plan*, so purchasing nets job demand against stock and open orders.
- Each job-costing entry links to its Item Ledger Entry, so actual cost flows into the job.
- Source: https://printvis.github.io/documentation/Legacy/General/BCPV-Items
- Esko AE gang run can **keep track of substrate stock** and refuses layouts for sizes that are out of stock. The MIS updates available quantity by XML.
- Prinect: board has long lead times, so large stocks must be managed [Doc PI section 3].

### Tooling (dies, plates)
- Prinect: "cutting dies etc. can be used for several orders and must therefore be managed **independently of orders**" [Doc PI section 3].
  - Contour and tool set are shared by reference.
  - Plate reuse is checked with PDF compare.
- Radius: "extensive tool library with integrated check-out controls" [Mkt / softwareconnect].
- CERM: the tooling record is created from the chosen layout, with its ID synced to CAD.
- Optimus: die-knife database.
- HiFlow: die library.
- Kiwiplan: tooling management, and tooling availability as a scheduling constraint.

### Traceability
- Prinect: food and pharma require packaging production data (which materials were used, etc.) kept **2–5 years** [Doc PI section 3].
- CERM claims "full traceability". iQuote claims "pharma-grade traceability" [Mkt].

### Audit and e-signature
- WebCenter audit trail covers attribute changes, versions, approvals, rejections and overrides.
- Part 11 controls as in Stage 3.

### Call-offs
- Prinect: "packaging is often ordered as an annual quantity but called off in sub-orders". Call-off quantities are optimised for transport cost [Doc PI section 3].

---

## 8. What print MIS have that a generic ERP (SAP / D365 / BC alone) lacks

Main sources: Prinect PI section 3; A&R Carton case study ("General manufacturing ERP systems were quickly ruled out ... due to the specialist nature of the business"); PrintVis docs.

1. **Estimating engine based on presses and sheets.**
   - Calculation units per press, makeready and run speeds, sheet size / ups / waste, plate count and plate changes, ink coverage.
   - Price breaks as versions.
   - Generic ERP has routings and standard cost, but no estimating from sheet geometry.
2. **CAD / imposition integration.**
   - The die layout gives ups, sheet size, waste % and rule lengths back to the MIS (Prinect Package Designer, ArtiosCAD, Phoenix, Metrix).
3. **Gang / combination job objects.**
   - A parent with child jobs (combination order and sub-orders).
   - Overrun window per product.
   - Sheet-cost split by layout share.
   - Children revert after shared operations.
4. **Artwork approval tied to the job.**
   - File versions, approval cycles, forced decisions, conditional approval, temporary reviewer links, and blocking plate output.
5. **Tooling masters independent of orders.**
   - Dies (contour / tool set), plates with reuse checks, check-in / check-out.
6. **Repeat order cloning.**
   - Clone with all process data (JDF), recalculate at current rates, and a protected-case flag.
7. **JDF / JMF links to prepress, CtP, press and folder-gluer.**
   - Presets (ink zones, gluer box type) go out; counts and times come back for post-calculation.
8. **Print-aware finite scheduling.**
   - Group by colours, dies and box types to cut makeready.
   - Prerequisite checkpoints (PDF in, proof approved, plates, board, tooling).
   - Plate sequencing.
9. **Packaging logistics.**
   - Annual blanket order with call-offs.
   - Article master with many repeat orders.
   - Batch traceability for pharma / food.

Note: PrintVis exists because BC lacked 1–8. It adds Case / Job / Version / calculation-unit / planning-unit objects on top of BC items, reservations and requisition worksheet. SAP partners mostly add variant configuration / CPQ for cartons (for example Aicomp VCPowerPack, a claim from https://www.mynewsdesk.com/de/aicomp/pressreleases/sap-variant-configuration-in-the-packaging-industry-how-intelligent-add-on-solutions-master-product-complexity-3405897). We found no SAP-native gang or imposition estimating.

---

## 9. Gaps and caveats
- **Radius / Pace / Tharstern.** No public user docs. Gang-job, change-order and tooling checkout behaviour comes only from marketing and reviews.
  - A 2020 Capterra review said Metrix–Pace integration was weaker than expected: https://www.capterra.com/p/186273/EFI-Mextrix-Imposition-and-Layout-Software/reviews/
- **Heidelberg Prinect packaging PI.** It is from 2016 (German). The 2019 suite document is the newest detailed source. Module names may have changed.
- **PrintVis docs** are marked "Legacy". The milestones page returned 404.
- **No vendor stated SHA / checksum locking** of the approved PDF. Version-node pinning in WebCenter is the documented mechanism.
