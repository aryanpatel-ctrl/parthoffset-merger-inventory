# Phase 1 specification: configuration foundation and Material Master

Status: approved by the owner, 2026-11-06. Being built.

## Goal

Give every bought item one place that says how it is planned and bought, for each plant, with dates, so later phases read configuration instead of guessing.

**Phase 1 changes no job, no MR and no purchase.** With nothing new entered, every screen and every figure stays as it is today. Only MRP (phase 9) and requisitions (phase 10) act on the new fields.

## Starting point

We work on our own database, `parthoffset_dev`, made by the migrations. It holds the company, plant, storage locations, roles and departments, taken from UAT, and no items, suppliers or documents. UAT stays a read-only source of information. Items, suppliers, policies and rules are entered by us, by screen or Excel, so each record is deliberate from day one.

Two design points stay, because any real factory needs them:
- Hundreds of ink shades can't be set up one by one, so policy has a default for a whole item type.
- Paper names must stay clean as they are entered, so the Paper form warns on a near-identical name.

## 1. Material planning policy

Extend the existing table instead of building a second one: `item_reorder_rules` is renamed `material_planning_policies`, keeping its rows.

| Field | Type | Rule |
|---|---|---|
| `company_id` | required | As today |
| `plant_id` | optional | Empty: the whole company |
| `item_id` | optional | One of item or item type |
| `item_type` | optional | Default for a whole type |
| `buying_type` | optional | `job_specific`, `common_stock`, `replenishment`. Empty: today's behaviour |
| `reorder_point` | optional | Was `reorder_level`. Empty: not watched. Item rows only |
| `reorder_qty` | optional | As today |
| `safety_stock` | optional | Zero if empty |
| `lead_time_days` | optional | Empty: `DEFAULT_LEAD_TIME_DAYS` (7) |
| `moq` | optional | Minimum to buy |
| `pack_multiple` | optional | Empty: the item's own `packing` |
| `preferred_supplier_id` | optional | Default supplier |
| `auto_requisition` | yes/no | Off by default. Read from phase 10 |
| `effective_from` | date | Required |
| `effective_to` | date | Empty: open |
| `status`, audit fields | as today | |

**Each figure comes from the most specific row valid that day that has it, most specific first:**
1. This item at this plant
2. This item for the company
3. This item type at this plant
4. This item type for the company
5. None: today's behaviour

Only a row valid on the date asked is considered. One pure rule, `policyFor`, decides this, and every reader uses it.

**Rules:**
- A type-level row can't hold a reorder point, or every Pantone shade would be watched.
- Figures can't be negative, and a pack multiple must be above 0.
- The table allows one row per company, plant, item or type and start date, and no overlaps.

**Existing rows:** a clean database has none. The rename keeps any rows a copy may hold, as item rows for the whole company with `effective_from` set to the migration date, so the migration is safe anywhere.

## 2. Changing a policy over time

Applies to policies and supplier terms. Approval rules get the same dates, used from phase 10.

- A change with a new start date closes the old row the day before, in one transaction.
- A start date in the past is refused.
- A correction on the row's start day edits that row, and the audit keeps the old value.
- History is never deleted. Removing a policy sets `status` to deleted.
- Dates are read in the company's time zone.
- From phase 7 a job freezes the policy it used in its snapshot, so a later change can't touch it.

## 3. Supplier terms

New table `supplier_material_terms`: what one supplier sells one item as.

| Field | Rule |
|---|---|
| `company_id`, `supplier_id`, `item_id` | Required |
| `pack_size`, `moq`, `purchase_multiple` | Optional |
| `purchase_uom` | Must be one of the item's units |
| `lead_time_days` | Optional |
| `effective_from`, `effective_to`, `status` | As section 2 |

Reading order for later phases: supplier terms, then planning policy, then the item. Nothing reads this table in phase 1 beyond its own screen. The first reader is the requisition in phase 10.

## 4. Items

No new item master and no new columns are needed for planning.

| Item | How it is set up |
|---|---|
| Film | `films` type, stock unit Kg set on each item (the type's default is Nos), Roll as a purchase unit |
| Glue, chemicals | `ink` type (Ink & chemical), kind `chemical`, Kg, Floor Inventory |
| Blank CTP plate | `other` type, Nos, Store Inventory |
| Packing | `packing` type |

**Paper names:** the Paper form warns when a new quality differs from an existing one only by case or spaces.

**QC, batch and expiry flags:** left out of phase 1. Every receipt goes through QC and batches today, and shelf life already gives expiry. A "QC not required" path changes receiving, and MRP doesn't need it. Add it only when the factory really wants it.

## 5. Screens

| Screen | What changes |
|---|---|
| Reorder Levels (the Low Stock page and `ReorderRuleDialog`) | Becomes Material Planning Policy, with the new fields, plant, dates and history. Low Stock itself stays |
| Item form | Shows the policy that applies today and where it came from (read only) |
| Supplier Terms | The existing screen (Inventory, `/inventory/supplier-terms`): its Item Terms tab now reads and saves the real table. Rate Contracts stay refused |
| Excel | Download and upload for policies, and for the first load of items |

Upload checks every row first. Any bad row stops the whole file and is listed, so a file never half loads.

## 6. Rights

Policies stay under `stock_read` and `stock_update`, as reorder levels are today, checked per plant, or per company for a whole-company row. Supplier terms use the supplier master's rights, and the screen's `supplierTerms_manage` maps to `supplier_update`. No new rights.

## 7. Code

| Part | Change |
|---|---|
| New | `stock/domain/planning-policy-rules.ts`: `policyFor`, value checks, version rules |
| `ReorderService`, compat reorder controller, `masters-reader`, `stock-view.service`, `compat-items` | Read the renamed table, same answers |
| `MrService.lotOf` | Reads `policyFor`, so `buyLot` gets its pack, and MOQ if entered |
| `buyLot` | Adds MOQ. No MOQ: same result as today |
| `data-move/steps/items-suppliers.ts` | Writes the new table |
| New | Supplier terms service, compat controller, screens |

Settings for plate sourcing, release policy and rate age are not added here. Each comes with the phase that first reads it.

## 8. Build steps

1. `policyFor` and its rules, with unit tests.
2. Rename and extend the table, move the rows, all readers on `policyFor`. Proof: existing tests unchanged.
3. Versioning: new start date, closing the old row, history.
4. Policy screen.
5. Item-type defaults.
6. Excel download and upload.
7. Supplier terms.
8. Paper form warning.
9. First real items entered in `parthoffset_dev`.

## 9. Acceptance tests

- With no new data, Low Stock, the Buying List, MR figures and `buyLot` give the same results as before.
- The most specific valid row wins, in all five levels of section 1.
- A row outside its dates is ignored, on the day before and the day after.
- A new version closes the old one, and both stay readable.
- A past start date is refused. Overlapping rows are refused, also when two people save at once.
- A reorder point on a type-level row is refused.
- A database holding reorder rules keeps them through the migration, with the same figures.
- The migration runs on a clean database with no rows.
- A file with one bad row loads nothing and names that row.
- A Vapi-only user can't change an Ahmedabad policy or a company-wide one.
- Film set up in Kg with Roll as its purchase unit converts correctly on an MR and a PO.

## 10. Needed from the owner

None of this stops the build. Each is real data only the factory has, and it can be entered at any time.

| Input | Until then |
|---|---|
| First paper, ink, film, glue and blank plate items | Those materials aren't planned |
| Ink pack size, for example the 200 Kg tin | Pack stays empty, so the exact need is bought |
