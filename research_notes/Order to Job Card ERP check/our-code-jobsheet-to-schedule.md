# Our code: Job Sheet to a scheduled Job Card (read-only audit, 2026-11-09)

Scope: what OUR ERP does from Job Sheet → Gang Job → Job Card (+ calculation, JMD) → Release → Job Card Scheduling. Read from code, migrations, tests and docs only; nothing was run. Paths are relative to `backend/` unless they start with `reports/` or `research_notes/`. "Not found" means I looked in the named places and it is not there.

Core machinery that every stage uses:
- State machine per doc type: `src/core/documents/lifecycle.ts:39-48` (`nextStatus`: action must be allowed from the current status; `requiresReason` with `MIN_REASON = 5` chars, line 25).
- `DocumentService.transition` `src/core/documents/documents.service.ts:226-247`: `select … from documents … for update` (227), lifecycle check (231), `requiresNoOpenSuccessors` refuses while any open document made from it exists (232-238, via `openSuccessors` 322-329, any depth), change_log entry with reason (244), outbox event `<TYPE>.<action>` (245).
- Number allocation under an advisory lock: `documents.service.ts:98` (`pg_advisory_xact_lock` on docType+number).
- Document flow links (`docs.link/unlink`, `docs.flow`) are the backbone of "can't reopen/cancel while something made from it is open".
- RLS: every table here has `ENABLE` + `FORCE ROW LEVEL SECURITY` and a `tenant_isolation` policy (e.g. `drizzle/0030_job_sheets_job_cards_tenant_isolation.sql:2-19`, `0087_job_release.sql:64-71`, `0090_job_hold_run_order.sql:17-19`, `0112_gang_jobs.sql:27`, `0113_product_job_cards.sql:33`, `0114_material_calculation_snapshots.sql:23-25`, `0115_job_material_demand.sql:48-52`). A meta-test checks all tables have it: `test/core.test.ts:92-93`.
- Rights catalogue: `src/modules/users/domain/permission-catalogue.ts:98-102` (`jobSheetPreparation_read/create/update/delete`, `gangJob_approve`, `jobcardgenerate_read/create/update/delete`). Rights are plant-scoped: `assertCan(who, right, {companyId, plantId})` in `src/modules/manufacturing/manufacturing.controller.ts:23-29` and `ownedDoc(...)` in the compat controllers.
- Lifecycles registered in `src/modules/production/production.module.ts`: JS 102-116, GJ 119-136, JC 142-161, JMD 164-181, PJC 183-197; order/SOB/rule/MR hooks 198-205.

---

## 1. Job Sheet (doc type JS)

### What exists
- Head: plant, paper item, job size, paper cut, wastage (sheets), press (machine of the plant, by id/name/code), front/back image, front/back ink reading id, notes (`src/modules/production/job-sheet.service.ts:52-71`, `head()` 348-360).
- Rows: one per ArtWork (max 50, line 215); each row carries its SOB and order found through the document flow (ArtWork ← SOB, 159-163), UPS (1..99,999, line 77), production quantity, or per-batch UPS/production for an order in batches (240-256). Rows also hold separated-sheet size (ganged stacks), BOM version + reason, pieces per pack (`inputsOf` 285-314).
- Sheet quantity (printing sheets) = the most any position needs, `max ceil(production / UPS)` (`domain/production-rules.ts:38-39`, owner decision documented 8-13). Paper sheets = `ceil((printing sheets + wastage) / paper cut)` (46-49).
- Pending per order/batch = order qty − Σ max(completed, production) on other live sheets − closed by hand ("Set to 0") (59-62); production capped at pending + `production.max_over_order` (default 5,000, line 20; setting defined `production.module.ts:85-88`) via `checkProduction` (68-74).
- Imposed PDF and ink reading: `InkReaderService` reads one-page PDFs only (`ink-reader.service.ts:101-110`, refuses encrypted 106), separates plates with Ghostscript `tiffsep` in a temp folder, safe mode, bounded concurrency and timeout (doc comment ~72-78, 114-124), computes per-plate coverage and SHA-256 of the file (162). Reading kept in `ink_readings` with fileName, sha256, size, page size, plates, warnings, readBy (`ink-calculator.service.ts:44-50`); the PDF itself is not stored (29-33). Ink Kg = printing sheets × inked m² × g/m² by coated/uncoated (setting `production.ink_rates`, defaults 1.2/2.2 g/m², `domain/ink-rules.ts:5-11, 28`); plates < 0.05% are printers' marks (31); die/cut/varnish/foil-named plates are "technical" and carry no ink (38, 51-55); Pantones matched to the ink master by name (40-48, `ink-calculator.service.ts:63-98`); Pantone press minimum (`spotMinimumKg`, 115-116). Side with no PDF falls back to 1 Kg per colour (`job-card.service.ts:468-488`, `production-rules.ts:118-133`).
- Checks/warnings (`checks()` 477-516), all warn-only by design (`domain/sheet-checks.ts:4-8`): PDF page bigger than paper/cut (31-38), thin or technical plates (`ink-rules.ts:122-126`), process asks something no BOM or material rule answers (489), separated stacks bigger than the printed sheet or not fitting (`sheet-checks.ts:59-65`), BOMs asking different papers (67-72), only some rows laminated without separated size (75-79), repeat order with no die/block in the Tool master (`domain/tool-needs.ts:45-47`, used 493-495), BOM line not asked by the job (506-507), BOM paper ≠ sheet paper (508-512), packing line with no pieces per pack (513).
- BOM per row: system choice = most specific approved version valid today for product/category/plant + job conditions, with the GSM of the sheet's real paper (`chooseBoms` 331-340; `bom.service.ts:364-381`; ranking `domain/bom-rules.ts:152-165`, in-force dates 161). Planner override (another version or none) needs a reason (298-305); `bomBySystem: true` reverts (298-299). Re-chosen on every save and once more at Complete, then frozen (451).
- Complete (448-470): locks sheet; re-runs system BOM choice; every ArtWork approved and still on the revision the sheet was completed on (`assertArtworksApproved` 434-445); sheet quantity > 0; a planner's BOM still valid (456-460); stores completion warnings (467-468, audited); stamps each row's ArtWork version (464) and sets completedQty = productionQty (463-466).
- Reopen (542-552): refused while a Job Card is live (545) and, through the lifecycle, while any open successor exists (Gang Job linked `ganged_as`, open process steps linked `processed_as` at `process-steps/process-steps.service.ts:256`); clears completed quantities and ArtWork versions; `revision + 1`.
- Cancel (555-562, reason required by lifecycle), Restore from Cancelled Records (569-584, re-validates pending and parents).
- Revisions: `job_sheets.revision` incremented on every effective edit (419), reopen (550) and order-quantity follow (639). Each edit writes a field diff to the change log (402-425).
- Order quantity changes flow into pending sheets only, and only where production was not typed by hand (`followQuantity` 593-645; `followedProduction` `production-rules.ts:80`); complete sheets and cards never change here.
- "Set to 0" on the latest sheet with a reason, an expected-pending check and an outbox event (`closePending` 654-698; `closingOf` `production-rules.ts:189-195`).

### Robustness controls
- State machine: JS `pending → complete ⇄ pending`, `cancel` from both with reason and no open successors (`production.module.ts:107-115`). Edits only while pending (395); plant immutable (396).
- Locks: the orders on the sheet are locked first, in sorted id order, then the sheet `for update` (171-183, 384-388) so two sheets saved at once never plan the same pending twice (robustness note 166-170; test `test/production.test.ts:294`). `closePending` locks order then sheet (657-659) in the same order as Update Quantity (no deadlock).
- Validation: duplicate ArtWork / same order twice / cancelled ArtWork, SOB or order / closed (fully dispatched) order / other plant (224-236); batch rules (240-260); separated size all-or-none, 0-200 in, ≤100 per parent (`sheet-checks.ts:40-56`); "nothing changed is not re-checked" so migrated sheets stay editable (`samePlan` 101-105).
- DB constraints: `job_sheet_rows (sheet_id, artwork_id)` unique; UPS > 0, production > 0, completed ≥ 0; `job_sheets` paper_cut > 0, wastage ≥ 0, sheet_quantity ≥ 0; batches unique per row (`drizzle/0029_job_sheets_job_cards.sql:75-78, 101-104, 131-133`).
- ArtWork side: an approved ArtWork can't be reverted or cancelled while a Job Sheet made from it is open (`artwork/artwork.module.ts:49-51`).
- Rights: create `jobSheetPreparation_create`, edit/complete/reopen `jobSheetPreparation_update`, cancel/restore `jobSheetPreparation_delete` (`compat/orders/production/compat-production.controller.ts:345-346, 398-438`; catalogue 98-99).
- Tests: `test/production.test.ts:187-321` (quantities, approval gate, quantity follow, races, restore), `1018-1259` (technical gate: revisions, BOM system choice/override/freeze, separated sheet, warnings on record), ink `735-958`; unit `test/unit/production-rules.test.ts`, `sheet-checks.test.ts`, `ink-rules.test.ts`, `bom-rules.test.ts`, `tool-needs.test.ts`.

### Gaps / weak points vs global ERP / print MIS
- No optimistic version on Job Sheet edits: `assertFresh` covers only `material_requisitions | purchase_orders | grns | gate_entries | stock_transfers | job_cards` (`compat/compat-version.ts:26`), and the sheet routes don't call it (`compat-production.controller.ts:411-438`). Rows are delete-and-reinsert (`saveRows` 271-279), so a stale form silently overwrites a colleague's plan (the row lock only serialises, it doesn't detect staleness).
- Reopen needs no reason (lifecycle `reopen` has no `requiresReason`, `production.module.ts:112`; `reopen(ctx, id, reason?)` 542). Edit reasons are optional (425).
- Complete and reopen share the edit right (`jobSheetPreparation_update`); no separate "technical release" right, no approval workflow on the sheet itself.
- Wastage is a typed number of sheets. No spoilage table by press / colours / run length / process (print MIS standard). The operations plan does compute make-ready waste per plate and running waste % (`domain/operations-plan.ts:135-136`), but that only surfaces later as a Release warning "steps give fewer pieces than the job makes" (`manufacturing/domain/ready-check.ts:66-69`); it never feeds back into the sheet's wastage.
- No imposition/layout engine: UPS is typed; no step-and-repeat, grain direction, gripper/bleed/gutter, sheet-size optimisation or die-layout check. The PDF is only compared by area (`sheet-checks.ts:4-8, 31-38`).
- Press compatibility of a single-product sheet is not checked at all: min/max sheet size is read only by the Gang Job's press check (`gang-rules.ts:72-91`; grep of `maxSheetLengthIn` usage finds only `gang-job.service.ts:120`). Colours vs press is checked again only at a later schedule machine change (`job-schedule.service.ts:156`).
- A single-product sheet needs no imposed PDF at all (ink falls back to 1 Kg/colour); the PDF reading id is not tied to the sheet or to the plate step's final file (no check that the plate vendor's file has the same SHA-256 as the one read). Not found.
- Revisions are a counter plus change-log diffs, not versioned snapshots of the sheet.
- BOM validity is evaluated on "today" (`bom.service.ts:367`), not on the planned production date (SAP explodes on the order's start date).
- No idempotency key on create: a double-submitted create can make two sheets if pending + max-over leaves room (only the pending cap stops it). Not found: idempotency keys (they exist only on stock material documents, `db/schema/stock.ts:23,29`).
- Sheet checks never block (by design). A PDF bigger than the sheet, a paper clash between BOMs, or a missing separated size on a laminated row are words only on a single-product sheet.

---

## 2. Gang Job (doc type GJ)

### What exists
- Made from a complete Job Sheet of 2+ products, before any Job Card, one live per sheet (`gang-job.service.ts:71-85`: complete 73, ≥2 rows 74, no JC 75-76, no live GJ 77-78). Typed sheet numbers give `GJ-<sheet>` (80-82). Candidate list: complete sheets with >1 row, no live GJ, no JC (250-257).
- Seven checks, each OK/Warn/Fail (`domain/gang-rules.ts:20-28, 46-47, 136-137`):
  1. Substrate: different paper types or GSM ≠ sheet paper fail; missing paper type, different BOM papers warn (53-65).
  2. Parent sheet: paper with no size fails; PDF bigger than sheet warns (67-70).
  3. Press: none chosen fails; sheet bigger/smaller than press max/min fails (only when cut = 1); colours > press colours warns (second pass); cut > 1 can't be checked, warns (72-91).
  4. Colours: a colour the products ask that the PDF lacks fails; extra colour on PDF warns; thin/technical plates warn (93-103).
  5. Artwork: not approved / moved revision / a printed side with no imposed PDF fails (105-113).
  6. Layout: a product that comes off ≥ one UPS over its planned production warns (overs) (115-121).
  7. Separation: every row needs separated size; stacks must fit the printed sheet individually and together; a coating clash between products fails, other finish clashes warn (123-134).
- Product streams: Printing → Gang separation → the product's own steps (`streamOf` 140-143; `factsOf` builds streams 94-110).
- Submit (134-147): draft only (136); re-locks the sheet and requires it complete (137-138); any Fail refuses with the check's words (139-142); freezes `checks` and `sheetRevision` (143); links sheet → GJ `ganged_as` (144), which blocks sheet reopen/cancel via `requiresNoOpenSuccessors`; workflow submit (145). No approval rule → approved immediately (`approval.defaultSteps: []`, `production.module.ts:135`; approvedBy/At stamped in `settled` 150-155).
- Decide (163-169) via the workflow with the `gangJob_approve` route right (`compat/orders/production/compat-gang-jobs.controller.ts:74-76`) plus the rule step rights; approving your own document needs the step's `_own` right (`core/workflow/workflow.service.ts:24`). Reject (reason required, lifecycle 130) or recall (172-177) → draft and the sheet is let go (`letGo` 157-160 unlinks and clears frozen checks).
- Cancel (180-187): reason required; refused while a Job Card/product card made from it is open (lifecycle `requiresNoOpenSuccessors`, 132; JC is linked from GJ in `job-card.service.ts:142`, PJCs at 164).
- Job Card from a ganged sheet requires the approved GJ (`forJobCard` 63-68, called at `job-card.service.ts:119`).
- Display: checks live on a draft, frozen once sent (203); PDF file names and SHA-256 shown (204).

### Robustness controls
- State machine `draft → pending_approval → approved`, reject/recall back, cancel from all three (`production.module.ts:124-134`).
- `select … from gang_jobs … for update` (127-131); the sheet is locked again in create/submit.
- Frozen: checks + sheet revision at submit; sheet can't change while submitted/approved (ganged_as link + lifecycle).
- RLS on `gang_jobs`; index only on `(tenant_id, sheet_id)` (`drizzle/0112_gang_jobs.sql:24`).
- Rights: create/submit/recall/cancel `jobSheetPreparation_update`, decide `gangJob_approve` (`compat-gang-jobs.controller.ts:16-17, 55-93`).
- Tests: `test/production.test.ts:1261-1429` (no card without approved GJ, once only, Fail stops submit, with/without approval rule, reject/recall frees sheet, cancel only with no card open, streams, rights, list); unit `test/unit/gang-rules.test.ts:22-83`.

### Gaps / weak points
- No gang optimisation: the planner picks which orders share a sheet and their UPS. No suggestion of compatible orders (same paper/GSM/colours/finish/due window), no imposition or nesting, no cost-optimal ganging (EFI Pace/Radius ganging, Esko Phoenix imposition planning). `candidates()` only lists sheets already built (250-257).
- Overs/unders: the layout check only warns (115-121); there is no per-customer over/under tolerance, no allocation of overs per product, no decision record. `max_over_order` is a pieces cap at planning, not a customer tolerance.
- Default is no second pair of eyes: with no approval rule a GJ is approved as it is sent (`production.module.ts:135`).
- Press size check is skipped when cut > 1 (85), and nothing else checks it.
- Recall needs no reason (lifecycle 131).
- No DB-level "one live GJ per sheet" (status lives in `documents`, so no partial unique index); enforced only by the sheet lock (72, 77-78).
- No re-check at Job Card time that the GJ's `sheetRevision` still equals the sheet's revision (relies on the sheet being frozen by the `ganged_as` link, which is sound as long as that link holds).
- Cost split of shared paper/plates/ink: see stage 3 (UPS share only, no costing yet).

---

## 3. Job Card (JC), product cards (PJC), calculation snapshot, JMD

### What exists
- Generate (`job-card.service.ts:115-155`): sheet locked; complete (117); ArtWorks approved and on the completed revision (118); approved GJ if ganged (119); no other live card (120-121). Copies the moment's figures: rows with ArtWork version, BOM version, separated size, pieces per pack, batches (125-131), the SOBs' process and colours (132-135), sheet qty, wastage, cut, paper sheets, press, `sheetRevision` (145-150). Numbering keeps a typed job number (`-2` after a cancelled card) (136-139). Links sheet → JC, GJ → JC, each SOB → JC `produced_as` (141-144), which locks orders/SOBs from edits while it is open.
- Ganged sheet: the JC is the shared print run; one PJC per product row, linked to the GJ and the SOB (`product_card`), unique per row (`makeProductCards` 158-167; `drizzle/0113_product_job_cards.sql:27`). PJCs move with the print run (`moveProducts` 210-215).
- Planned operations at creation (`replan` 181-187 → `JobPlanService.of` `job-plan.service.ts:25-52` → `planOperations` `domain/operations-plan.ts:106-234`): routing per row (category/product), sheet steps from the first row's routing, piece steps per row; one printing op per side and per pass when colours > press colours (179-188); quantities flow step to step less allowance = make-ready waste × plates + running waste % (135-136); setup and run minutes from machine speed/make-ready or plant/global standard values, with estimates flagged (25-28, 132-134); ganged sheets run shared steps once, Gang separation, then a stream per product on its separated sheets (197-227). Missing routing, missing routing step for an asked operation, step with no machine/job worker, press that doesn't print → `planBlocks` (111-125, 140-142).
- Calculation snapshot (`job-calculation.service.ts:48-103`, rules `domain/job-calculation.ts`): paper and ink once on the shared print run (61-62); shared-step materials counted once across BOMs (84-100); product-step materials per product on its separated area (103-123); BOM line wins over a material rule; what neither answers is "unanswered" (99, 121). Inputs frozen include sheet revision, quantities, press, PDF fileName + SHA-256, BOM versions, rule ids, rows, steps (80-85); `CALCULATOR_VERSION` (12). New revision only when content changes (95-97); state `review` if anything unanswered, else `approved` (100). Unique `(tenant, card, revision)` (`drizzle/0114…:22`).
- Shares: `sharesOf` = each product's UPS / total UPS (`job-calculation.ts:49-52`), stored on the snapshot "for costing and tracing".
- JMD (`job-demand.service.ts`): one per card (unique `drizzle/0115…:47`), numbered `JMD-<job>` (58); lines replaced from the latest snapshot (64-71); completeness = snapshot state (43); kept as system MR lines with decision `approved` under the same id (`ask` 81-92 → `mr.service.ts:641-663 syncDemand`) so holds, issues and returns work as on any MR line; change audited with the calculation revision (73-76). A job that still has an old-style main MR keeps it, JMD doesn't double-ask (46-47). Moves with the card: closed on complete, cancelled with it, revoked with it (101-111). JMD lifecycle `production.module.ts:164-181`.
- Completeness feeds Release: `stateOf` (119-124) → ready check item "Material demand complete" (block if incomplete, `ready-check.ts:72`).
- Material view (live, never stored): needed, requested, issued, on hand, reserved for this job / others, free, short = needed − issued − reserved for it (`materials` 578-607).
- Edits while open (281-316): paper, wastage, cut, size, press only while no MR of the card is open (303-309); notes always. SOB process edits follow into open cards but are refused once released (`followSob` 257-278, frozen 260-261) or while an MR is open (268-270). Rule changes recalc open cards only; released jobs keep theirs (`followRules` 174-178; test `production.test.ts:1646`). Press set on a card made without one (`setPress` 322-333).
- Order increase on open or released card (E1): row grows, printing sheets grow only if a position overtakes the sheet, paper follows, wastage stays (`planIncrease` 621-634, `increaseOf` `production-rules.ts:165-170`), demand grows once; old-style jobs get a supplementary MR; recorded in `job_card_increases` with the before-image and undone newest-first (652-696, 740-762; unique MR per increase `drizzle/0029…:129`). On a released job the operations are resized (`hooks.resized` 668 → `job-release.service.ts:171-184`).
- Holds (owned by manufacturing, see stage 4).
- Cancel (352-365): reason; orders locked first (sorted) then the card; refused once any order has gone out on a dispatch (380-387) or anything is issued (368-374); JMD and PJCs cancel with it; release ended (`cardCancelled` `job-release.service.ts:160-164`). Revoke (393-409): sheet then card locked; only if the sheet is still complete at the same `revision` and has no other live card (400-403).
- MR hooks: no new main MR (JMD replaces it, 439); supplementary MRs only open/released/in production, same plant, within the paper limit except wastage MRs (433-462); MR changes on a released job's main MR refused (711-715); issue only to released/in-production jobs, and not on hold (721-725 → `refuseIfHeld`).

### Robustness controls
- State machine JC: `open → released → in_production → produced → complete`; `unrelease` (reason), `resume` (reason), `cancel` from open/released (reason, no open successors), `revoke` (`production.module.ts:147-160`). PJC lifecycle 188-196.
- Locks: card `for update` (242-246) for every step and every MR hook; order then card for increase and cancel; sheet then card for revoke.
- Frozen copies: rows, process, figures at generate; calculation snapshots with SHA-256 and calculator version; JMD lines never typed.
- DB: `job_cards_quantities` check (`drizzle/0029…:45`), JMD one per card, PJC one per row, snapshot revision unique, JMD line no unique.
- Rights: create `jobcardgenerate_create`, edit `jobcardgenerate_update`, cancel/revoke `jobcardgenerate_delete` (`compat-production.controller.ts:450-460, 711-733`).
- Tests: `test/production.test.ts:446-671` (generate, one per sheet, cancel/revoke, demand, materials, increases incl. ganged), `1431-1499` (product cards), `1500-1569` (calculation freeze, revisions, review state), `1587-1685` (JMD follow, history, cutover, rule change, move); unit `job-calculation.test.ts`, `job-demand.test.ts`, `operations-plan.test.ts`.

### Gaps / weak points
- No optimistic version on Job Card edits (PUT `compat-production.controller.ts:711-733` has no `assertFresh`; only the schedule routes do).
- No DB-level "one live card per sheet" (status in `documents`); enforced by the sheet lock (116, 120-121).
- Cost split of shared paper/plates/ink is by UPS share only (`job-calculation.ts:49-52`), ignoring separated area, coverage per product or value. There is no costing at all yet (planned M7/D11, `docs/manufacturing-plan.md:43`; allocation basis as configuration deferred to phase 17, line 76). No planned cost frozen at release (E6 plan only).
- Order decrease after the card is made: only a warning (`job-schedule.service.ts:86-90`); E2 not built. One order cancelled on a ganged card ("Stop row", E3) and reprints (E4) are plan only (`docs/manufacturing-plan.md:92-93`; no code found for stop-row/reprint documents).
- No formal change order / ECO document after release: changes are the order increase, an unrelease, or warnings. SOB/process changes require unrelease (`job-card.service.ts:260-261`).
- JMD `requiredBy` is the earliest order delivery date (order date + ETC days, `deliveryOf` 812-819), not the scheduled date of the step that consumes the material; MRP therefore nets against delivery, not against the print day (`planning/planning.service.ts:52-54`).
- No idempotency key on generate (a second call is refused by the one-live-card rule, which is enough in practice).
- PJC has no operations, quantities or status of its own (moves with the print run); good per-product traceability, but no per-product overs/unders or yield.

---

## 4. Release and Job Card Scheduling

### Ready check (`src/modules/manufacturing/domain/ready-check.ts:34-85`, facts in `job-release.service.ts:65-86`)
Blocks: on hold (38); any ArtWork not approved (40-41); a tool that printing needs not ready, e.g. printing plate step not done/approved/reused (43-46; `toolsOf` 45-62, per ArtWork for foils/emboss); no MR / MR not approved / MR not Stock Complete (49-54) where Stock Complete = every non-rejected line approved and still-to-issue − reserved ≤ ε on every approved MR of the job, supplementary included (`job-release.service.ts:72`; `stock/domain/mr-rules.ts:97-104`); paper not held (issued + reserved) in full (56-62); any other material short (64-65); demand incomplete (72); material with no rate when `manufacturing.release_needs_rates` is on (default true, `manufacturing-settings.service.ts:36`; 73-75; `unpricedOf` 92-103); plan blocks: no routing, missing step, no machine, no press (76-77).
Warns (need a reason ≥ 5 chars to release): a tool needed only after printing (die, coating plate, foil, emboss) (45); planned output below what the job makes (66-69); material notes (70); unpriced when the setting is off.
Since commit 88532a82 no right or setting passes short material (`ready-check.ts:3-9`). Note: `reports/SAP and D365 production flow check.md:5, 41` still describes a `jobcardgenerate_release_short` right that no longer exists (grep finds none in `src`), and `Backend_Verification_Report.md:152, 303` still reports S17 (no rate check) as FAIL although the rate check now exists. Doc drift, not a code gap.

### Release (`job-release.service.ts:136-157`)
Card locked (137); open only (138); ready check re-run inside the lock (139-140); refused with no steps (141); warnings need a reason (142-144); old ops deleted (revoked cards) (146); `job_card_releases` row with the full check items and reason (147); the planned operations frozen as the baseline (`baselineSeq`, `baselineMachineId`) and the live copy (`liveSeq`, `machineId`) (149-154); transition `release` (155). Unrelease (226-235): released only, nothing issued (229), reason required by lifecycle, ops deleted, release row closed with who/when/why; history stays. Cancel while released ends the release with the card's reason (160-164).

### Hold (`job-release.service.ts:186-223`)
Open/released/in production; reason ≥ 5; one open hold (also DB partial unique `job_card_holds_one_open`, `drizzle/0090…:16`); audited; blocks Release (ready check) and material issue (`refuseIfHeld` 220-223); survives unrelease (test `production.test.ts:2786`).

### Operation planning (`job-schedule.service.ts`, rules `domain/schedule-rules.ts`)
- Only released / in-production jobs are plannable (21-22, 126-130).
- Change a step (138-189): only a `planned` step (143); machine change needs a reason, same plant, active, runs the operation, outside only if allowed, enough colours (148-156), takes the new machine's time, keeps baseline and quantities (157-161); day must be a real date not in the past in the company's time zone (163-171); shift needs a day and the plant (173-184); each change audited with field "Step n …: machine/day/shift".
- Reorder (192-208): every step once; started steps keep their place; technological precedence enforced (`checkOrder` / `mustPrecede` `schedule-rules.ts:19-36`: cut first, sheet ops, convert, pieces, pack; a side's printing before its finishes; passes in order); two-phase renumber (+1000) under the `(card_id, live_seq)` unique index (`drizzle/0089_job_step_rules.sql:1`).
- Plan forward (211-234; `planForward` `schedule-rules.ts:91-112`): unplanned steps get days from a start date, each after the steps it waits for, on the first day its machine has room against other jobs' planned minutes (`capacityHoursPerDay`), spreading long steps over days (`daysOfStep` 74-79), up to 120 days (83); a machine with no hours is unlimited.
- Run order per machine per day (237-257): every step of that day given; cards locked in sorted order (245-246); stale list refused (248); audited per card.
- Board (275-314): per machine (grouped Cutting/Printing/…/Job workers, `machineGroupOf` 61-65), per day minutes vs capacity with an `over` flag (306-307), held jobs flagged, delivery date, unscheduled and late lists; at most 62 days (278).
- Warnings, read fresh (73-97): step day before its predecessor ends (`dayWarnings` 39-50), last step after delivery date (79-81), machine/shift out of use (82-85), order quantity moved since the card (86-90), tools still being made/unmade (92-93), material short (94-95).
- Plan version: `__v` = `job_cards.updated_at` ms (`planOf` 100-103); bumped by every plan change (`planChanged` `job-card.service.ts:822-824`); compat routes check it with `assertFresh` (`compat-production.controller.ts:584, 598, 624`; `compat/compat-version.ts:26-32`, row locked `for update`) and 409 ERR_3004. Plan history (106-111) from the change log, last 500.
- Bulk release (`job-floor.service.ts:120-141`): up to 50 (23), each job its own transaction, right and check; one refused leaves the others; per-job result.
- Signals (`job-floor.service.ts:101-115`): readiness of every open job (what blocks), and released jobs needing attention, in short read transactions in batches of 20, four side by side (`inBatches` `job-schedule.service.ts:35-52`).

### Robustness controls
- State machine on JC (release/unrelease) plus operation status check `planned|in_progress|done|skipped` (`drizzle/0087_job_release.sql:31`); quantities ≥ 0 and outside ⇔ supplier (`0089…:2-3`); `(card_id, baseline_seq)` unique (`0087…:60`).
- Card `for update` in every plan action (`plannable` 127); run order locks all cards of the day in sorted order.
- Audit with reasons for machine change, release warnings, unrelease, hold; release record keeps the check as it stood.
- Rights: read `jobcardgenerate_read`; release, unrelease, hold, resume, step change, reorder, plan forward, run order, bulk release all `jobcardgenerate_update`, plant-scoped (`manufacturing.controller.ts:15-17, 43-83, 92-99, 133-143`).
- Tests: `test/production.test.ts:1686-2218` (release gate, ganged release, demand, stock complete, tools, plan blocks, unrelease ladder, double click 2064, issue vs unrelease race 2491, release vs MR cancel 2989, plant rights 2176), `2220-2435` (schedule: board, machine change, refusals, days, order, started steps, two people at once 2395, rights), `2437-2613` (floor attacks: firm stock, stale screen 2549, history 2568, DB refuses duplicate order/negative 2579), `2615-2728` (Jobs on Floor), `2730-2903` (delivery date, hold, run order, long step, plan forward, bulk release), `2905-3037` (whole ladder and everything at once 2964); unit `ready-check.test.ts`, `schedule-rules.test.ts`.

### Gaps / weak points vs SAP S/4HANA, D365, print MIS
- Only released jobs can be scheduled (`PLANNABLE` 22), and release needs all stock held. So the board never shows work waiting for material; a planner cannot load the press with jobs before the paper arrives or schedule by material availability date. SAP/D365 schedule planned/created orders and use the schedule date for availability; print MIS (Pace, PrintVis) schedule unreleased jobs. The open card's `plannedOperations` JSON has minutes but no board.
- Capacity is day-level minutes per machine: one `capacityHoursPerDay` for every day (`job-schedule.service.ts:219-220`). No factory/holiday calendar (deferred, `docs/manufacturing-plan.md:76`), no weekday/weekend rules, no shift calendar driving capacity (shifts have start/end times, `db/schema/production-masters.ts:221-235`, but are only a label on a step), no planned start/end time within a day, no efficiency/utilisation factor, no crew/labour capacity.
- Infinite by default: overload is shown, never refused (`schedule-rules.ts:4-10`). `planForward` is a greedy per-job finite loader only when that one job is planned; it does not re-sequence other jobs, has no priorities, and reads other jobs' load without any lock (222-228), so two planners planning different jobs at the same moment can both book the same free hours (only the same job is serialised). Backward scheduling from the due date: not found (only a "after delivery date" warning).
- Setup/make-ready: one fixed make-ready minutes and waste per machine (`operations-plan.ts:25-28, 135-136`); no sequence-dependent setup (same die, same colours, same paper, wash-ups, Pantone changeovers), no changeover matrix, no sequence optimisation on a machine; run order is manual.
- No machine breakdown / downtime calendar; a machine taken out of use only warns (82-85).
- No optimistic check on the platform plan routes: `manufacturing.controller.ts:49-65` call the service directly with no version; on compat routes `__v` is optional, a request without it is not checked (`compat-version.ts:9-10, 15`). `__v` is the whole card's `updated_at`, so any card change (hold, order increase) also invalidates an open schedule screen (coarse but safe).
- Bulk release takes one reason for every job's warnings (`job-floor.service.ts:120, 129`).
- Rights are not segregated: the same `jobcardgenerate_update` edits the card, releases it, holds it and schedules it. No separate release or scheduling right; no approval for releasing with warnings.
- Release record does not keep the calculation snapshot revision or a planned cost; `job_card_releases` has no "one open release per card" constraint (logic only) (`db/schema/manufacturing.ts:16-33`).
- Tooling: plates are process steps per job, never tools ("Plates are made per job and have no tool master", `domain/tool-needs.ts:9-11`); the `tools` master (die, emboss block, foils block) has no impressions, life, condition, location, sharpening/rework history or remaining-life check (`db/schema/production-masters.ts:153-186`). Tool life tracking: not found. Tool availability across simultaneous jobs (one die booked on two machines the same day): not found.
- JDF/JMF/XJDF, CIP3/CIP4 PPF ink-key presets, press MIS integration: not found (repo-wide grep for JDF/CIP3/XJDF in `src` returns nothing). The PDF coverage reading could feed ink keys but does not.
- The steps `start`/`finish` of the JC lifecycle are not called by any production entry yet (covered by the earlier report; production entries are M3, plan only).
- Overs/unders per product after release, cost split, change orders: see stages 2 and 3.

---

## Summary table

| Area | Strong | Weak / missing |
|---|---|---|
| Job Sheet | ordered order+sheet locks; pending/over-plan cap; approved-ArtWork + same-revision gate; system BOM with reasoned override frozen at Complete; PDF plates via tiffsep with SHA-256; warnings recorded at Complete; DB checks | no `__v`; reopen without reason; manual wastage and UPS; no imposition/spoilage tables; press size not checked for single-product sheets; checks never block |
| Gang Job | 7 checks with Fail/Warn; frozen at submit; sheet locked by link; approval rules + `_own`; streams | no ganging optimisation; overs only warned; auto-approved by default; press size skipped when cut > 1 |
| Job Card | frozen copy; one live per sheet under lock; calculation snapshots with inputs, SHA-256, calculator version; JMD one per card as approved MR lines; cancel/revoke guards; order increase with undo | no `__v` on edits; UPS-only cost share and no costing; decrease/stop-row/reprint not built; JMD need date = delivery date |
| Release | gate re-run under lock; stock complete only on held stock; tools, demand, rates, hold; baseline frozen; unrelease keeps history; bulk release per-job transactions | release needs all stock, so nothing unreleased is scheduled; one reason for bulk; one right for everything |
| Scheduling | precedence rules; reasons on machine change; run order with locks; plan forward with load; `__v` on compat routes; warnings that clear themselves | day-level, infinite by default; no calendar/holidays/shifts capacity; no sequence-dependent setup or optimisation; plan-forward load race across jobs; no backward scheduling; no JDF; no tool life |
