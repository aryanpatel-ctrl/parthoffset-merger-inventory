# Our ERP compared with ERPNext (2026-12-01)

The owner asked whether our app is built like a professional ERP such as ERPNext: masters, database schema and the way documents work. Four read-throughs compared ERPNext's code (`~/Desktop/erpnext`, commit 4b112a5f8d, 2026-11-16) with ours. Every claim about our side was checked in the code or with read-only queries on `parthoffset_dev`. Nothing was changed.

The owner's deliberate choices were left alone: no BOM, no Production Plan, no cost on screens yet, no purchase or sales invoice (accounts are in the other software), Gate Entry and Review as real factory steps, gang jobs, and old screens keeping their look.

## Size

| | ERPNext | Ours |
|---|---|---|
| Masters | 168 | about 35 master tables |
| Documents (submittable) | 83 | 34 document types |
| Child tables | 254 | about 60 line tables |
| Settings pages | 31 | one `settings` table (plant → company → tenant) |
| Total | 536 doctypes | 170 tables |

ERPNext is bigger because it covers accounts, CRM, HR, projects, assets, POS, support and many countries. For the parts a printing and carton factory uses, ERPNext has about 60 masters that matter; the table in section 2 compares them.

## 1. Short answer

**The core engine is professional, and in places stricter than ERPNext:**
- **Stock ledger.** Rows can't be changed or deleted, even by the app's own database user. A mistake is undone by a reversal document. A database check stops stock going below zero. Every posting carries a key that stops a double click posting twice. QC stock is a stock type inside the ledger. A check on dev found every balance equal to the sum of its movements, with 0 mismatches.
- **One document registry.** Every document has one numbering system (per company and financial year, no gaps), one state machine, one change log, comments, connections, approval rules by amount, and a rule that you can't cancel a document while something made from it is still open.
- **Links between documents, row by row**, with quantity checks at every buying step (MR → RFQ → Quote → Award → PO → Gate Entry → GRN → Return). This is the same as ERPNext.
- **Multi-company safety.** All 169 company tables have row-level security turned on and forced, and every foreign key carries the tenant.

**Where we are not professional enough:**
1. **Masters are flat and partly free text.** ERPNext keeps groups as trees (Item Group, Warehouse, Customer Group) and keeps choice values in masters (Item Attribute, Workstation Type, Manufacturer). We have no trees. Paper quality and mill are typed text: 434 paper items come from only 93 real quality/GSM/mill families, with 30 spellings of quality and 23 of mill. Machine type, plate type and die type are also free text.
2. **The database does not enforce everything the code assumes:**
   - Document status is a text column with no list of allowed values.
   - The operation code on routing steps and operation cards links to nothing: all 32 routing steps point to an operation with no master row.
   - 242 foreign keys have no index.
   - 10 array columns hold ids the database can't check.
3. **Progress figures are worked out on every read instead of stored.** ERPNext stores per-received, per-delivered and produced quantity on the document. We work them out each time, and some statuses (MR "partly approved", "received", "partly issued") exist only in the browser. Lists will slow down as data grows, and reports can't filter on them.
4. **A few ERPNext features a printer needs are missing:**
   - Material the customer supplies (customer board)
   - Repack or convert (reel to sheets)
   - A document to correct a stock value
   - GST rate by HSN code
   - Dated customer prices
   - Payment terms with credit days
   - Racks and bins inside a store
   - Supplier contacts

**Why it came out like this:** we built one feature at a time from the old app's screens and data. The old Mongo data had quality and mill as free text, and the data move kept it that way. Each feature was built to work and be safe (ledger, rights, tenancy), but the master design was never lifted to ERPNext's tree and attribute pattern as a whole. That is the part to fix now.

## 2. Masters, one by one

| ERPNext master | Ours | Verdict | Note |
|---|---|---|---|
| Company | `companies` | Same | |
| Item | `items`, with `item_type` and `attributes` jsonb | Partly | No image, barcode, weight, end of life, or per-item batch and QC flags |
| Item Group (tree) | `item_type`, a check list of 6 values | Different | Fixed in code; no tree; users can't classify (Board → FBB → WFBB) |
| Item Attribute / Variant | `attributes.quality` and `.mill` as free text | **Missing** | 30 quality and 23 mill spellings in dev |
| Manufacturer | `attributes.mill` as text | **Missing** | |
| UOM | `units` | Same, better | Decimals, aliases and item types per unit |
| UOM Conversion Factor | `unit_conversions` | Same | |
| UOM Conversion Detail (per item) | `item_uoms` | Same, better | Ream and Kg worked out from GSM and size |
| Item Default | `material_storage_policies`, `material_planning_policies` | Different, richer | Per plant, with fallback per item type. **No default purchase unit on the item** |
| Item Reorder | `material_planning_policies` | Different, richer | Dated, with safety stock and MOQ. Per company or plant, not per location |
| Item Supplier | `supplier_material_terms` | Partly | `purchase_uom` has no FK; no supplier part number |
| Item Customer Detail | `products` belong to a client | Partly | No customer's own part code |
| Item Price / Price List | `products.rate` (one rate), `items.rate` | Partly | No validity dates, no quantity slabs |
| Item Tax Template / HSN | `items.hsn_code` text, `items.gst_rate` | Partly | Only 5 of 3,716 items have a GST rate; the rest use one setting |
| Item Barcode | – | Missing | |
| Brand | – | Missing | A client's brands |
| Warehouse (tree) | `storage_locations`, flat per plant | Partly | No rack or bin, no parent |
| Warehouse Type | `storage_locations.kind`, a check list | Different | OK: the code relies on it |
| Batch | `stock_batches` | Same, better | Parent batch, expiry, retests |
| Customer | `clients` + `client_addresses` | Partly | No group, no payment terms, one contact |
| Customer Group / Territory | – | Missing | For sales reports |
| Supplier | `suppliers` | Partly | One text address, one contact; item types as an array; no "hold, no new PO" flag |
| Supplier Group | `suppliers.item_types` array | Partly | |
| Payment Terms Template | `reasons` of kind `payment_term` | Different | Words only: no credit days, no portions |
| Terms and Conditions | text on RFQ and PO | Missing | No reusable master |
| Holiday List | `plant_holidays` | Same | Per plant only, not per machine |
| Department | `departments`, flat | Partly | ERPNext's is a tree |
| Designation | `designations` | Same | |
| Employee | `floor_people` + `users` | Partly | `floor_people.role` is text with no FK |
| Workstation | `machines` | Same, richer | Printing fields |
| Workstation Type | `machines.machine_type` free text | **Missing** | |
| Operation | built-in codes in code plus `operation_types` (2 rows) plus `operation_requirements` | Different | No FK from routing steps, operation cards, plan steps or QC check lists |
| Routing | `routings` + `routing_steps` | Same | |
| Quality Inspection Template | `qc_check_lists` | Same | `category_ids` jsonb has no FK |
| Quality Inspection Parameter | text inside check-list rows | Partly | No shared parameter master |
| Naming Series | `number_ranges` + `master_code_counters` | Same | |

**Patterns:**
- **Disable, don't delete:** same as ERPNext or better. Masters only go inactive, and old documents keep them.
- **Audit history:** same or better. The append-only `change_log` records field changes, reasons and impersonation.
- **Trees:** missing everywhere. That is the biggest pattern difference.

## 3. Stock engine

| Area | ERPNext | Ours | Verdict |
|---|---|---|---|
| Ledger | Stock Ledger Entry; cancel writes reverse rows | `stock_movements`, which the app user can't change; reversal documents | Same, stricter |
| Balance cache (Bin) | actual, reserved, ordered, indented, projected qty | `stock_balances`: quantity and value only. Others worked out each time | Partly |
| Negative stock | Setting | Never allowed (database check plus later-movement check) | Stricter |
| Batches | Batch + bundle | Batch is part of the balance key | Same |
| Warehouses | Tree | Flat locations per plant | Partly |
| Reservations | Stored rows | Holds worked out each time (firm holds, pegs) | Different: can't drift, but SQL can't see them |
| Valuation | FIFO, moving average or LIFO | Moving average per lot | Partly |
| Back-dated posting | Re-values every later entry | Quantity checked against later movements, but **value uses today's average**; no repost | **Missing** |
| Period close | Frozen date, a role allowed to back-date, closing snapshot | `stock_period_closes` and an open window; **no right controls back-dating**, no snapshot | Partly |
| Stock reconciliation | Sets quantity and rate | Counts → adjustments with approval; **quantity only** | Partly |
| Repack / convert | Stock Entry purpose | – | **Missing** (reel → sheets, cut leftovers) |
| Customer-provided material | MR type and item flag | – | **Missing** |
| Reorder automation | Raises MRs automatically | Policy flag saved; nothing acts on it (owner parked this) | Parked |
| Quality inspection | QI blocks submit | QC is a stock type in the ledger | Stronger |

**Integrity:**
- Only the ledger service writes stock. The data move's bulk load is the one exception, and it matches by construction.
- **But no database rule ties a balance to its movements.** The app user can still UPDATE and DELETE `stock_balances`.
- The daily reconcile job runs only when `SCHEDULER=true`, and the default is false.
- A ledger row doesn't say which document line it came from. On job KETO-A-69148, ink used on OPC-2026-27-0012 shows 0.096 in the ledger against 0.064 issued on the MR line, and without the link we can't tell which is right.
- **Direct postings skip approval.** Opening stock, issue and scrap can be posted with only the `stock_post` right. 4 such documents exist in dev.

## 4. How documents work

| Area | ERPNext | Ours | Verdict |
|---|---|---|---|
| States | `docstatus` 0/1/2 on every document | One `documents.status`, one state machine per type; about 40 different status words across 31 types; edit lock after submit checked separately in each service | Partly |
| Amend | Cancel → copy as `-1` | `amended_as` + amendment number. **Bug, confirmed:** `PO-2026-27-0001` is amended as `PO-2026-27-2`, and `MR-2026-27-0012` as `MR-2026-27-13`. All number ranges use `{FY}`, so every amendment gets a wrong number. Order, SOB, ArtWork and Job Sheet "restore" a cancel instead (ERPNext never does) | Partly + bug |
| Numbering | Naming series | `number_ranges`, per company and financial year, no gaps | Same |
| Progress roll-up | `per_received`, `per_delivered` stored | PO lines store received qty. MR, Order and CPO progress worked out on read; some statuses only in the browser | Partly |
| Row links | prevdoc on every row | Same, all foreign keys | Same |
| Quantity checks | Every step | Every step | Same |
| Over-receipt | Global, per item, and a role that may exceed | Global per company or plant only | Partly |
| Hold / Close / Reopen | PO and SO | PO yes; **Order and CPO have no hold; CPO never reaches "completed"** | Partly |
| Approval | Workflow + Authorization Rule | `approval_rules` by amount, company/plant and steps | Same (good) |
| Comments / timeline / connections | Yes | Yes | Same |

**Chains:**
- **Buying:** MR → Review → RFQ → Quote → Quotation Review → PO → Gate Entry → GRN → QC → Return / Debit Note. This is ERPNext's chain plus factory steps. The limits ERPNext doesn't have:
  - One PO per GRN, and one per Gate Entry.
  - A direct PO can draw from one MR only.
  - A PO has one delivery date, not one per line.
- **Selling:** Customer PO → Order per line → SOB → ArtWork → Job Sheet → Job Card → Dispatch → Customer Return. Two gaps:
  - **The dispatch challan number is typed by hand.** A GST delivery challan needs an automatic series per financial year.
  - The Customer PO never rolls up to "dispatched".

## 5. Manufacturing

Most of ERPNext's Work Order and Job Card behaviour was matched after the 2026-11-15 review:
- statuses
- one card per operation
- Start, Pause and Resume with a timer and operator
- quantity gating between steps
- process loss and leftovers return
- stopped jobs releasing holds
- job work as subcontracting
- downtime
- FG through QC

**Still not done from that review:**
- **W9:** the job page doesn't show the received/lost bar or actual start, end and lead time. The API already returns them.
- **J6:** the Operation Cards list has no expected start/end column.
- **J4, partly done:** machine hours have no weekday and no holiday list per machine.

**Other differences:**
- No **Workstation Type** master; machine type is free text.
- Operation codes link to no master.
- Produced and transferred quantities are worked out on every read, so lists will slow as data grows.
- Quality inspection is split across 4 tables (GRN, batch, in-process, FG). ERPNext has one, with a reference type. The rules match; only the data model differs.
- No setting to make time logs required.
- No customer-supplied board.

## 6. Database design conventions

| Check | Result |
|---|---|
| Primary keys | All 170 tables ✔ |
| Tenant isolation (RLS) | All 169 tenant tables enabled and forced ✔ |
| Float/real for money or qty | None ✔ |
| Status with a fixed list | `documents.status` has **no** check; 7 active/inactive columns have no check; 38 type/kind/mode text columns have no check |
| Foreign keys without an index | **242 of 469** |
| `*_id` columns with no FK | 87; plus 10 uuid arrays |
| Line tables without a row order (`idx`) | 28 of 60, e.g. quote lines, job card products, GRN inspection lines |
| `created_at` / `updated_at` / `created_by` / `updated_by` | Missing on 70 / 112 / 99 / 163 tables. Document headers are covered by `documents` and `change_log` |
| Quantity types | 14 different numeric sizes. Order → dispatch → return uses integer, production → FG uses numeric(14,3) |
| Edit-conflict check | 12 document tables; no manufacturing document |

## 7. What to do, ranked

**Bug, fix now:**
1. Amendment numbers with `{FY}` patterns: number the copy `<original>-1`, `-2`, following the `amended_as` chain. The GRN amendment too. Add a test.

**Database strength (no screen change):**

2. `stock_balances` kept by a trigger from `stock_movements`; take UPDATE and DELETE away from the app user; `SCHEDULER=true` on live, with an alert when the daily check finds a difference.
3. A source line on every ledger row (`source_doc_type`, `source_line_id`), so issued qty can be checked against the ledger.
4. Allowed statuses as data (`doc_type_statuses`) with an FK from `documents`; checks on the 7 status and 38 kind columns.
5. Indexes on the 242 unindexed foreign keys. Join tables or triggers instead of the 10 id arrays.
6. One number standard (qty numeric(18,3), money (18,2), rate (18,4)); order → dispatch quantities to numeric.
7. A row order on the 28 line tables; an `updated_at`/`updated_by` trigger; the edit-conflict check on job and receipt edits.

**Masters like ERPNext:**

8. **Paper families:** a Paper Quality and Mill master; items link to it; `items.template_id` groups each quality/GSM/mill family; a migration cleans the spellings.
9. **Item Group tree** beside `item_type`: users classify freely, groups carry defaults (receiving location, GST), and the code keeps its 6 fixed types.
10. **One Operation master** (built-ins as rows) with FKs from routing steps, cards, plan steps and QC lists. A **Machine Type master** with an FK from machines, plus plate and die type from masters.
11. **HSN / GST master**, so the PO's GST comes from HSN → item → setting.
12. **Payment Terms with credit days**, linked from supplier and client.
13. **Contacts and addresses** for suppliers and clients (PO contact, accounts, dispatch).
14. **Racks and bins:** `storage_locations.parent_id` and `is_group`; posting only to the lowest level.
15. A default purchase unit on the item (Ream or Kg on RFQ and PO).

**Flow features:**

16. **Dispatch challan number from a series** (`{FY}/D/{#####}`), with a setting to allow typing it during go-live.
17. Customer PO roll-up (partly dispatched, completed, closed) and **Hold** on Order and CPO.
18. GRN and Gate Entry across several POs from one supplier; delivery date per PO line; direct PO from several MRs.
19. Stored progress columns (per received, per issued, per dispatched, produced) instead of browser-only statuses.
20. Over-receipt % per item, plus a right that may exceed it with a reason (paper by the Kg).
21. Stock: a right for back-dating; a value-correction adjustment; a reel-to-sheet conversion; customer-supplied material (owner question).
22. Manufacturing: finish W9 and J6; machine weekday hours and holidays; a setting that requires time logs (off by default).

**Not recommended:**
- Accounts, cost or a sales quotation (owner choices).
- A configurable Workflow builder: approval rules already give the configurable part.
- Allowing negative stock.

## Owner questions

1. **Customer-supplied board:** do clients send their own board or paper, to be kept at no value and used only on their jobs?
2. **Reel to sheet:** do you buy reels and cut them to sheets in-house?
3. **Dispatch challan number:** should it be automatic from now on?
4. **Customer prices:** do they change with quantity or by date, and should the CPO pick them up?
5. **Back-dating stock:** may every store user back-date, or only some?
