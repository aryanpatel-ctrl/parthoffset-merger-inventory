# Final flow: Customer PO to Material Planning

Status: agreed with the owner 2026-11-07. This is the order of work and overrides earlier plans where they differ.

2026-11-11, owner: no BOM ("it adds complexity"). It is removed: screens, routes, rights, tables (migration 0124). A job's materials come only from its Job Sheet (paper), its imposed PDF (ink) and the approved material rules (film, glue, coating, plates, packing). Rows below that name a BOM are history.

2026-11-17, owner: no material rules ("those make the complication"). Removed: the Material Rules screen, routes, rights and table (migration 0149). Film, foil, varnish, glue, plates and packing are typed on the Job Card, in its "Material for this job" box (item, quantity in its stock unit, remark), while the card is open; its demand and MR follow. A step that uses a material with nothing typed is a note, never a stop. Jobs not cancelled kept what the rules had put on them, as typed lines. Rows below that name material rules are history.

Each step is built, tested on `parthoffset_dev` through the screens, and reported before the next starts.

## The flow

Customer PO → Sales Order → SOB → Artwork → Job Sheet → Gang Job → Job Card → Job calculation → JMD → Material availability → MRP and procurement

Then: Material readiness → Release → Scheduling → Production.

## Five rules

1. SOB is not a material list: SOB says how the product is built; the Job Card says what the job uses besides its paper and ink (typed on it, 2026-11-17).
2. JMD is one job's actual demand, made from its Job Card.
3. The Ink Calculator works out ink from the imposed PDF; no rule names ink.
4. A Gang Job does not replace Job Cards: shared printing and each product's finishing both stay traceable.
5. MRP is not procurement: MRP says what to replenish, procurement commits.

## What changes from what was built

| Step | Final flow | Was | Change |
|---|---|---|---|
| 1 Customer PO | A record with the original PO file and product lines | A PO number on Orders | New `customer_pos` document. Accepting makes the Orders. The Order form still works and links to it |
| 2 Sales Order | One line per product with its own delivery date | Separate Orders | Orders stay the lines, under the Customer PO. Delivery date per line is added |
| 3 SOB | Approval and revisions | Pending or Complete | Add revisions and approval |
| 4 Artwork | Revisions kept, latest approved used | Built | Check against this flow |
| 5 Job Sheet | Calculation inputs, no duplicated rules | Built, ganged rows on one sheet | Rows stay: each row is its product's sheet, the head what they share (decided at step 7) |
| 6 BOM | Selected and validated after the Job Sheet, each line naming its calculation method | Selected on the SOB, one job-calculated type | SOB keeps suggesting defaults; final version confirmed at the Job Sheet; method on each line |
| 7 Gang Job | Its own record, validated and approved | Not a record | New `gang_jobs` document. Replaces the earlier decision not to build it |
| 8 Job Card | One per product, linked to the Gang Job; one shared print run | One per sheet with product rows | The existing card is the shared print run; a product Job Card document each under it. Release, Material Issue and entries stay on the print run |
| 9 Job calculation | Frozen snapshot of BOM, calculators, inputs | MR from the Job Card | New `material_calculation_snapshots` |
| 10 JMD | Lines for shared and product demand, with allocation | MR lines | New demand document. Shared paper and ink counted once |
| 11 Availability | Free = eligible − firm reservations, per location | Figures on MR | New report on eligible stock |
| 12 MRP | Transfer first, then existing PO, then PRQ, then PO | Reorder list, manual MR | New Planning module. PRQ replaces advance MRs; job demand replaces job MRs; RFQ, PO, GRN and QC stay |

## Progress

| Step | State |
|---|---|
| 1 Customer PO | Done 2026-11-07, used on real data |
| 2 Sales Order | Done 2026-11-07. Orders are the lines. A line's delivery date sets its Order's ETC, the one due date, so Release, schedules and progress all follow. ETC now runs to 365 days |
| 3 SOB | Done 2026-11-07. Approval through Approval Rules: no rule, approved at once as before. Revisions V01, V02 frozen in `sob_revisions`. Board direction added. A change of an approved SOB is its next revision, with no second approval: to review with the owner |
| 4 Artwork | Done 2026-11-07. Revisions and decisions were already built. Added the 7 prepress checks per revision, with who and when, and a setting to require them, off by default |
| 5 Job Sheet | Done 2026-11-07. Complete records each row's ArtWork revision and BOM version, and keeps what the technical checks said. The checks warn and never stop it: a PDF page bigger than the sheet, a thin plate, a process no BOM or material rule answers, rows whose BOMs ask different papers, a separated sheet that can't fit or is missing where only part of a sheet is laminated. A row takes its separated sheet size and sheets from one printed sheet. A Job Card is refused if the ArtWork moved to another revision after Complete. The printing sheet is the paper's size divided by the Cut: Job Size is not on the form, so a Cut over 1 compares areas only. Step 1 corrected: a Customer PO line now carries the paper type, needed to accept, because an Order with none could not reach a Job Sheet |
| 6 BOM | Done 2026-11-07. Every BOM line names its method, worked out from the line: Parent-sheet calculator, Ink Calculator, Area-based calculator, Consumption rate, Packing configuration. Only ink at Printing takes the Ink Calculator, so glue, stored as an ink item, needs a rate. Each Job Sheet row holds its final BOM version: a new row starts from the SOB's, which stays a suggestion, and the sheet may change it or take none. Complete refuses a version that no longer fits, checked with the GSM of the sheet's real paper, and a completed job keeps its version. No BOM only warns, so an Order is never blocked. Warnings added: none chosen, no BOM fits, the BOM's paper differs from the sheet's, a BOM line for an operation the job doesn't ask, packing with no pieces in one pack. A row takes its pieces in one pack. Reopening from the form now works: it always failed when every field came with the status |
| 7 Gang Job | Done 2026-11-07. New `gang_jobs` document, draft to approved through Approval Rules: no rule, approved as it is sent. Made from a complete Job Sheet of two or more products, taking its number (GJ-261107-G). The seven checks are each OK, Warn or Fail; a Fail stops it going for approval, and they are kept as they stood. It shows each product's stream and what comes off. Once sent its sheet can't be reopened. A sheet of several products makes its Job Card only from an approved Gang Job; one product needs none. One Job Sheet stays: its rows are the products' sheets and its head what they share, so rows are not split out. Every ganged row needs its separated sheet |
| 8 Job Card | Done 2026-11-07. On a ganged sheet the existing Job Card is the shared print run, which keeps the paper, ink, plates, MR, Release and printing, counted once, and each product gets its own Job Card document under it (JC-261107-G-1), linked to the Gang Job and its SOB, moving with the print run. Release, Material Issue, MRs, Dispatch and Reports stay on the print run, so they were not rebuilt. One product alone stays one Job Card. `planOperations` runs when the card is made and is saved; Release uses the same calculation. After Gang separation each product runs its own stream on its separated sheets |
| 9 Job calculation | Done 2026-11-07. `material_calculation_snapshots`: one revision per change, frozen with the BOM versions, the Job Sheet revision, the PDFs' name and SHA-256, the rules, the calculator version, the quantities and a state. Made when the Job Card is made, and again only if something it reads moved; earlier revisions stay. Paper and ink are shared and counted once; a material at a shared step is counted once however many BOMs name it; one at a product's own step is that product's, on the planned input of that step and its separated sheet. BOM line, else approved rule, else said and never guessed: the job then stands for review, as it does with no steps planned or no ink. BOM lines and rules go through the one `materialsFor`. Each product's share of what is shared is its UPS, for costing |
| 10 JMD | Done 2026-11-07. `job_material_demands` and its lines: one per Job Card (JMD-261107-G), following its latest calculation, with the change on its history, moving with the card. Shared lines are the print run's and count once; product lines are each order's. Required comes from the calculation. Reserved, issued, returned and remaining are read live from the MRs, stock and return slips and laid over an item's lines, never stored. An MR now asks what the demand says, so a BOM's material reaches it, once the job's steps are planned; with none planned it falls back to the rules on the whole sheet. Complete or incomplete: incomplete stops Release (owner 2026-11-06). The product share of shared lines is on the calculation |
| 11 Availability | Done 2026-11-07. The Material Availability Report on the Job Card, live, per material of the demand: Free = Eligible − Firm Reservations. Eligible is the reservations' own usable stock at the plant, shown by place. Stock in QC, blocked, expired or held, kept for a job, or in WIP, scrap or at a job worker is named and never free; usable stock at another plant is shown apart. What is held for this job counts for it, what is held for another never does. Open POs stand beside a shortage with their dates and never reduce it |
| 12 MRP | Built 2026-11-07, checked against the master-data blueprint 2026-11-08. The owner chose the full flow over a bridge. A Planning module: `mrp_runs`, `mrp_proposals`, deciding in the owner's order: transfer, then supply coming (expedite a PO that lands late), then a requisition waiting for approval (said apart: not supply, MRP-04), then buy, brought up to MOQ and pack. A proposal is advice. PRQ is its own document and number with one approval, on the lines RFQ and PO already read. A job's demand is held on lines flagged `system_demand`: it holds, is issued and returned, and never buys. An extra request on such a job never buys either: its shortage is MRP's. Buying for stock is a PRQ wherever it is raised. Job MRs, Create Requisition and the Buying List are gone. A job that already had an MR finishes on it. A step a routing always runs has its material calculated though no SOB asks it. An ink that can't be worked out is said, not a stop (owner 2026-11-04) |
| Cutover | 2026-11-08. The browser tests moved to the new flow, and what they found was fixed: a demand made before 0116 now gets its stock lines (migration 0118) and its required date (0119), and an older demand starts asking when its card is planned again; the MR page reads a demand as approved, so Create ▸ Supplementary MR is offered on it; a Purchase Requisition keeps files and its cancel refusal says it is being purchased; a requisition takes a department, chosen on Material Planning or else the maker's own; the Material Planning badge counts open Buy, Expedite and Transfer proposals with the screen's own right; the SOB's order increase panel on a demand job says the Job Card and its demand grow, with no MR. Used on `parthoffset_dev`: 261107-G's demand is planned beside 261030-G's old MR |
| BOM chosen by the system | 2026-11-08, owner's choice (SAP, Dynamics 365, print MIS compared). The SOB page shows nothing of the BOM (owner, same day). The Job Sheet row takes the system's choice, frozen at Complete; another version or none is the planner's, with its reason. Migration 0120. |
| Flow cleanup | 2026-11-08, from an audit of every screen against the flow, checked against SAP and Dynamics. A Purchase Requisition is made on Material Planning and has one approval, on Inventory › Review, line by line (SAP: item-wise release); Material Planning lists its requisitions and links to Review, with no approve of its own. The MR list has two views, Extra material requests (the default) and Purchase requisitions, with the same actions (edit a draft, delete, cancel, close, re-open, amend); a job's demand is never on it. An amended requisition is a requisition (it was made an MR). A new job MR on a Job Card is refused from every route. The Buying List's Create MR route is removed; a stock-level buy from planning is ordered today and needed in its lead time. The dashboard counts requisitions apart and names the reorder card Below Reorder Level; the stock item page shows the reorder level read-only. The MR form with no Job Card points to Material Planning. Customer POs comes first in the menu. Old wording replaced; unused calls to removed routes deleted. |
| Tools and rules | 2026-11-08. The BOM page shows the tools its process needs (die, emboss block, foils block) beside the product's tools in the Tool master, Ready or Missing; never a BOM line. The Job Sheet warns when a repeat order's tool is missing. A material rule approved, made inactive or active again calculates every open Job Card again, so its demand follows; a released job keeps its own. On `parthoffset_dev`: Gloss and Matte thermal BOPP films, UV and aqueous varnishes and gold and silver foils entered, with approved rules for the films and varnishes at researched starting values (each says so in its notes); the test film rule made inactive; BOM-2026-0004 takes glue at 0.2 Kg per 1,000. 261107-G's demand is now complete. |

Tests for each step: the current step and every step before it, plus the security tests. Later steps are not run until reached. One full suite at the end.

## Open after step 12

- Firm reservations with their history (INV-06): holds are still worked out each time.
- MRP runs when asked: no nightly or event run yet (MRP-05). A transfer proposal does not make a transfer document yet.
- Lead time from the planning policy, not each supplier's terms.
- Owner's choice: should an ink that can't be worked out stop Release (the blueprint) or be said only (2026-11-04)?
- The supplier's own quote and return pages are not on the platform: their browser tests fail with "not on the platform yet". Older than the cutover.
- Researched starting values to confirm on the floor: film 16.5 g/m² plus 5%, UV varnish 4.5 g/m², aqueous 5 g/m² (no published figure), glue 0.2 g per carton. Foil has no rule: its use is the stamped area of each design, so it belongs on each product's BOM.
- The films have no planning policy, so MRP proposes the exact 0.342 Kg: a pack size or minimum order (a roll) is the supplier's fact.
- 261107-G keeps BOM-2026-0003 (glue 2.5 Kg per 1,000) for OR-9: its Job Sheet holds that version. Reopen the sheet to take version 4.
- The PO form's own Job Card picker offers only old-path jobs: a new job's buying goes on its requisition, ordered from the Vendor RFQ list's Create PO.

## Standing rules

- Nothing is committed until the owner says so.
- Masters and tests stay on `parthoffset_dev` and throwaway databases. The UAT copy is read only.
- Every screen control is used in a browser test, then on real data.
