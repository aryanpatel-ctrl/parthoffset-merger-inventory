# Map D: ERPNext SPEC-D (MPS, Sales Forecast, MRP, Bin, stock reservation, workspace, planning reports) against our app

Source spec: `reports/erpnext-spec/production-planning/D-mps-forecast-mrp-workspace.md` (ERPNext v16.37). Mapped 2026-12-01 against the working tree of branch `manufacturing-erp-rebuild` (read only; nothing changed except this file).

Path shorthand used in the table:
- **PS** `backend/src/modules/planning/planning.service.ts` (our MRP engine) · **MRPR** `backend/src/modules/planning/domain/mrp-rules.ts` · **CPC** `backend/src/compat/inventory/stock/compat-planning.controller.ts` (its API; no screen calls it since the Material Planning page was removed 2026-11-11)
- **PSS** `backend/src/modules/stock/projected-stock.service.ts` · **RR** `backend/src/modules/stock/domain/reorder-rules.ts` (projectedOf :73) · **REO** `backend/src/modules/stock/reorder.service.ts` · **RS** `backend/src/modules/stock/reservation.service.ts` (derived holds) · **HH** `backend/src/modules/stock/hold-history.service.ts`
- **POL** table `material_planning_policies` (`backend/src/db/schema/stock.ts:128`), screen `frontend/src/modules/master/pages/PlanningPolicy/PlanningPolicy.jsx` (route `/planning-policy`)
- **MRS** `backend/src/modules/manufacturing/manufacturing-reports.service.ts` · **MRJ** `frontend/src/modules/manufacturing/pages/ManufacturingReports.jsx` · **JAS** `backend/src/modules/production/job-availability.service.ts` (+ `production/domain/job-availability.ts`), API `compat/orders/production/compat-production.controller.ts:669` (no screen calls it)
- **MENU** `frontend/src/Admin/navigation/manufacturingMenu.js` · **HOME** `frontend/src/modules/manufacturing/pages/ManufacturingHome.jsx` · **JOBS** `frontend/src/modules/manufacturing/pages/ProductionJobs.jsx` · **JOBDOC** `.../ProductionJobDoc.jsx`
- **SB** Stock Balance `frontend/src/modules/inventory/pages/InventoryTracking.jsx` · **SIP** `frontend/src/modules/inventory/pages/StockItemPage.jsx` · **LSL** `frontend/src/modules/inventory/components/reorder/LowStockList.jsx` · **LSP** `frontend/src/modules/inventory/components/mr/LineStockPopup.jsx`

Key facts found while mapping (verified in code):
1. Our MRP engine exists in the backend (PS:47 `run`, MRPR:50 `planMaterial`): demand = approved job MR lines still to issue + job MRs waiting for Review; supply = usable stock, open POs (drafts included), RFQs, approved requisitions; safety stock once per item (MRPR:53), MOQ and pack (MRPR:43), lead-time offset with a "lead time already passed" warning (MRPR:89), plus Transfer and Expedite proposals ERPNext lacks. A Buy becomes a Purchase Requisition (PRQ) pegged to the job lines (PS:176). **It has no screen** (no frontend file calls `inventory/material-planning`), no nightly run (`mrp_runs.kind = 'nightly'` exists, scheduler has no job), and it is not time-phased (one row per item, earliest need date).
2. ERPNext's Bin is a stored cache. Ours is **derived live** (PSS, RS) by design: can't drift. Figures exist (onHand, heldForMrs, freeNow, onOrder, inRfq, requested, wanted, waiting, projected) but only on the Stock Item page (SIP:66) and inside Review. No list or report shows them per item.
3. Stock reservation = our **firm holds** (owner 2026-11-17): every approved job MR line holds usable stock automatically, partial allowed, first-held keeps it, Move hold with a reason (LSP:203), stopped job keeps only its own goods, issued stock goes to the job's own WIP special stock. Better than ERPNext in places (WIP stays reserved; no "Stock Reserved" status bug) but there is no reservation document, no Work Order "Stock Reserved" status, and no Reserve / Unreserve buttons on the Work Order.
4. No Sales Forecast, no MPS, no Item Lead Time doctype, no forecasting report, no Manufacturing dashboard charts or number cards.

## Mapping table

| Spec ref | ERPNext item | Our equivalent (file:line or table.column or screen) | Verdict | What to build |
|---|---|---|---|---|
| **§0** | Summary table (Sales Forecast, MPS, Item Lead Time, MRP report, Bin, SRE, workspace) | See the rows below | N/A | Summary only; each piece mapped below |
| **§1 Sales Forecast** | | | | |
| 1.1 #1 | naming_series `SF.YY.-.######` | None (no forecast document; grep "forecast" in backend/src and frontend/src: 0 hits) | MISSING | Doc type `SF` in number series, format `SF.YY.-.######` (e.g. SF26-000001) |
| 1.1 #2 | company (Link, reqd, in list) | None | MISSING | `sales_forecasts.company_id` (default org company) |
| 1.1 #3 | posting_date (Date, default Today, in list) | None | MISSING | `posting_date` default company's today |
| 1.1 #5 | from_date (reqd, default Today) | None | MISSING | `from_date` |
| 1.1 #6 | frequency Weekly/Monthly (default Monthly) | None | MISSING | `frequency` select "Weekly", "Monthly" |
| 1.1 #7 | demand_number "Number of Weeks / Months" (default 6) | None | MISSING | `demand_number` int, default 6 |
| 1.1 #8,9,11,13,16,18 | Section/column breaks; section "Item and Warehouse" (collapsible) | None | MISSING | Same layout on the DocPage |
| 1.1 #10 | selected_items "Select Items" (Table MultiSelect, reqd) | None | MISSING | Multi-select of finished products (our products / items type `finished`), mandatory |
| 1.1 #12 | parent_warehouse "Parent Warehouse" (group warehouses of the company, reqd) | Our plant = group of storage locations (`plants`, `storage_locations`) | MISSING | `plant_id` labelled "Parent Warehouse" (plant), description as ERPNext |
| 1.1 #14 | Button **Generate Demand** | None | MISSING | Button "Generate Demand" that SAVES rows (not ERPNext's reload bug) |
| 1.1 #15 | items "Items" (Sales Forecast Item; cannot add rows) | None | MISSING | Child `sales_forecast_items` |
| 1.1 #17 | amended_from | Our documents have cancel/amend via `documents` | MISSING | Comes with the doc (documents table) |
| 1.1 #19 | status Planned / MPS Generated / Cancelled | None | MISSING | Status set correctly: Planned on submit, **MPS Generated** when an MPS links it, Cancelled on cancel (fix ERPNext bug) |
| 1.1 #20 | Connections tab (MPS) | Right-panel connections pattern (erp look) | MISSING | Right panel "MPS" group listing linked Master Production Schedules |
| 1.1 child #1 | item_code (reqd, ro) | None | MISSING | `item_id` (product's FG item) read only |
| 1.1 child #2 | item_name (fetch) | None | MISSING | shown from item |
| 1.1 child #3 | uom (fetch sales_uom) | None | MISSING | Our FG unit is pieces; set from item stock_uom consistently |
| 1.1 child #4 | delivery_date (ro) | None | MISSING | `delivery_date` |
| 1.1 child #5 | demand_qty (reqd, non-negative, editable) | None | MISSING | `demand_qty` ≥ 0, message "Value cannot be negative for Demand Qty" |
| 1.1 child #6 | warehouse (never filled: bug) | None | MISSING | Fill with the header plant (fix bug 3) |
| 1.1 meta | Submittable, allow_rename, sort creation DESC | `documents` life cycle draft → submitted → cancelled | MISSING | Submittable doc using `documents` |
| 1.1 perms | SysMgr, Sales User/Mgr, Mfg User/Mgr full; Stock Mgr select | Rights catalogue (`*_read/_create/...`) | MISSING | Rights `salesForecast_read/create/update/submit/cancel` |
| 1.2 | List indicators Draft red / Planned orange / MPS Generated green / Cancelled red | Status pills (statusRegistry) | MISSING | Register "salesForecast" pills in those colours |
| 1.2 | Connections dashboard: MPS | — | MISSING | see row 1.1 #20 |
| 1.3 refresh | cannot_add_rows on items | — | MISSING | Grid without "Add row"; rows deletable |
| 1.3 set_query_filters | parent_warehouse only group of company; items disabled=0, is_stock_item=1 | — | MISSING | Plant picker of the company; product picker active FG items |
| 1.3 generate_demand | call with freeze, reload | — | MISSING | Server saves rows, returns doc |
| 1.3 Create MPS | Primary button when submitted and Planned → open_mapped_doc MPS | — | MISSING | "Create MPS" button; status → MPS Generated, button hidden after |
| 1.4 | No validate/on_submit/on_cancel | — | MISSING | — |
| 1.4 on_discard | Cancelled only on draft discard (bug: not on cancel) | — | ERPNEXT-BUG | Ours (when built): cancel sets Cancelled |
| 1.4 generate_manual_demand | one row per item per period, first bucket = from_date + 1 period, qty 1.0 | — | MISSING | Same algorithm; row warehouse = header plant |
| 1.4 generate rows lost on saved doc | reload_doc drops rows (CODE-ONLY bug) | — | ERPNEXT-BUG | Save the rows server side |
| 1.4 create_mps | map name→sales_forecast, from_date, company, posting_date, parent_warehouse; selected_items not copied (bug) | — | MISSING | Map also Select Items (fix bug 10) |
| 1.4 msg | "Cannot map because following condition fails: docstatus=1" | — | MISSING | "Submit the Sales Forecast first" style message |
| 1.4 validations | MandatoryError selected_items; negative qty; 0 rows can submit | — | MISSING | Same, plus refuse submit with 0 rows |
| 1.5 | Statuses Planned / MPS Generated / Cancelled | — | MISSING | see 1.1 #19 |
| **§2 Master Production Schedule** | | | | |
| 2.1 #1 | Tab "Planning" | None (no MPS). Nearest: Pending Qty report `/pendingqtyreport` (orders not yet on a Job Sheet) and Job Sheet / Gang Job | MISSING | MPS DocPage tab "Planning" |
| 2.1 #2 | naming_series `MPS.YY.-.######` | None | MISSING | Doc type MPS |
| 2.1 #3 | company (reqd) | None | MISSING | company_id |
| 2.1 #5 | posting_date (reqd, Today) | None | MISSING | posting_date |
| 2.1 #6 | from_date (reqd) | None | MISSING | from_date |
| 2.1 #7 | to_date (overwritten by validate: bug) | None | MISSING | to_date kept as typed; widen only if empty (fix bug 5) |
| 2.1 #4,8,9,11,19,20,22 | Column/section breaks | None | MISSING | Same layout |
| 2.1 #10 | select_items "Select Items" | None | MISSING | multi-select products; honoured by every fetch (fix bug 6) |
| 2.1 #12 | parent_warehouse | None | MISSING | plant |
| 2.1 #13 | Tab "Demand" | None | MISSING | Tab "Demand" |
| 2.1 #14 | Section "Open Orders" | None | MISSING | — |
| 2.1 #15 | Button "Get Sales Orders" | Orders are picked on Job Sheet / Gang Job (`modules/production/job-sheet.service.ts`) | MISSING | Button "Get Sales Orders" listing open Customer POs / Orders (orders_received not closed, pending qty > 0) |
| 2.1 #16 | sales_orders (Production Plan Sales Order) | None | MISSING | child `mps_sales_orders` |
| 2.1 #17 | Button "Get Material Requests" | None | MISSING | Our MRs are material, not FG demand; only if owner wants it |
| 2.1 #18 | material_requests (Production Plan Material Request) | None | MISSING | child `mps_material_requests` |
| 2.1 #21 | Button "Get Actual Demand" | None | MISSING | Button "Get Actual Demand" |
| 2.1 #23 | Section "Actual Demand" | None | MISSING | — |
| 2.1 #24 | items (MPS Item) | None | MISSING | child `mps_items` |
| 2.1 #25 | Section "Forecast Demand" | None | MISSING | — |
| 2.1 #26 | sales_forecast Link | None | MISSING | `sales_forecast_id` (company match check; only submitted forecasts) |
| 2.1 #27 | amended_from | — | MISSING | — |
| 2.1 meta | Not submittable; MPS26-000001 naming | — | MISSING | Working sheet doc (draft only) |
| 2.1 perms | SysMgr, Mfg User/Mgr, Stock User/Mgr | — | MISSING | rights `mps_*` |
| 2.1 child item_code | Item Code (ro) | — | MISSING | — |
| 2.1 child delivery_date | Delivery Date (ro) | Our order due = `orders_received.order_date + etc_days` (`production/delivery-dates.ts`), CPO line `customer_po_lines.delivery_date` | MISSING | take the CPO line / order due date |
| 2.1 child cumulative_lead_time | Lead Time (Int, ro) | None (no item lead time) | MISSING | from WP5 lead times, longest path (fix bug 8) |
| 2.1 child order_release_date | Start Date (editable) | Job Card has no planned start (Part A/B gap) | MISSING | Start Date = delivery − lead time; editable |
| 2.1 child planned_qty | Planned Qty (editable) | — | MISSING | pending qty of the order |
| 2.1 child warehouse | Warehouse (ro; always parent: bug 7) | Order plant `orders_received.plant_id` | MISSING | keep the order's own plant |
| 2.1 child item_name | Item Name | — | MISSING | — |
| 2.1 child bom_no | BOM No | No BOM | DELIBERATE | Show the product's Process Route instead (`routings`) |
| 2.1 child uom | UOM | — | MISSING | pieces |
| 2.1 PPSO sales_order | Sales Order (reqd) | orders_received / customer_pos | MISSING | Link to Customer PO / Order |
| 2.1 PPSO sales_order_date | Sales Order Date | orders_received.order_date | MISSING | — |
| 2.1 PPSO customer | Customer | orders_received.client_id | MISSING | — |
| 2.1 PPSO grand_total | Grand Total (Currency) | orders rate × qty | MISSING | Show only if owner allows money on manufacturing screens (No cost for now) |
| 2.1 PPSO status | Status | order status | MISSING | — |
| 2.1 PPMR material_request | Material Request (reqd) | material_requisitions | MISSING | — |
| 2.1 PPMR material_request_date | MR Date (fetch) | documents.created_at | MISSING | — |
| 2.1 layout | Tab Planning, tab Demand (Open Orders, Actual Demand, Forecast Demand) | — | MISSING | Same tabs |
| 2.1 notes | MPS has dead amended_from / on_submit | — | ERPNEXT-BUG | Don't copy |
| 2.1 notes | WO and PO carry read-only `mps` link, not shown as connections | — | MISSING | If built: `job_cards.mps_id`, `purchase_orders.mps_id` and show them in the MPS right panel |
| 2.2 setup | Row indicator orange (start past) / green today / blue future | — | MISSING | Same indicator on MPS rows (the only "late to start" signal) |
| 2.2 refresh | cannot_add_rows on 3 grids; hide Duplicate rows | — | MISSING | — |
| 2.2 set_query_filters | parent_warehouse group; sales_forecast by company (any docstatus) | — | MISSING | Forecast picker: submitted only |
| 2.2 View MRP | Button; error "Please set actual demand or sales forecast to generate Material Requirements Planning Report."; routes with filters | — | MISSING | Button "View MRP" opening the MRP screen (WP1) filtered by this MPS |
| 2.2 Get Sales Orders dialog | Fields customer, from/to date, delivery from/to; freeze "Fetching Sales Orders..." | — | MISSING | Same dialog over orders_received |
| 2.2 Get Material Requests dialog | Purpose (Purchase / Manufacture), from/to | — | MISSING | — |
| 2.2 Get Actual Demand | freeze "Generating Master Production Schedule..." | — | MISSING | — |
| 2.3 validate set_to_date | overwrites typed To Date (bug) | — | ERPNEXT-BUG | Keep typed date |
| 2.3 validate_company | "The Company {0} of Sales Forecast {1} does not match with the Company {2} of Master Production Schedule {3}." | — | MISSING | Same message |
| 2.3 fetch_sales_orders | open SOs, filters; bug reads `to_delivery_date` | — | ERPNEXT-BUG | Ours: delivery-to filter works; one row per order (no duplicate per line) |
| 2.3 fetch_materials_requests | open MRs; alert "No open Material Requests found for the given criteria." | — | MISSING | — |
| 2.3 get_actual_demand | group by item+date, lead time, start date, save | Pending Qty report gives pending per order (`modules/reports/pending-qty.service.ts`) | MISSING | Rows per (product, due date) from the selected orders' **pending** qty |
| 2.3 get_items_from_sales_orders | full stock_qty, all customers when none selected, Closed SO counted (bug) | — | ERPNEXT-BUG | Ours: only selected or open orders, pending = qty − delivered (`orders_received.delivered_qty`), select_items honoured |
| 2.3 get_sales_order_schedules | Delivery Schedule Item rows | `customer_po_lines.delivery_date` (one date per line) | PARTLY | One due date per CPO line; no multi-date schedule |
| 2.3 get_material_requests_data | MR lines qty, no pending logic | — | MISSING | — |
| 2.3 get_cumulative_lead_time | sums all components (bug 8) | — | ERPNEXT-BUG | Longest path (each step's machine time from Process Master + material lead) |
| 2.3 row warehouse always parent (bug 7) | | — | ERPNEXT-BUG | Keep order plant |
| 2.3 on_submit make_mrp | dead; alert "MRP Log documents are being created in the background." | — | ERPNEXT-BUG | Don't copy |
| 2.3 get_item_lead_time | mins/1440 + purchase + buffer | POL.lead_time_days (purchase only) | PARTLY | Add buffer and manufacturing time (WP5) |
| 2.3 get_mps_details | returns name, dates, company | — | MISSING | MRP filter "MPS" fills dates |
| 2.4 | No status; always draft working sheet | — | MISSING | Same |
| **§3 Item Lead Time** | | | | |
| 3 #1 | Tab "Manufacturing Time" | Planning Policy (POL) is per item or item type, per plant, dated | PARTLY | Add a "Lead Time" section to the Planning Policy form |
| 3 #2 | item_code (unique, naming field) | POL.item_id (or item_type) | PARTLY | Ours allows type defaults and dated versions (richer) |
| 3 #3,7,11,14,19,21 | Column breaks | — | N/A | layout |
| 3 #4 | Section "Workstation" | Machines master (`machines`) | PARTLY | — |
| 3 #5 | shift_time_in_hours "Shift Time (In Hours)" per day | Plant shifts (`/shifts`), machine working hours (`machine_working_hours`), `machines.capacity_hours_per_day` (`db/schema/production-masters.ts:170`) | PARTLY | Read from shifts/machine hours, not typed per item |
| 3 #6 | no_of_workstations | Machines of a Workstation Type (`/machine-types`) | PARTLY | Count machines of the type |
| 3 #8 | no_of_shift (default 1) | Shifts master | PARTLY | — |
| 3 #9 | total_workstation_time | — | MISSING | Derived figure on the policy (read only) |
| 3 #10 | Section "Manufacturing" | — | MISSING | — |
| 3 #12 | manufacturing_time_in_mins "Manufacturing Time" per unit | Make-ready + speed per machine/process (Process Master, `job-plan.service`) | PARTLY | Our time comes from the route and machine speed (richer); show it as "Manufacturing Time" per product |
| 3 #13 | no_of_units_produced | — | MISSING | derived |
| 3 #15 | daily_yield "Daily Yield (%)" default 90 | Waste allowance per step (Process Master) | PARTLY | Use waste allowance as yield |
| 3 #16 | capacity_per_day "Capacity" | — | MISSING | derived per product (used by MRP bucket "Capacity") |
| 3 #17,18 | Tab "Purchase Time", section "Purchase" | POL section | SAME | — |
| 3 #20 | purchase_time "Purchase Time" (days) | `material_planning_policies.lead_time_days` (label "Lead time (days)") | SAME | Rename screen word to "Purchase Time" if exact words wanted |
| 3 #22 | buffer_time "Buffer Time" (days) | None | MISSING | `material_planning_policies.buffer_days`; MRP order-by = need − purchase − buffer |
| 3 #23 | Tab "Item Details" | Item master | SAME | — |
| 3 #24 | item_name (fetch) | items.name | SAME | — |
| 3 #25 | stock_uom (fetch) | items.stock_uom | SAME | — |
| 3 meta/perms | name = item_code; System Manager only | POL rights `inventoryStock_read` / stock_update | PARTLY | Ours wider rights; fine |
| 3 JS | calc fields only in JS; server stores what is sent | — | ERPNEXT-BUG | Compute derived figures on the server |
| 3 dashboard | Item dashboard group "Lead Time" | Stock Item page (SIP) shows reorder rule | PARTLY | Show the policy (lead time, safety stock, MOQ) on the item page |
| 3 used by | MPS lead, MRP lead (Manufacture: mins×qty/1440+buffer; Purchase: purchase+buffer), MRP capacity | PS uses POL.lead_time_days or setting `stock.default_lead_days` (PS:50) | PARTLY | Add buffer; manufacture lead not needed in MRP (we plan materials only) |
| **§4 MRP report** | | | | |
| 4 | Script report, ref MPS, roles; workspace link "Material Requirements Planning"; reached by View MRP | PS + CPC (`inventory/material-planning`, GET/run/dismiss/requisitions); **no screen** (page removed 2026-11-11, NavBadge.jsx:3) | PARTLY | WP1: screen "Material Requirements Planning" under Manufacturing (or Buying) menu |
| 4.1 #1 | Filter company (reqd, default) | `defaultOrg(ctx).companyId` (CPC) | PARTLY | Company filter on screen |
| 4.1 #2 | from_date (today + 7) | None: PS:47 plans every open demand, no window | MISSING | "From Date" / "To Date" window on need date |
| 4.1 #3 | to_date (today + 3 months) | None | MISSING | as above |
| 4.1 #4 | item_code (stock items) | None (run is whole company) | MISSING | "Item Code" filter |
| 4.1 #5 | warehouse (reqd) | Plant chosen per item as plant with most demand (PS:101) | PARTLY | "Warehouse" = plant filter (with children, fix bug 5) |
| 4.1 #6 | mps (reqd), fills dates | No MPS | MISSING | Optional MPS filter once MPS exists (not required: ours plans job demand without one) |
| 4.1 #7 | type_of_material Finished Goods / Raw Materials / All | We plan raw materials only (no BOM; FG are made to order through Job Cards) | DELIBERATE | Keep "Raw Materials"; add filter by item type (paper, ink, films, packing, other) instead |
| 4.1 #8 | add_safety_stock (default 1) | Always adds POL.safety_stock once (MRPR:53) | PARTLY | Add "Add Safety Stock" check |
| 4.1 #9 | show_in_bucket_view | None | MISSING | "Show in Bucket View" |
| 4.1 #10 | bucket_view Delivery Date / Release Date | None | MISSING | "View Data Based on": Need Date / Order By Date |
| 4.1 #11 | bucket_size Daily/Weekly/Monthly | None | MISSING | "Bucket Size" |
| 4.1 formatter | blank Float on spacer rows; release-date red commented out | `why` text says lead time passed (MRPR:89) | PARTLY | Show Release Date red when before today |
| 4.1 checkboxColumn | rows tickable | PS:176 takes ticked proposal ids | PARTLY | Tick boxes on the screen |
| 4.1 Make Purchase / Work Order | inner button; errors "Please select a row to create a Reposting Entry" (bug) / "Please uncheck 'Show in Bucket View' to create Orders"; prompt Use Default Warehouse | PS:176 `requisition` → one PRQ per plant (needs approval), PS:208 buy-for-stock | PARTLY | Button "Make Purchase Requisition" (ours goes through approval, not a draft PO); messages "Please select a row to create orders" and "Please uncheck 'Show in Bucket View' to create Orders" |
| 4.2 item_code | Item Code | mrp_proposals.item_id | SAME | — |
| 4.2 item_name | Item Name (bug: = code for forecast/ad-hoc) | items.name (PS:140) | SAME | — |
| 4.2 type_of_material | Type Purchase / Manufacture | Every proposal is a material to buy or move | DELIBERATE | Show item type instead |
| 4.2 warehouse | Warehouse (hidden) | mrp_proposals.plant_id | SAME | — |
| 4.2 demand_qty | Demand Qty | `demand` jsonb (job MRs and qty), PS:127 | PARTLY | Show as column "Demand Qty" (sum) |
| 4.2 adhoc_qty | Ad-hoc Qty | Job MRs waiting for Review (PS:60) | PARTLY | Show as "Ad-hoc Qty" / "Waiting for Review" |
| 4.2 planned_qty | Planned Qty | wanted + waiting | PARTLY | column |
| 4.2 in_hand_qty | On Hand | usable stock (actual − held for others) | PARTLY | column (not stored on the proposal today) |
| 4.2 po_ordered_qty | Planned Purchase Order | `supply` jsonb: open POs, RFQs, approved PRQs | PARTLY | column; sum several POs (fix bug 8) |
| 4.2 wo_ordered_qty | Planned Work Order | No FG planning | DELIBERATE | — |
| 4.2 safety_stock | Safety Stock | POL.safety_stock | PARTLY | column |
| 4.2 required_qty | Required Qty | mrp_proposals.shortage | SAME | label "Required Qty" |
| 4.2 min_order_qty | Min Order Qty | POL.moq (applied, not shown) | PARTLY | column |
| 4.2 delivery_date | Delivery Date | mrp_proposals.required_by | SAME | label "Delivery Date" (need date) |
| 4.2 lead_time | Lead Time | POL.lead_time_days (not stored on proposal) | PARTLY | column |
| 4.2 release_date | Release Date | mrp_proposals.order_by | SAME | label "Release Date" |
| 4.2 bom_no | BOM No | No BOM | DELIBERATE | — |
| 4.2 hidden keys | indent, is_adhoc, default_warehouse, default_supplier, purchase_uom, capacity | POL.preferred_supplier_id, items.purchase_uom | PARTLY | Carry supplier and purchase UOM into the PRQ lines |
| 4.2 bucket columns | Item, Item Name, "Capacity (size)", one column per bucket | None | MISSING | Bucket view of required qty per period |
| 4.3 get_dates | buckets from from_date | None | MISSING | Same, week starts Monday |
| 4.3 get_mps_data | MPS rows, warehouse equality (bug) | Job MR demand (approved + in review), PS:52-66 | DELIBERATE | Our demand source is job MRs (no MPS); plant filter must include child locations |
| 4.3 items list | MPS items + forecast items | Items with job demand or below reorder level (PS:74) | PARTLY | Add forecast items once WP6 exists |
| 4.3 update_sales_forecast_data | forecast spread daily | None | MISSING | Only with WP6 |
| 4.3 get_raw_materials_data | BOM explosion, item defaults, supplier | No BOM: material comes from Job Sheet paper, PDF ink, typed on Job Card | DELIBERATE | — |
| 4.3 _bin_details | actual − reserved_stock per warehouse subtree | RS allocations + lots (PS:84,96) | SAME | — |
| 4.3 add_non_planned_orders | open SO lines not in MPS (ad-hoc), by order date | Job MRs waiting for Review = need before approval (PS:60) | PARTLY | Fix bug 7 if orders feed MRP: date by line due date |
| 4.3 _wo_details | open WO qty − produced | No FG supply planning | DELIBERATE | — |
| 4.3 _po_details | open PO (+SCO) lines, schedule_date | `procurement.onOrderOfItems` (expectedOn) + RFQs + approved PRQs (PS:110-113) | SAME | (drafts included: stricter) |
| 4.3 _so_details | SO lines of RM items also sold | N/A (we don't sell raw materials) | N/A | Not a printing case |
| 4.3 detailed view | top rows then RM rows indented | One proposal per item and action | PARTLY | Time-phased rows: one row per need date (job MR line) |
| 4.3 filter_based_on_type | FG / RM / All; "" returns nothing (bug) | — | DELIBERATE | — |
| 4.3 chart | "Demand vs Supply" bar, mixes FG and RM (bug) | None | MISSING | Chart per item (or per item type unit), never mixing units |
| 4.3 update_required_qty | net in date order: on hand, POs, WOs | MRPR:50-91 one pass per item (not date ordered) | PARTLY | Date-ordered netting per need date |
| 4.3 add_safety_stock | added per row (bug) | once per item (MRPR:53) | ERPNEXT-BUG | Ours correct; keep |
| 4.3 set_lead_time | Purchase: purchase + buffer; Manufacture: mins×qty | POL lead_time_days (MRPR:87) | PARTLY | add buffer (WP5) |
| 4.3 get_item_capacity | capacity × 1/7/30 | None | MISSING | With WP5 capacity |
| 4.3 bucket data | Σ required per bucket by delivery or release date; junk None row (bug) | None | MISSING | No spacer-row junk |
| 4.4 make_order perms | "Not permitted to make Purchase Orders" | CPC `materialRequisition_create` | SAME | — |
| 4.4 company check | "Company {0} does not exist" | defaultOrg | SAME | — |
| 4.4 covered rows | "Nothing to order, the selected rows are already covered by stock or existing orders" | Only `buy` proposals become a PRQ: "Only a Buy proposal becomes a requisition" (PS:186) | PARTLY | Use ERPNext's message for covered rows |
| 4.4 missing supplier | "Default Supplier for {0} not found" | PRQ needs no supplier (RFQ picks it) | DELIBERATE | Factory step: Review → RFQ → PO |
| 4.4 missing BOM | "Default BOM for {0} not found" | No BOM | DELIBERATE | — |
| 4.4 make_purchase_orders | one draft PO per (supplier, release date), qty ≥ MOQ, whole-number UOM | One PRQ per plant, qty already rounded to MOQ/pack/decimals (MRPR:43), pegged to job lines (PS:196) | DELIBERATE | Approval then RFQ/PO is the owner's flow |
| 4.4 make_work_orders | draft WO per FG row | Job Cards come from Job Sheet | DELIBERATE | — |
| 4.4 alerts | "Purchase Order {0} created" / "Work Order {0} created"; returns None (bug) | Toast "Purchase Requisition sent for approval" (CPC) | PARTLY | Screen should open the new PRQ (fix bug 13) |
| 4.4 PO.mps link | mps on PO/WO | PRQ carries `purpose_category = 'mrp'` and pegs | PARTLY | — |
| 4.5 S1 | scenario | — | N/A | evidence only |
| 4.6 bug 1 | safety stock every row | MRPR:53 once | ERPNEXT-BUG | keep ours |
| 4.6 bug 2 | bucket junk row | — | ERPNEXT-BUG | avoid when building buckets |
| 4.6 bug 3 | make_order returns None | — | ERPNEXT-BUG | open the PRQ |
| 4.6 bug 4 | item_name = code | items.name | ERPNEXT-BUG | ours correct |
| 4.6 bug 5 | warehouse equality | — | ERPNEXT-BUG | plant includes all its locations (ours: plant level, RS) |
| 4.6 bug 6 | ad-hoc not exploded | — | ERPNEXT-BUG | n/a (no BOM) |
| 4.6 bug 7 | ad-hoc by order date | waiting job MRs dated by required_by (PS:60) | ERPNEXT-BUG | ours uses need date |
| 4.6 bug 8 | PO/WO qty overwritten | `supply` keeps every document | ERPNEXT-BUG | ours keeps all |
| 4.6 bug 9 | chart mixes units | — | ERPNEXT-BUG | per item |
| 4.6 bug 10 | past release not flagged | "lead time … has already passed" (MRPR:89) | ERPNEXT-BUG | ours flags |
| 4.6 bug 11 | SO/WO reservations and MR qty not netted | PS nets job demand (wanted), held stock, requested lines, waiting MRs (PS:105-117) | ERPNEXT-BUG | ours nets them |
| **§5 Bin** | | | | |
| 5.1 #2,4 | item_code, warehouse (unique pair) | Derived per item × plant (RS allocations key item + plant); stock per location in `stock_balances` | DELIBERATE | Derived, can't drift (owner 2026-10-26) |
| 5.1 #1,3,5,8,11,14,17,19,21,24 | Section/column breaks | — | N/A | layout |
| 5.1 #6 | actual_qty "Actual Qty" | `stock_balances.quantity` summed (usable: onHand, RR:58) | SAME | — |
| 5.1 #7 | planned_qty "Planned Qty" (FG still to make by open WOs) | Job pieces to make vs received exist per job (MRS:57-61) but no per-item figure | MISSING | "Planned Qty" for FG items = Σ (pieces to make − received) of submitted jobs, shown on FG Stock / item page |
| 5.1 #9 | indented_qty "Requested Qty" | `requested` (PSS:110-118; RR:67) | SAME | label "Requested Qty" |
| 5.1 #10 | ordered_qty "Ordered Qty" | `onOrder` (open PO lines, **drafts included**) + `inRfq` separately | PARTLY | Ours counts draft POs and RFQs; keep, but label "Ordered Qty" + "In RFQ" |
| 5.1 #12 | reserved_qty "Reserved Qty" (open SO qty) | FG is made to order: orders' pending pieces (Pending Qty / product progress); FG stock is order special stock (`fg-stock.service.ts`) | PARTLY | For FG items show "Reserved Qty" = open orders' pending pieces |
| 5.1 #13 | reserved_qty_for_production | `wanted` (approved job MR lines still to issue, PSS:103) | SAME | label "Reserved for Production" |
| 5.1 #15 | reserved_qty_for_sub_contract | Material out with job workers (`job_work_challans`, vendor special stock) | PARTLY | "Reserved for Sub Contracting" = sent to job workers not yet back |
| 5.1 #16 | reserved_qty_for_production_plan | `waiting` (job MRs in Review: shown, not subtracted, owner 2026-10-26) | DELIBERATE | Show as "Reserved for Production Plan"; not subtracted by owner decision |
| 5.1 #18 | projected_qty | `projected` = onHand + onOrder + inRfq + requested − wanted (RR:79) | PARTLY | Differs: no planned (FG), no SO reserved, no subcontract; label "Projected Qty" |
| 5.1 #20 | reserved_stock "Reserved Stock" (SRE) | `heldForMrs` (RS allocations; SB "Reserved" column IT:220) | SAME | — |
| 5.1 #22 | stock_uom | items.stock_uom | SAME | — |
| 5.1 #23 | company | stock_balances.company_id | SAME | — |
| 5.1 #25 | valuation_rate | stock value / qty on SB and SIP | SAME | Stock screens only (no cost on manufacturing screens) |
| 5.1 #26 | stock_value | stock_balances.value | SAME | — |
| 5.1 meta/perms | read only; hash name | read-only derived figures | SAME | — |
| 5.1 Recalculate Values | button, alert "Bin Values Recalculated" | Derived each read; Ledger Check page `/inventory/stock-reconcile` and daily lot-vs-ledger check (scheduler) | DELIBERATE | Nothing to recalculate |
| 5.2 | projected formula; reserved_stock not in it | RR:73-80 | PARTLY | see 5.1 #18 |
| 5.3 actual writer | Stock Ledger update_qty | stock ledger posting writes `stock_balances` in same transaction | SAME | — |
| 5.3 planned writer | WO submit/cancel/close/stop/manufacture | — | MISSING | derived when built (5.1 #7) |
| 5.3 indented writer | MR submit/cancel/status, PO, SE hooks | derived from MR lines (PSS:110-118) | SAME | — |
| 5.3 ordered writer | PO/SCO | derived (procurement.onOrderOfItems) | SAME | — |
| 5.3 reserved (SO) writer | SO | — | PARTLY | see 5.1 #12 |
| 5.3 rprod writer | WO submit/cancel/close, after each SE (required − transferred) | derived: approved − issued per job line (`stillToIssue`) | SAME | — |
| 5.3 rpp writer | PP submit, net of WOs | waiting job MR lines | DELIBERATE | — |
| 5.3 rsub writer | subcontract | — | PARTLY | 5.1 #15 |
| 5.3 reserved_stock writer | SRE | RS derived holds | SAME | — |
| 5.4 | PP → Bin (rpp), sub-assembly; overwrite bug | — | DELIBERATE | No PP (Job Sheet), no sub-assemblies |
| 5.5 S2 | scenario | — | N/A | evidence |
| 5.5 obs. WIP not reserved | WIP stock free for planning | Issued material sits in WIP as the job's special stock (MRS:62 `special_stock = 'job'`), never free | ERPNEXT-BUG | ours better; keep |
| 5.5 obs. stop/resume | releases and restores planned and rprod | Stop frees MR holds except own goods, restore on reopen (RS:30-32 FIRM/OWN_ONLY, JOBDOC:24) | DELIBERATE | owner 2026-11-17 decision 2 |
| 5.6 PP get raw materials | projected-aware MR qty | Review uses projection frozen with the decision (PSS header) | PARTLY | Part A |
| 5.6 MRP uses only actual/PO/WO | (bug 11) | PS nets more | ERPNEXT-BUG | — |
| 5.6 Item stock-levels dashboard | all figures | SIP:66 breakdown with documents behind each figure | SAME | — |
| **§6 Stock reservation** | | | | |
| 6.1 enable_stock_reservation (0) | Turns feature on | Holds always on | DELIBERATE | Owner: firm holds (2026-11-17) |
| 6.1 allow_partial_reservation (1) | partial SRE | Allocation gives min(need, free) | SAME | — |
| 6.1 auto_reserve_stock (0) | reserve on submit | Held automatically when the MR line is approved in Review | DELIBERATE | — |
| 6.1 auto_reserve_serial_and_batch (1) | auto pick batches | Holds are by quantity; lots chosen at issue; expired/failed batches excluded (RS BATCH_USABLE) | PARTLY | — |
| 6.1 auto_reserve_stock_for_sales_order_on_purchase | SO on purchase | PRQ lines pegged to job lines; goods received for a line are its own (RS:91 `pegged`) | SAME | (production equivalent) |
| 6.1 (ours extra) | — | Setting `stock.hold_order` first_held / need_date (RS:39) | N/A | Ours richer |
| 6.2 SRE doctype | Stored, submittable `MAT-SRE-.YYYY.-.#####` | No stored reservation row; holds derived; changes logged in hold history (HH) | DELIBERATE | — |
| 6.2 #2 voucher_type | Sales Order / Work Order / PP / SCO / SCIO | Job MR line (`mr_lines`, job_doc_id) | PARTLY | — |
| 6.2 #3 voucher_no | Dynamic Link | MR number + Job Card no (SB tooltip IT:114, SIP:214-219) | SAME | — |
| 6.2 #4 voucher_detail_no | row | mr_lines.id | SAME | — |
| 6.2 #6 voucher_qty | | approved_qty | SAME | — |
| 6.2 #7 available_qty | Available Qty to Reserve | free (LSP stock popup) | SAME | — |
| 6.2 #9 reserved_qty | | reserved per line (SIP:219 "Reserved now") | SAME | — |
| 6.2 #10 delivered_qty | | issued_qty | SAME | — |
| 6.2 #12 item_code / #13 warehouse | | item, plant (not one warehouse) | PARTLY | Plant-level hold, not location |
| 6.2 #15 stock_uom | | stock unit | SAME | — |
| 6.2 #16,17 has_serial_no / has_batch_no | | batch on lots | PARTLY | — |
| 6.2 #19-21 from_voucher_* | Pick List / PR / SE / WO / PP | Hold history kinds received/issued/moved (HH:2-14) | PARTLY | — |
| 6.2 #23 transferred_qty | | issued to the job (issued_qty) | SAME | — |
| 6.2 #25 consumed_qty | | consumed on Operation Card entries (`operation_card_row_materials`) / used_by_job | SAME | — |
| 6.2 #27,28 reservation_based_on, sb_entries | Qty / Serial and Batch | Qty only | PARTLY | Batch-level holds only if owner asks |
| 6.2 #30 company / #32 project | | company; no project | PARTLY | — |
| 6.2 #33 status | Draft / Partially Reserved / Reserved / Partially Delivered / Partially Used / Delivered / Cancelled / Closed | Line figures (reserved, issued) but no status word | MISSING | Show a hold status per MR line using ERPNext's words |
| 6.2 #34 amended_from; breaks #1,5,8,11,14,18,22,24,26,29,31 | | — | N/A | layout / no stored doc |
| 6.2 perms | many roles | MR rights | SAME | — |
| 6.2 list | default filter status != Cancelled; colours | SIP "Reserved for" table; SB Reserved column | PARTLY | "Reserved Stock" report (WP4) |
| 6.2 update_status | status rules | — | MISSING | with 6.2 #33 |
| 6.2 update_reserved_qty_in_voucher | writes stock_reserved_qty on WO items | derived per line | SAME | — |
| 6.3 WO.validate auto reserve | | approval holds | DELIBERATE | — |
| 6.3 on_submit reserve | per required item from source warehouse | Holds start at MR approval, before the job is sent (RS:68) | DELIBERATE | — |
| 6.3 PP → WO transfer of SREs | | n/a (no PP) | DELIBERATE | — |
| 6.3 "Source Warehouse is mandatory for the Item {0}." | | Plant level; storage policy gives issue place | N/A | — |
| 6.3 "Row #{0}: Stock not available to reserve for the Item {1} in Warehouse {2}." | | Shortage shown in Review popup and Material Availability (JAS) | PARTLY | Show that message on the Work Order when a line holds 0 |
| 6.3 alert "Stock Reservation Entries Created" | | — | MISSING | Toast on approval "Stock reserved for {lines}" |
| 6.3 WO.get_status Stock Reserved / Stock Partially Reserved | | Job statuses have no reservation state (grep "Stock Reserved": 0 hits) | MISSING | Pill on Work Order list and page, computed correctly (0 held = partial; fix bug 19) |
| 6.3 Transfer → SRE in WIP | | Material Issue moves to job's WIP special stock | SAME | — |
| 6.3 Manufacture → consumed, FG reserved for SO | | Consumed on entries; production receipt goes to order special stock (fg-stock.service) | SAME | — |
| 6.3 WO cancel/close cancels SREs | | Close/cancel frees holds; stop keeps own goods (DELIBERATE) | SAME | — |
| 6.3 Buttons Reserve / Unreserve / Reserved Stock (group "Stock Reservation") | | Move hold on the MR line popup (LSP:390); none on Work Order | PARTLY | Work Order group "Stock Reservation": Reserved Stock (list of holds), Reserve (re-run allocation / Move hold), Unreserve (release a line with reason) |
| 6.3 Dialog "Stock Reservation" / "Stock Unreservation", messages "Please select items to reserve.", "No reserved stock to unreserve.", "Please select items to unreserve.", "Stock has been unreserved for work order {0}." | | Move hold dialog needs a reason (LSP:394) | PARTLY | Dialogs with ERPNext titles and messages |
| 6.3 PP reservations and buttons | | — | DELIBERATE | No PP |
| 6.4 S3-A..D | scenarios | — | N/A | evidence |
| 6.4 C bug | "Stock Reserved" with one item at 0 | — | ERPNEXT-BUG | Ours: any line short = partial |
| 6.4 msg | "Consumed Qty cannot be greater than Reserved Qty for item {0}" (wrong arg) | — | ERPNEXT-BUG | — |
| 6.4 msg | "Cannot cancel Stock Reservation Entry {0}, as it has used in the work order {1}..." | Withdraw refused while material is out (JOBDOC:23) | PARTLY | — |
| 6.4 msg | "Stock Reservation Entry cannot be updated as it has been delivered." | — | N/A | no stored SRE |
| 6.4 Allowed Qty HTML | | — | N/A | — |
| **§7 Workspace / sidebar / dashboard** | | | | |
| 7.1 header "Your Shortcuts" | | HOME stage board (6 stages) | PARTLY | — |
| 7.1 chart Produced Quantity | Σ produced_qty monthly | None on Home; Production analytics report (MRS:316) | MISSING | Line chart "Produced Quantity" on Manufacturing Home |
| 7.1 cards Open Work Orders, WIP Work Orders | count Not Started / In Process | Home stage counts (to submit, waiting material, on floor…) | PARTLY | Number cards "Open Work Orders" (not_started) and "WIP Work Orders" (in_process) |
| 7.1 card Manufactured Items Value | Σ incoming value | — | DELIBERATE | No cost for now |
| 7.1 card Production: Work Order | | MENU "2 Work Orders" | SAME | — |
| 7.1 Production Plan | | MENU "1 Production Planning" (Job Card plan) | PARTLY | see map-A |
| 7.1 Stock Entry | | Inventory menu Stock Entry `/inventory/stock-entry` | SAME | — |
| 7.1 Job Card | | Operation Cards `/manufacturing/operation-cards` (via Shop Floor) | SAME | — |
| 7.1 Item Lead Time | | Planning Policy `/planning-policy` (Master) | PARTLY | Link it in Manufacturing menu "Material Planning" |
| 7.1 Master Production Schedule | | — | MISSING | WP6 |
| 7.1 Downtime Entry | | `/manufacturing/downtime` (button on Shop Floor) | SAME | — |
| 7.1 Sales Forecast | | — | MISSING | WP6 |
| 7.1 card Bill of Materials (Item, BOM, Workstation Type, Workstation, Operation, Routing) | | Item masters, no BOM (DELIBERATE), Workstation Types `/machine-types`, Machines, Process Master, Process Route `/routings` | PARTLY | Setup folder lacks Machines, Workstation Types, Process Master (owner put them in Master, 2026-11-19) |
| 7.1 card Subcontracting | | Job Work challans (Shop Floor button), ITC-04 report | PARTLY | Part C / B |
| 7.1 card Reports | Production Planning Report, MRP, WO Summary, QI Summary, Downtime Analysis, Job Card Summary, BOM Search, Production Analytics, BOM Operations Time, WO Consumed Materials | MENU Reports → MRJ (9 reports) + Downtime Analysis | PARTLY | Add Production Planning Report and MRP (WP1, WP3) |
| 7.1 card Tools | BOM Update Tool, BOM Comparison | — | DELIBERATE | No BOM |
| 7.1 card Settings | Manufacturing Settings | System Settings `/system-settings` (manufacturing.* keys) | PARTLY | "Manufacturing Settings" link in Manufacturing › Setup |
| 7.2 sidebar Home | | MENU Home | SAME | — |
| 7.2 Dashboard | | — | MISSING | WP8 |
| 7.2 BOM / Work Order / Job Card / Stock Entry | | Work Orders, Shop Floor, Issue Material | PARTLY | — |
| 7.2 section Material Planning: Item Lead Time, Production Plan, Forecasting, MPS, Sales Forecast, Production Planning Report | | Only Production Planning | MISSING | Folder "Material Planning" in MENU |
| 7.2 section Tools (BOM Creator…, Downtime Entry) | | Downtime via Shop Floor | PARTLY | — |
| 7.2 section Reports | | MENU Reports | PARTLY | — |
| 7.2 section Setup: Item, Warehouse, Operation, Workstation, Workstation Type, Plant Floor, Routing | | MENU Setup: Process Route, Shifts, Reasons, QC Check Lists; others in Master | PARTLY | Owner chose Master for masters (DELIBERATE); add links if "exact same" wanted |
| 7.2 Settings → Manufacturing Settings | | — | MISSING | link |
| 7.2 onboarding steps | Manufacturing Onboarding | — | MISSING | Low value |
| 7.3 Produced Quantity chart | line monthly by modified | — | MISSING | WP8 (by receipt date, not modified) |
| 7.3 Completed Operation | Σ completed_qty quarterly | — | MISSING | WP8 |
| 7.3 Work Order Analysis | donut by status | Reports "Jobs by status" chart (MRJ:34) | PARTLY | On dashboard |
| 7.3 Pending Work Order | donut by Age | Age column in Production Jobs summary (MRJ:43) | PARTLY | Age donut 0-30/30-60/60-90/90+ |
| 7.3 Work Order Qty Analysis | stacked bar | — | MISSING | WP8 |
| 7.3 Quality Inspection Analysis | donut (stale dates) | QC summary chart (MRJ:133) | PARTLY | dynamic dates |
| 7.3 Last Month Downtime Analysis | bar (stale dates) | Downtime Analysis page chart | PARTLY | dynamic dates |
| 7.3 Job Card Analysis | stacked bar monthly | Operation Card summary chart (MRJ:52) | PARTLY | — |
| 7.3 Monthly Total Work Order card | (stale) | — | MISSING | dynamic month |
| 7.3 Monthly Completed Work Order card | | — | MISSING | — |
| 7.3 Ongoing Job Card card | | Shop Floor list | PARTLY | — |
| 7.3 Monthly Quality Inspection card | | — | MISSING | — |
| 7.3 pages bom-comparison-tool, visual-plant-floor | | Shop Floor (Part C); no BOM | DELIBERATE | — |
| **§8 Reports** | | | | |
| 8.1 BOM Explorer | | — | DELIBERATE | No BOM |
| 8.1 BOM Operations Time | time per BOM operation | Process Route + Process Master speeds; no report | MISSING | "Process Route Operations Time" report (Route, Product, Operation, Workstation, Time (In Mins)) |
| 8.1 BOM Stock Analysis | can I build from stock | Material Availability per job (JAS), no screen | PARTLY | see WP3 |
| 8.1 BOM Variance Report | required vs consumed per WO | "Material planned vs used" (MRS:160, MRJ:85) | SAME | — |
| 8.1 Completed Work Orders | | Work Orders tab Completed (JOBS:13) | SAME | — |
| 8.1 Cost of Poor Quality Report | | MRS:289 `poorQuality` (API in REPORTS list) but not in MRJ | DELIBERATE | No cost for now; screen later |
| 8.1 Downtime Analysis | ID, Machine, Operator, From, To, Downtime (Hours), Stop Reason, Remarks | `/manufacturing/downtime-analysis` (DowntimeAnalysis.jsx:107-113): Entry, Workstation, Operator, From, To, Downtime, Stop reason, plus by-reason table | PARTLY | Add "Remarks"; filters from/to, workstation exist |
| 8.1 Exponential Smoothing Forecasting | | — | MISSING | WP7 |
| 8.1 Issued Items Against Work Order | | Material Issues on the job's right panel / Issue Material list | PARTLY | Report with Projected Quantity as Source |
| 8.1 Job Card Summary | | Operation Card summary (MRS:101) | PARTLY | Add filters status, work order, production item, workstation, operation; columns From Time, To Time |
| 8.1 MRP Report | | §4 | PARTLY | WP1 |
| 8.1 Open Work Orders | submitted, no SE | Work Orders tab "Not started" | SAME | — |
| 8.1 Process Loss Report | | "Process loss" (MRS:244, MRJ:119) | PARTLY | Value columns are cost (DELIBERATE); filters item/job work |
| 8.1 Production Analytics | | "Production analytics" (MRS:316) | PARTLY | 8.6 |
| 8.1 Production Plan Summary | | Pending Qty / Product progress (`reports.controller.ts:89`) | PARTLY | map-A |
| 8.1 Production Planning Report | | — (JAS backend only) | MISSING | WP3 |
| 8.1 Quality Inspection Summary | | QC summary (MRS:263) | PARTLY | 8.7 |
| 8.1 Work Order Consumed Materials | | Material planned vs used | PARTLY | Add Transferred (issued), Returned, Extra Consumed columns |
| 8.1 Work Order Stock Report | buildable qty | — | MISSING | WP3 (Buildable Qty, Build All?) |
| 8.1 Work Order Summary | | Production Jobs summary (MRS:52) | PARTLY | Add Age filter, based_on, planned start/end (Part B), Lead Time |
| 8.1 Work Orders in Progress | | Tab In process | SAME | — |
| 8.1 Stock Projected Qty | | SIP:66 per item only | PARTLY | WP2 |
| 8.1 Items To Be Requested | projected < 0 | Low stock list (LSL; REO:269) projected ≤ reorder level, plus job shortages (REO:249) | PARTLY | Add "projected < 0" view |
| 8.1 Itemwise Recommended Reorder Level | | — | MISSING | WP9 (from consumption history) |
| 8.1 Item Shortage Report | | Low stock list | PARTLY | — |
| 8.1 Reserved Stock (SRE list) | | SIP "Reserved for" per item | PARTLY | WP4 report across items |
| 8.1 Delayed Item / Delayed Order Report | | Product progress statuses On Track / At Risk / Overdue (`product-progress.service.ts:219`) | PARTLY | — |
| 8.1 BOM Search | | — | DELIBERATE | No BOM |
| 8.2 filter company | | — | MISSING | WP3 |
| 8.2 filter based_on Sales Order / Material Request / Work Order | | — | MISSING | "Based On": Sales Order (our Orders) / Material Request (job MR) / Work Order (Job Card) |
| 8.2 filter docnames (MultiSelectList) | | — | MISSING | — |
| 8.2 filter raw_material_warehouse | | — | MISSING | plant |
| 8.2 filter order_by | | — | MISSING | Delivery Date / Required Date / Planned Start Date |
| 8.2 filter include_subassembly_raw_materials | | — | DELIBERATE | no sub-assemblies |
| 8.2 orders selection rules | WO open; SO lines pending; MR Manufacture | — | MISSING | — |
| 8.2 raw materials from WO items / BOM | | Job demand lines (`production/job-demand.service.ts`) | PARTLY | — |
| 8.2 Bin actual/ordered/projected | | RS lots + projection | PARTLY | — |
| 8.2 purchase arrival (MIN schedule_date, one line qty: bug) | | open POs with expectedOn (JAS incomingLines) | PARTLY | Sum all open lines (fix bug 22) |
| 8.2 FG Available = min(order qty, actual) used in sequence | | FG order stock | MISSING | — |
| 8.2 RM allotted, used in sequence | | Holds already allot in order (RS) | PARTLY | — |
| 8.2 formatter red | | JAS state short / waiting_supply / covered | PARTLY | Red Item Name / Raw Material Name |
| 8.2 columns ID, Item Code, Item Name, Warehouse, Order Qty, Available, order-by col, Raw Material Code, Raw Material Name, Warehouse, Required Qty, Allotted Qty, Expected Arrival Date, Arrival Quantity | | JAS returns required, stillNeeded, eligibleStock, heldForThisJob, heldForOthers, incomingLines (domain/job-availability.ts) | PARTLY | Screen with these columns |
| 8.2 bugs (default warehouse, arrival qty) | | — | ERPNEXT-BUG | Ours reads all plant stock; sum arrivals |
| 8.3 BOM Stock Analysis filters / modes / Maximum Producible Items | | — | DELIBERATE | No BOM; per-job availability covers the question |
| 8.4 ESF filters (company, dates, based_on_document, based_on_field, no_of_years, periodicity, smoothing_constant, item, warehouse) | | — | MISSING | WP7 based on Orders (Order Received) / Dispatch, Qty |
| 8.4 ESF algorithm F[t] = F[t−1] + α(A[t−1] − F[t−1]) | | — | MISSING | WP7 |
| 8.4 ESF columns, total row, chart, summary cards | | — | MISSING | WP7 |
| 8.5 Process Loss filters (company, item, work_order, dates) | | MRJ loss: dates, statuses | PARTLY | Item and Work Order filters (working, fix bug 23) |
| 8.5 query & Process Loss Value | | process_loss from production_receipts | PARTLY | Value: DELIBERATE no cost |
| 8.5 columns Work Order, Item, Status, Qty To Manufacture, Manufactured Qty, Process Loss Qty, (values) | | Job, Status, To make, Received, Process loss (MRJ:125-130) | SAME | (qty columns) |
| 8.5 bug filters ignored | | — | ERPNEXT-BUG | — |
| 8.6 filters company, dates, range Weekly/Monthly/Quarterly/Yearly | | weekly / monthly only (MRS:317) | PARTLY | Add Quarterly, Yearly |
| 8.6 rows Not Started, Overdue, Pending, Completed, Closed, Stopped | | Rows are periods with submitted/completed/received/lost/rejected | PARTLY | Add ERPNext status rows; Overdue = past planned end (needs Part B planned dates) |
| 8.6 counting rules | | — | MISSING | Count a Not Started job past its end as Overdue (fix ERPNext gap) |
| 8.6 line chart + total | | bar chart per period | PARTLY | — |
| 8.7 QI filters from/to, status, item_code, inspected_by | | dates only | PARTLY | Add status, item, inspected by |
| 8.7 rows QIs docstatus < 2 | | FG checks not cancelled + in-process checks | SAME | — |
| 8.7 columns Id, Report Date, Status, Item Code, Item Name, Sample Size, Inspection Type, Document Type, Document Name, Inspected By | | Check, Date, Inspected by, Inspected, Accepted, Rejected | PARTLY | Add Sample Size, Inspection Type, Document |
| 8.7 donut Rejected/Accepted | | bar accepted/rejected (MRJ:141) | SAME | — |
| 8.8 Stock Projected Qty filters (company, warehouse, item, item_group, brand, include_uom) | | SB filters: item type, inventory, as-on date | PARTLY | WP2 |
| 8.8 columns (Actual, Planned, Requested, Ordered, Reserved, Reserved for Production, for PP, for Sub Contracting, for POS, Reserved Stock, Projected, Reorder Level, Reorder Qty, Shortage Qty) | | SB: Quantity, Reserved, Free, Item total, Value; SIP: breakdown | PARTLY | WP2 list report; POS: N/A |
| **§9 Notifications, scheduler** | | | | |
| 9 no overdue WO notification | | none either | SAME | (we may add: see next) |
| 9 WO list indicators Draft/Stopped/Not Started red, In Process orange, Completed green, Stock Reserved blue, Partially orange, Cancelled gray | | Status tabs and pills (JOBS:13, statusRegistry "job") | PARTLY | Add Stock Reserved pills (WP4); an "Overdue" marker once planned end exists |
| 9 WO list default filter status != Stopped | | default tab "all" | PARTLY | — |
| 9 delay only in reports (Production Analytics Overdue, WO Summary Age, Pending WO donut) | | Age in Production Jobs summary | PARTLY | 8.6, WP8 |
| 9 MPS row indicator | | — | MISSING | WP6 |
| 9 Material Request Receipt Notification (email to MR owner when Received / Partially Received) | | No MR-received event (events list: MR.submit, MR.supply_taken only) | MISSING | Event `MR.received` → in-app + email to the MR's maker: "{MR} has been received", table Item Name / Received Quantity |
| 9 scheduler BOM cost jobs | | — | DELIBERATE | No BOM / no cost |
| 9 scheduler reorder_item (auto MR, auto_indent, reorder_email_notify) | | POL.auto_requisition saved, nothing acts (owner parked 2026-11-11) | DELIBERATE | Parked by owner; when unparked: daily job raising PRQs + email |
| 9 nothing schedules MPS/MRP/PP/WO | | `mrp_runs.kind` has 'nightly' but no scheduler job | SAME | Optional nightly MRP run |
| 9 doc_events SE → MR indented | | derived figures | SAME | — |
| 9 alerts list | | — | N/A | covered in rows above |
| **§10 Other features** | | | | |
| 10 SO → WO / PP / MR buttons | | Order → SOB → ArtWork → Job Sheet → Job Card (factory steps) | DELIBERATE | — |
| 10 MR (Manufacture) → WO | | — | N/A | MRs are material only |
| 10 Auto re-order | | parked | DELIBERATE | — |
| 10 Pick List for WO | | `/manufacturing/jobs/:id/pick-list` (PickList.jsx) | SAME | — |
| 10 Blanket Order | | — | MISSING | Customer rate contracts; ask owner |
| 10 Subcontracting Inward Order (customer material) | | none found (grep customer provided: 0) | MISSING | Ask owner (customer-supplied board/paper) |
| 10 Subcontracting Order / BOM | | Job Work challans | PARTLY | Part C |
| 10 Delivery Schedule | | customer_po_lines.delivery_date | PARTLY | — |
| 10 Stock Reservation (SO, WO, PP, SCO) | | holds | DELIBERATE | §6 |
| 10 Item stock-levels dashboard | | SIP | SAME | — |
| 10 Stock Balance page / Warehouse Capacity Summary | | Stock Balance (SB) / none | PARTLY | Capacity summary only if bins get capacity |
| 10 Plant Floor + Visual Plant Floor | | Shop Floor | PARTLY | Part C |
| 10 BOM Creator / Update / Comparison | | — | DELIBERATE | No BOM |
| 10 Downtime Entry | | Downtime entries | SAME | Part C |
| 10 Exponential Smoothing Forecasting | | — | MISSING | WP7 |
| **§11 Bug list** | | | | |
| 11.1 | SF status never MPS Generated / not Cancelled on cancel | no SF | ERPNEXT-BUG | Build statuses correctly |
| 11.2 | Generate Demand rows lost | no SF | ERPNEXT-BUG | Save rows |
| 11.3 | No row warehouse; uom stock vs sales | no SF | ERPNEXT-BUG | Fill both |
| 11.4 | Delivery To Date wrong key | no MPS | ERPNEXT-BUG | — |
| 11.5 | To Date overwritten | no MPS | ERPNEXT-BUG | — |
| 11.6 | Actual demand takes all SOs, closed, full qty | Pending Qty report uses pending qty | ERPNEXT-BUG | — |
| 11.7 | Row warehouse = parent | — | ERPNEXT-BUG | — |
| 11.8 | Lead time summed | — | ERPNEXT-BUG | Longest path |
| 11.9 | dead on_submit | — | ERPNEXT-BUG | — |
| 11.10 | select items not mapped | — | ERPNEXT-BUG | — |
| 11.11 | MRP safety stock every row | once (MRPR:53) | ERPNEXT-BUG | ours correct |
| 11.12 | Bucket junk row | — | ERPNEXT-BUG | — |
| 11.13 | make_order None; "Reposting Entry" text | PS returns the PRQ (PS:204) | ERPNEXT-BUG | ours returns the doc |
| 11.14 | MPS rows only on equal warehouse | — | ERPNEXT-BUG | — |
| 11.15 | Ad-hoc not exploded; item_name = code | — | ERPNEXT-BUG | — |
| 11.16 | Chart mixes units | — | ERPNEXT-BUG | — |
| 11.17 | Blank type returns nothing | — | ERPNEXT-BUG | — |
| 11.18 | SO/WO/MR quantities not netted | PS nets them | ERPNEXT-BUG | ours correct |
| 11.19 | WO "Stock Reserved" with an item at 0 | no status yet | ERPNEXT-BUG | WP4: 0 = partial |
| 11.20 | Consumed > Reserved message wrong arg | — | ERPNEXT-BUG | — |
| 11.21 | RM and sub-assembly overwrite same Bin field | derived per line | ERPNEXT-BUG | — |
| 11.22 | PPR default warehouse, arrival qty | — | ERPNEXT-BUG | WP3 |
| 11.23 | Process Loss filters ignored | our filters applied in SQL (MRS:244) | ERPNEXT-BUG | ours correct |
| 11.24 | Dashboard stale fixed dates | — | ERPNEXT-BUG | WP8 dynamic dates |
| 11.25 | Shortage Qty before POS deduction | no POS | ERPNEXT-BUG | — |
| **§12** | Scenario index | — | N/A | evidence only |

## Summary count per verdict

| Verdict | Rows |
|---|---|
| SAME | 64 |
| PARTLY | 113 |
| MISSING | 145 |
| DELIBERATE | 40 |
| ERPNEXT-BUG | 53 |
| N/A | 15 |
| **Total** | **430** |

Reading the counts: 87 of the 145 MISSING rows are the Sales Forecast and MPS documents (fields, buttons, statuses) and would all close with WP6. Most other MISSING rows are screens over engines we already have: MRP (WP1), the Bin-style projected figures (WP2), material availability per job (WP3) and reservation status (WP4).

## Ranked build list (MISSING / PARTLY grouped into work packages)

Ranked by value to a make-to-order printing plant and by how much backend already exists. Use ERPNext's words on screens as given in quotes.

### WP1. "Material Requirements Planning" screen on the existing engine (highest: the engine exists, nobody can see it)
- **Backend:** keep `PlanningService.run` (PS:47). Add filters to `run`/`latest`: `from_date`, `to_date` (need-date window), `item_code`, `warehouse` (plant, with all its locations), `add_safety_stock` (default 1), item type. Make it time-phased: one row per need date (job MR line `required_by`) netted in date order, instead of one row per item with the earliest date. Store on `mrp_proposals` the figures shown: `demand_qty`, `adhoc_qty` (job MRs waiting for Review), `planned_qty`, `in_hand_qty`, `po_ordered_qty` (sum of every PO, RFQ and approved PRQ), `safety_stock`, `min_order_qty`, `lead_time`. Add a bucket view (`bucket_view` Delivery Date / Release Date, `bucket_size` Daily / Weekly / Monthly; weeks start Monday; no junk rows). Add a nightly run to `integration/scheduler/scheduler.service.ts` (`mrp_runs.kind = 'nightly'` already allowed).
- **DB:** columns on `mrp_proposals` as above. No new table.
- **Frontend:** new page "Material Requirements Planning" (ERP list look) under Manufacturing › Material Planning, using CPC. Columns: Item Code, Item Name, Warehouse, Demand Qty, Ad-hoc Qty, Planned Qty, On Hand, Planned Purchase Order, Safety Stock, Required Qty, Min Order Qty, Delivery Date, Lead Time, Release Date (red when before today), Action (our Buy / Transfer / Expedite / Covered words). Tick boxes and the button **"Make Purchase Requisition"** (ours goes to approval, not a draft PO; owner flow). Messages: "Please select a row to create orders", "Please uncheck 'Show in Bucket View' to create Orders", "Nothing to order, the selected rows are already covered by stock or existing orders". After making it, open the PRQ. Chart "Demand vs Supply" per item (never mixing units).

### WP2. Projected quantities as ERPNext's Bin and "Stock Projected Qty" report
- **Backend:** extend `ProjectedStockService.projectedFor` (PSS) to give per item × plant: Actual Qty, **Planned Qty** (FG: pieces still to make on submitted jobs), Requested Qty, Ordered Qty, Reserved Qty (FG: open orders' pending pieces), Reserved for Production (`wanted`), Reserved for Production Plan (`waiting`, shown, not subtracted: owner decision), Reserved for Sub Contracting (out with job workers), Reserved Stock (`heldForMrs`), Projected Qty. Keep it derived (no stored Bin).
- **DB:** none.
- **Frontend:** report "Stock Projected Qty" (filters Company, Warehouse, Item Code, Item Group/type) with those columns plus Reorder Level, Reorder Qty, Shortage Qty. Add Ordered, Requested and Projected columns to Stock Balance (SB). Add a "projected < 0" view to the Low stock list ("Items To Be Requested").

### WP3. "Production Planning Report" and material availability per job
- **Backend:** report service over `JobAvailabilityService` (JAS) with `based_on` Sales Order (our Orders), Material Request (job MR), Work Order (Job Card); `docnames`; `raw_material_warehouse` (plant); `order_by` Delivery Date / Required Date / Planned Start Date. Arrival Quantity = sum of all open PO lines (fix ERPNext bug 22). Add "Work Order Stock Report" columns Buildable Qty and "Build All?".
- **DB:** none.
- **Frontend:** report page with columns ID, Item Code, Item Name, Warehouse, Order Qty, Available, Delivery Date, Raw Material Code, Raw Material Name, Warehouse, Required Qty, Allotted Qty, Expected Arrival Date, Arrival Quantity; Item Name and Raw Material Name red when short. Also show the existing `/:id/availability` API on the Work Order page's Material tab (it has no caller today).

### WP4. Stock reservation visible on the Work Order
- **Backend:** per job, a reservation state from RS allocations: **"Stock Reserved"** when every line holds its need, **"Stock Partially Reserved"** when any line holds less (a line at 0 counts: fix ERPNext bug 19). A hold status per MR line with ERPNext's words: Reserved, Partially Reserved, Partially Used, Delivered, Closed, Cancelled. An "Unreserve" action that releases a line with a reason (logged in hold history, HH). A "Reserved Stock" list across items (what each job line holds).
- **DB:** none (holds stay derived); unreserve may need a `released_at` / reason on `mr_lines` or a hold-history kind.
- **Frontend:** pills on the Work Orders list and page; group **"Stock Reservation"** on the Work Order: "Reserved Stock", "Reserve" (Move hold), "Unreserve"; dialogs "Stock Reservation" / "Stock Unreservation" with messages "Please select items to reserve.", "No reserved stock to unreserve.", "Please select items to unreserve.", "Stock has been unreserved for work order {0}."; toast "Stock Reservation Entries Created" on approval. Report "Reserved Stock".

### WP5. Item Lead Time on the Planning Policy
- **Backend/DB:** add `buffer_days` ("Buffer Time") to `material_planning_policies`; MRP Release Date = need − Purchase Time − Buffer Time. Derived "Manufacturing Time" and "Capacity" per product from Process Route + Process Master speeds and plant shifts (computed on the server, not typed).
- **Frontend:** Planning Policy form: section "Lead Time" with "Purchase Time" (our Lead time days), "Buffer Time"; product page shows Manufacturing Time / Capacity (read only). Link the policy page from Manufacturing › Material Planning ("Item Lead Time").

### WP6. "Sales Forecast" and "Master Production Schedule" (only if the owner wants forecasting in a make-to-order plant)
- **Backend:** `sales_forecasts` (SF.YY.-.######, company, posting_date, from_date, frequency Weekly/Monthly, demand_number default 6, selected items, plant as Parent Warehouse, status Planned / MPS Generated / Cancelled) + `sales_forecast_items` (item, delivery_date, demand_qty ≥ 0, uom, warehouse); "Generate Demand" saves rows; "Create MPS". `master_production_schedules` (MPS.YY.-.######, company, posting_date, from_date, to_date kept as typed, select items, plant, sales_forecast) + `mps_items` (item, delivery_date, Lead Time longest path, Start Date, Planned Qty = pending qty, warehouse = order plant, uom) + `mps_sales_orders`, `mps_material_requests`; "Get Sales Orders", "Get Material Requests", "Get Actual Demand" (pending qty only, closed orders out, select items honoured). MRP reads forecast demand.
- **Frontend:** two DocPages in the Frappe look with ERPNext's tabs (Planning / Demand) and buttons, row indicator (orange past start, green today, blue future), "View MRP" opening WP1 filtered by the MPS.

### WP7. "Exponential Smoothing Forecasting" report
- Filters Company, From/To Date, Based On Document (Order Received / Dispatch), Based On Field (Qty / Amount), Based On Data (in years) 3/6/9, Periodicity, Smoothing Constant (default 0.3), Item, Warehouse. Columns per period with "(Forecast)", total row, line chart Demand / Forecast, cards Total Demand (Past Data), Total Forecast (Past / Future Data). Backend only reads orders; no new table.

### WP8. Manufacturing dashboard (number cards and charts)
- **Backend:** one dashboard endpoint (dynamic dates, never fixed 2019/2020 ones).
- **Frontend:** on Manufacturing Home above the stage board, or a "Dashboard" link: cards "Open Work Orders", "WIP Work Orders", "Monthly Total Work Order", "Monthly Completed Work Order", "Ongoing Job Card", "Monthly Quality Inspection"; charts "Produced Quantity", "Completed Operation", "Work Order Analysis" (status donut), "Pending Work Order" (age donut 0-30, 30-60, 60-90, 90 Above), "Work Order Qty Analysis", "Quality Inspection Analysis", "Last Month Downtime Analysis", "Job Card Analysis". "Manufactured Items Value" stays out (no cost for now).

### WP9. Report gaps in existing reports
- Production Analytics: ranges Quarterly and Yearly; rows by status "Not Started", "Overdue", "Pending", "Completed", "Closed", "Stopped" (Overdue needs Part B planned end; count a Not Started job past its end as Overdue).
- Work Order Summary: Age filter, Based On (Creation / Planned / Actual date), planned start/end columns (Part B).
- Job Card Summary: filters status, work order, production item, workstation, operation; From Time / To Time columns.
- Work Order Consumed Materials: Transferred, Returned, Extra Consumed columns.
- Quality Inspection Summary: filters status, item, inspected by; columns Sample Size, Inspection Type, Document Type / Name.
- Downtime Analysis: Remarks column.
- Process Loss: Item and Work Order filters.
- New: "Process Route Operations Time" (BOM Operations Time equivalent), "Itemwise Recommended Reorder Level", "Issued Items Against Work Order".

### WP10. Notifications
- "Material Request Receipt Notification": event `MR.received` when a GRN receives an MR's lines (Received / Partially Received), to the MR's maker, subject "{MR} has been received", table Item Name / Received Quantity.
- Overdue marker on Work Orders list once planned end exists (ERPNext has none; cheap and useful).
- Auto re-order daily job stays parked (owner 2026-11-11) until unparked.

### WP11. Menu (workspace / sidebar parity)
- Manufacturing menu folder **"Material Planning"**: Item Lead Time (Planning Policy), Production Plan (our 1 Production Planning), Forecasting (WP7), Master Production Schedule and Sales Forecast (WP6), Production Planning Report (WP3), Material Requirements Planning (WP1).
- "Dashboard" (WP8) and "Manufacturing Settings" (the manufacturing.* settings) links. Workstation, Workstation Type, Operation and Holiday List stay in Master (owner 2026-11-19) unless the owner wants them repeated under Setup.
