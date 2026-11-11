# Phase 2 specification: BOM and consumption rules

Status: withdrawn 2026-11-11. The owner removed BOM ("in our flow we do not need BOM; it adds complexity"): its screens, routes, rights and tables are gone (migration 0124). The consumption rules (material rules) stay. Kept as a record only.

Was: approved by the owner 2026-11-07, with the Master Data blueprint items.

## Goal

Give the factory one approved, versioned standard for what a product uses, and approved consumption rates a job can rely on.

**Phase 2 changes no job, MR or purchase.** It builds the masters and their screens. The SOB and Job Sheet start reading them in phase 3, and demand starts using them in phase 7.

## What exists today

| Part | State |
|---|---|
| `material_rules` | Table, service and routes exist: operation, option, item, basis (sheet, m², piece, plate), quantity. A Job Card's MR already reads them. No screen, no versions, no approval, 0 rows |
| `materialsFor` | Works out rule quantities per job. Uses the parent sheet's area, which phase 7 corrects for separated sheets |
| BOM | Nothing |
| Approvals | `approval_rules` and `workflow.submit` exist |
| Versions | `common/versions.ts` and `planning-policy.service.ts` already do dates and versions |

## 1. Consumption rules

Extend `material_rules`, with no second table.

| Add | Rule |
|---|---|
| `effective_from`, `effective_to` | As planning policies. A change is a new version, using `versionChange` |
| `approval_status` | `draft`, `approved`. Only approved rules are read for a job |
| `approved_by`, `approved_at` | Who approved it |
| `waste_pct` | Optional allowance, 0 if empty |
| Three more bases | Added to today's sheet, m², piece and plate: see below |

**Bases.** How a rule's quantity is worked out:

| Basis | Quantity is | Example |
|---|---|---|
| Sheet | per printing sheet | Blanket wash per 1,000 sheets |
| m² | per printed area | Film on area |
| Piece | per finished piece | Glue per 1,000 pieces |
| Plate | per plate made | Blank CTP plate |
| **Impression** (new) | per pass through the machine: sheets × passes × sides | Fountain solution |
| **Fixed setup** (new) | one amount per job or make-ready, whatever the run length | Wash-up chemical per job |
| **Output mass** (new) | per Kg of finished goods | Corrugation or board glue by weight |

Existing active rows become approved, with `effective_from` set to the migration date, so nothing changes. The one-active-rule index gains the start date.

**Screen:** Material Rules, under Master, with add, change, approve, deactivate, history. **Rights:** the existing routes' rights stay.

## 2. BOM

| Table | Holds |
|---|---|
| `bom_headers` | One BOM's identity: code, name, and what it applies to: product, or category, or neither for a general BOM; optional plant |
| `bom_versions` | Version number, status, effective dates, routing, notes, source Job Sheet, who approved it and when |
| `bom_material_lines` | Item, operation it is used at, option, basis, quantity, for each one or 1,000, unit, waste %, notes |
| `bom_line_alternatives` | Other items allowed for a line, in order of preference, each with its own quantity if it differs |
| `bom_process_lines` | The process defaults, in the SOB's own shape |

**Status:** Draft, Technical review, Pending approval, Approved, Superseded.

**Technical review** comes before approval: someone who knows the job checks the materials and quantities, then it goes for approval. The reviewer and the approver are recorded separately. With no second person set, the same right may do both, so a small team is not stopped.

**Alternatives** say what may be used instead, such as a second film. The BOM's main item stays the demand. Using an alternative is a choice recorded on the job, never a silent swap, and phase 7 decides when that choice is made.

**Rules:**
- Approved versions never change. A change is a new draft version.
- Approving a version supersedes the one before it, from its start date.
- An alternative is an active item with a unit of its own, and never the line's main item.
- A version can be approved only with at least one line, every item active, and every unit one of the item's units.
- A product's BOM wins over a category's, and a category's over a general one. Selection itself is built in phase 3.
- Lines reuse the same bases as rules, and `materialsFor` learns to read them in phase 7.

**Save as BOM:** a completed Job Sheet can create a draft BOM with its process and paper. Quantities the sheet can't know stay empty for review.

**Approval:** through `approval_rules`, document type `BOM`. With no rule set, one approval by the `bom_approve` right.

**Rights:** new `bom_read`, `bom_create`, `bom_update`, `bom_review`, `bom_approve`, added to the rights map.

**Audit and numbering:** BOMs are documents, with their own number `BOM-` and a change history.

### Added 2026-11-07, from the owner's review of the BOM design

The BOM stores approved rates and rules. A job's quantities are calculated, never stored here.

| Added | Rule |
|---|---|
| Line calculated by the job | Basis `job_calculated`, for paper and ink only. It has no rate: paper comes from the Job Sheet, ink from the imposed PDF. It approves with no quantity |
| Rate per 1,000 | A line or material rule's quantity is for each one or each 1,000. A plate or a job is always each one |
| `bom_applicability_rules` | GSM range, paper type, process side and box style, on a whole version or one line. Empty asks nothing. A BOM the job fails is not offered. A side or box style the SOB has not said yet rules nothing out |
| Routing on a version | Chosen on the form |

Added 2026-11-07, final flow step 6: each line shows its calculation method, which follows from its basis and material and is not stored. Packing joins paper and ink as calculated by the job, from the Job Sheet row's pieces in one pack. A line is calculated by the job only at its own operation, printing or packing. The final version is chosen on the Job Sheet row, and the SOB's stays a suggestion. There is no authorised exception for a version that no longer fits: the row takes a valid version or none.

Added 2026-11-07, final flow step 9: `material_calculation_snapshots` is built. Line conditions are read there, and a line whose conditions the job fails is left out.

Changed 2026-11-08, owner's choice after comparing SAP, Dynamics 365 and print MIS: nobody picks a BOM by hand at order entry. The SOB describes the job only: no BOM is shown or picked on it (owner, same day: no BOM line and no Copy from last order on the SOB page). Each Job Sheet row takes the system's choice, the most specific approved version valid for the job with the sheet's real paper GSM, worked out again on every save and frozen at Complete (SAP: production version selection; Dynamics: the active BOM version). A planner may take another version, or none, only with a reason kept on the row (`job_sheet_rows.bom_reason`), and may go back to the system's choice. Complete refuses a planner's version that no longer fits. `job_bom_selections` is no longer written.

Added 2026-11-08: tools on the BOM page. A die, emboss block or foils block is reusable tooling (blueprint: a production resource checked for readiness), so it is never a BOM line and never counted, held or bought. The BOM page shows what its process needs (die-cut a die, emboss an emboss block, foil a foils block, read from the step that makes each tool) beside the active tools the Tool master holds for its product or one of its design numbers, Ready or Missing, and the product's other tools. A tool's code and name only to a reader of its kind. The Job Sheet checks warn when a repeat order's tool is not in the Tool master; a new design makes its tool through its step, so nothing is said. Release still stops on the step's own readiness.

Approval history stays in the workflow, so there is no `bom_approvals` table. `material_calculation_snapshots` come with phase 7. No BOM per Gang Job or per operation.

## 3. A simpler design than the plan

The plan raised a material category field, because glue sits under `ink` and blank plates under `other`. **It isn't needed:** a BOM or rule line names the real item, so nothing has to tell glue from ink by category. Reports can add a category later if the factory wants one.

## 4. Screens

| Screen | Where |
|---|---|
| Material Rules | Master |
| BOM list | Master: search, product, status, Excel |
| BOM form | Header, version tabs, material lines with alternatives, process, Send for review, Submit, Approve, New version |
| Save as BOM | Button on a completed Job Sheet |

## 5. Not in phase 2

- Picking a BOM on the SOB or Job Sheet (phase 3).
- A job using BOM lines for demand (phase 7).
- Film calculated on separated sheets (phases 4 to 7).

## 6. Build steps

1. Rule versions and approval, keeping today's rule readers unchanged.
2. Material Rules screen.
3. BOM tables, migration and rules, with unit tests first.
4. BOM service, routes and rights.
5. BOM list and form.
6. Excel for rules and BOM lines.
7. Save as BOM.
8. Real rates and one real BOM entered in `parthoffset_dev`.

## 7. Acceptance tests

- With nothing new entered, a Job Card's MR is exactly as before.
- A draft rule is not read for a job. An approved one is.
- A rate change starts a new version, and the old one stays readable on its dates.
- An approved BOM version can't be edited, by screen or route.
- A new version approved supersedes the old one, and history shows both.
- Approval is refused with no lines, an inactive item or a wrong unit.
- A version goes through Technical review before Pending approval, and both names are kept.
- Each new basis gives the right quantity on a worked example: impression, fixed setup, output mass.
- An alternative is shown on the line and changes no demand by itself.
- Save as BOM makes a draft, never an approved version.
- A user with no BOM right can't read or change one, and another company's ids answer not found.
- Every control of each screen is used in a browser test, then on real data.

## 8. Needed from the owner

None of this stops the build. Each can be entered at any time.

| Input | Until then |
|---|---|
| Real film rate, for example grams per m² | No film rule |
| Real glue rate, for example per 1,000 pieces | No glue rule |
| Who approves a BOM | Anyone with `bom_approve` |
| Who reviews a BOM | Anyone with `bom_review`, or the approver if none is set |
