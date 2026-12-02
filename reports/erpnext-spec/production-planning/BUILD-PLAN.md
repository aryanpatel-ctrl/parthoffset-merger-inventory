# Production Planning: build plan to match ERPNext (2026-12-01)

**Source.** The exact ERPNext spec (A–D, about 750 fields and 200+ rules, each run on test.localhost) was mapped item by item onto our app (map-A … map-D, 1,777 rows).

| Part | Same | Partly | Missing | Owner choice | ERPNext bug (we do it right) | N/A |
|---|---|---|---|---|---|---|
| A Production Plan | 96 | 197 | 47 | 85 | 45 | 64 |
| B Work Order and Manufacturing Settings | 101 | 140 | 40 | 36 | 22 | 61 |
| C Job Card, Workstation, capacity | 148 | 62 | 47 | 26 | 38 | 22 |
| D MPS, forecast, MRP, Bin, reports | 64 | 113 | 145 (87 of them forecast/MPS) | 40 | 53 | 15 |

**Rules for the whole build:**
- Use ERPNext's field names and words on screens.
- Where ERPNext has a bug (79 found), build the correct behaviour.
- The owner's choices stay: no BOM, Job Sheet / Gang Job instead of a separate Production Plan, one MR per Job Card through Review, no cost on screens.

## Our own bugs found (fix first)
1. When a job is sent, the steps that couldn't be booked are thrown away; nobody is told (production-job.service.ts:258).
2. "Plan on machines" always shows a fixed message and hides those steps (ProductionJobDoc.jsx:187).
3. A completed card still blocks its whole booked time; a running card blocks nothing.
4. Book by hand ignores the step order.
5. Produced quantity per order counts only completed Job Cards (job-card.service.ts:943).
6. A stopped job keeps blocking its machines. Fix: setting `manufacturing.stop_releases_bookings`, on by default.

## Phase 1: Scheduling core (B-WP1, B-WP3, C-WP1, C-WP2, B-WP2)
- **Planned Start Date** on the Job Card: it is the Production Planning page field and booking starts from it. **Planned End Date** = the latest end of its steps. **Expected Delivery Date**, with a warning when the job will finish late. Re-plan when the start date changes.
- **No free slot:** setting `manufacturing.no_slot` = warn (default) / refuse, with ERPNext's message. The steps not booked and the reason are shown after submit and on the job.
- **Job Capacity** per machine (parallel jobs). **Workstation Type** on a step books the free machine of that type that finishes first. **Time Between Operations** also applies between two jobs on one machine.
- Running time blocks booking; a finished card frees the rest of its booking; Stop releases bookings.
- **Scheduled Time** rows, one per working slot. The Operation Card gets a "Scheduled Time" tab, and the board draws the slots.
- Work Order page: an **Operations** grid and a **Required Items** grid with ERPNext's columns, the Time section (Planned / Actual Start and End, Lead Time) and progress bars.

## Phase 2: Shop floor exact (B-WP5, C-WP4, C-WP5, C-WP6, C-WP8, C-WP11, C-WP12)
- A **Manufacturing Settings** page in ERPNext's layout (Capacity Planning, Allow Overtime, Allow Production on Holidays, Capacity Planning For (Days), Time Between Operations, Enforce Time Logs, Working days, the no-slot rule).
- **Time Logs** with From Time / To Time, several employees per Start, and clash checks on machine (capacity-aware) and operator, using ERPNext's messages.
- **Workstation** form: Job Capacity, Description, Status (Production / Idle / Off / Problem / Maintenance / Setup; Maintenance or Problem blocks starts and booking), working hours with Enabled, and Total Working Hours.
- **Plant Floor** page back on the menu (filters, status cards, Stock Summary of the production floor).
- Machine Planning board: show actual runs; dragging a booking = book by hand, keeping step order and moving the later steps.
- Operation Card words: Workstation Type, Posting Date, Final Product, Pending Qty, Remarks; the Complete dialog with ERPNext's fields.
- Downtime Entry: Operator required when the plant has floor people.

## Phase 3: Plan side on the Job Sheet / Gang Job (A-WP1–WP6, WP9, WP11, WP12)
- Plan status rolled up with ERPNext's words. Posting Date, Total Planned Qty, Total Produced Qty, a progress bar, and Connections on the right (Work Order, Material Request, job work, Reserved Stock).
- "Get Sales Orders" filters in the artwork picker: Item Code, Customer, Sales Order Status, From/To Date, From/To Delivery Date.
- Create ▸ Job Sheet from an Order or Customer PO, with ERPNext's refusal when the order isn't available.
- Ordered, Produced and Pending Qty per sheet row and per order (fixes bug 5).
- **Production Plan Summary** report per Job Sheet; **Download Required Materials** (CSV).

## Phase 4: Material planning (D-WP1–WP5, A-WP7, A-WP8)
- **Material Requirements Planning** screen on our existing MRP engine: filters, ERPNext's columns, one row per need date, Make Purchase Requisition. Runs nightly; bucket view.
- **Stock Projected Qty** report (Actual, Reserved, Ordered, Requested, Planned, Projected), plus those columns on Stock Balance.
- **Production Planning Report**: per job, materials needed vs in stock vs coming. Material availability on the Work Order.
- Raw-material figures per job line (Projected, In Stock, Ordered, Safety Stock, MOQ, net Required Qty) with ERPNext's settings.
- "Stock Reserved / Partially Reserved" on the Work Order, plus Reserve / Unreserve and a Reserved Stock view.
- **Item Lead Time** (buffer, manufacturing time and capacity) on the Planning Policy.

## Phase 5: Reports, views, dashboard (B-WP6, C-WP7, D-WP8–WP11)
- **Work Order Summary** (Based On, planned and actual dates, Age, 3 charts). **Work Order Stock Report** (new). **Production Analytics** with status rows and ranges. **Work Order Consumed Materials**. **Job Card Summary** with ERPNext's filters, columns and chart.
- Calendar and Gantt views of Work Orders.
- Manufacturing dashboard cards and charts.
- A notification when an MR's material is received.
- The Manufacturing menu in ERPNext's order.

## Owner questions (optional parts)
1. Allow Overtime: ERPNext also books on holidays. Ours keeps holidays off (recommended).
2. Material Request for finished goods to make for stock (ERPNext "Get Items From: Material Request"): needed?
3. Sales Forecast + Master Production Schedule + forecasting report (87 items): needed in a make-to-order plant?
4. Operation extras: manual Create Job Card with batch split, Sub Operations, Corrective Operation, half-day holidays: needed for printing?

## Owner answers (2026-12-01)
1. Allow Overtime: **same as ERPNext**. With it on, jobs are also booked on holidays.
2. Material Request for finished goods (make to stock): **not now**.
3. Sales Forecast / MPS / forecasting: **not now**.
4. Operation extras (manual Create Job Card with batch split, Sub Operations, Corrective Operation, half-day holidays): **build all**, in a Phase 6.
