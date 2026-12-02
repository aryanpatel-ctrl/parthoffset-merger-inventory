# SPEC-D: MPS, Sales Forecast, MRP report, Bin quantities, stock reservation for production, Manufacturing workspace, planning reports

Part D of the ERPNext Production Planning specification (owner request 2026-12-01).
Source: ERPNext **v16.37.0** at `frappe-bench/apps/erpnext/erpnext` (paths below are relative to that folder unless they start with `frappe/`).
Every scenario ran on `test.localhost` inside one transaction, with `frappe.db.commit` blocked and `frappe.db.rollback()` at the end. A check afterwards found 0 SPEC-D items, 0 MPS, 0 SREs, and Stock Settings unchanged. The scripts are in the session scratchpad `specd/` folder (s1, s1b, s1c, s2, s3, s4, s5, s6).

Legend: **VERIFIED** means a scenario on test.localhost showed it. **CODE-ONLY** means it was read in the code but not run (usually client-side JS or a branch the data could not reach). **BUG** means ERPNext does something that contradicts its own intent. Do not copy the bugs.

---

## 0. Summary for the builder

| Piece | What it is in ERPNext | Maturity |
|---|---|---|
| Sales Forecast (`manufacturing/doctype/sales_forecast`) | A submittable list of item × date × qty. "Generate Demand" makes one row per item per week or month, with qty 1.0; the user types the real numbers. | New in v15/v16 and thin. The status never moves past "Planned" (BUG). |
| Master Production Schedule (`manufacturing/doctype/master_production_schedule`) | NOT submittable. Pulls "actual demand" (Sales Order and Material Request lines) into dated rows with lead time and a start date, and links one Sales Forecast. Its only real output is the **View MRP** button. | Thin, with several BUGs (filters ignored, warehouse lost). |
| Item Lead Time (`stock/doctype/item_lead_time`) | Master of manufacturing time, purchase time, buffer time and capacity per day for each item. Read by MPS and MRP. | Calculated fields are filled by JS only. |
| Material Requirements Planning Report (`manufacturing/report/material_requirements_planning_report`) | Script report: time-phased netting of MPS + forecast + ad-hoc SO demand against stock, open PO/SCO and open WO, BOM explosion, lead-time offset, safety stock, chart and bucket view, and a "Make Purchase / Work Order" action that creates draft POs and WOs. | The real MRP engine. It has BUGs (safety stock added on every row, junk bucket row, the button's return value is never used). |
| Bin (`stock/doctype/bin`) | One row per item × warehouse. Holds actual, planned, requested (indented), ordered, the reserved quantities and projected qty. | Mature. The exact update rules are in section 4. |
| Stock Reservation Entry for WO and PP | Optional (Stock Settings). Reserves raw-material stock against WO or PP rows, moves the reservation into WIP on transfer, and consumes it on manufacture. | Mature. One status BUG. |
| Workspace / sidebar / dashboard | Lists every planning screen (section 6). | — |

---

## 1. Sales Forecast

### 1.1 Fields
(Generated from the doctype JSON. Columns: ro = read_only, aos = allow_on_submit, list = in_list_view.)

**Sales Forecast** — fields in form order (`manufacturing/doctype/sales_forecast/sales_forecast.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | naming_series | Naming Series | Select | SF.YY.-.###### | SF.YY.-.###### | 1 |  |  |  |  |  |  |
| 2 | company | Company | Link | Company |  | 1 |  |  |  |  | 1 |  |
| 3 | posting_date | Posting Date | Date |  | Today |  |  |  |  |  | 1 |  |
| 4 | column_break_xdcy |  | Column Break |  |  |  |  |  |  |  |  |  |
| 5 | from_date | From Date | Date |  | Today | 1 |  |  |  |  |  |  |
| 6 | frequency | Frequency | Select | Weekly\nMonthly | Monthly | 1 |  |  |  |  |  |  |
| 7 | demand_number | Number of Weeks / Months | Int |  | 6 | 1 |  |  |  |  |  |  |
| 8 | section_break_rrrx | Item and Warehouse | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 9 | column_break_klws |  | Column Break |  |  |  |  |  |  |  |  |  |
| 10 | selected_items | Select Items | Table MultiSelect | Sales Forecast Item |  | 1 |  |  |  |  |  |  |
| 11 | column_break_mtqw |  | Column Break |  |  |  |  |  |  |  |  |  |
| 12 | parent_warehouse | Parent Warehouse | Link | Warehouse |  | 1 |  |  |  |  |  | desc: For projected and forecast quantities, the system will consider all child warehouses under the selected parent warehouse. |
| 13 | section_break_cmgo |  | Section Break |  |  |  |  |  |  |  |  |  |
| 14 | generate_demand | Generate Demand | Button |  |  |  |  |  |  |  |  |  |
| 15 | items | Items | Table | Sales Forecast Item |  |  |  |  |  |  |  |  |
| 16 | section_break_kuzf |  | Section Break |  |  |  |  |  |  |  |  |  |
| 17 | amended_from | Amended From | Link | Sales Forecast |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1; search_index=1 |
| 18 | column_break_laqr |  | Column Break |  |  |  |  |  |  |  |  |  |
| 19 | status | Status | Select | Planned\nMPS Generated\nCancelled |  |  | 1 |  |  |  | 1 |  |
| 20 | connections_tab | Connections | Tab Break |  |  |  |  |  |  |  |  |  |

Meta: `{"autoname": "naming_series:", "naming_rule": "By \"Naming Series\" field", "is_submittable": 1, "sort_field": "creation", "sort_order": "DESC", "allow_rename": 1}`

Permissions:

- System Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Sales User: cancel, create, delete, email, export, print, read, report, share, submit, write
- Sales Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Manufacturing User: cancel, create, delete, email, export, print, read, report, share, submit, write
- Manufacturing Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Stock Manager: select

**Sales Forecast Item** — fields in form order (`manufacturing/doctype/sales_forecast_item/sales_forecast_item.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_code | Item Code | Link | Item |  | 1 | 1 |  |  |  | 1 | columns=2 |
| 2 | item_name | Item Name | Data |  |  |  | 1 |  |  |  | 1 | fetch_from=item_code.item_name; columns=2 |
| 3 | uom | UOM | Link | UOM |  |  | 1 |  |  |  | 1 | fetch_from=item_code.sales_uom; columns=2 |
| 4 | delivery_date | Delivery Date | Date |  |  |  | 1 |  |  |  | 1 | columns=2 |
| 5 | demand_qty | Demand Qty | Float |  |  | 1 |  |  |  |  | 1 | columns=3; non_negative=1 |
| 6 | warehouse | Warehouse | Link | Warehouse |  |  | 1 |  |  |  | 1 | columns=2 |

Meta: `{"istable": 1, "sort_field": "creation", "sort_order": "DESC", "allow_rename": 1, "editable_grid": 1}`

Layout: no tab at the top. The main fields come first, then section "Item and Warehouse" (collapsible) with the Select Items multiselect and Parent Warehouse, then an untitled section with the **Generate Demand** button and the Items grid, then an untitled section with amended_from and Status. A **Connections** tab at the end holds the dashboard.

Notes:
- `selected_items` and `items` both use the child doctype **Sales Forecast Item**. In the multiselect only `item_code` matters. So `item_code` is `reqd` + `read_only` on the child: rows come only from Generate Demand, but demand_qty can be edited.
- `status` has no default in the JSON. Frappe gives a Select field its first option, so a new document has **status = "Planned"** (VERIFIED: `frappe.new_doc` showed `status: 'Planned'`).
- Defaults VERIFIED on `new_doc`: naming_series `SF.YY.-.######`, posting_date = today, from_date = today, frequency Monthly, demand_number 6.
- Naming VERIFIED: `SF26-000030` (series `SF.YY.-.######`: "SF" + 2-digit year + "-" + 6 digits).

### 1.2 Naming, docstatus, permissions, list, connections
- Naming: naming series `SF.YY.-.######` (field naming_series, only option). Submittable (draft 0, submitted 1, cancelled 2). allow_rename 1. Sort: creation DESC.
- Permissions (JSON): System Manager, Sales User, Sales Manager, Manufacturing User and Manufacturing Manager have create, read, write, delete, submit, cancel, email, export, print, report and share. Stock Manager has **select** only.
- List view (`sales_forecast_list.js`): `add_fields: ["status"]`. Indicators: status "Planned" shows orange "Planned" (filter `status,=,Planned`); "MPS Generated" shows green "MPS Generated". Frappe's own rule runs first for a submittable doctype: docstatus 0 shows red **Draft** and docstatus 2 shows red **Cancelled** (`frappe/public/js/frappe/model/indicator.js:71-79`). "MPS Generated" is never set by any code, so in practice the list shows Draft, Planned or Cancelled only.
- Connections (`sales_forecast_dashboard.py`): fieldname `sales_forecast`, one group "MPS" listing **Master Production Schedule**.

### 1.3 Client behaviour (`sales_forecast.js`)
| Event | What it does |
|---|---|
| refresh | Runs set_query_filters, then set_custom_buttons, then sets `items` to cannot_add_rows (the user cannot add rows to the Items grid; rows can still be deleted). |
| set_query_filters | `parent_warehouse`: filter `is_group = 1` and `company = doc.company`, so **only group warehouses** of the company. `items.item_code`: `disabled = 0` and `is_stock_item = 1` (the grid field is read_only, so this hardly matters). No query is set on the `selected_items` multiselect, so any Item can be picked. |
| generate_demand (button field) | `frm.call("generate_demand", doc)` with `freeze: true` (no freeze message), then `frm.reload_doc()`. |
| set_custom_buttons | If `docstatus === 1 && status === "Planned"`: a primary button **Create MPS** that calls `frappe.model.open_mapped_doc` with method `erpnext.manufacturing.doctype.sales_forecast.sales_forecast.create_mps` and opens an unsaved MPS form. The status never leaves "Planned", so the button stays after an MPS is made and more MPS can be created (VERIFIED). |

### 1.4 Server behaviour (`sales_forecast.py`)
- No validate, on_submit or on_cancel methods. Submit and cancel only change docstatus.
- `on_discard()` (line 35): `db_set("status", "Cancelled")`. This runs only when a **draft** is discarded (Frappe v16 "Discard", `frappe/model/document.py:1359`). **BUG:** cancelling a submitted forecast leaves status = "Planned" (VERIFIED: after cancel, status 'Planned' with docstatus 2). The list still shows "Cancelled" because Frappe overrides it for docstatus 2.
- Whitelisted doc method `generate_demand()` (line 64): `self.set("items", [])`, then `generate_manual_demand()`.
- `generate_manual_demand()` (line 38). Pseudocode:
  ```
  for row in selected_items:
      details = Item[row.item_code] -> item_name, stock_uom as uom
      for index in 0 .. demand_number-1:
          delivery_date = from_date + (index+1) months   if frequency == "Monthly"
                        = from_date + (index+1) weeks    otherwise ("Weekly")
          append items: item_code, delivery_date, item_name, uom = stock_uom, demand_qty = 1.0
  ```
  - The first bucket is **one period after** from_date, not from_date itself (VERIFIED: from 2026-12-01 Monthly ×3 gave 2027-01-01, 2027-02-01, 2027-03-01; Weekly ×2 gave 2026-12-08, 2026-12-15).
  - `warehouse` on the rows is **never filled** (VERIFIED: None). parent_warehouse stays on the header only.
  - `uom` is set to **stock_uom** here, although the child JSON says `fetch_from: item_code.sales_uom`.
  - demand_qty is always 1.0. The real forecast is typed by hand. Nothing links this to the Exponential Smoothing Forecasting report (section 7.4).
  - The method does **not** save. `run_doc_method` (`frappe/handler.py:273-320`) runs on the copy the form sent and returns the changed doc. The client syncs it, then the JS callback calls `frm.reload_doc()`. For a doc that is already saved, `reload_doc` (`frappe/public/js/frappe/form/form.js:1452`) drops the local copy and re-reads the database, so **the generated rows are thrown away**. For a new, unsaved doc, `reload_doc` does nothing, so the rows stay. **Likely BUG (CODE-ONLY)**: Generate Demand works only before the first save. Our version should save the rows, or not reload.
- Whitelisted function `create_mps(source_name, target_doc=None)` (line 70): `get_mapped_doc` Sales Forecast → Master Production Schedule with validation `docstatus = 1`, field_map `name → sales_forecast` and `from_date → from_date`. Postprocess sets `naming_series = "MPS.YY.-.######"`. Same-named fields are copied too: **company, posting_date, parent_warehouse** (VERIFIED). `selected_items` is **not** copied to `select_items` because the names differ (VERIFIED: select_items empty). Forecast rows are **not** copied into MPS items. The MPS only keeps the link, and the MRP report reads the forecast rows itself.
  - Message on a draft forecast (VERIFIED): `Cannot map because following condition fails: docstatus=1`.
- Validations that come from the JSON (VERIFIED):
  - Saving without Select Items gives `MandatoryError ... selected_items`.
  - A negative demand gives `Sales Forecast Item Row #1: Value cannot be negative for Demand Qty` (non_negative).
  - A forecast with 0 item rows can still be submitted (VERIFIED). The items table is not mandatory.

### 1.5 Statuses
| Status | When |
|---|---|
| Planned | Default for every new doc (first Select option); stays through submit and cancel. |
| MPS Generated | **Never set** by any code in v16.37 (grep of the whole app). Dead option. |
| Cancelled | Only on draft **Discard** (`on_discard`). Not on cancel. |

---

## 2. Master Production Schedule (MPS)

### 2.1 Fields

**Master Production Schedule** — fields in form order (`manufacturing/doctype/master_production_schedule/master_production_schedule.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | mps_tab | Planning | Tab Break |  |  |  |  |  |  |  |  |  |
| 2 | naming_series | Naming Series | Select | MPS.YY.-.###### | MPS.YY.-.###### | 1 |  |  |  |  |  |  |
| 3 | company | Company | Link | Company |  | 1 |  |  |  |  | 1 |  |
| 4 | column_break_xdcy |  | Column Break |  |  |  |  |  |  |  |  |  |
| 5 | posting_date | Posting Date | Date |  | Today | 1 |  |  |  |  |  |  |
| 6 | from_date | From Date | Date |  |  | 1 |  |  |  |  |  |  |
| 7 | to_date | To Date | Date |  |  |  |  |  |  |  |  |  |
| 8 | section_break_rrrx |  | Section Break |  |  |  |  |  |  |  |  |  |
| 9 | column_break_klws |  | Column Break |  |  |  |  |  |  |  |  |  |
| 10 | select_items | Select Items | Table MultiSelect | Master Production Schedule Item |  |  |  |  |  |  |  |  |
| 11 | column_break_mtqw |  | Column Break |  |  |  |  |  |  |  |  |  |
| 12 | parent_warehouse | Parent Warehouse | Link | Warehouse |  |  |  |  |  |  |  | desc: For projected and forecast quantities, the system will consider all child warehouses under the selected parent warehouse. |
| 13 | sales_orders_and_material_requests_tab | Demand | Tab Break |  |  |  |  |  |  |  |  |  |
| 14 | open_orders_section | Open Orders | Section Break |  |  |  |  |  |  |  |  |  |
| 15 | get_sales_orders | Get Sales Orders | Button |  |  |  |  |  |  |  |  |  |
| 16 | sales_orders | Sales Orders | Table | Production Plan Sales Order |  |  |  |  |  |  |  |  |
| 17 | get_material_requests | Get Material Requests | Button |  |  |  |  |  |  |  |  |  |
| 18 | material_requests | Material Requests | Table | Production Plan Material Request |  |  |  |  |  |  |  |  |
| 19 | section_break_xtby |  | Section Break |  |  |  |  |  |  |  |  |  |
| 20 | column_break_yhkr |  | Column Break |  |  |  |  |  |  |  |  |  |
| 21 | get_actual_demand | Get Actual Demand | Button |  |  |  |  |  |  |  |  |  |
| 22 | column_break_vvys |  | Column Break |  |  |  |  |  |  |  |  |  |
| 23 | section_break_cmgo | Actual Demand | Section Break |  |  |  |  |  |  |  |  |  |
| 24 | items | Items | Table | Master Production Schedule Item |  |  |  |  |  |  |  |  |
| 25 | forecast_demand_section | Forecast Demand | Section Break |  |  |  |  |  |  |  |  |  |
| 26 | sales_forecast | Sales Forecast | Link | Sales Forecast |  |  |  |  |  |  |  |  |
| 27 | amended_from | Amended From | Link | Master Production Schedule |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1; search_index=1 |

Meta: `{"autoname": "naming_series:", "naming_rule": "By \"Naming Series\" field", "sort_field": "creation", "sort_order": "DESC", "allow_rename": 1}`

Permissions:

- System Manager: create, delete, email, export, print, read, report, share, write
- Manufacturing User: create, delete, email, export, print, read, report, share, write
- Manufacturing Manager: create, delete, email, export, print, read, report, share, write
- Stock User: create, delete, email, export, print, read, report, share, write
- Stock Manager: create, delete, email, export, print, read, report, share, write

**Master Production Schedule Item** — fields in form order (`manufacturing/doctype/master_production_schedule_item/master_production_schedule_item.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_code | Item Code | Link | Item |  |  | 1 |  |  |  | 1 | columns=2 |
| 2 | delivery_date | Delivery Date | Date |  |  |  | 1 |  |  |  | 1 | columns=2 |
| 3 | cumulative_lead_time | Lead Time | Int |  |  |  | 1 |  |  |  | 1 | columns=2 |
| 4 | order_release_date | Start Date | Date |  |  |  |  |  |  |  | 1 | columns=2 |
| 5 | planned_qty | Planned Qty | Float |  |  |  |  |  |  |  | 1 | columns=2 |
| 6 | warehouse | Warehouse | Link | Warehouse |  |  | 1 |  |  |  |  | columns=2 |
| 7 | item_name | Item Name | Data |  |  |  | 1 |  |  |  |  |  |
| 8 | bom_no | BOM No | Link | BOM |  |  |  |  |  |  | 1 |  |
| 9 | uom | UOM | Link | UOM |  |  |  |  |  |  |  |  |

Meta: `{"istable": 1, "sort_field": "creation", "sort_order": "DESC", "allow_rename": 1, "editable_grid": 1}`

Shared child tables reused from Production Plan:

**Production Plan Sales Order** — fields in form order (`manufacturing/doctype/production_plan_sales_order/production_plan_sales_order.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | sales_order | Sales Order | Link | Sales Order |  | 1 |  |  |  |  | 1 |  |
| 2 | sales_order_date | Sales Order Date | Date |  |  |  | 1 |  |  |  | 1 |  |
| 3 | col_break1 |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | customer | Customer | Link | Customer |  |  | 1 |  |  |  | 1 |  |
| 5 | grand_total | Grand Total | Currency |  |  |  | 1 |  |  |  | 1 |  |
| 6 | status | Status | Data |  |  |  |  |  |  |  | 1 |  |

Meta: `{"autoname": "hash", "naming_rule": "Random", "istable": 1, "sort_field": "creation", "sort_order": "ASC", "editable_grid": 1}`

**Production Plan Material Request** — fields in form order (`manufacturing/doctype/production_plan_material_request/production_plan_material_request.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | material_request | Material Request | Link | Material Request |  | 1 |  |  |  |  | 1 |  |
| 2 | col_break1 |  | Column Break |  |  |  |  |  |  |  |  |  |
| 3 | material_request_date | Material Request Date | Date |  |  |  | 1 |  |  |  | 1 | fetch_from=material_request.transaction_date |

Meta: `{"autoname": "hash", "naming_rule": "Random", "istable": 1, "sort_field": "creation", "sort_order": "ASC", "editable_grid": 1}`

Layout:
- **Tab "Planning"**: Naming Series, Company | Posting Date, From Date, To Date. Then a section with the Select Items multiselect | Parent Warehouse.
- **Tab "Demand"**: section "Open Orders" holds the **Get Sales Orders** button, the Sales Orders grid, the **Get Material Requests** button and the Material Requests grid. Below it, a section with the **Get Actual Demand** button. Section "Actual Demand" holds the Items grid. Section "Forecast Demand" holds the Sales Forecast link and amended_from.

Notes:
- MPS is **not submittable** (`is_submittable` is missing from the JSON), yet it has `amended_from` and an `on_submit` method. Both are dead in the UI. A programmatic `doc.submit()` DID set docstatus 1 (VERIFIED). `on_submit` then enqueues `make_mrp`, a method that does not exist (BUG/dead code, section 2.4).
- The child `Master Production Schedule Item` is used twice: as the `select_items` multiselect (only item_code matters) and as the `items` grid. `item_code`, `delivery_date`, `cumulative_lead_time`, `warehouse` and `item_name` are read-only. `order_release_date` (label "Start Date"), `planned_qty`, `bom_no` and `uom` can be edited.
- Naming VERIFIED: `MPS26-000001`. The name is given **before** validate, so even a failing validate message shows the new name.
- Permissions: System Manager, Manufacturing User, Manufacturing Manager, Stock User and Stock Manager each have create, read, write, delete, email, export, print, report and share (no submit, because the doctype is not submittable).
- No `*_list.js` and no `*_dashboard.py`. The list is the plain Frappe list (no indicator). Connections: Work Order and Purchase Order each have a read-only Link field `mps` (label "MPS"), filled by the MRP report's make_order. There is no dashboard file, so they are **not** shown as connections on the MPS form.

### 2.2 Client behaviour (`master_production_schedule.js`)
| Event / button | Behaviour |
|---|---|
| setup | `set_indicator_formatter("item_code")` on the Items grid: a row shows **orange** if `order_release_date < today`, **blue** if after today, **green** if equal to today. |
| refresh | Runs set_query_filters. Sets `items`, `material_requests` and `sales_orders` to cannot_add_rows. Hides the Items grid "Duplicate rows" action (`[data-action='duplicate_rows']`). Runs set_custom_buttons. |
| set_query_filters | `parent_warehouse`: `is_group = 1` and `company = doc.company` (group warehouses only). `sales_forecast`: `company = doc.company`. Nothing filters the forecast's docstatus, so draft or cancelled forecasts can be picked. |
| **View MRP** (custom button, shown when the doc is not new) | If there are no items and no sales_forecast it throws `Please set actual demand or sales forecast to generate Material Requirements Planning Report.`. Otherwise it routes to query-report "Material Requirements Planning Report" with `{company, from_date, to_date, mps: name, warehouse: parent_warehouse, sales_forecast}`. The report has no `sales_forecast` filter, so that key is ignored. CODE-ONLY (JS). |
| get_sales_orders (button field "Get Sales Orders") | Opens Dialog **"Get Sales Orders"** (size large, primary "Get Sales Orders"). Fields: Section "Filters for Sales Orders"; `customer` Link Customer; Section; `from_date` Date, `to_date` Date; Column Break; `delivery_from_date` Date (default = doc.from_date); `delivery_to_date` Date. On primary it hides the dialog and calls doc method `fetch_sales_orders(**data)` with freeze message "Fetching Sales Orders...", then reload_doc. |
| get_material_requests (button "Get Material Requests") | Opens Dialog **"Get Material Requests"** (large, primary "Get Material Requests"). Fields: Section "Filters for Material Requests"; `material_request_type` Select, label "Purpose", options `\nPurchase\nManufacture`, default "Manufacture"; Column Break; `from_date`, `to_date`. It calls `fetch_materials_requests(**data)` with freeze message "Fetching Material Requests...", then reload. |
| get_actual_demand (button "Get Actual Demand") | Calls doc method `get_actual_demand` with freeze message "Generating Master Production Schedule...", then reload_doc. |

### 2.3 Server behaviour (`master_production_schedule.py`)
**validate** (line 65), in this order:
1. `set_to_date()` (line 84): `to_date = None`. For each items row: `to_date = max(to_date, row.delivery_date)`. Then for each delivery_date from `get_sales_forecast_data()` (line 95: Sales Forecast Item rows of the linked forecast, restricted to `select_items` codes when given, ordered by delivery_date): `to_date = max(...)`. **So the user-typed To Date is always overwritten.** With no items and no forecast it becomes NULL (VERIFIED: To Date T+20 typed, saved as None).
2. `validate_company()` (line 69): if sales_forecast is set and its company differs, it throws (VERIFIED text): `The Company {0} of Sales Forecast {1} does not match with the Company {2} of Master Production Schedule {3}.` (all four values bold).

**Whitelisted doc methods**
- `fetch_sales_orders(**data)` (line 371). It clears `sales_orders`, then queries Sales Order where `docstatus = 1 and status not in (Closed, Completed)`, ordered by delivery_date. Optional filters: customer =; transaction_date ≥ from_date; transaction_date ≤ to_date; delivery_date ≥ delivery_from_date; **`delivery_date <= kwargs.get("to_delivery_date")`** when delivery_to_date is given. If `select_items` is set it joins Sales Order Item with `item_code in select_items`. It appends sales_order, sales_order_date = transaction_date, delivery_date, customer, status and grand_total (the child has no `delivery_date` field, so that key is dropped). If the doc is not new it saves. Nothing is shown when no SO is found.
  - **BUG (VERIFIED):** the code reads `to_delivery_date` instead of `delivery_to_date`. Any Delivery To Date gives `delivery_date <= NULL`, so **zero orders** are returned. With customer only, 3 SOs were returned. Also, when select_items is set, the join returns **one row per matching SO line**, which can duplicate an SO.
- `fetch_materials_requests(**data)` (line 315). It clears `material_requests`, then queries Material Request where `docstatus = 1 and status not in (Closed, Completed)`, ordered by schedule_date. Filters: material_request_type =; transaction_date ≥ from_date; transaction_date ≤ to_date (dialog values); and the header's `schedule_date >= self.from_date` and `schedule_date <= self.to_date`. If nothing matches, an alert: `No open Material Requests found for the given criteria.` (VERIFIED). Otherwise it appends material_request and material_request_date, and saves if not new.
- `get_actual_demand()` (line 48):
  ```
  items = []
  data = get_sales_orders_data() + get_material_requests_data()
  item_wise = group by (item_code, delivery_date): qty summed; stock_uom = first row's; order_release_date = delivery_date
  if empty: return []
  update_item_details: bom_no = Item.default_bom, item_name, cumulative_lead_time = get_cumulative_lead_time(item, default_bom)
  add_mps_data: sort keys by delivery_date; for each:
      cumulative_lead_time = ceil(cumulative_lead_time)
      order_release_date = delivery_date - cumulative_lead_time days
      planned_qty = qty; uom = stock_uom
      warehouse = row.warehouse or parent_warehouse    # row.warehouse is never set, so always parent_warehouse
      append to items
  if not new: save()       # save runs validate, so to_date is set to the latest delivery date
  ```
  - `get_sales_orders_data()` (line 204) = `get_items_from_sales_orders(ignore=SO items that have a delivery schedule)` + `get_sales_order_schedules()`.
  - `get_items_from_sales_orders()` (line 216): Sales Order **Item** rows where `docstatus = 1`, delivery_date ≥ from_date, delivery_date ≤ to_date (to_date is the value from the last save), and parent in the selected sales_orders **if any are selected**. Qty = **stock_qty (full ordered qty, not pending)**. Field `sales_order` is actually the SO Item name.
    - **BUG (VERIFIED):** with **no** Sales Orders selected, it takes every submitted SO line in the date range, from **every customer and every item**. `select_items` is ignored here, and so is SO status: a Closed SO was still counted. Delivered qty is never subtracted. VERIFIED: 81 rows including items `UIJ-FC-2W-SIL-16` and `PO-DEMO Carton` while select_items held only SPEC-D FG.
  - `get_sales_order_schedules()` (line 250): **Delivery Schedule Item** rows (item_code, warehouse, stock_uom, delivery_date, sales_order, sales_order_item, stock_qty) for the selected SOs, delivery_date ≥ from_date. No docstatus filter and no to_date filter.
  - `get_material_requests_data()` (line 173): only when material_requests are selected. Material Request Item rows of those MRs: qty = stock_qty and delivery_date = schedule_date, with from_date and to_date applied. No pending-qty logic: ordered and received qty are not subtracted.
  - `get_cumulative_lead_time(item, bom)` (line 148), recursive:
    ```
    t = get_item_lead_time(item)          # Item Lead Time: mfg_mins/1440 + purchase_time + buffer_time (0 if no record)
    for each BOM Item of bom (docstatus 1):
        if row.bom_no: t += get_cumulative_lead_time(row.item_code, row.bom_no)
        else:          t += get_item_lead_time(row.item_code)
    return t
    ```
    The lead times of **all** components are **summed**, not the longest path (questionable design). The finished good's own time ignores qty. VERIFIED: FG (60 min, buffer 1) + RM (purchase 5, buffer 1) = 0.0417+1+6 = 7.04, ceil **8**. Start Date = delivery 2026-12-11 − 8 = 2026-12-03. With FG mfg time 0 the result is 7.
  - **BUG (VERIFIED):** the MPS row warehouse is always `parent_warehouse` (the SO line warehouse "Finished Goods - MTC" became "All Warehouses - MTC").
- `on_submit()` (line 441) runs `enqueue_mrp_creation()`. That enqueues `make_mrp` on the queue "long" with timeout 1800 and shows the alert `MRP Log documents are being created in the background.`. **Dead code:** the doctype is not submittable and `make_mrp` does not exist anywhere. Do not copy it.

**Module functions**
- `get_item_lead_time(item_code)` (line 453): `(manufacturing_time_in_mins/1440) + purchase_time + buffer_time` from Item Lead Time, else 0.
- Whitelisted `get_mps_details(mps)` (line 474): returns name, from_date, to_date, company and posting_date. The MRP report's MPS filter uses it.

### 2.4 Statuses
MPS has no status field and no docstatus life cycle in the UI (it is always draft). It is a working sheet.

---

## 3. Item Lead Time (master read by MPS and MRP)

**Item Lead Time** — fields in form order (`stock/doctype/item_lead_time/item_lead_time.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | manufacturing_time_tab | Manufacturing Time | Tab Break |  |  |  |  |  |  |  |  |  |
| 2 | item_code | Item Code | Link | Item |  |  |  |  |  |  |  | unique=1 |
| 3 | column_break_qwyo |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | manufacturing_section | Workstation | Section Break |  |  |  |  |  |  |  |  |  |
| 5 | shift_time_in_hours | Shift Time (In Hours) | Int |  |  |  |  |  |  |  |  | desc: Per Day |
| 6 | no_of_workstations | No of Workstations | Int |  |  |  |  |  |  |  |  | desc: Similar types of workstations where the same operations run in parallel. |
| 7 | column_break_cdqv |  | Column Break |  |  |  |  |  |  |  |  |  |
| 8 | no_of_shift | No of Shift | Int |  | 1 |  |  |  |  |  |  |  |
| 9 | total_workstation_time | Total Workstation Time (In Hours) | Int |  |  |  |  |  |  |  |  | desc: Per Day\nShift Time (In Hours) * No of Workstations * No of Shift |
| 10 | section_break_wuqi | Manufacturing | Section Break |  |  |  |  |  |  |  |  |  |
| 11 | column_break_yilv |  | Column Break |  |  |  |  |  |  |  |  |  |
| 12 | manufacturing_time_in_mins | Manufacturing Time | Int |  |  |  |  |  |  |  |  | desc: Per Unit Time in Mins |
| 13 | no_of_units_produced | No of Units Produced | Int |  |  |  |  |  |  |  |  | desc: (Total Workstation Time / Manufacturing Time) * 60 |
| 14 | column_break_bbsv |  | Column Break |  |  |  |  |  |  |  |  |  |
| 15 | daily_yield | Daily Yield (%) | Percent |  | 90 |  |  |  |  |  |  | desc: (Good Units Produced / Total Units Produced) × 100 |
| 16 | capacity_per_day | Capacity | Int |  |  |  |  |  |  |  | 1 | desc: (Daily Yield * No of Units Produced) / 100 |
| 17 | purchase_lead_time_tab | Purchase Time | Tab Break |  |  |  |  |  |  |  |  |  |
| 18 | section_break_fwyn | Purchase | Section Break |  |  |  |  |  |  |  |  |  |
| 19 | purchase_and_other_column |  | Column Break |  |  |  |  |  |  |  |  |  |
| 20 | purchase_time | Purchase Time | Int |  |  |  |  |  |  |  | 1 | desc: In Days |
| 21 | column_break_lsfp |  | Column Break |  |  |  |  |  |  |  |  |  |
| 22 | buffer_time | Buffer Time | Int |  |  |  |  |  |  |  | 1 | desc: In Days |
| 23 | item_details_tab | Item Details | Tab Break |  |  |  |  |  |  |  |  |  |
| 24 | item_name | Item Name | Data |  |  |  | 1 |  |  |  |  | fetch_from=item_code.item_name |
| 25 | stock_uom | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  | fetch_from=item_code.stock_uom |

Meta: `{"autoname": "field:item_code", "naming_rule": "By fieldname", "sort_field": "creation", "sort_order": "DESC", "allow_rename": 1}`

Permissions:

- System Manager: create, delete, email, export, print, read, report, share, write

- Naming: `field:item_code` (one record per item, unique). Tabs: "Manufacturing Time", "Purchase Time", "Item Details". Only **System Manager** has rights (JSON).
- JS (`item_lead_time.js`) only: total_workstation_time = shift_time_in_hours × no_of_workstations × no_of_shift; no_of_units_produced = (total_workstation_time / manufacturing_time_in_mins) × 60; capacity_per_day = ceil(daily_yield × no_of_units_produced / 100). It recalculates on change of each input and on validate. **The server does not compute them**: an insert through the API keeps whatever was sent (VERIFIED: capacity_per_day 40 stored as given, daily_yield defaulted to 90).
- The item dashboard shows group "Lead Time": [Item Lead Time] (`stock/doctype/item/item_dashboard.py:35`).
- Used by:
  - MPS `get_item_lead_time`: mins/1440 + purchase + buffer.
  - MRP `get_item_lead_time(item, type, qty)`: a "Manufacture" item gets mins × qty / 1440 + buffer; a "Purchase" item gets purchase_time + buffer.
  - MRP `get_item_capacity`: capacity_per_day × 1, 7 or 30.

---

## 4. Material Requirements Planning Report (the MRP engine)

`manufacturing/report/material_requirements_planning_report/` — Script Report. ref_doctype **Master Production Schedule**. Roles: System Manager, Manufacturing Manager, Manufacturing User, Purchase Manager, Purchase User, Stock User, Stock Manager. Not a prepared report, and no total row. In the workspace it is a link labelled "Material Requirements Planning". In the sidebar it is reached only from the MPS **View MRP** button (there is no sidebar link).

### 4.1 Filters (`.js`)
| # | fieldname | label | type | options | default | reqd | depends_on / behaviour |
|---|---|---|---|---|---|---|---|
| 1 | company | Company | Link | Company | user default Company | 1 | |
| 2 | from_date | From Date | Date | | today + 7 days | 1 | |
| 3 | to_date | To Date | Date | | today + 3 months | 1 | |
| 4 | item_code | Item Code | Link | Item | | | get_query `is_stock_item = 1` |
| 5 | warehouse | Warehouse | Link | Warehouse | user default Warehouse | 1 | |
| 6 | mps | MPS | Link | Master Production Schedule | | **1** | on_change: calls `get_mps_details(mps)` and sets from_date and to_date to the MPS dates |
| 7 | type_of_material | Type of Material | Select | `""`, Finished Goods, Raw Materials, All | All | | |
| 8 | add_safety_stock | Add Safety Stock | Check | | 1 | | |
| 9 | show_in_bucket_view | Show in Bucket View | Check | | 0 | | |
| 10 | bucket_view | View Data Based on | Select | Delivery Date, Release Date | Delivery Date | | depends_on show_in_bucket_view == 1 |
| 11 | bucket_size | Bucket Size | Select | Daily, Weekly, Monthly | Monthly | | depends_on show_in_bucket_view == 1 |

- formatter: a Float column shows "" when the row has no item_code (blank spacer rows). The release-date red-highlight code is commented out.
- `get_datatable_options`: `checkboxColumn: true`, so rows can be ticked.
- onload adds the inner button **"Make Purchase / Work Order"**:
  - If no row is ticked it throws `Please select a row to create a Reposting Entry` (**BUG**: the message was copied from another report).
  - If Show in Bucket View is on it throws `Please uncheck 'Show in Bucket View' to create Orders`.
  - Otherwise `frappe.prompt` asks for `use_default_warehouse` (Check "Use Default Warehouse", default 1) and `warehouse` (Link Warehouse; depends_on and mandatory_depends_on `!doc.use_default_warehouse`). Then it calls `make_order(selected_rows, company, warehouse (or null), mps)` with freeze. The callback is `if (r.message) frappe.set_route("List", r.message)`. **BUG (VERIFIED):** make_order returns None, so it never routes anywhere. The user sees only the alerts.

### 4.2 Columns
**Detailed view** (default):
| fieldname | label | type | how computed |
|---|---|---|---|
| item_code | Item Code | Link Item (150) | MPS row, forecast row, ad-hoc SO row, or BOM component |
| item_name | Item Name | Data | For forecast and ad-hoc rows it is **set to item_code** (BUG, VERIFIED: item_name = code) |
| type_of_material | Type | Data (100) | `"Purchase" if Item.is_purchase_item and no BOM else "Manufacture"` (`get_type_of_material`, line 1204) |
| warehouse | Warehouse | Link (hidden) | MPS rows: none. Forecast rows and RM rows: the filter warehouse. Ad-hoc: SO line warehouse |
| demand_qty | Demand Qty | Float | top-level rows: max(MPS planned_qty, sales_forecast_qty) |
| adhoc_qty | Ad-hoc Qty | Float | open SO qty not in the MPS (see algorithm) |
| planned_qty | Planned Qty | Float | top: max(MPS planned, forecast) + adhoc. RM: component stock_qty × parent's **net** required_qty |
| in_hand_qty | On Hand | Float (90) | stock taken from Bin (actual − reserved_stock), used up in date order |
| po_ordered_qty | Planned Purchase Order | Float | open PO / Subcontracting Order qty taken |
| wo_ordered_qty | Planned Work Order | Float | open WO qty taken |
| safety_stock | Safety Stock | Float | Item.safety_stock |
| required_qty | Required Qty | Float | net requirement (see algorithm) |
| min_order_qty | Min Order Qty | Float | Item.min_order_qty |
| delivery_date | Delivery Date | Date | need date (an RM row's need date = its parent's release date) |
| lead_time | Lead Time | Int | days, ceil |
| release_date | Release Date | Date | delivery_date − lead_time |
| bom_no | BOM No | Link BOM (150) | Item.default_bom, or the BOM Item's bom_no |

Hidden data keys on each row (they reach make_order): indent, is_adhoc, sales_forecast_qty, parent_bom, default_warehouse, default_supplier, purchase_uom, uom, capacity.

**Bucket view** (`show_in_bucket_view`): Item Code, Item Name, **"Capacity (<bucket_size>)"** (Int), then one Float column per bucket. The fieldname is the bucket's from_date, and the label is "MMM YYYY" (Monthly), "dd MMM - dd MMM" (Weekly) or "dd MMM" of the day (Daily).

### 4.3 Algorithm (pseudocode with file:line)
```
execute(filters)                                                      # :25
  generate_mrp():                                                     # :37
    dates     = get_dates()            # buckets from from_date to to_date      :1105
    mps_data  = get_mps_data()                                                   # :833
        MPS ⋈ MPS Item(parentfield='items')
        WHERE MPS.from_date >= f.from_date AND MPS.to_date <= f.to_date
          AND MPS.parent_warehouse = f.warehouse   (EQUALITY, not descendants)
          AND MPS.name = f.mps AND item_code = f.item_code (if set)
        ORDER BY delivery_date
    items     = distinct item_codes of mps_data + every item_code in the MPS's Sales Forecast rows   # :875
    update_sales_forecast_data():                                                # :202
        rows = Sales Forecast Item (parent SF docstatus 1, = MPS.sales_forecast,
               delivery_date within [from,to], SF.parent_warehouse IN (f.warehouse + its descendants), item filter)
        rows = convert_to_daily_bucket_data(rows)                               # :1266
              Monthly row -> one row per calendar day of the month that holds delivery_date, qty/number_of_days
              Weekly row  -> 7 rows from delivery_date, qty/7
        for each daily row: if an mps_data row has the same item and the same date -> sales_forecast_qty += qty
                            else append {item, item_name=item_code, delivery_date, sales_forecast_qty=qty, warehouse=f.warehouse}
    item_rm_details = get_raw_materials_data(items)                             # :900
        per item: Item.default_bom, safety_stock, min_order_qty, purchase_uom, is_purchase_item
                  + get_item_details (Item Default for company: default_warehouse, default_supplier;
                    supplier falls back to the Item Group's Item Default)               # :1209
        if a BOM exists: raw_materials = get_raw_materials(bom, indent 0)  (recursive over BOM Item.bom_no;
                    rows: item_code, stock_qty, parent BOM qty, uom, plus item details)      # :929
        fg_items = top items; rm_items = every component
    _bin_details = Sum over Bin (actual_qty, reserved_stock, indented, reserved_*, projected)
                   per item over f.warehouse (or its descendants if it is a group)           # :124
        (update_mps_data_with_bin_details changes reserved_qty and projected_qty for MPS SOs. Those values are never used later: dead.)
    add_non_planned_orders(items):                                               # :58
        open SO lines (SO docstatus 1, status not in Closed/Completed/Stopped), item in items (no item filter if items is empty),
        SO line warehouse in f.warehouse (or descendants), SO NOT in the MPS's Sales Orders table,
        SO.transaction_date between from and to  (ORDER date, not delivery date)
        qty = (qty − delivered_qty) × conversion_factor ; delivery_date = SO **header** delivery_date
        append {item, item_name=item_code, delivery_date, adhoc_qty, warehouse, is_adhoc=1}
    _wo_details = open WOs (docstatus 1, status not in Stopped/Closed/Completed) for fg+rm items,
                  fg_warehouse in f.warehouse(+desc); qty = qty − produced_qty; key (item, planned_end_date)  # :589
    _po_details = open PO lines (PO status not in Stopped/Closed/Completed/Received), qty = (qty − received)×cf,
                  key (item, schedule_date), warehouse filter; + Subcontracting Order lines (qty − received)   # :626, :766
    _so_details = only if rm_items exist: open SO lines + Packed Items of **raw-material items** (components that
                  are also sold), key (item, line delivery_date)                                       # :677
    data = get_detailed_view_data()                                              # :432
        sort mps_data by delivery_date
        for each top row:
            bom_no = item's default BOM; sales_forecast_qty defaults to 0
            demand_qty = planned_qty = max(MPS planned_qty, sales_forecast_qty)
            if is_adhoc: planned_qty += adhoc_qty
            copy min_order_qty, purchase_uom, safety_stock, default_supplier from item details
            update_required_qty(row)                                             # :575
            insert a blank {} row before every top row except the first
            capacity = get_item_capacity(item, bucket_size) if a BOM exists else 0    # :1310
            type_of_material = get_type_of_material(...)
            set_lead_time(row, raw_materials)                                    # :474
            append row
            if a BOM exists: update_rm_details(raw_materials, row.release_date, row.required_qty, bom, data)   # :797
                for each component:
                    row = {item, item_name, default_warehouse, default_supplier,
                           planned_qty = component.stock_qty × parent.required_qty,   # uses the parent's NET required qty
                           delivery_date = parent.release_date, indent+1, parent_bom, bom_no, warehouse=f.warehouse,
                           min_order_qty, purchase_uom, safety_stock}
                    capacity, type, update_required_qty(row), set_lead_time(row, its raw_materials), append
                    recurse into sub-components with this row's release_date and required_qty
        filter_based_on_type_of_material: "Finished Goods" keeps type "Manufacture" rows, "Raw Materials" keeps "Purchase" rows,
            and sets indent = 0 (flat). "All" or "" returns everything.  (:242)  An empty "" option is treated
            like "All" only by accident (mapper None, so nothing matches and **no rows are returned**; CODE-ONLY).
        chart = get_chart_data(data)
        if show_in_bucket_view: data = get_bucket_view_data(data)

update_required_qty(row):                                                       # :575
    required_qty = planned_qty ; in_hand_qty = 0
    add_non_planned_so(row): if _so_details has (item, delivery_date) exactly -> adhoc_qty = qty, planned_qty += qty,
                             required_qty is NOT raised (it was already copied, so this adds only to the display); key consumed   # :507
    add_bin_details(row): current = Bin.actual_qty − Bin.reserved_stock (summed over warehouses)                         # :513
        if current > 0: take min(required, current) as in_hand_qty; reduce required; reduce the remaining Bin actual
    add_po_details(row): if required > 0: for each PO bucket (same item, schedule_date <= row.delivery_date) in dict order:   # :526
        take min(required, bucket qty) -> po_ordered_qty (OVERWRITTEN, not summed, when several buckets are used); reduce bucket
    add_wo_details(row): the same over WO buckets (planned_end_date <= delivery_date) -> wo_ordered_qty                     # :550
    add_safety_stock(row): if f.add_safety_stock: required_qty += Item.safety_stock                                         # :585

set_lead_time(row, raw_materials):                                              # :474
    lead = get_item_lead_time(item, type, required_qty)                         # :1237
        Manufacture: (qty <= 0 -> 0) else max(mfg_mins,0) × qty / 1440 + buffer_time
        Purchase   : (purchase_time is None, i.e. no Item Lead Time record -> 0) else purchase_time + buffer_time
    if raw_materials and required_qty > 0 and the item's mfg_mins <= 0:
        lead += get_lead_time_from_raw_materials(raw_materials, required_qty)   # sum over ALL components (each component's own lead +
                                                                                # its subtree), cached per (component, qty)   :486
    lead_time = ceil(lead) ; release_date = delivery_date − lead_time

get_item_capacity(item, bucket_size) = ceil(Item Lead Time.capacity_per_day × {Daily 1, Weekly 7, else 30})   # :1310
get_dates(): Weekly starts on the Monday of from_date's week; Monthly starts on the 1st; Daily starts on from_date.
    Steps of 1 or 7 days or 1 month until to_date.    # :1105
Chart (detailed, :267): one bar group per delivery_date >= today (past dates are skipped).
    demand = Σ ceil(planned_qty), supply = Σ (in_hand + po_ordered + wo_ordered), over ALL rows (FG and RM mixed).
    Title "Demand vs Supply", type bar, height 350, colors ["#7cd6fd","green"]. Labels "dd MMM", or "dd MMM yyyy" when the dates span more than one year.
Chart (bucket, :326): the same per bucket, but at most 15 buckets (Daily) or 12 (Weekly). Weekly labels are "dd-dd MMM".
Bucket data (:391): per item_code (merged across dates and levels): Σ required_qty into the bucket that holds delivery_date
    (or release_date when bucket_view = "Release Date").
```

### 4.4 make_order (whitelisted, line 1327)
```
make_order(selected_rows, company, warehouse=None, mps=None):
    requires "create" permission on Purchase Order, else PermissionError "Not permitted to make Purchase Orders"
    (even when only Work Orders would be made)
    company must exist, else "Company {0} does not exist"
    for each row: if flt(required_qty, PO qty precision) <= 0 -> covered_rows += 1, skip
        Purchase: needs default_supplier -> group by (supplier, release_date); else add to missing_supplier
        Manufacture: needs bom_no -> work_orders; else add to missing_bom
    throws "Default BOM for {0} not found" (comma-joined items)        VERIFIED
    throws "Default Supplier for {0} not found"                         VERIFIED
    nothing to make -> msgprint "Nothing to order, the selected rows are already covered by stock or existing orders" (if any were covered)  VERIFIED
                       or "Nothing to order from the selected rows"
    make_purchase_orders: one **draft** PO per (supplier, release_date). PO.transaction_date = release_date, PO.mps = mps.
        item uom = purchase_uom or uom or Item purchase/stock uom; ceil the qty if the UOM must be a whole number; qty raised to min_order_qty;
        schedule_date = row.delivery_date (or today); warehouse = the prompt warehouse or the row's default_warehouse.
        po.set_missing_values(); po.insert(). Alert "Purchase Order {0} created".
    make_work_orders: one **draft** WO per row: production_item, bom_no, qty = required_qty (ceil for a whole-number UOM),
        mps, stock_uom, wip_warehouse = row.default_warehouse, fg_warehouse = prompt warehouse or default_warehouse,
        planned_start_date = release_date, planned_end_date = delivery_date, flags.ignore_mandatory, insert. Alert "Work Order {0} created".
    returns None.
```
VERIFIED (scenario S1): FG row required 10 gave a draft WO MFG-WO-…, qty 10, wip_warehouse **None** (FG top rows carry no default_warehouse), planned 2026-12-09 → 2026-12-11. RM row required 10 with min_order_qty 50 gave a draft PO, qty **50**, transaction_date **2026-12-03** (= release date, in the future), schedule_date 2026-12-09. Both are linked through `mps`.

### 4.5 Scenario S1 (VERIFIED): Sales Forecast → Create MPS → MRP
Setup (rolled back): FG "SPEC-D FG" (BOM: 2 × "SPEC-D RM"). RM has safety_stock 10, min_order_qty 50 and default supplier. Item Lead Time FG: 60 min, buffer 1, capacity 40/day. RM: purchase 5, buffer 1. 30 RM in stock. PO 50 RM due T+3. SOs for FG: 10 due T+10 and 7 due T+40. Today T = 2026-12-01.
1. Sales Forecast: new doc status 'Planned'. Generate Demand (Monthly ×3) gave rows 2027-01-01, 02-01, 03-01, each qty 1.0 and warehouse None. Qty set to 60/90/30, then submitted. Status stays **'Planned'**.
2. Create MPS: mapped company, posting_date, from_date, **parent_warehouse**, sales_forecast. select_items stayed empty. After insert, to_date = **2027-03-01** (the latest forecast date). SF status still 'Planned'.
3. Get Sales Orders with Delivery To Date returned **0 rows** (BUG). With customer only it returned 3 SOs. The two SPEC-D SOs were kept.
4. Get Actual Demand gave rows (2026-12-11, qty 10, lead **8**, start 2026-12-03, warehouse **All Warehouses - MTC**) and (2027-01-10, qty 7, lead 8, start 2027-01-02).
5. MRP (filters as View MRP: warehouse = All Warehouses - MTC, add_safety_stock 1). 182 item rows and 90 blank rows. First rows:
   - FG 2026-12-11: demand 10, planned 10, on hand 0, required 10, lead **2** (60×10/1440 + 1 = 1.42, ceil 2), release 2026-12-09, capacity **1200** (40×30).
   - RM 2026-12-09 (indent 1): planned 20, on hand **20**, safety 10, required **10** (0 + safety), lead 6, release 2026-12-03, supplier set.
   - Then, for the forecast month January: **31 daily FG rows of 1.935** (60/31) and 31 RM rows of 3.871 each. **Each RM row adds safety stock 10 again**, so required is 10 on every daily row. The remaining stock 10 was used up as 3.871, 3.871, 2.258 and the PO 50 from 2027-01-01 on.
   - Chart: labels "09 Dec 2026", "11 Dec 2026", "30 Dec 2026"…; demand [20, 10, 4, …] mixes FG and RM units.
   - Bucket (Monthly): FG Dec 10, Jan 65.06, Feb 90, Mar 30. RM Dec 30, **Jan 392.99**, Feb 451.01 (inflated by the safety stock added on every row), plus a **junk row with item_code None** (built from the blank spacer rows).
   - Raw Materials filter: 91 rows.
6. make_order on the first FG and RM rows gave a draft PO (qty 50) and a draft WO (qty 10), and returned None.
7. Sales Forecast cancel: status stays **'Planned'** with docstatus 2.

Scenario S1b (VERIFIED): MPS with only select_items = FG and no SOs: to_date typed T+20 was saved as **None**. Get Actual Demand took 81 rows from all items and customers, a **Closed** SO included, and to_date became 2028-09-27. With one SO selected: 1 row. MRP with warehouse = "Finished Goods - MTC" (not equal to the MPS parent warehouse) gave **no MPS rows**. Only ad-hoc rows appeared: an SO of FG qty 4 not in the MPS (adhoc 4, demand 0) and an unrelated PO-DEMO Carton SO (adhoc 5000, required 0 because open WOs cover it). **No BOM explosion for ad-hoc items** (none of their RM rows appear). The Finished Goods filter returned both top rows.

Scenario S6 (VERIFIED): FG mfg time 0: MPS lead 7. MRP FG lead **7** (buffer 1 + RM subtree 6), release 2026-12-04. RM lead 6, release **2026-11-28** (before from_date). In Bucket view "Release Date" the RM row is 0 in every bucket because its release date is before the first bucket, and nothing warns about it. Capacity: Daily 40, Weekly 280, Monthly 1200. Weekly bucket from_date was Monday 2026-11-30.

### 4.6 MRP BUG list (do not copy)
1. Safety stock is added to **every** demand row of an item, not once per item (VERIFIED: RM Jan bucket 392.99).
2. The Bucket view adds a junk row with item_code None, made from the blank spacer rows (VERIFIED).
3. make_order returns nothing, so the JS route to the created list never happens (VERIFIED). The "select a row" error says "Reposting Entry".
4. Forecast and ad-hoc rows show item_code as item_name (VERIFIED).
5. MPS rows are matched only when the filter warehouse **equals** MPS.parent_warehouse (VERIFIED). A child warehouse loses all MPS demand.
6. Ad-hoc SO items not in the MPS are not exploded into raw materials (VERIFIED).
7. Ad-hoc SOs are selected by order date (transaction_date) in the range, but dated by the header delivery_date.
8. `po_ordered_qty` and `wo_ordered_qty` are overwritten, not summed, when several PO or WO buckets cover one row (CODE-ONLY).
9. The chart sums FG and RM quantities together (VERIFIED).
10. A release date in the past is not flagged (the red formatter is commented out) (VERIFIED).
11. `update_mps_data_with_bin_details` and the Bin `projected_qty`, `reserved_qty` and `indented_qty` sums are fetched but never used. Netting uses only actual − reserved_stock, open PO/SCO and open WO. **Sales Order reservations (Bin.reserved_qty), WO reservations (reserved_qty_for_production) and MRs (indented_qty) are not netted.**

---

## 5. Bin: the projected and available quantities used in planning

### 5.1 Fields

**Bin** — fields in form order (`stock/doctype/bin/bin.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_and_warehouse_section | Item and Warehouse | Section Break |  |  |  |  |  |  |  |  |  |
| 2 | item_code | Item Code | Link | Item |  | 1 | 1 |  |  |  | 1 | in_standard_filter=1 |
| 3 | column_break_yreo |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | warehouse | Warehouse | Link | Warehouse |  | 1 | 1 |  |  |  | 1 | search_index=1; in_standard_filter=1 |
| 5 | available__future_inventory_section | Available / Future Inventory | Section Break |  |  |  |  |  |  |  |  |  |
| 6 | actual_qty | Actual Qty | Float |  | 0.00 |  | 1 |  |  |  | 1 |  |
| 7 | planned_qty | Planned Qty | Float |  |  |  | 1 |  |  |  |  |  |
| 8 | column_break_sbzf |  | Column Break |  |  |  |  |  |  |  |  |  |
| 9 | indented_qty | Requested Qty | Float |  | 0.00 |  | 1 |  |  |  |  |  |
| 10 | ordered_qty | Ordered Qty | Float |  | 0.00 |  | 1 |  |  |  | 1 |  |
| 11 | reserved_inventory_section | Reserved Inventory | Section Break |  |  |  |  |  |  |  |  |  |
| 12 | reserved_qty | Reserved Qty | Float |  | 0.00 |  | 1 |  |  |  | 1 |  |
| 13 | reserved_qty_for_production | Reserved Qty for Production | Float |  |  |  | 1 |  |  |  |  |  |
| 14 | column_break_qwho |  | Column Break |  |  |  |  |  |  |  |  |  |
| 15 | reserved_qty_for_sub_contract | Reserved Qty for Subcontract | Float |  |  |  | 1 |  |  |  |  |  |
| 16 | reserved_qty_for_production_plan | Reserved Qty for Production Plan | Float |  |  |  | 1 |  |  |  |  |  |
| 17 | section_break_stag |  | Section Break |  |  |  |  |  |  |  |  |  |
| 18 | projected_qty | Projected Qty | Float |  |  |  | 1 |  |  |  |  |  |
| 19 | column_break_xn5j |  | Column Break |  |  |  |  |  |  |  |  |  |
| 20 | reserved_stock | Reserved Stock | Float |  | 0 |  | 1 |  |  |  |  |  |
| 21 | section_break_pmrs |  | Section Break |  |  |  |  |  |  |  |  |  |
| 22 | stock_uom | UOM | Link | UOM |  |  | 1 |  |  |  |  |  |
| 23 | company | Company | Link | Company |  |  | 1 |  |  |  |  | fetch_from=warehouse.company |
| 24 | column_break_0slj |  | Column Break |  |  |  |  |  |  |  |  |  |
| 25 | valuation_rate | Valuation Rate | Float |  |  |  | 1 |  |  |  |  |  |
| 26 | stock_value | Stock Value | Float |  |  |  | 1 |  |  |  |  |  |

Meta: `{"autoname": "hash", "naming_rule": "Random", "sort_field": "creation", "sort_order": "ASC", "title_field": "item_code", "quick_entry": 1, "search_fields": "item_code,warehouse"}`

Permissions:

- Sales User: email, print, read, report
- Purchase User: email, print, read, report
- Stock User: email, print, read, report
- Stock Manager: read, report
- Purchase Manager: read, report
- Sales Manager: read, report

- Naming: hash. Unique constraint (item_code, warehouse) is added in `on_doctype_update` (`bin.py:251`). title_field item_code, search fields item_code and warehouse. Read-only for every role (Sales User, Purchase User and Stock User: read, report, email, print; the managers: read, report).
- Form JS (`bin.js`): button **Recalculate Values** calls `recalculate_values` (freeze), then shows the alert "Bin Values Recalculated" for 2 seconds.

### 5.2 Formula (`bin.py:78` set_projected_qty and `bin.py:290` update_qty)
```
projected_qty = actual_qty + ordered_qty + indented_qty + planned_qty
              − reserved_qty − reserved_qty_for_production − reserved_qty_for_sub_contract − reserved_qty_for_production_plan
```
`reserved_stock` (Stock Reservation Entries) is **not** in projected_qty. VERIFIED: a WO reserve of 20 gave reserved_qty_for_production 20 **and** reserved_stock 20, while projected went down by only 20. The Stock Projected Qty report additionally subtracts POS-reserved qty at display time.

### 5.3 What each quantity means and who writes it
| Bin field (label) | Meaning | Recomputed by (always a full recount from source documents, not an increment, except update_qty) |
|---|---|---|
| actual_qty (Actual Qty) | physical stock | Stock Ledger posting (`update_qty`, `bin.py:273`) |
| planned_qty (Planned Qty) | FG still to be produced by open WOs **into this fg_warehouse** | `stock_balance.get_planned_qty` (`stock/stock_balance.py:250`): Σ(qty − produced_qty) of WOs with docstatus 1, status not in (Stopped, Completed, Closed), qty > produced. Called from `WorkOrder.update_planned_qty` (`work_order.py:1326`) on WO submit, cancel and close, stop/unstop (`stop_unstop`, :2867), and on a Manufacture stock entry (`stock_entry.py:2603`). Skipped when `track_semi_finished_goods` is on. |
| indented_qty (Requested Qty) | MR qty not yet ordered | `stock_balance.get_indented_qty` (:153): Σ(stock_qty − ordered_qty) of submitted MR lines, MR status not Stopped, type in (Purchase, Manufacture, Customer Provided, Material Transfer), **minus** the same for "Material Issue". Called by `MaterialRequest.update_requested_qty` on MR submit, cancel and status change, by the PO/SE hooks (`update_completed_and_requested_qty`, doc_events on Stock Entry submit and cancel), and by WO submit and cancel when the WO came from an MR (`update_planned_qty` → `mr_obj.update_requested_qty`). |
| ordered_qty (Ordered Qty) | open PO (+ Subcontracting Order) qty | `get_ordered_qty` = Σ(qty − received)×cf of PO lines (status not Closed/Delivered, docstatus 1, not delivered_by_supplier) + SCO qty. Purchase side. |
| reserved_qty (Reserved Qty) | open Sales Order qty (incl. packed items) | `get_reserved_qty`. SO side. |
| reserved_qty_for_production | raw material still needed by open WOs **from this source_warehouse** | `work_order.get_reserved_qty_for_production` (:3130), Σ over WO Items of submitted WOs with status not in (Stopped, Completed, Closed): `skip_transfer = 0` gives `required − transferred` (0 if transferred > required); `skip_transfer = 1` gives `required − consumed`. Called from `WorkOrder.update_reserved_qty_for_production` (:1723) on WO submit and cancel/close, and from `update_required_items` after every WO stock entry. |
| reserved_qty_for_production_plan | raw material reserved by **submitted, not Completed/Closed** Production Plans, net of WOs already made from them; and, for in-house sub-assemblies, the sub-assembly qty to make | RM: `production_plan.get_reserved_qty_for_production_plan` (:2175). Sub-assembly: `get_reserved_qty_for_sub_assembly` (:2402). See 5.4. |
| reserved_qty_for_sub_contract | RM to be sent to subcontractors | `Bin.update_reserved_qty_for_sub_contracting` (`bin.py:154`) |
| reserved_stock | qty held by submitted Stock Reservation Entries | `Bin.update_reserved_stock` (`bin.py:239`) ← `SRE.update_reserved_stock_in_bin`. Value = Σ(reserved − delivered − transferred − consumed) of open SREs (`get_sre_reserved_qty_for_item_and_warehouse`). |

### 5.4 Production Plan → Bin (pseudocode)
```
ProductionPlan.on_submit / on_cancel / set_status(close) / when status changes to or from Completed:
  update_bin_qty():                                                     # production_plan.py:686
     for each mr_items row with a warehouse: Bin(item, warehouse).update_reserved_qty_for_production_plan()
     for each sub_assembly_items row with fg_warehouse and type "In House": Bin(production_item, fg_warehouse).update_reserved_qty_for_for_sub_assembly()

get_reserved_qty_for_production_plan(item, warehouse):                 # :2175
  plan_res[plan][wh] = Σ over Material Request Plan Item of PPs (docstatus 1, status not in Completed/Closed):
                        (quantity if quantity != 0 else required_bom_qty) × conversion_factor
  if none -> None (Bin keeps 0)
  wo_res[plan][wh]   = Σ WO Item.required_qty of submitted WOs with production_plan = plan, per source_warehouse
  per plan: remaining[wh] = max(plan_res − wo_res, 0); total_remaining = Σ remaining
            matched = Σ plan_res − total_remaining
            unmatched = min(Σ wo_res − matched, total_remaining)        # WO qty drawn from other warehouses
            result += remaining[warehouse] − remaining[warehouse] × unmatched / total_remaining
get_reserved_qty_for_sub_assembly(item, wh):  Σ (qty if qty > 0 else required_qty) − wo_produced_qty of PP Sub Assembly Items
                                              (PP docstatus 1, not Completed/Closed, production_item = item, fg_warehouse = wh); min 0
```
Note: both functions write the **same** Bin field. If an item is both an RM row and a sub-assembly in the same warehouse, the last writer wins (CODE-ONLY, design flaw).
WO submit and cancel for a PP-linked WO call `ProductionPlan.update_status_and_bin_qty()` and `update_raw_material_bin_qty(WO items)` (`work_order.py:1403-1406`), and `update_planned_qty` also refreshes the sub-assembly figure (`work_order.py:1335-1339`).

### 5.5 Scenario S2 (VERIFIED): Bin through MR → PO → PP → WO → transfer → manufacture
FG "SPEC-D FG" (BOM 2 × RM), RM in "Stores - MTC", WIP "Work In Progress - MTC", FG warehouse "Finished Goods - MTC". a = actual, pl = planned, ind = indented (Requested), ord = ordered, res = reserved (SO), rprod = reserved for production, rpp = reserved for production plan, rstk = reserved stock, proj = projected.

| Step | FG @ FG wh | RM @ Stores | RM @ WIP |
|---|---|---|---|
| 0 Receipt RM 50 | – | a 50, proj 50 | – |
| 1 SO FG 10 submitted | res 10, proj −10 | unchanged | – |
| 2 MR Purchase RM 60 submitted | | ind 60, proj 110 | |
| 3 PO from MR, 50 of 60, submitted | | ind **10**, ord 50, proj 110 | |
| 4a PP saved (draft) | no change | no change | |
| 4b PP submitted (mr_items: RM quantity 0, required_bom_qty 20) | no change | **rpp 20**, proj 90 | |
| 5a WO created from PP (draft) | no change | no change | |
| 5b WO submitted (qty 10) | **pl 10**, proj 0 | **rprod 20, rpp 0**, proj 90 | |
| 6 Material Transfer for Manufacture 10 (20 RM) | pl 10 | a 30, **rprod 0**, proj 90 | a 20, proj 20 (WIP stock not reserved) |
| 7 Manufacture 6 | a 6, **pl 4**, proj 0 | – | a 8 |
| 8 Manufacture 4 (WO Completed, PP Completed) | a 10, pl 0, res 10, proj 0 | rpp 0 | a 0 |
| 9 Standalone WO qty 5 submitted | pl 5, proj 5 | rprod 10, proj 80 | |
| 10 WO Stopped | **pl 0** | **rprod 0**, proj 90 | |
| 11 WO Resumed | pl 5 | rprod 10 | |
| 12 WO cancelled | pl 0 | rprod 0, proj 90 | |
| 13 MR Stopped | | **ind 0**, proj 80 | |

Observations (all VERIFIED):
- The PP reserves `required_bom_qty` even when the MR quantity is 0 because projected stock already covers it (Case quantity==0 → required_bom_qty). With "Consider Projected Qty in Calculation (RM)" (`ignore_existing_ordered_qty`, default 1) the MR quantity was 0 because projected 110 ≥ 20.
- PP status after WO submit: **In Process**. After the last Manufacture: **Completed**, and rpp is cleared.
- The PP reservation turns into the WO reservation one for one on WO submit (rpp 20 → 0, rprod 0 → 20), so projected stays 90.
- After transfer, the raw material in WIP is **not reserved** in Bin (projected in WIP = 20). Planning sees it as free stock until it is consumed.
- Stop and cancel release planned_qty and reserved_qty_for_production at once. Resume restores them.

### 5.6 How planning reads these quantities
- Production Plan "Get Raw Materials": `get_bin_details` (`production_plan.py:1699`) sums projected, actual, ordered, reserved_qty_for_production and planned over the warehouse and its children. `_required_qty_for_mr` (:1665): `projected = max(0, projected_qty) if ignore_existing_ordered_qty (label "Consider Projected Qty in Calculation (RM)") else 0`; `required = max(0, qty − (projected − already_used − safety_stock_if_included))`, then ceil for a whole-number purchase UOM. (Details belong to Part A.)
- MRP report: only actual − reserved_stock, open PO/SCO and open WO (section 4.6, item 11).
- Production Planning Report: Bin actual_qty only (section 7.2).
- Stock Projected Qty report (7.6) and the Item form's stock-levels dashboard (`stock/dashboard/item_dashboard.py`) show every field.
- Issued Items Against Work Order report: projected_qty of the source warehouse.

---

## 6. Stock reservation for production (Stock Reservation Entry)

### 6.1 Settings (Stock Settings → tab "Stock Reservation")
| field | label | default | effect |
|---|---|---|---|
| enable_stock_reservation | Enable stock reservation | 0 | Turns the feature on. WO and PP show their `reserve_stock` checkbox only when on (`__onload.enable_stock_reservation`, `work_order.js:266`, `production_plan.js:12`). |
| allow_partial_reservation | Allow partial reservation | 1 | depends_on enable. "If you have a Sales Order of 100 units and the Available Stock is 90 units then a Stock Reservation Entry will be created for 90 units." |
| auto_reserve_stock | Auto reserve stock | 0 | "Upon submission of the Sales Order, Work Order, or Production Plan, the system will automatically reserve the stock." It sets `reserve_stock = 1` on **new** WO, PP and SO (`work_order.py:354`, `production_plan.py:147`). |
| auto_reserve_serial_and_batch | Auto reserve Serial and Batch Nos | 1 | Serial and batch numbers are picked automatically. |
| auto_reserve_stock_for_sales_order_on_purchase | Auto reserve Stock for Sales Order on Purchase | 0 | Not production. |

### 6.2 SRE doctype

**Stock Reservation Entry** — fields in form order (`stock/doctype/stock_reservation_entry/stock_reservation_entry.json`)

| # | fieldname | label | fieldtype | options | default | reqd | ro | hidden | depends_on / mandatory_dep / ro_dep | aos | list | other / description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | section_break_xt4m | Transaction Information | Section Break |  |  |  |  |  |  |  |  |  |
| 2 | voucher_type | Voucher Type | Select | \nSales Order\nWork Order\nSubcontracting Inward Order\nProduction Plan\nSubcontracting Order |  |  | 1 |  |  |  |  | no_copy=1 |
| 3 | voucher_no | Voucher No | Dynamic Link | voucher_type |  |  | 1 |  |  |  |  | no_copy=1; search_index=1; in_standard_filter=1 |
| 4 | voucher_detail_no | Voucher Detail No | Data |  |  |  | 1 |  |  |  |  | no_copy=1; search_index=1 |
| 5 | column_break_grdt |  | Column Break |  |  |  |  |  |  |  |  |  |
| 6 | voucher_qty | Voucher Qty | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1; non_negative=1 |
| 7 | available_qty | Available Qty to Reserve | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1; non_negative=1 |
| 8 | column_break_o6ex |  | Column Break |  |  |  |  |  |  |  |  |  |
| 9 | reserved_qty | Reserved Qty | Float |  |  |  |  |  | read_only_depends_on=eval: ((doc.reservation_based_on == "Serial and Batch") \|\| (doc.from_voucher_type == "Pick List") \|\| (doc.delivered_qty > 0)) | 1 | 1 | no_copy=1; non_negative=1 |
| 10 | delivered_qty | Delivered Qty | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1; non_negative=1 |
| 11 | item_information_section | Item Information | Section Break |  |  |  |  |  |  |  |  |  |
| 12 | item_code | Item Code | Link | Item |  |  | 1 |  |  |  | 1 | no_copy=1; search_index=1; in_standard_filter=1 |
| 13 | warehouse | Warehouse | Link | Warehouse |  |  | 1 |  |  |  | 1 | no_copy=1; search_index=1; in_standard_filter=1 |
| 14 | column_break_elik |  | Column Break |  |  |  |  |  |  |  |  |  |
| 15 | stock_uom | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  | no_copy=1 |
| 16 | has_serial_no | Has Serial No | Check |  | 0 |  | 1 |  | depends_on=eval: doc.has_serial_no |  |  | no_copy=1 |
| 17 | has_batch_no | Has Batch No | Check |  | 0 |  | 1 |  | depends_on=eval: doc.has_batch_no |  |  | no_copy=1 |
| 18 | column_break_7dxj |  | Column Break |  |  |  |  |  |  |  |  |  |
| 19 | from_voucher_type | From Voucher Type | Select | \nPick List\nPurchase Receipt\nStock Entry\nWork Order\nProduction Plan\nSubcontracting Inward Order |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |
| 20 | from_voucher_no | From Voucher No | Dynamic Link | from_voucher_type |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1; search_index=1 |
| 21 | from_voucher_detail_no | From Voucher Detail No | Data |  |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |
| 22 | production_section |  | Section Break |  |  |  |  |  |  |  |  |  |
| 23 | transferred_qty | Transferred Qty | Float |  |  |  |  |  |  |  |  |  |
| 24 | column_break_qdwj |  | Column Break |  |  |  |  |  |  |  |  |  |
| 25 | consumed_qty | Consumed Qty | Float |  |  |  |  |  |  |  |  |  |
| 26 | serial_and_batch_reservation_section | Serial and Batch Reservation | Tab Break |  |  |  |  |  |  |  |  |  |
| 27 | reservation_based_on | Reservation Based On | Select | Qty\nSerial and Batch | Qty |  | 1 |  | depends_on=eval: parent.has_serial_no \|\| parent.has_batch_no |  |  | no_copy=1 |
| 28 | sb_entries |  | Table | Serial and Batch Entry |  |  |  |  | depends_on=eval: (doc.has_serial_no \|\| doc.has_batch_no) && doc.reservation_based_on == "Serial and Batch"; read_only_depends_on=eval: (doc.delivered_qty > 0) | 1 |  |  |
| 29 | section_break_3vb3 | More Information | Tab Break |  |  |  |  |  |  |  |  |  |
| 30 | company | Company | Link | Company |  |  | 1 |  |  |  |  | no_copy=1; search_index=1 |
| 31 | column_break_jbyr |  | Column Break |  |  |  |  |  |  |  |  |  |
| 32 | project | Project | Link | Project |  |  | 1 |  |  |  |  | no_copy=1; search_index=1 |
| 33 | status | Status | Select | Draft\nPartially Reserved\nReserved\nPartially Delivered\nPartially Used\nDelivered\nCancelled\nClosed | Draft |  | 1 |  |  |  |  | no_copy=1 |
| 34 | amended_from | Amended From | Link | Stock Reservation Entry |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |

Meta: `{"autoname": "MAT-SRE-.YYYY.-.#####", "naming_rule": "Expression", "is_submittable": 1, "track_changes": 1, "sort_field": "creation", "sort_order": "DESC", "title_field": "voucher_no", "editable_grid": 1}`

Permissions:

- System Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Sales Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Purchase Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Stock Manager: cancel, create, delete, email, export, print, read, report, share, submit, write
- Sales User: cancel, create, delete, email, export, print, read, report, share, submit, write
- Purchase User: cancel, create, delete, email, export, print, read, report, share, submit, write
- Stock User: cancel, create, delete, email, export, print, read, report, share, submit, write

- Naming `MAT-SRE-.YYYY.-.#####`, submittable, track_changes, title voucher_no. List (`stock_reservation_entry_list.js`): default filter `status != Cancelled`. Colours: Draft red, Partially Reserved orange, Reserved blue, Partially Delivered purple, Delivered green, Cancelled red ("Partially Used" and "Closed" have no colour).
- Status (`update_status`, `stock_reservation_entry.py:532`): docstatus 2 gives **Cancelled**. For docstatus 1: if transferred_qty > 0 then **Closed**, or **Partially Used** when transferred < reserved. Else if reserved == (delivered or consumed) then **Delivered**. Else if 0 < delivered < reserved then **Partially Delivered**. Else if reserved ≥ voucher_qty then **Reserved**, else **Partially Reserved**. Draft gives **Draft**.
- on_submit / on_update_after_submit / on_cancel: `update_reserved_qty_in_voucher`, which writes Σ(reserved − delivered − transferred − consumed) into `stock_reserved_qty` of the voucher row: Work Order Item, Material Request Plan Item (PP mr_items) or Production Plan Sub Assembly Item. Then update_status and `Bin.update_reserved_stock`.

### 6.3 Work Order flow
```
WO.validate (new): reserve_stock = 1 if Stock Settings.auto_reserve_stock
WO.on_submit: if reserve_stock -> update_stock_reservation -> reserve_stock_for_work_order(doc)   # work_order.py:2458
   if doc.production_plan:  transfer_reservation_entries_to(PP -> WO)   # moves the PP's SREs: the PP SRE gets delivered_qty += qty
                                                                        # and status Closed, and a new WO SRE is made with from_voucher = Production Plan
   elif subcontracting_inward_order: transfer from the SCIO
   else: StockReservation.make_stock_reservation_entries()             # stock_reservation_entry.py:1199
        per required_items row: warehouse = source_warehouse (or WIP if skip_transfer and from_wip_warehouse)
           no warehouse -> throw "Source Warehouse is mandatory for the Item {0}."
           available = stock balance − Σ open SRE qty in that warehouse
           available 0 -> msgprint (orange, title "Stock Reservation") "Row #{0}: Stock not available to reserve for the Item {1} in Warehouse {2}." and skip the row
           reserve min(required_qty, available); new SRE (voucher_qty = row required_qty), submit
        if any SRE was made -> alert "Stock Reservation Entries Created"
   then WO.status = get_status()
WO.get_status (work_order.py:752): if status would be "Not Started" and reserve_stock:
     for each row with stock_reserved_qty: >= required -> "Stock Reserved", else "Stock Partially Reserved" (break)
Material Transfer for Manufacture (Stock Entry submit) -> WO.update_required_items -> update_transferred_qty_for_required_items:
     source SRE.transferred_qty = transferred (status Closed when fully transferred, else Partially Used)
     + make_stock_reserve_for_wip_and_fg -> set_reserved_qty_for_wip_and_fg: a new SRE in the **WIP warehouse**,
       from_voucher_type "Stock Entry", for the transferred qty
Manufacture -> update_consumed_qty_in_stock_reservation: the WIP SRE consumed_qty = consumed, status Delivered.
     If the WO has a sales_order, a production_plan_sub_assembly_item, an SCIO or a job card, the **finished good** is also
     reserved (get_finished_goods_for_reservation).
WO cancel or Close -> cancel every SRE of the WO.
Buttons (work_order.js:938, group "Stock Reservation"), shown when docstatus 1 and reserve_stock:
   "Reserve": when status not Closed/Completed, a row exists with required > stock_reserved_qty, and (skip_transfer or transferred < qty)
   "Unreserve" and "Reserved Stock": when any row has stock_reserved_qty > 0
Dialog (public/js/stock_reservation.js): title "Stock Reservation", extra-large, primary "Reserve Stock".
   Table "Items to Reserve": <Work Order Item> link, Item Code (ro), Warehouse (non-group), Qty. Pre-filled with each row's
   unreserved qty = required − (stock_reserved_qty or transferred_qty×cf; consumed_qty when skip_transfer), rows ticked by default.
   Empty selection -> "Please select items to reserve.". Calls make_stock_reservation_entries(doc, items, is_transfer=0, notify=True), freeze "Reserving Stock...".
   Unreserve: "No reserved stock to unreserve." or dialog "Stock Unreservation" (table "Reserved Stock": SRE, Item Code, Warehouse,
   Qty held = reserved − delivered − transferred − consumed), primary "Unreserve Stock", freeze "Unreserving Stock...",
   empty -> "Please select items to unreserve.". Server alert: "Stock has been unreserved for work order {0}." (the same text is used for PPs)
```
Production Plan (`production_plan.py:2444`): on submit with reserve_stock, SREs are made for `sub_assembly_items` (qty required_qty, warehouse fg_warehouse) and `mr_items` (qty **required_bom_qty**, warehouse `warehouse`, or `from_warehouse` for Material Transfer rows). On cancel they are cancelled. Buttons "Reserve for Sub-assembly", "Unreserve for Sub-assembly", "Reserved Stock for Sub-assembly", plus the raw-material equivalents (`production_plan.js:265-300`) (detail belongs to Part A).

### 6.4 Scenario S3 (VERIFIED, Stock Settings enable_stock_reservation set inside the transaction)
- **A (full):** WO qty 10 (needs 20 RM, 50 in Stores), reserve_stock 1, submitted. Alert "Stock Reservation Entries Created". MAT-SRE-…01: voucher_qty 20, available_qty 50, reserved 20, status **Reserved**. WO status **Stock Reserved**, row stock_reserved_qty 20. Bin Stores: rprod 20, **rstk 20**, proj 30.
  Transfer 10 FG (20 RM): SRE-01 transferred 20, status **Closed**. New SRE-02 in **WIP**, from_voucher_type Stock Entry, reserved 20, status Reserved. WO status In Process. Bin Stores rstk 0, WIP rstk 20.
  Manufacture 10: SRE-02 consumed 20, status **Delivered**. WO Completed, stock_reserved_qty 0. Bin WIP rstk 0.
- **B (partial):** WO qty 20 (needs 40, 30 left). SRE reserved 30 with voucher_qty 40, status **Partially Reserved**. WO status **Stock Partially Reserved**. Bin rprod 40, rstk 30, proj −10.
  Unreserve (whitelisted cancel): the SRE is Cancelled, WO status Not Started, alert "Stock has been unreserved for work order MFG-WO-…". Reserve 5 again through the dialog method: SRE reserved 5, status Partially Reserved. WO cancel cancels it and the Bin goes back to rprod 0, rstk 0.
- **C (BUG):** WO for FG2 (BOM: RM 1 + RM2 1, **RM2 has no stock**), qty 5. Message "Row #2: Stock not available to reserve for the Item SPEC-D RM2 in Warehouse Stores - MTC." Only RM got an SRE (5). **WO status = "Stock Reserved"** although RM2 has 0 reserved. Cause: `get_status` skips rows with 0 reserved (`continue`) instead of treating them as partial (`work_order.py:753-761`). Do not copy.
- **D (PP → WO transfer):** PP reserve_stock 1, SO 5 FG gave mr_items RM required_bom_qty 10. On PP submit: SRE (voucher Production Plan) reserved 10, mr_items.stock_reserved_qty 10. Bin rpp 10, rstk 10, proj 20. WO made from PP inherits reserve_stock 1. On WO submit: the PP SRE gets delivered_qty 10 and status **Closed**. New WO SRE with from_voucher_type **Production Plan** reserved 10. WO status Stock Reserved. Bin rprod 10, rpp 0, rstk 10.

Other SRE messages (CODE-ONLY):
- `Consumed Qty cannot be greater than Reserved Qty for item {0}`. BUG: it is formatted with consumed_qty as {0}, so the message shows a number instead of the item.
- `Cannot cancel Stock Reservation Entry {0}, as it has used in the work order {1}. Please cancel the work order first or unreserved the stock`.
- `Stock Reservation Entry cannot be updated as it has been delivered.`
- The Allowed Qty HTML explanation (`validate_with_allowed_qty`).

---

## 7. Manufacturing workspace, sidebar, dashboard

### 7.1 Workspace "Manufacturing" (`manufacturing/workspace/manufacturing/manufacturing.json`)
Public, icon "organization", sequence 8, no role restriction, no shortcuts, no quick lists.
Content blocks in order:
1. Header "**Your Shortcuts**". There are no shortcut blocks under it.
2. Chart **Produced Quantity** (full width).
3. Number cards **Open Work Orders**, **WIP Work Orders**, **Manufactured Items Value** (4 columns each).
4. Spacer.
5. Header "**Reports & Masters**".
6. Cards (4 columns each), with links in JSON order:

| Card | Links (type → target; onboard flag; dependencies) |
|---|---|
| Production | Work Order (DocType; onboard; deps Item, BOM) · Production Plan (DocType; onboard; deps Item, BOM) · Stock Entry (DocType; onboard; dep Item) · Job Card · **Item Lead Time** · **Master Production Schedule** · Downtime Entry · **Sales Forecast** |
| Bill of Materials | Item (onboard) · Bill of Materials → BOM (onboard; dep Item) · Workstation Type · Workstation · Operation · Routing (dep Work Order; the JSON marks it is_query_report=1, a quirk) |
| Subcontracting | BOM · Subcontracting BOM · Subcontracting Order · Subcontracting Receipt · Subcontract Order Summary (report) · Subcontracted Raw Materials To Be Transferred (report) · Subcontracted Item To Be Received (report) |
| Reports | **Production Planning Report** (dep Work Order) · **Material Requirements Planning** → Material Requirements Planning Report · Work Order Summary · Quality Inspection Summary · Downtime Analysis · Job Card Summary · BOM Search · Production Analytics · BOM Operations Time · Work Order Consumed Materials (link_count 11 but only 10 links) |
| Tools | BOM Update Tool (DocType) · BOM Comparison Tool (Page `bom-comparison-tool`) |
| Settings | Manufacturing Settings |

### 7.2 Workspace Sidebar "Manufacturing" (`workspace_sidebar/manufacturing.json`)
Header icon "organization", module onboarding "Manufacturing Onboarding" (steps: Create Raw Materials, Create Finished Goods, Create Operations, Create Bill of Materials, Create Work Order, View Work Order Summary Report, Review Manufacturing Settings).
Items in order:
- Home → Workspace Manufacturing (icon home)
- Dashboard → Dashboard "Manufacturing" (icon chart)
- BOM (list-tree) · Work Order (factory) · Job Card (person-standing) · Stock Entry (stock)
- Section **Material Planning** (icon getting-started, kept closed): Item Lead Time · Production Plan · **Forecasting** → report *Exponential Smoothing Forecasting* · Master Production Schedule · Sales Forecast · Production Planning Report
- Section **Tools** (tool): BOM Creator · BOM Update Tool · BOM Comparison Tool (page) · Downtime Entry
- Section **Reports** (notepad-text): Production Planning Report · Work Order Summary · Quality Inspection Summary · Downtime Analysis · Job Card Summary · BOM Search · Production Analytics · BOM Operations Time · Work Order Consumed Materials
- Section **Setup** (database): Item · Warehouse · Operation · Workstation · Workstation Type · Plant Floor · Routing
- Settings → Manufacturing Settings (icon settings)

The MRP report is **not** in the sidebar. It is in the workspace Reports card and behind the MPS **View MRP** button.

### 7.3 Dashboard "Manufacturing" (`manufacturing_dashboard/manufacturing/manufacturing.json` and `dashboard_fixtures.py`)
Charts: Produced Quantity (Half) · Completed Operation (Half) · Work Order Analysis (Half) · Quality Inspection Analysis (Half) · Pending Work Order (Half) · Last Month Downtime Analysis (Half) · Work Order Qty Analysis (Full) · Job Card Analysis (Full). Cards: Monthly Total Work Order · Monthly Completed Work Order · Ongoing Job Card · Monthly Quality Inspection.

| Chart | Type | Source | Definition |
|---|---|---|---|
| Produced Quantity | Line, Sum | Work Order | Σ produced_qty by **modified**, Monthly, Last Year; filter docstatus=1; dynamic company = user default |
| Completed Operation | Line, Sum | Work Order Operation | Σ completed_qty by creation, Quarterly, Last Year; docstatus=1 |
| Work Order Analysis | Donut | report Work Order Summary | charts_based_on "Status"; company, from_date and to_date = user default company and fiscal-year dates |
| Pending Work Order | Donut | report Work Order Summary | charts_based_on "**Age**" (0-30, 30-60, 60-90, 90 Above days) |
| Work Order Qty Analysis | Bar (stacked) | report Work Order Summary | charts_based_on "Quantity" |
| Quality Inspection Analysis | Donut | report Quality Inspection Summary | from/to fixed 2019-07-09 → 2020-07-09 in the JSON (stale) |
| Last Month Downtime Analysis | Bar | report Downtime Analysis | from/to fixed 2020-06-21 → 2020-07-21 (stale) |
| Job Card Analysis | Bar (stacked) | report Job Card Summary | range Monthly, docstatus 1; fiscal-year dynamic dates |

| Number card | Definition |
|---|---|
| Open Work Orders | Count of Work Order, docstatus 1 and status "Not Started"; company = user default; daily % stats |
| WIP Work Orders | Count, docstatus 1 and status "In Process"; daily stats |
| Manufactured Items Value | Sum of Stock Entry.total_incoming_value, purpose Manufacture, docstatus 1, posting_date this month |
| Monthly Total Work Order | Count, docstatus 1, creation between 2020-06-08 and 2020-07-08 (stale fixed dates), weekly stats |
| Monthly Completed Work Order | Count, status Completed, docstatus 1 (the same stale dates) |
| Ongoing Job Card | Count of Job Card, status != Completed, docstatus 1 |
| Monthly Quality Inspection | Count of QI, docstatus 1 (stale dates) |

Pages in the module: `bom-comparison-tool`, `visual-plant-floor` (the Plant Floor doctype's dashboard; Part C).

---

## 8. Reports in `manufacturing/report` (all 22) and stock planning reports

### 8.1 One-line list
| Report | Type / ref / roles | Purpose | Filters | Columns |
|---|---|---|---|---|
| BOM Explorer | Script / BOM / Mfg Mgr, Mfg User | exploded BOM tree | bom* | Item Code, Item Name, BOM, Is Phantom Item, Qty, UOM, BOM Level, Standard Description |
| BOM Operations Time | Script / BOM / Mfg | operation time per BOM | item_code, bom_id (multi), workstation | BOM ID, Item Code, Item Name, UOM, Operation, Workstation, Time (In Mins), Sub-assembly BOM Count (total row) |
| **BOM Stock Analysis** (v16 replacement of BOM Stock Report / BOM Stock Calculated, which are gone) | Script / BOM / Mfg | can I build this BOM from stock? | see 8.3 | see 8.3 |
| BOM Variance Report | Script / Stock Entry / Mfg + Stock | required vs consumed RM per WO | bom_no, work_order | Work Order, BOM No, Finished Good, Ordered Qty, Produced Qty, Raw Material, Required Qty, Consumed Qty |
| Completed Work Orders | Query / Work Order / Mfg User, Stock User | WOs with produced ≥ qty | – | Work Order, Date (creation), Item, To Produce, Produced, Company |
| Cost of Poor Quality Report | Script / Job Card | (name only, as asked) cost of rework/scrap job cards | – | – |
| Downtime Analysis | Script / Downtime Entry / SysMgr, Mfg | machine downtime | from_date*, to_date* (Datetime), workstation ("Machine") | ID, Machine, Operator, From Time, To Time, Downtime (In Hours), Stop Reason, Remarks (total row) |
| **Exponential Smoothing Forecasting** | Script / Sales Order / Mfg, Stock, Sales | statistical demand forecast | see 8.4 | see 8.4 |
| Issued Items Against Work Order | Query / Work Order | RM transferred to WOs | – | Work Order, Issue Date, Item Code, Description, Qty, UOM, Amount, Serial No, Source Warehouse, Target Warehouse, Finished Goods, Stock Entry, Company, Projected Quantity as Source (Bin.projected_qty at s_warehouse) |
| Job Card Summary | Script / Job Card / Mfg, Stock | job card list and chart | fiscal_year*, company*, from_date*, to_date*, status, work_order (multi), production_item (multi), workstation, operation | Id, Posting Date, Status, Work Order, Production Item, Item Name, Workstation, Operation, Total Completed Qty, From Time, To Time, Time Required (In Mins) |
| **Material Requirements Planning Report** | section 4 | | | |
| Open Work Orders | Query / Work Order | submitted WOs with produced < qty and **no Stock Entry at all** | – | Work Order, Date, Item, To Produce, Produced, Company |
| **Process Loss Report** | Script / Work Order / Mfg User | see 8.5 | | |
| **Production Analytics** | Script / Work Order / Mfg User, Stock User | see 8.6 | | |
| Production Plan Summary | Script / Production Plan / Mfg User | PP tree: FG → WO/PO → produced (Part A) | production_plan* | Finished Good, Item Name, Sales Order, Document Type, Document Name, BOM Level, Order Qty, Produced / Received Qty, Pending Qty |
| **Production Planning Report** | Script / Work Order / Mfg User, Stock User, Mfg Mgr | see 8.2 | | |
| **Quality Inspection Summary** | Script / Quality Inspection / Quality Mgr, Stock User, Stock Mgr | see 8.7 | | |
| Work Order Consumed Materials | Script / Work Order | required vs transferred vs consumed per WO | company*, from_date*, to_date*, name (WO), production_item, status, show_extra_consumed_materials ("Excess Materials Consumed") | Id, Status, Production Item, Qty to Produce, Produced Qty, Raw Material Item, Item Name, Required Qty, Transferred Qty, Consumed Qty, Extra Consumed Qty, Returned Qty |
| Work Order Stock Report | Script / Work Order | buildable qty of open WOs from stock | warehouse | Work Order, BOM, Description, Item Code, Source Warehouse, Qty to Build, Status, # Req'd Items, # In Stock, Buildable Qty, Build All? |
| Work Order Summary | Script / Work Order | WO list with **Age** | company*, based_on (Creation Date / Planned Date / Actual Date)*, from_date* (−3 months), to_date*, status, sales_order (multi), production_item (multi), age (Int, default 0), charts_based_on (Status / Age / Quantity) | Id, Status, Production Item, Produce Qty, Produced Qty, Sales Order, Created On, Planned Start Date, Planned End Date, Actual Start Date, Actual End Date, Age, Lead Time (in mins). Age = today − (actual_start or planned_start) for WOs that are not Completed. Rows are kept when age ≥ the filter. |
| Work Orders in Progress | Query / Work Order | submitted, not Stopped, produced < qty, **has** a Stock Entry | – | same 6 columns as Open Work Orders |

(* = required filter.) Stock-module reports used in planning: **Stock Projected Qty** (8.8); **Items To Be Requested** (Query: Bin rows with projected_qty < 0; columns Item, Warehouse, Actual, Requested, Reserved, Ordered, Projected); Itemwise Recommended Reorder Level; Item Shortage Report; **Reserved Stock** (SRE list); Delayed Item Report and Delayed Order Report (SO delivery vs posting date; sales, not WO); BOM Search (stock module).

### 8.2 Production Planning Report (short, but exact)
Filters: company* (default user company); based_on* Select [Sales Order, Material Request, Work Order], default Sales Order, on_change resets order_by options (SO → Delivery Date, Total Amount; MR → Required Date; WO → Planned Start Date) and refreshes; docnames MultiSelectList of the based_on doctype (get_query docstatus 1 and company); raw_material_warehouse Link Warehouse (company), hidden for Work Order; order_by Select (default Delivery Date); include_subassembly_raw_materials Check (hidden for WO, default 0).
Algorithm (`production_planning_report.py`):
- Orders:
  - WO: status not in Completed, Stopped, Closed; Order Qty = WO.qty.
  - SO lines: stock_qty > produced_qty, SO per_delivered < 100, status not Completed/Closed; Order Qty = **line stock_qty (full, not pending)**.
  - MR lines: MR per_ordered < 100, type Manufacture, status != Stopped.
  - All: docstatus 1 and company.
- Raw materials: WO mode uses Work Order Item rows with a source warehouse (required_qty). Other modes use the BOM (line bom_no, or Item default_bom): BOM Item qty / BOM quantity, or BOM Explosion Item qty_consumed_per_unit when include_subassembly is on.
- Bin: actual_qty, ordered_qty and projected_qty for (item, warehouse) where the warehouse is in the order warehouses (+ the RM warehouse's children if given).
- Purchase: Purchase Order Item grouped by item and warehouse: MIN(schedule_date) as arrival_date, `qty` as arrival_qty.
- FG "Available" = min(Order Qty, Bin actual) in the order's warehouse, used up in order sequence.
- RM rows: required = per-unit × Order Qty. Warehouses: the RM filter's children, else the WO row warehouse, else the item's default warehouse. Allotted = min(required, Bin actual), used up in sequence. A leftover row is added for the RM filter warehouse.
- Formatter: Item Name red when order qty > available. Raw Material Name red when required > allotted.
- Columns: ID (Link based_on), Item Code, Item Name, Warehouse (for_warehouse), Order Qty, Available, <order_by label> (delivery_date / base_grand_total Currency / schedule_date / planned_start_date), Raw Material Code, Raw Material Name, Warehouse, Required Qty, Allotted Qty, Expected Arrival Date, Arrival Quantity.
- BUGs (VERIFIED in S5):
  1. Sales Order mode **without** a Raw Material Warehouse filter never reads RM stock in the item's default warehouse, because Bin rows are fetched only for the order warehouses. RM 140 in Stores gave Allotted **0** and arrival None. With the RM warehouse = Stores it gave Allotted 60 and arrival 2026-12-05.
  2. Arrival Quantity is **one** PO line's qty (50), not the total open qty (50 + 60), and received or closed POs are not excluded.

### 8.3 BOM Stock Analysis (`bom_stock_analysis`, replaces BOM Stock Report / BOM Stock Calculated)
Filters: bom* (Link BOM, docstatus 1), warehouse (Link), qty_to_make (Float "FG Items to Make"), show_exploded_view (Check "Show availability of exploded items", default false).
- **Without qty_to_make**: the warehouse is required. Otherwise it throws `Warehouse is required to get producible FG Items` (VERIFIED). Columns: Item, Description, From BOM No, Qty Per Unit (BOM Item stock_qty / BOM quantity), Available Qty (Σ Bin actual over the warehouse subtree). Then a blank row and the bold row "**Maximum Producible Items**" = min over components of floor(available / (Σ stock_qty / BOM qty)) (0 if a component has no stock). VERIFIED: 7 RM, 2 per unit, gives 3.
- **With qty_to_make**: columns Item, Description, From BOM No, Manufacturer, Manufacturer Part Number (from Item Manufacturer), Qty Per Unit (Σ qty_consumed_per_unit; exploded table if show_exploded_view; phantom BOM items expanded otherwise), Available Qty (any warehouse if none is given), Required Qty = qty_to_make × per unit, Difference Qty = available − required (red if < 0, green if > 0), Last Purchase Rate (Item.last_purchase_rate, company currency). Then the bold "Maximum Producible Items" (red when < qty_to_make). Numbers are pre-formatted strings. VERIFIED: qty 5 gives required 10.00 and difference −3.00.

### 8.4 Exponential Smoothing Forecasting (sidebar "Forecasting")
Filters: company*, from_date* (today), to_date* (+12 months), based_on_document* [Sales Order, Sales Invoice, Delivery Note, Quotation], based_on_field* [Qty, Amount], no_of_years* [3, 6, 9] ("Based On Data (in years)"), periodicity* [Monthly, Quarterly, Half-Yearly, Yearly] default Yearly, smoothing_constant* [0.0 … 1.0] default 0.3, item_code, warehouse (company).
Algorithm: the period list runs from from_date − N years to to_date. History = submitted document lines **before from_date** (date field posting_date for SI/DN, transaction_date otherwise; qty = stock_qty, amount = base_amount; warehouse subtree), summed per (item, warehouse) per period. avg = Σ / number of non-zero periods. Forecast: the first non-zero period gets forecast = avg. After that, F[t] = F[t−1] + α × (A[t−1] − F[t−1]). Columns: Item Code, Warehouse, then per period either the actual (past, only when the periodicity is Yearly, Half-Yearly or Quarterly) or "<label> (Forecast)" for periods from from_date. Plus a total row "Total Quantity", a line chart (Demand, Forecast) and summary cards Total Demand (Past Data), Total Forecast (Past Data), Total Forecast (Future Data, green). CODE-ONLY. It does not feed the Sales Forecast doctype.

### 8.5 Process Loss Report
Filters (JS uses `mandatory: true`, which is **not** a Frappe filter key, so nothing is enforced): company (default user company), item, work_order, from_date (year start), to_date (today).
Query: Work Order ⋈ Stock Entry (purpose Manufacture, docstatus 1, posting_date between) where WO.process_loss_qty > 0 and company; grouped per WO. Σ total_incoming_value = FG value, Σ total_outgoing_value = RM value. Process Loss Value = process_loss_qty × (FG value / **qty_to_manufacture**).
Columns: Work Order, Item, Status, Qty To Manufacture, Manufactured Qty, Process Loss Qty, Process Loss Value, Finished Goods Value, Raw Material Value (all Float).
**BUG (VERIFIED, S5):** `query.where(...)` for item and work_order is not assigned back (lines 51-55), so the **Item and Work Order filters are ignored**. With item=NO-SUCH-ITEM it still returned 1 row (WO qty 10, produced 9, loss 1, FG value 200, loss value 20).

### 8.6 Production Analytics
Filters: company*, from_date* and to_date* (current fiscal year), range* [Weekly, Monthly, Quarterly, Yearly] default Monthly.
Rows = statuses **Not Started, Overdue, Pending, Completed, Closed, Stopped**. Columns = Status + one per period (stock_analytics period columns). WOs: docstatus 1, company, creation in range OR actual_end_date in range.
- Completed: counted in the period of actual_end_date (skipped if none).
- Others, by creation period: Not Started, Closed and Stopped count as themselves. Any other status (In Process, Stock Reserved, …) counts **Overdue** if today > planned_end_date, else **Pending**.
- Line chart, one dataset per status, with a total row.
VERIFIED: rows Not Started (Oct 27, Nov 78, Dec 3), Overdue (Oct 4, Nov 8), Completed (Oct 46, Nov 26). A "Not Started" WO past its planned end is **not** counted as Overdue.

### 8.7 Quality Inspection Summary
Filters: from_date* (−12 months), to_date* (today), status ["", Accepted, Rejected], item_code, inspected_by (User).
Rows: Quality Inspection with docstatus < 2 (drafts included), report_date between, ordered by report_date.
Columns: Id, Report Date, Status (**hidden when a status filter is set**), Item Code, Item Name, Sample Size, Inspection Type, Document Type (reference_type), Document Name (Dynamic Link), Inspected By. Donut chart [Rejected, Accepted] counts, dataset "Qty Wise Chart". VERIFIED: 1047 rows, chart 106 / 941.

### 8.8 Stock Projected Qty (`stock/report/stock_projected_qty`)
Ref Item. Roles: Item Mgr, Stock Mgr, Stock User, Sales User, Purchase User, Maintenance User, Accounts User, Mfg User. Total row on.
Filters: company, warehouse (company; subtree via lft/rgt), item_code (item_query), item_group (with descendants), brand, include_uom.
Rows: every Bin of a stock item that is enabled and not end-of-life. Columns: Item Code, Item Name, Description, Item Group, Brand, Warehouse, UOM, Actual Qty, Planned Qty, Requested Qty, Ordered Qty, Reserved Qty, Reserved for Production, Reserved for Production Plan, Reserved for Sub Contracting, Reserved for POS Transactions, Reserved Stock, Projected Qty (= Bin.projected_qty − POS reserved), Reorder Level, Reorder Qty (Item Reorder row for that warehouse), Shortage Qty (= reorder_level − projected **before** the POS deduction, when reorder_level > projected). VERIFIED for SPEC-D RM: Actual 7, Ordered 110, Projected 117.

---

## 9. Notifications, alerts, scheduled jobs touching planning
- **No "Work Order overdue / delayed" notification, indicator or scheduler exists in v16.37** (grep of manufacturing, stock reports and public/js for overdue/delayed). The WO list indicator (`work_order_list.js`) colours by status only: Draft red, Stopped red, Not Started red ("Submitted" shows orange "Not Started"), In Process orange, Completed green, Stock Reserved blue, Stock Partially Reserved orange, Cancelled gray. Default list filter: status != Stopped. Delay is visible only in reports: Production Analytics "Overdue" row (8.6), Work Order Summary "Age" column and filter, and the dashboard chart "Pending Work Order" (Age donut).
- The MPS Items grid row indicator (orange when the Start Date is past, green today, blue future) is the only "late to start" signal in planning (CODE-ONLY JS).
- Standard Notification in the Manufacturing module: **Material Request Receipt Notification** (Email, enabled, standard). Document Material Request, event Value Change on `status`, condition `doc.status == "Received" or doc.status == "Partially Received"`, recipient = document owner, subject `{{ doc.name }} has been received`. HTML body: Material Request Type, Company, then a table "Order Summary" of Item Name and Received Quantity (rows with received_qty > 0).
- hooks.py scheduler entries touching manufacturing or planning:
  - every 15 minutes: `manufacturing.doctype.bom_update_log.bom_update_log.resume_bom_cost_update_jobs`
  - daily_maintenance: `manufacturing.doctype.bom_update_tool.bom_update_tool.auto_update_latest_price_in_all_boms`
  - daily_maintenance: **`stock.reorder_item.reorder_item`**, which creates Material Requests when projected qty falls below the Item Reorder level (only if Stock Settings `auto_indent`; e-mail if `reorder_email_notify`). This is the only automatic replenishment job.
  - Nothing schedules MPS, MRP, PP or WO.
- doc_events: Stock Entry on_submit and on_cancel → `material_request.update_completed_and_requested_qty` (refreshes the MR and Bin indented_qty).
- Alerts and messages from this part: "MRP Log documents are being created in the background." (dead), "No open Material Requests found for the given criteria.", "Purchase Order {0} created", "Work Order {0} created", "Stock Reservation Entries Created", "Stock has been unreserved for work order {0}.", "Bin Values Recalculated".

---

## 10. Other planning features in ERPNext v16 not covered by Parts A (Production Plan), B (Work Order + Manufacturing Settings), C (Job Card/Workstation/capacity) or this part
| Feature | Path | Note |
|---|---|---|
| Sales Order → Work Order, Production Plan, Material Request, "Request for Raw Materials" buttons | `selling/doctype/sales_order/sales_order.py:1852 make_work_orders, :1886 make_production_plan, :1923 make_raw_material_request, :2090 get_work_order_items, :1065 make_material_request`; JS `sales_order.js:1061-1104` | Planning straight from the SO without a PP |
| Material Request (type Manufacture) → Work Orders | `stock/doctype/material_request/material_request.py:1076 raise_work_orders` | |
| Auto re-order (Material Request from reorder level) | `stock/reorder_item.py`, child `stock/doctype/item_reorder`, Stock Settings auto_indent / reorder_email_notify | daily job |
| Pick List for a Work Order (purpose "Material Transfer for Manufacture") | `stock/doctype/pick_list`, `work_order.py:3083 create_pick_list`, `material_request.py:1154` | |
| Blanket Order (long-term qty agreements) | `manufacturing/doctype/blanket_order`, `blanket_order_item` | sits in the Manufacturing module |
| Subcontracting Inward Order (customer-material job work → WO, with reservation transfer) | `subcontracting/doctype/subcontracting_inward_order*` | v16 |
| Subcontracting Order / BOM (outsourced operations) | `subcontracting/doctype/*`, workspace card "Subcontracting" | PP sub-assemblies of type Subcontract are Part A |
| Delivery Schedule (SO schedule lines read by MPS) | `selling/doctype/delivery_schedule_item` | |
| Stock Reservation (SO, WO, PP, SCO) | `stock/doctype/stock_reservation_entry`, `public/js/stock_reservation.js` | covered here (section 6) |
| Item stock-levels dashboard (projected qty on the Item and Warehouse forms) | `stock/dashboard/item_dashboard.py`, `.js` | |
| Stock Balance page and Warehouse Capacity Summary page | `stock/page/stock_balance`, `stock/page/warehouse_capacity_summary` | |
| Plant Floor + Visual Plant Floor page | `manufacturing/doctype/plant_floor`, `manufacturing/page/visual_plant_floor` | probably Part C |
| BOM Creator, BOM Update Tool, BOM Comparison Tool | `manufacturing/doctype/bom_creator`, `bom_update_tool`, `page/bom_comparison_tool` | BOM maintenance, not planning (we have no BOM) |
| Downtime Entry | `manufacturing/doctype/downtime_entry` | Part C |
| Exponential Smoothing Forecasting report | section 8.4 | covered here |

---

## 11. Bug list for this part (do not copy)
| # | Where | Bug | Evidence |
|---|---|---|---|
| 1 | Sales Forecast | Status never becomes "MPS Generated" and is not "Cancelled" on cancel. "Create MPS" stays available after an MPS is made | VERIFIED S1 |
| 2 | Sales Forecast | Generate Demand rows are lost on a saved draft (the method doesn't save, JS reload_doc re-reads the DB) | CODE-ONLY |
| 3 | Sales Forecast | Generated rows get no warehouse. uom = stock_uom although the field says sales_uom | VERIFIED |
| 4 | MPS | Delivery To Date filter in Get Sales Orders reads the wrong key, so 0 orders | VERIFIED |
| 5 | MPS | The user's To Date is overwritten on every save (NULL when there are no rows) | VERIFIED |
| 6 | MPS | Get Actual Demand with no SOs selected takes all items and customers, Closed SOs and full (not pending) qty. select_items is ignored | VERIFIED |
| 7 | MPS | Row warehouse is always the parent warehouse | VERIFIED |
| 8 | MPS | Cumulative lead time sums every component instead of taking the longest path | VERIFIED (8 days) |
| 9 | MPS | on_submit / make_mrp is dead (not submittable, method missing) | VERIFIED (programmatic submit) |
| 10 | MPS | create_mps does not carry the forecast's selected items into select_items | VERIFIED |
| 11 | MRP | Safety stock is added on every demand row | VERIFIED |
| 12 | MRP | Bucket view junk row "None" | VERIFIED |
| 13 | MRP | make_order returns None, so no route. The "select a row" message mentions "Reposting Entry" | VERIFIED / CODE |
| 14 | MRP | MPS rows only when the filter warehouse equals the MPS parent warehouse | VERIFIED |
| 15 | MRP | Ad-hoc SO items are not exploded to raw materials. item_name = item_code | VERIFIED |
| 16 | MRP | Demand vs Supply chart adds FG and RM units together | VERIFIED |
| 17 | MRP | Type of Material "" (blank option) returns no rows | CODE-ONLY |
| 18 | MRP | SO reservations, WO reservations and MR quantities are not netted | CODE |
| 19 | WO | Status "Stock Reserved" when one item has no reservation at all | VERIFIED S3-C |
| 20 | WO | "Consumed Qty cannot be greater than Reserved Qty for item {0}" shows the qty, not the item | CODE |
| 21 | PP/Bin | RM and sub-assembly reservations overwrite the same Bin field | CODE |
| 22 | Production Planning Report | SO/MR mode ignores RM stock in the default warehouse unless an RM warehouse is set. Arrival Qty = a single PO line, received POs included | VERIFIED S5 |
| 23 | Process Loss Report | Item and Work Order filters ignored. "mandatory" key not enforced | VERIFIED S5 |
| 24 | Dashboard | Several charts and cards have fixed 2019/2020 dates | CODE (JSON) |
| 25 | Stock Projected Qty | Shortage Qty is computed before the POS deduction | CODE |

---

## 12. Scenario index (all on test.localhost, all rolled back)
| ID | Script | What | Result |
|---|---|---|---|
| S1 | specd/s1.py | Forecast → Create MPS → Get SOs → Get Actual Demand → MRP detailed, bucket, type filter → make_order → SF cancel | 1.4, 2.3, 4.5 |
| S1b | specd/s1b.py | MPS with no SO, Closed SO, warehouse mismatch, ad-hoc SO, programmatic submit | 2.3, 4.5 |
| S1c | specd/s1c.py | Company mismatch message, create_mps from a draft, Weekly dates, negative qty | 1.4, 2.3 |
| S2 | specd/s2.py | Bin through receipt, SO, MR, PO, PP, WO, transfer, manufacture ×2, stop/resume/cancel, MR stop | 5.5 |
| S3 | specd/s3.py | WO reservation full, partial, unreserve/reserve, two-item status bug, PP→WO reservation transfer | 6.4 |
| S4 | specd/s4.py | BOM Stock Analysis, Production Planning Report, Production Analytics, QI Summary, Stock Projected Qty | 8.x |
| S5 | specd/s5.py | Process loss WO + Process Loss Report filter bug; Production Planning Report RM-warehouse and arrival bugs | 8.2, 8.5 |
| S6 | specd/s6.py | MRP lead time with FG mfg time 0, Daily/Weekly/Monthly buckets on Release Date, make_order errors | 4.4, 4.5 |
| check | specd/verify.py | After all runs: 0 SPEC-D items, 0 MPS, 0 SRE, enable_stock_reservation still 0 | clean |
