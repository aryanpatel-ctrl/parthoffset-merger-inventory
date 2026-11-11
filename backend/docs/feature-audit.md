# Feature audit against the final architecture

Started 2026-11-06. Each feature is checked one at a time, in the order of the owner's final architecture, starting from the first. A feature passes only when all six layers below hold and it has been used on real data in `parthoffset_dev`. Running without an error is not a pass.

## The six layers

| Layer | The question |
|---|---|
| Data modeling | Do the tables hold everything the architecture asks, each fact in one place, with the right links? |
| Schema management | Are keys, constraints, tenant isolation and migrations in place, so the database itself refuses bad data? |
| Data management | Can the data be created, changed, deactivated, kept in history, and audited? |
| Data processing | Do the backend rules calculate what the architecture says, with one calculation for each thing? |
| Data communication | Does an API exist for each action, with rights, clear refusals and events to other modules? |
| Data presentation | Can a person see and do it on a screen, in the right place, with the right words, and does each control work? |

Marks: **OK**, **Part**, **Missing**, **Not needed**.

## Features

| # | Feature | State |
|---|---|---|
| 1 | Organisation and plant | **Passes** (scheduling parts left; Dispatch and Tooling Store added) |
| 2 | Material Master | **Passes** (see below) |
| 3 | Material Planning Policy | **Passes** (Max, lot sizing, review added) |
| 4 | Supplier and purchasing master | **Passes** with working supplier names (see below) |
| 5 | BOM | **Removed** 2026-11-11 (owner: no BOM; see below) |
| 6 | Consumption rules | **Passes** (see below) |
| 7 | Operation master | **Passes** (see below) |
| 8 | Work centre and machine | **Passes** (see below) |
| 9 | Routing | **Passes** (versions come with phase 3) |
| 10 | Tooling | **Passes** for what exists; plate kinds, location, condition come with phase 5 |
| 11 | Approval policy | **Passes** with limits (see below) |
| 12 | System settings | **Passes** (see below) |
| 13 | Customer PO and Orders | **Passes** (see below) |
| 14 | SOB | **Passes** (see below) |
| 15 | Artwork | **Passes** (final flow step 4) |
| 16 | Job Sheet and PDF checks | **Passes** (see below) |
| 17 | Job Card | **Passes** (final flow step 8) |
| 18 | Planned operations | To check |
| 19 | Firm Job Material Demand | To check |
| 20 | Estimated demand | To check |
| 21 | MRP and proposals | To check |
| 22 | Purchase Requisition | To check |
| 23 | RFQ and quotation review | To check |
| 24 | Purchase Order | To check |
| 25 | Gate Entry, GRN, QC, ledger | To check |
| 26 | Reservations and pegging | To check |
| 27 | Material Planning Workbench | To check |
| 28 | Release | To check |
| 29 | Scheduling | To check |
| 30 | Material Issue, Return, WIP | To check |
| 31 | Production entries | To check |
| 32 | Floor consumption | To check |
| 33 | Job work | To check |
| 34 | Product streams | To check |
| 35 | FG receipt, final QC, rework | To check |
| 36 | Dispatch | To check |
| 37 | Job close | To check |
| 38 | Job cost | To check |

## 1. Organisation and plant

**Result 2026-11-06: passes, with two parts left for scheduling.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | Company, plant, storage location and shift hold what is needed; location kinds replace a warehouse table. Left: shift working days and holiday calendar, with scheduling (the owner decides when). Company currency is left out until a second currency is real |
| Schema management | OK | Unique codes, composite tenant keys, checks on location kind and shift times, one WIP per plant, forced row security, all by migration |
| Data management | OK | Name, GSTIN, time zone and address can be changed, and plants, locations and shifts deactivated and activated, all in the audit log. Codes and a location's kind stay. A plant or location holding stock can't be deactivated, nor the last active plant. A company can't be deactivated: nothing needs it yet. No number ranges are set, so documents use their default patterns |
| Data processing | OK | GSTIN sets the state code; time zone and financial year are checked; numbering has no gaps or duplicates. WIP is made the first time a document needs it (`wipOf`) |
| Data communication | OK | `/admin/org` and `/compat/admin/inventory/organisation`, `/inventory/shifts`, with rights, refusals and 404 for another company's ids |
| Data presentation | OK | Settings, Organisation and Shifts. A browser test uses every control, and refusals are shown |

**On `parthoffset_dev`:** FG location added through the screen. Deactivating Main Store, holding 1,000 sheets, was refused.

## 2. Material Master

**Result 2026-11-06: passes, with three limits below.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | One item master with one identity across locations, stock unit, purchase units with factors, Store or Floor mark, shelf life. The item type is broader than the architecture's categories: glue and chemicals sit under `ink`, and foil, coating and blank plates under `other`. Consumption unit lives on `material_rules`. QC, batch and expiry flags are left out by decision |
| Schema management | OK | Unique codes, type and status checks (added in this audit), Store or Floor check, purchase units keyed to the item, forced row security |
| Data management | Part | Create, change, deactivate and activate, audited. An item can still be made by typing a new name on an MR or PO line: that stays until requisitions replace those forms (phase 13) |
| Data processing | OK | Unit conversion by `toStockUnits` (2 Roll = 50 Kg in the test), code patterns per type, type details checked |
| Data communication | OK | `/admin/items`, the Paper and Ink routes, and `/inventory/other-items` with rights and refusals |
| Data presentation | OK | Paper, Ink And Chemical and the new Other Materials. A browser test uses every control of the new screen. Paper and Ink forms have their own older tests |

**Gap closed:** Film, Packing and Other had no screen at all. **On `parthoffset_dev`:** test film FLM00001 added with 1 Roll = 25 Kg, and Planning Policy finds it.

**Limits to decide later:**

1. A category field, if BOM or MRP must tell glue from chemicals or foil from plates. Decide in phase 2.
2. The Ink form has no way to mark an item as a chemical, so glue reads as an ink in reports.
3. Items typed on MR and PO lines, until phase 13.

## 3. Material Planning Policy

**Result 2026-11-06: passes, once a real bug was fixed.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | Buying type, reorder point and quantity, safety stock, lead time, MOQ, pack, supplier, auto requisition, dates, per item or type and plant. Early-buy permission comes with phase 8 |
| Schema management | OK | One live version per start date, figure, date and buying type checks, foreign keys, forced row security. Overlapping dates are stopped by the save's lock and rule, not by the database |
| Data management | OK | Versions with history, audited, removal keeps the row, Excel in and out |
| Data processing | OK | `policyFor` gives each figure from the most specific row. The list, its MR and the MR form's hint now use one calculation, `suggestionOf` |
| Data communication | OK | `/inventory/planning-policies` with rights, and a whole file refused on one bad row |
| Data presentation | OK | Planning Policy: search, history, change, remove, Excel all used in a browser test. Plant choice is tested on the service, because the browser test has one plant |

**Bug found and fixed:** on an item with a reorder level, the Buying List ignored the policy's pack, MOQ and inherited lead time. A 30 Kg suggestion stayed 30 instead of 40.

**Used by later phases, stored only for now:** buying type and safety stock (phase 9), preferred supplier and auto requisition (phase 10). A plant's own reorder point is not read by the Buying List, which is company-wide, until MRP in phase 9.

## 4. Supplier and purchasing master

**Result 2026-11-07: passes.** Every bought type now has a supplier. The four new suppliers carry working names, not real companies. Commercial terms come with phase 10.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | Supplier details, GST, contacts, payment terms, item types and roles are held. Supplier terms hold pack, MOQ, multiple, unit and lead time. Missing: rate, currency, rate validity, quality requirements, delivery terms and approved-supplier status |
| Schema management | OK | Unique code and tenant keys, forced row security, checks on roles and status (status added in this audit), and on `supplier_material_terms` |
| Data management | OK | Create, change, deactivate, audited. Terms are versioned |
| Data processing | Part | RFQs go only to suppliers of the item's type, and terms are saved but nothing reads them until phase 10 |
| Data communication | OK | Supplier routes, and terms on `/inventory/supplier-terms/items` with rights |
| Data presentation | OK | Supplier and Supplier Terms screens. Supplier Terms gained a start date, From, To and State columns, and Show history, all used in a browser test |

**On `parthoffset_dev`, suppliers by item type:**

| Item type | Suppliers marked |
|---|---|
| Paper | 4 |
| Ink, with glue | 3 |
| Film | 1 |
| Packing | 1 |
| Other, with blank plates | 129 |
| None at all | 96 (the tooling vendors, which sell no material) |

**Added 2026-11-07, chosen by Claude at the owner's request:** Film Supplier (PARS0137), Ink and Glue Supplier (PARS0138), Blank Plate Supplier (PARS0139), Packing Supplier (PARS0140), each linked by Supplier Terms to its items: the test film, Cyan and Pasting Glue, Blank CTP Plate, Corrugated Packing Box. Their details are test values the owner asked for: address, phone, contact and pack, MOQ and lead time are made up, and each email is the owner's, patelaryan2707@gmail.com. They are unregistered for GST, so they have no GSTIN.

**Checked on the real route:** the RFQ screen's list shows only suppliers marked for the type, and now gives 1 for film, 1 for packing and 3 for ink. The service alone is looser: it refuses only a supplier marked for another type.

**Left, with phase 10:** rate, currency, validity, quality, delivery terms and approved status.

## 5. BOM

**Removed 2026-11-11 (owner: "in our flow we do not need BOM").** Screens, routes, rights and tables are gone (migration 0124). What follows is the audit as it was; a job's materials now come from the Job Sheet, the imposed PDF and the approved material rules.

**Result 2026-11-07: passes as a master.** Used on real data in `parthoffset_dev`. Nothing reads it yet: the SOB and Job Sheet pick a BOM in phase 3, and demand uses it in phase 7.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | Header, versions, material lines, alternatives, process defaults in the SOB's shape. Applies to a product, a category, or all, optionally one plant |
| Schema management | OK | Unique code and version, checks on basis, quantity and dates, tenant keys, forced row security (migration 0100) |
| Data management | OK | Draft, technical review, pending approval, approved, superseded, cancelled. Only a draft changes. A change is a new version. Audited |
| Data processing | OK | Approval needs lines, quantities, active items and each item's own units. Approving closes the version before it |
| Data communication | OK | `/inventory/boms`, with rights per step, approval rules (type BOM), Excel for the list and lines, Save as BOM |
| Data presentation | OK | BOM list and form under Master, Save as BOM on a completed Job Sheet. An approved version has nothing to edit |

**Corrected 2026-11-07 after the owner's review:** paper and ink could not be calculated by the job, so a fake rate was needed to approve; rates could not be entered per 1,000; lines had no conditions; a version's routing had no box. All four are fixed. A BOM's document sits at a plant even when the BOM applies to all, because rights are held per plant.

**Not read yet:** line conditions and BOM rates reach a job's quantities in phase 7. Version conditions already decide which BOM an SOB is offered.

**On `parthoffset_dev`:** BOM-2026-0001 was saved from job 261030-G. Version 1 used a fake paper rate and is superseded. Version 3 is approved through the screens: paper by the job, glue 2.5 Kg per 1,000 only at GSM 300 to 400 (a test rate), standard routing.

## 6. Consumption rules

**Result 2026-11-07: passes as a master.**

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | Operation, option, item, 7 bases, quantity, unit, waste %, dates, approval. `per_kg` goes by the weight of the job's sheets, not of finished pieces, which the ERP does not hold |
| Schema management | OK | One live rule per date and approval state, checks, row security |
| Data management | OK | Add, change, approve, deactivate, history. A change of an approved rule is a new draft, and the rule in force runs until that is approved |
| Data processing | OK | Only approved rules in force are read. With nothing new entered, a Job Card's MR is as before |
| Data communication | OK | `/inventory/material-rules`, rights including `materialRule_approve` |
| Data presentation | OK | Material Rules under Master, with Excel out. Excel in is for BOM lines, not rules |

**On `parthoffset_dev`:** a glue rule was read by no job as a draft, approved, changed into a second row, then deactivated. Four test rates are now approved at the owner's request (film, glue, blank plate, packing box), marked Test rate, not measured. New Job Cards' MRs read them.

## Storage policy (new, from the Master Data blueprint)

**Result 2026-11-07: master passes; nothing reads it yet.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | `material_storage_policies`: per plant, for one item or a whole type: receive into, issue from, allowed locations, conditions, floor Min and Max, store that fills the floor. Whether an item may sit on the floor stays its Store or Floor mark, kept once |
| Schema management | OK | One live row per item or type and plant, checks, tenant keys to plant, item and locations, forced row security. Allowed locations are a list, checked by the service, not by foreign keys |
| Data management | OK | Add, change, remove keeping the row; each change in the audit log |
| Data processing | Part | `storagePolicyFor` reads item then type. GRN, Material Issue and transfers do not read it yet: they keep asking the place, and the screen says so |
| Data communication | OK | `/inventory/storage-policies`, stock rights, refusals |
| Data presentation | OK | Storage Policy under Settings; a browser test uses every control |

## 7. Operation master

**Result 2026-11-07: passes.**

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | Fixed list of 16 in code, with stage, units, sides and tools. Gang separation added; no job asks it until phase 5. Plate Making stays tooling work, as decided |
| Schema management | OK | Machine, routing step, material rule and standard checks all carry the new code (migration 0099) |
| Data management | OK | Reasons and standards are added, changed and removed on screens; a removed standard stays as an inactive row |
| Data processing | OK | Gang separation runs once, after printing, never required. A plant's existing routing gets the step when the Process Master first needs it |
| Data communication | OK | `/inventory/operation-standards`, `/inventory/reasons` with rights and 404s |
| Data presentation | OK | Operation Standards and Reasons, with browser tests |

**On `parthoffset_dev`:** Gang separation shows in the Process Master, step 4 of 16 on the routing, with an estimate of 5,000 sheets an hour marked Estimate, not measured.

## 8. Work centre and machine

**Result 2026-11-07: passes.** All 5 real machines had no gripper, which the Machine form requires. Each now holds a test value of 0.4 inch, to replace with the real figure.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | Machines, work areas and job workers in one table with speed, setup, cost, sizes, waste, serial number and calibration dates (migration 0101). Breakdown history is not stored twice: it comes from downtime entries in phase 14, with the reason Machine breakdown |
| Schema management | OK | Unique code and name, operation check, forced row security |
| Data management | OK | Machine and Process Master screens, audited. Floor People is new |
| Data processing | OK | An override with no place now takes where the Process Master normally sends the process. It took our first machine before, which would plan lamination in-house even when it normally goes to Nilkanth |
| Data communication | OK | Rights per plant on writes. Reads of floor people are not limited by plant: to confirm with a second plant |
| Data presentation | OK | Floor People, with a browser test. It loads up to 1,000 rows and says so past that |

## 9. Routing

**Result 2026-11-07: passes. Versions come with phase 3.**

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | A plant's standard routing, and overrides per category or product. No versions yet |
| Schema management | OK | One active routing per plant, category and product, step checks |
| Data management | OK | Add, change, deactivate, activate an override. The standard routing is kept only by the Process Master, and the routes refuse to change it |
| Data processing | OK | Most specific wins. Step order rules refuse a wrong routing |
| Data communication | OK | `/inventory/routings` with rights |
| Data presentation | OK | Routings under Settings, with a browser test |

**On `parthoffset_dev`:** an override for Label was added from the standard's steps, then deactivated, so jobs take the standard routing as before.

## 10. Tooling

**Result 2026-11-07: passes for what exists.** Used on real data in `parthoffset_dev`. Plate kinds, location, condition, maintenance and assignment are planned for phase 5, and the Tooling Store location now exists for them.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | Offset dies, emboss and foils blocks with code, client, product or design, vendor, UPS. No plate kinds, location or condition yet |
| Schema management | OK | Unique code per kind, a tool must say what it is for, forced row security |
| Data management | OK | Create, change, deactivate, audited |
| Data processing | OK | A die made in a process step becomes a tool by itself |
| Data communication | OK | Tool routes with a right per kind |
| Data presentation | OK | Offset Die, Emboss Block, Foils Block |

**Bugs found and fixed:**

1. A tool had to name a product or a design number, but none of the three forms had a box for either, so no tool could be added by hand. A Design Number box is added to all three.
2. Adding a vendor from inside these forms, or a client on Offset Die, failed on an undefined list, so the new one never appeared.

**On `parthoffset_dev`:** test die TEST-DIE-1 was added through the screen with design GLE-RASH-26, then deactivated.

## 11. Approval policy

**Result 2026-11-07: passes, with limits.**

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | Part | Document type, plant, amount band, steps. Effective dates and the new document types come with their phases |
| Schema management | OK | Forced row security, tenant keys |
| Data management | OK | List, add, change, deactivate, activate, audited. There was only an add route before |
| Data processing | OK | How approvals are decided is unchanged: rule in band, else the usual steps; a started approval keeps its steps |
| Data communication | OK | `/inventory/approval-rules`, right `workflow_manage`; rights chosen from the catalogue |
| Data presentation | OK | Approval Rules under Settings, with a browser test |

**Limits, all shown on the screen:**

1. An MR takes one step. The MR screens can decide only the last step, so a longer rule would leave MRs waiting. It is refused on save, and requisitions take their steps in phase 10.
2. Amount bands never apply to an MR: it has no amount.
3. On screen, a step needs its own right and the document's approve right, so a step naming an unrelated right needs someone holding both.

**On `parthoffset_dev`:** a two-step MR rule was refused on screen. A one-step rule was added and deactivated, so 0 rules are active, as before.

## 12. System settings

**Result 2026-11-07: passes.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | Each setting is defined once in code, with its type, default and levels: all companies, company, plant |
| Schema management | OK | One value per key and level, forced row security. A stored value that no longer fits falls back to the default |
| Data management | OK | Change and clear per level, audited. Clear was added in this audit: a plant's value could never be removed before |
| Data processing | Part | A plant's value wins over its company's, then all companies', then the default. Six manufacturing settings are saved but nothing acts on them until production entries, and the screen says so |
| Data communication | Part | `/inventory/system-settings` checks the right at the level asked. The older `/admin/settings/:key` is looser: it takes any key and has no company or plant check |
| Data presentation | OK | System Settings under Settings shows 36 settings, with the control each value calls for, including ink rates, letterhead and alert emails |

**Left:** the letterhead's logo upload has no box here; its web address does. `orders.max_days_back` is read without a company, so it is set for all companies only.

## 13. Customer PO and Orders

**Result 2026-11-07: passes, once the missing PO view was built.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | One Order per product or design, sharing a PO number and date. No customer PO table: it would hold nothing the Orders don't. Commercial terms stay on each Order |
| Schema management | OK | Quantity and ETC checks, tenant keys, forced row security. Index added on client and PO number, ignoring spaces and case (migration 0102) |
| Data management | OK | Create one or several products at once, all saved or none; change until a Job Card is open; complete, reopen, cancel with a reason, audited |
| Data processing | OK | A product must be the client's, the paper type its category's, batches must add up. One PO is never one job, BOM or Job Card |
| Data communication | OK | `/order-received` and the new `/customer-pos`, with the Orders right and plant scope |
| Data presentation | OK | Customer POs is new: one row per client and PO, with products, totals, first due date, and each product's stage from Product-Wise Progress, so stages have one calculation. Statuses stay as built, and progress is shown as words, as the plan's correction 7 says |

**Gap closed:** the architecture says the screen should group a PO's Orders, and nothing did.

**On `parthoffset_dev`:** 261030-G shows 4 products, 4,000 pieces, Rs 24,440, each at Job Card, matching the architecture's example.

**Final flow step 1, 2026-11-07:** the grouped view became a real record. `customer_pos` and its lines (migration 0105): received with the original file, changed while received, accepted into one Order per line, all or none. A client has one PO of a number, however spaced or cased. An Order taken directly joins or makes its PO, so nothing is entered twice. Cancelled only with no live Order. On `parthoffset_dev`: 261030-G adopted as CPO-2026-0001 with OR-1 to OR-4, and ABC/PO/2026/105 entered through the screen with its PDF and accepted into OR-6 to OR-9, kept as the working example for the next steps.

**Not a gap:** two Orders for one product on one PO are allowed, because two designs of one product need two Orders. The same PO number at another client stays a separate PO.

## 14. SOB

**Result 2026-11-07: passes, once BOM selection was built.** Used on real data in `parthoffset_dev`.

| Layer | Mark | Finding |
|---|---|---|
| Data modeling | OK | One open SOB per Order, with size, box style, process side, each side's printing and finishing. `job_bom_selections` keeps the BOM version a job took. It sits with the BOM, because the sales module may not read upward |
| Schema management | OK | Tenant keys to the SOB and the version, one selection per SOB, forced row security (migration 0103) |
| Data management | OK | Made when the Order completes, changed, completed, reopened, cancelled with a reason, audited. Taking a BOM is in the SOB's change history |
| Data processing | OK | The most specific valid BOM comes first: product at the plant, product, category, general. Never a draft, one under review, an inactive BOM or one out of its dates. Defaults load through the SOB's own save, with its checks |
| Data communication | OK | `/sales-order-booking/:id/bom`, with the SOB's rights and plant check |
| Data presentation | OK | The BOM panel on the SOB page offers valid BOMs. Over a saved process it asks first. A confirmed SOB or a read-only view offers nothing |

**The architecture's five rules:** find the most specific valid BOM, load its defaults, confirm or adjust, save the version against the job, never overwrite a confirmed SOB. All five are tested. A newer BOM version never reaches a job that took an older one.

**On `parthoffset_dev`:** test SOB-5 (Rash Cure) was offered BOM-2026-0001, loaded front, CMYK and die cut, and kept version 1. SOB-4, confirmed, offered nothing. OR-5 and SOB-5 were then cancelled.

**Fixed after the owner asked again:** my first pass said "passes" too early. Load defaults showed in the read-only view; it replaced a saved process with no warning; the panel claimed material rules applied when none did. Now a ready BOM not taken is said, and lamination, coating, foil or pasting with no BOM line or approved rule is flagged for technical review.

**Not re-tested in this round:** the older SOB form controls. They were used on SOB-1 to SOB-4 in the real flow on 2026-11-05, and the backend tests cover their rules.

**Final flow step 3, 2026-11-07:** approval and revisions (migration 0107). An SOB goes through Approval Rules, type SOB, step right `salesOrderBooking_approve`. With no rule it is approved as it is completed, as before. With a rule it waits, unchangeable, with no ArtWork, until approved; rejected, it goes back with the reason shown; it can be taken back. Each approval freezes a revision. Board direction added. On `parthoffset_dev`: OR-9's SOB waited for a test rule, had no ArtWork until approved, became V01 with its ArtWork made, and the rule was then deactivated. SOB-1 to SOB-4 were given V01 by the migration.

**To review:** a change of an already approved SOB makes its next revision at once with its reason, with no second approval. That keeps the old rule that an open Job Card follows the SOB.

**Left, by plan:** BOM is optional on an SOB, so an Order is never blocked. Job Sheet Complete (feature 16) records the flag, and demand (phase 7) reads it. Plan rules still to build: a similar BOM offered as a draft, and estimates for a job with no BOM (phase 8). Job Sheet rows record their BOM version with feature 16.

## 16. Job Sheet and PDF checks

**Result 2026-11-07: passes.** Used on real data in `parthoffset_dev`: sheet 261107-RC, from Customer PO ABC/PO/2026/105, with the job's real PDF.

| Layer | Mark | Finding |
|---|---|---|
| Database | OK | Row: ArtWork version, BOM version, separated width, length and sheets from one printed sheet, all three or none. Sheet: what the checks said at Complete. Reading: its page size |
| Rules | OK | `domain/sheet-checks.ts`, `plateWarnings`. Warnings only, never a stop. Page checked against the paper ÷ Cut, either way round, a Cut over 1 by area |
| Flow | OK, one gap closed | An Order made from a Customer PO had no paper type, so the Job Sheet's picker never found it. The line now carries it, and the picker no longer hides an order with none |
| Data presentation | OK | Technical Checks under the rows: revision, BOM, separated boxes on a ganged sheet, warnings. Complete says how many are on record |
| Real data | OK | Real PDF read as 23.28 × 18.67 on the 23 × 18 sheet: warned, Complete went through, row on A-5 R01 and BOM-2026-0001 v3 |

**Added with final flow step 6:** the row's final BOM and pieces in one pack, on the same block. Used on real data: 261107-RC reopened, set to None, BOM-2026-0001 v3 chosen again, 250 in a pack, completed. It warned that the BOM has Pasting Glue and SOB-6 asks no pasting, which is true of that SOB. Reopening from the form was broken and is fixed. Line conditions and material demand are not read yet: steps 9 and 10.

**Left:** the separated boxes are proven by tests and a browser test on test data, not yet on a real ganged sheet: OR-6 to OR-8 are not through their SOBs. Grain direction against the SOB's board direction, and orientation, are not checked. Job Size stays off the form. Papers with no size in their master (17 of 434) say the PDF can't be checked. A reading older than this check says to upload the PDF again. Job Cards do not yet carry the revision or BOM: that comes with steps 8 and 9.
