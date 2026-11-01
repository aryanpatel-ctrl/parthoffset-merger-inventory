# Platform architecture

How the platform is layered and how its modules work together. The structure follows the global ERPs (SAP S/4HANA,
Microsoft Dynamics 365), adapted to our size. The SAP / Dynamics names are given so the idea can be looked up;
the screens use our own words.

## Layers

Each request passes down these layers; a layer only calls the one below it.

| Layer | Holds | Never |
|---|---|---|
| **API** (`modules/*/…controller.ts`) | Routes, input checks, the answer envelope, who may call | Business rules, database access |
| **Application / orchestration** (`modules/*/…service.ts`) | One use case per method ("submit MR", "create Job Card from sheet"): loads documents, calls the domain, saves, emits events, all in one `forTenant` transaction | Rules of another module's documents |
| **Domain** (`modules/*/domain/`) | The documents and their rules: states and allowed transitions, quantities, totals, postings; plain TypeScript, no database | HTTP, SQL |
| **Data** (`db/`) | Tables, migrations, `DbService.forTenant`; row-level security per company | Business decisions |
| **Integration** (`integration/`) | Outbox, event handlers, email / WhatsApp / file adapters, public APIs | Writes to another module's tables |

**Shared helpers below the modules.** What every module needs lives in `common/` (field checks `fields.ts`, local
dates `local-dates.ts`, rounding `numbers.ts`, paging, list filters) or `core/` (the data scope by company and plant,
`core/authz/data-scope.ts`), never inside one business module; `common/`, `db/` and `core/` import nothing from the
modules. A module is reached from outside only through its services, its Nest module, its guard, its hooks, its types
file and its `domain/` rules, never its controllers. The data move (`src/data-move`) is a go-live tool that uses the
app; the app never uses it. `test/unit/module-boundaries.test.ts` reads the imports and fails on a new one across
that line.

**One owner per record.** A module writes only its own tables. Another module that needs a change asks the owner
(its service) or reacts to its event. This is the rule the current app breaks most often: the SOB writes into Job
Sheets and Job Cards directly, which caused order-flow problems 1 and 2.

**Reading another module's records.** A list or a check may join the tables of the modules below it, read only (SAP:
CDS views over other components' tables); each `db/schema` file holds one owner module's tables. A module never reads
the tables of a module above it: it asks through a hook that module provides (`ProcurementHooks`, `ReturnHoldHooks`,
`ReceiptHooks`, `MrJobHooks.describe`). Inside another module's JSON (a Job Card's rows, an SOB's print sides) only
through what the owner offers, never by its keys: `sales/sob-views.ts` gives the SOB's printing as SQL for other
modules' queries. Reports, the dashboard and notifications are read models on top and may read every module's tables.

## Orchestration between modules

- **The business flow moves in one transaction, through hooks.** When a step of one module's document must change
  another module's document, or check it, both happen together or not at all: an order completed makes its SOB and
  ArtWork, an order's new quantity reaches its pending Job Sheets, an MR for a job is checked by its Job Card, a
  cancelled increase MR shrinks the card back, a GRN's QC posts stock. A module calls the services of the modules
  below it (the QC posts through the stock ledger); where a module above must take part, the module whose step it is
  offers a hook (a typed registry in it: `OrderFlowHooks`, `JobSheetHooks`, `MrJobHooks`), the other module registers
  its handler when it starts, and the call runs in the caller's transaction. A lower module asks a higher one the same way
  (`ProcurementHooks`, `ReturnHoldHooks`, `ReceiptHooks`), so the dependencies run one way. Quantities, statuses
  and stock never wait for a retry. SAP: BAdIs / enhancement points. Dynamics 365: event handlers in the same
  transaction (chain of command).
- **Business events through the outbox, for what may follow later.** A step that others are told about saves an
  event in the same transaction (`PO.send`, `AW.send_link`, `MR.submit` …); after the commit, handlers send the
  emails and WhatsApp messages, fill the inboxes and serve integrations. Saving and announcing can't drift apart,
  failed handlers are retried, and each runs once per event (idempotency key). An event never changes another
  module's document: that is a hook's job. SAP: business events / Event Mesh. Dynamics 365: business events.
- **Document flow.** Every document records which document it came from and which came from it, for example
  Order → SOB → ArtWork → Job Sheet → Job Card → MR → RFQ → PO → GRN → stock. This gives the "where did this come
  from / what happened next" view on every page, and the checks such as "can't cancel while a later document is
  active" (order-flow problem 7). SAP: document flow. Dynamics 365: related documents.
- **Long processes are explicit steps,** not hidden side effects of a save. Order increase is one example: Job Card
  grows, then a supplementary MR, then review.

## Core concepts (built once, used by every module)

| Concept | What it gives | SAP S/4HANA | Dynamics 365 |
|---|---|---|---|
| **Organisation levels** | tenant (customer) → **company** (legal entity, GSTIN) → **plant / site** → **storage location**. Every document and stock row knows its company and plant | Company code, plant, storage location | Legal entity, site, warehouse |
| **Number ranges** | Numbers per document type, company (and plant / financial year when set), with a pattern like `MR-{YYYY}-{####}`; taken in the same transaction, never twice | Number range objects | Number sequences |
| **Document lifecycle** | draft → submitted → (approved) → closed / cancelled, plus amendment; one state machine per document type, refused transitions explained | Document status / release | Document states / workflow states |
| **Change documents** | Who changed which field, from what to what, when, why; per document, readable on its page | Change documents | Database log |
| **Approval workflow** | Configurable approval steps per document type and condition (amount, plant); own-work rights | Flexible workflow | Workflow |
| **Authorisation** | Permission plus organisation level (a role valid only for plant X) | Authorisation objects with org levels | Security roles, data security policies |
| **Stock postings** | Every stock change is a posting with a movement type (receipt, issue to job, return, transfer, adjustment) into the stock ledger; balances are derived, never edited; a lot is item × storage location × batch × stock type × special stock (free, or kept for a Job Card, a supplier or an order) | Movement types, material documents, special stock | Inventory transactions |
| **Settings** | Per company and plant, with defaults | Customizing | Parameters |
| **Extensibility (clean core)** | Per-company custom fields and extension points; a customer's need never forks the core code | Key-user extensibility, clean core | Extensions (no overlayering) |
| **Units of measure** | Units and conversions per item (sheet / ream / kg) | Alternative units | Unit conversions |

## Build order

1. **Core:** organisation levels, number ranges, document lifecycle + document flow, change documents, outbox,
   settings. **Done** (with companies, users, roles, login, row-level security).
2. **Authorisation with organisation levels,** and the approval workflow. **Done.**
3. **Masters:** items (one item master: paper, ink & chemical, films, packing, other), suppliers, units. **Done.**
   Order masters (clients, products, categories, paper types, order modes): **done**, for the order flow (step 5).
4. **Inventory:** stock ledger with movement types, reservations, MR, RFQ and quotes, quotation review, PO, GRN → QC →
   purchase returns and debit notes (**done**).
   The current app's 133 inventory test files and the parity scenarios are the specification. Three modules (SAP:
   Inventory Management, Purchasing, goods receipt with QM), depending one way:
   - `modules/stock`: the ledger, reservations, batches, transfers, adjustments, counts, MRs and their issue slips,
     projected stock and reorder levels (the MR is a stock document, as ERPNext's Material Request: its approved lines
     reserve stock and are issued from it)
   - `modules/purchasing`: RFQs, quotes, quotation reviews, POs, on stock's MRs
   - `modules/receiving`: gate entries, GRNs and QC, purchase returns, debit notes, on purchasing's POs
   Stock asks the two above it only through its hooks: `ProcurementHooks` (what is being bought for an MR, provided by
   purchasing) and `ReturnHoldHooks` (what a purchase return holds of a blocked lot, provided by receiving).
5. **Order flow and production,** fixing order-flow problems 5–8 on the way, each listed in
   `test/parity/intended-changes.json`.

A concept is added when the first module needs it, but the cheap-now / expensive-later ones (organisation levels,
number ranges, document flow, change documents) go in the core before any business module.
