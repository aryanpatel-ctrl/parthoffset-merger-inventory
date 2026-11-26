# Full code audit — 2026-11-23

Read-only audit of the code, following each feature through frontend page → API → compat controller → service → schema. No tests were run and no code was changed. Ten auditors each covered one area. A second agent, a skeptic, re-checked every critical and high finding against the code; its verdict and any change to the severity are noted under the finding.

Severity: **C** critical · **H** high · **M** medium · **L** low.

## Summary

| Area | C | H | M | L |
|---|---|---|---|---|
| Masters and parent/child relations | 0 | 1 | 9 | 16 |
| DB schema and migrations | 0 | 0 | 5 | 13 |
| Order Received, Customer PO, Sales Order Booking | 0 | 3 | 10 | 10 |
| ArtWork, Job Sheet Preparation, Gang Jobs | 1 | 3 | 15 | 9 |
| Job Card and Production Planning | 0 | 0 | 10 | 15 |
| Inventory buying: MR, Review, RFQ, Quotation, PO, Gate Entry, GRN, QC, returns | 0 | 2 | 5 | 15 |
| Stock, Store inventory, Floor inventory, holds | 0 | 1 | 11 | 12 |
| Manufacturing, Shop Floor, QC, FG stock, Dispatch | 0 | 0 | 12 | 10 |
| Frontend cross-cutting quality | 0 | 1 | 11 | 12 |
| Backend cross-cutting quality | 0 | 0 | 10 | 10 |
| **Total** | 1 | 11 | 98 | 122 |

## Masters and parent/child relations

**How it works today**

Order masters (paper types, categories, order modes, clients with addresses, products, process options, machines, offset die/emboss/foils tools) are served by one generic compat factory, backend/src/compat/orders/masters/compat-masters.controller.ts (MasterSpec → platform service). It answers the old Mongo-shaped screens through master-shapes.ts. Suppliers, vendors (suppliers with the tooling role), paper and ink items go through compat/inventory/masters on SuppliersService and ItemsService (one items table per type). Setup masters (reasons, process types, floor people/employees, operation standards, shifts, organisation, routings, approval rules, number series, planning/storage policies, tools, system settings) sit under /inventory/* compat controllers.
Parent/child links work like this: product → category + client (composite FKs; the code carries the category code, so the category is fixed). Category ↔ paper types is many-to-many (category_paper_types). Paper item → paperTypeId lives in the JSON attributes, with no FK. Process option → categoryIds is a uuid[] with no FK. A tool takes its product, client and tooling supplier. A machine takes plant, department, job-worker supplier and operation kinds. The Process Master edits machines' operationKinds, the standard routing, and job-worker "places" (machines with outside=true).
Nothing is ever deleted: setStatus 0/1 everywhere, with audit records. Deactivation is almost never guarded or cascaded. Children keep pointing at inactive parents, and the consumers decide case by case whether inactive is acceptable.
Codes come from MasterCodesService (code_pattern.* settings, not shown on any screen) or are typed by hand. Uniqueness is enforced on code (and on name for category, paper type, process option and machine), but not on item names or client names.
The frontend master pages mix old-style ListingLayout pages (deactivation reason taken from the Reasons master by moduleName), newer Job-Sheet-style lists and plain Chakra tables. Several choice lists are still typed in the page code.

### MASTERS-01 [H] Process Options page never receives inactive options: Inactive tab always empty, deactivated option cannot be reactivated
*bug · both*

ProcessOptions.jsx loads `${k.path}?status=all&limit=500` and splits rows into Active/Inactive tabs client-side. The generic compat list maps status through platformListStatus, which turns '', 'all' and '1' into '1' (active only), so inactive options are never returned. Deactivating a lamination/coating/box style removes it from the page for good: the Inactive tab shows 'None inactive.' and there is no way to Activate it again from the UI. The same call shape is used by JobSheetPreparationUpdateForm (/lamination|/pesting|/coating?status=all) and JobCardGenerateForm (/coating?status=all, /lamination?status=all) to name options already chosen on an SOB, so an option deactivated after being used shows up unnamed or missing there. Inactive categories are also shown as 'A removed category' because categories are loaded with status=1 only.

Where: `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:56`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:62`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:61`, `backend/src/compat/admin/admin-shapes.ts:27`, `backend/src/compat/orders/masters/compat-masters.controller.ts:96`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:686`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:2598`

Fix: Use the dropdown route (dropdownStatus keeps 'all') or make the list honour status=all for readers holding the full read right; alternatively fetch status=1 and status=deleted separately. Load categories with status=all for labelling.

> Skeptic check: **confirmed**. I traced it end to end and found no guard anywhere that would refute it. ProcessOptions.jsx:56 calls `${k.path}?status=all&limit=500`, and every kind (lamination, coating, binding, pesting, emboss-type, foil-type, box-style, nvz-area, label-type) is served by the generic masterController through option() (compat-masters.controller.ts:214-228, 342-348). list() at :96 sends the status through pickerList, which leaves the query unchanged for a reader with the read right, and then through platformListStatus (admin-shapes.ts:26-31), which turns '', 'all' and '1' into '1'. ProcessOptionsService.list (process-options.service.ts:158) only skips the status filter when it receives the literal 'all'. For '1' it applies eq(status,1), so inactive rows never reach the page. The page splits rows client-side (r.status === 1 vs !== 1), so the Inactive tab is always 'None inactive.' and the Activate button (the r.status !== 1 branch of the toggle) can never show. No other frontend screen manages these masters: ProcessOptions is the only place routesRegistry registers. Re-creating an option with the same name is also blocked: create returns 409 'already exists (inactive: make it active again instead)' (process-options.service.ts:50). That makes deactivation a dead end in the UI. The only fix is the database or a hand-made API call to the 'dropdown' route or 'status=deleted'. Category labels are loaded with '/category?status=1' (ProcessOptions.jsx:59), so the 'A removed category' fallback for inactive categories is also confirmed. The secondary effect, where an option deactivated after use shows up unnamed on JobSheetPreparationUpdateForm.jsx:686-688 and JobCardGenerateForm.jsx:2598-2599, rests on the same call shape and is plausible. I did not trace how those forms resolve names, so it counts only as an extra impact. High is fair: an owner-mandated master cannot be fully managed from the UI.

### MASTERS-02 [M] New orders accept a product of an inactive category and an inactive paper type; the service method that checks both is dead code
*validation · backend*

CategoriesService.setStatus says an inactive category 'can't be chosen on new ones', and PaperTypesService says the same for paper types. OrdersService.values checks only that the product is active and belongs to the client. For the paper type it checks only that a category_paper_types row exists, with no status check on the category or the paper type. CategoriesService.assertPaperTypeAllowed does check both, but nothing calls it (grep: its definition is the only hit). Deactivating a category does not touch its products, so they stay active and orderable.

Where: `backend/src/modules/sales/orders.service.ts:148`, `backend/src/modules/sales/orders.service.ts:152`, `backend/src/modules/masters/categories.service.ts:114`, `backend/src/modules/masters/categories.service.ts:145`, `backend/src/modules/masters/paper-types.service.ts:58`

Fix: Call categories.assertPaperTypeAllowed (or equivalent status checks) from OrdersService when the product or paper type is newly chosen, and either refuse to deactivate a category that still has active products or warn and list them.

### MASTERS-03 [M] Deactivating a job-work supplier leaves its active place on the Process Master and then blocks every save of that process
*data-integrity · backend*

SuppliersService.setStatus changes only the supplier row. The job worker's place (a machines row with outside=true) stays active. ProcessMasterService.rowOf builds jobWorkers from active places, so the inactive supplier is still listed (its name blank on the form, because options.vendors holds only active suppliers). ProcessMaster.jsx formOf sends those jobWorkerIds back on every save. ProcessMasterService.set then throws '<name> is inactive' for that supplier, so no change to that process (needs, machines, standards) can be saved until someone notices and unticks the blank job worker.

Where: `backend/src/modules/masters/suppliers.service.ts:163`, `backend/src/modules/masters/process-master.service.ts:102`, `backend/src/modules/masters/process-master.service.ts:116`, `backend/src/modules/masters/process-master.service.ts:175`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:69`

Fix: When a supplier is deactivated, retire its job-worker places (setStatus 0), or have rowOf drop places whose supplier is inactive. In set(), skip suppliers that were already on the process instead of refusing them.

### MASTERS-04 [M] Supplier master payment terms are free text, but purchasing only honours the PAYMENT_TERMS codes, so typed terms are silently ignored
*consistency · both*

SupplierUpdateForm (and VendorUpdateForm) require payment terms as free text: 'Give the days (e.g. 90) or the terms in words (e.g. Net 30)'. SuppliersService stores any text. PoProposalService uses the supplier's terms only when they equal one of the hardcoded PAYMENT_TERMS codes (net_30, net_90 …). Otherwise it falls back to the default setting. A supplier saved with '90' or 'Net 30' therefore gets the default terms on draft POs, with no warning. The terms list itself is still a code array, not a master.

Where: `frontend/src/modules/master/pages/Supplier/SupplierUpdateForm.jsx:489`, `frontend/src/modules/master/pages/Supplier/SupplierUpdateForm.jsx:1153`, `frontend/src/modules/master/pages/Vendor/VendorUpdateForm.jsx:460`, `backend/src/modules/masters/suppliers.service.ts:96`, `backend/src/modules/purchasing/po-proposal.service.ts:144`, `backend/src/modules/purchasing/domain/payment-terms.ts:4`

Fix: Make payment terms a master (or at least a select fed from PAYMENT_TERMS), validate the supplier's value with paymentTermsOf on save, and migrate the existing free-text values.

### MASTERS-05 [M] A tool can be saved with a client that is not its product's client
*validation · both*

ToolsService.values copies the product's client only when the productId changes. In the else-if branch (product unchanged, client changed) it checks only that the new client is active, not that it owns the product. On the Tools page, changing the client keeps the selected product, because the filtered product list keeps p._id === form.productId. The save then stores clientId ≠ product.clientId, which breaks 'its client the product's' and repeat-order lookups by client. The old Offset Die/Emboss/Foils forms go through the same service path.

Where: `backend/src/modules/masters/tools.service.ts:56`, `backend/src/modules/masters/tools.service.ts:62`, `frontend/src/modules/master/pages/Tools/Tools.jsx:95`, `frontend/src/modules/master/pages/Tools/Tools.jsx:98`

Fix: Whenever a tool has a product, always derive clientId from the product (refuse a different client); on the form, clear the product when the client changes to another client.

### MASTERS-06 [M] Changing a product's client leaves its tools pointing at the old client
*data-integrity · backend*

ProductsService.update allows the client to change (activeClient check only). Tools keep their own copy of clientId, taken from the product when the tool was saved. Nothing follows the product change: there is no hook, and the only follower is items.followProduct, which handles the name and status of the finished-goods item. After the change, the tool lists ('Client Name' column, filter by clientId) show the old client for that product's dies and blocks.

Where: `backend/src/modules/masters/products.service.ts:198`, `backend/src/modules/masters/products.service.ts:233`, `backend/src/modules/masters/tools.service.ts:61`

Fix: Either refuse a client change on a product that has tools/orders, or update tools.clientId for that productId in the same transaction (and audit it).

### MASTERS-07 [M] The same master data is guarded by different rights on two routes
*security · backend*

Process types (operation_types) are created, renamed and deactivated by /process-master with machine_create/machine_update, and also by /inventory/process-types with routing_create/routing_update. Tools are edited by /inventory/tools with machine_create/machine_update, and also by /offset-die, /emboss-block and /foils-block with offsetDie_*/embossBlock_*/foilsBlock_*. A user who was denied offsetDie_update but holds machine_update can still change or deactivate offset dies through the Tools page. A routing-only user can deactivate process types that the Process Master (machine rights) owns.

Where: `backend/src/compat/orders/masters/compat-process-master.controller.ts:74`, `backend/src/compat/orders/masters/compat-process-master.controller.ts:126`, `backend/src/compat/inventory/stock/compat-floor-masters.controller.ts:103`, `backend/src/compat/inventory/stock/compat-floor-masters.controller.ts:116`, `backend/src/compat/inventory/stock/compat-tools.controller.ts:86`, `backend/src/compat/inventory/stock/compat-tools.controller.ts:99`, `backend/src/compat/orders/masters/compat-masters.controller.ts:351`

Fix: Pick one right code per master (e.g. a processType_* and per-kind tool rights) and apply it on every route that writes that table; retire the duplicate screens/routes once the new one is the standard.

### MASTERS-08 [M] New Client form forces a dead GST captcha step whose server routes always fail
*ui · both*

The backend's gst/getCaptcha and gst/getGSTDetails always throw 'GST verification through the GST portal is not available'. ClientUpdateForm still calls getCaptcha on mount and on every GSTIN focus, and swallows the error ('Silently handled'). It hides the whole details section (isDetailsVisible=false for a new client) behind a Captcha box that shows 'No Captcha', and the user must press Skip before any client field appears. That is a useless extra step on every new client, contrary to the action-oriented UI rule.

Where: `frontend/src/modules/master/pages/Client/ClientUpdateForm.jsx:119`, `frontend/src/modules/master/pages/Client/ClientUpdateForm.jsx:125`, `frontend/src/modules/master/pages/Client/ClientUpdateForm.jsx:140`, `frontend/src/modules/master/pages/Client/ClientUpdateForm.jsx:1330`, `backend/src/compat/orders/masters/compat-masters.controller.ts:414`

Fix: Remove the captcha/verify block and the gstService calls, and show the details section straight away (isDetailsVisible true); keep the server routes only if a real GST lookup is planned.

### MASTERS-09 [M] Machine form requires Cost Per Hour (and Department, Speed) although the server treats them as optional and the owner rule says no cost for now
*ui · frontend*

MachineUpdateForm's numberRule defaults to required, and costPerHour uses it with an isRequired label, so a machine cannot be saved without a cost per hour. Department and Machine Speed are required too. The backend (costPerHourOf, speedOf, departmentOf) accepts blanks. This is validation on one side only, and it contradicts 'No cost on manufacturing screens for now'.

Where: `frontend/src/modules/master/pages/Machine/MachineUpdateForm.jsx:173`, `frontend/src/modules/master/pages/Machine/MachineUpdateForm.jsx:196`, `frontend/src/modules/master/pages/Machine/MachineUpdateForm.jsx:217`, `frontend/src/modules/master/pages/Machine/MachineUpdateForm.jsx:567`, `backend/src/modules/masters/domain/production-masters.ts:114`

Fix: Hide or make optional the cost per hour field (pass required:false), and align the required set with the server (or make the server require what the factory really needs).

### MASTERS-10 [M] Item master allows exact duplicate items (same name and type), so stock and holds split across twins
*data-integrity · backend*

ItemsService.insert checks only the code. items has a unique index on (tenant, code) and nothing on name/type or on the paper attributes. Two 'Art Card 300 GSM 23x36 ITC' papers, or two inks of one name, can be created through Paper, Ink & Chemical, Other Materials or items typed on MR lines. Stock, reorder levels and firm holds then sit on two items. The Paper form only warns about a quality spelling that differs by case or spaces. Clients have no name check either, although suppliers get one through check-duplicates.

Where: `backend/src/modules/masters/items.service.ts:154`, `backend/src/db/schema/masters.ts:39`, `frontend/src/modules/master/pages/Paper/paperSpelling.js:4`

Fix: Refuse (or warn, as clients do for GSTIN) an active item of the same type with the same name; for paper compare quality+GSM+size+mill. Add a partial unique index on (tenant, item_type, lower(name)) where status=1 if a hard rule is wanted.

### MASTERS-11 [L] Success toasts with a title only (no message) on Process Options and Process Master
*toast · frontend*

ProcessOptions calls showSuccess(res?.message || 'Saved') and showSuccess(`${row.name} made active`) with one argument. ProcessMaster's raw toast calls for save, add and status changes pass a title with no description. This breaks the 'every toast has a title and a message' rule.

Where: `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:77`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:89`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:284`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:297`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:310`

Fix: Use showSuccess('Saved', <server message>) / toast({ title, description }) with both parts, as the other master pages do.

### MASTERS-12 [L] Offset Die / Emboss Block / Foils Block lists: wrong delete wording, generic 'Cancel This Record' dialog, no reason list, no way to reactivate
*ui · frontend*

The deleteMessage reads 'Deleting this Offset Die will cause errors in the backend. Do you want to proceed?', but the backend only deactivates. These pages pass no moduleName, so TableComponent's hardcoded deactivateNoun map and CustomAlertDialog treat them as a plain record ('Cancel This Record', 'Reason for deletion', the 'default' reasons). They use a red 'Deleted' toggle instead of ActiveInactiveTabs and have no ActivateRowButton, unlike Client, Category, Machine and the rest. The module lists in TableComponent and CustomAlertDialog are duplicated hardcoded arrays.

Where: `frontend/src/modules/master/pages/OffsetDie/OffsetDie.jsx:61`, `frontend/src/modules/master/pages/EmbossBlock/EmbossBlock.jsx:83`, `frontend/src/modules/master/pages/FoilsBlock/FoilsBlock.jsx:83`, `frontend/src/Admin/components/TableComponent.jsx:1156`, `frontend/src/Admin/components/CustomAlertDialog.jsx:91`

Fix: Give these lists moduleName (offsetDie, embossBlock, foilsBlock), a 'deactivated, can no longer be chosen' message, ActiveInactiveTabs and ActivateRowButton; derive the deactivation-noun list from one shared map.

### MASTERS-13 [L] Category list 'Used In Orders' column always shows 0
*bug · frontend*

Category.jsx renders row.usedInOrders, defaulting to 0. No backend list or shape returns usedInOrders (grep finds the field only in this file), so every category shows 0 orders, even those with hundreds.

Where: `frontend/src/modules/master/pages/Category/Category.jsx:44`

Fix: Either drop the column or have CategoriesService.list return a count of orders/products per category.

### MASTERS-14 [L] Paper form hardcodes the unit list while Ink & Chemical and Other Materials read the server's
*hardcoded · frontend*

PaperUpdateForm declares const UNITS = ['Sheets','Ream','Kg',…] (a copy of backend domain/units.ts). InkAndChemicalUpdateForm and OtherMaterials take units from useInventoryEnums. A unit added on the server will not appear on the Paper form, and units are still a code list rather than a master.

Where: `frontend/src/modules/master/pages/Paper/PaperUpdateForm.jsx:21`, `frontend/src/modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:26`, `frontend/src/modules/master/pages/OtherMaterials/OtherMaterials.jsx:38`, `backend/src/modules/masters/domain/units.ts:9`

Fix: Use useInventoryEnums().unitOptions on the Paper form too; later move units to a master table.

### MASTERS-15 [L] Choice lists still typed in page code (several mirror backend enums with different words)
*hardcoded · both*

Organisation.jsx KINDS lists 8 location kinds with the label 'Production Floor' (the server's LOCATION_KINDS says 'Production'). CategoryUpdateForm has its own PROCESS_FORMS copy. ProcessOptions has KINDS and lamination ROLES copies. PlanningPolicy has BUYING_TYPES, LOT_SIZINGS and REVIEWS copies. On the backend, FLOOR_ROLES (operator/assistant/helper/supervisor) and the category PROCESS_FORMS are code constants, not masters, and the floor-people options endpoint serves FLOOR_ROLES as if it were master data.

Where: `frontend/src/modules/master/pages/Organisation/Organisation.jsx:15`, `frontend/src/modules/master/pages/Category/CategoryUpdateForm.jsx:18`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:20`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:32`, `frontend/src/modules/master/pages/PlanningPolicy/PlanningPolicy.jsx:19`, `backend/src/modules/masters/floor-people.service.ts:33`, `backend/src/modules/masters/categories.service.ts:29`, `backend/src/core/org/location-kinds.ts:14`

Fix: Serve each list from an options endpoint (as reasons/tools/floor-people already do) and drop the page copies; move employee roles to a master (or the Reasons-style options table).

### MASTERS-16 [L] Process stage words defined four times with differing text
*duplicate-code · both*

There are four separate copies of the stage words. ProcessMasterService STAGE_LABELS has 'On the sheet (before die-cut / cutting)'. OperationTypesService has STAGE_WORDS (same words, custom stages only) and builtInStage, which says 'On the sheet' and 'On the pieces'. ProcessMaster.jsx has its own STAGES. The Process Types list therefore shows 'On the sheet' for built-in processes, while the Process Master and custom types show the longer wording.

Where: `backend/src/modules/masters/process-master.service.ts:31`, `backend/src/modules/masters/operation-types.service.ts:14`, `backend/src/modules/masters/operation-types.service.ts:158`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:31`

Fix: Keep one STAGE_LABELS in domain/operations.ts, use it in both services, and send stage options to the page.

### MASTERS-17 [L] Category/paper-type code derivation duplicated in the browser, with the tenant prefix hardcoded and size guessed from the name
*duplicate-code · both*

CategoryUpdateForm.getCategoryCodePreview and PaperTypeUpdateForm.getPaperTypeCodePreview re-implement STANDARD_CATEGORY_CODES and abbreviation() with small differences: the browser keeps punctuation that the server strips, so the preview can differ from the saved code. They hardcode Parth Offset's 'PARC-'/'PARPT-' prefixes, which master-shapes also hardcodes, while every other code prefix is a code_pattern setting. Both CategoryUpdateForm (line 238) and the backend (THREE_MEASURES/defaultSizeDimensions) choose 3 measures from the name 'box'/'catch cover'. That contradicts the owner's 'never decided from the category's name' rule.

Where: `frontend/src/modules/master/pages/Category/CategoryUpdateForm.jsx:35`, `frontend/src/modules/master/pages/Category/CategoryUpdateForm.jsx:238`, `frontend/src/modules/master/pages/PaperType/PaperTypeUpdateForm.jsx:20`, `backend/src/modules/masters/domain/categories.ts:13`, `backend/src/modules/masters/domain/categories.ts:50`, `backend/src/compat/orders/masters/master-shapes.ts:69`, `backend/src/compat/orders/masters/master-shapes.ts:82`

Fix: Add a next-code/preview route for categories and paper types (as client/product have), make the display prefix a setting, and default size measures to 2 unless chosen.

### MASTERS-18 [L] Two copies of the location/ISO helpers and of the GST/phone rules, with subtle differences
*duplicate-code · backend*

master-shapes.ts (clients) and old-masters.ts (suppliers/vendors) each hold the same India state ISO table and countryObject/stateObject/cityObject/placeName. They differ in small ways: iso2 is undefined in one and '' in the other, and city is { name } in one and { id, name } in the other, so client and supplier forms receive differently shaped objects. NEEDS_GSTIN is declared in both suppliers.service.ts and old-masters.ts, and SupplierUpdateForm has a third copy as GST_REQUIRED. SuppliersService repeats the PHONE regex and the email check instead of using common/fields checkPhone/checkEmail, as ClientsService does.

Where: `backend/src/compat/orders/masters/master-shapes.ts:107`, `backend/src/compat/inventory/masters/old-masters.ts:34`, `backend/src/compat/inventory/masters/old-masters.ts:242`, `backend/src/modules/masters/suppliers.service.ts:17`, `backend/src/modules/masters/suppliers.service.ts:19`, `frontend/src/modules/master/pages/Supplier/SupplierUpdateForm.jsx:48`

Fix: Move the location helpers to one compat module and the GST/phone rules to common/fields or domain/parties, and reuse them.

### MASTERS-19 [L] N+1 reads on Other Materials and Routings lists (Other Materials also silently capped)
*performance · backend*

CompatOtherItemsController.list calls items.get once per row (2 queries each) for up to 500 rows per type × 3 types. Anything beyond 500 per type is dropped without paging or a message. CompatRoutingsController.list calls routings.get per routing (catalogue + header + steps, about 4 queries) for up to 5000 rows.

Where: `backend/src/compat/inventory/masters/compat-other-items.controller.ts:42`, `backend/src/compat/inventory/masters/compat-other-items.controller.ts:44`, `backend/src/compat/inventory/stock/compat-rules-routings.controller.ts:143`

Fix: Use itemRecords(ctx, ids) (batched) for other items with real paging; read routing steps for all listed routings in one query.

### MASTERS-20 [L] Compat product and tool edits drop the edit reason that every other master records
*consistency · backend*

The generic PUT extracts reasonOf(body) and passes it to spec.update. PAPER_TYPE, CATEGORY, MACHINE, ORDER_MODE, CLIENT and the options forward it. PRODUCT (s.update(ctx, id, productBody(...))) and tool() (s.update(ctx, id, toolBody(...))) ignore it, so the change document of a product or die edit has no reason. productInput does not map reason either.

Where: `backend/src/compat/orders/masters/compat-masters.controller.ts:287`, `backend/src/compat/orders/masters/compat-masters.controller.ts:334`, `backend/src/compat/orders/masters/compat-masters.controller.ts:158`

Fix: Pass `{ ...input, reason }` in the PRODUCT and tool update specs.

### MASTERS-21 [L] Process Master standards: a plant row sent with all figures blank is kept with its old figures
*bug · backend*

In CompatProcessMasterController.save, the plantId is pushed into `keep` before the all-blank check `continue`s. An existing row whose figures were all cleared is therefore neither updated nor removed and keeps the old speed and waste. The current page blocks blank rows ('Give at least one figure.'), so only API clients or a future form hit this.

Where: `backend/src/compat/orders/masters/compat-process-master.controller.ts:112`, `backend/src/compat/orders/masters/compat-process-master.controller.ts:113`, `backend/src/compat/orders/masters/compat-process-master.controller.ts:116`

Fix: Push to `keep` only when the row has figures (so a blank row removes the old one), or refuse an all-blank row.

### MASTERS-22 [L] Newer master screens deactivate without a reason from the Reasons master
*consistency · frontend*

The ListingLayout masters ask 'Reason for deactivation' from the record_cancel reasons (owner 2026-11-22). Other Materials sends the hardcoded reason 'Not used now'. Process Options, Tools ('worn out or lost: never reused again'), Employees, Shifts, Routings and Process Master post status with no reason, so the backend records 'Deactivated on the screens' or nothing.

Where: `frontend/src/modules/master/pages/OtherMaterials/OtherMaterials.jsx:79`, `frontend/src/modules/master/pages/ProcessOptions/ProcessOptions.jsx:88`, `frontend/src/modules/master/pages/Tools/Tools.jsx:142`, `frontend/src/modules/master/pages/FloorPeople/FloorPeople.jsx:145`, `frontend/src/modules/master/pages/Shifts/Shifts.jsx:60`, `frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx:308`

Fix: Reuse the CustomAlertDialog/useReasons('record_cancel', { document }) prompt on these screens, and add their documents to REASON_DOCUMENTS.

### MASTERS-23 [L] Machine placeKind can never change and is missing from list rows (pick field always 'machine')
*bug · backend*

MachinesService.update never reads input.placeKind, and FIELDS omits it. The kind fixed at create stays even when supplierId is set later, yet the Machine master list filters realOnly by placeKind. list() selects neither placeKind nor departmentId, so oldMachine falls back to placeKind 'machine' and departmentId null for every list row. The MACHINE spec still advertises placeKind as a pick field for forms choosing a press.

Where: `backend/src/modules/masters/machines.service.ts:88`, `backend/src/modules/masters/machines.service.ts:226`, `backend/src/modules/masters/machines.service.ts:303`, `backend/src/compat/orders/masters/compat-masters.controller.ts:295`, `backend/src/compat/orders/masters/master-shapes.ts:380`

Fix: Select placeKind and departmentId in list(); on update derive placeKind from supplierId (job_worker) or accept it from input.

### MASTERS-24 [L] Master code patterns (client, product, supplier, machine, item, employee) are settings with no screen
*hardcoded · backend*

MasterCodesService defines code_pattern.client/product/supplier/machine/floorPerson/item.* as tenant settings. The System Settings screen excludes every code_pattern.* key ('internal'), and Number Series covers document numbers only. A factory cannot change PARC/PRD/SUP patterns without an API call, which goes against configuration over hardcoding.

Where: `backend/src/compat/inventory/stock/compat-system-settings.controller.ts:208`, `backend/src/modules/masters/masters.module.ts:84`, `backend/src/compat/inventory/stock/compat-number-series.controller.ts:21`

Fix: List the master code patterns on the Number Series screen (with their {CAT} part), with the same preview and next-number display.

### MASTERS-25 [L] Unused imports, an unused service method and misleading or orphan comments in the masters
*dead-code · backend*

OPERATION_KINDS is imported but unused in routings.service.ts and operation-standards.service.ts (tsc --noUnusedLocals). CategoriesService.assertPaperTypeAllowed has no caller. The CATEGORY spec's `rows: async (ctx, rows) => rows` carries a comment claiming each category is read for its paper types. There is an orphan doc comment above departmentOf in machines.service.ts:144, a duplicated comment at machines.service.ts:224-225, and an orphan doc comment at compat-floor-masters.controller.ts:231.

Where: `backend/src/modules/masters/routings.service.ts:12`, `backend/src/modules/masters/operation-standards.service.ts:9`, `backend/src/modules/masters/categories.service.ts:145`, `backend/src/compat/orders/masters/compat-masters.controller.ts:175`, `backend/src/modules/masters/machines.service.ts:144`, `backend/src/compat/inventory/stock/compat-floor-masters.controller.ts:231`

Fix: Remove the unused imports and the identity `rows`, wire or delete assertPaperTypeAllowed (see MASTERS-02), and fix the orphan comments.

### MASTERS-26 [L] Employee edits refuse a department or work centre the person already holds once it is inactive (machines allow it)
*validation · backend*

FloorPeopleService.departmentOf and workCentresOf refuse any inactive department or machine, even one already on the person. MachinesService.departmentOf accepts the one it had. The Employees form sends the whole workCentreIds list when any box changes. Ticking a new machine for someone who still holds a since-retired place therefore fails with '<machine> is inactive' until the old one is unticked.

Where: `backend/src/modules/masters/floor-people.service.ts:74`, `backend/src/modules/masters/floor-people.service.ts:99`, `backend/src/modules/masters/machines.service.ts:151`, `frontend/src/modules/master/pages/FloorPeople/FloorPeople.jsx:138`

Fix: Pass the person's current department and work centres to the checks and allow those to stay (as machines do), refusing only newly added inactive ones.

## DB schema and migrations

**How it works today**

There are 168 tables, defined in 25 Drizzle files under backend/src/db/schema and exported from index.ts. All 167 tenant tables have row-level security forced, each with a policy (checked live in parthoffset_dev on port 5432). Nearly every reference is a composite (tenant_id, id) foreign key, as core.ts:9-10 says it should be.

Every business document (MR, PO, GRN, JC, OPC, PRD, FQC, DSP and the rest) shares its id with a row in `documents`. That row holds the number, unique on (tenant, doc_type, number), and the text status. Status changes only through DocumentService and the lifecycle, so documents.status has no CHECK.

Stock is an append-only ledger: material_documents, then stock_movements (numeric(18,3), with a reversal per movement), then stock_balances. Balances are keyed by lot (location x item x batch x stock_type x special_stock x special_ref) and never go below zero.

MR lines feed rfq_lines and po_lines, which feed grn_lines and purchase_return_lines. The newer child tables of mr_lines all use ON DELETE CASCADE: mr_line_lots, mr_line_pegs, supply_moves and alternative lines.

Manufacturing runs job_cards -> job_card_submissions -> operation_cards -> operation_card_rows (waste, materials, timers) -> production_receipts -> fg_quality_checks -> fg_moves and dispatch.

The journal and the files agree: 180 entries, 0000-0179, no gaps or duplicates, timestamps rising, all applied in dev. The live DB matches the TS schema except for 6 constraints that exist only in migrations. Drizzle snapshots stop at 0121, so 0122-0179 were written by hand.

No table is orphaned, and no code still uses the dropped BOM or material-rule tables. The dev data has no dangling ids today.

The weak spots:
- columns with no foreign key
- choice lists hard-coded in CHECK constraints
- references to masters stored as names or codes
- no index for the special-stock lookups that the job and finished-goods queries depend on

### SCHEMA-01 [M] Drizzle snapshots stop at 0121 and the TS schema lacks 6 constraints that the migrations create
*schema · db*

backend/drizzle/meta ends at 0121_snapshot.json, but migrations run to 0179. The 58 migrations after 0121 were hand-written without snapshots: for example supply_moves, fg_moves and operation_types are not in 0121_snapshot.json. `npm run db:generate` (drizzle-kit generate, package.json:13) diffs the TS schema against the last snapshot. It would emit CREATE/ALTER for every object added since 0121, and that migration fails on a live DB.

Six constraints are also in the DB but not declared in the TS schema:
- operation_cards_corrects_fk (0135:9)
- production_receipts_rework_card_fk (0135:12)
- categories_process_form (0159:10)
- process_options_role (0159:17)
- machines_place_kind (0160:7)
- machines_department_fk (0160:11)

A baseline regenerated from TS, or a fresh DB built with push, would silently lack these two FKs and four CHECKs.

Where: `backend/drizzle/meta/0121_snapshot.json:1`, `backend/package.json:13`, `backend/src/db/schema/manufacturing.ts:93`, `backend/src/db/schema/manufacturing.ts:225`, `backend/src/db/schema/order-masters.ts:41`, `backend/src/db/schema/order-masters.ts:194`, `backend/src/db/schema/production-masters.ts:92`, `backend/src/db/schema/production-masters.ts:94`, `backend/drizzle/0135_rework_reprint.sql:9`, `backend/drizzle/0159_master_driven_processes.sql:10`, `backend/drizzle/0160_machine_kind_department.sql:7`

Fix: Declare the 6 constraints in the TS tables: foreignKey for corrects_id, rework_card_id and department_id, and check for process_form, role and place_kind. Then produce an up-to-date snapshot, for example with drizzle-kit generate against a scratch DB at 0179, keeping only the snapshot. Add a CI check that `drizzle-kit generate` produces an empty diff.

### SCHEMA-02 [M] No index for lookups by special-stock owner (job / order) on stock_movements and stock_balances
*performance · db*

The job's WIP, the job cost, FG stock and dispatch all filter the ledger by `special_stock = 'job'|'order' and special_ref = <card/order id>`, with no item or location given. The only index containing special_ref is stock_movements_lot (stock.ts:74), and there it is the 7th column. stock_balances has only its PK (location first) and the item and plant indexes. So every one of these queries scans the whole ledger.

manufacturing-reports.service.ts:63 does this inside a correlated subquery per job card row, so the job report is N full scans of stock_movements, the largest table.

Where: `backend/src/db/schema/stock.ts:74`, `backend/src/db/schema/stock.ts:101`, `backend/src/modules/manufacturing/job-cost.service.ts:89`, `backend/src/modules/manufacturing/production-job.service.ts:349`, `backend/src/modules/manufacturing/manufacturing-reports.service.ts:63`, `backend/src/modules/manufacturing/manufacturing-reports.service.ts:173`, `backend/src/modules/manufacturing/fg-stock.service.ts:79`, `backend/src/modules/dispatch/dispatch.service.ts:238`, `backend/src/compat/orders/dispatch/compat-dispatch.controller.ts:132`

Fix: Add partial indexes:
- index('stock_movements_special').on(tenantId, specialStock, specialRef, movementType).where(specialStock <> '')
- index('stock_balances_special').on(tenantId, specialStock, specialRef).where(specialStock <> '')

### SCHEMA-04 [M] Many reference columns in manufacturing, dispatch and purchasing have no foreign key
*data-integrity · db*

core.ts:9-10 says references between tenant tables use composite foreign keys, yet these id columns have none. A wrong id or a removed parent leaves a silent dangling row; the dev data has none yet. The same tables protect their sibling columns, which makes the gaps inconsistent.
- fg_moves: item_id, storage_location_id, order_id, to_order_id and material_doc_id. Only the doc and plant FKs exist.
- production_receipt_lines: sob_id, order_id, item_id
- operation_card_row_materials: mr_id, mr_line_id, item_id
- operation_card_rows: not_accounted_reason_id and over_waste_reason_id, while operation_card_row_waste.reason_id has an FK
- fg_quality_check_lines: order_id, item_id, check_list_id
- process_quality_checks: check_list_id, inspector_id
- job_work_challan_lines: mr_line_id, store_location_id
- customer_return_lines: dispatch_line_id, order_id, batch_id
- po_lines.rfq_line_id
- purchase_orders: review_id, rfq_id
- review_awards: rfq_line_id, supplier_id
- material_issues: issued_to, operator_id

material_issues.operator_id is not validated in the service either. The compat layer resolves it against users (compat-stock-documents.controller.ts:236), while every other operator column points at floor_people.

Where: `backend/src/db/schema/manufacturing.ts:644`, `backend/src/db/schema/manufacturing.ts:262`, `backend/src/db/schema/manufacturing.ts:194`, `backend/src/db/schema/manufacturing.ts:149`, `backend/src/db/schema/manufacturing.ts:319`, `backend/src/db/schema/manufacturing.ts:775`, `backend/src/db/schema/manufacturing.ts:551`, `backend/src/db/schema/dispatch.ts:193`, `backend/src/db/schema/purchasing.ts:382`, `backend/src/db/schema/purchasing.ts:311`, `backend/src/db/schema/purchasing.ts:284`, `backend/src/db/schema/stock-documents.ts:85`, `backend/src/compat/inventory/stock/compat-stock-documents.controller.ts:236`

Fix: Add composite foreignKey({columns:[tenantId, col], foreignColumns:[parent.tenantId, parent.id]}) for each column. Point the reason columns at reasons and the operator at floor_people, or decide that it is a user and name the column that way. Make batch_id deferrable, as job_sheet_batches_batch_fk is.

### SCHEMA-05 [M] Process Options are referenced by id in some columns and by name text in others
*consistency · both*

sales_order_bookings stores binding_id and pesting_id as FKs to process_options, and emboss types as uuid[]. Box style and label type are stored as the option's name text instead: sales.ts:172,174 and products.box_style at order-masters.ts:152. NVZ areas are stored as names in artworks.nvz text[]. All of these are Process Options kinds (migrations 0164 and 0174), and sob.service.ts:200 checks only the name at write time.

process-options.service.ts:82 lets the master rename an option. After a rename, existing SOBs, products and artworks keep the old name. The product's repeat spec no longer matches the list, and any filter or report by option misses them. Deactivation is not protected by a foreign key either.

Where: `backend/src/db/schema/sales.ts:172`, `backend/src/db/schema/sales.ts:174`, `backend/src/db/schema/sales.ts:193`, `backend/src/db/schema/order-masters.ts:152`, `backend/src/db/schema/artwork.ts:33`, `backend/src/modules/sales/sob.service.ts:200`, `backend/src/modules/masters/process-options.service.ts:82`

Fix: Store box_style_id, label_type_id and nvz_ids (uuid / uuid[]) referencing process_options, as binding_id does. Backfill them by name in one migration, and render the name with a join.

### SCHEMA-06 [M] Choice lists are hard-coded in CHECK constraints instead of coming from masters
*hardcoded · both*

Several lists that the owner wants as masters or settings are baked into DB CHECKs:
- floor_people_role ('operator','assistant','helper','supervisor')
- material_requisitions_urgency ('normal','high','critical')
- operation_cards_units ('Sheets','Pcs')
- operation_requirements material_types and tools arrays
- items_item_type
- reasons_kind

reasons_kind had to be dropped and re-added in 0163, 0166, 0169, 0177, 0178 and 0179 just to add one kind each time. The same concept also has two spellings: operation cards use 'Sheets'/'Pcs', but machines_speed uses 'sheets'/'pieces' (production-masters.ts:138), so code has to translate between them (machines.service.ts:129).

Where: `backend/src/db/schema/production-masters.ts:322`, `backend/src/db/schema/stock-requisitions.ts:57`, `backend/src/db/schema/manufacturing.ts:116`, `backend/src/db/schema/production-masters.ts:138`, `backend/src/db/schema/production-masters.ts:68`, `backend/src/db/schema/masters.ts:40`, `backend/src/db/schema/production-masters.ts:272`, `backend/drizzle/0179_supply_moves.sql:29`

Fix: Move the floor-person role and the MR urgency to master or settings rows (Process Options or Reasons style), with an FK or code lookup. Use one unit vocabulary from a units master. Keep only true code-level enums as CHECKs.

### SCHEMA-03 [L] Foreign-key child columns that are queried have no index
*performance · db*

These columns are filtered or joined on, but no index leads with them, with or without tenant_id first. Each one is a seq scan, and a seq scan of the child table on every parent delete or cascade:
- production_receipt_operations.receipt_id (ON DELETE CASCADE): inArray at production-receipt.service.ts:148,151
- artwork_decisions.artwork_id: artwork.service.ts:119,443 and artwork-approval.service.ts:116,127
- artwork_tokens.artwork_id: artwork.service.ts:410,442
- process_step_tokens.step_id: process-steps.service.ts:429,623,722
- process_steps.artwork_id: process-steps.service.ts:212
- orders_received.customer_po_id: customer-pos.service.ts:158
- fg_quality_checks.card_id: manufacturing-reports.service.ts:60-61
- material_issue_lines.mr_line_id: material-issue.service.ts:496-498
- mr_lines.alternative_of (self FK with ON DELETE CASCADE)

Where: `backend/src/db/schema/manufacturing.ts:709`, `backend/src/db/schema/artwork.ts:142`, `backend/src/db/schema/artwork.ts:112`, `backend/src/db/schema/process-steps.ts:139`, `backend/src/db/schema/process-steps.ts:54`, `backend/src/db/schema/sales.ts:77`, `backend/src/db/schema/manufacturing.ts:295`, `backend/src/db/schema/stock-documents.ts:115`, `backend/src/db/schema/stock-requisitions.ts:110`

Fix: Add an index on (tenant_id, <column>) for each one: receipt_id, artwork_id (decisions and tokens), step_id (tokens), process_steps.artwork_id, customer_po_id, fg_quality_checks.card_id, material_issue_lines.mr_line_id and mr_lines.alternative_of.

### SCHEMA-07 [L] Units and payment terms are free text checked against code lists, with no master table
*hardcoded · both*

These columns hold free text, checked only against hard-coded lists:
- units: items.stock_uom, items.rate_uom, item_uoms.uom and every *_uom column
- payment terms: suppliers.payment_terms, rfqs.payment_terms, purchase_orders.payment_terms

The lists live in backend/src/modules/masters/domain/units.ts:9 and modules/purchasing/domain/payment-terms.ts:6, and are repeated in frontend/src/config/inventoryConstants.js:108 and the UNITS array in PaperUpdateForm.jsx:21. Adding a unit or a payment term needs a deploy on both sides, and the two copies can drift. This is a known open item (settings-not-typed), listed here for completeness.

Where: `backend/src/db/schema/masters.ts:20`, `backend/src/db/schema/masters.ts:54`, `backend/src/db/schema/purchasing.ts:19`, `backend/src/db/schema/purchasing.ts:319`, `backend/src/modules/masters/domain/units.ts:9`, `backend/src/modules/purchasing/domain/payment-terms.ts:6`, `frontend/src/config/inventoryConstants.js:108`, `frontend/src/modules/master/pages/Paper/PaperUpdateForm.jsx:21`

Fix: Add uoms (code, label, decimals) and payment_terms (code, label, days) master tables per tenant. Reference them by code with an FK, and have the forms load the lists from an endpoint.

### SCHEMA-08 [L] A reason is stored four different ways across tables
*consistency · db*

Reasons master entries are referenced in four ways:
- by FK reason_id: downtime_entries, job_reprints, operation_card_row_waste, fg_quality_check_lines.reject_reason_id
- by lower-case code text: fg_moves.reason_code, stock_adjustments.reason_code, customer_returns.reason_code, material_requisitions.purpose_category, grn_inspection_lines.rejection_reason
- by label text: supply_moves.reason (incoming-supply.service.ts:148,164)
- by id with no FK: operation_card_rows.not_accounted_reason_id and over_waste_reason_id

Reports cannot join reasons in one way. The code columns have no referential guard, and the label text loses the code altogether.

Where: `backend/src/db/schema/manufacturing.ts:401`, `backend/src/db/schema/manufacturing.ts:653`, `backend/src/db/schema/stock-control.ts:163`, `backend/src/db/schema/dispatch.ts:176`, `backend/src/db/schema/stock-requisitions.ts:29`, `backend/src/db/schema/receiving.ts:143`, `backend/src/db/schema/purchasing.ts:452`, `backend/src/modules/purchasing/incoming-supply.service.ts:148`

Fix: Standardise on reason_id with a composite FK to reasons. Keep a frozen reason_label or note column where the words at that time matter. Backfill the code columns by (kind, upper(code)).

### SCHEMA-09 [L] machines.department text duplicates department_id and goes stale when a department is renamed
*duplicate-code · backend*

machines keeps both department_id (FK) and department (the name copied in). Renaming a department (people-masters.service.ts:51) updates only departments.name. The machines list still returns and searches the old text (machines.service.ts:301,305). values() also still accepts a typed `department` (machines.service.ts:124), which can disagree with department_id.

Where: `backend/src/db/schema/production-masters.ts:90`, `backend/src/modules/masters/machines.service.ts:124`, `backend/src/modules/masters/machines.service.ts:301`, `backend/src/modules/users/people-masters.service.ts:51`

Fix: Drop machines.department. Join departments for the name in the list and the search, and stop accepting the typed department.

### SCHEMA-10 [L] mr_lines.reordered_qty is a dead column, and its name is reused for a computed value
*dead-code · db*

The schema comment says the column is 'No longer read or written'. Every reader derives the cover from re-order MR lines instead. reservation.service.ts:176 names that computed value `reordered_qty` in its SQL (coalesce(cover.q,0) as reordered_qty), which reads as if it came from the column. The same cover SQL is duplicated in reservation.service.ts:181-185 and procurement-quantities.service.ts:276-280.

Where: `backend/src/db/schema/stock-requisitions.ts:104`, `backend/src/modules/stock/reservation.service.ts:176`, `backend/src/modules/purchasing/procurement-quantities.service.ts:276`

Fix: Drop the column in a migration. Rename the SQL alias to reorder_cover, and make reservation.service call procurement.reorderCover or a shared SQL fragment.

### SCHEMA-11 [L] Enum-like text and integer status columns written by code have no CHECK, while their siblings do
*validation · db*

stock_movements.stock_type and stock_balances.stock_type are part of the lot key and the PK, yet have no CHECK. special_stock beside them is checked (stock.ts:75,102). A typo would quietly create a separate lot.

These text columns also have no CHECK: mr_lines.decision, material_requisitions.mr_type, po_lines.status, quotes.status, rfq_suppliers.status and response, approval_requests.status, stock_adjustments.adjustment_type.

The integer status is checked only on items and suppliers (masters.ts:41,103). The other 26 master tables accept any integer: machines, reasons, tools, clients, products and the rest.

The MR line quantities quantity, approved_qty and review_qty have no >= 0 or > 0 guard. buy_qty, mr_line_lots, mr_line_pegs and supply_moves all have one.

Where: `backend/src/db/schema/stock.ts:53`, `backend/src/db/schema/stock.ts:91`, `backend/src/db/schema/stock-requisitions.ts:79`, `backend/src/db/schema/stock-requisitions.ts:73`, `backend/src/db/schema/stock-requisitions.ts:99`, `backend/src/db/schema/purchasing.ts:408`, `backend/src/db/schema/masters.ts:41`

Fix: Add the CHECKs:
- stock_type in ('unrestricted','quality','blocked') on movements, balances, count, adjustment and transfer lines
- decision, mr_type and po_lines.status lists
- status in (0,1) on the masters
- quantity > 0, approved_qty >= 0 and review_qty > 0 on mr_lines

### SCHEMA-12 [L] dispatch_lines unique index does not stop duplicate lines for orders without batches
*data-integrity · db*

dispatch_lines_order_batch is UNIQUE (dispatch_id, order_id, batch_id), and batch_id is NULL for every order without batches. PostgreSQL 14 (the dev server) treats NULLs as distinct, so the DB lets two lines for the same order go on one challan. Only the service check (dispatch.service.ts:179-182) prevents it.

Where: `backend/src/db/schema/dispatch.ts:92`, `backend/src/modules/dispatch/dispatch.service.ts:179`

Fix: Replace it with a unique expression index on (tenant_id, dispatch_id, order_id, coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)), as notifications_event_user and the other coalesce indexes already do.

### SCHEMA-13 [L] job_work_bills is still writable through live endpoints, although supplier bills are kept out of the platform
*dead-code · backend*

JobWorkChallanDoc.jsx:29-30 says the job worker's bill is not entered here, following the owner's no-purchase-invoice rule. The table and its write paths remain:
- POST /:id/bills and /:id/bills/:billNo/cancel (compat-job-work.controller.ts:149-163)
- addBill and cancelBill (job-work.service.ts:361-388)

Any client can still record supplier bills with amount and GST.

Where: `backend/src/db/schema/manufacturing.ts:593`, `backend/src/compat/orders/production/compat-job-work.controller.ts:149`, `backend/src/modules/manufacturing/job-work.service.ts:361`, `frontend/src/modules/manufacturing/pages/JobWorkChallanDoc.jsx:29`

Fix: Remove the two POST routes and the addBill and cancelBill methods. Keep the table read-only for the bills recorded before.

### SCHEMA-14 [L] A paper item's Paper Type is a foreign key hidden in JSON
*data-integrity · db*

items.attributes->>'paperTypeId' (backfilled by 0170 and 0171) is joined as a real relation in three places:
- ink-calculator.service.ts:106
- job-sheet.service.ts:511
- the paper alternatives lookup at mr.service.ts:328

It has no FK and no index. The ::uuid cast in the joins also throws if a bad value ever gets into the JSON.

Where: `backend/src/db/schema/masters.ts:33`, `backend/drizzle/0170_paper_item_types.sql:1`, `backend/src/modules/production/ink-calculator.service.ts:106`, `backend/src/modules/production/job-sheet.service.ts:511`, `backend/src/modules/stock/mr.service.ts:328`

Fix: Promote it to an items.paper_type_id uuid column with a composite FK to paper_types and an index on (tenant_id, paper_type_id) where item_type = 'paper'. Backfill from attributes.

### SCHEMA-15 [L] Some foreign keys point at the generic documents table instead of the typed table
*data-integrity · db*

These FKs point at documents, so any document type satisfies them:
- grns.gate_entry_id references documents, not gate_entries (receiving.ts:62)
- material_issues.mr_id references documents, not material_requisitions (stock-documents.ts:102)
- stock_movements.material_doc_id references documents, not material_documents (stock.ts:79)
- job_card_rows.artwork_id and process_steps.artwork_id reference documents, not artworks

The gate entry and the GRN also point at each other (grns.gate_entry_id and gate_entries.grn_id), so the same link is stored twice and must be kept in step.

Where: `backend/src/db/schema/receiving.ts:62`, `backend/src/db/schema/receiving.ts:402`, `backend/src/db/schema/stock-documents.ts:102`, `backend/src/db/schema/stock.ts:79`, `backend/src/db/schema/production.ts:314`

Fix: Point each FK at its typed table: gate_entries, material_requisitions, material_documents and artworks. Keep one direction of the gate entry / GRN link, or add a CHECK or trigger that the two agree.

### SCHEMA-16 [L] Three foreign keys skip tenant_id, against the tenant-safe rule
*security · db*

Foreign-key checks bypass RLS (core.ts:9-10), so every tenant reference is meant to be composite. Three are single-column:
- approval_decisions.request_id references approval_requests(id)
- event_handler_runs.event_id references outbox_events(id)
- data_move_ids.run_id references data_move_runs(id)

A row could then point at another tenant's parent. approval_decisions is the only one on a user path.

Where: `backend/src/db/schema/access.ts:85`, `backend/src/db/schema/integration.ts:32`, `backend/src/db/schema/data-move.ts:39`

Fix: Add unique(tenant_id, id) on approval_requests and outbox_events, and replace the FKs with composite (tenant_id, x) ones.

### SCHEMA-17 [L] Quantity precision differs along the same flow
*consistency · db*

Manufacturing quantities are numeric(14,3): operation_cards planned_in and planned_out, operation_card_rows good and waste, production_receipt_lines, fg_quality_check_lines and fg_moves. They post into the ledger at numeric(18,3). Job demand lines and Job Card materials are numeric(18,6) but become mr_lines at numeric(18,3), so a rounding step sits between the calculation and the MR.

Where: `backend/src/db/schema/manufacturing.ts:80`, `backend/src/db/schema/manufacturing.ts:650`, `backend/src/db/schema/production.ts:388`, `backend/src/db/schema/production.ts:463`, `backend/src/db/schema/stock-requisitions.ts:73`, `backend/src/db/schema/stock.ts:57`

Fix: Use numeric(18,3) for every stock-unit quantity. Keep (18,6) only where it is intentional, and round explicitly in one helper when demand becomes MR lines.

### SCHEMA-18 [L] Stale and misplaced schema comments
*dead-code · db*

- masters.ts:26-27 points to stock item_reorder_rules, a table that does not exist. Reorder levels live in material_planning_policies.
- stock.ts:110-116 is an orphan JSDoc about the removed reorder rules, stacked on the policies' JSDoc.
- manufacturing.ts:14-18 documents job_card_submissions but sits above the PlannedCost interface.
- manufacturing.ts:275 is an orphan doc line.

Where: `backend/src/db/schema/masters.ts:26`, `backend/src/db/schema/stock.ts:110`, `backend/src/db/schema/manufacturing.ts:14`, `backend/src/db/schema/manufacturing.ts:275`

Fix: Delete or move the comments so each one sits on its own table or interface, and point the reorder note at material_planning_policies.

## Order Received, Customer PO, Sales Order Booking

**How it works today**

Customer PO (/compat/admin/customer-pos -> CustomerPosService) is saved as 'received' with product lines (product, paper type, pieces, rate, delivery). It can be changed only while received, cancelled once no live Order is on it, and Accept makes one Order per line that has no order_id yet. Each Order goes through OrdersService.create with the PO's rate and paper type and an ETC worked out from the delivery date.
An Order taken directly (OrderReceivedForm -> PUT/POST /compat/admin/order-received -> sales-input.orderInputOf -> OrdersService) has one product per order. Several products make several orders. A PO number makes or joins the client's Customer PO through joinCustomerPo, which adds a line carrying order_id even to a PO that is still 'received'. Duplicate PO+product is a 409 DUPLICATE_PO that the form confirms. Numbering comes from the document registry (OR-{#}, CPO-{YYYY}-{####}, SOB-{#}).
Completing an Order (OrderDoc 'Complete order', or the form's Order Status select) runs OrderFlowService.completeOrder: a lead-time check (DUE_TOO_SOON), a credit-limit check (CREDIT_LIMIT, released with the orderreceivedreport_credit right), then markComplete and SobService.createForOrder. A repeat order's SOB copies the product's last approved SOB.
The SOB form (old style) saves the process through compat sobInputOf -> SobService.update. Rate and artwork number typed there are written back to the Order. Completing the SOB submits it to the workflow: with no rule it is approved at once (revision V01). OrderFlowService.approved then teaches the product its specs and runs runSobCompleted, and ArtworkModule creates the ArtWork from that hook. An approved SOB's later change needs a reason and completedOrder_edit, writes the next revision, and runs onSobChanged for the ArtWork and the Job Card.
Update Quantity (SOB page modal -> PUT update-quantity) changes the Order's quantity and batches even with a Job Card open. Job Sheet and dispatch follow through onQuantityChanged.
Order edits are refused once a Job Card is open, and client, product and plant are fixed after complete. Cancel cascades Order -> SOB -> ArtWork while no Job Sheet or Job Card is open. Close short and reopen-for-dispatch exist only in compat, under orderreceivedreport_close.

### ORDERS-01 [H] Changing a received Customer PO drops the Order link on its lines; Accept then makes a duplicate Order
*data-integrity · both*

joinCustomerPo adds a line with order_id to a client's Customer PO of the same number whatever its status (only a cancelled one is refused), so a PO still 'received' can already hold an Order taken directly. CustomerPosService.update replaces every line: putLines deletes them all, and linesOf rebuilds them without orderId (its output has no orderId, and `input.lines ?? before.lines` is re-checked through linesOf). The CustomerPos 'Change' form also reloads lines without orderId. After any Change, that line is 'not ordered'. Accept selects the lines `where order_id is null` and calls orders.create with customerPoId, which skips the duplicate-PO check, so a second Order for the same product and PO is made. The first Order still points at the PO through customer_po_id, and the PO list no longer shows it under its line.

Where: `backend/src/modules/sales/orders.service.ts:365`, `backend/src/modules/sales/orders.service.ts:376`, `backend/src/modules/sales/customer-pos.service.ts:83`, `backend/src/modules/sales/customer-pos.service.ts:115`, `backend/src/modules/sales/customer-pos.service.ts:134`, `backend/src/modules/sales/customer-pos.service.ts:269`, `frontend/src/modules/order/pages/CustomerPos/CustomerPos.jsx:121`

Fix: In update, keep the order_id of lines that already have one. Either refuse a Change of a PO that has ordered lines, or match lines by id and never delete or rewrite an ordered line. Also make Accept skip a line whose product+PO already has a live Order.

> Skeptic check: **confirmed**. I reproduced this from the code. orders.service.ts:357-378 (joinCustomerPo) adds a line with orderId to an existing PO of the same client and number, and refuses only a cancelled one, so a PO still 'received' can already hold a directly taken Order (orders.service.ts:275). customer-pos.service.ts:107-108 refuses a change only when the status is not 'received'. Nothing checks whether any line already has an orderId. putLines (customer-pos.service.ts:83-86) deletes every line. linesOf (customer-pos.service.ts:53) builds lines with no orderId, and `input.lines ?? before.lines` is rebuilt through linesOf too. The CustomerPos.jsx change() form (line 121) also maps lines without orderId. After a Change, accept() (customer-pos.service.ts:134) picks the line up as open through isNull(orderId). It then calls orders.create with customerPoId, which skips assertNotTwice (orders.service.ts:269), so a second Order is made for the same product and PO. The first Order keeps customer_po_id, but its line link is lost, and orders.update's line sync (orders.service.ts:347, which matches on orderId) no longer finds it. I found no guard in the frontend or the compat layer.

### ORDERS-02 [H] Order form blocks every edit of an order older than the 'days back' / 'PO months back' settings
*validation · frontend*

validate() applies the new-order date limits on edit as well. 'Order Date must be within the last N days' (from orders.max_days_back, default 6) and 'PO Date cannot be older than N months' are not gated by !id, although the PO-after-order rule right next to them is. The server checks these limits only on create (checkOrderDates returns early when !creating). So a pending order taken 7+ days ago cannot be saved from the form at all: no field edit, no quantity change on a complete order (limited edit), no Order Status = Complete. Every save fails client-side.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1067`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1115`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1110`, `backend/src/modules/sales/domain/order-rules.ts:50`, `backend/src/modules/sales/orders.service.ts:135`

Fix: Apply the max-days-back and PO-months-back checks only when !id, or only when the date was changed from initialOrderReceived. This mirrors the server's datesChanged / creating logic.

> Skeptic check: **partly**. The core claim is confirmed. In OrderReceivedForm.jsx validate(), the order-date check at lines 1059-1068 is not gated by !id, and neither is the PO months-back check at line 1115. Only the PO-after-order rule at line 1110 has !id. On edit, orderReceived.date is the ISO string from oldDate (sales-shapes.ts:35/107). It parses to a valid date, so an order dated more than maxDaysBack days ago fails the check. useFormSubmit.jsx:253-261 then stops the save when there are any errors. The server checks these limits only on create: order-rules.ts:50 returns when !creating, and orders.service.ts:134-135 checks only when datesChanged. So no form edit of an older pending order can be saved. One sub-claim is overstated: Complete does not depend on the form. OrderDoc.jsx:54 sends PATCH orderReceivedStatus=complete directly, so marking an order Complete still works.

### ORDERS-03 [H] Repeat Job setup truncates the rate to 2 decimals (and GSM to 3 digits), so the order is refused or takes the wrong rate
*bug · frontend*

RepeatJobSetupModal cuts the product's rate to two decimals when it pre-fills it (local product and master product), and its own rate input does the same. It sets both rate and rateBaseline to the cut value. A product rated ₹0.185 opens the order form at 0.18 with baseline 0.18, so the form sees no change and asks no reason. The server compares against the product's 0.185: isRealChange is true and checkRateReason throws 'Give the reason for the rate change'. The repeat order cannot be saved unless the user types the reason or retypes the rate. Rates up to 4 decimals are an owner decision (orders.service.ts:161). GSM is cut to 3 digits the same way while MAX_GSM is 2000.

Where: `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:724`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:821`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:832`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:1261`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:710`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:1175`, `backend/src/modules/sales/orders.service.ts:232`

Fix: Keep up to 4 decimals (reuse the SOB form's formatRate helper) and allow 4 GSM digits up to MAX_GSM. Better, pass the master rate and GSM through unchanged and format only for display.

> Skeptic check: **confirmed**. I reproduced this from the code. RepeatJobSetupModal.jsx:720-729 (local product) and 817-824 (master or history rate) cut the rate to 2 decimals and set the same cut value as both rate and rateBaseline. The rate input at lines 1257-1262 also cuts to 2 decimals, so 0.185 cannot be typed. The product master allows 4 decimals (ProductUpdateForm.jsx:745, numeric(18,4) in order-masters.ts:157), so such rates exist. Because rate equals baseline, the modal asks no reason (lines 906-913). OrderReceivedForm has no rate input of its own; the rate comes only from the URL (line 710), so the cut value is sent. On the server, checkAgainstMaster at orders.service.ts:232 runs on create (line 274). isRealChange(0.185, 0.18) is true and no rateFrom is given, so checkRateReason throws 'Give the reason for the rate change'. The repeat order is refused, or it saves the wrong rate if the user forces a reason. Clearing the rate is the only non-obvious workaround. The GSM part is real but an edge case: the modal cuts GSM to 3 digits at lines 710 and 1175, while MAX_GSM is 2000 (products.ts:13).

### ORDERS-04 [M] An SOB waiting for approval cannot be taken back from the SOB page
*bug · both*

The SOB form's status select offers only Pending and Complete, and the form always sends its whole payload. In compat edit, editFields(...) is non-empty, so sobs.update runs before the recall branch. SobService.update throws 409 '… is waiting for approval: take it back to change it' for status pending_approval before it even diffs the fields. The `wanted === 'pending' && now === 'pending_approval'` → recall branch is therefore never reached from the screen, and no other recall button exists in the order module (SobApprovalPanel has only Approve and Reject). A wrongly submitted SOB stays stuck until an approver rejects it.

Where: `backend/src/modules/sales/sob.service.ts:197`, `backend/src/compat/orders/sales/compat-sales.controller.ts:349`, `backend/src/compat/orders/sales/compat-sales.controller.ts:367`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2256`, `frontend/src/modules/order/pages/SalesOrderBooking/components/SobApprovalPanel.jsx:61`

Fix: Add a 'Take back' button for pending_approval (POST recall). Alternatively, have compat edit run the status recall before the field update, and/or make SobService.update return early when nothing changed before the pending_approval refusal.

### ORDERS-05 [M] The 'Job Card made' lock on the Order form fires as soon as any Job Sheet exists
*bug · frontend*

The form decides that 'any related Job Sheet has been converted to a Job Card' by listing /job-sheet-preparation with filter {jobCardFlag:{$in:[...]}, 'artWorkDetails.sobNo':{$in}}. The compat Job Sheet list (refsAsked / statusesAsked) understands only category, paperType, artWorkDetails.sobNo and jobSheetStatus, and silently ignores jobCardFlag. Any Job Sheet of the order, even a pending one with no Job Card, therefore sets hasConvertedJobCard. The whole form then goes read-only (isFormFullyReadOnly), although the server allows edits until a Job Card is open.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:793`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:806`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:748`, `backend/src/compat/orders/production/compat-production.controller.ts:296`, `backend/src/modules/sales/orders.service.ts:308`

Fix: Read the order's document flow (/documents/:id/trail, which the page already uses) and lock only when an open JC successor exists. Or check jobCardFlag === 'done' on the returned rows.

### ORDERS-06 [M] A Customer PO is saved with values its own Accept later refuses
*validation · backend*

CustomerPosService only checks that dates parse, that the rate is a number ≥ 0, and that the order mode exists. Accept then creates each Order through OrdersService, which also refuses a PO date in the future or more than orders.po_max_months_back months back (checkOrderDates on create), a rate with more than 4 decimals, an inactive order mode, and an ETC outside 1–365 (a delivery date more than a year out). These errors appear only at Accept, after the PO was 'saved'. Accept also refuses a line due today with 'the delivery date … has passed' (due <= today). The frontend PO date input has no max.

Where: `backend/src/modules/sales/customer-pos.service.ts:45`, `backend/src/modules/sales/customer-pos.service.ts:62`, `backend/src/modules/sales/customer-pos.service.ts:70`, `backend/src/modules/sales/customer-pos.service.ts:139`, `backend/src/modules/sales/domain/order-rules.ts:52`, `backend/src/modules/sales/orders.service.ts:162`, `backend/src/modules/sales/orders.service.ts:193`, `frontend/src/modules/order/pages/CustomerPos/CustomerPos.jsx:231`

Fix: Run the same rules on PO save as the Order uses: share the rate-precision check, checkOrderDates with the PO-months setting, the active order-mode check and the 365-day ETC cap. Word the due-today case correctly.

### ORDERS-07 [M] The platform order routes skip rights that the compat routes enforce (ETC right, close right)
*security · backend*

Changing an order's days to deliver needs orderreceivedreport_etc, but only compat edit checks it. PATCH /admin/orders-received/:id (OrdersController.update, mounted in SalesModule) goes straight to flow.updateOrder with just _update. Reopen-for-dispatch needs orderreceivedreport_close in compat but only orderreceivedreport_update on the platform route. The same action has different rights depending on the URL, so a user with only _update can change ETC or reopen a closed order through /admin/orders-received.

Where: `backend/src/compat/orders/sales/compat-sales.controller.ts:210`, `backend/src/compat/orders/sales/compat-sales.controller.ts:174`, `backend/src/modules/sales/sales.controller.ts:90`, `backend/src/modules/sales/sales.controller.ts:113`

Fix: Move the right checks into OrdersService / OrderFlowService (pass the actor, as completeOrder already does for credit), so both route sets enforce orderreceivedreport_etc and _close the same way.

### ORDERS-08 [M] A complete order's GSM, paper type, PO and delivery can change under an open Job Sheet / ArtWork with nothing following
*data-integrity · backend*

assertEditable blocks only when a Job Card is open, and FIXED_AFTER_COMPLETE freezes only plant, client and product. With an SOB, ArtWork and Job Sheet open, PUT/PATCH still accepts a new gsm, paperTypeId, rate, poNo and delivery. Only quantity changes reach the documents made from the order (onQuantityChanged), so the Job Sheet keeps the old paper and GSM while the order says otherwise. The screen hides this: a complete order is a limited edit in the form. The API does not.

Where: `backend/src/modules/sales/orders.service.ts:302`, `backend/src/modules/sales/orders.service.ts:321`, `backend/src/modules/sales/order-flow-hooks.ts:67`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:752`

Fix: After complete, refuse changes to gsm / paperTypeId (and whatever else the Job Sheet copies) while an open Job Sheet or ArtWork exists, or add a hook so those documents follow or refuse. Mirror the form's limited-edit field list on the server.

### ORDERS-09 [M] Completing from the Order form cannot answer a credit-limit or lead-time refusal, and the user's edits are lost
*bug · both*

The form's Order Status = Complete sends the edits and the status in one PUT. Compat edit runs updateOrder and then completeOrder in one transaction, so a CREDIT_LIMIT or DUE_TOO_SOON 409 rolls back the field edits too. The form's onError only shows a generic 'Error' toast. Only OrderDoc asks for the reason (ASKS) and resends with creditReleaseReason / soonReason, and the form never sends them.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1606`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:2564`, `backend/src/compat/orders/sales/compat-sales.controller.ts:211`, `backend/src/compat/orders/sales/compat-sales.controller.ts:215`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:18`

Fix: Remove Complete from the form (OrderDoc's 'Complete order' is the one button for that step), or reuse OrderDoc's ASKS handling in the form. Either way, save the field edits before attempting the completion.

### ORDERS-10 [M] Order form fields that are typed but never saved (Comment, effective dates, reference job card)
*data-integrity · both*

The edit form shows a 'Comment' textarea and sends `comment`, including in the limited-edit payload. orderInputOf has no mapping for it, orders_received has no column and oldOrder returns none, so every comment is silently discarded. The rateEffectiveDate / gsmEffectiveDate (from the change dialogs) and jobCardNo / referenceId (from the Repeat setup) are sent the same way and dropped. The repeat setup's jobCardNo is also wrong: it lists /job-sheet-preparation?filter={productId}, a filter the compat list ignores, so it takes the latest sheets of any product.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:2533`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1490`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1566`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:711`, `backend/src/compat/orders/sales/sales-input.ts:155`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:740`

Fix: Either remove the Comment and the effective-date and reference fields from the order screens, or persist them: map comment to extraNotes or a new column, or send it as the edit reason. Drop the job-sheet lookup or filter it by the product's SOBs.

### ORDERS-11 [M] SOB 'Process Selection Change History' is built only in the browser and disappears on reload
*bug · both*

After an approved SOB's process changes, the form appends a newLog to state.processSelectionLogs and renders it as 'Process Selection Change History'. The log is sent in the payload, but sobInputOf ignores it and oldSob always returns processSelectionLogs: []. Users see a history entry that is never stored. The real history (change log / sob_revisions) is not what this section shows.

Where: `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:3742`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2463`, `backend/src/compat/orders/sales/sales-shapes.ts:269`

Fix: Fill processSelectionLogs from the SOB's change log and sob_revisions (as quantityLogsOf does for quantity), or remove the local log and show the server history.

### ORDERS-12 [M] Order limits are read at tenant level on the server but at company/plant level by the form; batch MFG months-back is checked only in the browser
*validation · backend*

OrdersService.values reads orders.max_days_back, orders.po_max_months_back and orders.default_days_to_deliver with no scope, so only tenant values and defaults apply. The form gets the same keys from /inventory/settings/order-form at the default company/plant. A company or plant override (both keys allow 'company' scope; the default-days key allows 'plant') therefore makes the form and the server disagree, and the plant's default ETC is never applied by the server. orders.batch_mfg_months_back is enforced nowhere on the server: checkBatches has no months-back rule.

Where: `backend/src/modules/sales/orders.service.ts:131`, `backend/src/modules/sales/orders.service.ts:132`, `backend/src/modules/sales/orders.service.ts:192`, `backend/src/compat/inventory/stock/compat-inventory-settings.controller.ts:104`, `backend/src/modules/sales/domain/order-rules.ts:67`

Fix: Pass { companyId, plantId } of the order's plant to settings.get in values(), as assertLeadTime already does. Add the batch MFG months-back check to checkBatches (or values) using the scoped setting.

### ORDERS-13 [M] Order list's cancel rule checks role names containing 'admin'; the delete button is offered to everyone
*hardcoded · frontend*

OrderReceived computes isAdmin from role names (roleName.toLowerCase().includes('admin')) and lets such users cancel a non-pending order. This breaks the rule to check rights by right codes. deletePermission={true} shows Cancel to every user whatever their orderreceivedreport_delete right. OrderDoc's mayCancel also accepts orderreceivedreport_update, while compat cancel requires orderreceivedreport_delete (ownedDoc with _delete), so those users get a 403 after the dialog.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:32`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:218`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:226`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:78`, `backend/src/compat/orders/sales/compat-sales.controller.ts:198`

Fix: Drive both lists and OrderDoc from hasPermission('orderreceivedreport_delete'). For cancelling a completed order, use a right code (e.g. completedOrder_edit through useMayEditCompleted), never a role name.

### ORDERS-14 [L] Credit limit is checked only when an order is completed, never when its quantity grows
*bug · backend*

assertCredit runs only in completeOrder. Update Quantity (updateQuantity → updateOrder with quantityOnly) and quantity edits of a complete order raise its value with no credit check, so a client can be pushed over its limit without the orderreceivedreport_credit release. Partly dispatched orders also count at full value (open = every 'complete' order).

Where: `backend/src/modules/sales/order-flow.service.ts:51`, `backend/src/modules/sales/order-flow.service.ts:155`, `backend/src/modules/sales/order-flow.service.ts:84`

Fix: Re-run assertCredit (with the actor and a release reason) when a complete order's value increases, and count only the undispatched part of open orders.

### ORDERS-15 [L] Field limits differ between the order screens and the server (and between screens)
*validation · both*

Consignee name: letters and spaces only, at most 25 characters in ConsigneeModal, while the server takes 200 characters of any text, so 'M/s A&B Pvt. Ltd.' cannot be typed. Batch name: at most 15 in the form, 40 on the server. Expiry: refused when equal to MFG in OrderReceivedForm (exp <= mfg) but allowed in BatchModal and on the server (exp < mfg). Extra notes: 500 in the form, 2000 on the server. The SOB form requires an artwork number to complete and a Reference Id for repeats, and the server requires neither.

Where: `frontend/src/modules/order/components/ConsigneeModal.jsx:45`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1214`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1264`, `frontend/src/modules/order/components/BatchModal.jsx:248`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1171`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:960`, `backend/src/modules/sales/domain/order-rules.ts:76`, `backend/src/modules/sales/domain/order-rules.ts:83`

Fix: Agree one limit per field and apply it on both sides: enforce in the service any rule the screens require, and loosen screen rules that are stricter than the business needs (consignee name).

### ORDERS-16 [L] Order page success toasts have no message; PO and SOB toasts use 'Saved' as the title for other actions
*toast · frontend*

useDocAction.act calls showSuccess(done) with one argument, so OrderDoc's Complete, Cancel, Close short and Reopen toasts show a title and no message. CustomerPos titles Accept and Cancel 'Saved' ('Saved: CPO-… accepted'), and SobApprovalPanel titles Approve and Reject 'Saved'. The owner's rule is a title and a message, worded for the action.

Where: `frontend/src/shared/doc/useFlowDoc.js:61`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:54`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:70`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:76`, `frontend/src/modules/order/pages/CustomerPos/CustomerPos.jsx:101`, `frontend/src/modules/order/pages/CustomerPos/CustomerPos.jsx:109`, `frontend/src/modules/order/pages/SalesOrderBooking/components/SobApprovalPanel.jsx:40`

Fix: Let act take (title, message), e.g. 'Order completed' / 'OR-12 is complete: its SOB is made'. Use action titles ('Accepted', 'Cancelled', 'Approved') in CustomerPos and SobApprovalPanel.

### ORDERS-17 [L] Misleading wording on cancel dialogs
*ui · frontend*

The Order and SOB lists' delete message says 'Deleting this … will cause errors in the backend. Do you want to proceed ?', but the action is a reasoned cancel that the server checks. OrderDoc's cancel prompt tells the user to 'cancel its Job Card, Job Sheet, ArtWork and SOB first', but cancelOrder itself cancels the SOB, and the SOB hook cancels the ArtWork.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:157`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBooking.jsx:163`, `frontend/src/modules/order/pages/OrderReceived/OrderDoc.jsx:149`, `backend/src/modules/sales/order-flow.service.ts:105`

Fix: Say what happens: 'Cancel OR-12? Its SOB and ArtWork are cancelled with it; refused while a Job Sheet or Job Card is open.'

### ORDERS-18 [L] Limited edit of a complete order skips the stale-write check
*data-integrity · frontend*

The limited-edit payload lists its fields by hand and leaves out __v. assertFresh returns without checking when no version is sent, so two users editing a complete order's quantity or batches overwrite each other silently. The full-edit payload (…data) does carry __v.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1482`, `backend/src/compat/compat-version.ts:32`, `backend/src/compat/orders/sales/compat-sales.controller.ts:199`

Fix: Add __v: data.__v to limitedPayload.

### ORDERS-19 [L] Update Quantity with extra fields throws a plain Error (HTTP 500)
*bug · backend*

OrdersService.update throws `new Error('Update Quantity changes only the quantity and batches')` instead of a DomainError. A caller that sends another field with quantityOnly gets an unhandled 500 instead of a 422 with the message.

Where: `backend/src/modules/sales/orders.service.ts:319`

Fix: throw new DomainError('Update Quantity changes only the quantity and batches', 422).

### ORDERS-20 [L] Dead code in the order module (unopenable modals, unused helpers and state, unused compat routes)
*dead-code · both*

The SOB form has three CustomModal blocks for creating a Lamination, Pesting or Binding that nothing opens (no setIs…Open(true)), and the Lamination one swallows errors. It also has a leftover foil 'Other' choice state and effects with no UI, plus about 20 unused variables reported by eslint (repeatArtworks*, frontCoatingLabels, getOtherProcesses, isSizeManuallyEdited …). OrderReceivedForm has the unused normalizeProductName (about 50 lines), productService, isCategoryOpen, StatusSelect (which renders null) and more. RepeatJobSetupModal has masterCache, repeatJobCards, isClientDisabled and autoFetchMsg. UpdateQuantityModal has handleDirectQtyChange, updateDeltaFromTotal and toast. On the backend, the compat 'rows' and 'counts' routes for order-received and sales-order-booking (with addDaysTo) are called only by tests, since the lists went back to ListingLayout.

Where: `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2697`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:735`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:98`, `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:45`, `frontend/src/modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:177`, `backend/src/compat/orders/sales/compat-sales.controller.ts:113`, `backend/src/compat/orders/sales/compat-sales.controller.ts:258`

Fix: Run eslint --fix for the unused imports and variables, delete the unopenable modals and the foil-other state, and drop the unused compat list routes (or wire the lists to them).

### ORDERS-21 [L] Per-row master lookups and very large dropdown loads on the order screens
*performance · both*

loadMasters fetches every client, product, category, paper type, order mode, user, option and ink with one get() per distinct id, one after another, for each list page (about 5–8 queries per row). The SOB form loads /ink-and-chemical?limit=50000, /client?limit=10000 and /product?limit=5000 every time it opens, and the Order form loads 10000 products and 10000 clients. assertArtworkNumberFree runs `lower(artwork_number) = lower($1)` on every create and edit, but the index orders_received_artwork is on the raw column. orders_received.customer_po_id has no index for the Customer PO cancel / live-order query.

Where: `backend/src/compat/orders/sales/sales-input.ts:307`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:181`, `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx:486`, `backend/src/modules/sales/orders.service.ts:217`, `backend/src/db/schema/sales.ts:110`, `backend/src/modules/sales/customer-pos.service.ts:157`

Fix: Load each master kind with one inArray query, use remote-search pickers (as CustomerPos already does) instead of full lists, and add indexes on (tenant_id, lower(artwork_number)) and (tenant_id, customer_po_id).

### ORDERS-22 [L] Repeated shaping and date helpers across the sales code
*duplicate-code · both*

OrdersService.get and getMany build the same order shape twice, and so do SobService.get and getMany. 'Date plus N days' is written six times: order-flow addDays, customer-pos daysTo, order-rules daysBetween, compat addDaysTo, OrderDoc dayAfter and OrderReceivedForm deliveryDayOf. DocTrail's ChangeHistory repeats historyWords inline. assertMayChangeApproved reads docs.get twice. The Order and SOB lists repeat the same category / paper-type filter bar, and the SOB list loads them with raw fetch() and a localStorage token, logging failures to the console, instead of apiClient.

Where: `backend/src/modules/sales/orders.service.ts:468`, `backend/src/modules/sales/orders.service.ts:491`, `backend/src/modules/sales/sob.service.ts:385`, `backend/src/modules/sales/order-flow.service.ts:68`, `backend/src/modules/sales/customer-pos.service.ts:20`, `frontend/src/modules/order/components/DocTrail.jsx:136`, `backend/src/modules/sales/sob.service.ts:268`, `frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBooking.jsx:58`

Fix: Have get() call getMany([id]), put one addDays/daysBetween in common/local-dates, reuse historyWords, and share a list filter-bar component that uses apiClient.

### ORDERS-23 [L] Update Quantity defaults a batch's validity to a typed 12 months
*hardcoded · frontend*

UpdateQuantityModal reads the validity choices from settings (batchValidityMonths), but a batch with no duration, a new batch and the auto expiry all fall back to the literal "12". A factory whose settings do not offer 12 still gets 12-month expiries.

Where: `frontend/src/modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:122`, `frontend/src/modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:216`, `frontend/src/modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:324`, `frontend/src/modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:652`

Fix: Default to the first entry of validityChoices (or a setting), and leave the duration empty when none is configured.

## ArtWork, Job Sheet Preparation, Gang Jobs

**How it works today**

When an SOB is completed, the order-flow hook creates one ArtWork (doc type AW) for it. The ArtWork form (old-style ArtWorkUpdateForm) edits NVZ, notes, designer revisions and prepress ticks through PUT and /prepress. "Send to Client" (/send-link) adds a version, issues one hashed link per recipient and sets the ArtWork to approval_pending. The client decides on the public ArtWorkApprovalPage (/compat/api/public/art-work/approval/:id), bound to one device. Approval fingerprints the stored files. Revert and withdraw go through /cancel-approval.
A Job Sheet (JS) puts one or more ArtWorks (rows, or batches for orders in batches) on one paper item. The frontend (JobSheetPreparationUpdateForm + PaperPicker) sends artWorkDetails. compat-production inputOf turns them into JobSheetService rows. Those rows are checked against what is still pending, limited by the production.max_over_order setting. Sheets = max ceil(production/UPS) over positions. Paper sheets = ceil((sheets+wastage)/paperCut), with paperCut defaulting to 1 because the sheet form has no Cut or Wastage field.
A PDF per side is read by Ghostscript (/ink-read), kept as an ink_reading, and the Kg is worked out by /ink-calculate. Complete needs every ArtWork approved and unchanged since approval. It needs a reason if a printed side has no PDF. Paper-type mismatch only warns, or stops if the setting says so. The checks (page vs sheet, tools, the wastage shortfall search) are recorded as completionWarnings.
A complete sheet with 2 or more products needs a Gang Job (GJ). It is made from /gang-jobs/sheets, checked with the 7 gang checks, submitted through the workflow and approved. Only then does /job-sheet-preparation/create-job-card make the shared Job Card plus one product card per row. Reopening a sheet sends its Gang Job back to draft; it is blocked while a live Job Card exists. Process steps (plates, die, foils, emboss) are made from the sheet per kind and never block the Job Card.

### ARTWORK-JOBSHEET-01 [C] Public client approval page calls an authenticated API and bounces the client to the admin sign-in
*bug · frontend*

ArtWorkApprovalPage is mounted at /public/art-work/approval/:id for clients with no sign-in. An uncommitted change added apiClient.get('/foil-type?status=1&limit=500') on mount. /compat/admin/foil-type is a RequirePermission route, and auth.guard throws 401 'Not signed in' when no token is sent. apiClient.handleError treats any 401 as an expired session. On a page that is not /admin/sign-in, with no sign-in dialog shown, it clears localStorage and sets window.location.href = '/admin/sign-in' before the .catch() runs. Result: a client opening the emailed approval link in a clean browser is redirected to the admin sign-in page and cannot see or approve the design.

Where: `frontend/src/modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:171`, `frontend/src/api/client.js:84`, `frontend/src/api/client.js:97`, `backend/src/modules/auth/auth.guard.ts:54`, `frontend/src/App.jsx:44`

Fix: Do not use apiClient (the authenticated client) on public pages. Have the public GET /compat/api/public/art-work/approval/:id return the foil-type names it needs, or fetch them from a public endpoint. Also give apiClient an opt-out so a 401 on a public route never redirects.

> Skeptic check: **partly**. The impact holds but the mechanism is described wrongly. ArtWorkApprovalPage.jsx:171 calls apiClient.get('/foil-type?status=1&limit=500') on mount. That route is built by compat-masters.controller.ts:92-93 with @RequirePermission and is not @Public, so in a clean browser AuthGuard (auth.guard.ts:56) throws 401 'Not signed in'. However, main.jsx:78 wraps every route, the public one included, in QueryProvider, and QueryProvider mounts SignInAgainDialog (QueryProvider.jsx:36). That dialog calls setSignInAgain(true) (SignInAgainDialog.jsx:42), so client.js:89 takes the other branch: it dispatches 'auth:expired' and does not redirect. The client then gets a 'Signed out / Sign in again' modal over the approval page that cannot be closed (closeOnOverlayClick and closeOnEsc are false, onClose does nothing). Its only buttons are Sign in and 'Go to the sign-in page'. Either way a client with no session cannot approve. MasterDataContext skips its loads when there is no token (MasterDataContext.jsx:278-279), so this new foil-type call is the only cause.

### ARTWORK-JOBSHEET-02 [H] 'Send to Client' with a Google Drive file link always aborts: the page-image step fetches a route the backend always 404s
*bug · both*

For any non-folder link, the main Send to Client button calls processPdfPages(link). That function downloads `${PUBLIC_API_BASE_URL}/api/public/art-work/raw/${fileId}` and renders the pages with pdf.js. The backend route CompatPublicArtworkController.raw() always throws 404 ('The file is not served here'). loadPdfPagesAsImages therefore throws, processPdfPages returns null, and the handler returns before /send-link is ever called. The user sees 'Please enter a valid Google Drive file or folder link…'. Only folder links, or the second quick-revision button that skips page extraction, can be sent. The public approval page also depends on the same /raw/ route to show the PDF.

Where: `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:651`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:2529`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:2530`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:516`, `frontend/src/modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:351`

Fix: Either serve the file (a server-side Drive download, or an uploaded PDF stored in files/) or drop the client-side page extraction. If extraction fails, send the Drive link alone; backend checkDesign accepts links without pages.

> Skeptic check: **confirmed**. PUBLIC_API_BASE_URL is API_BASE_URL with '/admin' removed (constants.js:30), so the URL at ArtWorkUpdateForm.jsx:651 hits compat/api/public/art-work/raw/:fileId. compat-artwork.controller.ts:517-519 always throws 404 there. loadPdfPagesAsImages throws when the response is not ok, and the catch re-throws. processPdfPages then sets the 'Please enter a valid Google Drive file or folder link...' error and returns null, so the Send to Client handler stops at lines 2529-2532 before sendGoogleDriveLinks. The other route the finding mentions does not help: the quick-revision send is switched off (showQuickRevisionSend = false at line 1398). Only folder links get through.

### ARTWORK-JOBSHEET-03 [H] A completed Job Sheet can never be reopened from the UI: the reopen reason is never sent
*bug · both*

The JS lifecycle has reopen: { requiresReason: true }, and nextStatus refuses an empty reason or one under 5 characters with 422. In the form, the user switches Job Sheet Status from Complete to Pending and clicks Update. transformData sends { ...jobSheetPreparation, jobSheetStatus: 'pending' } with no reason, editReasons or reasonForEdit. compat edit() calls sheets.reopen(ctx, uuid, reasonOf(body)) with undefined, so every attempt fails with 'A reason is required to reopen …'. The list's status button is disabled for complete sheets, and ListingLayout's edit-reason modal only fires for process-step statuses. There is no other path. Changing a completed plan before its Job Card is made (also needed to fix a Gang Job) is impossible.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:3026`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1947`, `backend/src/compat/orders/production/compat-production.controller.ts:423`, `backend/src/modules/production/production.module.ts:96`, `backend/src/core/documents/lifecycle.ts:44`

Fix: When the status goes from complete to pending, open the shared ReasonDialog (min 5 characters, as MIN_REASON) and send its text as `reason`. Better, replace the status dropdown with a 'Reopen' action button that asks for the reason.

> Skeptic check: **confirmed**. compat-production.controller.ts:423 calls sheets.reopen(ctx, uuid, reasonOf(body)). reasonOf reads only reason, editReasons, _editReasons, reasonForEdit, editReason and cancelReason, and the form's transformData (JobSheetPreparationUpdateForm.jsx:1943-) sends none of them; its only ReasonDialog is for withoutPdfReason. The JS lifecycle has reopen requiresReason (production.module.ts:96), so nextStatus (lifecycle.ts:44) refuses with 422. sheets.update refuses any change to a complete sheet ('reopen it to change the plan', job-sheet.service.ts:403). ListingLayout's edit-reason intercept looks only at process-step status fields and statusName, and neither the Job Sheet rows nor the list use them. The list's status button is disabled for complete sheets. Cancel-and-recreate is the only way around it.

### ARTWORK-JOBSHEET-05 [H] 'Attachment required' makes client approval impossible: the client's file upload endpoint always refuses
*bug · both*

When the sender ticks isAttachmentRequired, ArtworkApprovalService.decide refuses an approval without feedback.attachmentUrl ('Attach the signed copy…'). The approval page fills clientAttachments only from POST /api/public/upload-feedback, and that endpoint always throws 400 ('Uploading a file here is not available'). The page has no other input for a link. Once the checkbox is ticked, the client can only reject or ask for a correction; Approve always fails.

Where: `backend/src/modules/artwork/artwork-approval.service.ts:94`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:524`, `frontend/src/modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:2654`

Fix: Implement the public upload (store the file under the link's token) or let the page take a link. Until then, hide or disable the 'attachment required' option on the ArtWork form.

> Skeptic check: **confirmed**. artwork-approval.service.ts:94 refuses an approval when entry.attachmentRequired is set and feedback.attachmentUrl is empty. checkFeedback (artwork-rules.ts:189-195) takes the attachment from clientAttachments. On the approval page, clientAttachments is filled only from the POST /api/public/upload-feedback response (ArtWorkApprovalPage.jsx:2654-2661), and that endpoint always throws 400 (compat-artwork.controller.ts:522-528). The page has no other way to enter a link, and its own check at line 2766 blocks Approve first. The sender can still tick the option on the ArtWork form (ArtWorkUpdateForm.jsx:2035-2042). Once it is ticked, the client can never approve; the only way out is to send the design again without the option.

### ARTWORK-JOBSHEET-04 [M] Gang Job checks run with paperCut = 1 because the Job Sheet form cannot set Cut or Wastage, so press-size checks fail and block the Job Card
*bug · both*

The Job Sheet form has no Paper Cut or Wastage input. On create, compat inputOf sets paperCut = 1 when none is sent, and wastage stays 0. Cut and wastage are typed later on the Job Card form. The Gang Job checks read the sheet's figures. When paperCut === 1, gang-rules press() compares the whole parent paper against the press's max sheet and fails ('takes at most …'). separation() and sheet() also use paperCut 1. A gang on parent paper larger than the press, which is normal when the paper is cut down for printing, can never go for approval. JobCardService.generate requires an approved Gang Job for 2 or more products, so the job can't get a Job Card. On single-product sheets, checks() also records a shortfall warning computed with 0 wastage, which the user can't act on at that screen.

Where: `backend/src/compat/orders/production/compat-production.controller.ts:242`, `backend/src/modules/production/domain/gang-rules.ts:75`, `backend/src/modules/production/domain/gang-rules.ts:81`, `backend/src/modules/production/gang-job.service.ts:119`, `backend/src/modules/production/job-card.service.ts:119`, `backend/src/modules/production/job-sheet.service.ts:540`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:3217`

Fix: Add Paper Cut and Wastage fields to the Job Sheet form; the server already accepts them. Or, while paperCut is unknown (1 by default), make the press and sheet checks a Warn instead of a Fail. Skip the wastage-shortfall warning until wastage has been entered.

> Skeptic check: **partly** (was high). Confirmed: the Job Sheet form has no Paper Cut input (the only wastage use is a read-only prop to InkCalculatorPanel at line 3217). inputOf sets paperCut = 1 on create (compat-production.controller.ts:242), and wastage defaults to 0 (job-sheet.service.ts:361). With paperCut === 1, gang-rules press() fails when the paper master's size is larger than the press's max size (gang-rules.ts:75-81), and JobCardService.generate requires an approved Gang Job (job-card.service.ts:119 via forJobCard). Overstated: sheet() (pageAgainstSheet: area/cut) and separation() (area > size/cut) are most lenient at cut = 1, so they never fail because of it. The wastage shortfall is only a warning. The block happens only when the chosen paper item is larger than the press and the press has sizes in its master. That is a real but conditional block, so medium, not high.

### ARTWORK-JOBSHEET-06 [M] Gang Job list, counts and candidate sheets are not filtered by the user's plants
*security · backend*

Every other list in this area passes scopeOfAny(who, [right]) into inScope(company, plant): ArtWork, Job Sheet and process steps. GangJobService.list, counts and candidates take no scope, and CompatGangJobsController passes none. A user whose jobSheetPreparation_read covers only plant A still sees every plant's Gang Jobs, clients and products in the list and the tab counts. Their 'complete Job Sheets wait for a Gang Job' banner also offers sheets of other plants. Only GET /:id (ownedDoc) is plant-checked.

Where: `backend/src/modules/production/gang-job.service.ts:235`, `backend/src/modules/production/gang-job.service.ts:256`, `backend/src/modules/production/gang-job.service.ts:266`, `backend/src/compat/orders/production/compat-gang-jobs.controller.ts:28`, `backend/src/compat/orders/production/compat-gang-jobs.controller.ts:45`

Fix: Pass scopeOfAny(who, ['jobSheetPreparation_read']) into list/counts/candidates and add inScope(gangJobs.companyId, gangJobs.plantId) (jobSheets.* for candidates) to their where clauses.

### ARTWORK-JOBSHEET-07 [M] Job Sheet form hard-codes '+5000' over pending instead of the production.max_over_order setting
*hardcoded · frontend*

The server checks production ≤ pending + setting production.max_over_order. That setting is published to forms in FORM_SETTINGS precisely for 'the Job Sheet form'. The form still checks `baseQty + 5000` in four places (submit validation and the per-row onChange), and its error message says '(+5000 of …)'. If the factory changes the setting, the form either blocks valid entries or lets the server refuse them.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2026`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2038`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:3641`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:3695`, `backend/src/core/settings/form-settings.ts:23`, `backend/src/modules/production/job-sheet.service.ts:252`

Fix: Read production.max_over_order through GET /admin/form-settings (or add it to useFormDefaults) and use it for both the check and the message.

### ARTWORK-JOBSHEET-08 [M] Pending quantity semantics differ: the server sends pending after this sheet, the form guesses pending before it
*validation · both*

JobSheetService.get returns row/batch pendingQty = order − other sheets − THIS sheet's max(completed, production) − closed, clamped at 0. checkProduction validates against pending excluding this sheet. The form rebuilds the 'opening pending' with a heuristic. It uses pending + production if that is ≤ order quantity, and falls back to the full order quantity when the server's value is 0. Example: order 10,000, other sheets 6,000, this sheet 4,000. The server sends 0, so the form treats 10,000 as the base and allows up to 15,000. The server allows 4,000 + 5,000 = 9,000 and refuses the save with 422. The list's Pend/Exceed column uses the same guesswork, plus fields that are never sent (openingPendingQty, populatedArt).

Where: `backend/src/modules/production/job-sheet.service.ts:776`, `backend/src/modules/production/job-sheet.service.ts:300`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1062`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2035`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:100`

Fix: Have the server also return the figure it validates against (pendingBefore = pendingOf(qty, elsewhere, closed)) and the max allowed (pendingBefore + maxOver) per row and batch. Use them directly in the form and the list, and delete the reconstruction code.

### ARTWORK-JOBSHEET-09 [M] Job Sheet number rules differ: the form accepts spaces and & @ # ( ), the server refuses them
*validation · both*

The form's JOB_CARD_NO_PATTERN allows letters, digits, spaces and - . _ / & @ # ( ), up to 20 characters. DocumentService.typedNumber allows only ^[A-Za-z0-9][A-Za-z0-9/_.-]{0,29}$. A number like '261030 A' or 'JC(2)' passes the form and is refused on create with 422 ('A Job Sheet number is letters, digits, / _ . or -…').

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:110`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1749`, `backend/src/core/documents/documents.service.ts:42`

Fix: Use one rule on both sides, e.g. expose the typed-number pattern to the form, or change the form regex to /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,29}$/ with the same message.

### ARTWORK-JOBSHEET-10 [M] Job Card No is editable on an existing Job Sheet, but the change is silently dropped
*bug · both*

On update the 'Job Card No.' input is editable (only view mode is read-only), and the form validates and duplicate-checks it. The compat layer reads body.jobCardNo only in create(). JobSheetService.update has no number field. The user changes the number, gets 'JobSheetPreparation updated successfully', and the sheet keeps its old number.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2687`, `backend/src/compat/orders/production/compat-production.controller.ts:351`, `backend/src/compat/orders/production/compat-production.controller.ts:234`

Fix: Make the field read-only once the sheet is saved (the number is the document's), or support a renumber action explicitly.

### ARTWORK-JOBSHEET-11 [M] ArtWork form edits the 'Artwork Number' (design number), but the save ignores it
*bug · both*

ArtWorkUpdateForm shows Artwork Number as an editable required input. It runs a uniqueness check on it, and both send paths send it as `artWorkNumber`. The design number is the order's: compat inputOf and send-link never read artWorkNumber, and ArtworkService.update has no such field. A changed number is silently discarded while the toast says 'ArtWork updated successfully'.

Where: `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1703`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1002`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:101`, `backend/src/modules/artwork/artwork.service.ts:56`

Fix: Show the order's design number read-only on the ArtWork form, with a link to the order for changes. Drop the client-side required and duplicate checks there.

### ARTWORK-JOBSHEET-12 [M] ArtWork list Category and Paper Type filters do nothing
*bug · both*

ArtWork.jsx puts `category` and `paperType` into preFilters (sent in filter=$and[...]). CompatArtworkController.list maps only client, product and salesOrderBookingId (plus status) into the service query. ArtworkService.listConditions supports categoryId and paperTypeId, but they are never passed. Picking a category or paper type leaves the list unchanged.

Where: `frontend/src/modules/production/pages/ArtWork/ArtWork.jsx:95`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:147`, `backend/src/modules/artwork/artwork.service.ts:519`

Fix: Add ['category','categoryId',categories] and ['paperType','paperTypeId',paperTypes] to the mapped filters in compat list(), as refsAsked does for Job Sheets.

### ARTWORK-JOBSHEET-13 [M] Order GSM vs sheet paper GSM is never checked for single-product sheets; the picker filters by the first row only
*validation · both*

JobSheetService.paperFacts reads the paper's gsm, but nothing uses it. Complete only checks paper type (paperTypeMismatches), not GSM. PaperPicker filters papers by the GSM of the first row that has one. The GSM check exists only in the Gang Job substrate check, so only for 2 or more products, and only after the sheet is complete. A one-product sheet can be completed on a 300 GSM paper for a 350 GSM order with no warning. The Job Card and MR then ask for the wrong paper.

Where: `backend/src/modules/production/job-sheet.service.ts:566`, `backend/src/modules/production/job-sheet.service.ts:475`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2924`, `backend/src/modules/production/domain/gang-rules.ts:59`

Fix: Add a GSM mismatch to the completion checks (warn or stop by a setting, like production.paper_type_match). In the form, warn when rows ask different GSMs than the chosen paper.

### ARTWORK-JOBSHEET-14 [M] List 'Pending → Complete' button cannot complete a sheet with an unread PDF side (no reason dialog)
*bug · frontend*

The Job Sheet Status button on the list sends only { jobSheetStatus: 'complete' }. If a printed side has no PDF read, JobSheetService.complete refuses unless withoutPdfReason is at least 5 characters. Unlike the form (which opens a ReasonDialog on NO_PDF_REFUSAL), the list only shows showError(err.message), so the user is stuck there.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:889`, `backend/src/modules/production/job-sheet.service.ts:483`

Fix: Reuse the form's NO_PDF_REFUSAL + ReasonDialog flow on the list, or send the user to the form for completion.

### ARTWORK-JOBSHEET-15 [M] Cancel Approval modal says 'Order Cancel' moves the ArtWork to Cancelled Records; the server never does that
*bug · both*

CancelApprovalModal tells the user that choosing the 'Order Cancel' reason (a Reasons master row, kind approval_cancel) moves the entry to Cancelled Records. CompatArtworkController.cancelApproval always reverts an approved ArtWork, or withdraws the link of a pending one, whatever the reason. The reason is only stored. The user expects a cancellation that never happens, and the hint also names a master row by its label.

Where: `frontend/src/modules/production/pages/ArtWork/CancelApprovalModal.jsx:222`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:431`, `backend/src/modules/masters/domain/standard-values.ts:228`

Fix: Remove the claim, or (if wanted) give the reason master a flag such as 'cancels the record' and have cancelApproval call artworks.cancel when the chosen reason has it.

### ARTWORK-JOBSHEET-16 [M] Gang Job 'Send back' and 'Cancel' dialogs accept 3-character reasons; the server requires 5
*validation · frontend*

GangJobDoc's ReasonDialog uses minLength={3}. Both GJ actions (reject, and cancel with requiresReason) go through nextStatus, which refuses reasons under MIN_REASON = 5. Reasons of 3 to 4 characters pass the dialog and are refused by the server.

Where: `frontend/src/modules/production/pages/GangJobs/GangJobDoc.jsx:210`, `backend/src/core/documents/lifecycle.ts:46`, `backend/src/modules/production/production.module.ts:118`

Fix: Use minLength={5}, or better, a shared MIN_REASON constant exposed to the frontend.

### ARTWORK-JOBSHEET-17 [M] ArtWork and Job Sheet lists use the 'whole document per row' endpoints (heavy N+1) instead of the slim /rows endpoints
*performance · both*

JobSheetPreparation.jsx lists from GET /job-sheet-preparation, which builds sheetDoc() for every row on pages of 100 or fewer. Each sheetDoc runs sheets.get with roughly 8 queries per product row (docs.get ×2, orders.get, paperTypeMismatches, plannedElsewhere ×2, closedOf). It then runs sobs.get per row, flow, steps.ofSheet (which calls sheets.get again plus sobs.get and needingPlate per row), gangOf, paperFacts, orderNames and optionNames. That is hundreds to thousands of queries per page. ArtWork.jsx does the same with GET /art-work, using doc() per row (artworks.get, sobs.get twice, tokens, decisions, reminders, settings, flow, loadMasters, products). The owner's slim /rows and /counts endpoints exist for both lists but are unused there.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:770`, `backend/src/compat/orders/production/compat-production.controller.ts:301`, `backend/src/compat/orders/production/compat-production.controller.ts:150`, `frontend/src/modules/production/pages/ArtWork/ArtWork.jsx:228`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:169`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:89`

Fix: Point both lists at /job-sheet-preparation/rows and /art-work/rows, with /counts for the tabs, and load the expanded row's details only on expand. In JobSheetService.get, batch the per-row order, SOB and planned-elsewhere reads.

### ARTWORK-JOBSHEET-18 [M] Sheet checks run a binary search of full operation plans on every GET /checks and inside the locked Complete transaction
*performance · backend*

outputOf() calls plans.of() once for the current wastage and once for the upper bound. When anything is short, it then binary-searches wastage between wastage and wastage + sheetQuantity, about log2(sheetQuantity) more full plan computations (around 15 for a 20,000-sheet job). checks() runs it on every SheetChecks render (GET /:id/checks, refetched when the PDF readings change) and inside complete(), while the sheet and order rows are locked FOR UPDATE. Since wastage is always 0 on the sheet (see finding 04), the search runs on almost every sheet.

Where: `backend/src/modules/production/job-sheet.service.ts:150`, `backend/src/modules/production/job-sheet.service.ts:172`, `backend/src/modules/production/job-sheet.service.ts:540`, `backend/src/modules/production/job-sheet.service.ts:473`

Fix: Work out the needed wastage directly from the plan's waste figures (the waste is a known function of the sheets), or cap the search. Skip it while wastage is not entered, and cache the checks per sheet revision.

### ARTWORK-JOBSHEET-19 [M] Job Sheet form normalises and merges paper types by a hard-coded name list
*hardcoded · frontend*

ALLOWED_PAPER_TYPES (FBB, WFBB, WBD, GBD, Art Card, …) and a paperMapping {'chrom paper': 'Chromo Paper'} rename master rows and merge different Paper Type ids that share a name into one option (allIds). This breaks the rule that every choice list comes from the master. A Paper Type renamed or added in Master is shown under another name, or merged with an unrelated row.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:62`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:619`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:640`

Fix: List the Paper Type master rows as they are, one option per id. Fix duplicate or misspelt rows in the master, not in the screen.

### ARTWORK-JOBSHEET-20 [L] Prepress checklist is a code constant; the UI hard-codes '7 checks'
*hardcoded · both*

PREPRESS_CHECKS (dieline, dimensions, bleed, colours, resolution, fonts_barcode, overprint) is a constant in artwork-rules. setChecks refuses any other key. PrepressChecks.jsx prints `${r.checks.length} of 7 checks` for past revisions. The factory can't add or remove a check without a code change, and the '7' will be wrong as soon as the list changes.

Where: `backend/src/modules/artwork/domain/artwork-rules.ts:26`, `backend/src/modules/artwork/artwork.service.ts:339`, `frontend/src/modules/production/pages/ArtWork/components/PrepressChecks.jsx:73`

Fix: Move the checks to a master (e.g. Process Options kind 'prepress_check') with the current seven as seed data, and show the total from state.checks.length.

### ARTWORK-JOBSHEET-21 [L] Many toasts in ArtWork and Job Sheet screens have only one line (no title + message)
*toast · frontend*

These calls pass a single argument, so the toast shows a title with no message, or the raw server text as the title. This breaks the rule that every toast has a title and a message. Several also discard the server's reason, e.g. showError(`Failed to send to ${processType}`) ignores err.message, and makeFromSheet's notes are never shown.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:482`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:487`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:892`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:897`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2002`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2007`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2059`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2066`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:544`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1270`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1287`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1578`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:2597`, `frontend/src/modules/production/pages/ArtWork/components/PrepressChecks.jsx:25`

Fix: Use the two-argument form everywhere, e.g. showSuccess('Saved', msg) and showError('Not sent', err.message). In handleSendToProcessApproval, show the server's message and notes.

### ARTWORK-JOBSHEET-22 [L] Dead or always-failing controls: Sync Folder, and the Job Card No duplicate check
*dead-code · both*

(a) Both 'Sync Folder' buttons on the ArtWork form call /art-work/:id/sync-links. The backend always throws 400 ('Reading a Google Drive folder is not available'), and the toast blames the folder's sharing ('Make sure it is set to Anyone with link'). (b) The Job Sheet form checks Job Card No uniqueness through POST /custom-api/existingField with collection 'jobSheetPreparations'. The server only looks up users, roles, departments and designations, and answers { status: true } for anything else, so the check never finds a duplicate. The real duplicate is refused with 409 at save.

Where: `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:472`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1481`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:2615`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:419`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1711`, `backend/src/compat/admin/compat-other.controller.ts:72`

Fix: Remove the Sync Folder buttons (or hide them until the server supports it). Replace the existingField call with a JS number check against the documents registry (numberTaken), or drop it and show the 409 on the field.

### ARTWORK-JOBSHEET-23 [L] The 'is every ArtWork ready' rule is copied five times with legacy fields
*duplicate-code · frontend*

The readyCount / isApprovalPending block, which reads sendForApproval.status, correctionRequire and markAsFinalRevision, is repeated three times in the Job Sheet list's columns and twice in the form (validate, and the isAllArtworkReady memo). The server's single rule is artworkStatus === 'approved' and not revision-moved, so the copies can drift from it and from each other.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:598`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:626`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:693`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1880`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:2634`

Fix: Have the server send a per-row 'ready' flag (approved and on the current revision) and use one helper in production/utils.

### ARTWORK-JOBSHEET-24 [L] Design-number duplicate check can miss duplicates (search on 50 rows, the user's plants only)
*validation · backend*

check-number-exists runs artworks.list with q=<number>, an ILIKE across number, SOB, order, design number, client and product, limited to 50 rows and the caller's plant scope. It then looks for an exact match in those rows. A short or common number matching more than 50 rows, or an order at another plant of the company, gives exists=false.

Where: `backend/src/compat/orders/artwork/compat-artwork.controller.ts:279`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:281`

Fix: Query orders_received directly for an exact, case-insensitive artwork_number (not cancelled, excluding the current order) across the company.

### ARTWORK-JOBSHEET-25 [L] Job Sheet ArtWork picker loads up to 5000 ArtWorks in memory and silently drops the rest
*performance · backend*

batches-for-job-sheet calls artworks.list with a fixed { limit: 5000 }. It then filters category and paper type in JS with O(n·m) heads.find and lines.filter, and paginates in memory. With more than 5000 open ArtWorks, the oldest are never offered with no message. Each returned row also runs the full doc() (about 15 queries).

Where: `backend/src/compat/orders/artwork/compat-artwork.controller.ts:241`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:248`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:261`

Fix: Push the category, paper type and 'something left to plan' filters into SQL (the service already supports categoryId and paperTypeId) and paginate in the database.

### ARTWORK-JOBSHEET-26 [L] Cancelling a Job Sheet leaves its draft Gang Job open on a cancelled sheet
*data-integrity · backend*

A Gang Job is linked to its sheet only once submitted (GANGED_AS). The JS cancel check (requiresNoOpenSuccessors) therefore does not see a draft Gang Job, and JobSheetService.cancel has no hook for it. The draft stays in the Gang Jobs list (Draft tab) pointing at a cancelled sheet, and 'Send for Approval' then fails with 'complete the Job Sheet first'.

Where: `backend/src/modules/production/job-sheet.service.ts:599`, `backend/src/modules/production/gang-job.service.ts:144`

Fix: On sheet cancel, cancel its draft Gang Job with the same reason, or refuse the sheet cancel while a draft Gang Job exists.

### ARTWORK-JOBSHEET-27 [L] create-job-card answers jobCardNo with the sheet id; the slim sheet row pairs ArtWorks with the wrong SOBs
*consistency · backend*

(a) POST /job-sheet-preparation/create-job-card returns { jobCardNo: sheetId }, which is the sheet's UUID, not the card's number. (b) oldJobSheetRow pairs artworkNumbers (ordered by line_no) with sobNumbers[i], but sobNumbers comes from `array(select distinct … order by 1)`, which is sorted by number and de-duplicated. On pages over 100, rows show the wrong SOB against an ArtWork.

Where: `backend/src/compat/orders/production/compat-production.controller.ts:460`, `backend/src/compat/orders/production/production-shapes.ts:178`, `backend/src/modules/production/job-sheet.service.ts:811`

Fix: Return the card's number (card.number), and select SOB numbers in line_no order without distinct (or per row) for the pairing.

### ARTWORK-JOBSHEET-28 [L] Misleading or leftover UI on the ArtWork and Job Sheet lists and reminder flow
*ui · frontend*

Both lists' delete confirmation says 'Deleting this … will cause errors in the backend. Do you want to proceed?', although the server cancels safely with a reason. The Job Sheet list's unreachable 'deleted' tab branch, and the paper types it fetches with raw fetch() and a hard-coded token key and then never uses, are dead code. The reminder button validates and sends email, viewerEmails and designerName, but sendReminder ignores them and re-sends to the previous recipients, so an email changed in the form before a reminder is never used. 'Ready to Sent' is a typo.

Where: `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:774`, `frontend/src/modules/production/pages/ArtWork/ArtWork.jsx:232`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:431`, `frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:454`, `frontend/src/modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:538`, `backend/src/compat/orders/artwork/compat-artwork.controller.ts:412`

Fix: Reword the cancel confirmation (ask for the reason). Remove the unused fetch and dead tab. Either drop the recipient fields from the reminder call, or tell the user that recipients change only with a new Send Link.

## Job Card and Production Planning

**How it works today**

I traced every file in scope through both sides; nothing was run except read-only grep/sed.

1. **Making the Job Card.** It is made from a complete Job Sheet (POST /job-sheet-preparation/create-job-card/:id or POST /job-card-generate), in JobCardService.generate. It copies the sheet's rows, the SOBs' process and the paper figures at that moment (job_cards, job_card_rows, job_card_row_batches). A ganged sheet also gets one Product Job Card (PJC) per row, linked to the Gang Job and to each SOB.
2. **replan.** Each change to the card runs replan. JobPlanService turns the routings (or the card's own job_card_plan_steps) into planned operations. JobCalculationService then makes a frozen snapshot: paper from the sheet, ink from the PDF reading or the fixed Kg setting, plus the lines typed in "Material for this job" (job_card_materials). JobDemandService.follow keeps one Job Material Demand (JMD) per card in step with that snapshot.
3. **Create MR.** With production.demand_on_button on, the JMD waits as a draft. Create MR (POST /job-card-generate/:id/mr, from the Production Plan page) moves it to pending_approval. syncDemand then writes it as a systemDemand MR under the same id. With production.demand_review off it is approved and holds stock at once.
4. **Production Planning (frontend).** The page is the old JobCardGenerate list in planning mode plus the ERP-style ProductionPlanDoc. GET/PUT /production-planning/:id runs ProductionPlanService.view/save. The planner reorders steps, adds processes, picks machines from the Machine master, operators from Employees (floor_people with the machines they run) and tools from the Tool master. Saving writes job_card_plan_steps, may set the press, and replans.
5. **Job Card form.** The old 4.9k-line JobCardGenerateForm is still used for paper, cut, wastage, press and notes. It also shows JobCardInk and JobCardMaterials.
6. **Hand-off to Work Orders.** When the job is submitted to production, Work Orders make Operation Cards. MachinePlanningService.planJob books them onto machine calendars: own hours or plant shifts, working days, holidays, existing bookings and downtime. The board is GET /machine-planning.
7. **Status and cancel.** Job Card status runs open → not_started → in_process / stopped → completed / closed; it can be cancelled from open and revoked. Cancel and revoke move the JMD and the PJCs with the card. Finish and close move nothing for the PJCs.

### JOBCARD-PLANNING-02 [M] Turning 'Extra Sheet' off on the Job Card does not remove the wastage
*bug · both*

The switch sets wastage to "" (JobCardGenerateForm.jsx:585). The compat PUT reads wastage with numberOf(), which returns undefined for a blank value (compat-production.controller.ts:52-54), so the field is never put in the update input (:684). JobCardService.update keeps the old card.wastage. Failure scenario: a card has 200 wastage sheets; the user turns Extra Sheet off and saves. The toast says 'Job Card saved successfully', but the card, its paper sheets and its demand still carry 200 wastage sheets.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:585`, `backend/src/compat/orders/production/compat-production.controller.ts:52`, `backend/src/compat/orders/production/compat-production.controller.ts:684`

Fix: Send wastage: 0 when Extra Sheet is off. Alternatively, have the Job Card PUT read an explicitly blank wastage as 0, as the Job Sheet's inputOf does for its own fields.

### JOBCARD-PLANNING-03 [M] Job Card form lets users edit Quality, Mill, Trim Waste and Paper Size, but the server drops them
*bug · both*

These inputs are editable while the form is not read-only: Paper Size (in) L/W at JobCardGenerateForm.jsx:405-440, Trim Waste at :540-551, Quality at :677-686 and Mill at :689-698. The compat PUT /job-card-generate/:id only reads paperItemId, wastage, paperCut, jobSize, machineName and extraNotes (compat-production.controller.ts:682-688); JobCardInput has no such fields either. Failure scenario: a user changes Mill or Trim Waste, saves, and sees 'Job Card saved successfully'. On reload the old value is back, with no warning.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:540`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:677`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:689`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:405`, `backend/src/compat/orders/production/compat-production.controller.ts:682`

Fix: Make these fields read-only on the Job Card: they are the paper item's attributes, and the paper is changed only through paperItemId. If any must be kept, add it to JobCardInput and the update.

### JOBCARD-PLANNING-04 [M] Job Card details popup renders fields /full-details never returns, and shows a cost 'Financial Summary'
*bug · both*

fullDetails returns financials: {}, materialIssues: [], purchaseOrders: [] on every MR, a progress object with no completedSteps or totalSteps, and summary with only totalMRs (compat-production.controller.ts:699-716). The MR 'items' it returns are mrs.ofJob lines, which carry uom but no itemName or unit (mr.service.ts:881-884). The popup (JobCardDetailsPopup.jsx), opened from the Production Planning list, the MR page and Review, does the following: shows 'undefined/undefined steps' (:458); shows the PO, GRN and Issues tabs always empty with counts 0 (:493-500); always renders a Financial Summary of PO amount, tax, GRN value and issued value, all '-' (:672-700), which also breaks the no-cost rule on manufacturing screens; reads jobCard.shortfallItems, which is never sent (:712); shows item names as '-' and no units (:793-797); and checks an MR status 'rejected' that the platform does not have (sent_back) (:345). The live `materials` block the endpoint does return is ignored.

Where: `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:343`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:458`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:672`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:712`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:793`, `backend/src/compat/orders/production/compat-production.controller.ts:699`, `backend/src/modules/stock/mr.service.ts:881`

Fix: Rebuild the popup on what the server keeps. Show its `materials.materials` rows (needed, issued, reserved, free, short), the MRs with item names (add itemName to ofJob lines or join items in fullDetails), and links to the PO, GRN and issue pages. Drop the Financial Summary, the empty tabs and the 'rejected' path.

### JOBCARD-PLANNING-05 [M] Production Plan page calls every non-open job 'In production', including cancelled cards
*ui · frontend*

inProduction = !plan.editable (ProductionPlanDoc.jsx:140), and editable is just status === 'open' (production-plan.service.ts:144). A cancelled, completed or closed card therefore gets the headline 'In production: its Operation Cards keep this plan' (:148), stepper step 3 'In production' (:141), and a 'Work Order JC-…' link in the right panel (:295). Failure scenario: from the list's Cancelled tab, View on a cancelled card shows it as in production and links to a Work Order that was never made.

Where: `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:140`, `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:148`, `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:295`, `backend/src/modules/manufacturing/production-plan.service.ts:144`

Fix: Drive the bar and headline from plan.status: open is planning or MR made; not_started, in_process and stopped are in production; completed and closed are done; cancelled gets its own red headline and no Work Order connection.

### JOBCARD-PLANNING-06 [M] Create MR always says 'it waits on Review', even when the review is switched off
*toast · both*

The backend answers `${number} made: it waits on Review` (compat-production.controller.ts:576). The frontend hardcodes 'MR made: it waits on Review' (ProductionPlanDoc.jsx:138) and 'MR made' with '...: it waits on Review' (JobCardGenerate.jsx:169). With production.demand_review off, JobDemandService.ask approves the MR immediately and holds stock (job-demand.service.ts:209-211); createMr even returns that status (:111-112), but it is ignored. Failure scenario: a plant with the review off gets a message that sends the store to Review for an MR that is already approved.

Where: `backend/src/compat/orders/production/compat-production.controller.ts:576`, `backend/src/modules/production/job-demand.service.ts:209`, `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:138`, `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:169`

Fix: Word the message from the returned status: pending_approval gives 'waits on Review', approved gives 'approved: its stock is held'. Show the server's number in the toast message.

### JOBCARD-PLANNING-07 [M] Toasts with only a title (no message) on Job Card material, Production Plan and Machine Planning
*toast · frontend*

useDocAction's act() calls showSuccess(done) with one argument (shared/doc/useFlowDoc.js:61). So 'Production plan saved', 'MR made: it waits on Review' (ProductionPlanDoc.jsx:136, :138), 'Holiday added', 'Holiday removed' and '<machine>: hours saved' (MachinePlanning.jsx:81, :85, :90) are title-only. JobCardMaterials does the same: showError('Choose the material') (:66), showError('Type the quantity') (:67), showSuccess('Material added' / 'Material changed') (:78), showSuccess(`${itemName} removed`) (:93), and showError(serverMessage) with the server text as the title and no message (:82, :97).

Where: `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:136`, `frontend/src/modules/manufacturing/pages/MachinePlanning.jsx:81`, `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:66`, `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:78`, `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:82`, `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:93`, `frontend/src/shared/doc/useFlowDoc.js:61`

Fix: Let act() take a { title, message } for success, or a second string. Give every call a title plus message, e.g. showError('Material not saved', serverReason) and showSuccess('Material added', `${item} ${qty} ${uom} for ${process}`).

### JOBCARD-PLANNING-08 [M] Editing 'Material for this job' on the Production Plan page silently discards unsaved plan changes
*bug · frontend*

JobCardMaterials gets onChanged={reload} (ProductionPlanDoc.jsx:289). reload refetches the plan, `loaded` is recomputed from the new object (:93), and the effect setDraft(loaded) (:94) overwrites the planner's draft: reordered steps, machines, operators and tools. Failure scenario: the planner moves Lamination up and picks an operator, then adds glue in Material for this job. The order and choices revert with no warning, and 'Save plan' disappears. The material box is also editable in View mode, because JobCardMaterials checks only the right and the card status, not the page's editing flag.

Where: `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:93`, `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:289`, `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:48`

Fix: Only replace the draft when it is unchanged (or merge material-driven fields into it), or block material edits while the plan has unsaved changes. Pass an editable={mayChange} prop to JobCardMaterials.

### JOBCARD-PLANNING-09 [M] Machine Planning uses the first plant's calendar for every plant, and holidays go to the first plant
*bug · both*

board() reads the calendar, time zone, shifts, holidays and planning rules from input.plantIds[0] only (machine-planning.service.ts:267, :288, :295). Machines without their own hours get windows: null, and the page draws board.windows for them (MachinePlanning.jsx:154). Holidays of all plants are listed together with no plant (:296-299). addHoliday without plantId uses plantsFor(...)[0] (compat-machine-planning.controller.ts:42), and the page never sends a plantId (MachinePlanning.jsx:81). Failure scenario: a user with two plants on different shifts sees plant B's machines shaded by plant A's shifts. A holiday added for plant B lands on plant A and blocks bookings there.

Where: `backend/src/modules/manufacturing/machine-planning.service.ts:267`, `backend/src/modules/manufacturing/machine-planning.service.ts:288`, `backend/src/modules/manufacturing/machine-planning.service.ts:296`, `backend/src/compat/orders/production/compat-machine-planning.controller.ts:30`, `backend/src/compat/orders/production/compat-machine-planning.controller.ts:42`, `frontend/src/modules/manufacturing/pages/MachinePlanning.jsx:81`, `frontend/src/modules/manufacturing/pages/MachinePlanning.jsx:154`

Fix: Add a plant selector to the page (required when the user has more than one plant) and send plantId on both the board and holiday calls. Alternatively, compute windows and holidays per machine plant and return plantId on each holiday.

### JOBCARD-PLANNING-10 [M] Machine booking reads then writes without locking: concurrent submits can double-book a machine
*data-integrity · backend*

planJob reads the machine's bookings and downtime (machine-planning.service.ts:207), picks firstFree and updates operation_cards (:214). bookCard does the same: check clash (:244), then write (:251). Nothing locks the machine row and there is no exclusion constraint. Failure scenario: two Job Cards are submitted at the same moment (PLAN_ON_SUBMIT). Both transactions see the same free slot on the same press, and both write overlapping plannedStart/plannedEnd. The board then shows overlapping bars, which the docstring says cannot happen.

Where: `backend/src/modules/manufacturing/machine-planning.service.ts:207`, `backend/src/modules/manufacturing/machine-planning.service.ts:214`, `backend/src/modules/manufacturing/machine-planning.service.ts:244`, `backend/src/modules/manufacturing/machine-planning.service.ts:251`

Fix: Lock each machine before reading its bookings: `select id from machines where id = $1 for update`, or pg_advisory_xact_lock on the machine id, taken in id order inside planJob. Optionally add a btree_gist exclusion constraint on (machine_id, tstzrange(planned_start, planned_end)) for live cards.

### JOBCARD-PLANNING-11 [M] Job Card list builds a full document for up to 100 rows (N+1, hundreds of queries per page)
*performance · backend*

With up to DETAILED = 100 rows (compat-production.controller.ts:47), list() calls cardDoc for every row (:509-510). Each cardDoc runs JobCardService.get (documents x2, job_cards, increases, rows and batches), optionNames, mrs.ofJob, a demand query, paperFacts and orderNames (:172-186). mrs.ofJob itself does a full get plus an items query per MR (mr.service.ts:876-878). The Production Planning list asks for pages of 10-100 rows, so one page costs well over 1,000 queries; the status filter refetches it on focus.

Where: `backend/src/compat/orders/production/compat-production.controller.ts:47`, `backend/src/compat/orders/production/compat-production.controller.ts:509`, `backend/src/compat/orders/production/compat-production.controller.ts:172`, `backend/src/modules/stock/mr.service.ts:872`

Fix: Serve the list from JobCardService.list's single query (it already returns orders, clients, SOBs, categories and GSMs). Add the few columns the list shows (demand status, main MR id, artwork kind) with set-based subqueries, and keep cardDoc for the single-card GET.

### JOBCARD-PLANNING-01 [L] Product Job Cards (gang job) stay 'open' forever once the print run finishes or is closed
*data-integrity · backend*

moveProducts() is only called with 'cancel' (job-card.service.ts:331) and 'revoke' (:394); its 'complete' branch is never used. The places a Job Card finishes or closes never touch its PJCs: production-receipt.service.ts:324 and :522 (finish) and production-job.service.ts:407 (close). The PJC lifecycle also has no close action (production.module.ts:193-203). Every PJC of a finished ganged job therefore stays 'open'. PJCs are linked from each SOB (job-card.service.ts:160), and docs.transition enforces requiresNoOpenSuccessors over the whole downstream flow (documents.service.ts:246-250). Failure scenario: a 3-product gang job is completed. Afterwards Order 'reopen' and 'cancel' and SOB 'reopen' and 'cancel' (sales.module.ts:72-73, 93-94) are refused with 'PJC-… (open) is still open'. The document trail also shows each product card as open.

Where: `backend/src/modules/production/job-card.service.ts:194`, `backend/src/modules/production/job-card.service.ts:331`, `backend/src/modules/production/job-card.service.ts:394`, `backend/src/modules/manufacturing/production-receipt.service.ts:324`, `backend/src/modules/manufacturing/production-job.service.ts:407`, `backend/src/modules/production/production.module.ts:193`, `backend/src/core/documents/documents.service.ts:246`, `backend/src/modules/sales/sales.module.ts:72`

Fix: Give the PJC lifecycle the same finish and close transitions as its print run, or one 'follow' action. Call moveProducts with the matching action from finish, close, resume and unclose (or from a beforeStatus hook on JC), so PJCs always mirror their Job Card.

> Skeptic check: **partly** (was high). The mechanism is real. The PJC lifecycle (production.module.ts:192-203) has only complete, cancel and revoke. moveProducts (job-card.service.ts:194) is only called with 'cancel' (:331) and 'revoke' (:394), so the 'complete' action is dead code. A PJC's documents.status therefore stays 'open' after its print run finishes or closes. The claimed high-impact failure does not hold up. Order 'reopen' and 'cancel' and SOB 'reopen' and 'cancel' are already refused for any job that went this far, whether or not PJCs exist. Every downstream document they reach is still 'open' to openSuccessors. ArtWork (artwork.module.ts:43), Job Sheet (production.module.ts:93) and Gang Job (production.module.ts:110) all have closed: ['cancelled'] only. An approved ArtWork, a complete Job Sheet or an approved Gang Job already blocks the transition (documents.service.ts:246-250, 338-345). The stale PJC only adds names to a refusal that happens anyway. The Job Card page is not misled either: products() returns status: card.status, the print run's status (job-card.service.ts:211), not the PJC's own document status. What remains: (1) the Document Trail shows each product card as 'open'. It reads f.status straight from documents (compat-document-trail.controller.ts:32-40), and DocTrail.jsx:26 renders the PJC rows. (2) The unused 'complete' action. (3) Possibly a Gang Job cancel after a finished run names the PJCs as open. That is a cosmetic inconsistency plus dead code, not a data-integrity blocker.

### JOBCARD-PLANNING-12 [L] Production Planning picks the first 'job' MR even when it is cancelled
*bug · backend*

material() uses `(await this.mrs.ofJob(ctx, cardId)).find((m) => m.mrType === 'job')` without the status !== 'cancelled' filter that oldJobCard (production-shapes.ts:216-217) and the job-card service use. ofJob is ordered oldest first, so a cancelled earlier job MR is shown in the right panel and stepper instead of the live one. mayCreateMr also requires !plan.mr (ProductionPlanDoc.jsx:144), so Create MR is hidden.

Where: `backend/src/compat/orders/production/compat-production-planning.controller.ts:42`, `backend/src/compat/orders/production/production-shapes.ts:216`, `frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx:144`

Fix: Filter m.status !== 'cancelled' (and prefer the systemDemand one), the same as oldJobCard.

### JOBCARD-PLANNING-13 [L] Paper and ink can be typed in 'Material for this job', doubling the calculated lines and bypassing the paper limit
*validation · backend*

material-options lists every active item except finished goods (compat-production.controller.ts:552-553). enteredFigures refuses only finished goods (job-card.service.ts:555). A typed paper or ink line becomes a separate calculation line, and JobDemandService.ask sums lines per item (job-demand.service.ts:203-207). The system demand is synced without checkMr, so the card's paper limit (checkPaperLimit, job-card.service.ts:448) never applies. Failure scenario: someone types the card's paper '500 Sheets' as a reminder. The JMD now asks paperSheets + 500 and holds that much stock, with no limit check. The owner's rule is that paper and ink come from the Job Sheet and the PDF.

Where: `backend/src/compat/orders/production/compat-production.controller.ts:552`, `backend/src/modules/production/job-card.service.ts:555`, `backend/src/modules/production/job-demand.service.ts:203`

Fix: Exclude item types whose material is calculated (paper, ink) from material-options and refuse them in enteredFigures. Extra paper should go through a supplementary MR, which checkMr limits.

### JOBCARD-PLANNING-14 [L] The process chosen for a typed material is dropped from the calculation and demand
*data-integrity · backend*

job_card_materials.operation is saved (job-card.service.ts:587). But CalcInput.entered has no operation (domain/job-calculation.ts:40), the snapshot inputs leave it out (job-calculation.service.ts:59), and calculateJob writes operation: null for every entered line (domain/job-calculation.ts:71). job_material_demand_lines.operation (job-demand.service.ts:79) is therefore always null for typed lines. The ink and paper operationLabel comes from the built-in OPERATION_KINDS, not the tenant's Process Master catalogue (domain/job-calculation.ts:50).

Where: `backend/src/modules/production/domain/job-calculation.ts:40`, `backend/src/modules/production/domain/job-calculation.ts:71`, `backend/src/modules/production/domain/job-calculation.ts:50`, `backend/src/modules/production/job-calculation.service.ts:59`, `backend/src/modules/production/job-demand.service.ts:79`

Fix: Carry operation through enteredOf → snapshot inputs → calculateJob, and take labels from the OperationCatalogue (kinds.label) passed in.

### JOBCARD-PLANNING-15 [L] Job Card status words and colours are defined three times and disagree
*consistency · frontend*

JobCardGenerate.jsx:19-28 STATUS_CONFIG has Open orange and Not started blue. JobStatusFilter.jsx:7-12 has its own TABS and COLOUR. statusRegistry.js:235-246 'job', used by IndicatorPill on the Production Plan page, has Open gray and Not started red. The same card shows an orange Open badge on the list and a gray Open pill on its plan page. The list also has a hardcoded 'Status' column with Active/Inactive/Deleted (JobCardGenerate.jsx:301-310), although a Job Card is never inactive.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:19`, `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:301`, `frontend/src/modules/process_approval/components/JobStatusFilter.jsx:7`, `frontend/src/shared/doc/statusRegistry.js:235`

Fix: Read labels and colours from statusRegistry 'job' in the list badge and the tabs, and drop the Active/Inactive/Deleted column (the Cancelled tab covers it).

### JOBCARD-PLANNING-16 [L] Employee roles shown with Production Planning operators are a hardcoded list
*hardcoded · backend*

FLOOR_ROLES = { operator, assistant, helper, supervisor } is a constant (floor-people.service.ts:33) and roleOf refuses anything else (:35-39). Production Planning shows it as each operator's role (production-plan.service.ts:136, :151). The owner's rule is that every choice list comes from a master.

Where: `backend/src/modules/masters/floor-people.service.ts:33`, `backend/src/modules/manufacturing/production-plan.service.ts:136`

Fix: Move floor roles into a master (Reasons/Options kind 'floor_role', or its own table) and validate against it; keep the four as seeded defaults.

### JOBCARD-PLANNING-17 [L] Dead code and dead calls around Job Card
*dead-code · both*

(1) JobCardService.demandOf (job-card.service.ts:624-635) has no caller and still says 'Made from Material Planning', a page that was removed. (2) The non-planning branch of JobCardGenerate cannot be reached: /job-card-generate redirects to Production Planning (routesRegistry.js:127) and only <JobCardGenerate planning /> is used. That branch holds the list's Create MR (JobCardGenerate.jsx:165-193), the 'Job Card Scheduling' title (:198) and ViewComponent (:359); the lazyLoad export JobCardGenerate (lazyLoad.jsx:171) is unused. (3) JobCardGenerateForm.handleSaveJobCard (:2700-2721), which uses alert(), is never called. (4) The form fetches /user and /paper into allUsers and paperItems, which are never read (:2601-2602, :883-884). (5) The list fetches /paper-type into a discarded state (JobCardGenerate.jsx:123, :136). (6) The 'in_planning' demand status remains only for the removed Material Planning (domain/job-demand.ts:16).

Where: `backend/src/modules/production/job-card.service.ts:624`, `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:165`, `frontend/src/Admin/routesRegistry.js:127`, `frontend/src/Admin/utils/lazyLoad.jsx:171`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:2700`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:2601`, `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:136`, `backend/src/modules/production/domain/job-demand.ts:16`

Fix: Delete demandOf, the planning=false branch and its export, handleSaveJobCard, and the unused /user, /paper and /paper-type fetches. Retire in_planning once no data holds it.

### JOBCARD-PLANNING-18 [L] 'Which process does a material line go to' is implemented three times; the paper-type resolver twice
*duplicate-code · both*

plan-steps.materialStepOf (domain/plan-steps.ts:103), used by operation-readiness, does it once. ProductionPlanService.view re-implements it as firstTaking/lineStep plus the 'paper from the step before' rule (production-plan.service.ts:95-108). JobCardService.materialList does it again as defaultOperation (job-card.service.ts:542-547). They can drift: readiness, the plan page and the material box would then put a line on different steps. On the frontend, JobCardGenerate.jsx:37 keeps its own resolveJobCardPaperTypes while JobCardPrintView.jsx:373 exports a different one, and both dig into populated fields the compat card does not send.

Where: `backend/src/modules/production/domain/plan-steps.ts:103`, `backend/src/modules/manufacturing/production-plan.service.ts:95`, `backend/src/modules/production/job-card.service.ts:542`, `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:37`, `frontend/src/modules/process_approval/components/JobCardPrintView.jsx:373`

Fix: Use materialStepOf in both services. Use the card's own paperTypes (production-shapes mastersOf) through one shared helper.

### JOBCARD-PLANNING-19 [L] Production Planning list offers Cancel for every status; the backend cancels only open cards
*validation · frontend*

disableDeleteCondition={() => false} (JobCardGenerate.jsx:362) shows the remove (cancel) action on not started, in process, stopped, completed and closed cards. The JC lifecycle allows cancel only from 'open' (production.module.ts:151). The user types a reason and then gets a 409.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerate.jsx:362`, `backend/src/modules/production/production.module.ts:151`

Fix: disableDeleteCondition={(row) => row.jobCardStatus !== 'open'}.

### JOBCARD-PLANNING-20 [L] Machine Planning board lists work areas and job-worker places as machines; its connections sit in a left panel
*ui · both*

board() selects every active machines row for the plants (machine-planning.service.ts:273-274), with no placeKind = 'machine' filter. The Machine master itself applies that filter with realOnly (machines.service.ts:300), so factory areas and job-worker places appear as rows. The page's ErpSidebar (MachinePlanning.jsx:106-110) uses the default left side for its 'Related' connections (Work Orders, Downtime), whereas new screens put connections in the right panel.

Where: `backend/src/modules/manufacturing/machine-planning.service.ts:273`, `backend/src/modules/masters/machines.service.ts:300`, `frontend/src/modules/manufacturing/pages/MachinePlanning.jsx:106`

Fix: Filter eq(machines.placeKind, 'machine') on the board (or show places in a separate group), and render the Related/Rules sidebar with side="right".

### JOBCARD-PLANNING-21 [L] Paper and ink units hardcoded as 'Sheets' and 'Kg'; paper limit counts only items kept in 'Sheets'
*hardcoded · backend*

materialList writes uom 'Sheets' for paper and 'Kg' for ink (job-card.service.ts:527, :532). Order-increase and reprint MRs ask 'Sheets' and 'Kg' (:773, :805). calculateJob writes 'Sheets' and 'Kg' (domain/job-calculation.ts:64-65). paperSheetsAsked counts only paper items whose stockUom is exactly 'Sheets' (job-card.service.ts:410). A paper kept in another unit, e.g. 'Sheet' or a ream, escapes the paper limit and may fail toStockUnits on its demand line.

Where: `backend/src/modules/production/job-card.service.ts:410`, `backend/src/modules/production/job-card.service.ts:527`, `backend/src/modules/production/job-card.service.ts:773`, `backend/src/modules/production/domain/job-calculation.ts:64`

Fix: Take the paper's and ink's units from the item (stockUom and its conversions) or from a settings key. Count the paper limit after converting with items.toStockUnits rather than filtering on a unit name.

### JOBCARD-PLANNING-22 [L] Job Card form reloads each SOB by number and prefers the live SOB process over the card's frozen copy
*data-integrity · frontend*

On load the form fetches /sales-order-booking?filter={sobNo} once per SOB (JobCardGenerateForm.jsx:1853-1865), an N+1. It then takes lamination from the live SOB first (:2310-2320, sob.frontLamination before source.frontLamination). The card keeps the SOB process as of when it was made, and followSob only updates open cards (job-card.service.ts:242). A completed or closed card therefore prints and shows lamination edited on the SOB after the job ran.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:1853`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:2310`, `backend/src/modules/production/job-card.service.ts:242`

Fix: Render the process from the card's own artWorkDetails (already in the GET /job-card-generate/:id answer) and drop the per-SOB fetches.

### JOBCARD-PLANNING-23 [L] Saving the Job Card writes the paper size into an empty Job Size
*bug · frontend*

When the card has no jobSize and the cut is 1, the form fills jobSize with the Job Sheet's paper size (JobCardGenerateForm.jsx:2473), and handleSubmit sends it. jobSize is a material field (job-card.service.ts:63). The update changes it, replans and audits it, and refuses the whole save with 409 if an MR of the card is open (:281-288). Failure scenario: a user only edits the notes and gets 'job size can't change while MR … is open', or the card silently gets a job size nobody typed.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:2473`, `backend/src/modules/production/job-card.service.ts:63`, `backend/src/modules/production/job-card.service.ts:281`

Fix: Show the paper size as a placeholder or hint, but send jobSize only when the user changed it (compare to initialJobCard), or send only changed fields.

### JOBCARD-PLANNING-24 [L] Press dropdown offers printing machines of every plant
*validation · frontend*

The Job Card's Press field loads /machine?status=1 and keeps every machine whose operationKinds include printing (JobCardGenerateForm.jsx:759-764), with no plant filter. The server refuses a machine of another plant ('stands in another plant', machines.service.ts:284) only after the user picks it.

Where: `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:759`, `backend/src/modules/masters/machines.service.ts:284`

Fix: Filter by the card's plantId (pass plantId to the machine list), or take the options from the Production Plan's machineOptions for printing.

### JOBCARD-PLANNING-25 [L] Material, ink and press reads swallow failures and show nothing
*bug · frontend*

JobCardMaterials.load catches any error and sets an empty, non-editable list (JobCardMaterials.jsx:41-43). JobMaterials sets [] and renders nothing (JobMaterials.jsx:21). JobCardInk sets null (JobCardInk.jsx:15). The form's press read is .catch(() => {}) (JobCardGenerateForm.jsx:908). A 403 or 500 looks exactly like 'no material' or 'no press', and users cannot tell the box failed to load.

Where: `frontend/src/modules/process_approval/components/JobCardMaterials.jsx:41`, `frontend/src/modules/process_approval/components/JobMaterials.jsx:21`, `frontend/src/modules/process_approval/pages/JobCardInk.jsx:15`, `frontend/src/modules/process_approval/pages/JobCardGenerateForm.jsx:908`

Fix: Show the shared LoadProblem (with Retry) when the read fails, as MachinePlanning does.

## Inventory buying: MR, Review, RFQ, Quotation, PO, Gate Entry, GRN, QC, returns

**How it works today**

I traced each step from the page through the API service and compat controller to the platform service and its tables.

- **MR and Review:** an MR is made from the Job Card (a "systemDemand" MR) or by hand. The reviewer opens Stock ▸ (LineStockPopup) to approve less than asked, take from stock, take another paper or take incoming goods. That choice is saved per line by PUT /lines/:id/stock-choice in MrService.setStockChoice (mr_lines.review_qty, buy_qty, mr_line_lots, alternative_of lines). POST /review-lines then decides each line: JobDemandService.reviewLines for Job Card MRs, MrService.review for the rest. Approved lines are sent for RFQ.
- **RFQ and quotes:** RfqService locks the MRs and asks no more than each line still needs. Each supplier gets a hashed one-time link; the public supplier page goes through SupplierQuotePageService.
- **Quotation Review:** awards quotes per line. sendForPo makes one draft PO per supplier at the quoted rates (terms and rates locked).
- **PO:** PoService handles draft → (approval) → sent → partly received / received → closed. A Revise PO edits the lines of a sent PO.
- **Gate entry:** the lorry is recorded first. A GRN claims the entry.
- **GRN and QC:** the GRN is a draft until Send to QC, which posts the goods into quality stock at landed cost. The QC (complete-qc) records accepted and rejected in the PO line's unit. With the grn_post right it posts at once: accepted goods go to usable stock and are received on the PO; rejected goods go to blocked stock and a purchase return is made automatically.
- **Returns and debit notes:** a purchase return is reviewed (keep / retest / scrap), sent, then the supplier decides replacement or debit note. A debit note closes the PO line short and raises a re-order MR. Debit notes can be settled, disputed, agreed or cancelled.
- **Compat layer:** it maps the platform statuses to the current app's words (sent_to_qc→pending_qc, qc_done→posted, raised→accepted). Option lists come from GET /inventory/settings/enums; reasons come from the Reasons master, but payment terms, transport modes and GST rates are lists in the code.

### BUYING-01 [H] GST rate dropdowns break once the enums load: the server sends plain numbers, the screens expect {value,label}
*bug · both*

old-enums.ts sets GST_RATES to plain numbers ([0, 0.25, 3, 5, 12, 18, 28, 40]) and returns them unchanged as gstRates. The frontend fallback (inventoryConstants.js) is a list of {value, label} objects, and gstOptions() reads r.value. Once GET /inventory/settings/enums answers, enums.gstRates is number[]. As a result, `list.some(r => Number(r.value) === n)` is never true, so the current rate is always added as '18% (not allowed)', and every server option renders with value and label undefined, i.e. empty. Affected: the GST select on PO lines (PoItemsGrid, PurchaseOrderForm), the buyer's quote entry (QuoteEntryModal) and Supplier Terms. The supplier's public page reads its own gst.rates as numbers and is not affected.

Where: `backend/src/compat/inventory/stock/old-enums.ts:64`, `backend/src/compat/inventory/stock/old-enums.ts:89`, `frontend/src/modules/inventory/hooks/useInventoryEnums.js:72`, `frontend/src/modules/inventory/components/po/PoItemsGrid.jsx:149`, `frontend/src/modules/inventory/components/QuoteEntryModal.jsx:471`, `frontend/src/modules/inventory/pages/PurchaseOrderForm.jsx:1687`, `frontend/src/modules/inventory/pages/SupplierTerms.jsx:158`, `frontend/src/config/inventoryConstants.js:92`

Fix: Have the enums route send gstRates as GST_RATES.map(value => ({ value, label: `${value}%` })), the same shape as the other option lists. Import core/tax/gst-rates instead of keeping a second copy in old-enums.

> Skeptic check: **confirmed**. Confirmed. backend/src/compat/inventory/stock/old-enums.ts:64 sets GST_RATES to plain numbers, and :89 returns them unchanged as gstRates. compat-inventory-settings.controller.ts:152 spreads inventoryEnums() into the enums response, and nothing after it replaces gstRates (the later keys are agingBuckets, rejectionReasons, the reason lists and defaultGstPercent). The frontend fallback (inventoryConstants.js:92) holds {value,label} objects. Once query.data arrives, useInventoryEnums.js:74 uses enums.gstRates, a number[]. `Number(r.value)` is then NaN, so the current rate is always added as 'N% (not allowed)'. Every server option is rendered by the r.value / r.label consumers in PoItemsGrid.jsx:149, PurchaseOrderForm.jsx:1687, QuoteEntryModal.jsx:471 and SupplierTerms.jsx:158, so each one is blank with an undefined value. The breakage is visible on every purchase line that has a GST select.

### BUYING-02 [H] QC fails for decimal quantities: the accepted quantity is sent as an unrounded float
*bug · both*

QualityCheckDoc sends acceptedQty = num(receivedQty) - rejected without rounding. checkQc (the inEntry branch) runs assertUnitQuantity on the accepted quantity and refuses any value where roundTo(q, 3) !== q. Example: received 300.3 Kg, rejected 100.1 Kg gives acceptedQty 200.20000000000002, and the server answers 'Line 1: 200.20000000000002 is not a quantity of Kg (at most 3 decimals)'. A partial rejection cannot be recorded on many decimal Kg or Ltr receipts.

Where: `frontend/src/modules/inventory/pages/QualityCheckDoc.jsx:226`, `frontend/src/modules/inventory/pages/QualityCheckDoc.jsx:230`, `backend/src/modules/receiving/domain/receiving-rules.ts:92`, `backend/src/modules/receiving/domain/receiving-rules.ts:95`, `backend/src/compat/inventory/receiving/compat-grn.controller.ts:237`

Fix: Send only rejectedQty (the server works out the rest), or round acceptedQty to the unit's decimals on the page. On the server, also round given entry quantities to the unit's decimals within an epsilon before assertUnitQuantity.

> Skeptic check: **confirmed**. Confirmed. QualityCheckDoc.jsx:29 defines num as parseFloat, and :230 sends acceptedQty = Math.max(0, num(receivedQty) - rejected) without rounding. In node, 300.3-100.1 gives 200.20000000000002 (also 10.3-0.1 and 1.1-0.2). compat-grn.controller.ts:237 passes it through as acceptedQuantity (its num is just Number), so inEntry is true. receiving-rules.ts:92 takes the given value as is, and :95 assertUnitQuantity (receiving-rules.ts:53) throws because roundTo(q,3) !== q. Nothing upstream rounds it. A partial rejection on a decimal Kg/Ltr receipt is refused with a 422 on many ordinary values.

### BUYING-03 [M] Job Card MR review skips the plant-scoped approve right, the own-MR check and the approval steps
*security · backend*

POST /material-requisition/:id/review-lines has @RequirePermission('materialRequisition_approve'), which only checks that the user holds the right somewhere. For a Job Card MR (mr.systemDemand) it calls JobDemandService.reviewLines(ctx, id, decisions, comment) without the actor. That method has no assertCan with the MR's company or plant, no _own check, and no workflow.assertMayDecide; MrService.review has all three for other MRs. An approver of plant B can approve, cut or reject plant A's Job Card MRs, and a person can approve their own job's material. This is the main Job Card → Review path.

Where: `backend/src/compat/inventory/mr/compat-mr.controller.ts:569`, `backend/src/compat/inventory/mr/compat-mr.controller.ts:580`, `backend/src/modules/production/job-demand.service.ts:122`, `backend/src/modules/stock/mr.service.ts:530`

Fix: Pass `who` into JobDemandService.reviewLines and check it as MrService.review does: assertCan(actor, 'materialRequisition_approve', { companyId, plantId }), the _own right when the actor requested it, and the approval request step when one is pending.

> Skeptic check: **partly** (was high). The core claim holds. The guard (auth.guard.ts:61) calls can(req.auth, p) with no org, so it only checks that the right is held somewhere. compat-mr.controller.ts:580 calls demands.reviewLines(ctx, mr.id, decisions, comment) with no actor. JobDemandService.reviewLines (job-demand.service.ts:122-183) never runs assertCan with the MR's company/plant and has no _own check. docs.transition and its beforeStatus hooks take no actor either. syncDemand (mr.service.ts:914) sets requestedBy = ctx.userId, so self-approval of one's own Job Card MR is possible even for a user without materialRequisition_approve_own. The plant-scope bypass only matters where approve rights are granted per plant. One part is overstated: the 'skips workflow.assertMayDecide / approval steps' claim does not apply, because Job Card demands never create approvalRequests (job-demand.service.ts uses only document lifecycle transitions). The same gap exists in decideAll (compat-mr.controller.ts:512, demands.review). Severity is lowered to medium: the caller must already hold the approve right, and the exposure is self-approval and cross-plant approval by internal staff.

### BUYING-04 [M] Job Card MR approval checks free stock before locking the item holds (race on firm holds)
*data-integrity · backend*

setDemandDecisions runs assertChosenStock, which reads reservations.allocation, before this.lock and lockHoldsOf. MrService.review locks the item holds first (line 535) and checks after (line 561). JobDemandService.reviewLines locks only the MR. Two Job Card MRs approving the same paper at the same moment can both pass the free-stock check and both get held. The rule that the first held keeps it then depends on timing.

Where: `backend/src/modules/stock/mr.service.ts:993`, `backend/src/modules/stock/mr.service.ts:995`, `backend/src/modules/stock/mr.service.ts:535`, `backend/src/modules/production/job-demand.service.ts:128`

Fix: In setDemandDecisions, take this.lock and lockHoldsOf first, then read the MR again and run assertChosenStock, in the same order as MrService.review.

### BUYING-05 [M] PO revision that lowers a line keeps the old line status and ignores open GRNs; the PO can get stuck
*bug · backend*

PoService.update (revision mode) writes the new quantity and quantityStock (lines 380-384) but never runs poLineStatus or poReceiptAction again. Lowering a line to what was received leaves the PO 'partially_received' with nothing open. The GRN open quantity is 0 and shortClose has 0 to close, so it never reaches received. The lower limit (line 334) is received + closed short only, ignoring draft and in-QC GRNs. Lowered below that, the QC posting later fails in changeLines; recordQc leaves the GRN at QC passed, and every Post after that fails, with the goods stuck in quality stock. update() also reads the PO with get(), not lock().

Where: `backend/src/modules/purchasing/po.service.ts:285`, `backend/src/modules/purchasing/po.service.ts:334`, `backend/src/modules/purchasing/po.service.ts:380`, `backend/src/modules/purchasing/po.service.ts:736`, `backend/src/modules/receiving/grn.service.ts:390`

Fix: Use this.lock() in update(). Add receipts.inOpenGrns() to the lower limit. After the lines change, work out each line's status again (poLineStatus) and apply poReceiptAction to the PO.

### BUYING-06 [M] Editing a gate entry can attach a PO from another plant
*validation · backend*

linkPo refuses a PO of another plant (line 223), and create takes the PO's plant. update() lets the edit change poId (lines 184-192) and checks only the PO's status and supplier, never po.plantId against entry.plantId. claimForGrn compares only the poId. A delivery recorded at plant A's gate can be moved to plant B's PO and received by a GRN at plant B.

Where: `backend/src/modules/receiving/gate-entry.service.ts:184`, `backend/src/modules/receiving/gate-entry.service.ts:223`, `backend/src/modules/receiving/gate-entry.service.ts:273`

Fix: In update() (and in claimForGrn as a safeguard), refuse a PO whose plantId differs from entry.plantId, with the same words as linkPo.

### BUYING-07 [M] Payment terms, transport modes, GST rates and return dispositions are lists in the code, kept in several copies
*hardcoded · both*

PAYMENT_TERMS (payment-terms.ts) also sets the values allowed by a settings z.enum. TRANSPORT_MODES (po.service.ts) is checked in update and used in a z.enum. GST rates are typed three times (core gst-rates.ts, old-enums.ts, frontend inventoryConstants.js). Return dispositions, decisions, debit note types and QC statuses are fixed opts() in old-enums, and the frontend fallback repeats the terms and modes. A factory cannot add 'Net 120' or 'Tempo' without a code change, and the copies drift (BUYING-01 is one case). The memory notes these masters are still open.

Where: `backend/src/modules/purchasing/domain/payment-terms.ts:4`, `backend/src/modules/purchasing/po.service.ts:35`, `backend/src/core/tax/gst-rates.ts:8`, `backend/src/compat/inventory/stock/old-enums.ts:64`, `backend/src/compat/inventory/stock/old-enums.ts:75`, `frontend/src/config/inventoryConstants.js:48`, `frontend/src/config/inventoryConstants.js:102`

Fix: Move payment terms, transport modes and GST slabs into masters or a settings list, like the Reasons kinds. Validate against those rows, and serve them through /settings/enums as the only source. Remove the typed copies in old-enums and inventoryConstants.

### BUYING-08 [L] Send for PO falls back to a typed 7-day delivery instead of the lead-days setting
*hardcoded · backend*

sendForPo sets deliveryDate = today + (the longest quote delivery days || 7). The supplier quote page takes its default from the setting stock.default_lead_days (DEFAULT_LEAD_DAYS). A PO from quotes without delivery days always gets 7 days.

Where: `backend/src/modules/purchasing/quotation-review.service.ts:258`, `backend/src/modules/purchasing/supplier-quote-page.service.ts:148`

Fix: Read DEFAULT_LEAD_DAYS for the review's company and plant and use it as the fallback.

### BUYING-09 [L] Changing only a draft GRN's receipt date deletes the counted (catch-weight) quantity
*bug · backend*

When update() is called without lines but with a new receiptDate, it rebuilds the line input from grn.lines without countedQuantity (line 270). checkCount returns null, and the lines are inserted again with countedStock null, so the sheet count is lost. It is reachable through PUT /inventory/grn/:id without items.

Where: `backend/src/modules/receiving/grn.service.ts:269`, `backend/src/modules/receiving/grn.service.ts:270`, `backend/src/modules/receiving/domain/receiving-rules.ts:40`

Fix: Add `countedQuantity: l.countedStock` to the rebuilt line input (and to the re-check in sendToQc at line 294).

### BUYING-10 [L] heldIn still counts blocked stock of cancelled purchase returns
*data-integrity · backend*

heldIn filters `d.status <> 'closed'`. A return cancelled with its GRN (status 'cancelled', goods reversed out of the blocked lot) still adds rejected − kept − … to that lot's held quantity. The hold hooks then show a phantom hold by a cancelled PR.

Where: `backend/src/modules/receiving/purchase-return.service.ts:819`, `backend/src/modules/receiving/purchase-return.service.ts:739`

Fix: Filter on `d.status not in ('closed', 'cancelled')`.

### BUYING-11 [L] A supplier stays excluded from earlier quotes after its debit note is cancelled
*bug · backend*

debitedSuppliers selects every debit_note_lines row, cancelled debit notes included. earlierQuotes drops those suppliers, so a supplier whose disputed debit note was cancelled (the supplier was right) is never offered again for that need.

Where: `backend/src/modules/receiving/debit-note.service.ts:191`, `backend/src/modules/purchasing/rfq.service.ts:620`, `backend/src/modules/purchasing/rfq.service.ts:684`

Fix: Join documents and leave out debit notes with status 'cancelled'.

### BUYING-12 [L] The open-GRN status list is typed three times; gate entries have their own MIN_REASON
*duplicate-code · backend*

The 'GRN not yet posted' statuses ('draft', 'sent_to_qc', 'qc_passed', 'qc_failed') appear as NOT_POSTED in grn.service, inline in openGrnQuantities, and as OPEN_GRN in purchase-return.service. A new GRN status would need three edits or receipts would be counted twice. gate-entry.service defines MIN_REASON = 5 instead of importing it from lifecycle.

Where: `backend/src/modules/receiving/grn.service.ts:38`, `backend/src/modules/receiving/grn.service.ts:599`, `backend/src/modules/receiving/purchase-return.service.ts:52`, `backend/src/modules/receiving/gate-entry.service.ts:20`

Fix: Export a single NOT_POSTED list from grn.service (or receiving-rules) and use it in all three queries. Import MIN_REASON from core/documents/lifecycle.

### BUYING-13 [L] Skip-QC UI and route can never work; the GRN compat doc comment is out of date
*dead-code · both*

The reader always returns qualityCheckRequired: true, and POST /grn/:id/skip-qc always answers 400. Still, the GRN form offers 'No: accepted without QC' (behind grn_skip_qc, and the value is not kept). The GRN page has 'no inspection' notice branches and the QC page a Skip QC action. The controller's doc comment says reset QC, amend and gate entries are 'not on the platform', though all three are implemented.

Where: `frontend/src/modules/inventory/pages/GoodsReceiptNoteForm.jsx:992`, `frontend/src/modules/inventory/pages/GoodsReceiptNoteDoc.jsx:59`, `frontend/src/modules/inventory/pages/QualityCheckDoc.jsx:256`, `backend/src/compat/inventory/receiving/compat-grn.controller.ts:273`, `backend/src/compat/inventory/receiving/compat-grn.controller.ts:55`, `backend/src/compat/inventory/receiving/old-receiving.ts:264`

Fix: Remove the Inspection-needed select, the qualityCheckRequired === false branches, the Skip QC action and the skip-qc route, or build skip-QC on the platform. Correct the doc comment.

### BUYING-14 [L] API wrappers and endpoints for routes the backend does not have
*dead-code · frontend*

inventoryModule.service.js exports functions for routes no compat controller serves. Examples: grn pending-qc, ready-to-post, by-po and by-supplier; PO pending-approvals, pending-receipt and by-supplier; rfq pending and by-supplier; purchase-return pending, stats, by-supplier and can-create; debit-note create, pending, stats, by-vendor and by-purchase-return; MR substitute and substitute-signoff. Some, like /grn/pending-qc, would be read as GET /:id. No page calls any of them.

Where: `frontend/src/api/services/inventoryModule.service.js:249`, `frontend/src/api/services/inventoryModule.service.js:297`, `frontend/src/api/services/inventoryModule.service.js:373`, `frontend/src/api/services/inventoryModule.service.js:594`, `frontend/src/api/services/inventoryModule.service.js:780`, `frontend/src/api/services/inventoryModule.service.js:807`, `frontend/src/api/endpoints.js:278`

Fix: Delete the unused wrappers and their ENDPOINTS entries so the service layer lists only real routes.

### BUYING-15 [L] Debit note screens keep actions and a list tab for statuses the platform never produces
*ui · frontend*

Platform debit notes are only raised (shown as accepted), disputed, settled or cancelled, and DN_STATUS_IN maps partially_settled to null. DebitNoteDoc still has 'Send to supplier' for draft, 'Supplier accepted' for sent, and part-settlement notices (part settlements are refused). The list has a 'Partly settled' tab that is always empty.

Where: `frontend/src/modules/inventory/pages/DebitNoteDoc.jsx:188`, `frontend/src/modules/inventory/pages/DebitNoteDoc.jsx:232`, `frontend/src/modules/inventory/pages/DebitNoteDoc.jsx:89`, `frontend/src/modules/inventory/listConfigs.js:200`, `backend/src/compat/inventory/receiving/old-receiving.ts:46`

Fix: Remove the draft, sent and partially_settled branches and the Partly settled tab, so the page shows only the statuses and buttons the platform has.

### BUYING-16 [L] The compat dispute route fills in a reason, so the service's reason check never applies
*validation · backend*

DebitNoteService.dispute requires a reason of at least 5 characters. The compat route passes `String(body?.reason ?? '').trim() || 'Disputed by the supplier'`, so an empty dispute is accepted and stored with made-up words.

Where: `backend/src/compat/inventory/receiving/compat-debit-note.controller.ts:133`, `backend/src/modules/receiving/debit-note.service.ts:117`

Fix: Pass the trimmed reason as given and let the service refuse a short one.

### BUYING-17 [L] N+1 queries on the gate entry list
*performance · backend*

GateEntryService.list runs a separate get() for each row, and each get() makes 4 queries, so a 50-row page makes about 200. The GRN list reads its rows in batches.

Where: `backend/src/modules/receiving/gate-entry.service.ts:335`

Fix: Load the headers, documents, linked PO and GRN numbers, and lines for all page ids in one query each, and build the rows in memory.

### BUYING-18 [L] The same run/toastError action helper is copied into each document page
*duplicate-code · frontend*

`run(key, fn, {success, done})` and `toastError(title)` are copied in PurchaseOrderDoc, GoodsReceiptNoteDoc, VendorRFQDoc, QuotationReviewDoc and DebitNoteDoc (and in StockAdjustmentDoc and MaterialIssueDoc). QualityCheckDoc has its own version that always uses the title 'Could not save'.

Where: `frontend/src/modules/inventory/pages/GoodsReceiptNoteDoc.jsx:124`, `frontend/src/modules/inventory/pages/PurchaseOrderDoc.jsx:266`, `frontend/src/modules/inventory/pages/VendorRFQDoc.jsx:221`, `frontend/src/modules/inventory/pages/QuotationReviewDoc.jsx:135`, `frontend/src/modules/inventory/pages/DebitNoteDoc.jsx:186`, `frontend/src/modules/inventory/pages/QualityCheckDoc.jsx:199`

Fix: Move them into one shared useDocRun hook (in shared/doc or inventory/hooks) that always shows a toast with a title and a message.

### BUYING-19 [L] The frontend GST engine is a hand-kept copy that says it is generated by a script that does not exist; the two default GST % differ
*consistency · both*

frontend gstEngine.js says it is 'GENERATED … by backend/scripts/sync-gst-engine.js'. That script is not in backend/scripts, so the copy is kept by hand next to core/money/gst-engine.ts. The frontend's default rate follows the company setting (setDefaultGst); the backend gstOf falls back to a fixed 18. A line without a gstPercent can be priced differently on the screen and on the server.

Where: `frontend/src/modules/inventory/utils/gstEngine.js:1`, `frontend/src/modules/inventory/utils/gstEngine.js:28`, `backend/src/core/money/gst-engine.ts:17`, `backend/src/core/money/gst-engine.ts:36`

Fix: Restore a sync or parity check that compares the two engines, or correct the header. Have the backend resolve the default GST from the purchasing.default_gst_percent setting before it calls the engine.

### BUYING-20 [L] Stock ▸ 'Use this' does nothing on click while problems are listed, and the popup bypasses the API services
*ui · frontend*

useThis() returns silently when there are problems, but the button stays enabled, so a click gives no feedback. The popup also calls apiClient on hard-typed URLs (lines/:id/stock, stock-choice, take-incoming, move-hold) instead of materialRequisitionService.

Where: `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:195`, `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:464`, `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:82`, `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:202`

Fix: Disable Use this while problems.length > 0, with a tooltip. Add getLineStock, setStockChoice, takeIncoming and moveHold to materialRequisitionService and call them from the popup.

### BUYING-21 [L] Gate entry Send back and Cancel show no success toast
*toast · frontend*

The ReasonDialog confirm handlers for Send back and Cancel entry call the action, close the dialog and refetch, with no toast. Save and Link PO on the same form show showSuccess(title, message).

Where: `frontend/src/modules/inventory/pages/GateEntryForm.jsx:180`, `frontend/src/modules/inventory/pages/GateEntryForm.jsx:181`

Fix: After success, call showSuccess('Sent back', `${doc.gateEntryNumber} refused at the gate`) and showSuccess('Cancelled', `${doc.gateEntryNumber} was cancelled`).

### BUYING-22 [L] The enums send only active QC reject reasons, so older GRNs show raw codes
*consistency · backend*

The enums route builds rejectionReasons from reject.active only, although grnRejectReasons also returns labels for inactive codes. The QC and GRN pages show the reason through labelOf('rejectionReasons', code). Once a reason is deactivated in the Reasons master, the GRNs already rejected for it show the raw code instead of its label.

Where: `backend/src/compat/inventory/stock/compat-inventory-settings.controller.ts:154`, `backend/src/modules/receiving/grn-reject-views.ts:30`, `frontend/src/modules/inventory/pages/QualityCheckDoc.jsx:347`

Fix: Send every reason with an active flag, offer only the active ones in selects, and use the full list for labels.

## Stock, Store inventory, Floor inventory, holds

**How it works today**

How it works today:
- StockLedgerService.post/reverse is the only code that writes stock_balances and stock_movements. Each posting locks its lots in a fixed order and checks the stock never goes below zero, including at later dates for a back-dated posting. Values follow the moving average. ReservationService.assertOutflow then takes an item|plant advisory lock and refuses any usable outflow beyond free stock plus the MR line's own hold. I found no balance writes anywhere else.
- Holds are worked out live by ReservationService and never stored. Each line first gets its own goods, then the queue is served first-held (or by need date when set). A stopped job keeps only its own goods. HoldHistoryService logs every change to change_log before commit.
- Store and floor are location kinds. 'store' and 'production' are usable; 'production' is the Floor Inventory section; WIP holds job special stock. StockTransferService moves usable stock within one plant, and only Floor-marked items may go to a production place. MaterialIssueService sends Store items to the job's WIP (issue_to_job) lot by lot: own lots first, then by expiry and age.
- Floor supply: FloorTopUpService.requestForJob builds draft Store→Floor transfers when a job is submitted and on "Ask the store". FloorTopUpService.afterPosting runs inside every ledger posting (onPosted hook); when stock.floor_top_up=request it tops the floor up to its Max with draft transfers. Floor consumption is posted from the Operation Card.
- Read side: the compat layer (StockViewService + old-stock.ts) rebuilds lots, shares holds across them, and builds the Stock Balance (store/floor sections), the item page, quarantine, reconcile and the dashboard. "As on" reports come from a separate StockReportsService.
- The reorder/low-stock list uses ProjectedStockService (projected stock against the reorder point). The Stock Balance "Low stock" uses usable on-hand against the same reorder point. The Review Stock popup comes from LineStockService.
- The ledger itself is sound. The defects sit in the floor top-up side effects, the duplicated lookups for where the floor and store are and which batches are usable, and mismatches between what the backend sends and what the screens show.

### STOCK-01 [H] Floor top-up runs inside a transfer's submit while it is still a draft: double-counts it and can add unposted lines to it
*bug · backend*

StockTransferService.submit calls ledger.post (line 207) before docs.transition('submit') (line 213). post() then runs the onPosted handlers (stock-ledger.service.ts:227), and FloorTopUpService.afterPosting → request() runs inside the same submit. At that moment the transfer is still 'draft', so shortages() counts its lines in `coming` (draft transfers to the floor) while on_floor already includes the quantity just posted: the same goods are counted twice. Worse, request() looks for 'an open top-up draft' (status draft, reason like 'Floor top-up:%') and finds the very transfer being submitted, then calls transfers.update on it: its lines are deleted and re-inserted with new lines appended, and submit then marks it submitted. Example: Min 10 / Max 20, the store had 3, so a draft for 3 was made. Later 50 arrive in the store and the keeper submits the draft. The floor is still below Min, toMove > 0, and the new lot lines are appended to the transfer being posted. The submitted TRF now lists lines that never moved, and the document no longer matches its material document.

Where: `backend/src/modules/stock/stock-transfer.service.ts:207`, `backend/src/modules/stock/stock-transfer.service.ts:213`, `backend/src/modules/stock/stock-ledger.service.ts:227`, `backend/src/modules/stock/floor-top-up.service.ts:52`, `backend/src/modules/stock/floor-top-up.service.ts:89`, `backend/src/modules/stock/floor-top-up.service.ts:96`

Fix: Run the onPosted handlers only after the source document has changed status (e.g. queue them with beforeCommit), or pass the posting's reference doc id to afterPosting and leave that transfer out of both the 'coming' sum and the 'open draft' lookup. Never update a transfer that is being submitted.

> Skeptic check: **confirmed**. I traced it in the code and it holds. StockTransferService.submit (stock-transfer.service.ts:207) calls ledger.post before docs.transition('submit') at :213. post() runs every postedHandler in the same transaction (stock-ledger.service.ts:227), and stock.module.ts:93 registers FloorTopUpService.afterPosting there. The setting stock.floor_top_up defaults to 'request' (stock.module.ts:96), so this path runs by default. When a draft to a production location is submitted, afterPosting → request() → shortages() counts on_floor after the move, and also counts the same transfer's lines in `coming`, because it sums every transfer with d.status='draft' (floor-top-up.service.ts:58-59). The same goods are counted twice, so the floor can be left under-requested. If it is still below Min, the open-draft lookup at floor-top-up.service.ts:89-92 (draft, same from/to, reason like 'Floor top-up:%') finds the transfer being submitted. Nothing excludes it, and transfers.update runs on it. The row lock is already held in the same transaction and the status is still 'draft', so the update is allowed. It deletes the lines and re-inserts them with the new lot lines added. The submit then uses its in-memory `t` for the posting and marks the transfer submitted, so the saved TRF lists lines that never moved. One correction to the reported impact: update() re-runs check() on the old lines (stock-transfer.service.ts:186). Those lines' store lots were just emptied by the posting. If the old lot now holds less than its line (for example the new goods arrived in another batch), check throws a 409 'only 0 are in Store' and the whole submit is refused with a confusing error. Only when the lot still has enough (same or no batch) are the phantom lines added silently. Both outcomes are real defects on the main Store→Floor path. The double count in `coming` also affects 'Floor supply:' job drafts, since any draft to the floor counts. High is correct.

### STOCK-02 [M] An error in the automatic floor top-up aborts the user's own stock posting
*bug · backend*

afterPosting runs synchronously inside every ledger.post (stock-ledger.service.ts:227) with no error isolation. Any DomainError from transfers.create/update in request() rolls back the posting that triggered it: a floor entry at the Operation Card, a Store→Floor transfer, a return, and so on. shortages() takes the floor from p.issue_location_id without checking its status (floor-top-up.service.ts:43). If that place is switched off after the policy was saved, StockTransferService.check throws 'The destination … is switched off' (stock-transfer.service.ts:88) and every posting of that floor item fails with an unrelated message. The 200-line cap on a draft that keeps growing (floor-top-up.service.ts:98, stock-transfer.service.ts:93) has the same effect.

Where: `backend/src/modules/stock/stock-ledger.service.ts:227`, `backend/src/modules/stock/floor-top-up.service.ts:43`, `backend/src/modules/stock/floor-top-up.service.ts:210`, `backend/src/modules/stock/stock-transfer.service.ts:88`

Fix: Make the top-up best-effort: run it in a savepoint and catch and log DomainErrors, or queue it after commit. Also filter inactive places in shortages() as floorFigures does.

### STOCK-03 [M] 'Which place is the floor / the store' is worked out three different ways
*consistency · backend*

shortages() takes the policy's issue location (any status) else the first active production place ordered by NAME, and the source as replenish/receiving else the first store by NAME (floor-top-up.service.ts:43-44). It ignores the item-type policy row for places. floorFigures() uses the item or type policy issue location else the first production place ordered by CODE, and the first store by CODE (lines 143-148). The Operation Card consumes floor stock from org.manufacturingPlaces().production, the first production place by code, ignoring the storage policy's issue location (operation-card.service.ts:600; org.service.ts:198-199). With two production places or two stores in a plant, the top-up and the job supply can fill one floor while entries consume from another. 'Coming' and 'on floor' are then summed against different places, and jobs report 'the floor has none' while drafts keep filling the other place.

Where: `backend/src/modules/stock/floor-top-up.service.ts:43`, `backend/src/modules/stock/floor-top-up.service.ts:44`, `backend/src/modules/stock/floor-top-up.service.ts:145`, `backend/src/modules/stock/floor-top-up.service.ts:148`, `backend/src/modules/manufacturing/operation-card.service.ts:600`, `backend/src/core/org/org.service.ts:198`

Fix: Add one helper, e.g. StoragePolicyService.floorPlacesOf(plantId, items), that returns the floor and source places (policy item row, then type row, then active place by code), and use it in shortages, floorFigures, the operation-card entry and Ask the store.

### STOCK-04 [M] The 'usable batch' test is copied in about six places and the floor top-up copy is wrong
*duplicate-code · backend*

Reservation, hold history and stock reports test usable stock with the batch ROOT (coalesce(sb.parent_id, sb.id)), status 'usable', and expiry against the company's local date (reservation.service.ts:140-143, 160-161, 323-326; hold-history.service.ts:273-276, 338-341). FloorTopUpService.lotLines joins only the child batch and compares to the database's current_date (floor-top-up.service.ts:118-120). MaterialIssueService.lotsFor does it a third way, in JS with one batches.record call per lot (material-issue.service.ts:194). So an automatic top-up draft can pick a split batch whose parent is blocked or expired, or one that expired today in IST while the UTC date says otherwise. That draft is then refused at Submit by the ledger's batch check, or by STOCK-02 kills the triggering posting.

Where: `backend/src/modules/stock/floor-top-up.service.ts:118`, `backend/src/modules/stock/floor-top-up.service.ts:120`, `backend/src/modules/stock/reservation.service.ts:143`, `backend/src/modules/stock/reservation.service.ts:326`, `backend/src/modules/stock/hold-history.service.ts:276`, `backend/src/modules/stock/material-issue.service.ts:194`

Fix: Export one SQL fragment for usable batch stock (root batch, status, company-local expiry) from reservation.service, or reuse ReservationService.usableLots, and use it in lotLines and lotsFor.

### STOCK-05 [M] Per-job floor supply treats the shared floor stock as if it all belonged to each job
*bug · backend*

requestForJob computes toMove = need − onFloor − coming (floor-top-up.service.ts:181). onFloor is the whole free floor stock of the item and coming is every draft transfer to the floor, including other jobs' drafts. When job A (needs 10) and job B (needs 10) are submitted with 10 on the floor, neither raises a transfer, though 20 are needed. Job B then finds the floor empty at its entry ('Ask the store'). Floor stock is shared (owner 2026-11-23), so the other submitted jobs' still-to-use quantities must be counted.

Where: `backend/src/modules/stock/floor-top-up.service.ts:181`, `backend/src/modules/stock/floor-top-up.service.ts:185`, `backend/src/modules/manufacturing/operation-card.service.ts:404`

Fix: Subtract what the other open jobs' floor lines still have to use (or the item's reserved quantity on the floor) before comparing, or compare the floor against the total still-to-use of every submitted job.

### STOCK-06 [M] The stock list filtered by bin spreads the whole plant's holds over that bin's lots only
*bug · backend*

GET inventory/stock?location=X calls view.lots with storageLocationId (compat-stock.controller.ts:175). ledger.balances then returns only that bin's lots (stock-view.service.ts:45), and shareReservations hands the item|plant hold to those lots alone (stock-view.service.ts:74). In the unfiltered view the same hold sits on the item's own section or earlier-expiring lots in other bins. StockTransferForm loads lots with ?location=<from bin> and pre-fills Available and the quantity as quantity − reservedQty (StockTransferForm.jsx:70, 87). Choosing a From bin can therefore show 0 available on a lot that is free in the full Stock Balance.

Where: `backend/src/compat/inventory/stock/compat-stock.controller.ts:175`, `backend/src/compat/inventory/stock/stock-view.service.ts:45`, `backend/src/compat/inventory/stock/stock-view.service.ts:74`, `frontend/src/modules/inventory/pages/StockTransferForm.jsx:70`, `frontend/src/modules/inventory/pages/StockTransferForm.jsx:87`

Fix: Share the holds over all of the items' lots at the plant, then filter to the bin asked for, as itemTotals already does for the totals.

### STOCK-07 [M] In the Review Stock popup, a line's own held lots show as not free, so its own lots can't be picked
*bug · both*

LineStockService builds heldOn from every line's hold, including the line being reviewed (line-stock.service.ts:53-58), and sets each lot's free = quantity − heldOn (line 61). freeToTake for the same line is alloc.free + holdsNow (line 65). For an approved line that already holds a lot, that lot shows 0 free. LineStockPopup disables its checkbox when l.free <= 0 and refuses a lot quantity above lot.free (LineStockPopup.jsx:161, 362). The reviewer cannot re-pick the lots the line itself holds (approvedFixed/mayMoveHold edits), although the headline says they are free to take.

Where: `backend/src/compat/inventory/stock/line-stock.service.ts:53`, `backend/src/compat/inventory/stock/line-stock.service.ts:61`, `backend/src/compat/inventory/stock/line-stock.service.ts:65`, `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:161`, `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx:362`

Fix: Leave sits.get(lineId) out when building heldOn (or add the line's own picks back per lot) so lot free means free for this line.

### STOCK-08 [M] Stock Balance 'As on' counts stock the live Stock Balance never shows
*consistency · backend*

The live Stock Balance reads free stock only (freeOnly: special_stock = '') and leaves out quality-inspection lots (stock-view.service.ts:45, 75). The 'As on' table (InventoryTracking AsOfTable → reports/stock-summary → StockReportsService.balance) filters only by scope, item, type and section. Its section test is 'production place' vs 'not production' (stock-reports.service.ts:79), with no special-stock, stock-type or place-kind filter. Store Inventory 'as on' therefore includes job stock in WIP, finished goods, job-worker places, QC stock and quarantine. Picking today's date gives very different quantities and values from the live view of the same moment.

Where: `backend/src/modules/reports/stock-reports.service.ts:79`, `backend/src/modules/reports/stock-reports.service.ts:236`, `backend/src/compat/inventory/stock/stock-view.service.ts:45`, `frontend/src/modules/inventory/pages/InventoryTracking.jsx:63`

Fix: Give the balance report an option matching the Stock Balance (free stock, no quality stock, store/production kinds only, sectioned the same way) and use it from AsOfTable.

### STOCK-09 [M] Three different 'Low stock' numbers
*consistency · both*

(1) The Stock Balance Low stock tile (GET stock/summary) counts items with allQuantity > 0 and ≤ minLevel (compat-stock.controller.ts:376). The Low stock tab (GET stock/items?low=1) keeps every item with allQuantity ≤ minLevel, out-of-stock ones included (line 205), so the tab lists more rows than the tile says. (2) Both use usable on-hand against the reorder point. The dashboard's lowStockCount (compat-dashboard.controller.ts:82) and the Low stock list use ReorderService (projected stock = on hand + on order + in RFQ + requested − wanted, plus job shortages). The same item can be 'Low stock' on Stock Balance and absent from the Low stock list, or the other way round, and the tile text says 'Usable stock at or below minimum'.

Where: `backend/src/compat/inventory/stock/compat-stock.controller.ts:205`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:376`, `backend/src/compat/inventory/stock/old-stock.ts:108`, `backend/src/compat/inventory/stock/compat-dashboard.controller.ts:82`, `frontend/src/modules/inventory/pages/InventoryTracking.jsx:180`

Fix: Use one test for the tile and the tab. Either take the Stock Balance low status from ReorderService's isLow (projected), or label it clearly as on-hand and link to the Low stock list for the buying view.

### STOCK-10 [M] Return leftovers posts stock with only the Job Card right; stock_post is never checked
*security · backend*

POST production-jobs/:id/return-leftovers requires jobcardgenerate_update (compat-production-jobs.controller.ts:205-207). ProductionJobService then calls issues.returnFromWip(ctx, id, mrIds, input) without an actor (production-job.service.ts:305), so neither MaterialIssueService nor the ledger runs assertCan(stock_post). The same return made from the Material Issue page needs stock_post (stock-documents routes / rights-map). A planner with the Job Card right can move WIP stock back to the store or into quarantine. The frontend gates the button on jobcardgenerate_update too (Leftovers.jsx:31).

Where: `backend/src/compat/orders/production/compat-production-jobs.controller.ts:207`, `backend/src/modules/manufacturing/production-job.service.ts:305`, `backend/src/modules/stock/material-issue.service.ts:372`, `frontend/src/modules/manufacturing/pages/Leftovers.jsx:31`

Fix: Pass the actor through to returnFromWip (and on to ledger.post) so stock_post is asserted for the plant, or require stock_post on the route as well.

### STOCK-11 [M] The storage policy's allowed locations are saved but never enforced
*validation · backend*

material_storage_policies.allowed_location_ids is described as 'The storage locations it may sit in, each checked by the service' (schema stock.ts:192). It is only used to validate the policy's own receiving, issue and replenish places (storage-policy-rules.ts:56-59). No transfer, GRN put-away, adjustment or ledger posting reads it (grep finds no other use). A store keeper can move or receive an item into any store or floor place the policy forbids, and the master setting silently does nothing.

Where: `backend/src/db/schema/stock.ts:192`, `backend/src/modules/stock/domain/storage-policy-rules.ts:56`, `backend/src/modules/stock/stock-transfer.service.ts:82`

Fix: Check the destination (and receipt or adjustment location) against storagePolicyFor(...).allowedLocationIds in StockTransferService.check, the GRN receipt and the adjustment line checks. Or drop the field if it isn't wanted.

### STOCK-12 [M] On the item page, Material Issue and Stock Transfer movements have no document link and show raw codes
*consistency · both*

compat-stock item() names the reference as REFERENCE_TYPE[ref_type] ?? ref_type (compat-stock.controller.ts:304). REFERENCE_TYPE only maps GRN, ADJ, PR, AUD, MR and MATDOC (old-stock.ts:266-268). A movement posted by a Material Issue (doc type 'MI') or a Stock Transfer ('TRF') is sent as 'MI' or 'TRF'. The frontend's referenceOf expects 'MaterialIssue' and 'StockTransfer' (stockMovement.js:32-42), so these, the most common store movements, show the label 'MI'/'TRF' with no link. Manufacturing references (OPC, production receipts, challans) fall through the same way.

Where: `backend/src/compat/inventory/stock/old-stock.ts:266`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:304`, `frontend/src/modules/inventory/utils/stockMovement.js:32`

Fix: Add MI: 'MaterialIssue' and TRF: 'StockTransfer' (and the manufacturing doc types) to REFERENCE_TYPE, or send the platform doc type and map it in one place on the frontend with docUrlOf.

### STOCK-13 [L] Item page shows always-empty columns: Job Card in 'Reserved for', Ordered / In stock / Supplier / Expected in 'Coming in'
*ui · both*

The backend always sends jobCardId: null, jobCardNo: null for holders (compat-stock.controller.ts:279; old-stock.ts:88). For POs it sends supplier '', expected null, ordered null, received null, inGrn 0 (compat-stock.controller.ts:290). StockItemPage still renders a 'Job Card' column (StockItemPage.jsx:214) that is always '—', and PO columns 'Ordered' and 'In stock' that always read 0 (q(null)) (lines 228-233). That misleads at a glance. The hold tooltip in InventoryTracking also shows '— · MR-…' for every hold.

Where: `backend/src/compat/inventory/stock/compat-stock.controller.ts:279`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:290`, `frontend/src/modules/inventory/pages/StockItemPage.jsx:214`, `frontend/src/modules/inventory/pages/StockItemPage.jsx:229`, `frontend/src/modules/inventory/pages/InventoryTracking.jsx:114`

Fix: Fill jobCardNo from material_requisitions.job_doc_id, and supplier, ordered, received and expected from the PO lines (the projection already knows the PO). Otherwise drop those columns.

### STOCK-14 [L] Stock Reconcile's Rebuild button can never succeed
*dead-code · both*

The reconcile table lists only mismatched lots, and each row has a Rebuild action (StockReconcile.jsx:50-54, 152). The backend rebuild refuses exactly those lots ('The platform never sets a stock balance by hand') and returns changed:false only for lots that already match (compat-stock.controller.ts:429-435). The button is gated on inventoryStock_adjust while the route needs the ledger-check right, and its success toast says 'Stock rebuilt'. The rows also read row.unit and row.ledgerRows, which oldReconcile never sends (ledgerRows: null; no unit).

Where: `frontend/src/modules/inventory/pages/StockReconcile.jsx:38`, `frontend/src/modules/inventory/pages/StockReconcile.jsx:54`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:429`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:362`

Fix: Remove the Rebuild action (and the rebuild route) and say 'report it' on mismatched rows. Send unit if the table shows it.

### STOCK-15 [L] Material Issue 'saved as draft' toasts have a title but no message
*toast · frontend*

showSuccess(title, description): two calls pass only a title, against the owner's rule that every toast has a title and a message.

Where: `frontend/src/modules/inventory/pages/MaterialIssueForm.jsx:586`, `frontend/src/modules/inventory/pages/MaterialIssueForm.jsx:663`

Fix: e.g. showSuccess("Saved", `${number} saved as a draft: Issue it when the goods leave the store`).

### STOCK-16 [L] Double-submit safety that isn't there, plus dead code and stale comments
*dead-code · both*

StockTransferForm and MaterialIssueForm send clientRequestId and their comments promise 'a double click / retry gets the transfer already created' (StockTransferForm.jsx:25, 110; MaterialIssueForm.jsx:152, 572). The compat controllers ignore it (compat-stock-documents.controller.ts:68-85, 175), so a retry after a timeout makes a second draft. inventoryStockService.getIntegrity calls /inventory/stock/integrity, which has no route: it falls into GET :id → 404, and nothing uses it. The compat-adjustments comments say Amend and material-issue activity are 'not on the platform', but both routes exist (compat-adjustments.controller.ts:38, 293).

Where: `frontend/src/modules/inventory/pages/StockTransferForm.jsx:25`, `frontend/src/modules/inventory/pages/MaterialIssueForm.jsx:152`, `backend/src/compat/inventory/stock/compat-stock-documents.controller.ts:175`, `frontend/src/api/services/inventoryModule.service.js:63`, `backend/src/compat/inventory/stock/compat-adjustments.controller.ts:38`, `backend/src/compat/inventory/stock/compat-adjustments.controller.ts:293`

Fix: Either honour clientRequestId (pass it as an idempotency key on create) or remove it and its comments. Delete getIntegrity and fix the stale comments.

### STOCK-17 [L] Dashboard 'today' uses the server's midnight and counts returns as issues
*bug · backend*

todayActivity uses `const since = new Date(); since.setHours(0,0,0,0)`, which is the server's local midnight (UTC on the VPS), not the company's time zone. Between 00:00 and 05:30 IST the counts show yesterday's activity. Elsewhere 'today' is (now() at time zone co.time_zone)::date, e.g. MaterialIssueService.stats. issuesCreated counts every movement type matching /issue/, which also counts 'issue_return' (returns from the floor).

Where: `backend/src/compat/inventory/stock/compat-dashboard.controller.ts:66`, `backend/src/compat/inventory/stock/compat-dashboard.controller.ts:86`

Fix: Compute the start of the company's local day with localToday(company.timeZone) / SQL at time zone. Count issue and issue_to_job only.

### STOCK-18 [L] Stock Adjustment lot picker can't tell lots apart, is capped at 500 and may show stale quantities
*ui · frontend*

The line picker shows each lot as '{itemName} ({quantity} {unit})' with no bin or batch (StockAdjustmentForm.jsx:604-606). Two lots of one item in different bins or batches look alike. The list comes from the dropdown cache of /inventory/stock with limit 500 (StockAdjustmentForm.jsx:112; useDropdownData.jsx:597), which is cached for 5 minutes and persisted in localStorage for up to a day. Lots after the first 500 (sorted by item name) can't be chosen, and 'Current qty' and the below-zero check can use old figures. Only lots with stock are listed, so stock found in an empty lot or batch can't be entered from the form.

Where: `frontend/src/modules/inventory/pages/StockAdjustmentForm.jsx:112`, `frontend/src/modules/inventory/pages/StockAdjustmentForm.jsx:604`, `frontend/src/hooks/useDropdownData.jsx:597`

Fix: Show item · bin · batch · qty in the option and search the server instead of a capped cached list. Fetch lots fresh (not from the dropdown cache), and allow an item + bin + batch entry for found stock.

### STOCK-19 [L] A stock adjustment line with a typed item name creates a new item master
*data-integrity · backend*

When no stock row id is given, CompatAdjustmentsController.input resolves the item with resolveItem(..., { create: true }) (compat-adjustments.controller.ts:98). resolveItem creates an item (type 'other' by default) when no master matches the typed name (shared.ts:189-195). An API call, or a form line without a lot, can therefore add stock under a made-up item. That bypasses Masters, against the owner's masters-first rule.

Where: `backend/src/compat/inventory/stock/compat-adjustments.controller.ts:98`, `backend/src/compat/inventory/shared.ts:195`

Fix: Use create: false for adjustments (refuse an unknown item) so stock is only adjusted for items in the master.

### STOCK-20 [L] Lists and kinds copied or hard-coded in several places
*hardcoded · both*

USABLE_KINDS is copied in old-stock.ts:27 and again as ['store','production'] in line-stock.service.ts:59, beside reservation.service.ts:15. Transfer purposes are hard-coded twice on the frontend (StockTransfer.jsx:17 PURPOSE, StockTransferForm.jsx:18 PURPOSES) and again in the backend (stock-transfer.service.ts:23). StockAdjustmentForm keeps its own TYPE_LABELS/STATUS_LABELS (StockAdjustmentForm.jsx:48-64), which differ from the backend's ('Audit Adjustment' vs 'Stock count', 'Write Off' vs 'Write off'), although the select already uses enumOptions('adjustmentTypes'). IssueMaterial has a hard-coded status/colour TABS list (IssueMaterial.jsx:11), and StockAging a hard-coded 60-day colour threshold (StockAging.jsx:21).

Where: `backend/src/compat/inventory/stock/old-stock.ts:27`, `backend/src/compat/inventory/stock/line-stock.service.ts:59`, `frontend/src/modules/inventory/pages/StockTransfer.jsx:17`, `frontend/src/modules/inventory/pages/StockTransferForm.jsx:18`, `frontend/src/modules/inventory/pages/StockAdjustmentForm.jsx:48`, `frontend/src/modules/manufacturing/pages/IssueMaterial.jsx:11`, `frontend/src/modules/inventory/pages/StockAging.jsx:21`

Fix: Import USABLE_KINDS from reservation.service. Serve transfer purposes and adjustment types through the inventory enums endpoint (useInventoryEnums) and read their labels there. Take status colours from the shared status config.

### STOCK-21 [L] N+1 queries on quarantine, list pages and floor figures; no index on transfer destination
*performance · backend*

The quarantine page loops over held lots, calling returns.heldIn and docIdsByNumber per lot (compat-stock.controller.ts:328-331), and lastInflows runs one query per lot (stock-view.service.ts:187-196). The MaterialIssue and StockTransfer lists call get() per row (material-issue.service.ts:569; stock-transfer.service.ts:284). For every draft, get() also works out plannedFrom per line (lotsFor with one batches.record per lot, plus claimsFor → demandRows/ownOf) (material-issue.service.ts:519-520). The compat layer then calls mrs.get per row (compat-stock-documents.controller.ts:183). The floor 'coming' subqueries filter stock_transfers by to_location_id and stock_transfer_lines by item_id, and neither has an index (stock-documents.ts:39, 62); these run on every floor posting via afterPosting.

Where: `backend/src/compat/inventory/stock/compat-stock.controller.ts:330`, `backend/src/compat/inventory/stock/stock-view.service.ts:187`, `backend/src/modules/stock/material-issue.service.ts:520`, `backend/src/modules/stock/material-issue.service.ts:569`, `backend/src/db/schema/stock-documents.ts:39`

Fix: Batch heldIn and lastInflows over all lots in one query. Skip the draft plan in list reads (plan: false) and batch-load the MR heads. Add indexes on stock_transfers(tenant_id, to_location_id) and stock_transfer_lines(tenant_id, item_id).

### STOCK-22 [L] 'Take incoming' always says the other job must buy again, even when the incoming was free
*toast · backend*

POST …/take-incoming always answers 'Taken for this job: the other job buys it again' (compat-line-stock.controller.ts:60). holderLineId may be null (taking free incoming that no job was promised, line 64), and then the message is wrong.

Where: `backend/src/compat/inventory/stock/compat-line-stock.controller.ts:60`, `backend/src/compat/inventory/stock/compat-line-stock.controller.ts:64`

Fix: Word the message by case: with a holder, name the MR it was taken from; without one, say 'Taken from free incoming for this job'.

### STOCK-23 [L] Material Issue: page link in the Actions menu; activity route has no plant check; no stale-copy check on edit
*ui · both*

MaterialIssueDoc puts a page link ('Pick List') into actionsMenu (MaterialIssueDoc.jsx:162), against the owner's 'no menus of page links' rule; it belongs in the right-panel connections. The material-issue activity route checks only stock_read, with no assertCan on the slip's company or plant, while the adjustment activity route does check (compat-adjustments.controller.ts:306 vs 314-322). The Material Issue update has no assertFresh(__v) check, so two people editing a draft overwrite each other silently; the Stock Transfer update does check (compat-stock-documents.controller.ts:131 vs 337-342).

Where: `frontend/src/modules/inventory/pages/MaterialIssueDoc.jsx:162`, `backend/src/compat/inventory/stock/compat-adjustments.controller.ts:316`, `backend/src/compat/inventory/stock/compat-stock-documents.controller.ts:337`

Fix: Move the Pick List link to the connections panel. Add assertCan(READ, {companyId, plantId}) to the issue activity route. Add assertFresh to the material-issue update as the transfer has.

### STOCK-24 [L] A back-dated stock adjustment records today's lot quantity as its 'before / after'
*bug · backend*

After posting, StockAdjustmentService.post reads the lot's current balance as lotAfter and computes lotBefore = after − movement (stock-adjustment.service.ts:331-335). For a back-dated adjustment (postingDate in an open earlier day), later movements are already in the balance, so the document's System qty and New qty show today's stock instead of the stock at the posting date.

Where: `backend/src/modules/stock/stock-adjustment.service.ts:331`, `backend/src/modules/stock/stock-adjustment.service.ts:335`

Fix: Take the lot's running balance at the posting moment from the ledger (sum of movements with moment ≤ the posting's) for lotBefore and lotAfter.

## Manufacturing, Shop Floor, QC, FG stock, Dispatch

**How it works today**

How it works today: when a Job Card is submitted (ProductionJobService.submit) it gets one Operation Card per planned step. It also gets a draft Material Issue and, if the setting allows, a draft Store→Floor transfer. Each step's output is checked in step-flow.ts: a step can take only what the step before it gave (or the paper issued, for the first step), scaled by its frozen plan. 'good' is counted in the step's input unit.

Work on a step is recorded two ways:
- Desk entries: OperationCardService.addEntry. Waste reasons come from Reasons kind=waste, and waste over the allowance either warns or blocks (a setting).
- The machine console: MachineScreenService start/pause/complete with operation_card_timers. Pause can carry a downtime reason (Reasons kind=downtime), which opens a running Downtime Entry; Resume ends it.

The in-process QC gate (withChecks/checkStateOf) applies when the Process Master ticks a step and an active in_process check list fits the product's category. The step's output is then held (Stop) or passed on with a warning (Warn), set by the two settings. Process QC is decided under processQc_decide.

Finish (ProductionReceiptService.finish) posts finished pieces into the FG store as 'quality' stock (or 'unrestricted' for categories that skip QC). Each product is capped by its last step's output and the over-production %. The receipt also consumes the job's WIP in proportion and posts scrap. An FG Quality Check splits a receipt into usable stock and quarantine (blocked). Finished Goods Stock offers write-off, move to another order, and release from quarantine.

Dispatch (old-style DispatchForm → compat → DispatchService) checks each line against the order's usable FG stock, using shareOf/checkLine and an optional over-delivery %. It posts a 'delivery' and closes fully dispatched orders. Customer returns put pieces back into quarantine and reopen the order. Costs are still computed and sent by the backend (receipts, closures, reports), but the screens mostly hide them.

### MANUFACTURING-01 [M] FG lots still waiting for QC can be written off or moved to another order, which breaks or strands the FG Quality Check
*data-integrity · both*

FgStockService.move accepts a lot of any stockType. FinishedGoodsStock shows 'Write off…' and 'Move to order…' on every lot, including the 'In QC' (stockType quality) ones. FgQualityService.form/decide work from the receipt's original movements and line quantities: it posts l.quantity out of 'quality' stock with specialRef = the original order. Scenario: receipt PRD-1 brings in 1,000 pieces as quality stock, and someone writes off 100 of the In-QC lot. Inspect then tries to move 1,000 out of quality and the ledger refuses (only 900 there), so the receipt can never be inspected. Moving In-QC pieces to another order instead leaves them as quality stock of an order with no receipt. They never appear in the 'To inspect' list, so they stay stuck 'In QC'. In both cases ProductionReceiptDoc keeps showing awaitingQc from the original movements, and the job's closeCheck blocks the job from closing ('waits for its QC').

Where: `backend/src/modules/manufacturing/fg-stock.service.ts:85`, `backend/src/modules/manufacturing/fg-stock.service.ts:126`, `frontend/src/modules/manufacturing/pages/FinishedGoodsStock.jsx:106`, `backend/src/modules/manufacturing/fg-quality.service.ts:82`, `backend/src/modules/manufacturing/fg-quality.service.ts:163`, `backend/src/modules/manufacturing/production-receipt.service.ts:359`

Fix: Refuse FG moves of stockType 'quality' in FgStockService.move ('inspect it first'), and hide the Write off / Move actions for In-QC lots on the page. Alternatively, have FG QC read the current quality balance per line rather than the receipt quantity.

> Skeptic check: **confirmed** (was high). I re-traced the whole path and the defect is real. FgStockService.move (backend/src/modules/manufacturing/fg-stock.service.ts:85-140) never checks lot.stockType. A write-off posts fg_write_off from the lot as it is, and to_order posts fg_to_order with toStockType: lot.stockType, so 'quality' stock lands on the other order and stays 'quality'. The ledger guard that would stop quality stock leaving outside its own document (stock-ledger.service.ts:187) is skipped, because move posts with { fromDocument: true }. The fg_write_off and fg_to_order movement types (movement-types.ts:93-99) allow the 'fg' location and have no stock-type limit. The compat controller (compat-fg-stock.controller.ts:64-80) passes lot.stockType straight through. On the page (FinishedGoodsStock.jsx:106-107), 'Write off…' shows on every lot and 'Move to order…' on every lot outside scrap; the lots query has no stock-type filter, so In-QC lots get both actions. FgQualityService.form uses Number(l.quantity) from production_receipt_lines (fg-quality.service.ts:97), and decide requires accepted + rejected = l.quantity (line 132), then posts that full quantity out of 'quality' (lines 160-164). After a partial write-off, assertEnough (stock-ledger.service.ts:533) refuses that posting, so the receipt cannot be inspected. The QC waiting list and the job's close check (production-job.service.ts:372-378) look only at the receipt's original movements, so the receipt keeps waiting and the job cannot close. awaitingQc (production-receipt.service.ts:359) also reads the original movements. Quality pieces moved to another order have no receipt, so no inspection ever picks them up. I lowered the severity from high to medium because there is a recovery path: cancelling the FGM move reverses its posting (fg-stock.service.ts:143-158), which restores the lot as long as its stock has not been used since. The action also needs the fgStock_adjust right. So a job is blocked until someone notices and cancels the move, but nothing is lost for good.

### MANUFACTURING-02 [M] Dispatch form silently drops lines the backend allows (Completed (Extra) / reopened orders), and saves multiple challans non-atomically
*consistency · both*

In handleSave, DispatchForm skips every line where already >= ordered as a 'duplicate'. If all lines are skipped it shows 'Already Completed' and saves nothing. The backend rule (dispatch-rules.checkLine, owner 2026-10-31) explicitly allows dispatching beyond the order up to what was produced ('Completed (Extra)'), including a reopened order whose new Job Card made more. As a result, a fully dispatched order that produced 500 more pieces can never be dispatched from the screen. Separately, when several uploaded challans are saved, each POST /dispatch is sent in a loop and dispatched immediately, moving stock. If the second one fails, the first is already dispatched, the user only sees 'Failed to Save', and a retry hits 'challan already saved'.

Where: `frontend/src/modules/dispatch/pages/DispatchForm.jsx:1465`, `frontend/src/modules/dispatch/pages/DispatchForm.jsx:1448`, `frontend/src/modules/dispatch/pages/DispatchForm.jsx:1540`, `backend/src/modules/dispatch/domain/dispatch-rules.ts:52`

Fix: Remove the client-side 'already >= ordered' skip and let the server's checkLine decide (it already returns clear messages). Report the outcome of each challan separately: which were saved and which failed, with the reason.

### MANUFACTURING-03 [M] QC readings: the client can mark any numeric parameter 'manual' with result 'pass', which skips the min/max check
*validation · backend*

judgeAll sets manual = !!g.manual || (!p.numeric && !p.expected), and judge() returns the given result for manual rows without looking at readings. readingsOf passes the body's 'manual' flag straight through. Scenario: POST /fg-quality-checks/receipt/:id or /process-quality-checks/opc/:id with checks [{parameter:'Board GSM', manual:true, result:'pass'}]. The numeric GSM row is accepted with no reading, the in-process gate opens, and FG stock is released as usable. Whether a row is judged by hand should come from the check-list master, not from the request.

Where: `backend/src/modules/manufacturing/domain/qc-readings.ts:57`, `backend/src/compat/orders/production/compat-fg-quality.controller.ts:36`, `backend/src/modules/manufacturing/process-quality.service.ts:59`, `backend/src/modules/manufacturing/fg-quality.service.ts:144`

Fix: In judgeAll, decide manual only from the parameter (manual = !p.numeric && !p.expected) and ignore g.manual. Keep the client's result only for parameters that really are manual.

### MANUFACTURING-04 [M] Shop Floor 'Waiting for QC' tab ignores the check list's categories, so it lists jobs that need no check
*bug · backend*

The gate decides whether a check is required with withChecks().fits: the list's categoryIds must be empty or include the product's category. The waitingQc SQL in ProductionJobService.list only tests that an in_process list exists for the operation (`l.stage='in_process' and l.status=1 and l.operation=o.operation`). Scenario: a printing check list exists only for the Pharma category. A Food-carton job's printing step needs no check, and the Operation Card shows check state 'none', yet the job still appears under Shop Floor › Waiting for QC indefinitely.

Where: `backend/src/modules/manufacturing/production-job.service.ts:665`, `backend/src/modules/manufacturing/operation-card.service.ts:159`

Fix: Make the SQL also require (cardinality(l.category_ids)=0 or the product's order category = any(l.category_ids)), or build the tab from stepsOf/withChecks so both sides share the same rule.

### MANUFACTURING-05 [M] Desk entries are accepted while a machine timer is running or paused on the card
*bug · backend*

addEntry never looks at operation_card_timers. A final desk entry on a card that is running on its machine marks the card completed but leaves the timer open (ended_at null). The Plant Floor keeps showing the machine as running. Console Complete then refuses ('is completed'), and ProductionReceiptService.finish refuses to complete the job ('… running: complete it on the Shop Floor first'). A non-final desk entry also leaves the runs' row_id null, so a later console Complete counts the same measured minutes again. The current OperationCardDoc hides 'New entry' while the console runs, but the API (and any other caller) does not enforce it.

Where: `backend/src/modules/manufacturing/operation-card.service.ts:429`, `backend/src/modules/manufacturing/operation-card.service.ts:543`, `backend/src/modules/manufacturing/machine-screen.service.ts:111`, `backend/src/modules/manufacturing/production-receipt.service.ts:238`

Fix: In addEntry, refuse the entry when the card has an open timer or un-entered runs, unless it is called from MachineScreenService.complete (for example with an opts.fromConsole flag), with the message 'pause/complete it on its machine'.

### MANUFACTURING-06 [M] Customer returns can be recorded but not viewed or cancelled from any screen, and they block dispatch cancel
*ui · frontend*

DispatchListing has 'Return…' (POST /dispatch/:id/returns), but nothing calls POST /dispatch/returns/:id/cancel or lists a dispatch's returns. DispatchService.cancel refuses while a posted return exists ('cancel that return first'). Scenario: a return is entered on the wrong challan. The user cannot undo it and can no longer cancel that dispatch from the UI.

Where: `backend/src/compat/orders/dispatch/compat-dispatch.controller.ts:167`, `backend/src/modules/dispatch/dispatch.service.ts:477`, `frontend/src/modules/dispatch/pages/DispatchListing.jsx:1014`

Fix: Show the dispatch's returns (already in GET /dispatch/:id/returns → returns), with a 'Cancel return…' action using ReasonDialog.

### MANUFACTURING-07 [M] Scrap Sale always sells from the user's first plant, while the yard page lists every plant's scrap
*bug · both*

ScrapService.yard returns scrap lots for all readable plants, but ScrapYard.sell posts no plantId. The controller then takes plantsFor(SELL)[0]. Scenario: a user with plants A and B selects the 'Paper scrap · 800 Kg' lot that is at plant B. The sale is posted against plant A's yard and refused ('only 0 of Paper scrap is in the scrap yard'). Because the options are keyed by itemId only, lots of the same item at two plants also collapse into one choice.

Where: `frontend/src/modules/manufacturing/pages/ScrapYard.jsx:43`, `frontend/src/modules/manufacturing/pages/ScrapYard.jsx:89`, `backend/src/compat/orders/production/compat-scrap.controller.ts:42`, `backend/src/modules/manufacturing/scrap.service.ts:97`

Fix: Send the chosen lot's plantId with the sale, and key the lot options by plantId + itemId (show the plant/yard name in the option).

### MANUFACTURING-08 [M] Re-activating a QC check list skips the one-list-per-category clash check
*validation · backend*

valid() refuses a second active final list for the same category (or a second in-process list for the same operation and category), but it only compares against active lists. setActive(true) just sets status=1 without validating. Scenario: list A (Pharma) is taken off, list B (Pharma) is created, then A is put back in use. Now two active final lists cover Pharma, and listFor returns whichever comes first by name. The FG QC and the in-process gate silently use an arbitrary list.

Where: `backend/src/modules/manufacturing/qc-check-list.service.ts:171`, `backend/src/modules/manufacturing/qc-check-list.service.ts:141`, `backend/src/modules/manufacturing/qc-check-list.service.ts:184`

Fix: In setActive(true), run the same clash check (other active lists of the same stage/operation sharing a category, or both 'any category') before re-activating.

### MANUFACTURING-09 [M] Manufacturing and dispatch success toasts show only a title, with no message
*toast · frontend*

useDocAction.act calls showSuccess(done) with one string, so every success toast in these modules is a single line ('Scrap sold', 'Written off', 'Booked', 'Decision saved', 'Inward recorded', `${number} is cancelled`, …). The server's own oldOk message (for example 'FQC-…: 900 accepted, 100 rejected') is thrown away. This breaks the owner's rule that every toast has a title and a message (already fixed for Inventory in commit 2fef6a03). Some messages are also wrong: ProductionReceipts says 'they wait on FG Quality Checks' even for categories that skip QC.

Where: `frontend/src/shared/doc/useFlowDoc.js:61`, `frontend/src/modules/manufacturing/pages/FinishedGoodsStock.jsx:66`, `frontend/src/modules/manufacturing/pages/OperationCardDoc.jsx:94`, `frontend/src/modules/manufacturing/pages/ScrapYard.jsx:43`, `frontend/src/modules/manufacturing/pages/ProductionReceipts.jsx:43`, `frontend/src/modules/dispatch/pages/DispatchListing.jsx:1014`

Fix: Let act take (title, message) or fall back to the response's server message as the description: showSuccess(done, out?.message). Pass a real message at each call site.

### MANUFACTURING-10 [M] An Operation Card's 'good' (an input-unit figure) is shown and validated against the output unit
*ui · both*

In step-flow, good is counted in the step's input unit: takenBy = good + waste vs available in unitIn, and givenBy = good × conversion. Yet addEntry checks Good's decimals against op.unitOut and writes the timeline text `${good} ${op.unitOut} good`. The console says `${good} good of ${plannedOut} ${unitOut}`, and the Shop Floor job lane shows 'Good / planned' as good / plannedOut unitOut, while EntryDialog labels the field 'Good (unitIn)'. Scenario: a die-cut step (Sheets in, Pcs out, 8 UPS) with 1,000 good sheets shows '1,000 good of 8,000 Pcs' and the timeline says '1,000 Pcs good'. It looks one-eighth done when it is complete.

Where: `backend/src/modules/manufacturing/operation-card.service.ts:464`, `backend/src/modules/manufacturing/operation-card.service.ts:541`, `frontend/src/modules/manufacturing/pages/OperationCardDoc.jsx:251`, `frontend/src/modules/manufacturing/pages/ShopFloorJob.jsx:80`, `frontend/src/modules/manufacturing/components/EntryDialog.jsx:142`

Fix: Validate and describe good in unitIn on the backend. On the screens, compare good with plannedIn − allowance (unitIn), or show 'gave' (givenBy) against plannedOut in unitOut.

### MANUFACTURING-11 [M] Job Work Challans list loads up to 300 full challans one by one, then filters and pages in memory (rows past 300 are lost)
*performance · backend*

JobWorkService.list selects up to 300 challan ids and calls this.get() on each. Each get runs about 6 queries (doc, header, lines, inwards, today, bills, catalogue). Search, tabs, sorting and paging then happen in JS. Once a plant has more than 300 challans, older ones disappear from search and paging, and the counts (out/overdue) are wrong.

Where: `backend/src/modules/manufacturing/job-work.service.ts:406`, `backend/src/modules/manufacturing/job-work.service.ts:408`, `backend/src/modules/manufacturing/job-work.service.ts:414`

Fix: Do the status/search/paging in SQL (as other lists do) and compute outstanding/overdue with aggregate subqueries over job_work_challan_lines and job_work_inwards.

### MANUFACTURING-12 [M] N+1 heavy reads on the Shop Floor / Work Orders lists and the machine screen
*performance · backend*

For every job on the page, ProductionJobService.list calls opcs.lane(). Each lane runs stepsOf → withChecks (including cards.get), paperOf (cards.get + cards.materials), readiness.forCards and more, so a 25-row list runs hundreds of queries. MachineScreenService.machine calls opcs.get() for each of up to 50 queued cards. Each get re-reads the job card, materials, steps, checks, rows and readiness, and the screen is re-polled every 30 s. The Shop Floor list is re-fetched on focus as well.

Where: `backend/src/modules/manufacturing/production-job.service.ts:697`, `backend/src/modules/manufacturing/machine-screen.service.ts:139`, `backend/src/modules/manufacturing/machine-screen.service.ts:141`

Fix: Compute the lane summary in one batched query for all listed jobs. For the machine queue, compute good/available with one grouped query instead of the full card page.

### MANUFACTURING-13 [L] Manufacturing board scans every completed and closed job ever, every 30 seconds
*performance · backend*

The board SQL selects all job cards in status open, not_started, in_process, stopped, completed or closed, with about 10 correlated subqueries each. Completed and closed jobs are then dropped in JS unless they wait for QC or have leftovers. Home, Production Receipts and Leftovers all poll it every 30 s via useBoard, so the cost grows with the whole history of jobs.

Where: `backend/src/modules/manufacturing/production-job.service.ts:611`, `frontend/src/modules/manufacturing/pages/useBoard.js:9`

Fix: In SQL, limit completed/closed jobs to those with a quality-pending receipt or WIP leftovers (EXISTS clauses), or keep a stage column up to date.

### MANUFACTURING-14 [L] A second customer return on the same dispatch can be attributed to batches beyond what was delivered of them
*data-integrity · backend*

CustomerReturnService.create spreads the returned pieces over the dispatch's delivered lots, latest batch first. Its 'already' map counts only what this one return has taken; earlier posted returns are not subtracted per batch. Scenario: 100 of batch B were delivered and return #1 sends back 100 of B. Return #2 (another line or the same order) sees room 100 again on B and posts more B pieces into quarantine than ever left in B. Batch traceability and FG lot balances per batch become wrong. The per-line total is still capped.

Where: `backend/src/modules/dispatch/customer-return.service.ts:87`, `backend/src/modules/dispatch/customer-return.service.ts:95`

Fix: Seed 'already' with the per-item/batch/order quantities of this dispatch's earlier posted returns (from their material docs) before allocating.

### MANUFACTURING-15 [L] Final FG checks are still hardcoded (FG_CHECKS) as a silent fallback, although they now live in a master
*hardcoded · backend*

Migration 0173 moved the seven carton checks into Masters › QC Check Lists ('Standard final checks'). FgQualityService still keeps FG_CHECKS and uses it as the parameters whenever no list fits. form() also returns `checks: FG_CHECKS…`, which no screen reads. If the owner takes the standard list off, inspections silently use the hardcoded seven instead of saying 'set up a check list', which is what the in-process form does (its 'hint').

Where: `backend/src/modules/manufacturing/fg-quality.service.ts:27`, `backend/src/modules/manufacturing/fg-quality.service.ts:92`, `backend/src/modules/manufacturing/fg-quality.service.ts:104`

Fix: Drop FG_CHECKS/DEFAULT_PARAMS. When no final list fits, refuse with a hint to set one up under Masters › QC Check Lists, and remove the unused form.checks.

### MANUFACTURING-16 [L] Operation codes and units hardcoded in manufacturing and dispatch logic
*hardcoded · backend*

- fgRework falls back to the literal operation 'packing'. newCard then refuses with '"packing" is not an operation' when the Process Master has no such code.
- toolsOf keys the 'later step' logic on o.operation === 'printing'. With no 'printing' code, Math.min([]) = Infinity and every tool is treated as 'not later'.
- Receipts compute pieces made with last.unitOut === 'Pcs'.
- Rework cards are typed 'Sheets' | 'Pcs' and get unit 'Pcs'.
- The scrap item is auto-created as 'Paper scrap' in 'Kg'.
- DispatchService.get answers uom 'PCS' while the form uses 'Pcs'.
- The compat dispatch cancel checks a literal 5 instead of MIN_REASON.

Where: `backend/src/modules/manufacturing/rework.service.ts:140`, `backend/src/modules/manufacturing/production-job.service.ts:92`, `backend/src/modules/manufacturing/production-receipt.service.ts:83`, `backend/src/modules/manufacturing/rework.service.ts:154`, `backend/src/modules/manufacturing/scrap.service.ts:48`, `backend/src/modules/dispatch/dispatch.service.ts:595`, `backend/src/compat/orders/dispatch/compat-dispatch.controller.ts:113`

Fix: Take the press/printing step and the default rework operation from Process Master flags (for example 'isPress', 'defaultRework'). Read the piece unit from the units master or settings, and use MIN_REASON.

### MANUFACTURING-17 [L] The same status gets different labels and colours on lists and document pages
*ui · frontend*

- Job not_started: Work Orders tab and badge 'Submitted' (blue #3182CE) vs the doc pill (statusRegistry) 'Not started' (red).
- Job open: orange on the list vs gray on the pill; job cancelled: gray on the list vs red on the pill.
- Operation Card work_in_progress: 'In progress' on the list vs 'Work in progress' on the pill.
- on_hold: yellow #D69E2E on the list, blue on the pill, red in the ShopFloorJob lane and the console ('Paused').
- Machine down: 'Stopped' on MachineScreens vs 'Down' / 'Machine down' elsewhere. MachineScreens is also titled 'Shop Floor', like ShopFloor.jsx.

Where: `frontend/src/modules/manufacturing/pages/ProductionJobs.jsx:14`, `frontend/src/shared/doc/statusRegistry.js:240`, `frontend/src/modules/manufacturing/pages/OperationCards.jsx:15`, `frontend/src/shared/doc/statusRegistry.js:289`, `frontend/src/modules/manufacturing/pages/ShopFloorJob.jsx:14`, `frontend/src/modules/manufacturing/pages/MachineScreens.jsx:11`

Fix: Build the list tabs and badges from statusRegistry (label and colour per state), so each status reads the same everywhere.

### MANUFACTURING-18 [L] Stale menu-stage numbers in on-page guidance
*ui · frontend*

The menu is now 2 Work Orders · 3 Issue Material · 4 Shop Floor (owner, 2026-11-19). OperationCardDoc and ProductionJobDoc still tell users '2 Issue Material', while ShopFloorJob says '3 Issue Material' and also '(2 Work Orders)'. Users get contradictory directions about where to go next.

Where: `frontend/src/modules/manufacturing/pages/OperationCardDoc.jsx:137`, `frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx:176`, `frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx:196`, `frontend/src/modules/manufacturing/pages/ShopFloorJob.jsx:44`

Fix: Drop the numbers from the guidance text, or read them from the manufacturing menu config, so they can't drift.

### MANUFACTURING-19 [L] Unused endpoints and imports; job-worker bill recording still live despite the no-purchase-invoice rule
*dead-code · backend*

- No screen calls GET operation-cards/{export,counts}, production-jobs/{export,counts} or downtime-entries/{export,counts}; the manufacturing lists use ListingLayout, which calls neither. The two exports also ignore the list's ?search/?filter (no listAsk), unlike the downtime one.
- POST /job-work/:id/bills and its cancel still record supplier bills (amount + GST), although the owner moved bills to the accounts software and the page no longer enters them.
- The manufacturing-reports 'poorQuality' report (cost based) has no screen.
- OPERATION_KINDS/OperationKind are imported but unused in 7 services, left over from before the Process Master.

Where: `backend/src/compat/orders/production/compat-operation-cards.controller.ts:69`, `backend/src/compat/orders/production/compat-production-jobs.controller.ts:92`, `backend/src/compat/orders/production/compat-downtime.controller.ts:70`, `backend/src/compat/orders/production/compat-job-work.controller.ts:149`, `backend/src/modules/manufacturing/manufacturing-reports.service.ts:288`, `backend/src/modules/manufacturing/machine-screen.service.ts:6`

Fix: Remove the unused export/counts routes, or wire them to the list's Download using listAsk. Retire the job-work bill endpoints (keep the existing rows read-only). Remove poorQuality and the dead imports.

### MANUFACTURING-20 [L] Quarantine lookup, cost-rate SQL and list status widgets are duplicated, and one copy differs
*duplicate-code · both*

- The plant's quarantine location is looked up inline in fg-quality, customer-return, production-receipt (receiveRework), GRN and material-issue. The receiveRework copy has no orderBy(code), so with two quarantine bins the unreworked pieces can go to a different bin than the one FG QC rejected them into.
- The machine/labour rate expression is repeated in production-receipt (twice), job-cost and manufacturing-reports.
- openSubmission is duplicated in production-job and rework.
- On the frontend, ProductionJobs.jsx and ShopFloor.jsx re-implement StatusTabs and StatusBadge inline instead of using components/JobSheetParts.

Where: `backend/src/modules/manufacturing/production-receipt.service.ts:500`, `backend/src/modules/manufacturing/fg-quality.service.ts:184`, `backend/src/modules/dispatch/customer-return.service.ts:85`, `backend/src/modules/manufacturing/production-receipt.service.ts:114`, `backend/src/modules/manufacturing/rework.service.ts:46`, `frontend/src/modules/manufacturing/pages/ProductionJobs.jsx:23`, `frontend/src/modules/manufacturing/pages/ShopFloor.jsx:74`

Fix: Add quarantine to OrgService.manufacturingPlaces and use it everywhere. Share one RATE SQL fragment and one openSubmission helper, and use the JobSheetParts StatusTabs/StatusBadge.

### MANUFACTURING-21 [L] Work Order page does not show its connections in a right panel, although the backend sends them
*ui · frontend*

ProductionJob.job() returns connections {mrs, issues, receipts, challans, downtime}. ProductionJobDoc renders only the Material Issues (inside the step-3 story) and has no ErpSidebar. The ERPNext-look rule puts connections in the right panel, as ShopFloorJob and ProductionPlanDoc do. The other new doc pages (OperationCardDoc, FgQualityCheckDoc, ProductionReceiptDoc, ProcessQcDoc, DowntimeEntryDoc, JobWorkChallanDoc) also put their links in the body.

Where: `frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx:132`, `backend/src/modules/manufacturing/production-job.service.ts:555`

Fix: Add an ErpSidebar side='right' with the MRs, Material Issues, Operation Cards, Receipts, Job Work and Downtime from job.connections, and the same on the other manufacturing doc pages.

### MANUFACTURING-22 [L] Receipt page calls a zero-piece final receipt 'Usable: its category skips QC'; Finish dialog never says why a product's max is 0
*ui · frontend*

ProductionReceiptDoc sets skipsQc = !check && !(awaitingQc > 0). A final receipt that took nothing in (receiptDocId null, no lines) therefore shows the step 'Usable (no QC)' and the headline 'Usable: its category skips QC'. FinishDialog also ignores the waitsForCheck flag the backend sends. When the last step's in-process check holds the output, the row just shows 'At most 0' with no reason.

Where: `frontend/src/modules/manufacturing/pages/ProductionReceiptDoc.jsx:46`, `frontend/src/modules/manufacturing/components/FinishDialog.jsx:64`, `backend/src/modules/manufacturing/production-receipt.service.ts:89`

Fix: Treat 'no lines' as its own state ('the job's last receipt: nothing more came in'), and show 'waits for its in-process check' on rows with waitsForCheck.

## Frontend cross-cutting quality

**How it works today**

main.jsx mounts a data router, then ChakraProvider, QueryProvider (one TanStack QueryClient, a global error toast, the version-conflict and sign-in-again dialogs) and MasterContextProvider (Theme, Loader, ApiCall, User, Company, Notification, MasterData, Breadcrumb). Admin/App.jsx loads /auth/currentUser. UserContext turns the server's current-app keys into a permission Set and adds legacy aliases. isSuperAdmin is the server's flag.
Routes come from Admin/routesRegistry.js (plus TEAM_ROUTES in Admin.Routes.jsx). Each route is guarded by right codes through AdminProtectedRoute. The sidebar is in Navbar.jsx: TEAM items use checkPerms(module), and inventory/manufacturing items use the route's own permission (inventoryMenu.js permittedItems).
There are three HTTP paths, and they behave differently:
- api/client.js: fetch-based, ignores a params option, retries GETs once, shows the sign-in-again dialog on 401, sends __v on order-flow saves.
- ApiCallContext.callApi: used by ListingLayout and the TEAM forms. It has its own toasts and a hard redirect on 401.
- Raw fetch(import.meta.env.VITE_SERVER_URL…): used in about 30 files (reports, audit logs, notifications).
There are four list systems: Admin/layouts/ListingLayout + TableComponent (most lists), shared/list/ListReport (Customer POs), shared/erp parts (manufacturing), and an unused shared/erp/ErpList. Document pages use shared/doc/DocPage (default look, or ERPNext look via ErpFormPage) with statusRegistry.js for status pills. The inventory screens also read status words, item types, units, GST rates and payment terms from GET /inventory/settings/enums (useInventoryEnums), with typed fallbacks in config/inventoryConstants.js.
Master lists are cached twice: MasterDataContext (localStorage, every master loaded at app start) and useDropdownData (Query cache plus a localStorage copy tagged to the sign-in). AuditLogs keeps a third localStorage cache. Toasts go through hooks/useCustomToast (showX(title, description)), but useDocAction, ApiCallContext and several shared modals give a title only, an empty message, or their own toast look.

### FRONTEND-SHARED-01 [H] GST % dropdowns go blank once the enums load: server sends plain numbers, gstOptions expects {value,label}
*bug · both*

useInventoryEnums.gstOptions treats every entry of enums.gstRates as an object (r.value, r.label). Its fallback (config/inventoryConstants.js GST_RATES) has that shape. But GET /inventory/settings/enums sends gstRates: GST_RATES, which is the plain number array [0,0.25,3,5,12,18,28,40] (backend old-enums.ts:64,89). The controller does not reshape it (compat-inventory-settings.controller.ts:151-157). Once the query answers, every GST select (PO form, PoItemsGrid, QuoteEntryModal, SupplierTerms) shows eight options with undefined value and label. Also `list.some(r => Number(r.value) === n)` is never true, so the current rate is appended as "18% (not allowed)". A buyer can no longer pick a valid GST rate on a purchase line.

Where: `frontend/src/modules/inventory/hooks/useInventoryEnums.js:73-77`, `frontend/src/config/inventoryConstants.js:92`, `backend/src/compat/inventory/stock/old-enums.ts:64`, `backend/src/compat/inventory/stock/old-enums.ts:89`, `frontend/src/modules/inventory/components/po/PoItemsGrid.jsx:149`, `frontend/src/modules/inventory/pages/PurchaseOrderForm.jsx:1687`, `frontend/src/modules/inventory/components/QuoteEntryModal.jsx:471`, `frontend/src/modules/inventory/pages/SupplierTerms.jsx:158`

Fix: Send gstRates as [{ value, label: `${v}%` }] from inventoryEnums(), the same as every other list there. Or normalise in useInventoryEnums (numbers to {value,label}) before gstOptions and options() read it.

> Skeptic check: **confirmed**. Confirmed. backend/src/compat/inventory/stock/old-enums.ts:64 declares GST_RATES as plain numbers [0,0.25,3,5,12,18,28,40], and inventoryEnums() returns it unchanged at :89. The enums controller (compat-inventory-settings.controller.ts:151-157) spreads inventoryEnums() and replaces only agingBuckets, rejectionReasons, the reason lists and defaultGstPercent. It never touches gstRates. Neither apiClient.handleResponse (frontend/src/api/client.js:52-70) nor inventorySettingsService.getEnums reshapes the response. The frontend fallback (inventoryConstants.js:92) is {value,label}, but once query.data arrives, useInventoryEnums.js:74 reads enums.gstRates, the number array. So r.value and r.label are undefined, and `list.some(r => Number(r.value) === n)` is always false, which appends the '(not allowed)' option. All four selects map over r.value and r.label: PoItemsGrid.jsx:149, PurchaseOrderForm.jsx:1687, QuoteEntryModal.jsx:471 and SupplierTerms.jsx:158. They end up with eight blank options plus the current rate labelled 'not allowed', so the buyer cannot pick any other valid rate.

### FRONTEND-SHARED-02 [M] Right 'stock_read' is never sent to the screens, so Low stock is hidden from everyone but Super Admin
*bug · both*

The server turns platform rights into current-app keys (compat/rights-map.ts toCurrentKeys). stock_read becomes ['inventoryStock_read','materialIssue_read','stockTransfer_read'] (rights-map.ts:68), so the literal 'stock_read' never reaches the permission list (I checked against allCurrentKeys()). The MR list gates its Low stock button and count on hasPermission("stock_read") (MaterialRequisition.jsx:54, 359), and so does the inventory dashboard's Low stock card (InventoryDashboard.jsx:123). For every non-Super-Admin user, the owner's Low stock list (buying for stock) never appears and the card cannot be clicked. Other codes the server never sends are checked the same way: supplierTerms_approve (SupplierTerms.jsx:69), materialRequisition_substitute_signoff (MaterialRequisitionDoc.jsx:97) and vendorRFQ_approve (VendorRFQDoc.jsx:116). Their controls are permanently hidden.

Where: `frontend/src/modules/inventory/pages/MaterialRequisition.jsx:54`, `frontend/src/Admin/components/topbar/InventoryDashboard.jsx:123`, `backend/src/compat/rights-map.ts:68`, `frontend/src/modules/inventory/pages/SupplierTerms.jsx:69`, `frontend/src/modules/inventory/pages/MaterialRequisitionDoc.jsx:97`

Fix: Check the current key the server actually sends (inventoryStock_read) or a list of aliases. Better: generate a frontend right-code list from rights-map so every hasPermission literal is checked, and remove controls whose right no longer exists.

> Skeptic check: **partly** (was high). The stock_read part is confirmed. rights-map.ts:68 maps the platform right stock_read to ['inventoryStock_read','materialIssue_read','stockTransfer_read']. toCurrentKeys (:137) emits only the mapped keys, and old-user.service.ts:31/56 sends that list to the screens. On the frontend, UserContext's buildNormalizedPermissionList and getLegacyPermissionVariants turn 'inventoryStock_read' into 'inventorystock_read', never 'stock_read'. No FRONTEND_PERMISSION_MAP entry yields 'stock_read' either. hasPermission (hooks/usePermission.js) is an exact Set lookup with a Super Admin bypass. So MaterialRequisition.jsx:54 (mayLow, which gates the Low stock button and its count) and InventoryDashboard.jsx:123 are false for every non-Super-Admin user. The secondary codes (supplierTerms_approve, materialRequisition_substitute_signoff, vendorRFQ_approve) are listed on purpose as unmapped or not carried (rights-map.ts UNMAPPED_CURRENT_KEYS, data-move/rights.ts:48-56). Their hidden controls are dead UI for features the platform does not have, not a regression. The impact is a hidden feature with no data harm, so medium rather than high.

### FRONTEND-SHARED-03 [M] Sign-in keeps the password in localStorage (base64) and logs the login response with tokens
*security · frontend*

With 'Remember me' ticked, Signin stores localStorage.rememberedPassword = btoa(password). This is reversible plain text that any script on the origin can read, and it stays after logout, because authService.logout clears only the tokens. The page also logs '[LOGIN DEBUG CLIENT] Received login response:' with the whole response object, which carries accessToken and refreshToken at its root (auth.service.js:30). It does the same on the forced password change (Signin.jsx:309).

Where: `frontend/src/modules/auth/pages/Signin.jsx:189`, `frontend/src/modules/auth/pages/Signin.jsx:197`, `frontend/src/modules/auth/pages/Signin.jsx:214`, `frontend/src/modules/auth/pages/Signin.jsx:309`, `frontend/src/api/services/auth.service.js:30`

Fix: Remember only the user name, never the password; delete any existing rememberedPassword key on load. Remove the [LOGIN DEBUG CLIENT] console.log lines.

> Skeptic check: **partly** (was high). The password storage is confirmed. Signin.jsx:214 and :309 store btoa(password) in localStorage.rememberedPassword when Remember me is ticked. Signin.jsx:953-960 reads it back with atob. authService.logout clears only the access token, refresh token and user data, so the password stays after logout, which matters on shared floor PCs. The logging part is mostly refuted. frontend/vite.config.js:44 marks console.log as pure in production builds, so the '[LOGIN DEBUG CLIENT]' logs at lines 189, 197, 201, 210 and 223 are stripped from the deployed bundle and only appear in dev. Also, the tokens the log would show are already stored in plain localStorage by auth.service.js:30-36, so the log adds no exposure. Line 309 is a password write, not a log. Remember me is opt-in and the tokens already face the same XSS exposure, so medium rather than high.

### FRONTEND-SHARED-04 [M] JobCardDetailsPopup calls coatingService.list(): no such method, so coatings never load and coating-plate counts are always 0
*bug · frontend*

The services built by createEntityMethods expose getAll, getAllWithParams, getById, create, update and delete. There is no list. fetchMasterData calls coatingService.list, laminationService.list and inkAndChemicalService.list. The first call throws TypeError inside the try, the error is swallowed with console.error, and coatings, laminations and inks stay []. As a result, coating ids are never turned into names (line 318), and coatingNeedsPlate(coatings, name) is always false, so the popup's coating-plate count is 0. The popup is shared by the MR page, the Review page and the Job Card list.

Where: `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:223-225`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:318`, `frontend/src/modules/process_approval/components/JobCardDetailsPopup.jsx:336`, `frontend/src/api/services/inventory.service.js:14-26`

Fix: Use getAll({ status: 1, limit: 1000 }), or read the preloaded masters (useMasterData().get('coatings') etc.). Do not swallow the error silently.

### FRONTEND-SHARED-05 [M] Dispatch and Shipping Label pages have no right check on route or sidebar; the server needs dispatch_* / shippingLabel_*
*validation · both*

TEAM_ROUTES declares /shipping-label, /shipping-label/create, /shipping-label/edit/:id, /shipping-label/view/:id, /dispatch and /dispatch/create with no permission ('every signed-in user'). Navbar always shows both items. The compat controller needs dispatch_read, dispatch_create, dispatch_delete and shippingLabel_read/create/update. A user without those rights sees the links, opens a working-looking form, and gets refusals instead of the 403 page. /pending/:type (PendingListing) is also routed without a permission, and nothing links to it.

Where: `frontend/src/Admin/Admin.Routes.jsx:141-147`, `frontend/src/Admin/components/topbar/Navbar.jsx:572-581`, `frontend/src/Admin/routesRegistry.js:151`, `backend/src/compat/orders/dispatch/compat-dispatch.controller.ts:26-32`

Fix: Give the routes permission: 'dispatch_read' / ['dispatch_read','dispatch_create'] and 'shippingLabel_read' / _create / _update, and wrap the two sidebar items in checkPerms('dispatch') / checkPerms('shippingLabel'). Remove the orphan /pending/:type route or guard it.

### FRONTEND-SHARED-06 [M] Two status vocabularies: statusRegistry (frontend-typed) and the server's enums statuses use different words for the same status
*consistency · both*

statusRegistry.js says it is 'the only place document status labels live', but pages also show labelOf('statuses.X') from the server. The words differ:
- MR fulfilled: 'Fulfilled' vs 'Fully issued'.
- MR under_review: 'In review' vs 'Under review'.
- PO supplier_rejected: 'Supplier rejected' vs 'Rejected by supplier'.
- GRN qc_passed / posted: 'QC done' / 'Posted' vs 'QC passed' / 'Posted to stock'.
- RFQ po_generated: 'Sent for PO' vs 'PO created'.
- Purchase return draft: 'Not sent' vs 'Draft'.
Example: PurchaseReturnDoc shows its PO as 'Rejected by supplier' (server words) while the PO's own page pill says 'Supplier rejected'. The statuses are also typed lists in the frontend rather than master/settings driven.

Where: `frontend/src/shared/doc/statusRegistry.js:39`, `frontend/src/shared/doc/statusRegistry.js:43`, `frontend/src/shared/doc/statusRegistry.js:104`, `frontend/src/shared/doc/statusRegistry.js:114-116`, `frontend/src/shared/doc/statusRegistry.js:134`, `backend/src/compat/inventory/stock/old-enums.ts:49-54`, `frontend/src/modules/inventory/pages/PurchaseReturnDoc.jsx:551`, `frontend/src/modules/inventory/components/po/PoItemsGrid.jsx:187`

Fix: Keep one source. Either serve the registry's states (label + colour) from the server and have getIndicator read them, or make every labelOf('statuses.*') call go through indicatorForStatus. Align the server words with what the pills show.

### FRONTEND-SHARED-07 [M] Shared helpers produce toasts with a title and no message (useDocAction on ~36 pages, quick-create modals, useCustomToast doc)
*toast · frontend*

Owner rule: every toast has a title and a message.
- useDocAction.act shows success as showSuccess(done) with no description, so every action on the manufacturing / order document pages (about 36 importers) gives a one-line toast.
- On failure it shows showError(failed, messageOf(err, failed)): with no server reason, the title and message are the same words.
- useCustomToast's own header documents showSuccess("GRN-2026-0004 saved") as a valid one-line toast.
- The shared quick-create modals use title-only toasts: CustomClientModel 'Client created successfully', CustomCategoryModel, CustomProductModel, CustomInkAndChemical. Their errors pass the server text as the title (CustomCategoryModel:98, CustomVendorModel:311/317, CustomClientModel:301).

Where: `frontend/src/shared/doc/useFlowDoc.js:61`, `frontend/src/shared/doc/useFlowDoc.js:67`, `frontend/src/hooks/useCustomToast.jsx:7`, `frontend/src/shared/components/modals/CustomClientModel.jsx:896`, `frontend/src/shared/components/modals/CustomCategoryModel.jsx:92`, `frontend/src/shared/components/modals/CustomProductModel.jsx:217`, `frontend/src/shared/components/modals/CustomInkAndChemical.jsx:455`, `frontend/src/shared/components/modals/CustomVendorModel.jsx:311`

Fix: Make act take done as { title, message } (or a second string) and require both. Remove the one-line example from useCustomToast. Give each modal toast a fixed title ('Client not created') with the server's reason as the message.

### FRONTEND-SHARED-08 [M] ApiCallContext breaks the app's toast and session rules: 3 s error toasts, empty success message, hard sign-out on 401
*toast · frontend*

callApi draws its own toasts with render. useStyledToast passes render through untouched, so errors last 3 s and cannot be closed, while the standard is 10 s and closable. The success toast is 'Success' plus data.message, which is empty when the server sends no message. On a 401, callApi deletes the token, shows 'Session Expired' and sets window.location to /admin/sign-in after 1.5 s. api/client.js instead raises the in-place SignInAgainDialog so typed work is kept. So a session that ends during a ListingLayout or TEAM form request throws away unsaved input, but the same event on an apiClient page does not. callApi is used by ListingLayout (every list) and the TEAM forms.

Where: `frontend/src/Admin/context/ApiCallContext.jsx:108-121`, `frontend/src/Admin/context/ApiCallContext.jsx:130-152`, `frontend/src/Admin/context/ApiCallContext.jsx:164-188`, `frontend/src/api/client.js:82-101`, `frontend/src/hooks/useCustomToast.jsx:48`

Fix: Have callApi use showSuccess/showError from useCustomToast, with a fallback message when the server gives none. On 401, dispatch the same 'auth:expired' event the client uses instead of a hard redirect. Better still, make callApi a thin wrapper over apiClient.

### FRONTEND-SHARED-09 [M] Master-data localStorage cache is not tied to a sign-in and is never cleared on logout
*security · frontend*

MasterDataContext keeps every master list (clients, users, products, inks, suppliers …) under the fixed key 'master_data_cache_v1'. On mount it paints from that copy. clearMasterDataCache is exported but nothing calls it; authService.logout removes only the tokens and the Query cache. On a shared floor PC, the next person sees the previous user's cached lists (for example the full user list) on first paint, whatever their own rights. AuditLogs does the same with 'audit_users_cache_v1'. useDropdownData already solves this by tagging keys with a hash of the token.

Where: `frontend/src/Admin/context/MasterDataContext.jsx:5`, `frontend/src/Admin/context/MasterDataContext.jsx:140-144`, `frontend/src/Admin/context/MasterDataContext.jsx:150-165`, `frontend/src/api/services/auth.service.js:57-69`, `frontend/src/modules/audit/pages/AuditLogs/AuditLogs.jsx:49-53`

Fix: Call clearMasterDataCache() (and remove the audit_* cache keys) in authService.logout and on sign-in. Or tag the keys with the session as useDropdownData's sessionTag() does.

### FRONTEND-SHARED-10 [M] ListingLayout date filters hardcode IST (UTC+5:30) instead of the company time zone
*hardcoded · frontend*

istDayBoundary turns every gte / lte / between date filter on every ListingLayout list into a day boundary with d.setUTCMinutes(d.getUTCMinutes() - 330). The owner removed typed 'Asia/Kolkata' / '+05:30' on 2026-11-22 and added utils/companyTime (endOfDayIn, dayIn), but this shared list helper was missed. A company in another zone gets lists filtered on the wrong day boundaries.

Where: `frontend/src/Admin/layouts/ListingLayout.jsx:44-50`, `frontend/src/utils/companyTime.js:53-58`

Fix: Build the boundaries from companyTime (start of day: endOfDayIn of the previous day + 1 ms; end of day: endOfDayIn(day)) and delete istDayBoundary.

### FRONTEND-SHARED-11 [M] Order Received list decides cancel rights by role name, and Delete is always on
*security · frontend*

OrderReceived builds isAdmin from role names (any role whose name contains 'admin', or user.roleName containing 'admin'), and only isAdmin may cancel an order past 'pending'. This breaks the owner's rule that rights are checked by right codes, not role names. A role renamed 'Sales Admin' gains the power and a real approver loses it. The list also passes deletePermission={true}, so the Cancel action shows for every user whatever their orderReceived_delete right.

Where: `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:32-39`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:218`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:225-229`

Fix: Use hasPermission('orderReceived_delete') / 'orderreceivedreport_delete' for deletePermission, and a dedicated right (as completedOrder_edit in shared/roleRules.js) for cancelling a non-pending order. Drop the role-name test.

### FRONTEND-SHARED-12 [M] Quick-create modals are full copies of the master forms and validate differently
*duplicate-code · frontend*

Supplier was already folded into one form (CustomSupplierModel re-exports SupplierFormModal). Client (2,165 lines), Vendor (853), Ink & Chemical (873) and Product (371) still have their own copies next to the master pages, and the copies have drifted. For example, the Ink master form requires only Material Name and Unit (item code optional, server-given, A-Z 0-9 / _ - up to 30, name up to 100). The Ink quick-add modal instead requires Group Name, Quality, Packing, Supplier, Density, Item Code (3-20 letters and digits only), Purchase Rate and Purchase Unit, with names up to 50. So an ink that can be saved in Master cannot be added from the SOB form, and the reverse.

Where: `frontend/src/shared/components/modals/CustomInkAndChemical.jsx:303-380`, `frontend/src/modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:64-95`, `frontend/src/shared/components/modals/CustomClientModel.jsx:1`, `frontend/src/shared/components/modals/CustomVendorModel.jsx:1`, `frontend/src/shared/components/modals/CustomSupplierModel.jsx:8`

Fix: Do what was done for Supplier: render the master form in a modal (one component, one rule set) and delete the Custom*Model copies.

### FRONTEND-SHARED-13 [L] API layer calls backend routes that do not exist (dead services and endpoints)
*dead-code · frontend*

Several services and endpoints point at routes with no compat controller:
- inventoryAuditService → /inventory/audits/*: no compat controller; only exported, never used.
- inventoryTransactionService → /inventory/transaction/*: unused.
- ENDPOINTS.AUTH ('/login', '/auth/current-user' …): unused, and wrong (the service uses /auth/login and /auth/currentUser).
- COUNTRIES: unused.
- MATERIAL_REQUISITION.SUBSTITUTE / SUBSTITUTE_SIGNOFF: no platform route.
- INVENTORY_REPORTS stock-movement, dead-stock, transaction-history, supplier-purchase, consumption: only stock-aging and stock-summary exist.
- INVENTORY_DASHBOARD sub-routes: only GET /inventory/dashboard exists.
- getPaginationParams / getActiveFilterParams and the inventoryModuleService default export are unused.

Where: `frontend/src/api/services/inventoryModule.service.js:129-140`, `frontend/src/api/services/inventoryModule.service.js:539-560`, `frontend/src/api/services/inventoryModule.service.js:695-702`, `frontend/src/api/services/inventoryModule.service.js:741-760`, `frontend/src/api/endpoints.js:18-26`, `frontend/src/api/endpoints.js:184-188`, `frontend/src/api/endpoints.js:216-221`, `frontend/src/api/endpoints.js:248-249`, `frontend/src/api/endpoints.js:325-340`, `frontend/src/api/endpoints.js:378-400`

Fix: Delete the dead services and endpoint entries (grep confirms no callers), so nobody wires a screen to a route the server does not have.

### FRONTEND-SHARED-14 [L] Dead shared components, hooks and config (some still imported and rendered)
*dead-code · frontend*

Verified with grep:
- Admin/components/StatusSelect.jsx returns null, yet is imported and rendered as <StatusSelect …/> in 18 places.
- shared/form (FormBar, firstError, index): no importer.
- shared/erp/ErpList.jsx: not exported, no importer.
- shared/list/useCategoryFilters: no importer.
- shared/components/forms/CustomHeading and modals/CustomCategoryModel: only barrel exports.
- hooks/useAuth.js (250 lines): no caller.
- utils/entityValidation.js (417 lines, its own PINCODE/PHONE rules that differ from partyValidation.js): only reached through the utils barrel, whose users import capitalizeStatus/formatName only.
- Admin/utils/lazyLoad.jsx MaterialIssue: never routed.
- config/constants.js STATUS, STATUS_LABELS, PAGINATION, SORT, ORDER_STATUS, ARTWORK_STATUS, JOB_STATUS, PERMISSION_ACTIONS, UPLOAD, DATE_FORMATS, PHOTO_URL: unused.
- config/permissions.js: only FRONTEND_PERMISSION_MAP is read; MODULES, PERMISSIONS, hasPermission and getModulePermissions are unused.

Where: `frontend/src/Admin/components/StatusSelect.jsx:7-9`, `frontend/src/shared/form/FormBar.jsx:21`, `frontend/src/shared/erp/ErpList.jsx:29`, `frontend/src/shared/list/useCategoryFilters.js:18`, `frontend/src/hooks/useAuth.js:31`, `frontend/src/utils/entityValidation.js:9`, `frontend/src/Admin/utils/lazyLoad.jsx:219`, `frontend/src/config/constants.js:43-132`, `frontend/src/config/permissions.js:8-333`, `frontend/src/shared/components/modals/CustomCategoryModel.jsx:24`

Fix: Delete the dead files and exports. Remove the StatusSelect imports and usages.

### FRONTEND-SHARED-15 [L] Report pages show errors with browser alert() and copy the download code instead of using the shared helper
*toast · frontend*

All 11 TEAM report pages (Order Received, SOB, ArtWork, Job Sheet, Job Card Scheduling, Foils, Emboss, Die Drawing, Printing Plate, Coating Plate, Pending Qty) build their own fetch + blob + <a download> for the Excel. That is 22 alert() calls such as 'Error downloading report' and 'You are not logged in'. They throw a fixed 'Failed to download report', ignoring the server's reason, instead of a toast with a title and message. Three shared download helpers already exist and differ: shared/doc/saveFile.js (server reason, buildHeaders, delayed revoke), utils/downloadFile.js (no reason, revokes at once) and shared/doc/openPdf.js.

Where: `frontend/src/modules/reports/pages/DieDrawingreport.jsx:119`, `frontend/src/modules/reports/pages/DieDrawingreport.jsx:123-150`, `frontend/src/modules/reports/pages/OrderReceivedreport.jsx:134`, `frontend/src/modules/reports/pages/PendingQtyreport.jsx:388`, `frontend/src/shared/doc/saveFile.js:8`, `frontend/src/utils/downloadFile.js:4`

Fix: Use saveFile(endpoint, name) on every report with showError('Report not downloaded', err.message). Delete utils/downloadFile.js.

### FRONTEND-SHARED-16 [L] Three date-format libraries; the most used one formats in the browser's zone, not the company's
*duplicate-code · frontend*

Dates are shown three ways:
- shared/doc/format.js formatDate: '16 Oct 2026', company zone (91 files).
- utils/dateHelpers.js formatDateForDisplay: '16/10/2026', using getDate()/getMonth() in the browser's local zone (44 files, including InventoryDashboard, PendingListing and AuditLogs).
- utils/dateUtils.js toDisplayDate: string slicing (18 files).
RateGsmChangeReasonModal adds its own getTodayISTString (a copy of companyTime.dayIn, falling back to the UTC day) and its own formatDisplayDate. So the same date reads differently across screens, and a timestamp near midnight shows a different day on a browser outside the company zone.

Where: `frontend/src/shared/doc/format.js:70-73`, `frontend/src/utils/dateHelpers.js:46-60`, `frontend/src/utils/dateUtils.js:14-20`, `frontend/src/shared/components/modals/RateGsmChangeReasonModal.jsx:29-46`

Fix: Pick one display formatter (format.js, company zone). Make dateHelpers.formatDateForDisplay delegate to it in the company zone, and replace getTodayISTString with dayIn().

### FRONTEND-SHARED-17 [L] Response-unwrapping and status-tab helpers copied many times
*duplicate-code · frontend*

The same 'data / data.data / data.data.data / docs' unwrapping exists in seven places: MasterDataContext.normalizeResponse, useDropdownData.normalizeResponse, utils/apiHelpers.normalizeApiResponse, utils/dataUtils.extractData, Admin/layouts/listQuery.parseListBody, hooks/useOptionNames.rowsOf and hooks/useRemoteSearch.rowsOf. The status tab strip is built four ways with two looks (selected tab white text-on-colour vs solid colour fill): shared/list/StatusTabs, manufacturing JobSheetParts StatusTabs (used by ActiveInactiveTabs), ListReport's Toggle, and OrderReceived's inline tabButton. StatusTabs also guesses the colour from the label with regexes instead of the status registry.

Where: `frontend/src/Admin/context/MasterDataContext.jsx:57`, `frontend/src/hooks/useDropdownData.jsx:226`, `frontend/src/utils/apiHelpers.js:25`, `frontend/src/utils/dataUtils.js:33`, `frontend/src/Admin/layouts/listQuery.js:34`, `frontend/src/shared/list/StatusTabs.jsx:12-25`, `frontend/src/modules/manufacturing/components/JobSheetParts.jsx:15`, `frontend/src/shared/list/ListReport.jsx:48`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:85`

Fix: Keep one rowsOf/normalize helper in api/ and one StatusTabs (colour from statusRegistry when the tab is a status), and replace the others.

### FRONTEND-SHARED-18 [L] Two master caches; every app start downloads up to 15,000 products and 20,000 inks into localStorage
*performance · frontend*

MasterDataContext fetches 19 masters on every sign-in or reload past its TTL: products limit 15000, clients 10000, inks 20000. It writes them to localStorage, and on a quota error it trims to a lighter copy. useDropdownData separately caches the same masters through the light /dropdown endpoints, with its own localStorage copy. Only a handful of pages read MasterDataContext (categories, paperTypes, coatings, laminations), so most of that download is unused.

Where: `frontend/src/Admin/context/MasterDataContext.jsx:30-53`, `frontend/src/Admin/context/MasterDataContext.jsx:96-138`, `frontend/src/hooks/useDropdownData.jsx:125-140`

Fix: Load only the small masters the shell needs (categories, paper types, coatings, laminations) in MasterDataContext. Serve the rest through useDropdownData / useRemoteSearch.

### FRONTEND-SHARED-19 [L] Notification type filter is a typed list and leaves out 'System Notification'
*hardcoded · frontend*

The Notifications page's type filter hardcodes three options: Correction Required, Approved, Rejected. The server's kinds are ['Approved','Correction Required','Rejected','System Notification'] (notification-rules.ts:13), and the page's own TYPE_META styles 'System Notification'. Users cannot filter system notifications, and any new kind needs a code change.

Where: `frontend/src/modules/notifications/pages/Notifications.jsx:697-699`, `frontend/src/modules/notifications/pages/Notifications.jsx:53-80`, `backend/src/modules/notifications/domain/notification-rules.ts:13`

Fix: Build the options from the server's kinds (send them with the list), or at least from Object.keys(TYPE_META).

### FRONTEND-SHARED-20 [L] NotificationContext ignores HTTP failures; ~85 files bypass the API base URL
*bug · frontend*

markNotificationRead and markAllNotificationsRead call raw fetch and never check res.ok. A 403/500 still removes the notification from the bell and returns true, and it comes back on the next load. About 85 files build URLs from import.meta.env.VITE_SERVER_URL instead of config/constants API_BASE_URL. That bypasses its LAN-host rewrite and the client's 401, retry and error handling (NotificationContext, AuditLogs, report downloads, ListingLayout URLs passed by pages).

Where: `frontend/src/Admin/context/NotificationContext.jsx:38-74`, `frontend/src/Admin/context/NotificationContext.jsx:9`, `frontend/src/config/constants.js:7-16`, `frontend/src/modules/audit/pages/AuditLogs/AuditLogs.jsx:1604-1660`

Fix: Use apiClient.patch(...) for the notification actions and only update local state on success. Replace raw VITE_SERVER_URL usage with API_BASE_URL / apiClient.

### FRONTEND-SHARED-21 [L] Typed option lists still used beside the server's: Paper units, PO print payment terms, enums fallbacks
*hardcoded · frontend*

The Paper master form types its own 14 units ('Sheets','Ream','Kg','g','Ltr' …), while the server allows paper only Sheets/Ream/Kg (unitsByItemType) and useInventoryEnums.unitOptions('paper') exists. POPrintTemplate words payment terms from the typed config/inventoryConstants PAYMENT_TERMS rather than labelOf('paymentTerms'). The useInventoryEnums FALLBACK keeps typed copies of item types, transport modes, payment terms and GST rates, against the owner's 'never a typed copy' note in the same file.

Where: `frontend/src/modules/master/pages/Paper/PaperUpdateForm.jsx:21-22`, `frontend/src/shared/components/print-templates/POPrintTemplate.jsx:15-24`, `frontend/src/config/inventoryConstants.js:17-112`, `frontend/src/modules/inventory/hooks/useInventoryEnums.js:22-36`

Fix: Use unitOptions('paper', current) on the Paper form and labelOf('paymentTerms', …) in the print template. Make the fallbacks empty, as is already done for reasons and units.

### FRONTEND-SHARED-22 [L] Sidebar and route disagree on who may open Process Options and Cancelled Records
*consistency · frontend*

The /process-options route accepts nine rights (… box_style_read, nvz_read, label_type_read). The sidebar shows the link only for lamination, coating, binding, pesting, emboss_type or foil_type, so a person with only box_style_read can open the page but never sees it in the menu. /reports/cancelled-records accepts eight report rights, including jobSheetReport_read, dieDrawingReport_read, printingPlateReport_read and coatingPlateReport_read. The sidebar checks only four (salesOrderBooking, artWork, foils, emboss reports).

Where: `frontend/src/Admin/components/topbar/Navbar.jsx:304`, `frontend/src/Admin/routesRegistry.js:101`, `frontend/src/Admin/components/topbar/Navbar.jsx:458`, `frontend/src/Admin/Admin.Routes.jsx:126-139`

Fix: Gate these two sidebar items with the route's own permission list (as inventoryMenu.permittedItems does via routeForLink).

### FRONTEND-SHARED-23 [L] ListingLayout opens the edit form even when saving the edit reason failed
*data-integrity · frontend*

Editing a completed process record (die drawing, foils, plates, emboss) first asks a reason and PUTs { _editReasons } to the record. callApi returns { status:false } rather than throwing, so the try/catch never sees a failure. The code then calls refreshList() and pendingEditData.proceedCallback() regardless, and the user edits a completed record with no reason recorded in its log.

Where: `frontend/src/Admin/layouts/ListingLayout.jsx:557-586`

Fix: Check res.status and stop (keep the reason dialog open) when the reason was not saved.

### FRONTEND-SHARED-24 [L] List column filters turn numeric-looking text into numbers ('0012' becomes 12, a blank-padded value becomes 0)
*bug · frontend*

filtersToQuery runs `if (!isNaN(value)) value = Number(value)` on every filter value before building $eq / $regex. A document or item code like '00045' becomes 45, so $eq never matches the stored string, and startsWith / contains search '^45'. isNaN(' ') is false, so a space-only value becomes 0. User input also goes into $regex unescaped.

Where: `frontend/src/Admin/layouts/listQuery.js:75`, `frontend/src/Admin/layouts/listQuery.js:96-99`

Fix: Convert to a number only for numeric columns (pass the column type), keep the text for eq on string fields, and escape regex metacharacters.

## Backend cross-cutting quality

**How it works today**

Every request goes through the global AuthGuard (app.module.ts APP_GUARD). A route is either @Public, @SignedIn, @RightInService, or @RequirePermission(right). RequirePermission only checks that the right is held *somewhere*. The services are expected to check the document's own company or plant with assertCan or scopesFor.
Principals are rebuilt from the database on every request (AuthService.principal): user plus session, then role assignments become Grants, adjusted by the user's extra and revoked rights. The role named exactly 'Super Admin' holds '*'.
The compat layer (@CompatController under /compat/admin) has its own error filter. It maps 422 to 400 and a missing right to "You do not have permission". It turns UUIDs into 24-hex legacy ids (mongoIds/platformId). It pages long lists through collectPages, 200 rows per query, up to 100000 rows.
Status words reach the screens through two separate maps: common/display-words.ts (exports, oldWord/oldCode) and compat/inventory/stock/old-enums.ts (the GET /inventory/settings/enums option lists used by the frontend's labelOf). Units, GST slabs, transport modes, dispositions and similar lists are still constants in code.
Core services run inside the caller's transaction: documents registry/lifecycle/flow, numbering (atomic counter upsert plus a nextFree skip loop), change log, the outbox with an event dispatcher using skip-locked polling, settings (plant > company > tenant > default), and workflow.
The dashboard and reports are read models in read-only transactions. Several reports (pending qty, product progress) load every matching order and work out filtering and paging in JS.
Test-mode endpoints are mounted only when TEST_MODE=true and refuse any database not ending in _test. CORS takes only listed origins. JWT_SECRET must be at least 32 characters.

### BACKEND-SHARED-01 [M] Tenant-wide configuration writes only check that the right is held somewhere
*security · backend*

@RequirePermission checks can(who, right) with no org, so a right held for a single plant passes. These routes then write tenant-wide or another company's configuration without checking scope: PUT /admin/settings/:key passes body.companyId/plantId straight to SettingsService.set, which has no scope check. It also accepts any defined key, bypassing the SHOWN whitelist the System Settings screen enforces. The same applies to POST/PATCH /admin/approval-rules and the compat /inventory/approval-rules create, update and status routes (a rule can be made for all companies), to the /admin/org/* create, update and status routes, and to the compat number-series PUT and DELETE (tenant-wide numbering). The compat System Settings screen does check scope: mayManage uses scopesFor(...)==='all' for the tenant level. That shows the intended rule, and the platform routes skip it. Scenario: a user given settings_manage for Plant B calls PUT /api/v1/admin/settings/auth.login_max_failures with {value:1000} and changes the whole tenant's lock-out. The same user can also change production.demand_review for every company.

Where: `backend/src/core/core.controller.ts:215`, `backend/src/core/settings/settings.service.ts:88`, `backend/src/compat/inventory/stock/compat-system-settings.controller.ts:216`, `backend/src/core/workflow/workflow.controller.ts:62`, `backend/src/compat/inventory/stock/compat-rules-routings.controller.ts:65`, `backend/src/core/core.controller.ts:68`, `backend/src/compat/inventory/stock/compat-number-series.controller.ts:53`, `backend/src/modules/auth/auth.guard.ts:61`

Fix: Add a shared helper assertManageAt(who, right, {companyId, plantId}). It requires scopesFor(who,right)==='all' when no company is given, and can(who,right,org) otherwise. Call it in SettingsService.set/clear (or in CoreController), in WorkflowService.createRule/updateRule/setRuleStatus for the rule's scope, in the OrgService routes, and in NumberingService.setPattern/clearPattern. Limit PUT /admin/settings/:key to the same SHOWN whitelist, or reuse the compat checks.

> Skeptic check: **partly** (was high). The scope bypass is real. I traced it in the code. AuthGuard (backend/src/modules/auth/auth.guard.ts:61) calls can(req.auth, p) with no org. In backend/src/core/authz/authz.ts:43-52, covers() returns true when org is undefined, so a grant scoped to one company or one plant passes. Those scoped grants can really be given: AccessService.assignRole (backend/src/core/authz/access.service.ts:46-65) accepts companyId and plantId. After the guard, nothing checks scope. PUT /admin/settings/:key (backend/src/core/core.controller.ts:220-225) hands body.companyId and body.plantId straight to SettingsService.set (backend/src/core/settings/settings.service.ts:88). set() and scopeOf() only check that the level is allowed and that the plant belongs to the company. They never check the caller's rights, so a plant-scoped settings_manage holder can write a tenant-level value such as auth.login_max_failures. The compat System Settings controller does check (mayManage uses scopesFor(...)==='all' for the tenant level, compat-system-settings.controller.ts:212-213). The same gap exists in four more places, none of which takes `who` or checks scope: the workflow approval-rule create, update and status routes (core/workflow/workflow.controller.ts:62-78; workflow.service.ts uses assertCan only when deciding a step, lines 172 and 236); the compat approval-rules routes (compat-rules-routings.controller.ts:65-95); the number-series PUT and DELETE (compat-number-series.controller.ts:50-70); and the org create and update routes (core.controller.ts:68-90; org.service.ts has no assertCan). Two parts are refuted or overstated. First, the claim that the platform route 'bypasses the SHOWN whitelist' is not a defect: LEFT_OUT in compat-system-settings.controller.ts says outright that some keys (WORKING_DAYS) are set 'through the settings API', so the API reaching every defined key is the intended design. Second, the severity is inflated. Exploiting this needs a user who was deliberately given an admin right (settings_manage, workflow_manage or org_manage) at company or plant scope. Every write is audited. The gain is limited to configuration inside the same tenant, with no data leak across tenants. I rate it medium, not high.

### BACKEND-SHARED-02 [M] Platform approval-rule routes skip the step-right and MR one-step checks the compat routes apply
*validation · backend*

WorkflowController.createRule/updateRule call workflow.createRule(ctx, body) without the knownRight argument, so validateRights never runs. They also skip assertDecidable. The compat controller passes stepRight, which requires a catalogue right that is not an _own right, and refuses rules of more than one step for MR/PRQ. Its own comment admits the platform routes can decide every step. Scenario: POST /api/v1/admin/approval-rules {docType:'PO', steps:[{label:'CFO', permission:'po_aprove'}]} saves a typo'd right. Every PO in its band then waits for a step only a Super Admin ('*') can decide. A 2-step MR rule saved this way leaves MRs waiting for good, because the MR screens decide only the last step.

Where: `backend/src/core/workflow/workflow.controller.ts:64`, `backend/src/core/workflow/workflow.controller.ts:71`, `backend/src/core/workflow/workflow.service.ts:44`, `backend/src/compat/inventory/stock/compat-rules-routings.controller.ts:22`, `backend/src/compat/inventory/stock/compat-rules-routings.controller.ts:31`

Fix: Move the stepRight check (rightOf from the permission catalogue) and the per-doc-type maximum step count into WorkflowService.ruleValues, or into the document type's approval definition. Both route families then share one validation.

### BACKEND-SHARED-03 [M] Audit Logs action filter misses rows that the same list labels with that action
*bug · backend*

The compat list shows transition and impersonate rows as 'UPDATE' (OLD_ACTIONS), and event/print rows as 'EVENT'/'PRINT' (oldAction falls back to uppercase). Filtering works differently. platformAction('UPDATE') becomes 'update', and AuditViewsService adds c.action = 'update', so status changes and impersonations shown as UPDATE drop out of the UPDATE filter. ACTIONS in audit-views lists only create/update/transition/cancel/delete/impersonate, while ChangeAction also has 'event' and 'print' (written by AuditService.event/printed). Filtering on EVENT or PRINT is therefore refused with 422, shown as 400 on the screen.

Where: `backend/src/modules/users/domain/audit-views.ts:33`, `backend/src/compat/admin/admin-shapes.ts:227`, `backend/src/compat/admin/admin-shapes.ts:231`, `backend/src/compat/admin/compat-audit.controller.ts:47`, `backend/src/core/audit/audit.service.ts:9`

Fix: Derive ACTIONS from ChangeAction (export one const list from core/audit). In compat, map an old action to the set of platform actions it covers (UPDATE becomes update, transition and impersonate) and filter with c.action IN (...).

### BACKEND-SHARED-04 [M] The same status field arrives in different codes depending on which compat reader built it
*consistency · both*

poStatus is the raw platform code in old-receiving (e.g. 'sent'). compat-earlier-rfq sends oldCode('po') instead, giving 'sent_to_vendor'. debitNoteStatus for a raised note is 'accepted' through oldDnStatus, but 'unsettled' through oldCode('debitNote') ('Unsettled' in display-words). The enum lists the frontend labels with (old-enums STATUSES.po/debitNote) contain neither 'sent' nor 'unsettled'. PurchaseReturnDoc calls labelOf('statuses.po', pr.purchaseOrder.poStatus) and labelOf('statuses.debitNote', …), so one PO shows as 'sent' on the return page and 'Sent to supplier' elsewhere. One debit note shows as 'Accepted' on one page and 'unsettled' on another.

Where: `backend/src/compat/inventory/receiving/old-receiving.ts:53`, `backend/src/compat/inventory/receiving/old-receiving.ts:256`, `backend/src/compat/inventory/receiving/old-receiving.ts:409`, `backend/src/compat/inventory/rfq/compat-earlier-rfq.controller.ts:82`, `backend/src/compat/inventory/rfq/compat-earlier-rfq.controller.ts:144`, `backend/src/compat/inventory/stock/old-enums.ts:50`, `backend/src/compat/inventory/stock/old-enums.ts:58`, `backend/src/common/display-words.ts:84`, `frontend/src/modules/inventory/pages/PurchaseReturnDoc.jsx:551`

Fix: Make one function per document type (e.g. oldPoStatus, oldDnStatus) in compat-shapes the only way a status reaches the screens, and build old-enums STATUSES from that same map, so every value sent has a label. Replace the raw x.po.status and the oldCode('debitNote') calls with it.

### BACKEND-SHARED-05 [M] Two separate word maps for the same statuses and item/adjustment types, with different labels
*duplicate-code · backend*

display-words.ts says it is the one display-words map (owner decision 2026-10-31), but old-enums.ts keeps a second copy. WORDS.itemType and WORDS.adjustmentType are byte-for-byte copies of DISPLAY_WORDS.itemType/adjustmentType. STATUSES repeats every status set with different wording: PO sent is 'Sent to Vendor' in display-words and Excel exports, but 'Sent to supplier' on screens via labelOf. MR fulfilled is 'Fulfilled' versus 'Fully issued'. 'Pending Approval' versus 'Pending approval'. RFQ closed is 'PO Generated' versus 'Supplier selected'. jobCard words inside display-words use sentence case ('Not started') while every other set uses Title Case. A word changed in one place silently disagrees with the other.

Where: `backend/src/compat/inventory/stock/old-enums.ts:25`, `backend/src/compat/inventory/stock/old-enums.ts:48`, `backend/src/common/display-words.ts:42`, `backend/src/common/display-words.ts:52`, `backend/src/common/display-words.ts:90`

Fix: Build the old-enums option lists from DISPLAY_WORDS (one source), keeping only the code mapping (oldCode) in compat. Delete WORDS.itemType/adjustmentType from old-enums and make the casing consistent across sets.

### BACKEND-SHARED-06 [M] GST slabs and the 18% fallback are typed in several places, and the default-GST setting accepts values the lines refuse
*hardcoded · both*

The GST rate list [0,0.25,3,5,12,18,28,40] is a constant in core/tax/gst-rates.ts, again in old-enums.ts (GST_RATES, sent as gstRates), and again in frontend config/inventoryConstants.js. gst-engine.gstOf still falls back to a hardcoded DEFAULT_GST = 18 when a line has no rate, although the owner replaced 'silent 18%' with purchasing.default_gst_percent. That setting's schema is z.number().min(0).max(28), so it accepts 7 or 15. directLineValues then runs assertGstRate on every line that falls back to it, and every such line is refused. 40, a valid slab, cannot be set at all.

Where: `backend/src/core/tax/gst-rates.ts:8`, `backend/src/compat/inventory/stock/old-enums.ts:64`, `frontend/src/config/inventoryConstants.js:92`, `backend/src/core/money/gst-engine.ts:17`, `backend/src/core/money/gst-engine.ts:35`, `backend/src/modules/purchasing/purchasing.module.ts:66`, `backend/src/modules/purchasing/domain/direct-po-rules.ts:39`

Fix: Keep the slabs in one place, ideally a tenant setting (purchasing.gst_rates) with the current list as its default. Have old-enums and the frontend read it from /inventory/settings/enums. Restrict the default_gst_percent schema to the slab list (refine with isGstRate). Remove the 18 fallback from gstOf: require callers to resolve the setting, or throw.

### BACKEND-SHARED-07 [M] Option lists served by /inventory/settings/enums are constants, not masters
*hardcoded · backend*

The owner's rule is that every choice or unit list comes from a master or a setting. old-enums still types these lists: units per item type (UNITS_BY_ITEM_TYPE), unit aliases (UNIT_ALIASES, duplicated as a regex in shared.oldUnitOf), transport mode labels, returnDispositions, qcStatuses, returnDecisions, issueReturnTargets, debitNoteTypes, issueTypes and returnTypes. The unit list itself is a constant in modules/masters/domain/units.ts, used by unitOf to refuse anything else. Adding a unit (e.g. 'Can', 'Bundle') or a return type needs a code change and a deploy. Memory notes units as still open, and this audit confirms it is still the case.

Where: `backend/src/compat/inventory/stock/old-enums.ts:28`, `backend/src/compat/inventory/stock/old-enums.ts:33`, `backend/src/compat/inventory/stock/old-enums.ts:40`, `backend/src/compat/inventory/stock/old-enums.ts:75`, `backend/src/compat/inventory/stock/old-enums.ts:83`, `backend/src/compat/inventory/masters/../shared.ts:164`, `backend/src/modules/masters/domain/units.ts:9`

Fix: Add a Units master (code, label, decimals, aliases, allowed item types) and move return types, debit-note types and dispositions into the Reasons/Process Options masters (new kinds). Have inventoryEnums() read them as the reasons already are, and have unitOf validate against the master.

### BACKEND-SHARED-08 [M] Home cards open a removed page, and the 'due soon' title ignores its setting
*ui · both*

HOME_CARDS lowStock ('Items below reorder level') and materialToBuy open /admin/inventory/material-planning. That route no longer exists in frontend routesRegistry.js (the Material Planning page was removed), so clicking either card goes nowhere. materialToBuy also still counts mrp_proposals of the removed planning run. The ordersDueSoon card is titled 'Orders due in 7 days' with the hint 'due within a week'. The count uses the dashboard.due_soon_days setting (1–90), so after the owner changes the setting the title is wrong.

Where: `backend/src/modules/dashboard/domain/dashboard-rules.ts:137`, `backend/src/modules/dashboard/domain/dashboard-rules.ts:139`, `backend/src/modules/dashboard/domain/dashboard-rules.ts:123`, `backend/src/modules/dashboard/dashboard.service.ts:241`, `backend/src/modules/dashboard/dashboard.service.ts:258`, `frontend/src/modules/dashboard/pages/Home.jsx:28`

Fix: Point lowStock at a page that exists (the stock list filtered by below-reorder, or Planning Policy). Remove or repoint materialToBuy. Build the ordersDueSoon title and hint from the setting value at request time ('Orders due in N days').

### BACKEND-SHARED-09 [M] Upload route lets any signed-in user buffer up to 1 GB in memory per request
*security · backend*

POST /compat/admin/upload is @SignedIn and uses FilesInterceptor('files', 10, { limits: { fileSize: 100MB+1, files: 10 } }) with multer's default memory storage (no MulterModule or diskStorage anywhere). FILE_MAX_MB (default 10) is only checked afterwards in FilesService.stage against file.buffer.length. A few parallel requests of 10×100 MB files can exhaust the Node process's memory before anything is refused. The same READ_LIMIT pattern is used by files.controller and compat-po-extras.

Where: `backend/src/compat/admin/compat-upload.controller.ts:12`, `backend/src/compat/admin/compat-upload.controller.ts:57`, `backend/src/integration/files/files.service.ts:70`, `backend/src/config/env.ts:114`

Fix: Build the multer limits from env.FILE_MAX_MB (fileSize = FILE_MAX_MB*1024*1024 + 1) through a shared provider or interceptor factory, so oversize files are refused while streaming. Consider disk storage or streaming to the store for large files.

### BACKEND-SHARED-10 [M] Reports rebuild the whole result in memory for every page, with quadratic joins in JS
*performance · backend*

PendingQtyService.list loads every non-cancelled order with a live SOB (no SQL limit), loads all its rows, batches and closures, then joins them per order with .filter() (O(orders×rows)). It builds cardsOf with the copying spread that common/collections.pushTo exists to avoid, and only then searches, sorts and slices one page. ProductProgressService.trails does the same per-parent .filter() over sobs, artworks, sheets, cards and dispatches. The compat route wraps this in collectPages, so a screen asking limit=500 runs the whole report three times. collectPages generally allows limit=100000, which means 500 page queries, each with its own count(*).

Where: `backend/src/modules/reports/pending-qty.service.ts:132`, `backend/src/modules/reports/pending-qty.service.ts:134`, `backend/src/modules/reports/pending-qty.service.ts:214`, `backend/src/modules/reports/product-progress.service.ts:117`, `backend/src/modules/reports/product-progress.service.ts:131`, `backend/src/compat/admin/compat-reports.controller.ts:122`, `backend/src/compat/compat-shapes.ts:86`

Fix: Group the child rows once into Maps (pushTo) before looping orders. Let the report services take the full limit the screens ask for (they already compute everything), instead of going through collectPages. Push the date, scope and search filters into SQL so fewer orders load. In collectPages, compute count once instead of per page.

### BACKEND-SHARED-11 [L] The impersonation answer's permissions include rights from inactive roles
*bug · both*

OldUserService.build(ctx, userId) without a principal computes `held` from roleRows.flatMap(r => r.permissions). roleRows is not filtered by status, unlike `roles`, which keeps only status===1. It also sets superAdmin when any assignment is a Super Admin role, even one scoped to a company or plant, while AuthService.principal requires a tenant-wide one. CompatAuthController.impersonate returns this as `user`, and UserContext.startImpersonation applies it straight away (updateUser), so menus and buttons for an inactive role's rights show until the next currentUser call. GET /user/:id and the create/update answers show the same inflated permissions.

Where: `backend/src/compat/auth/old-user.service.ts:34`, `backend/src/compat/auth/old-user.service.ts:36`, `backend/src/compat/auth/compat-auth.controller.ts:110`, `frontend/src/Admin/context/UserContext.jsx:236`

Fix: Compute the rights the same way the platform does: use userGrants(ctx.tx, userId) from core/authz/access.service, which filters to active roles and applies extra and revoked rights. Take superAdmin from a tenant-wide Super Admin assignment (AccessService.isTenantSuperAdmin).

### BACKEND-SHARED-12 [L] 'End all sessions' of a user skips the 'you hold their rights' check
*security · backend*

setStatus and setPassword call assertCovers (the actor must hold every right the target holds). UsersService.endSessions(ctx, id, reason) takes no actor and checks nothing beyond user_update. A clerk with user_update can therefore repeatedly sign the Super Admin out of every device (POST /admin/users/:id/end-sessions), which setStatus would refuse.

Where: `backend/src/modules/users/users.service.ts:193`, `backend/src/modules/users/users.controller.ts:86`

Fix: Pass the principal to endSessions and call assertCovers(ctx, actor, user, 'end the sessions of'). Your own sessions stay allowed.

### BACKEND-SHARED-13 [L] Parsing, date and scope helpers are copied across files with differing behaviour
*duplicate-code · backend*

The compat layer has 16 local `const text = (v) =>` variants with different semantics: '' vs undefined vs null, trimmed or not, array-first or not. common/fields.textOf already exists. There are three dayOf functions. shared.ts:127 converts instants to India local days. compat-audit.controller.ts:18 slices the UTC date (an IST-midnight instant like 2026-10-31T18:30Z becomes the day before). audit-views.ts:55 accepts only YYYY-MM-DD. The real-calendar-date check is reimplemented in fields.isDate, list-filters.filterDateOf and versions.realDate (the date regex appears about 42 times). refId (shared.ts) and sentId (admin-shapes.ts) do the same job with different number handling. users.service.pick inlines likeText. 34 controllers each declare their own private run/read wrapper where common/read-only.readFor and inventory/shared.run/read exist. dashboard.service and dashboard-rules redefine inScope, anyScope, the tally scope test and addDays, which already exist in core/authz/data-scope (inScope, scopeOfAny, covers) and common/local-dates (addDays).

Where: `backend/src/compat/admin/compat-reports.controller.ts:33`, `backend/src/compat/inventory/stock/compat-stock.controller.ts:46`, `backend/src/compat/inventory/receiving/compat-grn.controller.ts:33`, `backend/src/compat/inventory/shared.ts:127`, `backend/src/compat/admin/compat-audit.controller.ts:18`, `backend/src/modules/users/domain/audit-views.ts:55`, `backend/src/common/fields.ts:105`, `backend/src/common/list-filters.ts:28`, `backend/src/common/versions.ts:21`, `backend/src/compat/admin/admin-shapes.ts:63`, `backend/src/modules/users/users.service.ts:265`, `backend/src/modules/dashboard/dashboard.service.ts:17`, `backend/src/modules/dashboard/domain/dashboard-rules.ts:60`, `backend/src/modules/dashboard/domain/dashboard-rules.ts:91`

Fix: Add a compat/compat-input.ts with textOrUndefined, textOrNull, numberOrUndefined, refId and dayOf (one semantics, using the company's time zone). Use common/fields.isDate everywhere, and readFor/run for transactions. Make dashboard use core/authz/data-scope and common/local-dates.

### BACKEND-SHARED-14 [L] Local day worked out from a fixed zone or the browser instead of the company's masters.time_zone
*hardcoded · backend*

shared.dayOf turns every instant the screens send into a day in DEFAULT_TIME_ZONE (Asia/Kolkata), across about 36 call sites (RFQ deadlines, quote validity, list date filters). local-dates.ts says the default is to be used only where no company zone can be read. The dashboard summary and home take ?tz from the browser (safeTimeZone), so 'Orders past their due date' and the chart's 30-day window depend on the viewer's machine clock zone, not the company's day as the rest of the platform uses it.

Where: `backend/src/compat/inventory/shared.ts:129`, `backend/src/compat/inventory/shared.ts:133`, `backend/src/modules/dashboard/domain/dashboard-rules.ts:80`, `backend/src/modules/dashboard/dashboard.service.ts:60`, `backend/src/modules/dashboard/dashboard.service.ts:226`

Fix: Read the company's time_zone (or the masters.time_zone setting) inside dayOf's callers by passing ctx/companyId, and in DashboardService. Keep ?tz only as a display hint.

### BACKEND-SHARED-15 [L] A fake 'Designer' role name is still sent, and a role-name 'admin' check remains on the frontend
*dead-code · both*

CompatUsersController.picked attaches roles: [{ roleName: 'Designer' }] to users holding artWork_update. The frontend now reads only isDesigner (shared/roleRules.js), so the made-up role name is dead and misleading. Separately, OrderReceived.jsx still decides isAdmin from any role whose roleName contains 'admin', which is the role-name check the owner banned. It relies on the compat layer sending roles[].roleName.

Where: `backend/src/compat/admin/compat-users.controller.ts:77`, `frontend/src/shared/roleRules.js:12`, `frontend/src/modules/order/pages/OrderReceived/OrderReceived.jsx:32`

Fix: Drop the fake roles array from picked(). Replace the OrderReceived isAdmin check with the specific right code that action needs (e.g. permissionSet.has('orderreceivedreport_update')) or isSuperAdmin.

### BACKEND-SHARED-16 [L] Org create and update routes give a 500 on a missing or non-text name
*validation · backend*

OrgService.createCompany, createPlant and createStorageLocation call input.name.trim() without any check, and updateCompany/updatePlant do so whenever name is not undefined. The controller bodies are plain TypeScript types with no DTO or zod validation. POST /admin/org/plants {companyId, code:'P2'} (no name), or PATCH with name: 123, throws a TypeError and answers 500 'Internal Server Error' instead of a 422 in words.

Where: `backend/src/core/org/org.service.ts:46`, `backend/src/core/org/org.service.ts:58`, `backend/src/core/org/org.service.ts:83`, `backend/src/core/org/org.service.ts:98`, `backend/src/core/org/org.service.ts:115`, `backend/src/core/core.controller.ts:70`

Fix: Use common/fields.masterName(input.name, 'The plant') (and textOf/optionalText for legalName/address), as the masters do.

### BACKEND-SHARED-17 [L] Super Admin is recognised by the role's name, and notification visibility rests on it rather than a right
*hardcoded · backend*

roleGrants gives '*' when role.name === 'Super Admin'. principal.superAdmin, removeAssignment, assertNotLastSuperAdmin, users.pick and the compat shapes all compare the name string. NotificationsService uses who.superAdmin, not a right code, to decide who may see and mark everyone's notifications. This works only because RolesService forbids renaming the role. A data move or direct edit that changes the spelling silently takes every right away, and the owner's rule asks for right codes rather than role names.

Where: `backend/src/core/authz/grants.ts:9`, `backend/src/core/authz/grants.ts:39`, `backend/src/modules/auth/auth.service.ts:256`, `backend/src/modules/notifications/notifications.service.ts:85`, `backend/src/modules/notifications/notifications.service.ts:105`

Fix: Add a roles.all_rights (or system_key) column set by migration on the existing Super Admin role, and test that column instead of the name. Add a right such as notification_read_all for the cross-user inbox.

### BACKEND-SHARED-18 [L] Number counters are per company, but numbers must be unique per tenant
*data-integrity · backend*

NumberingService.next keeps one counter per (doc_type, company_id, period). The documents_tenant_type_number unique index and numberTaken are per tenant. With a second company on the default pattern (e.g. MR-{FY}-{####}), each of its documents starts at 0001 and walks nextFree one upsert and one lookup at a time past every number company A already used. After 1000 it fails with 'No free … number'. NumberingService.series and the compat preview use the first company by name, while documents default to mainPlant's company by code, so in a multi-company tenant the 'next number' shown can be for the wrong company.

Where: `backend/src/core/numbering/numbering.service.ts:42`, `backend/src/core/documents/documents.service.ts:79`, `backend/src/db/schema/documents.ts:25`, `backend/src/core/numbering/numbering.service.ts:115`, `backend/src/compat/inventory/stock/compat-number-series.controller.ts:44`, `backend/src/core/org/main-plant.ts:14`

Fix: Either make the counter tenant-wide when the pattern has no company token, or add a {CO} token and require it for multi-company tenants. Use mainPlant() for the preview company.

### BACKEND-SHARED-19 [L] Public health endpoint reveals the database name
*security · backend*

GET /health and /admin/health are @Public and return { db: { name }, release }. Anyone who can reach the server learns the database name and release (e.g. parthoffset_dev on the live server). The deploy check that needs this could use a token or localhost only.

Where: `backend/src/modules/health/health.controller.ts:11`, `backend/src/modules/health/health.controller.ts:14`

Fix: Return only 'ok' publicly. Expose db.name only to signed-in users with a right, behind a deploy token header, or on loopback requests.

### BACKEND-SHARED-20 [L] Pending Qty page is missing hasNextPage/hasPrevPage that every other list sends
*consistency · backend*

PendingQtyService.list returns pagination { total, page, limit, totalPages } only. For limit ≤ 200, collectPages hands the service's page back unchanged, and CompatReportsController.pendingQty passes it straight through. The answer then lacks the hasNextPage/hasPrevPage fields that common/paging.paged and the compat OldPage type promise. For limit > 200 collectPages adds them, so the shape depends on the limit asked.

Where: `backend/src/modules/reports/pending-qty.service.ts:262`, `backend/src/compat/compat-shapes.ts:92`, `backend/src/compat/admin/compat-reports.controller.ts:124`, `backend/src/common/paging.ts:14`

Fix: Return paged(rows, total, paging) from PendingQtyService.list (and the other in-memory reports) so the shape is the same everywhere.
