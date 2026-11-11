# How print and packaging MIS/MES run production on the shop floor after release (EFI Pace/Auto-Count, Tharstern/ePS, Optimus dash, CERM, Kiwiplan, Heidelberg Prinect, Esko)

Note on source quality: the most detailed primary source I could get was the **Heidelberg Prinect Data Terminal User's Guide (Version 2019)**, downloaded and read in full text. It is a little older than the 2022–2026 window, but Data Terminal is still a current Prinect product. Most other vendor pages (ePS Auto-Count 4D, Kiwiplan, Optimus, CERM) are marketing pages with little operational detail. Several fetches failed: the EFI Pace web-help page on activity codes (connection refused), the Pace Job Costing PDF on docplayer (DNS failure), the Labels & Labeling article on job costing (403), and the Tharstern SFDC page (tharstern.com/shop-floor-data-collection now redirects to printepssw.com, which returns 404). Where a claim comes only from a search snippet, I say so.

## 1. The job ticket / job bag for a folding-carton job (what each department sees)

### Takeaway
Vendors do not publish a department-by-department job bag for folding cartons. What is documented is this: the MIS sends a JDF job ticket to production, and the operator terminal shows, per *operation*, the planned quantity, planned waste, delivery quantity, setup time, total time, due date, quantity done so far (good/waste) and a sheet preview. Packaging MIS jobs are built around the **shape (1-up) and the imposed die-cut layout (carton die)**. The die tool carries its own status.

### Cited Findings
- Prinect: "Automatically generated job tickets carry order data from the MIS to the production line, even without an online connection." — [Heidelberg Prinect Production poster](https://www.heidelberg.com/static/digital_poster_PL/index_EN6.html)
- Data Terminal "Job details" for a loaded operation show these fields. **Planned Amount** is the quantity planned by the MIS and "does not contain the number of waste sheets in the individual operations". **Waste sheets** is the planned waste. **Delivery quantity** is what the customer ordered. **Start** is the planned start, shown only if the optional Scheduler planned it. **Setup time** is calculated by the MIS. **Total time** = production time + setup time. **Due Date** is the dispatch date. **Quantity** is good/waste already produced, e.g. "500/20". **Variant** is also shown. There is also a "Show job ticket" function. — [Prinect Data Terminal User's Guide 2019, pp. 62–63](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- The Data Terminal job/operations list offers previews for sheet-processing devices and shows the folding scheme for folding machines. — [Prinect Data Terminal User's Guide 2019, p. 13](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- The operator can print "accompanying paper" for the job/operation from the terminal, using a template and printer assigned to the device. — [Prinect Data Terminal User's Guide 2019, p. 61](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Prinect Business Manager 7.28 (Prinect 2021.10, doc dated March 2023): "packaging production is based on two main keystones: Shapes and imposed die cut layouts." The MIS sets board size, shape and layout file format and sends them as JDF to Prinect Cockpit. Package Designer builds the layout. At estimate, Signa Station returns an optimised ganged die-cut layout and the MIS creates a *temporary* die-cut tool, which becomes a *permanent* die-cut tool when the job is created (unless quantity or product changes force a new layout). — [Prinect Business 2021.10 Product Information](https://onlinehelp.prinect-lounge.com/Marketing/Version2021_10/PI2021-10-7.28PrinectBusinessEN.pdf)
- The same release added a "Status column for the die cut tool (carton die) in the job explorer" and a "stock location" column for the die tool on CF2 import. — [Prinect Business 2021.10 Product Information, §3.1–3.2](https://onlinehelp.prinect-lounge.com/Marketing/Version2021_10/PI2021-10-7.28PrinectBusinessEN.pdf)
- Optimus markets "dash MIS for packaging" as estimating, workflow automation and production management for folding-carton makers, with die management and tooling in estimating (marketing). — [Optimus packaging page](https://www.optimusmis.com/sectors/packaging/) (search snippet). An older trade article (c. 2018) mentions an Optimus "Diecut Knife Database". — [FlexoTech, MIS for labels and packaging](https://flexotechmag.com/key-articles/20550/mis-for-labels-and-packaging) (search snippet)
- Esko Automation Engine links prepress to MIS/ERP through "Automation Engine Connect". CERM–Esko integration is bidirectional JDF/JMF: CERM generates a prepress job from product properties, and Esko sends step-and-repeat status back to update CERM's job status for scheduling. — [Esko blog: automate prepress](https://www.esko.com/blog/how-to-automate-your-prepress-workflow); [CERM–Esko integration](https://www.cerm.net/partnerintegrations/production/esko) (search snippets)

### Inferences
- The industry pattern is an operation list per job, routed to devices, each operation with its own planned quantity, planned waste, setup time and preview. It is not a single printed bag with fixed department panels. For an ERP, a "Job Card" can be the header (customer, product(s), die no. and die status, board spec, ups, due date) plus one panel per routing operation (plates, print, coating, lamination, foil/emboss, die-cut, stripping, folder-gluer, packing), each showing planned in-qty, planned waste, planned out-qty and setup/run time.
- The die tool needs a visible status (new / ordered / in stock / location) on the job, because Heidelberg added exactly that for packaging.

### Gaps
- I found no vendor document showing a folding-carton job ticket layout per department (coating, lamination, foil, stripping, folder-gluer). Tharstern, Optimus and Pace job-bag layouts were not accessible.

## 2. Shop-floor data collection: activities, start/stop, crew, counters, good vs waste, quantity handoff

### Takeaway
SFDC works as **messages (activities) grouped into operation/cost groups** that the operator presses on a terminal: start, makeready, good production, waiting, break, interrupt, partial complete, material used, finish. Machines with counters or JDF/JMF links report counts automatically. Offline machines are keyed. Quantities are recorded as **cumulative good and waste counts per operation**, and the rule for what to count differs by device type.

### Cited Findings
**Heidelberg Prinect Data Terminal (primary source)**
- Purpose: entering production data manually for prepress, press and postpress devices and manual workplaces "that cannot be connected online". It contains a job/operations list and an SFDC module "for recording messages about the status of devices, jobs/operations and personnel". Messages are user-definable, stored in the Master Data Store, and assigned per device and per user. — [Data Terminal Guide 2019, p. 13](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Messages are grouped into **operation groups (cost groups)**, each shown as a tab. An option shows two groups side by side "for example when recording downtimes". — [Data Terminal Guide 2019, pp. 35, 59–60](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Device-independent messages** that cannot be removed in "Start stop absolute quantity" mode: Start operation; Interrupt operation (to run a more important job, resumable later); Finish job (report quantity); Operation partially completed (report partial quantities during good production); Report material consumption (e.g. ink); Print accompanying paper; Break (interrupts the job, and the operator must restart manually); Show time sheet; Log-off; Select work type. — [Data Terminal Guide 2019, pp. 60–61](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Work type** sets who bears the cost of the operation: "Normal", "Customer" (chargeable) or "Internal". — [Data Terminal Guide 2019, pp. 61, 71](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- There are two modes. In "Start stop absolute quantity" mode each message starts a new activity, and the previous one ends. In "Time entry" mode only the duration of the previous task is entered. — [Data Terminal Guide 2019, pp. 69, 79](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Heidelberg's worked example of an activity sequence for a sheet-fed press:
  1. Start the operation with "Basic makeready, 4 units".
  2. Send a partial complete that enters the setup **waste** quantity.
  3. Press "Waiting for customer approval" (counts as production time by default).
  4. Press "Good production".
  5. Send a partial complete with 500 good sheets.
  6. Enter materials used (ink).
  7. Finish the operation with total good sheets.

  — [Data Terminal Guide 2019, pp. 69, 72–74, 78](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Counts are **cumulative, not additive**: "The new amount that you enter is not added to the old one. Consequently, you must always enter the whole amount." — [Data Terminal Guide 2019, p. 74](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Counter reset** button (devices with a counter box) resets the good-sheet counter for a running operation, "if the printed sheets that were counted as good sheets for an operation turn out to be waste sheets after all". — [Data Terminal Guide 2019, p. 36](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Crew**: an operator and an assistant can both log in on one device. The second login takes control while the first stays logged in, and a shift change can log out the current operator. A "Multiple Operator" can be logged into several machines at once, which is common in finishing. Their break applies to all of those machines, and they resume on the machine they choose. — [Data Terminal Guide 2019, pp. 37, 52–53](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Unplanned operations**: a setting controls whether an operator can start an operation that is not on the job: not allowed / allowed / allowed after confirmation / allowed after confirmation and a waiting period. — [Data Terminal Guide 2019, pp. 40–42](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **Barcode scanning** finds the job, starts a folding operation from the folding sheet number, finds an operation from the plate number, and records consumed material by material number. — [Data Terminal Guide 2019, pp. 37–39, 89](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- **What quantity to record, by device type** (the basis for unit handoff):

  | Device type | What to record |
  |---|---|
  | Sheet-fed press | Good and waste sheets |
  | Cutter | Sheets fed, not pieces out: 500 sheets cut into 4 → record 500 |
  | Saddlestitcher | Output products: 500 brochures from 4 parts → record 500 |
  | Die-cutter | "Number of die-cut good sheets and waste sheets", i.e. counted in sheets, not blanks |
  | Folder-gluer | No quantity listed |
  | Shipping | Products dispatched, not number of boxes |

  — [Data Terminal Guide 2019, pp. 67–68](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Status symbols on the operations list: can be started (red, green or yellow against due date), running, interrupted, suspended, complete, aborted. The list can show "only workable operations" (the previous operation has started or finished) or "workable and scheduled". — [Data Terminal Guide 2019, pp. 54–57](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Online machines: the Data Terminal/Integration Manager reports "makeready, washup, start and end times and the counter readings". The switch from make-ready to production is either manual (operator presses a PDC message) or automatic if the machine evaluates its device status, which not every machine can. — [Prinect Integration Manager help, connecting machines](https://onlinehelp.prinect-lounge.com/Prinect_Integration_Manager/Version2019/en/Prinect/connecting_machines/connecting_machines-14.htm) (search snippet)
- Postpress: "integrate your offline post-press machines and processes with the Data Terminal" for presets, status, actions and results. Production status comes automatically from integrated machines or is entered at "data entry terminals". — [Heidelberg Prinect Production poster](https://www.heidelberg.com/static/digital_poster_PL/index_EN6.html)

**EFI Pace / ePS Auto-Count**
- In Pace, activity codes belong to cost centres. Press cost centres need at least make-ready, run, wash, idle and stop-type codes, each with a costing rate. Job Planning must use "Job Part Press Forms" as the plan level. — [Pace help: Set up cost centers and activity codes (Auto-Count setup)](http://epace.phoenixlitho.com/static/WebHelp/integrations/auto_count_setup/set_up_cost_centers_and_activity_codes_in_efi_pace.htm) (search snippet only; page fetch failed)
- Auto-Count 4D (ePS) monitors run order and machine status. Its "Direct Machine Interface (DMI) prevents under and overrunning jobs" (ePS claims about 2% waste reduction and "up to 20%" efficiency; marketing, no method). It covers quality questionnaires and product tests, traceability and browser access. Listed integrations are Radius, CBS, SAP, PrintFlow 4D, CorrPlan and DFEs; the page does not list Pace or Monarch. — [ePS Auto-Count page](https://epssw.com/autocount-shop-floor-management-software)
- Older evidence (2008–09): Pace was JDF-certified and could accept JMF job updates while a job runs, with a link to the Auto-Count DMI for counting. One customer still keyed digital-department data into Pace's Data Collection module by hand. — [WhatTheyThink: Heeter Direct upgrades to EFI Pace](https://whattheythink.com/news/37522-heeter-direct-upgrades-efi-pace-solution) (search snippet; dated)

**CERM**
- The Canon LabelStream integration sends CERM real-time JMF messages covering "device and job statuses, operator ID, good/waste indication and counter values". — [CERM partner integration: Canon](https://cerm.net/partnerintegrations/production/canon) (search snippet)
- The IBIS bindery integration sends running status, breakdowns and job completion into CERM's Shop Floor Data Collection module. — [Inkish: CERM and IBIS integration](https://inkish.news/en/article/cerm-and-ibis-bindery-systems-launch-new-integration) (search snippet)

**Kiwiplan (Advantive)**
- Machine Data Collection (MDC) records machine speeds, run time, downtime, setup time, setup waste and "Ghost waste (waste that seems to disappear between cost centers)". Target speeds can be set from history to keep operators in the "green zone". The operator module **Macop** collects production data, consumes sheet and WIP stock, tracks production and generates **load tags**. Plants can scan finished goods only, or WIP as well. — [Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/) (this appears to be a staging mirror of advantive.com)
- Kiwiplan is positioned for corrugated plus folding cartons. MDC collects "setup times, production data, waste, and downtime at the machine level" (marketing). — [Advantive Kiwiplan](https://www.advantive.com/products/kiwiplan/) (search snippet)

### Inferences
- A practical activity model for the ERP: activity groups (Makeready, Production, Wash-up, Waiting (material / approval / plate / die), Breakdown/Maintenance, Break), each activity flagged productive/non-productive and chargeable (Normal/Customer/Internal). Each new activity closes the previous one, as in Prinect's "Start stop" mode.
- Good/waste entry should hold the running total, not increments. Waste entered during makeready is booked as setup waste and waste entered after "Good production" as running waste.
- For quantity handoff, Heidelberg counts die-cutters in **sheets**. Converting sheets to blanks is an MIS calculation (sheets × ups), not a counter reading. Kiwiplan's "ghost waste" (loss between cost centres) is exactly what a sheet→blank→carton handoff check should surface.

### Gaps
- I found no published list of waste *reason codes* (e.g. colour, register, set-off, die mis-cut, glue failure) from any vendor.
- No vendor documents how a folder-gluer reports quantity (Heidelberg lists "–" for folder-gluer).
- Tharstern SFDC details (activity screen, JDF/JMF) could not be retrieved: tharstern.com redirects to printepssw.com, which returned 404. EFI Monarch shop-floor specifics were not found.

## 3. Make-ready vs running waste norms (spoilage tables) and planned vs actual

### Takeaway
Estimating practice treats make-ready waste as a **fixed sheet count per make-ready (often per plate/unit)** and running waste as a **percentage of the run, by quantity break**, plus a separate finishing allowance per downstream process. The MIS passes planned waste to the terminal, so actual waste can be compared per operation. No industry body publishes authoritative spoilage ratios.

### Cited Findings
- Planned waste sheets are a field the MIS sends to each operation on the Data Terminal, separate from the planned good amount. — [Data Terminal Guide 2019, pp. 62–63](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Printer's Plan (Print Reach): run waste is a percentage interpolated linearly between quantity breaks. Setup waste is a sheet count per plate. — [Printer's Plan User Guide: Paper Waste](https://printreach.com/printersplan/_docs/UserGuide/PaperWaste-Print.pdf) (search snippet)
- Estimating guide figures for 4-colour sheetfed: make-ready 150–250 sheets (fixed, not a percentage), running spoilage 3–5%, finishing spoilage 2–3%. Formula: total sheets = ceil(qty/ups) + makeready + running + finishing spoilage. — [PDFPress estimating guide](https://pdfpress.app/blog/print-estimating-imposition-guide) (vendor blog; figures unverified)
- Benchmark of total waste: about 8–12% for B2 offset, 2–5% for digital. — [printimposition.com](https://www.printimposition.com/tips/how-much-paper-waste-is-normal) (vendor blog)
- "Neither PIA/GATF nor NAPL have ratios that show what levels of spoilage are common." — [PrintPlanet forum](https://printplanet.com/threads/spoilage-definition-ratio-w-sales-and-what-can-be-an-expected-amount.2465/)
- Heidelberg Inpress Control 3 measures colour inline and "releases good-sheet production" once target inking is reached. Waste sheets can be reused for make-ready. — [Heidelberg performance animation](https://heidelberg.com/static/performance_animation/index.html) (search snippet)
- A Heidelberg customer reports 100–300 waste sheets per job, against nearly 1,000 on an older press (marketing case). — [Heidelberg Push to Stop](https://www.heidelberg.com/global/en/print_and_packaging/products/offset_printing/topics_1/push_to_stop/push_to_stop.jsp) (search snippet)
- Prinect reporting includes predefined paper-waste, machine-utilisation and output reports, plus OEE reports. — [Heidelberg Prinect Production poster](https://www.heidelberg.com/static/digital_poster_PL/index_EN6.html)

### Inferences
- A spoilage master per machine/process should hold: fixed make-ready sheets (per colour/unit or per make-ready), running % by quantity band, and per-finishing-process allowance (coating, lamination, foil, die-cut, gluing). The planned waste per operation is pushed down the routing so the press issue = good sheets needed + all downstream allowances.

### Gaps
- No vendor-published folding-carton spoilage table (e.g. for die-cutting or folder-gluer make-ready) was found.

## 4. Ganged / combination sheets: splitting output and cost per product

### Takeaway
Heidelberg documents the most concrete ganging model. Each customer job's print forms are flagged for ganging. A separate **gang job** prints and cuts. The customer jobs have printing disabled and keep all **finishing after cutting**, so each product continues on its own route. The cutting cost goes to the gang job. Heidelberg does not document the formula for allocating gang cost back.

### Cited Findings
- Prinect Business Manager ganging, step by step:
  1. Each print form has a ganging flag: "never", "candidate", "always" (plus "blocked" when finishing order prevents ganging).
  2. Candidate sheets go to the gang pool via Cockpit.
  3. Signa Station/SignaServer builds the gang job.
  4. Business Manager imports it as a **new production job**.

  The customer jobs then know which gang job produces each sheet. Printing is disabled in them "to avoid double paper ordering and double scheduling", and they stay linked to the gang job in Cockpit. — [Prinect Business Manager 7.27: Sheet-related finishing and ganging](https://onlinehelp.prinect-lounge.com/Prinect_Business_Manager/new_en7_27/Prinect/whats_new7_27/whats_new7_27-5.htm)
- Finishing rules in the same release:
  - "Cutting after printing is always done" in the gang job, and the gang job carries the cutting cost (the customer job marks cutting `HDM:Delegated="true"`).
  - "Finishing after cutting always stays with the customer job."
  - Sheets with folding (or other work) before cutting cannot be delegated ("blocked").
  - Each finishing process shows a green bullet (delegated to the gang), no bullet (stays in the customer job) or a red bullet (blocked).

  — [Prinect Business Manager 7.27: Sheet-related finishing and ganging](https://onlinehelp.prinect-lounge.com/Prinect_Business_Manager/new_en7_27/Prinect/whats_new7_27/whats_new7_27-5.htm)
- In packaging, the estimate uses the Multi Sheet Optimizer with shapes. The carton die is either existing (from storage) or a new temporary one (Signa Label Pro), stored as permanent once the job is made. Nested step-and-repeat layouts are optimised with the Multi Sheet Optimizer. Release 7.28 also lists "Product handlings in ganging", "sheet-related finishing in the ganging wizard", and "Duedate for gang jobs should come from their sales order". — [Prinect Business 2021.10 Product Information, §2–4](https://onlinehelp.prinect-lounge.com/Marketing/Version2021_10/PI2021-10-7.28PrinectBusinessEN.pdf)
- Signa Station gang jobs gather sheets from several gang parts drawn from a "gang pool". — [Prinect Signa Station Ganging Optimization](https://onlinehelp.prinect-lounge.com/Prinect_Signa_Station/Version2019/en/Prinect/Gang_Job/Gang_Job-1-.htm) (search snippet)

### Inferences
- For a folding-carton ERP, the operations up to and including die-cutting/blanking (print, coating on the whole sheet, lamination on the whole sheet, die-cut, stripping) run on the gang/parent job. After blanking, each product gets its own child operations (e.g. only product B is window-patched or glued straight-line, product C goes crash-lock). Output at the split = gang die-cut good sheets × ups per product. Gang costs (paper, plates, press, die-cut) are typically allocated by ups share or by area. This allocation basis is my suggestion, not documented by Heidelberg.
- Sheet-wide processes such as lamination cannot be applied to only some products on a ganged sheet. If only some products are laminated, they must be on a different sheet or gang. This follows from Heidelberg's "blocked" logic: processes before cutting must be shared by all parts.

### Gaps
- No vendor documents the cost-allocation formula (by ups, by area, by sell value) for gang jobs. Tharstern, Optimus, Pace and CERM ganging cost-splitting were not found.

## 5. Material: board issue, ink consumption, returns, floor stock

### Takeaway
Materials planned in the MIS appear on the operator terminal. Operators book actual consumption (paper, plates, ink) against the operation, choosing from the planned list or searching stock for unplanned material. Kiwiplan's operator module consumes sheet and WIP stock directly.

### Cited Findings
- "During production, different materials like plates, paper and ink are consumed. For estimating purposes, it is important that the materials consumed are reported back to the MIS … to reconstruct how high the costs for a job were." — [Data Terminal Guide 2019, p. 74](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- With Prinect Business Manager, the "Materials used" dialog lists the materials planned for the job. The operator selects one and enters the quantity, which posts to the job and to material stock. If the material was not planned, the operator searches the Business Manager's material stock by number or description (no wildcards). With a third-party MIS, the operator must know the material number and unit. Consumption shows in Analyze Point under "Jobs > Job evaluation". — [Data Terminal Guide 2019, pp. 74–77](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Kiwiplan Macop: operators "consume sheet and work-in-progress (WIP) stock". — [Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)

### Inferences
- Issue-to-job plus booking consumption at the operation makes it possible to reconcile issued vs consumed vs returned per job.

### Gaps
- No vendor source covered **returns of unused board** to store or **floor stock** handling in a print MIS. Ink-weight capture methods (scales, ink dispensing systems) were not documented in sources found.

## 6. In-process quality (OK sheet, first-piece approval) and final inspection

### Takeaway
Sign-off is captured mainly as **time states** ("waiting for customer approval") and through inline colour measurement that releases good production. Packaging MES (Kiwiplan, Auto-Count) add test questionnaires triggered by machine state, with certificates of compliance and analysis.

### Cited Findings
- The Prinect Data Terminal has a "Waiting for customer approval" message after basic make-ready, counted as production time by default. Good production then starts with its own message. — [Data Terminal Guide 2019, p. 73](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Inpress Control 3 releases good-sheet production once target inking is reached. — [Heidelberg performance animation](https://heidelberg.com/static/performance_animation/index.html) (search snippet)
- Kiwiplan Quality module:
  - When a machine is in **setup mode** it triggers the matching tests, and it alerts if a test is skipped.
  - It logs Bluetooth gauges (micrometers, viscosity).
  - Alerts escalate from supervisor to plant manager or owner.
  - It produces a COC (tests were done) and a COA (results vs tolerance).

  — [Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)
- Auto-Count 4D: "tailored quality questionnaires and product tests" with traceability (marketing). — [ePS Auto-Count page](https://epssw.com/autocount-shop-floor-management-software)

### Inferences
- First-piece approval on the die-cutter and gluer maps naturally onto Kiwiplan's model: a required check list fires at setup, and production cannot be recorded as good until it is signed. Waiting-for-approval time should be its own activity so make-ready time is not overstated.

### Gaps
- No vendor document described the OK-sheet signature workflow (who signs, density values stored) or a final-inspection/AQL screen for cartons.

## 7. Finished goods: counting, pallets, labels, FG receipt, partial dispatch

### Takeaway
Packaging MES generate **load/pallet tags** at the last operation and scan them into FG. Print MIS terminals count shipping in products, not boxes. Partial quantities are reported with "operation partially completed".

### Cited Findings
- Kiwiplan Macop generates **load tags**. Plants choose to scan finished goods only, or WIP as well. A separate shipping module handles forklift/FG management, dispatch planner and truck scheduling. — [Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)
- Prinect "Shipping" devices record "number of products which are dispatched (not the number of boxes)". — [Data Terminal Guide 2019, p. 68](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- "Operation partially completed" lets operators report partial quantities during production. — [Data Terminal Guide 2019, p. 60](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)

### Inferences
- Packing should record cartons per shipper and shippers per pallet, print a pallet/load tag (job, product, qty, pallet no.), and receive FG per tag. This allows partial FG receipts and partial dispatch before the job closes.

### Gaps
- No source detailed FG label content, case-count rules or partial-dispatch handling in a print MIS.

## 8. Job close: reconciliation, estimate vs actual costing, variance, invoicing

### Takeaway
MIS job costing compares **estimated cost transactions** (created when the estimate converts to a job) with **actuals** from data collection, inventory issues and purchases. EFI Pace's "Job Cost vs. Estimate" report highlights overruns. Data-collection activity codes must carry costing rates.

### Cited Findings
- In Pace, estimated cost transactions are created at conversion for actual vs estimated comparison. A "Create Actual Costs" setting can auto-create actuals equal to estimates (for shops that do not collect data), which then shows zero variance. — [EFI Pace 33.0 release materials](https://pace-clientfiles.efi.com/releasematerials/project/pace/33-0/) (search snippet)
- Pace 33.0 changed the **Job Cost vs. Estimate report (ID 133)** to show in red any line where actual exceeds estimate. — [EFI Pace 33.0 release materials](https://pace-clientfiles.efi.com/releasematerials/project/pace/33-0/) (search snippet)
- Pace activity codes need a costing rate per code. — [Pace help: cost centers and activity codes](http://epace.phoenixlitho.com/static/WebHelp/integrations/auto_count_setup/set_up_cost_centers_and_activity_codes_in_efi_pace.htm) (search snippet)
- The Prinect Data Terminal time sheet shows all times an employee reported in the period. Analyze Point shows each machine's log ("Analyze Point > Machines > <device> > Log") and job evaluation (licensed). — [Data Terminal Guide 2019, pp. 61, 73, 76](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Prinect Smart BI offers BI for "Production" and "Business". — [Heidelberg Prinect Production poster](https://www.heidelberg.com/static/digital_poster_PL/index_EN6.html)
- CERM states its estimating is "based on real production costs" (marketing). — [CERM MIS solutions](https://www.cerm.net/mis-solutions) (search snippet)
- An Optimus customer (JayPak, Perth carton maker) measured production data from shop-floor terminals at each process (2012 blog, dated). — [Optimus2020 blog](https://optimus2020.wordpress.com/2012/11/07/mis-proves-its-worth/) (search snippet)

### Inferences
- A job close screen should show estimate vs actual per operation (setup hours, run hours, setup waste, running waste, good out) and per material (board, ink, plates, foil, film, glue), flag overruns (as Pace's red lines do), then release for invoicing.

### Gaps
- I found no source showing invoicing triggered from job close in these MIS. The Pace Job Costing module PDF (docplayer) and the Labels & Labeling article on job costing could not be fetched.

## 9. Main screens / dashboards

### Takeaway
The documented screens are:
- an operator terminal (login, then device operations list with status colours, then a production data screen with activity tabs, job details, history/time sheet and material dialog)
- a machine log and job evaluation (Analyze Point)
- predefined waste/utilisation/OEE reports
- a schedule board

### Cited Findings
- Data Terminal flow: user login per device → "Job/Operations list" with tabs for <device>, Machine group, All operations, Unplanned, and Queue (digital only) → "Start operation" dialog (planned amount, work type, variant, starting message, notes) → "Production data" screen with operation-group tabs, device-independent buttons, job details, history and time sheet. — [Data Terminal Guide 2019, pp. 52–73](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Variants let one operation cover several steps (e.g. gathering, stitching, inserting, trimming) with different costs. — [Data Terminal Guide 2019, p. 71](https://onlinehelp.prinect-lounge.com/App/App_pdfs/pdfs/Prinect_Data_Terminal_2019_en.pdf)
- Prinect Production offers real-time job progress and machine status, predefined reports (paper waste, machine utilisation, output) and OEE reports over time. — [Heidelberg Prinect Production poster](https://www.heidelberg.com/static/digital_poster_PL/index_EN6.html)
- Advantzware (Advantive) SFDC: touch-screen data entry, real-time work-order status and "schedule board" updates, reporting on speed, material usage, waste rates and downtime. — [Advantive blog: real-time SFDC](https://advantive.com/blog/the-benefits-of-real-time-shop-floor-data-collection)
- Kiwiplan: target-speed "green zone" display for operators. — [Advantive: Production recording for packaging](https://advantive2-astro.pages.dev/learn/packaging/production-recording-for-packaging/)
- Auto-Count 4D: enterprise-wide and single-plant reports, browser-based. — [ePS Auto-Count page](https://epssw.com/autocount-shop-floor-management-software)

### Inferences
- A minimal screen set for the ERP:
  1. A machine terminal: job queue with "workable" filter, then big activity buttons by group, running good/waste counters, a material-used dialog, and partial/finish actions.
  2. A supervisor board: machines × current job/activity/elapsed time vs planned, with colour by state.
  3. A job status board: job × operation progress (good out vs planned in).
  4. Job close/variance.
  5. Waste and OEE reports.

### Gaps
- No screenshots or layouts of Pace, Monarch, Tharstern, Optimus or CERM supervisor dashboards were retrievable. Esko's folding-carton solution page now redirects to esko.com home, so no current workflow detail was captured.
