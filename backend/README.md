# ParthOffset platform

The new backend: NestJS + Drizzle + PostgreSQL, TypeScript. One database for many companies (tenants), kept apart
by PostgreSQL row-level security. It replaces the current app's backend (MongoDB, on the `main` branch, not in this
folder) module by module; the parity tests (`test/parity`) prove each module does what the current one does.

## Rules this code keeps

- **A company's data only through `DbService.forTenant(tenantId, tx => …)`**: one transaction (all or nothing), and
  row-level security shows and accepts only that company's rows, even when a query forgets a filter. A query that
  names no company sees nothing.
- **The app never connects as a superuser** (superusers bypass row-level security). Migrations run as the owner;
  the app uses its own role (`DATABASE_URL`).
- **Same answers as the current app**, which the frontend reads: `{ status: true, message, data }`,
  errors `{ status: false, message }`, login `{ accessToken, refreshToken, message, status }`.
- **The platform's own API is versioned: `/api/v1/admin/…`** (the same routes as `/admin/…`, which the tests call):
  new screens and other systems use the versioned path, so a later v2 can change a route without breaking them. The
  current screens' `/compat/admin`, the public pages' `/api/public` and the webhooks keep their paths (links already
  sent).
- **Every route needs a signed-in user** unless it is marked `@Public()`, and **every route says who may call it** with
  exactly one of `@Public()`, `@RequirePermission(right)`, `@SignedIn()` (any signed-in user: your own account, your
  own inboxes, the organisation structure) or `@RightInService('…')` (the right depends on the record: a kind's, a
  document type's, an approval step's, checked by the service). `test/unit/route-rights.test.ts` reads every controller
  and lists the routes without a named right one by one.
- **Settings are checked at start** (`src/config/env.ts`): a missing or wrong value stops the start with its name.
- **Schema changes are migrations** in `drizzle/` (`npm run db:generate`, reviewed and committed like code).
  Every new company table gets `tenant_id` and its `tenant_isolation` policy in a migration.

## Run

```bash
npm install
npm test                 # throwaway database on the local PostgreSQL per run, dropped at the end
npm run test:data-move   # the current app's data moved and reconciled (needs the current app's code, below)
npm run test:perf        # factory-sized data, the main pages timed (docs/performance.md)
npm run parity           # the same business steps on the current app and here, answers compared
npm run demo             # test mode on a throwaway database at :4204, for `npm run demo` in ../frontend
npm run build
MIGRATION_DATABASE_URL=… APP_DB_ROLE=… npm run db:migrate
DATABASE_URL=… JWT_SECRET=… DEFAULT_TENANT_CODE=… npm start
```

The current app's code is not in this folder. The checks that run it beside the platform (the data move test,
parity, `test/unit/gst-parity.test.ts`) find its backend at `OLD_APP_DIR`, else `../../parthoffset-erp-merge/backend`
(`test/old-app-dir.cjs`), with its `node_modules` installed. Comments naming `main:backend/…` mean that code, the file
of that path on the `main` branch (`git show main:backend/…`).

Test mode (`TEST_MODE=true`, database name ending in `_test` only) adds `GET /__test/session` and
`POST /__test/reset` for the parity tests:
`node test/parity/run.js --name new --base http://localhost:4300/admin --control http://localhost:4300/__test`.

## Status

Core built: companies (tenants) kept apart by row-level security and composite keys; login; organisation levels
(company → plant → storage location); number ranges (per company, calendar or financial year, taken in the
document's transaction: no duplicates, no gaps); the document registry, lifecycle and document flow; append-only
change documents; business events through the outbox with retries; settings by tenant / company / plant; role
assignments limited to a company or plant; approval rules by document type, organisation and amount.

Users admin built: users (a temporary password shown once to the administrator, changed at the first login, never
emailed or stored as it is; a welcome email, event USER.welcome, with a one-time link to set their own password, owner
decision 2026-10-30; edited; deactivated, never deleted, which ends their sessions
and links; a temporary password set again by an administrator; sessions seen and ended; roles for the whole tenant, a
company or a plant; their own extra rights for the whole tenant and revoked rights taken from every role, as the current
app's user form, PUT /admin/users/:id/permissions); roles with rights from the catalogue (GET /admin/permissions; a test reads the code and fails on a
right checked but not listed, or listed but never checked); the role named Super Admin holds every right, keeps its
name and stays active, and no other role's name gives anything (the current app let any role named "admin" past its
checks); a role, or a right on a role, is given only by someone who holds it there; the tenant's last Super Admin keeps
the role; departments and designations (one per name). Sign-in: sessions per device (logout ends their tokens at once,
logout everywhere, a refresh token replaced at every refresh and a copied one ending its session), the lock-out on
failed logins and password links (settings auth.*), the first-login change, your own change, a forgotten password by a
one-time hashed link emailed (USER.password_reset; the same answer whether or not the account exists); impersonation (user_impersonate, for
auth.impersonation_minutes, never of someone with a right the administrator lacks; every change meanwhile names the
administrator). Who changed what (the current app's Audit Logs, read only, from the change documents above): the right
deletelogs_read (that screen's) for your own changes, audit_read for the whole tenant for everyone's, the counts and a
record's history (GET /admin/documents/:id/changes, open to anyone before); by document type, document, user, action,
local days (masters.time_zone) and words, one change, the document types.
A document's readers see its history (owner decision 2026-10-30, SAP: the change documents from the document's
display): each document type names its read rights where it is registered (DocumentType.readRights: an MR's readers,
approvers and buyers, as the current app's MR page and activity timeline; a process step its kind's own); any one of
them for the document's company and plant opens its change documents (GET /admin/documents/:id/changes), approvals
(GET /admin/approvals/document/:docId), flow (GET /admin/documents/:id/flow), messages and files. A reader at another
plant or without the right gets 403. audit_read for the whole tenant still reads every record's history; records that
are not business documents (users, roles, masters) only with it. The user pickers on forms: GET /admin/users/pick
(user_pick; the current app's GET /admin/user/dropdown): the tenant's active users as id, name and user name only, by
q (name or user name) and limit. Settings are read with settings_read (the current app's inventorySettings_read).
Owner decisions of 2026-10-31, built: the forms' own settings (core/settings/form-settings.ts, a fixed list:
orders.max_days_back, mr.advance_purchase_purpose_required, production.max_over_order, stock.open_months_back,
stock.gst_input_credit, stock.value_includes_po_charges, masters.time_zone) are read by anyone signed in (GET
/admin/form-settings, all of them, and GET /admin/form-settings/:key; ?companyId &plantId), as the current app's GST,
approval-rule and option lists; every other setting needs settings_read. GET /admin/users/pick?right=artWork_update: only the active users
given that right somewhere (an active role that names it, at any scope, or their own extra right, unless revoked),
by assignment: the Super Admin role's every right puts nobody on a picker (SAP: picked by the roles given, not the
superuser), an unknown right 422. audit_read for the whole tenant opens any document's flow, a process step's own
route too (GET /admin/process-steps/:id/flow). A master's readers see its history (GET /admin/documents/:id/changes and its approvals): each master registers its record type
with its own read right (DocumentTypeRegistry.registerRecord: item_read, supplier_read, paperType_read, category_read,
orderMode_read, client_read, product_read, machine_read; a tool and a production option their kind's), held anywhere
as on the masters' screens; records of a company their readers there, as their own screens (RecordType.canRead): a
batch stock_read for its company or a plant where it has a lot, a reorder level stock_read anywhere in its company, a
shipping label shippingLabel_read for its company and plant; other records (users, roles, departments, settings) still
only with audit_read. On the Audit Logs screen (GET /admin/audit/documents/:id, deletelogs_read) a business
document's readers see everyone's changes on it, and so do a master's or record's readers on it (client_read on a
client …). Every document type's messages (GET /admin/documents/:id/messages, read only) for its
readers (a process step's vendor emails with its kind's read right); files stay MR, RFQ and PO with their own rights.
quotationReview_approve reads a quotation review everywhere it is read (QR_READERS: its page, the dashboard's count,
its history). Whoever may decide an approval waiting for them (its current step's right for the document's company and
plant, its _own on their own document, not a second step) sees that document's approvals
(GET /admin/approvals/document/:docId) without its read right; whoever decided a step of one keeps sight of that
approval afterwards, that approval only (SAP: the workflow log is visible to its participants).

Masters built: one item master for every type (paper, ink & chemical, films, packing, other) with checked details
per type, units and conversions (paper by the Kg from its GSM and size, following them), codes per type with the
tenant's own pattern; suppliers with GSTIN (check character), PAN and state from it, one active supplier per GSTIN,
WhatsApp consent. 70 tests.
Order masters built: paper types (one per name); categories with the paper types an order of each may use (at least
one), their code from the name as the current app (Box BO, Label LB …), never changed; order modes, with the standard
list a tenant starts with (Courier, EMail, Physical, Whatsapp); clients with codes by the tenant's pattern (PARC0001),
GSTIN with check character, PAN and GST state from it, a GSTIN or email another client has saved with a warning, the GST state always known
(without a GSTIN, the state of its billing address, the office else the first, on the GST state list
`core/tax/indian-states.ts`, refused when not on it or abroad; none overseas, export; owner decision 2026-10-31; the
place of supply from it, `core/tax/place-of-supply.ts`: CGST + SGST within the company's state, IGST for another state
or an SEZ unit, export overseas), an office and up to three factory
addresses; products (category, client, GSM, size, artwork, rate) with codes carrying the category (P00001BO, one
running number for every category), one per name, category and client, rate and GSM changes with their reasons from
today, announced to the order flow, and their history. The current app's field names and paths for each:
`docs/masters-compat.md`.
Order flow, first part built: production options (coatings, which may need their own plate, laminations, bindings,
pestings; each kind under the current app's own rights); orders received (OR-{#} as the current app, numbers that
never clash) owning the commercial figures (client's own active product, rate and GSM from it or recorded on it with a
reason from the order's date, for new orders only; batches whose sum is the quantity; order and PO dates as the
current form; delivery address copied; one product per order, several saved together); completed → its SOB
(SOB-{#}); the SOB owning the process (box style, each side's printing with checked inks and options, finishing),
completed only when the process is said → its ArtWork (hook); nothing cancelled or reopened while a document made
from it is open (a cancelled order can't be completed); no edits once a Job Card is open, except Update Quantity,
whose batches add up to the new quantity and which reaches the documents made from the order (hook, event). The order
and its SOB show the order's place of supply (owner decision 2026-10-31; display only, nothing is taxed yet):
placeOfSupply from `core/tax/place-of-supply.ts`, the client's GST state against its company's as they stand now:
Within the state (CGST + SGST), Another state (IGST; an SEZ unit too, "Another state (SEZ unit)") or Export, with both
states; not known (a company without a GSTIN) said in its note, never guessed. The right orderreceivedreport_update
reads "Edit, complete and reopen orders" in the catalogue (it also reopens an order for dispatch).
ArtWork (design approval) built: made with its SOB's completion (A-{#} as the current app, one open per SOB, a new one
by hand once it is cancelled); the design number and the order's figures stay the order's. NVZ ("No" alone, "Other"
with its text), the client's design code, the designers' revisions. Sent as versions (Google Drive links, page images;
the next version once the latest has a decision, else another entry of the same one; sent again while waiting: the
earlier link withdrawn first), one link per recipient (the client's email, the artwork email, viewers who only see),
valid for the company's days (setting artwork.link_valid_days), kept only as SHA-256 hashes; the links go to the mailer
in a business event (AW.send_link, AW.reminder, AW.decision: no email is sent here). The client's page is public
(/api/public/art-work/<company>/<token>): bound to the first device that opens it (cookie or X-Device-Id, nothing
else gets past); Approve (with the signed copy when asked) / Need Correction / Reject with notes, marks and one
attachment link, once, only on the latest entry, never by a viewer. Reminders 1 to 5 in order while the client has not
decided (each replaces the links, on the same device). Approved by us without the client (final revision), the link
withdrawn, an approval reverted (its own right artWork_revert), cancelled (artWork_delete) only once nothing made from
it is open. Versions, decisions and reminders append-only; reading never writes.
Job Sheets and Job Cards built: Job Sheets (JS-{YYYY}-{####}) put the artworks of one or more orders on one paper
(an item of type paper), with UPS and production per row, or per batch for an order in batches (a batch split across
sheets until nothing is pending); a closed order (fully dispatched) is never put on a new sheet nor added to one until
it is opened for dispatch again ("Reopen for dispatch" on the order, owner decisions 2026-10-30 and 2026-10-31; a sheet
that had it before keeps its row, and while that sheet is pending its answer warns: warnings "OR-… is closed (fully
dispatched)", as a client's duplicate GSTIN); printing sheets the most any position needs, ceil(production ÷ UPS) (owner decision 2026-10-30); production at most what is pending +
setting production.max_over_order (5000), checked by the server; completed only when every ArtWork on it is approved
(a cancelled one counts as not ready); an order's new quantity reaches its pending sheets where production was not
planned by hand (hook), never complete sheets or Job Cards. Job Cards (JC-{YYYY}-{####}, or a number typed for an
import, never used twice) from a complete sheet, one open card per sheet, keeping the figures of that moment (sheet
quantity, wastage, paper cut, paper sheets = ceil((sheets + wastage) ÷ cut), rows, the SOBs' process; the rows in their own tables,
job_card_rows and job_card_row_batches, each keeping its id while an order increase changes its quantities); their SOBs and
orders locked while one is open; complete and cancel only while no MR of it is open, cancel never once an order it
produces for has gone out on a dispatch (dispatched, not cancelled; found through the flow order → dispatch: cancel the
dispatch first; owner decision 2026-10-30), revoke only while its sheet is unchanged and has no other card; paper and quantities locked while an MR of it is open. The card's MR: its paper
sheets and 1 Kg per process colour (ink items from setting production.process_inks; a colour without one is said) and
per Pantone ink, its remarks unless typed the current app's "Auto-generated from Job Card (Paper: <the orders' paper
type>, Colors: <its ink lines>)"; one main MR per card; its job MRs never ask more paper than the card's paper sheets (create, edit,
submit; checked by production through an inventory hook); no MR on a cancelled or complete card. The material a card
needs is shown live (needed, asked, issued, on hand, reserved for it and for others, free, short), no stock statuses.
The order increase: the card's row takes the order's new quantity and its sheets grow by the printing sheets' rule
(owner decision 2026-10-30; the current app's ceil(extra ÷ UPS) asked paper for copies the card already prints): only
as far as a grown position needs more than the card prints. A supplementary MR asks the extra paper, cancelling it takes
the increase back; within the paper already asked the card grows alone, no MR (the SOB page's "Update the Job Card");
before the card has an MR it says so in the current app's words ("<card> has no MR yet: raise its MR from the Job Card;
it will ask for the Job Card's quantity."). The Job Sheet page shows the Job Sheet Quantity worked out by the same rule,
read-only (the server never read a typed one).
Process steps built (owner decisions of 2026-10-30): the current app's five Process Approval screens as one document
(PS-{YYYY}-{####}): printing plate (the sheet's colours, its plates, extra plates with their reasons, the machine's
plate size), coating plate (only with a coating that needs one), die drawing (reference, revisions), one per sheet;
foils and emboss, one per ArtWork on the sheet that has them. Made from the Job Sheet per kind, one open per sheet,
kind and ArtWork, linked from the sheet; a sheet edit never revives or rewrites a cancelled step (an ArtWork taken off
cancels its open ones, "Artwork removed from Job Sheet <its number>", the current app's words). Sent to a supplier with the tooling role and / or typed emails, only when each has an email,

plate size), coating plate (only with a coating that needs one), die drawing (reference, revisions, its type: auto,
the default, or manual, as the current app's die drawing; set on create, drawingType, and edit, details.drawingType;
on its page, its list and the report's Type), one per sheet; foils and emboss, one per ArtWork on the sheet that has
them. Made from the Job Sheet per kind, one open per sheet, kind and ArtWork, linked from the sheet; a sheet edit never
revives or rewrites a cancelled step (an ArtWork taken off cancels its open ones). A step of the whole sheet names only
the artworks on it that need its kind (their SOBs and orders: a die drawing only the die-cut ones), on its page, in
every round sent, its event and its list (artworkNumbers, sobNumbers, orderNumbers, reference ids, PO numbers,
products; owner decision 2026-10-31). The foils and emboss team (owner decisions 2026-10-31, as the current app) saves
a step as a draft without sending it (PATCH … { draft: true }: status draft, plate status Not Sent; open, so sent,
reused or cancelled from there) and sets its mode before it is sent: foils front and back (details.front.mode /
details.back.mode, only a side with foils), emboss one (details.mode), new or repeat. Repeat is the block made before
being reused: a repeat is not sent (refused, saying to choose the block or set it new), its page names the block it
would reuse when one is registered for its product or design number at its UPS (toolToReuse, or why none), the reuse
makes it repeat and a new block after all new again; a repeat order's step that finds its block is made repeat. A Job
Sheet save keeps the team's draft, entries and modes (as the current app's fix ff92fba9). Steps saved before read as
new and auto. Sent to a supplier with the tooling role and / or typed emails, only when each has an email,
with the file (a plate's or die drawing's a CDR or PDF), as rounds kept as sent; one hashed tracking link per
recipient for the company's days (setting process_steps.link_valid_days), the earlier ones withdrawn; the links go to
the mailer in business events (PS.send_link, PS.response, PS.designer_action). The vendor answers on the public page
(/api/public/process-step/<company>/<token>; wrong, expired or withdrawn: the same 404; no device lock; the first
open marks it viewed and nothing else writes), ready or needing a change, append-only; no inbox is read. Done, or a
die drawing approved / sent back / rejected by the designer only after a response; cancelled and reinstated (while no
other step of its key is open). A repeat order's die drawing, foils or emboss reuses the active tool made for its
product or design number at its UPS (or a new one is made after all); a finished step registers its tool. Steps never
hold the Job Card up and are shown with it; the sheet is cancelled or reopened only once they are dealt with. Rights
per kind as the current app (printingPlate_*, coatingPlate_*, dieDrawing_*, foils_*, emboss_*) for the sheet's plant.
Machines (plate size and gripper in mm) and reusable tools (offset dies, emboss blocks, foils blocks, each kind under
its own rights) are masters; suppliers have roles (material, tooling, job work).

Manufacturing masters (M0, owner decisions 2026-11-02). Machines are work centres of a plant (the main plant for those
made without one, never moved): speed per hour (sheets, or pieces for a pasting machine), make-ready and change-over
minutes, cost and labour rate per hour, smallest and largest sheet in inches, most colours, make-ready waste and
running waste %, crew, hours a day, and the operations each runs (a new machine: its type's usual ones, to be
checked); a job worker's work centre belongs to a supplier with the job work role (lamination, foil stamping and
die-cut go out). Job Sheets and Job Cards are linked to their machine (by id, name or code in their plant; a name no
machine has is refused). The operations are a fixed list (masters/domain/operations: sheeting, printing, coating,
lamination, foil, spot UV, emboss, die-cut, die-cut with emboss, guillotine, stripping, pasting, folding, binding,
packing) with their stage, units, sides and the process steps that make their tools; `operationsAsked` reads what a
Job Card's SOBs switch on and the clashes of a ganged sheet (one sheet finish, one way of cutting). Routings per plant
and category, with a product's own override (`/admin/routings`, routing_* rights at the routing's plant): the steps
in the floor's order, each required or only when the job asks it, its default work centre (the plant's, running that
operation; a job worker's only where the step may run outside); one active per plant, category and product; a job
takes its product's routing, else its category's (`/admin/routings/for-job`).
The shop floor's own masters (M0c): reasons per kind (waste, downtime, QC reject, close short, reprint; a code once
per kind, its words, whether the entry needs a note; reason_* rights), a plant's shifts (start and end, one ending at
or before its start runs past midnight; shift_* rights at the plant) and its people (decision 11: no login; a code
OPR001 or by hand, department, the work centres of their plant they may run, a user only for one who also signs in;
floorPerson_* rights at the plant). The current Machine form's operator, assistant and user list (it picks users)
are kept as given in the machine's extra details and shown again; nothing is made from them.
The manufacturing places (M0d, core/org/location-kinds): a plant's one work in process (`wip`, made the first time a
manufacturing document needs it: OrgService.wipOf), its finished goods stores (`fg`), and a job worker's place at the
plant (`vendor`, naming the supplier, one per job worker and plant; made with the job worker's work centre:
OrgService.vendorPlaceOf). The database keeps them so (kind, supplier, one active each). Only manufacturing
documents' movements post there (MovementType.manufacturing; none yet, M2 on): the stock ledger refuses every other
movement into or out of them, and the current screens never list them.
Finished goods items (M0e, decision 6): item type `finished` (FG#####, in Pcs), one per product (a database index),
made by the platform with the product (and for a product made before, the first time it is needed, or by `POST
/admin/products/:id/finished-item`); named as the product and active while it is (both follow it), its client read
from the product; its pieces per box and bundle, HSN and GST its own (the product has no HSN: it is set on the item).
Never bought: refused on MR and direct PO lines and for reorder levels, not a type a supplier sells, not in the
purchase lists or the current screens' item types (`PURCHASED_ITEM_TYPES`).
Material rules (M0f, decision 18; `/admin/material-rules`, materialRule_* rights): for an operation, or one of its
options (a lamination, coating, pasting, binding), a bought material and its quantity per printing sheet, m² of
printing sheet (the paper's size ÷ its cut), piece (the rows whose SOB asks it) or plate (each colour a ganged sheet
prints on a side, once; a coated side), in one of the item's units; one active per operation, option and material.
A Job Card's MR asks what its job's rules give besides its paper and inks, each line saying what it is for
(rounded up to its unit); a rule whose material is inactive or that has no sheet size to work with is said, not
asked. No rules: the MR is as before.
Manufacturing movements and settings (M0g). Movement types carry attributes the code checks, not their names (review
M7): `issues` (an issue, an issue to a job: an expired or blocked batch never goes), a transfer by its direction (a
reversed transfer pairs by its own type), a batch's age starting at any movement bringing new stock in at its rate.
The manufacturing movements, each posted only by its document (M2 on) and undone only by it (review M8), each in its
own places with each side's special stock: issue to a job (store → the job's work in process), return from a job,
job consumption, sent to / back from / consumption at a job worker, production receipt (finished goods, an order's
stock, in quality), final QC, delivery. The manufacturing settings (production/manufacturing-settings.ts): a plant
switched on with a start date (rule 9: off, today's flow exactly), short inks at release, waste above the allowance
(decision 3: warn), step tolerance, finished goods over-receipt (0 until the owner sets it), categories skipping final
QC (decision 10: none), inks and glue at close (decision 9), the shift's report day (E7). The documents' number
ranges (MI, MRT, PE, RP, JWO / JWI by financial year, FQC) are registered with their documents.
Standard values, the standard routing and the starting values. Standard values per operation (SAP: standard values;
D365: operation relations for all items; `/admin/operation-standards`, operationStandard_* rights): an operation's
speed an hour (in its input unit), make-ready time and waste, running waste %, for every plant (the right for the whole
tenant) or one plant (that plant's right); one active per operation and plant, set again: edited with its change
document. The planner takes each figure from the machine, else its plant's standard, else every plant's, and lists on
each operation the figures that are the ERP's estimates. A plant's standard routing (SAP: a reference routing) has no
category: a job takes its product's routing, else its category's, else the standard (`takenFrom`). The manufacturing
baseline (SAP Best Practices content; owner 2026-11-02: "take the values according to you"; `POST
/admin/manufacturing-baseline`, the plant's main one unless said) loads, through each master's own service, what is
missing only: the lead's estimates for every operation (source `estimate`, typical of a sheet-fed offset carton plant,
not measured; domain/standard-values ESTIMATED_STANDARDS), the plant's standard routing (every operation when the job
asks it, packing always, lamination / foil / die-cut may run outside; the one machine of an operation its default),
23 reasons and the Day and Night shifts of a plant with none. Loaded again it adds nothing; the factory's own values
are never changed. Material rules are not loaded (they name the store's items).

Stock ledger built: every stock change is a numbered material document with movement types (opening, receipt,
issue, return from production, return to supplier, scrap, count differences, transfers between locations, stock
types and batches); lots by item × storage location × batch × stock type (unrestricted / quality / blocked);
moving-average value per lot; never below zero (also for a back-dated posting, at every later movement; and a
database check); reversals at the posted values, once; idempotent postings; lots locked in a fixed order (no
overselling by two people at once); rights by plant; ledger lines append-only. Stock moved out of a lot without a batch
keeps its age (owner decision 2026-10-30): the transfer's in line keeps the age that lot had at the posting (aged_from:
its oldest stock since it was last empty, in part moves and moves of stock of several ages too); out of a batch into
another batch or into no batch, the batch's age (the older of its first receipt and its lot's oldest stock; into the
same batch nothing is kept when its first receipt gives that age); every reversal of an out movement (a transfer, an
issue, scrap, a count difference) puts the stock back with the age it left with (its lot's just before it left), and
stock in that was reversed (a receipt too) no longer counts toward a lot's age (owner decisions 2026-10-31).

Batches, stock adjustments and counts built: a delivery's expiry is the supplier batch's (entered at the GRN), else the
receipt date + the item's shelf life days, kept as received on the GRN line, on its batch (one batch, one expiry date;
per company and item) and on every posting's lines; expired from the day after. An expired batch, or one a failed
retest blocked, is never issued, never accepted at QC, never moved into usable stock and covers no MR (it is not
usable stock); a batch made by moving stock out of another one follows it, and a batch change never gives stock a
longer life. QC (grn_qc) retests a batch (pass: a new expiry date; fail: blocked, its usable stock moved to blocked
stock even when an MR held it) or extends its expiry with a reason and the QC result, kept append-only. Stock
adjustments (ADJ-{YYYY}-{####}, as the current app): the type gives the signs, valued at the lots (stock found in an
empty lot at its rate); submitted to the approval workflow at their value (stockAdjustment_approve; your own needs
stockAdjustment_approve_own); posted once approved (stockAdjustment_post) as count differences on their posting date,
never below zero, a decrease only from free stock (the MRs holding it named) and never of goods a purchase return
holds; edited after a rejection; cancelled with a reason, a posted one by reversing it; count differences come only
from them. Stock counts (AUD-{YYYY}-{####}, the current app's inventory audits, backend only): a plant's scope, each
lot in one open count, counted and recounted with the book quantity at that moment, reviewed, then one adjustment of
counted − book at the count (later movements stay), no lot corrected twice.

Reservations and MRs built: job MRs reserve usable stock oldest submission first (store and production locations,
unrestricted stock only); scrap, transfers out of usable stock and count differences may take only free stock (the
refusal names the MRs); an issue to an MR line may take its own reservation. MRs: job / advance / supplementary /
re-order; no item + specification twice; edited only as a draft or after a rejection (lines keep their identity);
reviewed line by line at the last approval step (approve, approve less with a reason, hold, reject with a reason;
held lines decided later; the review's note in the current app's words, the reviewer's own comment then "Approved for
less: <item> <approved> of <asked> <unit> (<reason>). On hold: <item>. Rejected: <item> (<reason>)", kept as its change
document's reason and, for a rejected MR, as the rejection's); the figures each decision was made on frozen with it; sent for RFQ line by line (nothing
sent when stock covers it); issued against their reservations. Change history and business events keep the order
they happened in. Each MR has its requesting department (the users module's departments; departmentId, or the current
screens' department) and its urgency (normal, high, critical; urgency, or the current screens' urgencyLevel; normal
unless said), as the current app (owner decision 2026-10-31): set on create (the Job Card's MR route too) and on edit
(a new department must be active; one the MR has is kept when made inactive since), in its change history, returned,
filtered and exported on the MR list; a re-order MR is critical for the original's department, an order increase's MR
normal for the main MR's (the current app's).

Low stock and MR additions built (owner decisions of 2026-10-26, as the current app): an advance purchase says why it
is bought ahead (price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, or other with its text)
while setting mr.advance_purchase_purpose_required is on (the default); each MR line keeps its item's HSN code of the
moment it was made; the same item + specification twice (spaces and case aside) refused on create, edit and submit;
the requester accepts a rejected line of an approved MR (it stops waiting for them, never decided or bought again on
that MR; materialRequisition_update; each line shows its rejection trail, rejectionLog: rejected, then accepted). Reorder levels: one per item for the whole company (level, quantity, lead time
0–365 days), set with the company's stock_update right, seen by its stock readers, removed with their history.
Projected stock per company = usable stock + open PO lines (drafts too) + open RFQ lines + what MRs will still buy
(advance and re-order lines, approved job lines short of stock) − what approved job lines need (held ones too); job
MRs waiting for approval shown, not subtracted; the documents behind each figure; frozen with every review decision
(atReview.projected / projection, without that MR) and shown live on the MR page. The low-stock list (at or below the
level, furthest below first, what to buy: the reorder quantity, more when even that leaves it at or below the level),
its count by severity for the dashboard badge (no emails), and ONE draft advance-purchase MR made from the items ticked
(purpose reorder_level, required by today + the longest lead time), reviewed like any MR; one at a time per item. An
advance or re-order line whose goods are received is not bought again.
An item's minimum stock is its reorder level, the one place (owner 2026-11-02: the Reorder Levels page is what the
store watches): the item master keeps none; the current paper and ink forms' minimum and reorder quantity show and
edit it, and the stock screens' minimum reads it.

Money and RFQs built: the GST engine ported line for line from the current app and checked against it on 600 random
documents (same rupees and paise). RFQs made from MR lines sent for RFQ (never more than still needed; the MR's "to
RFQ" counts open RFQs, so a need is never asked twice); one set of payment terms per RFQ, copied into each quote;
sent with suppliers, terms and a deadline; the deadline changed or extended after it passed (PATCH
/admin/rfqs/:id/deadline, rfq_send: a draft, or while it waits for quotes; a real date, today or later, not the same;
the live links follow it); suppliers added (a new deadline when it passed, or when given; the suppliers already asked
are told of it), withdrawn, added back;
quotes in the unit the RFQ line asks in (never more than asked), IGST for another state, CGST + SGST for ours, GST 0%
from a supplier that may not charge it, revisions kept, removed with a reason, declines; sent for quotation review
(no more quotes after); cancelled RFQs give the need back.

Supplier quote page built (owner decisions 2026-10-30): sent, each invited supplier gets one quote link (a supplier
added later too), kept only as a SHA-256 hash; the raw link is in the sender's answer and the mailer's event
(RFQ.quote_link: no email is sent here). It works until the quote deadline plus setting rfq.quote_link_grace_days
(30), and only while the RFQ waits for quotes: a withdrawn supplier's link stops (RFQ.supplier_withdrawn, never the
reason), the buyer may send it again (rfq_send; the earlier one stops), in quotation review it answers 404 until sent
back, and cancelled or closed every link stops for good (closed: one with a quote there still opens the page read-only,
to ask for a longer validity, below). The page (/api/public/supplier-quote/<company>/<token>, no
device lock) shows our company, the RFQ's number, deadline and lines in the unit asked, our payment terms locked and
the supplier's own quote, nothing of another supplier or internal; the supplier answers every line (quoted or not
available), a rate above 0 and delivery days, valid up to a year, recorded through the RFQ's own rules as from the
link (source supplier_link; a second quote is its revision), or declines with a reason (not once it has quoted);
after the deadline the page is read-only; a wrong, expired, withdrawn or replaced link gets the same 404. Quote
validity extension (owner decision 2026-10-31; SAP: the quotation's binding period is the buyer's to change): the
supplier asks on its page for its quote to stay valid longer (POST .../extension-request { validUntil, reason,
contactName? }: a real date, today or later, after the quote's validity, a year at most, with why; one open at a
time), while the RFQ waits for quotes (after the deadline too) or once it is closed (an earlier quote bought from
again: a link the close stopped opens the page read-only, state closed, the current app's "This RFQ is closed. Thank
you for your response.", while its supplier has a quote there, until the link's expiry; never in review, cancelled
or withdrawn). Nothing changes until the buyer answers (rfq_quote, the current app's right for it): POST
/admin/rfqs/:id/extension-requests/:requestId/accept { validUntil? (the date asked, or another), note? } sets the
quote's validity (its current revision; refused while the RFQ is in quotation review or cancelled), in the quote's and
the RFQ's change documents; .../refuse { reason } keeps it. The RFQ's answer lists them (extensionRequests); the page
shows the last one and whether another may be asked (canRequestExtension). Every quote
is a document QT-{YYYY}-{####} made from the RFQ; its revisions keep the number, a removed quote is done (the next one
is a new number). Each quote keeps its landed value as recorded (taxable + its charges by taxable value + GST that
can't be claimed back: stock.gst_input_credit and the supplier's registration); the comparison and the review order
offers on landed cost per stock unit (taxable, then the name, break a tie), and mark per supplier complete (every
line for all it asks) and lowest (cheapest landed among complete quotes, once two are in).

Quotation review and POs built: the review (CS) opens with the RFQ's last step, its comparison frozen; only a
reviewer chooses (the one who sent it needs the "_own" right), per line, one supplier or split, never beyond what
was quoted or asked; Send for PO checks the quotes are still valid and makes one draft PO per supplier at the quoted
units, rates and the RFQ's terms (locked); send back reopens the RFQ for revised quotes and a new review (whoever sends
it back chooses whether its suppliers are told: notifySuppliers, default true; the answer says who was told,
suppliersTold with each one's words, or why nobody was, notToldReason; owner decision 2026-10-31); every answer
carries selected: true once every line some supplier quoted has its choice, the review pending until Send for PO,
which closes the RFQ (the list's rows say it too); cancelled by a reviewer with a reason
while pending (POST /admin/quotation-reviews/:id/cancel: the choices dropped, the RFQ the buyer's again, taking quotes,
its suppliers not told). Each step's remark is kept as the reason of the review's change document: the buyer's on Send
for Quotation Review (remark, or the current screens' remarks; the RFQ's too), sent back, sent again, and the
reviewer's with each choice (remark, or the current screens' selectionReason). Every review answer says what the caller
may do on it, as the current app's page reads it: canSelect and actions { select, undoSelection, sendForPo, sendBack,
cancel, dropAward, reaward } (a reviewer of its company and plant, its sender only with the _own right, while pending;
nothing to drop or re-award on the platform). POs: lowered
(never raised above the award; the rest goes back to the MR), charges edited, sent only with a delivery date and mode
of transport, the supplier's and our details frozen at send, hold / resume with a reason, cancelled before receipt
(the need goes back). An overdue PO (with the supplier, not on hold, past its delivery date with something still to
receive) has its supplier reminded by hand (POST /admin/purchase-orders/:id/remind-delivery, purchaseOrder_send, an
optional note; not again within 10 minutes), noted in its history. The MR's "on order" counts open PO lines less what was received and what was closed short.

(the need goes back). The MR's "on order" counts open PO lines less what was received and what was closed short.
A PO straight from an earlier quote (owner decision 2026-10-31; the current app's "Create PO from the earlier
quotes"): GET /admin/rfqs/earlier-quotes/:mrLineId (rfq_read, rfq_create or purchaseOrder_create, as the current app)
offers the quotes for the line itself, for a re-order line the line it re-orders (never the debit-noted supplier's),
for an order increase the main MR's line (every supplier, at its rate), with what the line needs and each quote still
offers; POST /admin/purchase-orders/from-earlier-quote { mrLineId, quoteId, quantity? } (purchaseOrder_create) makes
the draft PO for an approved line sent for RFQ: the quote's unit, rate, discount and GST and the RFQ's terms, locked,
its charges by the value ordered, delivery in the quote's days (7); the line's need at most, and the quote's still
offered quantity except for an order increase; refused for an expired quote or an inactive supplier. ONE PO per
supplier for several lines its quote covers (owner decision 2026-10-31, as the current app's re-order PO): { mrId,
quoteId } (the MR's lines that still need buying) or { mrLineIds, quoteId } (of one plant, one MR or several), a PO line
per MR line for all it needs, the quote's charges by the value ordered of all of them, delivery in the longest of their
days; refused when the quote does not cover a line (named), when the lines are bought again for different reasons, or
beyond what the quote still offers for a quoted line (the lines on it together). Its source
old_quote with the quote (sourceQuoteId, its number sourceRef, why: debit_note / order_increase), quote → PO and MR →
PO in the flow, then numbered when sent, held and received as any PO.

GRNs, QC and purchase returns built: GRNs against a sent PO only (not a draft, cancelled or held one), their lines PO
lines, never more than a line still has open (GRNs not yet checked count; no tolerance yet), a counted quantity that
differs from the challan explained (variance reason); sent to QC into quality-inspection stock at a store location
(batch: the supplier's, else the GRN number; deliveries of one batch share its lot), valued at the PO line's landed
cost per stock unit (discount in, its share of the PO's charges in, GST out while it is claimed back: settings
stock.value_includes_po_charges, stock.gst_input_credit); cancelled before QC with the posting
reversed, never after. The QC its own right (the receiver needs grn_qc_own), per line accepted + rejected = received,
kept append-only: accepted goods usable and received on the PO (line and PO statuses follow), rejected goods blocked
in the plant's quarantine (batch QC-<GRN>) and into a draft purchase return priced at the PO line's value with the PO's
GST. The return: the manager's review first (keep: usable at the value it entered, received on the PO; retest: only
before sending, recorded by an inspector; scrap: written off, the PO line closed short, so the MR needs it again);
sent to the supplier by email (the default: the current app's return notice to the supplier master's email, without
its choice link, owner decision 2026-10-30: the supplier answers us and staff record its choice) or recorded as sent by
hand (POST /admin/purchase-returns/:id/send: `via`, or the current screens' `sendVia`, email or manual, email when
neither says; both given and different: refused, owner decision 2026-10-31); emailed again (POST
/admin/purchase-returns/:id/resend); a review after sending tells the supplier what it is
(no longer) asked to take back, where the notice reached it; the supplier's decision, for the whole return or split
per line: replacement (stays open on the PO,
later deliveries replace it counting last) and / or debit note (the PO line closed short, a debit note at the receipt
values with the PO's freight and other charges on those goods as its own line, "Freight and charges on rejected
goods", shared by taxable value as the landed cost, at setting debit_note.charges_gst_percent (0); left out by whoever
records it only with a reason, kept with the amount; owner decision 2026-10-31; the return page shows it first,
debitNoteCharges; editable, owner decision 2026-10-31: that share is the proposal, whoever records the decision may
charge another amount, chargesAmount, with chargesReason when it differs, 0 being left out, and add an "Unloading /
handling on rejected goods" line, handlingAmount, as the current app, or the current screens' recoveredCharges
{ freight, unloading }; both at the same GST %, the proposal, the amounts and the reason kept on the debit note,
charges, and in its history), a new re-order MR for the job pointing at the original MR line, which is never edited: what a
re-order covers is derived); the goods back out of blocked stock once; finished (closed) when the goods are back with the supplier,
the debit note is settled and the replacements are in, or when nothing is left to return. The supplier is reminded of
a replacement by hand (POST /admin/purchase-returns/:id/remind: only while it is awaited, not while the PO is on hold,
not again within 10 minutes; "Overdue" after the promised date). A PO hold stops only sending and new receipts. No
manual debit notes.
Paper bought by weight, its sheets counted (owner 2026-11-03; SAP / D365: catch weight): a GRN line bought in another
unit than its stock unit may give the stock units counted (countedQuantity; the current GRN form's Sheets counted box,
paper lines in Kg or Ream only), within receiving.count_tolerance_percent (10) of what the weight gives by the PO
line's conversion. The PO, QC, returns, debit notes and replacements go by the weight as before; at QC the accepted
goods take the count by a quantity-only movement (receipt_count_more / _less: the value stays what the weight cost,
spread over the count; never a lot's last stock; undone first when the posting is), so a shortfall must be less than
the accepted goods; the job's MR sees the sheets really there.

Owner decisions of 2026-10-30, built: an MR is fulfilled by itself once every approved line is issued (SAP: final
issue) and may be closed by hand with a reason while no RFQ / PO for it is open, so its Job Card can complete; a
quotation review sent back and sent again keeps its number in its next version, the earlier version kept as it was
sent back; an earlier quote offered for buying again is marked with its supplier's cancelled PO; an advance MR shows
the free stock but buys its full quantity. Kept as built: new batches don't join a pending sheet by themselves; the
same right revokes a Job Card as cancels it; an MR's held lines are decided one by one; a second quote from a
supplier is its revision.
An SOB's process may be edited while a Job Card is open (owner decision 2026-10-30, as the current app's own edits
reaching its own Job Card): the open card takes the new process and records it, refused while an MR of the card is
open (its paper and inks were worked out from the process). The order itself stays unedited while a Job Card is open.

Dispatch, shipping labels, dashboard and notifications built (the current app's Dispatch, Shipping Label, Dashboard and
Notifications): dispatches (DSP-{YYYY}-{####}) record the delivery challan made in the billing software (its number
once per company, whatever its case, while not cancelled; date, vehicle, LR, e-way bill of 12 digits, boxes, weight)
against orders of one client and plant, per batch for an order in batches; the flow is order → dispatch. A draft is
edited as a whole (not its plant); dispatched (or dispatched at once, the current app's single save), each line keeps
the figures it was checked on (ordered, produced, dispatched before, balance, Open / Partial / Completed / Completed
(Extra)), checked with its orders locked: never more than its Job Cards (not cancelled) produce, more than ordered
within it. An order fully dispatched is closed (sales closes it: no edit, no cancel,
no more dispatch) and opened again when a dispatch of it is cancelled or its quantity grows, or by hand ("Reopen for
dispatch", POST /admin/orders-received/:id/reopen-for-dispatch: orderreceivedreport_update for its plant and a reason
of 5 characters or more, in its change log, event OR.reopen_dispatch; so it may go on a new Job Sheet, owner decision
2026-10-31). A reopened order (or any complete one, per batch too) may take more than it ordered, up to what its Job
Cards produced (the over-delivery limit, as SAP's over-delivery tolerance; owner decision 2026-10-31): the line is
Completed (Extra), its balance what went beyond, and the order closes again once it went; nothing more produced than
went, refused saying so; a closed order takes nothing until it is reopened ("reopen it for dispatch first"). Update Quantity never goes
below what went, and a batch on a dispatch is never taken off. Once dispatched only the transport details change (a
whole-document save that changes nothing else is taken); cancelled with a reason (the current app's delete). The
orders that can go now and one order's dispatch status (ordered, produced, dispatched, pending, per batch) are read
models. Rights dispatch_* and shippingLabel_* by plant (the current app checks none), checked before anything of
another plant's orders or dispatches is said. No finished goods stock is kept (the current app keeps none): nothing is
posted to the ledger. Shipping labels as the current form (receiver, sender, batch, packing, NOS × Bundle and the
shippers worked out from them, the leftover separate or added to the last; new NOS or Bundle rewrite the packing as
the form does; delivered at the office unless said), typed or filled from a dispatched line; edited, deleted (kept,
read-only); their print data (each box's quantity and packing, 95 × 67 mm, 8 to an A4 page) is what the PDF renders.
The dashboard (dashboard_read) counts in the database, in read-only transactions: /admin/dashboard/summary (the order
flow's pending and total per stage, orders per day, categories, order modes, top clients, the ArtWork split, process
steps per kind (drafts on their own row), MRs waiting for review, RFQs, POs open / overdue / on hold, GRNs in QC, low stock, adjustments waiting
and orders ready to dispatch), and the current app's summary-counts, chart-stats and process-approval-stats in its
shapes over the same figures (its dashboard page reads these; none of its sample figures); each within the plants the
caller may read that document in, left out (null) without the right. Notifications: a per-user inbox fed from
business events (a client's ArtWork decision to its designer in the current app's words, with the product; a vendor
opening or answering a process step to its designer; a supplier's quote or decline to the RFQ's maker; a supplier's
WhatsApp message to the RFQ's maker or the PO's buyer (the current app's words); a supplier's request to extend its
quote's validity to the RFQ's maker; nobody to name:
the Super Admins), once per event; unread count, mark read and mark all read on one's own (the current app's mark all
read marks every user's); a Super Admin, as the current app, sees everyone's, or one user's (userId / userFilter), and
marks one of them read, but the unread count and mark all read take only their own, as for everyone, a Super Admin's
own being theirs and the ones addressed to the Super Admins (nobody named) (owner decisions 2026-10-30, 2026-10-31);
reading never writes.

Reports built (owner decisions of 2026-10-30), read from their owners' documents, never writing them; each route
needs its right (the current app's downloads had none) and shows only the companies and plants where it is held.
Pending Qty (GET /admin/reports/pending-qty; artWork_read, pendingQty_read or pendingQtyReportUpdated_read): orders
with a live SOB, their quantity or each batch's, and the Job Sheets planning them as a running balance with the
pending closed by hand, all with production's own figures; the active view (something left, short or over, only those
batches) or the history (every Set to 0 with the figures it was closed on and its reason); filtered by order dates,
categories, paper types, client, plant and the current page's search. Set to 0 (POST
/admin/reports/pending-qty/set-pending-zero; its own right pendingQty_update for the sheet's plant, the current app's
Super Admin only) is production's step on the order's latest Job Sheet, with the current page's reasons (Over
Quantity Printed Mistake by a user, Other with its text) and the pending the person saw. Product-Wise Progress (GET
/admin/reports/product-progress, /:orderId for the detail page, /job-card-track; productWiseProgress_read, the
current app's Admin / Super Admin check): every order not cancelled at the first of six stages not done, walked through
the document flow (order → SOB → ArtWork → Job Sheet → Job Card) with each document's own status and dates and
production's still to plan, its age, due date and On Track / At Risk / Overdue, the summary per stage; Dispatch waits
until a dispatch document type exists. The Job Card track shows the sheet's process steps on their workflows. Stock
aging (GET /admin/reports/stock-aging), the stock balance now or at the end of a day by item type, location, item or
lot (GET /admin/reports/stock-balance; both inventoryReport_read) and the ledger check (GET /admin/reports/ledger-check;
stock_read) are worked out in the database from the stock ledger (window functions and GROUP BY, no ledger row loaded
into the app); a lot's age is the older of its batch's first receipt and its oldest stock since it was last empty (moved
stock as old as it was where it came from, out of a batch too, stock put back by a reversal as old as it left with,
stock in that was reversed not counted), held
stock is listed apart (setting reports.stock_aging_retest_days flags old lots without an expiry date). Low stock stays
the stock module's own list. Each of these reports has its download (owner decision 2026-10-31; GET
<report>/export: pending-qty, product-progress, stock-aging, stock-balance, ledger-check): its rows for the same query,
every one, with the same right and plants, in a read-only transaction (reports/domain/report-exports.ts): the current
app's PendingQtyReport.xlsx / PendingQtyHistoryReport.xlsx (an order with one entry one row, with more its row and each
entry's) and its Product-Wise Progress export (Product_Wise_Progress_Report_<day>, its headings, the stage's number
columns as the page leaves them out), the stock reports with their screens' columns (StockAgingReport,
StockBalanceReport by its grouping, LedgerCheckReport). The current app's other report pages are the documents' own
lists with their filters (fromDate / toDate, one or several statuses with the report tabs' words: completed, deleted …, client / product /
category / paper type / paper / supplier / order / sheet / plant ids), and Cancelled Records is status=cancelled on
each list; a cancelled document comes back only through its own lifecycle.

Lists and Excel built (owner decision 2026-10-31: list pages + Excel on each list): every document has its list with
the current app's filters and search, in the platform's answer shape (`{ data, pagination }`, page / limit), worked
out in the database in a read-only transaction, showing only the companies and plants where the caller holds the
document type's read right (any of them for an MR: its readers, approvers and buyers; for a quotation review: its
readers and reviewers; a process step: its kind's), 403 without it anywhere. The new ones, under the routes of their
documents: material requisitions, RFQs, quotation reviews, POs, GRNs (inQc=true: the Quality Check list), purchase
returns, debit notes, stock adjustments and stock counts, each with the current app's list buttons' words for its
statuses (the MR's submitted / rejected with a line waiting, and its Review queue's tabs as reviewStatus: pending,
in_process, approved, rejected, ended; the RFQ's awaiting / quotes_in, the review's
pending_review / selected / returned, the PO's on_hold / overdue / received, the GRN's posted / retest, the return's
not_sent / replacement / debit_note, the debit note's unsettled …), supplier / item / MR / RFQ / PO / GRN ids, plant
and company (the MR's also department and urgency). "Waiting to buy" (owner decision 2026-10-31; SAP: open purchase
requisitions; the current RFQ list's "Waiting to buy" rows, here one per MR line): GET /admin/rfqs/waiting-to-buy, its
/counts and /export, for the buyers (rfq_read, rfq_create or purchaseOrder_create, as the earlier quotes): the
approved MR lines the approver sent for RFQ with something still to buy that no open RFQ asks and no open PO orders,
as the MR's own figures (a job line what its reservation and free stock do not cover, worked out in SQL as the
reservations are; an advance or re-order line all it needs less what was received), critical first, then by required
by, then the longest waiting; filters item, itemType, supplierId (supplier history: the item bought from or quoted by
it before), mrId, mrType, jobDocId, urgency, departmentId, plant, company, dates (sent for RFQ on), q; each row with
the MR's department and urgency, the job and where the item was last bought; the counts: lines, MRs, items, overdue
(needed before today), per urgency and item type. Every list, these and the order flow's (orders, SOBs, ArtWorks, Job Sheets, Job Cards, process steps),
has its Excel export at `<list>/export` with the same query and right (`integration/excel/list-export.ts`): the
current app's download where it had one (its columns, file and sheet names, now with the fields it showed: category,
the SOB's date, reference ids, PO numbers, plates and colours, Job Card made …; one kind of process step as that
kind's report), else the list screen's columns; `reports/domain/export-columns.ts` names them all.
Every export writes statuses and names in the current app's words, from one map (`common/display-words.ts`, owner
decision 2026-10-31; the compatibility layer will use it too): the current app's own value for the same state written
as its downloads write a status (a PO sent "Sent to Vendor", a review pending "Pending Review", sent back "Returned",
an MR origin advance "Advance Purchase", a sent RFQ "Partially Received" / "All Received" from its quotes), its
download's word where it differs (Foils / Emboss done "Sent", a plate sent "Sent 2"), else its screen's. Every list has
its tab counts (GET <list>/counts, owner decision 2026-10-31, as the current app's /counts and stats routes): for the
list's own query, plants and right, the number per tab word (the list's status words: each document under one, so
they add up to the list's total, each the list's total with ?status=<word>), views across them apart (a PO overdue, a
GRN retest), the MR's Review queue tabs too; in a read-only transaction.

## The outside world (`src/integration`)

Email, WhatsApp, PDFs, files, Excel and the scheduler. Every adapter is chosen by the environment and is **off until
it is set up**; the tests use only the in-memory doubles and the local disk (nothing leaves the machine).

| Setting | Default | What it does |
|---|---|---|
| `MAIL_TRANSPORT` | `disabled` | `smtp` (with `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM_EMAIL`); `memory`: tests only. Disabled: each email recorded as not sent |
| `MAIL_ALLOWED_RECIPIENTS` | not set | Test servers: emails go only to these addresses (comma-separated). A `+tag` of one counts as it; every other to / cc is dropped; when only a cc is left it becomes the "to"; nobody left: recorded as not sent with "Not sent: no recipient is on this server's allowed list (MAIL_ALLOWED_RECIPIENTS)", never retried. Applied when a message is recorded and again just before it is sent; the dropped addresses are kept on the message. Not set: no change |
| `WHATSAPP_ENABLED` | `false` | The switch: unless `true`, nothing reaches Meta and each message is recorded as not sent with the reason |
| `WHATSAPP_TRANSPORT` | `disabled` | `meta` (with `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`); `memory`: tests only |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | not set | Meta's webhook (`/webhooks/whatsapp`): every delivery must be signed with the app secret (X-Hub-Signature-256); Meta's address check is answered only with the verify token. Not set: the webhook refuses everything |
| `FILE_STORAGE` | `disabled` | `disk` (`FILE_STORAGE_DIR`) or `cloudinary` (`CLOUDINARY_*`, private raw files); `FILE_MAX_MB` (10) per file |
| `SCHEDULER` | `false` | `true` runs the reminders every `SCHEDULER_INTERVAL_MINUTES` (60) |
| `PUBLIC_APP_URL` | not set | Where the public pages are (the links in messages); without it a message with a link is recorded as not sent |

**Messages.** Business events become messages (`messaging/notification-planner.ts`), on the company's letterhead
(`mail/letterhead.ts`, the current app's emailLetterhead.js; the company's name, address, phone, email, website and
logo from its record and the setting `company.letterhead`), with the current app's wording:

| Event | Message (purpose) | To |
|---|---|---|
| `RFQ.quote_link` | RFQ with the supplier's own quote link (`rfq_invitation`), WhatsApp `rfq_request` when it agreed | the supplier |
| `RFQ.reminder` (`POST /admin/rfqs/:id/remind`, rfq_send; the scheduler) | reminder with the same live link (`rfq_reminder`), where it was reached; by hand, never reached: the full RFQ email | suppliers that have not answered |
| `RFQ.deadline_changed` (`PATCH /admin/rfqs/:id/deadline`; a supplier added with a new deadline) | the new deadline with the reason and the same live link (`rfq_deadline_changed`), WhatsApp `rfq_deadline_changed` where it was reached there; never reached by email (and not by WhatsApp now): the full RFQ email | suppliers still asked (not withdrawn, not declined; one that quoted may revise), not one just added |
| `RFQ.reopened` (the quotation review sent it back; `notifySuppliers: false`: nobody) | "Quotation Reopened", open for revision until the deadline, the live link, never the remark (`rfq_reopened`, email only: no WhatsApp template); to a supplier that never quoted: "The RFQ is open again for your quotation" (owner decision 2026-10-31); the deadline already passed: recorded as not sent | suppliers still asked, where the RFQ was emailed, else the master's email |
| `RFQ.extension_requested` (a supplier asked on its page to extend its quote's validity) | the current app's alert, "<supplier> asked to extend the validity of its quotation for <RFQ>", with the validity, the date asked and why (`rfq_response_alert`), and in the inbox | the buyer who sent the RFQ, `mail.alert_emails.purchase`; the inbox: the RFQ's maker |
| `RFQ.supplier_withdrawn` | no quotation needed, never why (`rfq_withdrawn`) | where it was reached |
| `RFQ.supplier_quoted` / `_declined` | alert (`rfq_response_alert`) | the buyer, `mail.alert_emails.purchase` |
| `RFQ.whatsapp_reply` / `PO.whatsapp_reply` (the webhook: a supplier wrote to our number) | "<supplier> (<name>) wrote on WhatsApp about <RFQ / PO>: …", the current app's words (`whatsapp_reply_alert`), and the same in the inbox; nothing is sent back (no free-form replies) | the RFQ's maker (as the current app: its createdBy); the PO's buyer (owner decision 2026-10-31: the buyer who sent its RFQ when it came from one, else the PO's maker; never the reviewer who pressed Send for PO), `mail.alert_emails.purchase` |
| `RFQ.whatsapp_failed` / `PO.whatsapp_failed` (the webhook: Meta could not deliver a WhatsApp-only message) | the full RFQ email with the same live link, to a supplier still to answer never emailed it; the PO by email with its PDF, never emailed, while it is sent and not on hold; once | the supplier |
| `PO.send`, `PO.resend` (`POST /admin/purchase-orders/:id/resend`) | the PO with its PDF and CC, or WhatsApp `po_order` (the email when WhatsApp can't reach it) (`po_order`) | the supplier |
| `PO.hold` / `PO.resume` / `PO.hold_reminder` / `PO.cancel` | `po_hold_notice` / `po_resume_notice` / `po_hold_reminder` / `po_cancel_notice` | where the PO reached it |
| `PO.delivery_reminder` (`POST /admin/purchase-orders/:id/remind-delivery`, purchaseOrder_send: overdue only, not on hold, not within 10 minutes) | what is still to come, the days late, the buyer's note (`po_delivery_reminder`), WhatsApp `po_delivery_reminder` (no note) when it is on; a PO handed over by hand: nothing sent, noted in its history | where the PO reached it, the email with the order's CC |
| `PR.send` (via `email`), `PR.resend` (`POST /admin/purchase-returns/:id/resend`, purchaseReturn_update) | the return notice, no link (`purchase_return`) | the supplier's email (the master's, else its contact's) |
| `PR.reviewed` (a sent return reviewed) | the notice with what changed (`purchase_return_update`) | where the notice reached the supplier |
| `PR.replacement_reminder` (`POST /admin/purchase-returns/:id/remind`, purchaseReturn_update) | due / overdue, no link (`return_replacement_reminder`); not sent once the return no longer waits for it | the supplier's email |
| `DN.create` | the debit note (`debit_note`) | the supplier |
| `USER.welcome`, `USER.password_reset` `{ userId, linkPath, expiresAt, validMinutes }` (a user created; forgot password) | `welcome` with a "Set your password" link, `password_reset`; never a password; not sent once the link was used or replaced | the user |
| `AW.*`, `PS.*` | ArtWork and process-step links, reminders, decisions | as the current app |

Each message is one row of `outbound_messages` (queued → sent, failed, or skipped with the reason) and is sent by its
own outbox event (`MESSAGE.deliver`): one recipient never waits for another, temporary failures are retried by the
outbox, permanent ones are not, nothing is sent twice. A purpose not in `MESSAGE_PURPOSES` is refused. The log:
`GET /admin/messages` (messageLog_read), `GET /admin/messages/export` (Excel), `GET /admin/documents/:id/messages` (any
document type's, for its readers).

**WhatsApp webhook** (`whatsapp/whatsapp-webhook*.ts`, the current app's whatsappWebhook.routes.js; Meta's Callback URL
`<server>/webhooks/whatsapp`, the "messages" field): `GET` answers Meta's address check (hub.mode=subscribe with
`WHATSAPP_VERIFY_TOKEN`) with its challenge, else 403; `POST` is refused (401) unless X-Hub-Signature-256 is the
HMAC-SHA256 of the exact bytes with `WHATSAPP_APP_SECRET` (not JSON: 400). One WhatsApp number serves every company of
the server, so each item finds the company whose message it names: a delivery report (sent, delivered, read, failed)
moves the matching `outbound_messages` row forward (`delivery_status`, `delivered_at`, `read_at`; never back: read
stays read), or marks it failed with Meta's reason; a supplier's message (its text, a button's, or "[image]") goes to
the buyer of the RFQ or PO last sent on WhatsApp to that number, once per Meta message id; an unknown number is
ignored. Each item on its own (one failing is logged, never stops the others); the answer comes after they are
applied.

**Scheduled reminders** (`scheduler/scheduler.service.ts`, off unless `SCHEDULER=true`): the RFQ's one automatic
reminder in the last 24 hours before its deadline (suppliers reached 12 hours or more before, not answered, no
reminder in the last 12 hours; a new deadline may have its own) and PO hold reminders every `po.hold_reminder_days`
days (3) after the hold or its last reminder. Each is claimed in `scheduled_reminders` in the transaction of its
event, so two servers never send it twice.

**PDFs:** `GET /admin/purchase-orders/:id/pdf`, `/admin/rfqs/:id/pdf?supplierId=`, `/admin/debit-notes/:id/pdf`, from
what each document froze; the supplier's PO page `GET /api/public/purchase-order/<company>/<token>` (and `/pdf`).

**Files:** `POST /admin/documents/:id/files` (multipart `file`), `GET /admin/documents/:id/files`,
`GET /admin/files/:fileId`, `DELETE /admin/files/:fileId` for MRs, RFQs and POs (the document's own rights), and
`POST /admin/org/companies/:id/files` for the company's logo (its id goes in `company.letterhead.logoFileId`).

### The Excel exporter (`integration/excel/xlsx.ts`)

```ts
import { sendXlsx, toXlsx, XlsxColumn } from '../integration/excel/xlsx';

const columns: XlsxColumn<PoRow>[] = [
  { header: 'PO No.', value: 'number' },                    // a field of the row
  { header: 'Supplier', value: (r) => r.supplier.name },    // or a function of it
  { header: 'Total', value: 'totalAmount', type: 'money' }, // text (default) | number | money | date | datetime
  { header: 'Deliver by', value: 'deliveryDate', type: 'date', width: 14 },
];
const file: Buffer = await toXlsx(columns, rows, { sheetName: 'Purchase orders' });

// In a controller: @Get('purchase-orders/export') @RequirePermission('purchaseOrder_read')
// async export(@Auth() who, @Query() q, @Res() res: Response) { await sendXlsx(res, 'purchase-orders', columns, await this.rows(who, q)); }
```

One sheet; headings bold, frozen and filterable; numbers stay numbers, `money` has 2 decimals, a date-only value
(`2026-10-30`) is that very day, empty values and empty lists are empty cells, lists are joined with commas, true /
false are Yes / No; the same rows always give the same file. More than `XLSX_MAX_ROWS` (100000) rows is refused
(422): narrow the list first. `sendXlsx` answers it as a download (`<name>.xlsx`, a safe file name).

Robustness check (2026-11-03, before manufacturing). Found and fixed, each proven failing first: two Job Sheets saved
at the same moment for one order both planned it (the orders are now locked first, then the sheet, as Set to 0 and
Update Quantity take them); a cancelled Job Sheet restored was refused for an order closed since (it passed ArtWork ids
for order ids); a client's address an order delivers to could be taken off (a database error; now refused in words,
AddressUsageHooks); searches took % and _ as wildcards (common/like.ts likeText, every list); the address forms called
a website from the browser for countries, states and cities (now system data, core/geo); the SOB page's address input
started uncontrolled. Added: the event monitor (GET /admin/events/summary, GET /admin/events?view=failed | retrying |
stuck | done, POST /admin/events/:id/retry; event_read / event_retry: a failed event is seen with its last error and
sent again, its handlers that ran never twice). The browser screen sweep (frontend/e2e/zz-screen-sweep.spec.js) opens
every menu screen and the order flow's and receiving's documents and fails on a crash, a page error, a 5xx or 404, or
a console error.

