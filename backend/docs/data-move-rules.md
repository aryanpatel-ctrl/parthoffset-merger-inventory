# Data move: the owner's rules

Rules the data-move scripts (current app on MongoDB → this platform) must apply. Each one is an owner decision; the
date says when it was made. A script that cannot apply a rule stops and names it; nothing is guessed.

## Rights given to existing roles

The platform checks rights the current app did not have. When roles are copied, these are added:

| Rights | Given to | Why (decision) |
|---|---|---|
| `dispatch_read`, `dispatch_create`, `dispatch_update`, `dispatch_delete`, `shippingLabel_read`, `shippingLabel_create`, `shippingLabel_update`, `shippingLabel_delete` | every role that can open the Dispatch or Shipping Label screen in the current app today | the current app checks no right for them (2026-10-30, question 4) |
| `user_pick` | every role | the user pickers on the PO and process forms list active users' names to anyone signed in today (2026-10-30, question 7) |
| `item_pick`, `supplier_pick` | every role | the paper, ink & chemical and supplier pickers on the MR, PO and RFQ forms list active items' and suppliers' codes and names to anyone signed in today; the full records still need `item_read` / `supplier_read` (lead decision 2026-10-31) |
| `paperType_pick`, `category_pick`, `orderMode_pick`, `client_pick`, `product_pick`, `machine_pick`, `coating_pick`, `lamination_pick`, `binding_pick`, `pesting_pick`, `offsetDie_pick`, `embossBlock_pick`, `foilsBlock_pick` | every role | the screens' app shell loads these masters for everyone signed in today (MasterDataContext); the pick right gives their active rows' names and codes only, the records still need `<master>_read` (lead decision 2026-11-01) |
| `department_pick`, `designation_pick` | every role | the department and designation pickers on the user, MR and issue forms list active names to anyone signed in today; the full lists still need `department_read` / `designation_read` (lead decision 2026-10-31, S5b) |
| `pendingQty_update`, `productWiseProgress_read` | the roles the current app lets in by name: Admin and Super Admin | the current app checks the role name, not a right (2026-10-30, question 8) |
| `settings_read` | every role that holds the current app's `inventorySettings_read` | reading a setting needs a right on the platform; the forms' GST, approval-rule and option lists stay open to anyone signed in, as today (2026-10-31, round 2 question 1; on the platform: GET /admin/form-settings, the fixed list in core/settings/form-settings.ts) |
| `unit_read`, `unit_create`, `unit_update` | every role that holds `item_read`, `item_create`, `item_update` (each by its own) | Master › Units (and Unit Conversions) were a list in the code, under the item master; migration 0191 gave the roles there then the same rule |

Every role gets the dispatch / shipping label rights (both screens and their routes check no right in the current app,
their menu entries none either), the pick rights (`user_pick`, `item_pick`, `supplier_pick`, `department_pick`, `designation_pick` and the app shell's master `<master>_pick` rights); Admin and Super Admin (the current app's own check: the role's name,
case and spaces aside, is "admin" or "super admin") also `pendingQty_update` and `productWiseProgress_read`. The dry run
lists, per role, the rights kept, renamed, not carried and added.

Which role "can open" a screen is read from the current app's role permissions and menu settings at the time of the
move, and the list is shown to the owner before it is applied.

## Opening stock

- Each opening stock line carries the date the current app received that stock (its batch's or its lot's oldest
  receipt), stored as the line's age (`stock_movements.aged_from`). Otherwise every lot would age from go-live
  (2026-10-31, round 2 question 17).

## Material requisitions

- Each MR keeps its requesting department and its urgency (2026-10-31): the current app's `department` (a Department
  master record) becomes `department_id`, the moved department of that record; an MR with only the older text
  `requestingDepartment` (pre-press, printing, post-press, packing, production, store, other, or an id) takes the moved
  department of that name (spaces, hyphens and case aside) or of that id. An MR whose department can't be found that
  way stops the script and is named (the owner adds the department, e.g. "Production" for the Job Card MRs, or says
  which one it is); an MR with neither keeps none. `urgencyLevel` (normal, high, critical) becomes `urgency` as it
  is; none: normal.

## Clients

- A client without a GSTIN (unregistered) takes its GST state code from the state of its billing address: the office
  address, else its first address, matched to the GST state list (`src/core/tax/indian-states.ts`, old names such as
  Orissa or Daman and Diu included). A client whose address state is not on the list, or whose billing address is
  abroad while the client is not overseas, stops the script and is named; overseas clients keep no state (export)
  (2026-10-31).
- A client whose address has no state at all stops the move too (rule `clients.addresses` / `clients.state`): there is
  no "state unknown" on the platform. The dry run names every such client, so the owner completes it in the current
  app before the real run (lead decision 2026-10-31: clean the data before the move, never guess).
- Only the state is required (lead decision 2026-10-31, global-ERP way: GST needs only the state). An address in India
  without its city, district or PIN code is moved with them empty and listed under "Review after the move" (check
  "order masters: client addresses to complete"), for the owner to complete on the platform.

## Order flow

- Two Job Cards that are not cancelled on one Job Sheet (the current app's revoke of a cancelled card while another
  was made) stop the move (rule `jobcards.one_open`): the platform keeps one open card per sheet. The dry run names the
  sheet and both cards; the owner cancels one in the current app first (lead decision 2026-10-31).
- A cancelled (or deleted) order, SOB, ArtWork or Job Sheet with documents made from it that are not cancelled (the
  current app's "cancelled things still move forward") is moved as it is, every document with its exact status, and
  each such chain is listed in the dry run and in the reconciliation under "Review after the move:" (check
  `order flow: inconsistent chains (review after the move)`), for the owner to settle on the platform (lead decision
  2026-10-31).

## How the move works (rules the data move applies; lead and owner decisions 2026-10-31)

- **One tenant, one company, one plant (move.org).** The current app has no companies or plants: the tenant (code
  `parth`, Parth Offset, unless given), its company and its plant are given on the command line; every document and
  stock row is theirs. Storage locations are the current app's locations (warehouse and receiving → store, quarantine,
  production, scrap, in transit → transit); a Job Work location at a vendor is not moved, and stock in one stops the
  move (org.locations).
- **A fresh tenant (move.fresh_tenant).** The move writes into a new tenant, or one only the move wrote into: a tenant
  holding users, roles, masters or documents the move did not write stops it (nothing is merged by guess).
- **Ids (move.ids, lead decision 2026-10-31).** A record with a MongoDB _id keeps it: its UUID is the _id + 00000000
  (the compatibility layer's movedUuid), so the screens' ids, URLs and old emails' links keep working; a record without
  one (a line without an _id) gets a UUID made from its parent's id and position. Every moved record is in the id map
  (`data_move_ids`: collection and _id → table and id), and each run in `data_move_runs`.
- **Dry run and reruns (move.runs).** The dry run reads everything, plans every object type and writes it all in one
  transaction rolled back (the database checks every row; nothing stays). `--apply` writes one transaction per object
  type; a second run skips every row already written (the same ids) and writes only what is new: a record changed in
  the current app after its move is not overwritten, the reconciliation shows it.
- **Nothing guessed (move.stop).** A value no rule covers (an unknown status, a reference to a record the current app
  does not have, a value the platform's own checks refuse) stops the run before anything is written, naming the rule and
  the record; the owner corrects the current app's data, or decides a rule.
- **Who did what (people.who).** Every created by / decided by / sent by is the moved user; a user the current app no
  longer has stops the move. Every moved record's first change document says where it came from (collection, _id, its
  status there), with its maker and date.

### People and rights

- **Users (people.users, people.passwords).** One per user name (case aside); their password moves as its bcrypt hash
  (they sign in as before); a password that is not a bcrypt hash stops the move. A user still to make their first login
  changes the password at the next one. Status 1 active, anything else inactive.
- **Departments, designations, roles (people.unique).** One per name, case aside; a second one stops the move. The role
  named Super Admin holds every right on the platform (its list is not mapped).
- **Rights (people.rights).** Each current right becomes the platform's right(s) by the compatibility layer's map
  (`src/compat/rights-map.ts`, approved by the lead 2026-10-31), its "broadens" pairs too: e.g. `inventoryStock_read`,
  `materialIssue_read`, `stockTransfer_read` → `stock_read`; issues, transfers and `inventoryStock_adjust` →
  `stock_post`; `vendorRFQ_update` → `rfq_send` + `rfq_quote`; a master's `_delete` → its `_update` (deactivated, never
  deleted); `inventoryLocation_*` → `org_manage`. A right of the same name is kept. Also (lead decision 2026-10-31):
  `inventoryDashboard_read` → `dashboard_read`; `notification_read` (and the bare `notification`) → nothing (the inbox
  is open to anyone signed in); report pages → the platform's report rights (`inventoryReports_read` →
  `inventoryReport_read`; `pendingQty_read`, `pendingQtyReportUpdated_read` kept; Product-Wise Progress by the role rule
  above); a document's report page (`artWorkReport_read`, `jobcardgeneratereport_read` …) → that document's read right
  (the platform's reports are its lists). Not carried, with why: Job Work, gate entries, supplier terms, substitutes,
  manual debit notes, PO and RFQ approval (`src/data-move/rights.ts`, NOT_CARRIED). Any other right stops the move.

### Masters

- **Items (items.*).** Paper and Ink & Chemical masters become items of type paper and ink (paper named "<quality> -
  <GSM> GSM - <mill>", its sizes in inches); films, packing and other goods the current app keeps without a master become
  one item per type and name (spaces and case aside) in the unit their lines use; a paper or ink line without its
  master stops the move. Every ink is marked Floor Inventory and every other item Store Inventory (owner 2026-11-05: the
  master can change it). Codes: the master's own when valid and unique, else the type's pattern (PAP00001 …) in the order
  they were made; the counters continue after them. Units: the master's purchase units and every unit a document line
  used with its conversion factor (one factor per unit, else a stop); an HSN code that is not 4, 6 or 8 digits stops.
  Paper Type (owner 2026-11-30): every moved paper item (master, named by text, or made for a Job Sheet) gets the one
  active paper type whose name is its quality, case and spaces aside, written right after the paper types; none or
  several: left blank and listed in the report, one line per quality.
- **Reorder levels (items.reorder; owner 2026-11-02: the Reorder Levels page is the one place for an item's minimum).**
  Every ItemReorderRule, active and removed, for the move's company, on its item (its master, else the item made for
  its type and name: a rule by name makes it like a document line); a level or reorder quantity not above 0, a unit
  other than the item's stock unit, or a second active level of one item is not moved and is listed. A Paper / Ink &
  Chemical master's minimum stock level with no active level for its item becomes one (its reorder quantity, else the
  minimum; 7 lead days), counted in the summary. The items keep no minimum of their own.
- **Suppliers and vendors (suppliers.*).** Suppliers keep their Supplier ID (PARS…, the counter after the highest);
  GSTIN checked with its check character, PAN from it; one active supplier per GSTIN. The Vendor master (tooling)
  becomes suppliers with the tooling role; a vendor with a supplier's GSTIN is that supplier, with both roles.
- Order masters, the order flow, process steps, dispatches and shipping labels: the sections below.

### Order masters (orders.masters.*, clients.*, products.*, tools.for)

- Masters keep their status: 1 active, 0 inactive; deleted (2) → inactive (the platform never deletes a master), said
  on its change document; any other status stops (masters.status).
- One paper type, category, order mode or production option (coating, lamination, binding, pesting) per name (case and
  spaces aside, deleted ones included); a second one stops. Category and paper type codes lose the current app's
  prefix (PARC-BO → BO, PARPT-AP → AP); a category whose code doesn't fit, or that allows no paper type, stops. A
  category's size measures are what all its products' sizes have, else the platform's default for its name.
- Clients keep their code (PARC…, the counter after the highest). A valid GSTIN: registered. No valid GSTIN and the
  billing address abroad: overseas (export), its gstNo text its tax number. In India without a GSTIN: unregistered,
  its GST state from its billing address (the rules above). An invalid GSTIN in India stops (clients.gst).
- Products keep their code (P#####<CAT>, the counter after the highest P / PO number); category and client required,
  GSM 1–999, rate ≥ 0 with 2 decimals, size L x B (x H) respelled "125 x 60 x 70"; two active products of one name,
  category and client stop (products.unique).
- Machines become work centres (owner 2026-11-02): all in the plant of the move (the main plant); code = the machine
  identifier; plate size and gripper in mm. Speed (sheets an hour; pieces for a pasting machine), make-ready and
  change-over (minutes), cost per hour (rupees) and the smallest and largest sheet (inches) go to their columns when they
  read as numbers ("8,000 sheets/hr", "30 min", "₹1,500", '28"'); the sheet sizes together, only when the smallest is
  not above the largest. A figure that does not read, and the operators and user list (no column yet), stay as typed
  in the machine's extra details (`machines.extra_details`, shown read-only; nothing is lost); the report lists the
  machines whose figures stayed as text.
  Their operations are guessed from their type (a printing machine prints, a die cutting machine die-cuts, a pesting
  machine pastes), for the production head to check before a plant is switched on (the report says so).
- Products get no finished goods item from the move: the platform makes each one the first time it is needed (or by
  POST /admin/products/:id/finished-item, for setting its pieces per box and HSN before the first job).
- Job Sheets and their Job Cards are linked to the machine their machine name is (its name or identifier, case and
  spaces aside, one machine only); the name stays as typed. One no machine has (or several) stays unlinked, and the
  report lists those sheets to link on the platform.
- Tools (offset dies, emboss and foils blocks) are for the product and design number of the orders on the Job Sheet of
  their Job Card No, when there is one; otherwise the move stops (tools.for), the owner says what it is for.

### Job workers (suppliers.job_workers)

- The current app has no job worker mark, so vendors' names say it (owner 2026-11-05, "use that data"): Parth Lamination
  Works, Nilkanth Lamination & Printing and U.P. Lamination Calender Patti Works run lamination; Max Foil Print and
  Siddhivinayak Foils foil; Bharat Book Binding Works and Mahalaxmi Printing & Binding binding. Each gets the job work
  role, a line on the schedule (a machine row of type Job Worker, outside, code JW-<its code>) and its stock place.
- Boxpool LLP (Jobwork) and Dhrashti Corporation (Jobwork) run die cutting (with and without emboss): both are job workers
  by name and box makers, and die cutting is the owner's third outside process. A best reading, corrected on the
  Process Master. Any other vendor named "(Jobwork)" gets the role only.
- Every other process's plain place inside the factory comes with the starting values (`POST manufacturing-baseline`).
- `machines.hours`: every machine moves with 12 hours a day, the Day shift of the starting values (no such figure in
  the current app); the factory corrects it on the Machine master.
- Art Effect and Midas Print stay machines of the plant (owner 2026-11-02: job work is lamination, foil and die-cut),
  though each is a vendor too and makes its own plates. If they are outside: Process Master, Printing.

### Order flow (orderflow.*)

- Documents keep their numbers: orders OR-…, SOBs SOB-…, ArtWorks A-…; a Job Sheet takes its Job Card No (it has no
  number of its own); a Job Card takes the sheet's Job Card No as a typed number, the card not cancelled keeping it and
  the cancelled ones of the sheet taking /1, /2 (oldest first). A missing, malformed or repeated number stops.
- Statuses: order and SOB pending / complete; ArtWork pending, approval_pending, approved, correction_required,
  rejected (complete → approved), cancelled; Job Sheet pending / complete; Job Card pending, stock_available,
  stock_shortfall → open, complete. Deleted (2) or cancelled (3) → cancelled with its reason. Any other value stops.
- **An open Job Card the factory has finished** (rule `jobcards.finished_at_move`, owner 2026-11-05): the current app
  never records a job's end, so an open card moves as complete when its job date (the YYMMDD in its Job Card No; a
  ganged job's latest) is more than 60 days before go-live, or when shipping labels from that date on cover at least
  90 % of each product's order quantity. It stays open when it has an MR (its buying is live), when its number holds no
  date, or when `--keep-job-open <number>` names it. Both lists are in the report, and the reason in the card's change
  document; give the reconciliation the same `--go-live`. Stock is not touched: only an MR reserves it.
- The order owns the commercial figures: an SOB or ArtWork whose quantity, GSM, rate, design number, product, client
  or batches differ from its order's stops (orderflow.sob_figures, orderflow.artwork_figures); an order without a rate
  takes its SOB's; an order's batches must add up to its quantity (orderflow.figures: the current app's Update Quantity
  can leave them unequal).
- A Job Sheet's and Job Card's paper is found by the current app's own rule (same quality, GSM and sheet size either
  way round, the mill to break a tie, exactly one Paper master, else a stop); an empty paper cut is 1, an empty wastage
  0; sheet quantities and paper sheets are kept as they were (where the platform's formula differs, listed).
- An SOB's binding and pesting (text) and laminations are found by name among the moved masters (none or several:
  stop). ArtWork and quotation review versions: only the current version moves (lead decision 2026-11-01); the
  current app's database stays read-only for the earlier ones' history. A pending quantity "Set to 0" on the Pending
  Qty report is carried as the platform's pending closure (the figures it was closed on: the order's or batch's
  quantity, the pending it closed, the reason, who and when), so those orders don't show up as open again
  (orderflow.pending_closures, lead decision 2026-11-01).
- Job Sheets keep the Job Card No the factory knows as their number (lead decision 2026-11-01); the number range
  continues after the highest number in the platform's own pattern.

### Process steps (process_steps.*)

- Each record of the five Process Approval screens (printing plates, coating plates, die drawings, foils, emboss) is one
  process step of its kind on its Job Sheet (foils and emboss on their ArtWork), numbered PS-{YYYY}-{####} in the order
  they were made (one sequence); a step whose Job Sheet or ArtWork is not there stops.
- Status from the kind's own status and the plate status (complete / done → done, a die drawing approved → approved;
  sent / viewed / vendor response → sent / viewed / responded; the designer's Need Corrections / Rejected on a die
  drawing → correction_required / rejected; foils / emboss drafts → draft); deleted or cancelled → cancelled with its
  reason; any other value, two open steps of one kind for one sheet (and ArtWork) or an extra plate without a reason
  stops. A repeat die drawing (the die it reuses is not named) moves as auto and is listed under "Review after the
  move" (lead decision 2026-11-01).
- The vendor is its Vendor's supplier (suppliers.vendors); a designer named by id must be a moved user, by name the one
  user of that name (else none, listed); the machine by name or identifier (none: listed). Each send in the log is a
  round (with its file); every log line and emailed answer is in the step's change log. The current app's tracking links
  are not moved: a step still out with its vendor is sent again from the platform.

### Dispatches and shipping labels (dispatch.*, shipping_labels.*)

- A saved challan is a dispatched dispatch (DSP-{YYYY}-{####} in the order made; the current app saves no drafts); a
  deleted one is cancelled; nothing is posted to stock. A line's order is its SOB's (by SOB number, none or several:
  stop), its batch by name (an unknown name stops; none on an order in batches: listed); figures kept as saved; a line of
  0 pieces is not moved (listed); the client is the orders' (two clients stop). Challan number once per company,
  transport details as the platform's form checks them.
- Shipping labels are checked as the platform's form checks them (whole pieces, NOS and Bundle together, shippers
  matching the quantity); no sender: the company's legal name; no dispatch link (the current app keeps none); deleted
  stay deleted.

### Inventory documents

Every document keeps its number, its dates and who did what; its lines are in the item's stock unit and as entered;
its document flow is the platform's (Job Card → MR, MR → RFQ, RFQ → quote / quotation review, review or quote → PO,
PO → GRN, GRN → purchase return, return → debit note and its re-order MR, count → adjustment). A deleted document
(status 2) becomes cancelled (a purchase return: closed with the reason). Status maps (any other value stops):

| Document | Current app → platform |
|---|---|
| MR | draft, pending_approval, under_review, approved, rejected, fulfilled, cancelled, closed: the same; partially_fulfilled → approved (its lines keep what was issued) |
| RFQ | draft, sent, cancelled: the same; partially_received, all_received → sent (sent_for_review while a review not yet sent for PO is pending); po_generated, closed → closed |
| Quote | received, selected, rejected, expired, pending → current; deleted → removed |
| Quotation review | pending_review, selected → pending (sent_for_po when it had been sent for PO and was reopened after its PO was cancelled: the platform gives the need back to the MR); sent_for_po; returned → sent_back; cancelled |
| PO | draft, pending_approval, approved → draft (no PO approval on the platform); sent_to_vendor, acknowledged → sent; partially_received, received, closed, cancelled: the same; supplier_rejected stops |
| GRN | draft; pending_qc → sent_to_qc; qc_passed, qc_failed (QC recorded, not posted yet) → the same, their goods in quality stock at the move; posted → qc_done; cancelled |
| Purchase return | draft, submitted → draft; sent_to_vendor, acknowledged → sent; replacement_pending, replacement_received → replacement_pending; debit_note_raised, credit_received → debit_note_raised; closed, cancelled → closed; finished (closedAt) → closed |
| Debit note | draft, sent, accepted, partially_settled → raised (a partial settlement listed); disputed → disputed (its reason, who, when); settled; cancelled |
| Gate entry | open, received, returned (sent back at the gate, with its reason), cancelled: the same |
| Stock transfer | draft, submitted, cancelled: the same; purpose putaway / transfer / release from quarantine / scrap |
| Material issue slip | draft, issued, partially_returned, returned, cancelled: the same |
| Stock adjustment | draft, pending_approval, approved, rejected, posted, cancelled: the same |
| Stock count | draft, in_progress, pending_review, completed, cancelled: the same |

- **MR lines (mr.lines).** The review decision per line (hold → held); a line without a decision on a decided MR counts
  in full, as the current app counts it (approved for its quantity, or rejected with a rejected MR). The figures frozen at
  review are kept as the current app froze them. The same item and specification twice on one MR stops (the platform
  keeps one line). A re-order MR's line points at the original MR's line of the same item and specification (none or
  two: stop) (mr.reorder). Urgency normal / high / critical, else a stop.
- **Approvals (mr.approval, adjustment.approval).** An MR or adjustment waiting for approval gets its approval request
  (the platform's default step), so it is decided on the platform; a decided one keeps its request and decision (who,
  when, the comment).
- **RFQs and quotes (rfq.*, quote.*).** RFQ lines come from MR lines (one without stops), in the stock unit and the unit
  asked; suppliers invited or withdrawn with their answer. Each quotation is one quote (QT) with one revision (the
  current app revises in place); its GST is split CGST / SGST in halves within the state, IGST across states; a line
  marked not available is no quote line; a second current quote of one supplier on one RFQ stops. The suppliers' quote
  links are not moved (the platform keeps only its own links' hashes): an open RFQ's links are sent again from the
  platform (rfq.links, listed).
- **Quotation reviews (review.*).** The comparison is made by the platform's own RFQ module from the moved quotes (its
  own shape); the reviewer's choices are the RFQ's awards, on its latest review. Earlier versions are not moved as
  versions (the current app's snapshots are not in the platform's shape); the version number stays (listed).
- **POs (po.*).** Source, review, RFQ and earlier quote as made; terms and rates locked when made from a quote; the
  supplier's and our details as frozen when sent; on hold with its reason; a sent PO without its number stops. Lines:
  received (accepted) and closed short in stock units, the line status worked out from them.
- **GRNs and QC (grn.*).** One storage location per GRN (several: stop); the batch is the supplier's, else the GRN
  number; the QC as recorded (accepted + rejected = received, else a stop; samples destroyed stop), with the quarantine
  where rejected goods went. A GRN waiting for QC has its goods posted into quality stock at the move (stock.waiting_qc),
  so its QC or cancel works on the platform.
- **Purchase returns and debit notes (return.*, debit_note.*).** Returns only from a GRN; kept / retest / scrapped /
  sent back / debited / scrap-closed per line in stock units, the blocked lot (QC-<GRN>) and where kept goods go; the
  QC that raised it (its order). Debit notes only from a return (none by hand: stop); goods lines are the return's
  debited lines in order, the rest charges lines.
- **Postings already made (stock.history).** The stock movements the current app posted are in the opening stock; a
  moved document that posted keeps a material document of that posting without lines (its transaction ids), and a
  posted adjustment names no posting, so the platform never reverses what it did not post (cancel: adjust again).

### Round 2 (lead decisions 2026-11-01: the platform's S3, S5a, S5b)

- **Deleted drafts (mr.deleted, po.deleted).** An MR or PO the current app deleted while a draft stays a draft on the
  platform with its deletion flag (who and when); any other deleted document is cancelled as before. A stock transfer or
  issue slip deleted as a draft likewise.
- **Amendments (move.amended).** A document the current app made with Amend (its `amendedFrom`: MR, PO, GRN, issue slip)
  is linked from the one it amends in the flow (amended_as).
- **MR lines one stage back (mr.lines).** A line sent back to Review (decision pending again) or whose Send for RFQ was
  taken back (approved, not sent) moves as it stands now.
- **PO versions (po.versions).** Each earlier revision the current app kept (its snapshot when it was replaced) is a
  version sent, then the PO as it stands is its current version (revision n); the revision's reason kept. Short closes
  are the lines' closed short quantities (as before).
- **GRNs (grn.qc_recorded, grn.gate).** A GRN whose QC is recorded but not posted (the current app's QC passed / failed)
  keeps that status: its goods are posted into quality stock at the move, as for a GRN waiting for QC, so the platform's
  Post to stock moves them on; its QC is the inspection, not yet posted. A GRN names its gate entry.
- **Gate entries (gate_entry.*).** Each one with its PO and supplier (the name kept when it has none), the lorry and
  challan details, its lines (PO lines or typed items) at their challan quantities, the GRN that took it; sent back with
  its reason.
- **Stock transfers and issue slips (transfer.*, issue.*).** Kept with their lines in stock units (the stock row each
  moved from: its location and batch; quarantine stock blocked). A submitted transfer, an issued slip and each return
  keep a material document without lines (their stock is in the opening stock); an issue slip names its MR line (a slip
  without one stops), the lots it was issued from (the current app's allocations) and its returns (to stock or to
  quarantine, with the reason). Cancelling one of them on the platform is refused (nothing to reverse): post the
  correction instead.
- **Debit note disputes (debit_note.dispute).** A disputed debit note is disputed on the platform, with its reason.
- **Settings (settings.receiving, settings.adjustment_threshold).** The current app's over_receipt_tolerance_percent and
  require_batch_number become receiving.over_receipt_percent and receiving.batch_required; its stock adjustment
  approval threshold (adjustment_approval_threshold, 10,000 when not set) becomes the approval rules of stock
  adjustments: up to the threshold approved on submit, above it one approval (stockAdjustment_approve).
- **Job Card stock checks (jobcards.stock_check).** A Job Card the current app checked (stock_available / stock_shortfall)
  keeps that check, recorded by hand (who, when, the remark, the short items it named), the platform's figures being
  live.
- **Orders dispatched in full (orderflow.closed).** An order the moved dispatches (not cancelled) deliver in full (each
  batch in full, for an order in batches) is closed at the move, as the platform's dispatch closes it, with its change
  document ("Dispatched in full in the current app"); it opens again by the platform's Reopen for dispatch.
- **History (move.history).** The current app's audit log entries of every moved record become that record's change
  documents (when, who, the action, each changed field with its old and new value, the reason), after its move's own
  first change document; entries of records or models the move does not carry stay in the current app's read-only
  database (listed with their counts).
- **Not moved:** files staged for a record not yet saved (the platform's staged uploads); quote and process-step links.
- **The ledger (stock.history).** The platform refuses to reverse the opening stock (correct a lot with a stock
  adjustment) or any posting moved without lines (post the correction), so a moved document is never "reversed" into
  wrong stock.

### Stock and numbers

- **Opening stock (stock.opening).** One material document at go-live (moment = the run, or `--go-live`) with the
  current app's stock rows (not deleted, not zero), one line per lot (item × location × batch × stock type: a quarantine
  location's stock is blocked, the rest unrestricted; two rows of one lot are added), at the row's quantity and value;
  each line aged from its batch's first receipt or its own (the owner's rule above). Stock below zero stops. A batch with
  an expiry date is a batch with that date (two dates: stop).
- **Number ranges (numbering.continue).** After every object type, each document type's counter continues after its
  highest moved number of each period (the platform's own pattern: MR-{YYYY}-{####} …); numbers in another form never
  clash and are left alone. The master code counters continue after the highest moved code.

### Round 3: the UAT data (owner and lead decisions 2026-11-03)

The first move of real data (the UAT MongoDB, database 21: 27,414 records) stopped on 9,972 problems in 33 kinds,
almost all older records the current app's own later checks would refuse. The owner's four decisions ("go ahead with
your recommendation"), then the lead's, each one noted in the report and, for a master, in its first change document:

- **Rates (owner 1).** An order's and a product's rate keep up to 4 decimals (₹0.185 a piece); the platform's rule
  changed with them (migration 0083).
- **One figure, the later document's (owner 2).** When an order and its SOB / ArtWork keep different figures, the
  design number is the ArtWork's (else the SOB's), the rate, product and GSM the SOB's (the booking), the quantity the
  order's (its Update Quantity keeps it). Another client on the SOB still stops.
- **A product without its client (owner 3)** goes under an inactive client "Client not recorded"; one without its
  category under an inactive "Category not recorded" (code NR).
- **Contact data kept as typed (owner 4).** A client's or supplier's phone, email, PIN code, GSTIN (check digit),
  billing state or a consignee GSTIN the platform's checks refuse is kept as typed and listed "to check"; a PAN other
  than the GSTIN's takes the GSTIN's. A second active supplier of one GSTIN moves inactive (to merge).
- **Former users (people.who).** A user the records name but the current app no longer holds becomes an inactive
  "Former user" who can't sign in, written before the people (the history keeps who did it).
- **Masters the documents name.** Process options the SOBs name but the masters lack (that database had no Lamination,
  Pesting or Binding records) are added; a paper a Job Sheet / Job Card is printed on that no Paper master holds becomes
  a paper item from the sheet's quality, GSM, size and mill (codes PAPM00001…); an MR's ink named by text becomes an ink
  item, a paper named "Quality - N GSM - …" a paper item, one named by its quality alone the MR's Job Card's paper (an
  MR without a card: the line not moved). A department MRs name is added only when the owner says so
  (`--add-department Production`); otherwise rule mr.department stops as before.
- **Old spellings of rights.** order_received_read, art_work_read, jobCardGenerate_read, sobReport_read … are read as
  today's keys; a report's create / update / delete, and a dashboard's or audit log's, are not carried.
- **Older values.** Emboss given as what is embossed (Brand Name, Brail): embossed, the kinds in the SOB's comment;
  pages under 3 characters, Pantone inks without the colour ticked, foils without what is foiled: in the comment (foils
  "Not recorded"); a paper cut of 0 is 1 and paper sheets of 0 the current app's own formula; a blank UPS or production
  on a Job Card row its sheet row's; a blank UPS on a sheet row 1; a completed below 0 is 0; a sheet's rows of several
  GSMs: the GSM of the rows with the most production; a GSM missing everywhere on a sheet: its orders'; an extra plate
  without its reason "Not recorded"; a Job Sheet without its front image: none; a label's leftover handling from its
  own shipper count; a label of more than 10,000 shippers: one label; Reams without a factor: 500 sheets a ream.
- **Numbers and codes.** A document number given twice: the active one (else the first) keeps it, the others take -2,
  -3 …; a number with spaces or signs: those made -; a client, product or machine without its code: one given (PARC-…,
  the product pattern, MAC-…); a product of a name already active for that client and category: its code in its name.
- **Links that are gone.** A Job Card row is matched to its sheet's row by the ArtWork's number (A-468) or its design
  number; a sheet row without its ArtWork's id finds it by its SOB number. A user's deleted department, a category's
  deleted paper type, a process step's deleted vendor or ArtWork: none (noted).
- **Not moved, listed (SAP: what can't be migrated is listed, never half-written).** A document whose parent the
  current app no longer holds (an orphan), a Job Sheet with no row left, a Job Card with no row left or whose sheet is
  not moved, a product without a GSM on it or its orders, an order without a GSM or a quantity anywhere; what is made
  from one of them follows. A dispatch line that names no SOB (nor a batch that tells it) is not moved.

### Round 3b: found buying on the UAT copy (lead decisions 2026-11-04)

- **A paper's purchase units.** Every paper gets the units the platform's paper master gives a new paper: the Ream
  (500 sheets) and, when its size is known, the Kg (sheets a Kg by the GSM and size). A unit a document or the old
  master used keeps that factor. (The UAT copy had none: no paper could be bought by the Kg.)
- **Vendors that are one business.** Two vendors with one GSTIN become one supplier with the tooling role once.
- **An MR none of whose lines can be moved** (papers no item tells, no Job Card) is not moved, listed; never an empty
  MR left under review.
- **The company's GSTIN** must be given to the move (`--company-gstin`): without it the platform refuses to tax a
  purchase (CGST + SGST or IGST can't be told) and no screen edits a company yet.
- **The order unit leads (owner 2026-11-04: "the global ERP standard answer"; SAP: the PO history in the order
  unit).** A PO line keeps what it received and what was closed short in its own unit as well as in stock units; a QC
  result keeps accepted / rejected in the GRN's unit as the inspector gave them; a return line its rejected quantity
  and what of it is settled; a debit note bills goods in the PO's unit at its price per unit. The move takes them from
  the current app, which keeps all of them in the PO's unit (receivedQty, shortClosedQty, acceptedQty, rejectedQty, the
  return's quantities, the debit note's quantity and rate), so nothing is converted back from stock units.

## Settings at go-live

- `WHATSAPP_ENABLED=true` is set on purpose on the factory's server: WhatsApp is off unless it is set
  (2026-10-30, question 15). Test servers keep it off.
- `MAIL_ALLOWED_RECIPIENTS` is set on test servers only (the owner's two test addresses), never on the factory's.

## Not carried over

- The Stock Summary's "below reorder" filter: the low-stock list replaces it (2026-10-30, question 9).
- The current app's order quantity / product rate / GSM alert emails: none are sent (2026-10-30, question 14).
