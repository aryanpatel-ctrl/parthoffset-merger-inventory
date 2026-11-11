# SAP S/4HANA and Dynamics 365 SCM: front half of make-to-order (Customer PO to Job Card scheduling)

Researched 2026-11-09 for comparison with the Parth Offset ERP (offset printing / folding cartons, India).

How to read the source tags:
- **[SAP-Help]** help.sap.com (often older-release pages: ERP 6.0 / 4.6C / 1610; the concepts carry over to S/4HANA, but menu paths can differ).
- **[SAP-Learning]** learning.sap.com (current S/4HANA courses).
- **[SAP-KBA]** userapps.support.sap.com knowledge base articles (official, often only a preview is public).
- **[MS-Learn]** learn.microsoft.com (current D365 SCM docs, unless marked AX 2012 / archived).
- **[Partner]** / **[Community]**: vendor, partner or forum pages, used only to fill gaps.
- **[Known, not re-verified]**: standard transaction codes and behaviour I know well but did not re-open a page for this session. They are widely documented, but check them before quoting them as fact.

---

## Stage 1. Customer purchase order intake [Customer PO]

Neither ERP has a separate "customer PO" document. The customer PO is captured **on the sales order header** (or on a quotation or contract before it): PO number, PO date, PO type, and optionally an attached scan. In both ERPs, "intake" means creating the sales order with those reference fields filled.

### (a) SAP S/4HANA
1. Optional pre-documents: an inquiry (VA11) or quotation (VA21), then a sales order created with reference to it (VA01 "Create with reference"). Copy control decides what is copied and whether prices are re-determined (pricing type). [Known, not re-verified]
2. **Create sales order**: VA01, or the Fiori apps *Create Sales Orders* / *Manage Sales Orders*. Header fields: sold-to, ship-to, **Customer Reference (BSTKD = customer PO number)**, **Customer Reference Date (BSTDK)**, PO type (BSARK). S/4HANA also has a Fiori app that creates sales orders automatically by extracting data from an uploaded customer PO PDF ("Create Sales Orders – Automatic Extraction"); exact availability depends on the release. [Known, not re-verified]
3. **Duplicate customer PO check**: set on the sales document type (VOV8, field "Check purchase order no.", TVAK-PRBST). With "A", the system checks whether the PO number already exists for the customer and issues message V4115. It is a **warning by default**; it can be made an error through message control. Note: no warning is issued against orders that have not been saved yet. In Cloud Public Edition the same setting sits under "Configure Sales Document Types" → "Check Customer Reference = A". [SAP-KBA 3580901, 1723947]
4. **Credit check** (SAP Credit Management, FIN-FSCM-CR, the standard in S/4HANA): credit limits sit on the business partner credit segment (UKM_BP). The credit check runs at order save, based on the credit check rule and the credit group of the document type. A failed check sets a **credit block on the order** (header credit status). In S/4HANA a **Documented Credit Decision (DCD)** case is also created, and an analyst releases or rejects the order in the Fiori app *Manage Documented Credit Decisions* (the classic VKM1/VKM3 lists still exist on-premise). A blocked order cannot be delivered. Re-check rules apply: a released order is not re-checked on the same day unless it is changed in a credit-relevant way. [SAP-KBA 3743394, 3412408, 3422405; SAP Community DCD blog]
5. **Pricing**: the condition technique (pricing procedure, condition types, access sequences, condition records). **Price change control** is set per condition type with the "Manual entries" field (V/06): *no limitations / free / automatic entry has priority / manual entry has priority / not possible to process manually*. You can also mark a condition as **manual-only** in the pricing procedure, or as **statistical**, **subtotal** or **required**. "Update prices" / new pricing (pricing types B, C, G and others) controls re-pricing after changes. The authorisation for manual price changes can be limited with authorisation objects plus user exits. Change documents record who changed a price. [Community / learning.sap.com pricing course; SAP-Help 4.6C pricing type]
6. **Requested vs confirmed date**: each schedule line keeps the **requested delivery date** and the **confirmed date / quantity**, separately. The availability check (ATP; in S/4HANA, **advanced ATP, aATP**) runs on save. **Backorder Processing (BOP)** re-confirms orders when supply changes; **Release for Delivery** lets planners redistribute confirmations. For MTO, the "confirmation" comes either from ATP with replenishment lead time, or from a **CTP-like check with PP/DS** (capable-to-promise using PP/DS planning). [SAP-Learning aATP; SAP-KBA 3193116]
7. **Order acceptance / confirmation document**: output type (classically **BA00 "Order confirmation"**; in S/4HANA, output management using BRF+ output determination), printed, emailed or sent as EDI ORDRSP. [Known, not re-verified]
8. **Incompletion log** (see stage 2) stops the order from moving on if mandatory fields such as the PO number are missing; that is, the PO number can be made mandatory for some document types.

### (b) D365 SCM
1. Optional sales quotation, then **Confirm** it into a sales order. Or create the sales order directly: *Sales and marketing > Sales orders > All sales orders > New*. [Known, not re-verified]
2. Header fields: **Customer requisition** (the customer's PO number) and **Customer reference**, plus the requested ship / receipt dates. [Known, not re-verified; field names confirmed by partner wiki]
3. **Duplicate PO check**: **no clearly documented standard duplicate-customer-PO check** in D365 SCM was found on MS-Learn. A partner add-on wiki describes a "Customer PO demand validation" that checks for a duplicate customer requisition within a time window. Partners usually add this check. Business Central has a duplicate check only for EDI-exported purchase orders. **[Uncertain: treat as not native]** [Partner: supplychaincloud atlassian wiki; TrueCommerce BC article]
4. **Credit check**: two layers. (i) the classic **credit limit check** on the customer (credit limit type parameter: balance, balance + packing slip, balance + all; warning or error). (ii) the newer **Credit management** module: **blocking rules** (credit limit used, sales order amount, expired limit, overdue days, and others) put the order on a **credit management hold**. The order then **cannot be processed further until released** from the *credit management hold list*. A parameter decides whether rules are re-checked after release. "Mandatory credit limit" puts zero-limit customers on hold. [MS-Learn cm-sales-order-credit-holds, cm-credit-mgmt-setup, credit-limits-customers]
5. **Order holds (non-credit)**: **order hold codes** (*Sales and marketing > Setup > Sales orders > Order hold codes*), applied in *Sales order > Functions > Order holds*. They can remove reservations and are colour-coded. You must clear the hold before the order can go on. [MS-Learn manage-order-holds]
6. **Pricing**: **trade agreements** (price/discount journals posted per customer or group, with validity dates) and the newer **Pricing management** feature. Price change control is mostly by **security** (field-level permission on the sales line Unit price) plus "Price details" for traceability. **[Uncertain: no single standard "manual price change blocked" switch was found for SCM sales orders]**.
7. **Delivery date control (order promising)**: set per company, per product or per line: *None, Sales lead time, ATP, ATP + Issue margin, CTP, Batch CTP*. With CTP, **Confirmed ship date / Confirmed receipt date** are filled on save and recalculated when quantity or site changes. CTP "considers availability of both materials and capacity" and is the method meant for make-to-order. A newer feature, *Keep supply for confirmed demand*, protects the capacity and material behind CTP-confirmed dates. [MS-Learn calculate-delivery-dates-using-ctp; keep-supply-for-confirmed-demand; optimize-confirmed-dates-for-ctp-line-changes]
8. **Order acceptance document**: *Sell > Generate > Confirm sales order* posts a **confirmation journal** (a versioned snapshot: confirmation 1, 2, ...) and prints the order confirmation. Re-confirming after a change creates a new journal, so every confirmed version is kept. [MS-Learn training "Sales order entry scenarios"; Community KA-23790]

### (c) Robustness controls that matter
- PO number + date captured on the header, and **mandatory** through the incompletion log (SAP) or a mandatory field / validation (D365).
- **Duplicate-PO check per customer** (SAP native, as warning or error; D365 needs a partner add-on or custom code).
- **Credit block that stops later steps** (delivery, and in practice production) until an authorised person releases it, with a logged decision (SAP DCD case; D365 credit hold list).
- **Manual price override control per price element**, with change documents.
- **Requested date and confirmed date kept as separate fields**; the confirmed date comes from a calculation (ATP/CTP), not typed in.
- **Versioned order confirmation output** (D365 confirmation journals; SAP output history).

### (d) Sources
- https://userapps.support.sap.com/sap/support/knowledge/en/3580901 (duplicate customer reference check, S/4 Cloud) [SAP-KBA]
- https://userapps.support.sap.com/sap/support/knowledge/en/1723947 (VOV8 TVAK-PRBST, V4115) [SAP-KBA]
- https://userapps.support.sap.com/sap/support/knowledge/en/3743394 (Manage Documented Credit Decisions, release) [SAP-KBA]
- https://userapps.support.sap.com/sap/support/knowledge/en/3412408 , /3422405 (credit re-check behaviour) [SAP-KBA]
- https://learning.sap.com/courses/functions-innovations-in-sap-s-4hana-sales/using-advanced-available-to-promise-aatp-in-sap-s-4hana_ef38afd2-4730-433f-854a-613b8e4afec5 [SAP-Learning]
- https://userapps.support.sap.com/sap/support/knowledge/en/3193116 (aATP central KBA: BOP, Release for Delivery) [SAP-KBA]
- https://learning.sap.com/courses/configuring-pricing-in-sap-s-4hana-sales/introducing-the-condition-technique [SAP-Learning]
- https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/cm-sales-order-credit-holds [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/cm-credit-mgmt-setup [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/credit-limits-customers [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/tasks/manage-order-holds [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/calculate-delivery-dates-using-ctp [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/delivery-dates-available-promise-calculations [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/keep-supply-for-confirmed-demand [MS-Learn]
- https://learn.microsoft.com/en-us/training/modules/configure-manage-order-cash-dyn365-supply-chain-mgmt/3-scenarios [MS-Learn training]
- https://supplychaincloud.atlassian.net/wiki/spaces/ORDER/pages/908165121/Customer+PO+Demand+Validation [Partner]

---

## Stage 2. Sales order, one line per product [Order]

### (a) SAP S/4HANA
1. **One item per product**. The item category (for example **TAK** for make-to-order, or a configurable item category) comes from the document type plus the material's item category group. The item's **requirements type / class** (from the strategy group) makes the line **MTO**. [Known, not re-verified]
2. **Strategy 20 (make-to-order)**: set in the material master MRP 3 (strategy group 20; 25 for configurable). Each line creates an **individual customer requirement**. MRP (MD01/MD02, or single-order MRP **MD50**) creates **planned orders assigned to that sales order item**. Finished goods and, optionally, components go into **sales order stock (special stock E)**, kept apart from free stock and from other orders. A goods issue to the sales order reduces both the sales order stock and the requirement. **No forecasting (PIR)** is used. [SAP-Help 4.6C "Make-to-Order Production (20)"; SAP-Learning "Outlining Make-to-Order Production"]
   - Instead of MRP, you can create a production order **directly for the sales order item** (CO08). [Known, not re-verified]
3. **Statuses**: SAP sales documents use **system statuses** on header and item (overall processing status, delivery status, credit status, incompletion status, rejection status), plus optional **user statuses** through a status profile on the item category. [Known, not re-verified]
4. **Change quantity after confirmation**: allowed in VA02 until it is blocked by status or by follow-on documents. When production already exists, S/4HANA **Order Change Management (OCM)** handles it: a sales order change creates an *initiating object record*, OCM simulates the change against the existing production order, locks the original order during the check, and then applies the change ("Change original order"). It is controlled by the **change profile** (OPL7) and an OCM flag on the **requirements class**. Limit: in multi-level MTO without direct production, only the top order can be adjusted. [SAP-Help 1610 "Order Change Management (OCM)", "Change Profile"]
5. **Cancel / reject with a reason**: you do not delete an item. You set a **Reason for Rejection (ABGRU)** per item (configured in OVAG). A rejected item **cancels its MRP requirements**, is **not copied to follow-on documents**, and (depending on the reason's settings) is excluded from the incompletion log and billing. [SAP-Help ERP2005 / 4.6C "Rejecting Items in a Sales Order"; SAP-KBA 3663804, 1657592]
6. **Incompletion log**: incompletion procedures (OVA2) are assigned to the document type (header), item category (item) and schedule line category. They list the required fields, and the status group decides what an incomplete document **cannot do** (for example, no delivery, no billing). It is shown on save and through *Edit > Incompletion log*. [Community; SAP-KBA 3663804]
7. **Blocks**: header or item **delivery block** and **billing block** (for example "waiting for artwork", "awaiting advance"), as reason codes. [Known, not re-verified]

### (b) D365 SCM
1. **Sales order lines**, one per product. MTO needs no special order type. The **coverage group** (Requirement / Period / Min-max), **delivery date control CTP** and **pegged supply** decide the make-to-order behaviour. [MS-Learn make-to-order-supply-automation]
2. **Linking supply to the order**:
   - **Production order created directly from the sales order line** (*Product and supply > New > Production order*). The production lifecycle doc names this "pegged supply" (it is also the route for sub-production orders created when a higher-level order is estimated).
   - Or **master planning** creates **planned production orders pegged** to the line, which are then **firmed**. On firming, **inventory marking** (reference) can be set: *Single level standard/extended* marks only the finished item, so that component assignment stays flexible.
   - From 10.0.36, *Make-to-order supply automation* is mandatory. It adds pegging sequence control, delay tolerance (negative days) per plan and fulfilment policies. [MS-Learn create-production-orders; make-to-order-supply-automation; marking]
   - D365 has **no special-stock-E equivalent**. Segregation comes from **marking / reservation** and the **Reference** fields on the production order (reference type Sales order + number). Optionally, inventory dimensions or batch per order are used. **[This is the closest analogue; not identical]**
3. **Status lifecycle**: sales order **Status**: *Open order → Delivered → Invoiced*, or *Canceled*. **Document status**: *None → Confirmation → Picking list → Packing slip → Invoice*. [Known, not re-verified]
4. **Changing quantity after confirmation**: you edit the line and re-confirm, which creates a new confirmation journal version. CTP dates are recalculated on save. A firmed or pegged production order is **not automatically adjusted**: master planning raises **action / delay messages**, and the planner changes the production order. **[OCM-like automatic propagation is not native]**
5. **Cancelling**: whole order: *Cancel* (only if nothing has been delivered or invoiced). Line: *Update line > Deliver remainder > Cancel quantity*, and the line moves to *Canceled*. Cancellation **reason codes** are not a standard mandatory field on SCM sales orders (Commerce/call centre has return and cancellation reason codes). **[Uncertain whether there is a standard mandatory cancel reason in SCM]** Since 2021 there is a **deletion policy** for sales order lines linked to purchase orders (you cannot delete; you cancel). [MS-Learn purchase-order-line-deletion-restriction; release plan sales-order-purchase-order-line-deletion-policy; Community]
6. **Mandatory fields**: there is no "incompletion log" object. Fields are made mandatory per form through personalisation / custom code, through **validation via the posting step**, or through order holds. **[No native configurable incompletion log; partners extend]**

### (c) Robustness controls that matter
- **A hard link between sales order line and supply** (SAP account assignment to the sales order item and special stock E; D365 marking and reference fields). It stops another order's stock or production from being used.
- **Rejection or cancellation is a status with a reason, never a delete.** Rejected lines release their requirements automatically and are not copied forward.
- **A configurable completeness check** that blocks follow-on steps (SAP incompletion log + status group).
- **Controlled propagation of quantity changes into existing production** (SAP OCM; in D365, planner action messages).
- **Delivery and billing blocks with reasons**, separate from credit blocks.

### (d) Sources
- https://help.sap.com/saphelp_46C/helpdata/EN/cb/7f941a43b711d189410000e829fbbd/content.htm (Strategy 20) [SAP-Help, old release]
- https://learning.sap.com/courses/exploring-production-planning-in-sap-s-4hana/outlining-make-to-order-production [SAP-Learning]
- https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition-manufacturing/explaining-make-to-order-mto-production [SAP-Learning]
- https://help.sap.com/doc/7205b753128eb44ce10000000a174cb4/1610%20002/en-US/e0ffb753128eb44ce10000000a174cb4.html (OCM) [SAP-Help 1610]
- https://help.sap.com/doc/7205b753128eb44ce10000000a174cb4/1610%20002/en-US/ecffb753128eb44ce10000000a174cb4.html (Change profile) [SAP-Help 1610]
- https://help.sap.com/saphelp_46c/helpdata/en/dd/55fc48545a11d1a7020000e829fd11/content.htm (rejecting items) [SAP-Help, old release]
- https://userapps.support.sap.com/sap/support/knowledge/en/3663804 (rejection vs incompletion) [SAP-KBA]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/make-to-order-supply-automation [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/marking [MS-Learn]
- https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/procurement/purchase-order-line-deletion-restriction [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/troubleshooting/sales/quantity-cannot-be-reduced [MS-Learn]

---

## Stage 3. Technical specification of the order [SOB: size, colours F/B, coating, lamination, foil, die cut, emboss, gluing]

### (a) SAP S/4HANA
1. **Variant configuration**: the classic **LO-VC**, or in S/4HANA **Advanced Variant Configuration (AVC)**. You define a **configurable material** (material type KMAT or flagged configurable), **characteristics** and **classes** (class type 300), a **configuration profile** (CU41), and **object dependencies**: preconditions, selection conditions, procedures and constraints. A carton would have characteristics such as length/width/height, board grade, GSM, colours front, colours back, coating type, lamination, foil, emboss, window, glue style.
2. In the sales order, the configurable item opens the **configuration editor**. The values are stored **per sales order item**. Dependencies choose the BOM items (super BOM) and routing operations (super routing). Pricing can use variant conditions (VA00).
3. **Order BOM** (configuration profile "order BOM" scenario, transaction **CS61/CS62**, or the Fiori order BOM apps): copies the exploded configuration into a **BOM that belongs only to this sales order item**, so engineering can add, delete or change items for this one order without touching the master BOM. MRP respects order-BOM changes. [SAP-Learning "Performing Order BOM and Engineer to Order (ETO) Process"]
4. Simulation / checks: **CU50** configuration simulation; AVC has a Fiori simulation with BOM explosion. [SAP-Learning AVC pages]
5. **Packaging partners**: SAP's own packaging-industry course says that for corrugated and folding carton converters, quoting and spec configuration use VC plus **partner CPQ tools such as aicomp VCPowerPack** (an SAP add-on for real-time configuration, costing and spec). Also *IS Packaging* (VCPowerPack-based; has a folding carton module) and delaware *LP. Print & Packaging / FAST* on S/4HANA. [SAP-Learning paper & packaging; Partner pages]
6. **Configuration approval**: SAP has **no dedicated "spec approval" object on the sales order**. Common practice: a **user status** on the item (status profile, for example "SPEC OK") plus a **delivery block** or **incompletion entry** until it is set, or a separate **specification / DMS document** with a released status (see stage 4). **[Practice, not a single standard object]**
7. **Change management after release**: **Engineering Change Management (ECM)**. A **change number** (CC01) with **valid-from date** and object types (material, BOM, routing, document). **Object management records** control which objects may change. Every BOM or routing change made under a change number creates a new validity interval (history). Optional **Engineering Change Requests/Orders (ECR/ECO)** with approval statuses. Changes after a production order exists go through **OCM** (stage 2). [SAP-Help ERP6 ECM pages; SAP-Learning "Performing object changes", "Performing Master Data Changes with ECM"]

### (b) D365 SCM
1. **Product configuration models** (constraint-based): **attributes** (enumerations, integers, text, booleans), **expression constraints** and **table constraints** (valid-combination tables, for example board grade × GSM × lamination), **calculations**, sub-components, **BOM lines** and **route operations** with conditions. The model needs an **active version**; a "Test" feature simulates configuration. [MS-Learn product-configuration-models; set-up-maintain-product-configuration-model; training "Expression constraints and table constraints"]
2. In the sales order (or quotation, purchase order, production order), **Configure line** runs the model and creates a **unique product variant (configuration) with its own BOM and route**. These then drive the production order. Only items set to *Constraint-based configuration* can be used. [MS-Learn product-configuration-models]
3. Alternative, lighter options: **dimension-based configuration** (choose from predefined configuration options), or **product variants** (size, colour, style, configuration dimensions). [MS-Learn training "Working with BOM and item configurations"]
4. **Approval**: BOM and route **versions must be approved** (with an "Approved by" person) and then **activated** before planning or production can use them. An approved BOM must be **un-approved before editing**. **Electronic signatures** (21 CFR Part 11 style, with reason codes) can be required for *Approve BOM*, *Approve BOM version*, *Activate BOM version*, route approval and production order release. [MS-Learn training "BOM and formula versions"; bill-of-material-bom; electronic-signature-overview; quality-electronic-batch-record]
5. **Engineering Change Management** (on by default from 10.0.36): **engineering versions** of products (version dimension), an **engineering company** that owns the master and releases it to operating companies, **release policies**, **product readiness checks** (manual checks and checklists that must pass before a version is activated), **engineering change requests** and **engineering change orders**, each with **workflow approval**, plus **impact analysis** of open orders. [MS-Learn product-engineering-overview; product-readiness]

### (c) Robustness controls that matter
- The spec is **structured data with rules**, not free text: only valid combinations can be entered (SAP dependencies / constraints; D365 table and expression constraints).
- The spec is **frozen per order line** (SAP configuration on the SO item + order BOM; D365 unique configuration variant + BOM/route).
- **Approval before use**: D365 makes BOM/route approval and activation a hard precondition for planning or production, optionally with an e-signature. SAP does this with ECM status or a user status on the item.
- **Change after release** goes through a change number / change order with validity dates, history and approval. In SAP it then flows into existing production orders through OCM.

### (d) Sources
- https://learning.sap.com/courses/implementing-variant-configuration-in-sap-s4hana/defining-a-configuration-profile [SAP-Learning]
- https://learning.sap.com/learning-journeys/implementing-variant-configuration-in-sap-s-4hana-cloud-private-edition/performing-order-bom-and-engineer-to-order-eto-process [SAP-Learning]
- https://learning.sap.com/learning-journeys/implementing-variant-configuration-in-sap-s-4hana-cloud-private-edition/creating-planned-production-order-with-bom-explosion [SAP-Learning]
- https://learning.sap.com/courses/introducing-the-paper-packaging-industry/identifying-key-capabilities-of-sap-solutions-for-the-paper-and-packaging-industry [SAP-Learning]
- https://learning.sap.com/courses/implementing-engineering-change-management-in-sap-s-4hana/performing-object-changes_c9de3ddb-7f5e-44d6-83b1-7f4f2b437fae [SAP-Learning]
- https://learning.sap.com/courses/implementing-variant-configuration-in-sap-s4hana/performing-master-data-changes-with-engineering-change-management [SAP-Learning]
- https://help.sap.com/saphelp_erp60_sp/helpdata/en/75/06e952de08287ee10000000a44176d/content.htm (ECM, valid-from) [SAP-Help, old release]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/pim/product-configuration-models [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/pim/set-up-maintain-product-configuration-model [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/bill-of-material-bom [MS-Learn]
- https://learn.microsoft.com/en-us/training/modules/create-bill-materials-dyn365-supply-chain-mgmt/2-formula-version [MS-Learn training]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/engineering-change-management/product-engineering-overview [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/engineering-change-management/product-readiness [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/electronic-signature-overview [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/quality-electronic-batch-record [MS-Learn]
- https://www.g2.com/products/is-packaging/discuss ; https://www.delaware.pro/en-in/solutions/print-and-packaging [Partner]

---

## Stage 4. Design / artwork approval [ArtWork]

**Neither ERP has a native "artwork proof / soft proof / customer approval of print artwork" process.** Both offer generic document management that implementers turn into an artwork approval. Real prepress workflow (proofing, colour approval, imposition, plate making) normally lives in prepress / artwork systems such as Esko WebCenter, Kodak Prinergy or Hybrid CLOUDFLOW. These are integrated with the ERP, often through partner connectors. **[Industry knowledge, not from SAP or MS docs]**

### (a) SAP S/4HANA: Document Management (DMS)
1. **Document Info Record (DIR)**: CV01N / CV02N / CV03N, search CV04N. Key = document type + number + part + **version**. Originals (PDF, AI and other files) are checked into a content repository. [Partner: SAP PRESS blog; SAP-Learning "Using the Document Info Record"]
2. **Status network per document type**: for example *Work → In Review → Released / Rejected → Locked*. You can only move along allowed transitions (a Released DIR cannot go back to In Review). The status log records who set which status and when. Some statuses can be set only when all originals are stored (message 26269). [SAP PRESS blog; SAP-Help ERP6 status log; SAP-KBA 2594685]
3. **Digital signature**: a signature strategy can be attached to a status (for example "Released"). The user must sign with a password or certificate, and the signature is stored and shown in the status log. Partner and community material says a Released status that needs a signature blocks further edits. [SAP-Help ERP6 digital signature pages; Community thread]
4. **Versions**: a new version of the DIR for each artwork revision. The old version stays with its status history.
5. **Object links**: a DIR can be linked to a **material**, **BOM item**, **routing operation**, **production order** (object PORDER) and to the **sales document item (object VBAP)**. When a production order is created or released, document links from the material master or BOM can be **copied into the order** (production scheduling profile setting). The KBA says the document must be in **released** status to transfer. [SAP-Help 1610 "Document Integration in the Production Order"; SAP-KBA 3704113]
6. **Customer approval**: no portal workflow is native in core S/4HANA. Options are an SAP Business Workflow / SAP Build Process Automation step on the DIR status change, or a partner portal. The customer's approval email or PDF is checked in as an original. **[Practice]**
7. **Blocking production until approved**: not automatic. Typical ways: (i) a **user status on the production order** (status profile) that **forbids "Release"** until "ART OK" is set; the learning course confirms that user statuses can be made release preconditions. (ii) A **sales order delivery block** or incompletion entry. (iii) A check in the BAdI at production order save or release. [SAP-Learning "Stating the Functionality of System and User Statuses"]

### (b) D365 SCM
1. **Document management (attachments)**: any record (customer, sales order, sales line, product, BOM, production order) can carry attachments of a **document type** (file, note, URL, image). Storage is in **Azure Blob or SharePoint Online** (database storage is obsolete). The allowed file extensions are controlled. [MS-Learn configure-document-management]
2. **No native versioning, status network or approval for attachments** in F&SCM. Approval is usually built with the **workflow framework** on a custom table, or with **Power Automate / SharePoint approvals** (SharePoint keeps versions). Customer approval can come through a customer portal (Power Pages) built by a partner. **[Uncertain / partner-built; nothing native was found on MS-Learn]**
3. What *is* native and approval-controlled: **BOM/route version approval** and **ECM change orders / readiness checks** (stage 3). Some implementers model "artwork version" as an **engineering version** of the product with a **readiness check** ("artwork approved by customer") that must pass before activation. **[Practice, not documented as an artwork feature]**
4. **Blocking production until approved**: through **order hold codes** on the sales order, through the BOM/route not being approved (no production possible), or through a custom validation at production order release.

### (c) Robustness controls that matter
- **Artwork is a versioned document** with a **status that can only move along allowed steps** (SAP status network). Each status change is logged with user, time and, optionally, an e-signature.
- **Link the exact approved version** to the order item and to the production order, so the floor prints from that version (SAP object links copied into the production order, with a released-status requirement).
- **Release of the production order is blocked until artwork is approved** (SAP user status as a release precondition; D365 hold or validation). Neither ERP does this out of the box for artwork; both need configuration.
- **A new artwork version after approval** means a new approval, and the old approved version stays as audit evidence.

### (d) Sources
- https://blog.sap-press.com/how-to-create-a-document-info-record-in-sap-s4hana [Partner: SAP PRESS]
- https://learning.sap.com/courses/implementing-document-management-in-sap-s-4hana/using-the-document-info-record_dd7452ca-cf93-4164-9a5f-ce8cf761d209 [SAP-Learning]
- https://learning.sap.com/courses/applying-sap-s-4hana-product-engineering/working-with-document-management [SAP-Learning]
- https://help.sap.com/doc/7205b753128eb44ce10000000a174cb4/1610%20002/en-US/b0ffb753128eb44ce10000000a174cb4.html (document integration in production order) [SAP-Help 1610]
- https://help.sap.com/saphelp_erp60_sp/helpdata/en/00/dbe452c021ee2de10000000a423f68/content.htm (DMS status / signature, ERP6) [SAP-Help, old release]
- https://userapps.support.sap.com/sap/support/knowledge/en/2594685 (status only when originals stored) [SAP-KBA]
- https://userapps.support.sap.com/sap/support/knowledge/en/3704113 (BOM documents to production order need released status) [SAP-KBA]
- https://learning.sap.com/courses/manage-production-orders-in-sap-s-4hana-manufacturing/stating-the-functionality-of-system-and-user-statuses [SAP-Learning]
- https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/configure-document-management [MS-Learn]

---

## Stage 5. Production planning document [Job Sheet: paper, sheet size, UPS, wastage, press]

Both ERPs turn the order into a planned or production order by **exploding a BOM and a routing**. Printing-specific facts such as **UPS (pieces per sheet), sheet size, grain direction, imposition and press selection by sheet size** are **not native concepts**. They are modelled as a BOM component quantity (sheets per carton = 1/UPS), as configuration characteristics or attributes, or in partner estimating / CPQ (VCPowerPack, PrintVis). **[Important gap]**

### (a) SAP S/4HANA
1. **Source of the order**: MRP (MD01/MD02/MD50) creates a **planned order** for the sales order item, and the planner converts it (MD04 / CO40 / CO41) to a **production order**. Or a production order is created directly (CO01, or **CO08 for a sales order**). [Known, not re-verified; SAP-Learning MTO]
2. **Master data selection**: the **production version** (C223) pairs a BOM alternative + routing (task list group/counter) + lot-size range + validity. Selection is automatic, or manual when the order-type-dependent parameters (OPL8) say so. BOM selection method in MRP 4 (for example "only by production version") raises an exception if no version fits. [SAP-Learning "Analyzing Master Data Selection"; Partner guru99; SAP-KBA 3501442]
3. **BOM explosion** into **reservations** (component requirements). The routing is copied into **operations** with work centres, standard values (setup, machine, labour) and control keys. Configured / MTO items use the **order BOM** or the configuration's dependencies. [Known, not re-verified]
4. **Scrap** (directly relevant to wastage / extra sheets):
   - **Assembly scrap %** (material master MRP 1): raises the **order lot size** of the assembly, so all component needs go up.
   - **Component scrap %** (BOM item, or material master as a fallback): raises **only that component's** requirement.
   - **Operation scrap %** (routing operation or BOM item): loss at a given operation, so **later operations get less quantity**. Example: 100 kg with 20% scrap at op 10 leaves 80 kg for op 20.
   - **Net ID** on a BOM item: ignore assembly scrap for that component.
   - Order header shows **total quantity** and **scrap quantity** separately. [SAP-Help 4.6C/ME60 "Assembly Scrap", "Operation Scrap", "The R/3 System supports the following types of scrap"; SAP Community blog "Summary different types of scrap in SAP PP / Net scrap indicator"]
   - Printing note: makeready / set-up sheets are a **fixed** quantity per run, not a percentage. SAP BOM items can be marked **"fixed quantity"**, which gives fixed set-up wastage. Run wastage is a %. **[Known, not re-verified]**
5. **Costing**: preliminary cost estimate on the order at creation or release (planned cost = BOM + routing × activity rates). [Known, not re-verified]

### (b) D365 SCM
1. **Source**: master planning creates **planned production orders** (pegged), which are **firmed** into production orders. Or a production order is created from the sales order line, or manually. [MS-Learn create-production-orders]
2. **Master data selection**: active **BOM version** and **route version** valid for site, date and quantity. Both must be **approved and active**. The production BOM and route are **copied into the order** and **can be edited before the order is started**. [MS-Learn create-production-orders; bill-of-material-bom]
3. **Estimate** step (status *Estimated*): calculates material and cost estimates and, if needed, creates sub-production orders for pegged-supply BOM lines. [MS-Learn reverse-production-order-status; AX 2012 status doc]
4. **Scrap**:
   - **BOM line**: **Variable scrap %** and **Constant scrap** (fixed quantity per run, a good fit for makeready sheets). Formula: *(required × (1 + variable scrap)) + constant scrap*.
   - **Route operation**: **Scrap %** per operation and **Accumulated scrap**, which carries forward and raises the start quantity of earlier operations. [MS-Learn scrap-calculations; Partner RSM "Route scrap", Alithya]
5. **BOM line consumption calculation** can use **formulas** (height/width/depth/density calculations, "Formula" field on the BOM line). These are useful for sheets per carton. [Known, not re-verified; MS-Learn "Calculate material consumption" docs.microsoft.com/.../production-control/consumption]

### (c) Robustness controls that matter
- **One, and only one, valid recipe** (production version / active approved BOM+route version), selected by rule. If none fits, the system raises an error or exception and does not guess.
- **BOM and routing are copied into the order (a snapshot)**, so later master changes do not silently change running jobs. D365 lets you edit until *Started*; SAP keeps the copy and uses OCM / "read master data" for deliberate refresh.
- **Scrap is defined in master data** (assembly / component / operation; variable + constant), and the **order shows gross vs net**. No hand-typed "extra sheets" without a source.
- The planned cost estimate is frozen at release, for later variance.

### (d) Sources
- https://help.sap.com/SAPHelp_46c/helpdata/EN/f4/7d28e244af11d182b40000e829fbfe/content.htm (Assembly scrap) [SAP-Help, old release]
- https://help.sap.com/saphelp_46c/helpdata/en/f4/7d28fc44af11d182b40000e829fbfe/content.htm (Operation scrap) [SAP-Help, old release]
- https://help.sap.com/saphelp_470/helpdata/en/1f/9e3fc69eff11d29f4f080009b0db33/content.htm (scrap types in costing) [SAP-Help, old release]
- https://help.sap.com/doc/6297d7531a4d414de10000000a174cb4/1610%20002/en-US/cb95d7531a4d414de10000000a174cb4.html (Assembly scrap, 1610) [SAP-Help 1610]
- https://blogs.sap.com/2021/03/06/summary-different-types-of-scrap-in-sap-pp-net-scrap-indicator/ [Community]
- https://learning.sap.com/courses/manage-production-orders-in-sap-s-4hana-manufacturing/analyzing-master-data-selection [SAP-Learning]
- https://www.guru99.com/create-production-version-sap-pp.html [Partner/tutorial]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/scrap-calculations [MS-Learn]
- https://technologyblog.rsmus.com/microsoft/route-scrap-for-manufacturing-in-microsoft-dynamics-365-for-finance-and-operations [Partner]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status [MS-Learn]

---

## Stage 6. Several orders on one run [Gang Job]

**Bottom line: neither SAP S/4HANA core nor D365 SCM has native "ganging" for printing (several different customers' cartons imposed on one sheet, one press run, one paper issue, with output split back to several sales orders).** The nearest native concepts come from process / mill industries: **co-products (joint production)**, **order combination (SAP Mill)** and **planning items + batch orders (D365 process manufacturing)**. Print MIS add-ons do real ganging.

### (a) SAP S/4HANA
1. **Co-products / joint production**: the leading material's BOM contains the other outputs as **co-product items with negative quantity** (co-product flag). Creating the order creates an **order item per co-product**, each with goods receipt and **settlement to stock**. The **apportionment structure** (material master of the leading co-product, MRP/costing "joint production" view, or entered on the order header) gives **equivalence numbers** that split the header costs across the co-products. If the leading co-product has no structure, the order cannot be created; otherwise you maintain the split manually in the settlement rule. **Preliminary settlement for co-products** distributes actual costs before period-end settlement. WIP, variance and settlement run at **order item** level. By-products are BOM items with negative quantity and no cost share (credited at a price). [SAP-Help ME60 / 1610 "Apportionment Structure", "Special Requirements in Joint Production", 4.6C "Co-Products: Costs"; SAP-Learning "Creating Co-Products and By-Products", "Performing Preliminary Settlement using Co-Production"; SAP-KBA 3806134, 3711605 (BAdI FIN_ACT_COST_SPLIT)]
   - **Problem for ganging**: co-products are defined **statically in the leading material's BOM**. A gang is a **one-off combination per run** of unrelated products, each from a different sales order. Static co-product BOMs do not fit. Each gang would need its own BOM / order BOM, and the link back to *several* sales orders (each with its own special stock E) is not native. **[Analysis]**
2. **Order combination (Mill Products functions, now in S/4HANA)**: transaction **MILL_OC** combines several production orders (whole orders or operations) into one **combined order** that is run once on the shared resource. The original orders keep their sales order links, and costs and quantities are distributed back. It was built for paper, metal and textile mills. Partner and community sources say it is available in S/4HANA, and that it can combine sales orders, planned orders and production orders. Limits: manual co-products cannot be added to combined orders. **This is the closest SAP-standard concept to a Gang Job. [Medium confidence: help pages are ERP-era DIMP; S/4 availability from SAP blog / community]** [SAP-Help ERP6 DIMP pages; Community "Mill product integration to SAP EWM – order combination"; SAP blog "more traceability and visibility in WIP with S/4HANA"]
3. **Partners for print/packaging on SAP**: **aicomp VCPowerPack** (configuration and costing for corrugated / folding carton), **IS Packaging**, delaware **LP. Print & Packaging**. None of the pages read clearly state a "gang run / imposition optimiser". **[Uncertain whether they gang; ask vendors]** [Partner pages]

### (b) D365 SCM
1. **Formulas with co-products and by-products** (process manufacturing; the item must be a *formula* item, the order is a **batch order**): co-products are listed on the formula with a quantity per batch size. Cost split is **manual percentages per co-product** or **Total Cost Allocation (TCA)**: a weighted average using finished quantities and co-product cost prices (they must be > 0). The TCA flag is copied from the formula version to the batch order and can be changed there. **By-products get no cost allocation** by default (they can be set to carry burden). **Unplanned co-products/by-products can be added** to a batch order while it is *Created*. The production floor execution interface can report co-products and by-products. [MS-Learn training "06 co-products", "07 by-products"; MS-Learn methodology-total-cost-allocation; production-floor-execution-use]
2. **Planning items**: a **non-stocked item used only to plan co-products that are made together**. Master planning can **consolidate planned orders for the co-products into one planned order for the planning item**, sized from the summed co-product demand. **The entire cost is allocated across the co-products.** **This is the closest D365-standard concept to a Gang Job** (the "sheet layout" would be the planning item; each carton a co-product). But the formula is again **static master data**, not built per run, and the link back to several sales orders needs marking per co-product. [MS-Learn training "Formula features"; create-material-plan-co-products; Partner Stoneridge "Planning Items and Formulas"]
3. **Consolidated batch orders**: group batch orders that make a bulk item plus packed items (bulk/pack). This does not fit ganging. [TechNet AX 2012 "About consolidated batch orders"]
4. **Partners**: **PrintVis** (print MIS built on **Dynamics 365 Business Central**, not F&SCM) lists *Job Ganging*, *Best Fit Imposition*, press and run style analysis in its estimating tiers. It targets label, folding carton and commercial print. For F&SCM, no well-known native print MIS was found. **[Partner claims]** [dynamicscommunities "What is PrintVis"; Microsoft-hosted partner price list; Sikich]

### (c) Robustness controls that matter (what a robust gang design needs, from what these ERPs do)
- **One run document with several output lines**, each output line carrying its own **sales order / job link** and its own goods receipt (SAP co-product order items; D365 co-product lines; SAP combined order keeping the original orders).
- **A defined cost split rule** (equivalence numbers / TCA / % by sheet area or UPS), stored on the run and **copied at creation**, so the split cannot drift later.
- **Material issued once to the run**, not per product. Requirements are netted from the combined quantity (D365 planning item consolidation).
- **Unplanned outputs or overs** are recordable as by-products or extra co-product receipts with controlled status (D365: only while *Created*).

### (d) Sources
- https://help.sap.com/doc/6297d7531a4d414de10000000a174cb4/1610%20002/en-US/3fbabf53f106b44ce10000000a174cb4.html (Apportionment structure, 1610) [SAP-Help]
- https://help.sap.com/doc/21ccd8530439414de10000000a174cb4/3.6/en-US/8bef4453a10ae344e10000000a423f68.html (Special requirements in joint production) [SAP-Help]
- https://help.sap.com/saphelp_46C/helpdata/EN/b1/c04fe0439a11d189410000e829fbbd/content.htm (Co-products: costs) [SAP-Help, old release]
- https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/creating-co-products-and-by-products [SAP-Learning]
- https://learning.sap.com/courses/cost-object-controlling-in-sap-s-4hana/performing-preliminary-settlement-using-co-production [SAP-Learning]
- https://userapps.support.sap.com/sap/support/knowledge/en/3806134 (co/by-product setup, settlement) [SAP-KBA]
- https://help.sap.com/saphelp_erp60_sp/helpdata/en/10/cfc353b677b44ce10000000a174cb4/content.htm (DIMP Mill, order combination area) [SAP-Help, ERP6]
- https://community.sap.com/t5/supply-chain-management-blog-posts-by-members/mill-product-integration-to-sap-ewm-order-combination-and-fast-entry-of-co/ba-p/13481658 [Community]
- https://blogs.sap.com/2018/01/22/more-traceability-and-visibility-in-work-in-process-with-sap-s4-hana/ [SAP blog]
- https://www.erplingo.com/sap-transaction-code/fr/MILL_OC [Community/tutorial]
- https://learn.microsoft.com/en-us/training/modules/configure-formulas-process-manufacturing/06-co-products [MS-Learn training]
- https://learn.microsoft.com/en-us/training/modules/configure-formulas-process-manufacturing/07-by-products [MS-Learn training]
- https://learn.microsoft.com/en-us/training/modules/configure-formulas-process-manufacturing/03-formula-features (planning items) [MS-Learn training]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/methodology-total-cost-allocation [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/tasks/create-material-plan-co-products [MS-Learn]
- https://stoneridgesoftware.com/planning-items-and-formulas-in-dynamics-365-finance-and-operations-what-are-they-and-how-can-they-help-your-business/ [Partner]
- https://dynamicscommunities.com/uncategorized/what-is-printvis-print-management-software-for-business-central [Partner/Community]
- https://www.sikich.com/?p=81708 (Dynamics 365 for Print / PrintVis) [Partner]

---

## Stage 7. Production order and scheduling [Job Card + Job Card Scheduling]

### (a) SAP S/4HANA
1. **Statuses** (system status, set by business transactions, cannot be changed by users):
   - **CRTD** Created: scheduling, availability check and release allowed; print, goods issue, confirmation and goods receipt **not** allowed.
   - **REL** Released: CRTD removed; print (shop papers), goods issue, confirmation and goods receipt allowed; cannot be released again. Release can be per operation (partial release, **PREL**).
   - **PCNF** partially confirmed / **CNF** finally confirmed (CNF can be reverted to PCNF).
   - **PDLV / DLV** partially or fully delivered (goods receipt); DLV can be set or reset manually.
   - **TECO** technically completed (logistically closed: open reservations and capacity removed; in S/4 Cloud, confirmations are still possible after TECO).
   - **CLSD** closed (after settlement; no more postings). **DLFL** deletion flag.
   - Others: **MSPT** material shortage, **PRC** pre-costed, **SETC** settlement rule created, **PRT** PRTs assigned, **MACM** material committed, **CSER** costing error. [SAP-Learning "Stating the functionality of system and user statuses"; "Configuring Status Profiles for Production Orders"; SAP-KBA 3325930, 2458151 and others]
   - **User status** (status profile BS02, assigned to the order type) can **forbid or allow business transactions**, can be **set automatically** by a transaction, has **authorisation per status value**, and can be a **precondition for release**. [SAP-Learning]
2. **Release**: CO02 (single), **CO05N** or **COHV** (mass), or automatically at creation (order-type parameter). Fiori: *Manage Production Orders*, *Release Production Orders*. [Partner: SAP PRESS blog "how to release production orders"]
3. **Material availability check** (checking control **OPJK** per plant, order type and activity *Create* / *Release*): checking rule + checking group (material master). **Release material** option: *no release if missing parts* / *user decides* / *release*. Missing parts set **MSPT**, are listed in **CO24** and the missing parts info system. The same applies to **PRT** availability and **capacity** availability ("no release if capacity not available" is possible in the order type parameters). CO513 "Release rejected due to missing parts/PRTs" is the classic error. [SAP-Learning "Configuring Material Availability Checks for Production Orders", "Executing Material Availability Checks"; Community; SAP-KBA 3798396]
4. **Scheduling**: **lead-time scheduling** at order creation (from routing standard values, work centre formulas, queue/move times, scheduling margin key; forward or backward). **Capacity requirements** are created per work centre. [Known, not re-verified]
5. **Capacity planning**: evaluation (**CM01** load, CM07 variable), **capacity leveling / dispatching** in the **graphical planning table CM21 / CM25** (dispatch operations to finite capacity, sequence, deallocate). SAP says CM21/CM22 are still in S/4HANA on-premise but **not the target architecture**. The target is the Fiori **Capacity Scheduling Table / Capacity Scheduling Board**, or **embedded PP/DS** (Detailed Scheduling Planning Board, heuristics, optimiser, setup-matrix sequencing, finite scheduling across resources) for complex cases. [SAP-Help 4.6C "Capacity Leveling"; SAP-Learning "Outlining SAP S/4HANA Capacity Planning", "Navigating the Tabular Planning Table"; SAP-Help SNC 7.0 PP/DS board]
   - Printing note: PP/DS **setup matrices** (sequence-dependent changeover, for example colour sequence or ink washes) are the standard way to sequence jobs on a press to minimise makeready. **[Known, not re-verified]**
6. **Tooling: Production Resources/Tools (PRT)**: PRT master (CF01), material, equipment or **document** as PRT, assigned to **routing operations** (usage quantity, usage value formula, for example impressions per die). The PRT must have status **released for use**. The PRT availability check can block release. Dies, cutting formes, plates and blankets can be equipment PRTs with **counters** (usage tracking). Note: an open maintenance order on an equipment PRT does **not** block release by default (BAdI needed). [SAP-Help ERP6 / 1610 "Assignment of PRTs to Operations"; SAP-KBA 3830738; SAP-Learning trackable tools]
7. **Shop papers (Job Card)**: printed on release (object list, operation control ticket, pick list, time tickets, confirmation slips). Reprints are flagged. [Known, not re-verified]
8. **Confirmation**: CO11N / CO15 / Fiori. Confirmation uses a **confirmation counter** and reversals (CO13) and does not overwrite earlier confirmations. Backflush and auto goods receipt are configurable. [Known, not re-verified]

### (b) D365 SCM
1. **Statuses** (each step has a dialog with parameters, user-specific or global): **Created → Estimated → Scheduled → Released → Started → Reported as finished → Ended**. You can **reverse status** one step at a time (for example, from *Reported as finished* back down). [MS-Learn create-production-orders; reverse-production-order-status; training "Discrete manufacturing life cycle"]
   - **Estimated**: material and cost estimate; pegged sub-orders created.
   - **Scheduled**: **operations scheduling** (rough: per operation on resource groups, days) or **job scheduling** (detailed: splits operations into **jobs**: queue before, setup, process, overlap, transport, queue after; assigns **individual resources**; dates **and times**; finite capacity with no overlaps; resource selection by duration or priority; efficiency %; max capacity per order). Forward or backward. **Finite capacity** and **finite material** are options (finite material holds the start until materials are available). With operations scheduling, finite capacity is not considered in multi-threaded master planning. [MS-Learn job-scheduling; operations-scheduling; operation-scheduling-options; finite-capacity]
   - **Released**: the order can go to the floor; **job card / route card** printed; with WMS, raw material picking work is released (*Production line release* parameter: with the order, by batch job, or manually). Release can be **gated by electronic signature**. [MS-Learn electronic signatures; Partner Logan]
   - **Started**: material is consumed (picking list journal or flushing), and route and job card journals start.
   - **Reported as finished**: good and error quantities and co-products are posted. Material availability check before release: the **Production floor management** workspace, "Production orders to release" tile, shows material availability per order (GA June 2023). **[No hard documented "no release if missing parts" switch like SAP OPJK was found: uncertain]** [MS-Learn release plan "check-material-availability-scheduled-operations"]
   - **Ended**: costing finalised; no more postings.
2. **Capacity / Gantt**: **Capacity load** page per resource or group; the **Gantt chart** (production scheduling Gantt; the classic Gantt is deprecated and replaced in newer releases; **[uncertain on current name/status]**); **Planning Optimization finite capacity** (resource scheduling with finite capacity in the cloud planning engine). **Capability-based scheduling**: operations require a capability (for example "6-colour + coater"), and the engine picks any resource that has it. [MS-Learn finite-capacity; capability-based-scheduling; resource-capabilities; make-to-order-supply-automation (capacity load page)]
3. **Tooling**: there is no PRT object. **Resources of type *Tool*** with capabilities, attached to operations through **resource requirements** (a requirement can be a resource type, group, specific resource or capability; a Tool requirement cannot be combined with a skill). Tool scheduling uses the same finite-capacity engine. No native usage counters for dies or plates (Asset Management counters can be used). [MS-Learn resource-capabilities; operations-resources; AX 2012 "Create and update requirements on a route"]
4. **Shop floor**: **Production floor execution** interface (tablet): workers start jobs (several at once), report progress (good, error, reason codes), report co-products/by-products, indirect activities and breaks. Configuration: *Production control > Setup > Manufacturing execution > Configure production floor execution*. [MS-Learn production-floor-execution-use, production-floor-execution-configure]

### (c) Robustness controls that matter
- **Status-gated transactions**: each status lists **what is allowed** (SAP: no goods issue, confirmation or goods receipt before REL; D365: no consumption before Started). User-defined statuses add company rules (artwork OK, plate ready) with authorisation per status.
- **Release gate**: a **material availability check** with "no release if missing parts", plus a **PRT/tool availability** check and optionally a **capacity check** (SAP OPJK / order type). D365 is weaker here (workspace check, signatures, custom validation).
- **Capacity**: finite scheduling on named resources with calendars and efficiency, no overlaps. Sequencing with setup matrices (PP/DS).
- **Tool master** with release status and usage counters (SAP PRT) so a worn or blocked die cannot be scheduled.
- **Reversible, one-step status changes** (D365 reverse status; SAP undo TECO / revoke release where allowed) rather than editing data.

### (d) Sources
- https://learning.sap.com/courses/manage-production-orders-in-sap-s-4hana-manufacturing/stating-the-functionality-of-system-and-user-statuses [SAP-Learning]
- https://learning.sap.com/courses/configuring-sap-s-4hana-cloud-public-edition-manufacturing-execution/configuring-status-profiles-for-production-orders_e6b798c9-77a8-4c24-86c2-75175f6ef4f5 [SAP-Learning]
- https://userapps.support.sap.com/sap/support/knowledge/en/3325930 (CNF→PCNF) [SAP-KBA]
- https://blog.sap-press.com/how-to-release-production-orders-for-discrete-manufacturing-with-sap-s4hana [Partner: SAP PRESS]
- https://learning.sap.com/courses/configuring-sap-s-4hana-cloud-public-edition-manufacturing-execution/configuring-material-availability-checks-for-production-orders_f4e899c7-b3f6-4748-928c-3579439b52dc [SAP-Learning]
- https://learning.sap.com/courses/manage-production-orders-in-sap-s-4hana-manufacturing/executing-material-availability-checks [SAP-Learning]
- https://userapps.support.sap.com/sap/support/knowledge/en/3798396 (missing parts after GR) [SAP-KBA]
- https://help.sap.com/saphelp_46c/helpdata/en/51/9541c7a1fa11d189ba0000e829fbbd/content.htm (Capacity leveling) [SAP-Help, old release]
- https://learning.sap.com/courses/exploring-the-capacity-planning-in-sap-s-4hana/outlining-sap-s-4hana-capacity-planning [SAP-Learning]
- https://learning.sap.com/courses/exploring-the-capacity-planning-in-sap-s-4hana/navigating-the-tabular-planning-table [SAP-Learning]
- https://help.sap.com/doc/7205b753128eb44ce10000000a174cb4/1610%20002/en-US/9902b753128eb44ce10000000a174cb4.html (PRT assignment, 1610) [SAP-Help]
- https://userapps.support.sap.com/sap/support/knowledge/en/3830738 (PRT maintenance order not blocking release) [SAP-KBA]
- https://learning.sap.com/learning-journeys/exploring-sap-s-4hana-manufacturing-for-production-engineering-and-operations-peo/defining-trackable-tools-and-assigning-them-to-shop-floor-routings [SAP-Learning]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status [MS-Learn]
- https://learn.microsoft.com/en-us/training/modules/get-started-discrete-manufacturing-dyn365-supply-chain-mgmt/2-discrete-production-life-cycle [MS-Learn training]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/job-scheduling [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/operations-scheduling [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/operation-scheduling-options [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/finite-capacity [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/capability-based-scheduling [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/resource-capabilities [MS-Learn]
- https://learn.microsoft.com/th-th/dynamics365/release-plan/2023wave1/finance-operations/dynamics365-supply-chain-management/check-material-availability-scheduled-operations [MS-Learn release plan]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure [MS-Learn]
- https://docs.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/not-enough-capacity-error-resolution [MS-Learn]

---

## Stage 8. Cross-cutting robustness controls

| Control | SAP S/4HANA | D365 SCM |
|---|---|---|
| **Document flow / traceability** | Document flow on every SD document (quotation → order → delivery → invoice), plus the order report / MD04 pegging from sales order item to planned/production order to components. Account assignment to the sales order item and special stock E carries the link physically. [Known] | *Product and supply > multi-level pegging*. **Reference** fields on production/purchase orders (reference type + number). **Inventory marking**. Posted journals (confirmation, packing slip, invoice) per order. [MS-Learn marking; Partner Logan] |
| **System vs user status** | System status (fixed, transaction-driven) + user status via **status profile** (allowed/forbidden transactions, auto-set, authorisation per status, release preconditions). Also on sales documents. [SAP-Learning] | Fixed production statuses with **reverse status**. Sales order status + document status. **Order hold codes** as a user-defined block. **Lifecycle states** on products (ECM) control which processes may use a product. [MS-Learn] |
| **Authorisation per step** | Authorisation objects per transaction / activity / org level (for example C_AFKO_AWK order type + plant + activity; V_VBAK_AAT sales document type + activity; credit release role). Per-status authorisation keys in the status profile. [Known, not re-verified] | Role-based security: **roles → duties → privileges**, with segregation-of-duties rules (System administration > Security). Field-level permission. [Known, not re-verified] |
| **Approvals / workflow** | SAP Business Workflow / flexible workflow (S/4 Fiori) for credit DCD, ECR/ECO, DMS status, purchase requisitions. Release strategies. [SAP Community DCD blog] | **Workflow framework** (configurable approval workflows on many documents), ECM change request and change order workflows, BOM/route approval with "Approved by", **electronic signatures with reason codes**. [MS-Learn] |
| **Locking / concurrency** | **SAP enqueue locks**: logical locks on whole business objects (for example a sales order or production order) held in a central lock table on the enqueue server, independent of DB locks, across dialog steps. A second user gets "order is being processed by user X". SM12 shows locks. OCM locks the original production order during its check. [SAP-Help NW 7.3 "The SAP lock concept"] | **Optimistic concurrency** (record version check, "Cannot edit a record… The values displayed are not current"). **Pessimistic locking** on some tables. Production order and journal posting uses update locks. Sales order *checkout* for call-centre holds (AX 2012). **[Known, not re-verified for exact wording]** |
| **Change documents / audit** | **Change documents** (CDHDR header / CDPOS items) per change document object (sales order = VERKBELEG), viewed in VA03 *Environment > Changes* (RVSCD100). Production order change documents are activated per order type (OPL8 / "Change documents" in the order-type parameters) **[Known, not re-verified]**. Gap: long-text changes are not logged (KBA 2586528). | **Database log** (per table or field: insert, update, delete, rename; sysdatabaselog; switches set-based operations to row-based, so it has a performance cost). Plus confirmation journal versions, posted journals and **workflow history**. [MS-Learn configure-manage-database-log] |
| **Number ranges** | Number range objects per document type (SNRO; order types use their own ranges, internal or external numbering). Buffering can leave gaps; gapless is possible for legal documents. [Known, not re-verified] | **Number sequences** per scope (company, site); continuous or non-continuous. ECM needs BOM/formula number sequences set to *Automatic*. [MS-Learn ECM overview] |
| **Idempotency of postings** | Each posting creates its own document (material document, confirmation number + counter). Corrections are made by **reversal documents**, never by edit. The update task (V1/V2) with the enqueue lock prevents double posting of the same object. [Known, not re-verified] | Posting creates **journals** (picking list, route card, RAF), which are posted once. Corrections are made by negative or reversal journals. Status reversal is one step at a time. [MS-Learn reverse status] |
| **Period controls** | Posting period variant (OB52) for FI; **MM period** (MMPV/MMRV) for goods movements; CO period lock (OKP1) per business transaction. [Known, not re-verified] | **Fiscal calendar periods** with status *Open / On hold / Permanently closed*, and **module access** per period (for example allow only Inventory postings). Inventory close. [Known, not re-verified] |
| **Data validation** | Incompletion log, message control (warning→error), checking rules, **BAdIs** at save (for example BD_MFGORDER_CHECK_BEFORE_SAVE for production orders), validation/substitution in FI/CO. [SAP-KBA 3830738] | Table/field validations in code (extensions), **mandatory fields** via personalisation or extensions, posting checks, product **readiness checks** (ECM), CTP status Ready / Not ready. [MS-Learn] |

### Sources (cross-cutting)
- https://help.sap.com/saphelp_nw73/helpdata/en/41/7af4c5a79e11d1950f0000e82de14a/content.htm (SAP lock concept) [SAP-Help]
- https://help.sap.com/saphelp_nw73/helpdata/en/cf/21eebf446011d189700000e8322d00/content.htm (lock objects / enqueue function modules) [SAP-Help]
- https://help.sap.com/saphelp_nw73/helpdata/en/48/dfd498ab14280de10000000a42189c/content.htm (change documents, NW 7.3) [SAP-Help]
- https://userapps.support.sap.com/sap/support/knowledge/en/2586528 (long-text change not logged) [SAP-KBA]
- https://userapps.support.sap.com/sap/support/knowledge/en/1460780 (VERKBELEG) [SAP-KBA]
- https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/sysadmin/configure-manage-database-log [MS-Learn]
- https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/tasks/set-up-electronic-signatures [MS-Learn]
- https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/new-documented-credit-decision-dcd-solution-with-workflow-for-financial/ba-p/13431178 [Community]

---

## Where neither ERP has a native printing answer (key for the comparison)

| Printing need | SAP core | D365 SCM | Who fills it |
|---|---|---|---|
| **Ganging** (several customers' items on one sheet / run) | No. Nearest: co-product order (static BOM) or **Mill order combination (MILL_OC)** | No. Nearest: **planning item + co-products** in batch orders (static formula) | Print MIS / CPQ: PrintVis (on Business Central: "Job Ganging", "Best Fit Imposition"); aicomp VCPowerPack / IS Packaging (SAP, unconfirmed for ganging) |
| **Imposition / UPS / sheet layout** | No. Model as VC characteristics + BOM quantity formula | No. Model as configuration attributes + BOM line formula | Esko / prepress, PrintVis estimating, VCPowerPack |
| **Plates** (one set per job/colour, reusable for repeat jobs) | As PRT (material / equipment / document) or as a BOM component; no plate-set object | As a Tool resource or a BOM component; no plate object | Partner / custom |
| **Dies / cutting formes** (reusable, life in impressions) | **PRT equipment with counters** (closest native fit) | Tool resource + Asset Management counters (weaker) | Custom |
| **Artwork proof and customer sign-off** | DMS DIR + status network + digital signature + object links (generic, configured) | Attachments only; approval needs workflow / Power Automate / SharePoint | Esko WebCenter, Hybrid CLOUDFLOW, Kodak (integrated) |
| **Makeready vs running wastage** | Fixed-quantity BOM item + component / operation scrap % | Constant scrap + variable scrap; route scrap | Native enough |
| **Press sequencing by colour / size** | PP/DS setup matrix (native, advanced) | Job scheduling with priorities / capabilities; no setup matrix found **[uncertain]** | Native SAP PP/DS; partner APS for D365 |
