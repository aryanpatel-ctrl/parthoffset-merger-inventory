# Rev3 PDF gap analysis, part A (pages 1-7 and the related rows)
Repo at f0bc02e3. Paths are under backend/src unless they start with frontend/. Status key: BUILT / PARTIAL / MISSING / CONFLICTS (a deliberate owner decision). Every row in scope was checked; none is marked NOT CHECKED.
How the platform maps to the PDF: CPO → Order (one per product = the PDF's sales line) → SOB (specs) → ArtWork → Job Sheet → Job Card (= work order) → calculation snapshot + JMD → MR (approval = stock hold) → PRQ/RFQ/QR/PO → GRN → Material Issue → Submit to Production (= release) → Operation Cards (= process orders).

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p2-01 | One sales line per SKU, with date and destination | BUILT | modules/sales/sales.module.ts:58-95; db/schema/sales.ts orders_received | The due date is etcDays |
| p2-01x | Conflicting quantities or dates resolved before confirming | PARTIAL | sales.module.ts:51 ORDER_LEAD_DAYS | Only the lead time is checked |
| p2-01x | Credit hold needs approval | BUILT | sales/order-flow.service.ts:17-54 | |
| p2-02 | Specs: dimensions, board, grain, GSM, colours, sides, finishes | BUILT | SOB; sales.ts:210 | |
| p2-02x | Quantity tolerance, packaging and inspection criteria | PARTIAL | over_production_pct is global; production.ts:126 piecesPerPack | No tolerance per line or customer |
| p2-03 | Prepress check: PDF against die, bleed, fonts, barcodes | PARTIAL | artwork/domain/artwork-rules.ts:26-34; artwork.module.ts:31 | Optional by default |
| p2-03x | Corrections raise the revision | BUILT | db/schema/artwork.ts:74-100 | |
| p2-04 | Drive proof per version; decision, approver and date stored | BUILT | artwork.ts tokens and decisions | |
| p2-05 | Lock the approved file, its hash and evidence to the sales line and job sheet | PARTIAL | artwork/artwork-fingerprint.service.ts:27-35 | Drive files are not hashed; no Locked status; evidence optional |
| p2-05x | A later change → hold and impact review | PARTIAL | artwork.module.ts:54-56 | No Change Request document |
| p2-SO | Sales order: Draft > Confirmed > In production > Part delivered > Delivered > Closed | PARTIAL | sales.module.ts:64-75; sales/domain/holds.ts:44-70 | |
| p2-AW | Artwork: Draft > Internal review > Client review > Approved > Locked | PARTIAL | artwork.module.ts:41-59 | |
| p2-hold | Credit, commercial or quality hold blocks job release | PARTIAL | job-sheet.service.ts:321; job-demand.service.ts:111; manufacturing/production-job.service.ts:257-262 | Not checked at Submit; no hold types |
| p2-repeat | Repeat order confirms the approved version and spec | PARTIAL | artworkKind new/repeat | |
| p2-rule | A folder link alone isn't proof of the approved revision | PARTIAL | artwork-rules.ts DRIVE regex | |
| p3-01 | Layout: sheet, usable area, grain, gripper, ups | PARTIAL | production.ts:64-67,120 | No usable area or positions |
| p3-01x | One artwork per sheet | BUILT | job-sheet.service.ts:300,468 | |
| p3-02 | Route with in-house, subcontract or either per step | PARTIAL | production-masters.ts:305 may_run_outside | |
| p3-03 | Yields planned backwards | PARTIAL | production/domain/operations-plan.ts:6-22; backward-plan.ts | Planned forward |
| p3-03x | Setup waste once; units explicit | BUILT | operations-plan.ts:162 | |
| p3-04 | Consumables from the consuming step's input | PARTIAL | finish-rules.ts:117-133; job-calculation.service.ts:52 | Uses press sheets |
| p3-04x | Missing rate, coverage or conversion → Incomplete, never zero | CONFLICTS | job-calculation.ts:76,82; ink_coverage_unread 25%; finish-rules.ts:134,157 | |
| p3-05 | Approve the job sheet as one frozen revision | PARTIAL | job-sheet.service.ts:592; production.ts:84,305-333; job-cost.service.ts:74 | |
| p3-05x | Every line Complete before approval; recalculate on change | PARTIAL | job-calculation.service.ts:76-83 | |
| p3-board | 2,500 net, 2,805 gross | BUILT | production-rules.ts:38-48 | |
| p3-ink | Coverage × area × sheets × calibrated rate | PARTIAL | ink-rules.ts:28,138 | Rate per paper class |
| p3-film | Film and coating formulas | PARTIAL | finish-rules.ts:6-15 | Press sheets |
| p3-glue | Glue per piece; packing by pack size | CONFLICTS | job-calculation.ts:1-9 (typed) | |
| p3-calc | Calculation Draft > Calculated > Complete > Approved > Frozen | PARTIAL | production.ts:324,352; submit-check.ts:86 | |
| p3-rule | Combined allowance not added again | BUILT | operations-plan.ts | |
| p4-01 | List plate sets, die by revision, blocks | PARTIAL | process-step-rules.ts:15-21 | |
| p4-01x | A missing tool → tooling request, not MRP | BUILT | production-masters.ts:323-359 | |
| p4-02 | Blank plates issued, or processed plates received | PARTIAL | process-steps.module.ts:52-70 | No blank plates |
| p4-02x | Remake: reason and an extra blank plate | PARTIAL | process-step-rules.ts:226-235 | |
| p4-03 | Plates Ready at release; die before die cutting | BUILT | submit-check.ts:61-64; operation-readiness.service.ts:165-174 | |
| p4-03x | Die drawing checked against the locked artwork revision | MISSING | — | |
| p4-04 | Scan tools out and back; usage count | MISSING | — | |
| p4-04x | A tool at a vendor stays visible | BUILT | production-masters.ts:344-347 | |
| p4-05 | Inspect, store and reuse tools | PARTIAL | reuse action | |
| p4-05x | Block damaged tools; retire revisions | PARTIAL | tools.status 0/1 | |
| p4-plates | Blank plates in MRP; finished sets are tools | PARTIAL | — | |
| p4-dies | Revision, location, condition | PARTIAL | — | |
| p4-life | Tool lifecycle | MISSING | — | |
| p4-rule | Tools outside MRP | BUILT | — | |
| p5-01 | WO with links, quantity, due date, priority | BUILT | production.ts:209-249 | |
| p5-01x | Estimate kept apart from firm demand | PARTIAL | planning.service.ts:60-66 | |
| p5-02 | Process orders with dependencies, mode, units, QC plans | PARTIAL | production-job.service.ts:283-298 | Linear only |
| p5-02x | No duplicate operations on replanning | BUILT | — | |
| p5-03 | Capacity: calendars, shifts, skills, maintenance | BUILT | machine-planning.service.ts:203-291 | At submit |
| p5-03x | Overload → change slot, machine or vendor | BUILT | — | |
| p5-04 | Outside work timing | PARTIAL | job_work_days | |
| p5-04x | Vendor conflicts resolved first | MISSING | — | |
| p5-05 | Approve the plan; dated demand; MRP before release | PARTIAL | — | |
| p5-05x | Forecast replaced by firm demand | MISSING | — | |
| p5-mode | Planned mode; final at start | BUILT | operation-card.service.ts:1535-1590 | |
| p5-plan | Production plan states; schedules retained | MISSING | production-plan.service.ts | |
| p5-rule | Check at plan; verify at each start | BUILT | operation-readiness.service.ts; operation-card.service.ts:165-205 | |
| p6-01 | Group needs; job-specific stock respected | PARTIAL | mrp-rules.ts:19-27,78-90 | |
| p6-01x | Exclude quarantined, expired, reserved | BUILT | reservation.service.ts:15-24 | |
| p6-02 | Net shortage | BUILT | mrp-rules.ts | |
| p6-02x | Count supply once | BUILT | — | |
| p6-03 | Safety stock, MOQ, pack, lead time | BUILT | mrp-rules.ts:71-76 | |
| p6-03x | Skip when covered | BUILT | — | |
| p6-04 | PR → RFQ → compare → PO | BUILT | purchasing README | |
| p6-04x | Track partial; escalate late | BUILT | — | |
| p6-05 | GRN into QC hold; rerun MRP | PARTIAL | grn.service.ts:94-104 | No rerun |
| p6-05x | Segregate failures; return | BUILT | grn.service.ts:97-101 | |
| p6-ex | 8,000 example | BUILT | — | |
| p6-pol | Policy per item and site | BUILT | stock.ts material_planning_policies | |
| p6-repl | Projected trigger; transfer before buying; one proposal | PARTIAL | floor-top-up.service.ts:55-60; reorder.service.ts:61-66 | |
| p6-rule | MRP proposes, purchasing commits | BUILT | — | |
| p7-default | Reserve at release | CONFLICTS | reservation.service.ts:49-61 | Held at MR approval |
| p7-01 | Release checklist | PARTIAL | submit-check.ts:52-96 | No QC, capacity, vendor or hold checks |
| p7-01x | Blockers listed with owner | PARTIAL | production-job.service.ts:274-277 | |
| p7-02 | Atomic lot reservation | PARTIAL | reservation.service.ts | Item level, derived |
| p7-02x | Refresh when another job took stock | BUILT | — | |
| p7-03 | Schedule in order | BUILT | machine-planning.service.ts:333 | |
| p7-03x | Urgent change needs approval | PARTIAL | production-priority.service.ts:73 | |
| p7-04 | Issue: request, scan lot, location | PARTIAL | material-issue.service.ts:207-212 | No scan |
| p7-04x | Issue only the balance | BUILT | mr.service.ts:1153 | |
| p7-05 | Authorise start | BUILT | machine-screen.service.ts:62-112 | |
| p7-05x | Block on a failed check | BUILT | — | |
| p7-res | Reservation keeps stock in place | BUILT | — | |
| p7-issue | Reservation moves to the floor | BUILT | mr.service.ts:1157-1170 | |
| p7-cons | Consumption charged once | BUILT | operation-card.service.ts:1741 | |
| p7-ret | Return releases the reservation | PARTIAL | material-issue.service.ts:471 | |
| p7-floor | Floor top-up to max | BUILT | floor-top-up.service.ts | |
| p7-rule | Transfer frees nothing; PR apart from issue | BUILT | — | |
| p20 sales line / artwork / JS / plan / MRP run / PR / RFQ / PO / GRN / return | State lists | PARTIAL ×7, MISSING (plan), BUILT (PO, GRN; names differ) | see above; stock.module.ts:50-60; planning.ts:74 | |
| p21 WO / reservation / internal request / transfer / tool | State lists | PARTIAL / CONFLICTS / PARTIAL / PARTIAL / MISSING | production.module.ts:118-140 | |
| p23 calc line / rate / proposal / plate set / expiry / exact names | State lists | CONFLICTS / PARTIAL / PARTIAL / PARTIAL / PARTIAL / CONFLICTS | holds.ts:44-56 | |
| p24-25 approvals | Order/proof PARTIAL, job and release PARTIAL, buying BUILT, receipt/issue BUILT, reschedule PARTIAL, calc release CONFLICTS, expiry PARTIAL, masters MISSING, maker ≠ approver PARTIAL | | workflow.service.ts:193; po.service.ts:424 | |
| p26 screens | Sales line, artwork, job sheet, plate set, BOM line, route editor, tool register PARTIAL; WO, schedule, MRP review, shared fields BUILT | | frontend routes | |
| p30 links | artwork, WO, operation, purchase links, site keys BUILT; sales line, job_revision, BOM/route, slot/tool, demand/proposal PARTIAL; step_dependency MISSING | | | |
| p32 links | plate_set, uom_conversion, planning_policy, rate_version PARTIAL; calc_line CONFLICTS | | | |
| p33 ledger | Receive, inspect, reserve, issue, additional issue, movement record BUILT; return unused PARTIAL | | | |
| p36 checks | Floor reservation PARTIAL; calculation CONFLICTS; expiry PARTIAL; plates PARTIAL | | | |
| Exc01 | Steps BUILT; decision PARTIAL; duplicate-scan test MISSING | | | |
| Exc02 | Steps and test PARTIAL | | | |
| Exc03 | Steps PARTIAL; overlap test BUILT | | | |
| Exc14 | Steps and test BUILT | | | |
| Exc19 | Steps PARTIAL; test BUILT | | | |
| Exc20 | Steps and test CONFLICTS | | | |
| T01-T10 | T02, T03, T06, T08 BUILT; T01, T04, T07, T09, T10 PARTIAL; T05 MISSING | | | |
| T26-T29 | T26, T28 BUILT; T27 CONFLICTS; T29 MISSING | | | |
| M1-M11 | M1-M9 and M11 PARTIAL; M10 CONFLICTS | | | |
