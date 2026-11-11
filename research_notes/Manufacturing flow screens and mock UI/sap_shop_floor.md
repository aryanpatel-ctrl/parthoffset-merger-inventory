# SAP S/4HANA Post-Release Manufacturing Execution (Shop Floor Control, QM, Digital Manufacturing) — for comparison with a folding-carton / offset printing ERP

Source-quality note: learning.sap.com course pages were the best current primary sources (several deep-link URLs returned HTTP 404 when fetched, so only pages actually read or surfaced in search snippets are cited). Many detailed help.sap.com pages surfaced are older SAP ERP releases (4.6C / 4.7 / ERP 6.0 / "saphelp_me60"); SAP's PP logic is broadly unchanged in S/4HANA, but these are marked "(older release)" where used. SAP Knowledge Base Articles (userapps.support.sap.com) were seen only as titles and snippets in search results, not read in full.

## 1. Operation confirmation (CO11N / Confirm Production Operation, Digital Manufacturing POD): what is entered, statuses, start/pause/stop

### Takeaway
A confirmation is posted either at order header level (CO15, all operations confirmed together) or per operation (CO11N / Fiori "Confirm Production Order Operation"), never both on one order. Each posting carries yield, scrap and rework quantities, actual start/finish dates and the activity times (setup, machine, labour), and may be partial or final. Status moves REL, then PCNF (partially confirmed), then CNF (finally confirmed). In SAP Digital Manufacturing the operator works an SFC through Start (status Active) and Complete, can return it to the queue with Sign Off, and books yield/scrap on a Quantity Confirmation tab, which posts back to S/4HANA.

### Cited Findings
**S/4HANA confirmation, core**
- SAP has "various variants for order confirmation". The two most used are **header-level confirmation** (one confirmation for the whole order, all operations confirmed automatically, via Confirm Production Order, CO15) and **time-ticket confirmation per operation** (Confirm Production Order Operation, CO11N). — [SAP Learning: Confirming Production Orders](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- "For one production order, you can either post an order-related confirmation or an operation-related confirmation", not both. — [same](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- **Data entered per operation:**
  - yield, scrap and rework quantities. Scrap can carry additional text or a quality notification, and rework "reenter[s] the planned production flow" after repair.
  - actual start and finish dates, used for analysis or to reschedule later operations.
  - setup, machine and labour time. The system proposes the routing durations, and the user can overwrite them.
  — [same](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- **What a confirmation changes on the order:** "header and operation status, yield, scrap, and rework quantities, actual start and finish date, and finally, operation activities." The Confirm Production Operation app allows partial or complete confirmation. For **suboperations** "you can confirm activities and material movements but you cannot record yield, scrap, or rework quantities." — [SAP Learning, quoted in search results: Confirming Production Orders (learning journey)](https://learning.sap.com/learning-journeys/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- **Status logic:**
  - an operation gets PCNF (partially confirmed) or CNF (finally confirmed).
  - the order gets PCNF when "at least one but not all of the operations have been confirmed", and CNF when "all operations have been finally confirmed (status CNF)".
  - a header-level confirmation sets the confirmation status on the order header.
  — [SAP Learning: Confirming Production Orders](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- Confirmations can be cancelled ("If you made a mistake, you can of course also cancel a confirmation"). — [same](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- **Rework in variance terms:** once reworked, the rework quantity counts as yield again, and expected-yield-variance logic treats confirmed rework as yield. — [SAP Help (older release), rework confirmation](https://help.sap.com/saphelp_erp60_sp/helpdata/en/09/05b753128eb44ce10000000a174cb4/content.htm) (search snippet)
- **Milestone confirmation:** scrap and rework posted for a milestone are attributed to the milestone operation, and the earlier operations are confirmed automatically with the yield only, without scrap or rework. — [SAP Help (older release)](https://help.sap.com/saphelp_erp60_sp/helpdata/en/09/05b753128eb44ce10000000a174cb4/content.htm) (search snippet)
- **Reason for variance:** a reason key documents why actual values differ from plan, for example a machine breakdown. Combined with a user status, it can trigger a follow-on action such as a mail to the MRP controller. Only one reason for variance is saved per confirmation, taken from the first quantity line where a quantity was recorded. — [SAP Help (older release)](https://help.sap.com/saphelp_erp60_sp/helpdata/en/f5/03b753128eb44ce10000000a174cb4/content.htm) (search snippet; the page body did not render on fetch)
- **Final confirmation and "Clear open reservations":** "with a final confirmation, the Final issue indicator is set for all open reservations that are assigned to the confirmed operation or phase." The flag can be preset in customizing (OPK4). KBA 2850730 reports OPK4 not being honoured in CO11N for some plant/order-type combinations. — [SAP Help (older release) search result](https://help.sap.com/saphelp_me60/helpdata/en/0f/05b753128eb44ce10000000a174cb4/content.htm); [SAP KBA 2850730](https://userapps.support.sap.com/sap/support/knowledge/en/2850730) (snippets)
- KBA 3798442 covers the CO11N warning when the order is already CNF from an earlier confirmation that had "Final Confirmation" ticked (keywords include over-delivery tolerance and negative remaining quantity). — [SAP KBA 3798442](https://userapps.support.sap.com/sap/support/knowledge/en/3798442) (snippet)
- **Known behaviours:**
  - CO11N / COR6 not proposing the predecessor's confirmed yield for the next operation (S/4HANA Cloud Public Edition). — [KBA 3587726](https://userapps.support.sap.com/sap/support/knowledge/en/3587726)
  - In Confirm Production Operation, changing yield, scrap or unit after editing goods movements resets them ("check the goods movements and make any necessary changes … before saving"). — [KBA 3304975](https://userapps.support.sap.com/sap/support/knowledge/en/3304975)
- A quality notification can be generated automatically when the operator confirms scrap and/or rework. — [SAP Learning: Processing a Production Deviation](https://learning.sap.com/courses/applying-sap-s-4hana-quality-management/processing-a-production-deviation_ad258322-bb74-492f-91a0-a19789335952) (search snippet)

**SAP Digital Manufacturing (DM) worker UI: Production Operator Dashboard (POD)**
- **POD templates:**
  - Operation Activity POD: "execute orders and queue SFCs at specific operation activities", suited to one operation per station.
  - Work Center POD: "assemblies that remain at a single work center for extended periods", where one product goes through several operations.
  - Order POD: a third template.
  - PODs are plugin-based and customised in the **Manage PODs 2.0** app.
  — [SAP Learning: Using Production Operator Dashboards](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/using-production-operator-dashboards_f3f8dc92-5c9c-43af-8d44-201c6317f40f)
- **SFC lifecycle in the POD:**
  - SFCs "In queue" are listed at the work center.
  - "choosing the button Start, the SFCs status changes to active."
  - the operator completes the SFC with a button, and it routes to the next work center.
  - at the final routing operation the SFC is marked completed and "an inventory record for the manufactured item" is created.
  — [SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)
- **Sign Off** returns an SFC to the queue, for example after an accidental status change or at shift end. In the Work Center POD the SFC stays at the work center and becomes Done only after all its steps. In the Order POD several SFCs can be started at once (this attribution is from a search summary and is uncertain). — [SAP Learning: Using PODs (search snippet)](https://learning.sap.com/learning-journeys/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/using-production-operator-dashboards_f3f8dc92-5c9c-43af-8d44-201c6317f40f)
- **On the older SAP ME POD**, the operator runs Start and Complete for the SFC at each routing step, and the SFC becomes "Done" when completed at the last step. — [SAP ME Help (older product)](https://help.sap.com/saphelp_me60/helpdata/en/f0/ed7949addc48a192227e49e44e71e3/content.htm) (snippet)
- **Order POD tabs** (process-industry course):
  - Phase Details.
  - Work Instruction List.
  - Quantity Confirmation (yield and scrap for the current phase).
  - Material Consumption (planned components and quantities; select component and batch and confirm; unplanned components can also be recorded).
  - Activity Confirmation (time per activity type, such as machine and labour, which carry cost rates in S/4HANA).
  - Buttons are Start and Complete. Phases can run in parallel.
  — [SAP Learning: Using the Order Dashboard](https://learning.sap.com/courses/executing-processes-for-process-industries-in-sap-digital-manufacturing/using-the-order-dashboard_c1bca1e8-596e-4c01-a486-25c49439090f)
- **Assembly / component plugin:**
  - the POD shows only the components assigned to the current operation.
  - the worker picks the component, enters the quantity and confirms.
  - alternatives are shown if the main component is unavailable.
  - for lot- or serial-managed items the worker records which lot or inventory record was used, stored in the SFC's component record (Product Genealogy).
  - process data goes into a data-collection record in the SFC Report.
  - nonconformances create an NC record and can route the SFC to an analysis/repair work center.
  — [SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)
- **DM to S/4HANA sync:** at the final operation, DM posts the goods receipt, and "the inventory posting as well as operation and (if applicable) order completion is synchronized to SAP S/4HANA." — [SAP Learning: Completing Assembly and Processing Goods Receipt](https://learning.sap.com/courses/executing-production-processes-in-the-s-factory/completing-assembly-and-processing-goods-receipt)
- **Reason for variance from DM:** sending it to S/4HANA can fail because the field is not available in activity confirmation. Workaround: use quantity confirmation. — [KBA 3737626](https://userapps.support.sap.com/sap/support/knowledge/en/3737626) (snippet)
- **Nonconformance scrap in DM:** after selecting an NC code, the operator chooses Rework or Scrap depending on the defect-code settings. — [SAP Community thread (user content)](https://community.sap.com/t5/product-lifecycle-management-q-a/re-partial-scrap-confirmation-in-dm-quantity-confirmati/qaq-p/13771776/comment-id/81298) (snippet)

### Inferences
- For a printing plant, CO11N's model maps cleanly to one confirmation per press / die-cut / pasting operation: good sheets (yield), waste sheets (scrap), rework, and setup (make-ready) vs machine run vs labour time. Partial confirmations per shift, with a final flag at end of job.
- The DM Start, Complete and Sign Off pattern is SAP's way of capturing the start and stop of an operation. Pausing a job is modelled as Sign Off (back to queue) or a Hold, not as a separate "pause" status in the sources read.

### Gaps
- Could not read the current help.sap.com page for the Fiori Confirm Production Operation app (F3069 or similar), so its exact sections (General Data / Quantities / Activities / Goods Movements / Personnel) are not verified. The personnel number field and time-event confirmation (start/interrupt/finish events, CO19) were not verified from a fetched source.
- DM "Hold" button semantics and full SFC status list (New / In Queue / Active / Hold / Done / Done-Hold / Scrapped) were not verified.

## 2. Material staging and consumption

### Takeaway
Components are reserved when the order is created. They are issued with movement 261 against the reservation, either manually or by backflush when an operation is confirmed (backflush indicator). Final confirmation with "clear open reservations" sets final-issue on the rest. Staging uses production supply areas and pull lists. Component lines are linked to operations, and the DM POD shows only the current operation's components.

### Cited Findings
- **Backflush:** in SAP standard, backflushed goods issue posts with movement type 261 (goods issue to production order) automatically when the order is confirmed, for materials flagged for backflush. It can be triggered, for example, from the Confirm Production Order app. — [SAP KBA (snippet) 3773014](https://userapps.support.sap.com/sap/support/knowledge/en/3773014); [SAP Learning: Backflushing methods](https://learning.sap.com/courses/detailing-production-accounting-by-period/understanding-the-available-backflushing-methods-and-their-use-for-the-bike-company-scenario)
- **Production supply area (PSA):** when 261 is posted through the confirmation API (API_PROD_ORDER_CONFIRMATION_2_SRV), the PSA is not taken from master data. Postings fail with "Enter a supply area" in COGI (the failed goods movements postprocessing list) unless ProductionSupplyArea is in the payload. — [SAP KBA (snippet)](https://userapps.support.sap.com/sap/support/knowledge/en/3482060)
- **Pull list:** the pull list controls the internal flow of material to supply production (staging). — search summary of SAP learning content; specific URL not confirmed.
- **Component quantities by operation:** in the DM POD, only components assigned to the current operation are shown, with BOM quantities. — [SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)
- **Unplanned components** can be consumed and recorded in the Order POD's Material Consumption tab. — [SAP Learning: Using the Order Dashboard](https://learning.sap.com/courses/executing-processes-for-process-industries-in-sap-digital-manufacturing/using-the-order-dashboard_c1bca1e8-596e-4c01-a486-25c49439090f)
- **Final issue indicator:** KBA 3590817 warns it can be set on components not issued in full, so the final confirmation should carry the proper quantity. — [KBA 3590817](https://userapps.support.sap.com/sap/support/knowledge/en/3590817) (snippet)
- **Excess or substitute consumption** shows up in costing as input quantity variance and resource-usage variance respectively (see section 7). — [SAP Learning: Performing Variance Calculation](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation)

### Inferences
- A printing ERP's "Material Issue against MR / Job" is SAP's 261 against reservation. A plate or ink drawn at the press would be backflushed at confirmation, and returns of unused board are 262. A store-to-floor move is a 311 transfer to a PSA location.

### Gaps
- Not verified from a fetched SAP page: movement 262 (reversal/return), 311 staging, the pull-list transaction (PKMC / MF60) and the "Stage Components" Fiori app. These are standard SAP knowledge but no source was read. The page "Posting Goods Issues for Production Orders" (learning journey) returned 404.

## 3. Co-products, by-products and order split (ganged sheet with several cartons)

### Takeaway
SAP models one run with several valuable outputs as **joint production**. Co-products appear as BOM components flagged as co-products and become order items (MultItems indicator). Costs collect on the order header and are distributed to the items by equivalence numbers (apportionment structure) through preliminary settlement. Order **split** is a separate tool that splits off part of one material's quantity into a child order. It does not apply to co-product orders in the Cloud split-with-actual-costs feature.

### Cited Findings
- **Co-products on production orders:** joint production can be run on production orders. For a co-product, the system generates an order item and sets the MultItems indicator. — [SAP Learning (Cost Object Controlling, process orders) snippet](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana-es/using-process-orders)
- **Header costs and distribution:** "the actual costs for the production process are collected on the order header" and are distributed to order items (co-products) by equivalences at period end, using *Preliminary Settlement for Co-Products, Rework*. Costs are "always distributed to the co-products under the original cost element".
  - If an apportionment structure is stored in the primary product's material master, the settlement rule is generated automatically, with the order item as settlement receiver.
  - The settlement profile must allow settlement to an order item, either by *Equivalence number* or by *% settlement*.
  - "Fixed-price co-products are always carried at the manually entered price."
  - "You cannot use product cost collectors in joint production."
  — [SAP Help (older release 4.7): Preliminary Settlement for Co-Products](https://help.sap.com/saphelp_470/helpdata/en/38/0cf814ed9b11d29fa2080009b0db33/content.htm)
- A KBA covers co-product/by-product setup, goods movements, cost apportionment via equivalence numbers and settlement rules PP5/PP6. Another KBA says the settlement rule defaults to 100% to the header material, not the co-products. — [SAP KBA 3806134 (snippet)](https://userapps.support.sap.com/sap/support/knowledge/en/3806134); [KBA 3673407](https://userapps.support.sap.com/sap/support/knowledge/en/3673407)
- **Known issue:** WIP not calculated at period end for co-products. — [KBA 3712841](https://userapps.support.sap.com/sap/support/knowledge/en/3712841) (snippet)
- **Order split:**
  - "you split off part of the order quantity (split quantity) of a production order (parent order) from a certain operation of the standard sequence (split operation)".
  - the child copies the components, resources and tools.
  - the split quantity must be less than the split operation's quantity, and already-confirmed quantities cannot be split.
  — [SAP Help (older release): Order Split](https://help.sap.com/saphelp_46C/helpdata/EN/f1/c910b203b911d3b6af0000e8359890/content.htm) (snippet)
- **Split in S/4HANA Manage Production Orders:** a shop floor order "can be split into two orders with the same material". The split is made per operation with Split Order and a split quantity. — [SAP Learning: Managing Shop Floor Orders](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/managing-shop-floor-orders); [SAP Learning: Splitting a Shop Floor Order](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/splitting-a-shop-floor-order) (snippet)
- **Cloud 2308 "Order Split with Actual Costs":** only for event-based production orders (order category 10), and "joint production orders with co-products cannot be split". — [SAP Learning: Early Release Series 2308](https://learning.sap.com/courses/sap-s-4hana-cloud-private-edition-production-planning-and-manufacturing/analyzing-the-early-release-series-presentation_ae7328a7-3694-4342-9e7c-48411fd767bf) (snippet)

### Inferences
- A gang print sheet (one press run, several different cartons) matches SAP joint production. The ganged order's header carries board, ink, plates and press time, and each carton is a co-product order item with its own goods receipt. Cost apportionment uses equivalence numbers, which could be ups per sheet × sheet area, or sales value. Post-print operations that differ per carton (die-cut tools, pasting) would in SAP usually be separate orders per carton consuming the printed sheet. This is an inference, not documented for printing.

### Gaps
- Did not read an SAP page showing goods receipt per co-product (MIGO 101 per order item) or how yield is confirmed per co-product at an operation. SAP confirmations carry one yield quantity per operation (header material), so per-product output reporting at the shared operation was not found documented.

## 4. Scrap and yield across operations; rework

### Takeaway
SAP distinguishes **assembly scrap** (material master, raises the order quantity), **component scrap** (BOM, raises component quantities) and **operation scrap** (routing %, which reduces the quantity carried into later operations). Confirmed scrap at an operation lowers the quantity expected at the next one. Rework is either a rework quantity on the confirmation, which returns to flow as yield, or a separate rework order.

### Cited Findings
- **Operation scrap:** "The operation scrap entered in the routing reduces the quantity used in subsequent operations". In SAP's example, operation 20's lot falls from 156.25 kg (already raised by assembly scrap) to 125 kg. — [SAP Help (older release): Scrap types](https://help.sap.com/saphelp_470/helpdata/en/1f/9e3fc69eff11d29f4f080009b0db33/content.htm); [SAP Learning: Routing: Scrap](https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/routing-scrap) (snippets)
- **Assembly scrap** "increases the order quantity of the assembly and, subsequently, … the order quantity for each component". The system can calculate it from the routing's operation scrap when the routing is scheduled and the result is written to the material master. MRP ignores routing scrap % unless assembly scrap is updated this way. — [SAP Help 1610: Assembly Scrap](https://help.sap.com/doc/6297d7531a4d414de10000000a174cb4/1610%20002/en-US/cb95d7531a4d414de10000000a174cb4.html); [SAP Learning: Routing: Scrap](https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/routing-scrap) (snippets)
- **Routing scrap affects activity quantities only, not components.** Component reduction needs BOM operation scrap with the **net indicator** set. — [same sources, snippets](https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/routing-scrap)
- **Community report:** with scrap only in the routing, the following operations show reduced planned quantities, and a component shortage appears only at confirmation. — [SAP Community Q&A (user content)](https://answers.sap.com/t5/product-lifecycle-management-q-a/scrap-at-operation-relevant-for-planning/qaq-p/12362897) (snippet)
- **In costing,** component scrap raises input quantity and assembly scrap raises the planned order quantity. If scrap calculation is not active, scrap variances are assigned to the input-side categories. — [SAP Help (older release): Variance categories](https://help.sap.com/saphelp_46c/helpdata/en/90/ba624f446711d189420000e829fbbd/content.htm) (snippet)
- **Rework:** rework quantities reenter the planned flow after repair. — [SAP Learning: Confirming Production Orders](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db). DM routes nonconforming SFCs to analysis/repair work centers. — [SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)

### Inferences
- Printing analogue: make-ready and run waste at the press is operation scrap. The die-cutter then expects good sheets = press yield, which is the "Good Sheets Needed / Sheets From Store" calculation, with board uplift equal to assembly-style scrap allowance.

### Gaps
- Rework orders (order type with reference to the original order, via CO11N "rework" or Create Rework Order) were not verified from a fetched source.

## 5. In-process inspection (QM type 03) and final inspection (type 04)

### Takeaway
Activating inspection type 03 in the material's QM view (and for the plant/order type) makes order release create an inspection lot. Results are recorded per inspection point on operations of the routing (task list type N). An in-process usage decision posts no stock. Type 04 (inspection at goods receipt from production) is independent and drives stock out of quality inspection stock.

### Cited Findings
- "If an in-process inspection type is assigned and active in the material master of the manufactured item, the system will automatically generate the inspection lot upon releasing the production or process order." Type 03 must also be assigned to a plant and order-type combination. Discrete manufacturing uses lot origin 03 with routing task list type N. — [SAP Learning: Technical Settings for Inspection Processing with Orders](https://learning.sap.com/learning-journeys/configuring-sap-s-4hana-quality-management/describing-technical-settings-for-inspection-processing-with-orders) (snippets)
- **SAP learning flow:** create and release the production order, record in-process inspection results, confirm the production operation, then make the usage decision. — [SAP Learning: Executing an In-Process Inspection](https://learning.sap.com/learning-journeys/applying-sap-s-4hana-quality-management/executing-an-in-process-inspection_b4829228-b4aa-488a-9237-f50162062215) (snippet)
- "In-process inspections in SAP S/4HANA do not manage any stock. Therefore, when the Quality Engineer makes a usage decision, it does not trigger a stock posting." Usage decision codes in production are typically just "accepted" and "rejected". — [SAP Learning: Executing an In-Process Inspection](https://learning.sap.com/learning-journeys/applying-sap-s-4hana-quality-management/executing-an-in-process-inspection_b4829228-b4aa-488a-9237-f50162062215) (snippet)
- Inspection points (free or by quantity) allow multiple results recordings per operation. — [SAP Learning: Free Inspection Points](https://learning.sap.com/learning-journeys/configuring-sap-s-4hana-quality-management/maintaining-master-data-for-multiple-results-recording-with-free-inspection-points); [Introducing In-Process Inspections with Inspection Points](https://learning.sap.com/learning-journeys/configuring-sap-s-4hana-quality-management/introducing-in-process-inspections-with-inspection-points) (titles only; fetch 404)
- **Supervisor view:** in Manage Production Orders, the *Defects* view appears only if the main material has inspection type 03, and an issue is raised when inspection characteristics are out of range. — [SAP Learning: Managing Shop Floor Orders](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/managing-shop-floor-orders)
- **Automatic usage decision** (QA41) ignores defects and rejected characteristics unless SAP Note 158455 is applied. — search summary; source attribution uncertain.
- **03 and 04 are independent** for results recording and usage decision. — [SAP Community archive thread (user content)](https://archive.sap.com/discussions/thread/2006821) (snippet)
- **In DM,** in-process inspection results are entered in POD plugin fields and can be transferred back to ERP. — [SAP Learning: Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)

### Inferences
- For cartons, type 03 inspection points on the press operation would be colour/registration checks per N sheets, and on die-cut/pasting, dimensional and glue checks. A final type 04 lot at GR would hold cartons in quality stock until the usage decision releases them to unrestricted.

### Gaps
- Not verified from a fetched source:
  - type 04 lot creation at movement 101 into quality inspection stock.
  - the usage decision stock posting (QA11 / Fiori "Record Usage Decision", movement 321 to unrestricted).
  - the inspection point identifier configuration.
  - whether inspection-point valuation proposes yield/scrap into the confirmation.

## 6. Goods receipt of finished product (101, automatic GR) and delivery tolerances

### Takeaway
GR is posted manually (MIGO, 101) or automatically when the last (or designated) operation is confirmed. This is set either by an operation control key or by the production scheduling profile. Under- and over-delivery tolerances on the order (defaulted from the material's work scheduling view) decide whether a GR is a full delivery, a partial delivery with a warning, or an error. The DLV status is set once the delivered quantity is inside the tolerance band.

### Cited Findings
- Automatic GR can be enabled in an operation's control key, or via the profile in the material master, so that GR posts on confirmation of the last operation. "Ensure that only one operation in the order has a control key which triggers automated goods receipt upon confirmation to prevent double goods receipt postings." — [SAP Learning: Posting Goods Receipts for Production Orders](https://learning.sap.com/learning-journeys/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/posting-goods-receipts-for-production-orders_c830e966-37d7-4a0d-9ad1-f62d2b641616) (snippet; full page 404 on fetch)
- **Tolerance rules:**
  - a GR inside [order qty − underdelivery tol, order qty + overdelivery tol] is accepted as full delivery without a message.
  - below that range it is a partial delivery, accepted with a warning.
  - above the overdelivery limit, "the system issues an error message", unless the unlimited overdelivery flag is set.
  — [SAP Help (older release): GR checks](https://help.sap.com/saphelp_erp60_sp/helpdata/en/e3/03b753128eb44ce10000000a174cb4/content.htm); [Underdeliveries, Overdeliveries, and Final Deliveries](https://help.sap.com/saphelp_46c/helpdata/en/a5/63343943a211d189410000e829fbbd/content.htm) (snippets)
- **DLV status:** with 10% under and over tolerance, DLV is set when the delivered quantity is 90–110% of the order quantity. — [SAP KBA 3574298 (snippet)](https://userapps.support.sap.com/sap/support/knowledge/en/3574298)
- **Where tolerances come from:** defaults sit in the material master's work scheduling view and are copied to the order's Goods Receipt tab, where they can be changed. — [SAP Community answer (user content)](https://answers.sap.com/questions/9621572/tolerance-limit-in-production-order-for-excess-del.html) (snippet)
- **DM:** completing the last operation posts the GR and syncs it to S/4HANA. — [SAP Learning: Completing Assembly and Processing Goods Receipt](https://learning.sap.com/courses/executing-production-processes-in-the-s-factory/completing-assembly-and-processing-goods-receipt)

### Inferences
- Printing jobs often run 5–10% over; the overdelivery tolerance is SAP's control for "over-run allowed". Customer-PO tolerance and order tolerance would need aligning.

### Gaps
- GR reversal (102), the Fiori app name for production GR ("Post Goods Receipt for Production Order"), and GR to quality stock were not verified from a fetched source.

## 7. Reconciliation and costing: variances, WIP, settlement, TECO and CLSD

### Takeaway
Variances are calculated when the order is DLV or TECO, against target costs (version 0 = total variance against the standard cost estimate), and split into input-side categories (input price, input quantity, resource-usage, scrap, remaining input) and output-side categories (mixed-price, lot size, output price, remaining). WIP is calculated for orders not yet DLV/TECO. Settlement clears the order balance to stock or price difference. TECO cancels open reservations and capacity. CLSD needs a zero balance and no open commitments.

### Cited Findings
- **Target cost versions:**
  - 0 = total variance (actual vs standard cost estimate; "The total variance equals the order balance"; must be settled to FI).
  - 1 = production variance (actual vs preliminary planned cost).
  - 2 = planning variance.
  - 3 = period production variance.
  - A variance key must be in the cost object's master record or defaulted per plant.
  — [SAP Learning: Performing Variance Calculation](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation)
- **Input-side categories:**
  - scrap (unplanned scrap).
  - input price (withdrawn at a price other than standard).
  - input quantity (confirmed quantities such as machine time exceed plan).
  - resource-usage (substitute material).
  - remaining input.
  — [same](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation)
- **Output-side categories:**
  - mixed-price.
  - lot size (lot-size-independent costs spread over a different quantity; formula given as lot-size-independent target cost × (1 − control quantity / planned quantity)).
  - output price.
  - remaining.
  — [same](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation); [SAP Help (older release): Variance categories](https://help.sap.com/saphelp_46c/helpdata/en/90/ba624f446711d189420000e829fbbd/content.htm)
- **Scrap variance** = target scrap qty − actual scrap qty, valued "at target cost reduced by the planned scrap cost". Example: 850 units at 80% yield gives a target scrap of (850×0.2)/0.8 = 212.5. — [SAP Learning: Performing Variance Calculation](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-variance-calculation)
- **Timing:** variances are calculated when the order has status delivered or technically completed. — [SAP Learning: Period-End Closing for Production Order in MTO Scenario](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/period-end-closing-for-production-order-in-mto-scenario) (search summary)
- **Settlement** cancels WIP posted earlier and clears the order balance to zero by posting the difference between order cost and the stock delivery value to FI. With standard price (S), it debits Price Differences and credits FG inventory change. It also updates the profit center and material ledger, and passes total variance to CO-PA, optionally split by variance category via a Price Difference Splitting Profile. — [SAP Learning: Performing Settlement of Final Delivered Manufacturing Orders](https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-settlement-of-final-delivered-manufacturing-orders)
- **CLSD:** "no more costs can be posted to the order … confirmations and goods movements are no longer permitted." Prerequisites:
  - status REL or TECO.
  - zero order balance.
  - no open purchase requisitions, purchase orders or commitments.
  - no future change records from confirmation processes.
  — [SAP Help (older release): Closed status](https://help.sap.com/saphelp_me60/helpdata/en/da/ffb753128eb44ce10000000a174cb4/content.htm) (snippet)
- **TECO** deletes reservations and capacity requirements (no longer MRP-relevant) and can be reversed. Sources disagree on whether confirmations and goods movements are still allowed after TECO. Community answers say yes, and KBA 3801196 (TECO vs CLSD) addresses this. — [SAP Community](https://answers.sap.com/questions/2443439/teco.html); [KBA 3801196](https://userapps.support.sap.com/sap/support/knowledge/en/3801196) (snippets). Treat "TECO still allows postings" as likely but unverified from an SAP doc read here.
- **DLV** means the full order quantity (within tolerance) has been received to stock. — [KBA 3574298](https://userapps.support.sap.com/sap/support/knowledge/en/3574298) (snippet)
- **Known issue (Cloud):** setting CLSD wrongly moved the TECO date; fixed in CFD2508.02. — search summary of KBA; URL not confirmed.

### Inferences
- Status chain for comparison: CRTD → REL → PCNF → CNF → (PDLV) → DLV → TECO → (variance calc, settlement) → CLSD. A printing ERP's "job close" should block on: open MR lines / reservations, GR not within tolerance, unsettled balance, open job-work POs. These are SAP's CLSD prerequisites.

### Gaps
- What actually blocks TECO (for example open purchase orders for external operations, or blocked postings in COGI) was not verified. PDLV (partially delivered) as a status was not verified. The Fiori analytics apps (Production Cost Analysis, Analyze Costs by Work Center/Operation, Order Variance) were not verified from a fetched source.

## 8. Screens and apps used by shop-floor users and supervisors

### Takeaway
Supervisors work in **Manage Production Orders** and **Manage Production Operations**. These list orders and operations in the supervisor's area of responsibility with dynamically detected issues (missing components, holds, out-of-range inspections, delays), plus actions such as Release, Hold (with reason code), Change Dates and Quantities, and Split. Operators confirm in **Confirm Production Order Operation (CO11N)** or work in the **DM POD** (worklist, Start/Complete/Sign Off, Quantity Confirmation, Material Consumption, Activity Confirmation, Work Instructions, data collection, nonconformance).

### Cited Findings
- **Manage Production Orders:**
  - lets the supervisor "view and check all the production orders within your area of responsibility". Issues are determined dynamically: missing components, production holds, inspection characteristics out of range.
  - area of responsibility is set at first launch and can be changed in App Settings.
  - filter bar with saved variants.
  - actions by status: *Created*, Release / Hold / Read Master Data; *Released*, Change Dates and Quantities (reschedules without CO02) / Hold.
  - **Hold** requires a reason code and note and blocks operator execution. Only shop-floor orders can be held, and releasing a hold needs authorization C_MPE_HOLD.
  - **Split** into two orders of the same material.
  - order detail views include *Serial Numbers* (link to Product Genealogy) and *Defects* (if inspection type 03 is active).
  — [SAP Learning: Managing Shop Floor Orders](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/managing-shop-floor-orders)
- **Manage Production Operations:**
  - monitors operation progress.
  - delay analysis shows "missing components", a resource "occupied by another operation", or a previous operation not finished.
  - Hold can be set on order, material or operation, with reason code and note.
  - Operation Details include an *Operation Activities* view with assigned components, inspection characteristics, documents, PRTs (production resources/tools) and work instructions.
  — [same](https://learning.sap.com/courses/s-4hana-peo-foundational-setup-and-basic-processes/managing-shop-floor-orders)
- **Missing parts at release:** KBAs report that users can't choose to release despite missing parts in Manage Production Orders / Operations, even when OPJK allows it. — [KBA 2853973](https://userapps.support.sap.com/sap/support/knowledge/en/2853973); [KBA 2841597](https://userapps.support.sap.com/sap/support/knowledge/en/2841597) (snippets)
- **Confirmation apps:** Confirm Production Order (CO15) and Confirm Production Order Operation (CO11N). — [SAP Learning: Confirming Production Orders](https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/confirming-production-orders_d5811bf4-fb07-411d-8bdb-0f9cec11e4db)
- **DM POD apps and tabs:** Operation Activity / Work Center / Order POD templates, customised in Manage PODs 2.0. Order POD tabs are Phase Details, Work Instruction List, Quantity Confirmation, Material Consumption and Activity Confirmation. Assembly and data-collection plugins feed the SFC Report and Product Genealogy. — [SAP Learning: Using PODs](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/using-production-operator-dashboards_f3f8dc92-5c9c-43af-8d44-201c6317f40f); [Using the Order Dashboard](https://learning.sap.com/courses/executing-processes-for-process-industries-in-sap-digital-manufacturing/using-the-order-dashboard_c1bca1e8-596e-4c01-a486-25c49439090f); [Perform Different Production Steps](https://learning.sap.com/courses/executing-processes-for-discrete-industries-in-sap-digital-manufacturing/perform-different-production-steps_e922d0a4-0745-45a0-a263-9e6ceb55ce89)
- **Integration Message Dashboard** (DM) is used to check yield and scrap messages posted to S/4HANA. — [SAP Community blog (user content), search snippet](https://answers.sap.com/t5/product-lifecycle-management-blogs-by-members/goods-issue-goods-receipt-yield-and-scrap-with-partial-or-full-quantity-on/ba-p/13566470) (page returned 403 on fetch)

### Inferences
- A printing ERP could mirror this split:
  - a supervisor "Jobs on Floor" list with issue badges (missing material, on hold, QC out of range, delayed by previous operation) and actions Release / Hold (reason) / Change qty-dates / Split.
  - an operator screen per machine with a queue, Start / Complete / Sign Off, and tabs for good/waste sheets, material consumed, time (make-ready/run/labour) and checks.
  The existing "hold stays through unrelease" and "Stock Complete before Release" rules in this repo correspond to SAP's Hold and missing-parts release check.

### Gaps
- Not covered by any fetched source:
  - the exact field layout and tabs of the current Fiori Confirm Production Operation app.
  - S/4HANA's own operator apps (for example "Production Operator" / "Work Queue" in PEO, "Monitor Work Center", "Manage Work Center Capacity").
  - the COGI successor app ("Reprocess Failed Goods Movements") and its fields.
  - the CO11N tabstrip layout (Quantities, Activities, Dates, Personnel, Goods Movements button).
  These are known reference points but not verified here.
