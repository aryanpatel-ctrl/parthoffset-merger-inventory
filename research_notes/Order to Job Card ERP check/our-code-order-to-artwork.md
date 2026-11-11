# Our code: Customer PO → Order → SOB → ArtWork (read-only audit, 2026-11-09)

Scope: what the platform (backend/) does for the first half of the order flow, with file:line evidence, the robustness
controls, and what is missing next to SAP S/4HANA SD, Dynamics 365 SCM and print MIS (EFI Pace, PrintVis, Esko
WebCenter). Read only: no file changed except this one, no database touched, no test run.

Paths are relative to `backend/` unless they start with `frontend/`.

---

## 0. Shared machinery every stage uses

| Control | Where | What it does |
|---|---|---|
| Document registry + state machine | `src/core/documents/lifecycle.ts:39-48`, `src/core/documents/documents.service.ts:226-247` | Every status change goes through `transition()`: row locked `FOR UPDATE` (227), action allowed only from listed statuses (lifecycle 43), reason required where declared, min 5 chars (44-46, `MIN_REASON`), `requiresNoOpenSuccessors` walks the document flow and refuses while anything made from it is open (233-239). Writes a change-log row and an outbox event in the same transaction (244-245). |
| Number ranges | `src/core/numbering/numbering.service.ts:27-41`, `documents.service.ts:66-72` | Counter row upserted inside the document's own transaction (gapless, rollback gives the number back); per company, pattern overridable; a number typed for an import is advisory-locked and checked (97-99). Unique `(tenant, doc_type, number)` in `src/db/schema/documents.ts:25`. Test: `test/orders.test.ts:135` (6 concurrent orders, distinct, none skipped). |
| Document flow | `documents.service.ts:273-329` | `document_links` with relation names (`ordered_as`, `booked_as`, `designed_as`); recursive flow up/down (284-302); `openSuccessors` drives the cancel/reopen blocks. |
| Change log (audit) | `src/core/audit/audit.service.ts:16-26`, `src/db/migrate.ts:6-8,25` | Same-transaction insert; `change_log`, `approval_decisions`, `artwork_versions`, `artwork_decisions`, `artwork_reminders` are append-only by `REVOKE UPDATE, DELETE` from the app role. Records `impersonated_by` (`drizzle/0041_users_admin.sql:68`). Field diff via `src/core/audit/diff.ts:13-18`. **Not** append-only: `sob_revisions`, `customer_po_lines`, `artwork_tokens` (the last by design). |
| Tenant isolation (RLS) | `src/db/db.service.ts:44-52` (`set_config('app.tenant_id', …, true)` per transaction), policies in each migration (e.g. `drizzle/0105_customer_pos.sql`, `0107_sob_revisions.sql:19-23`), composite `(tenant_id, id)` FKs everywhere | `test/core.test.ts:90-100` asserts every table with `tenant_id` has RLS enabled + forced + `tenant_isolation`; `test/tenant-isolation.test.ts:35-64` (no bypass, no cross-tenant write, setting ends with the transaction). |
| Rights | Route guard `src/modules/auth/auth.guard.ts:35-37` checks the right **held anywhere**; plant/company scope is a second, per-route check (`assertCan`, `src/core/authz/authz.ts:51-58`; `owned()` helpers; `ownedDoc` in compat). List scope: `src/core/authz/data-scope.ts` (`inScope`). |
| Approvals (workflow) | `src/core/workflow/workflow.service.ts:129-199` | Rule picked by doc type / company / plant / amount band; step right per step at the document's org (161); own document needs `<right>_own` (162-164); four eyes, nobody decides two steps (165-167); rejection needs a comment (182); request row locked `FOR UPDATE` (151-152). |
| Optimistic concurrency | `src/compat/compat-version.ts:26-33` (`assertFresh`) | Exists, but the table list is `material_requisitions, purchase_orders, grns, gate_entries, stock_transfers, job_cards` only. **Not** applied to `customer_pos`, `orders_received`, `sales_order_bookings`, `artworks`. |
| Idempotency | Only stock postings (`material_documents_idempotency`, `src/db/schema/stock.ts:29`) and outbox handlers | **No request idempotency key** on Customer PO / Order / SOB / ArtWork writes (grep `idempoten` in src: stock and data-move only). A double-clicked "create Order" without a PO number makes two Orders. |

---

## 1. Customer PO (doc type CPO, `CPO-{YYYY}-{####}`)

Files: `src/modules/sales/customer-pos.service.ts`, `src/compat/admin/compat-customer-pos.controller.ts`,
`src/modules/reports/customer-po.service.ts` (list/read model), `src/db/schema/sales.ts:13-58`,
`drizzle/0105_customer_pos.sql`, `drizzle/0110_customer_po_line_paper.sql`, lifecycle `src/modules/sales/sales.module.ts:41-54`.

### What exists
- Capture: header (client active, order mode, plant, PO no ≤50 chars, PO date, requested delivery ≥ PO date, notes) `customer-pos.service.ts:56-74`; lines: ≥1, product must be the client's and active, whole qty > 0, rate ≥ 0 optional, paper type must be one the product's category uses, per-line delivery date `:32-54`.
- Several products per PO: `customer_po_lines` with `line_no` (unique `(po_id, line_no)`, `sales.ts:52`).
- Accept → Orders: one Order per un-ordered line, **all or none** in one transaction (`:114-135`); refuses a line whose delivery date has passed (company's local today, `:119-122`) or with no paper type (`:124`); delivery date becomes the Order's `etcDays` (`:126`); links `ordered_as` (`:131`); then `accept` transition (`:133`). Test `test/orders.test.ts:507,518,559`.
- Change: only while `received` (`:101-111`); afterwards each Order changes on its own.
- Cancel: reason required (lifecycle `sales.module.ts:51`, min 5 chars), refused while any non-cancelled Order exists (`:138-146`). Test `orders.test.ts:542`.
- Duplicate check: one PO per client per PO number, case/space-insensitive — DB unique index `customer_pos_client_po (tenant, client, lower(btrim(po_no)))` `sales.ts:30` plus advisory xact lock on the same key before the check (`customer-pos.service.ts:76-81`; same lock in `orders.service.ts:318`). Test `orders.test.ts:478`.
- An Order typed directly with a PO number joins its client's PO, or creates one already **accepted** (`orders.service.ts:311-333`); a cancelled PO takes no more Orders (`:321`). `adoptOrders` back-fills old Orders (`customer-pos.service.ts:149-154`). Test `orders.test.ts:527`.
- Totals: computed on read only — products, total quantity, total value (rate × qty, 2 dp), unpriced count, first due date; cancelled Orders out of totals (`reports/customer-po.service.ts:76-93`). Test `orders.test.ts:386`.
- Attachments: generic document files (`stored_files`, SHA-256 kept, `src/db/schema/communication.ts:77-110`); CPO is a file doc type (`src/integration/document-rights.ts:31,39`; `compat-po-extras.controller.ts:139`); screen `frontend/src/modules/order/pages/CustomerPos/CustomerPos.jsx:10,92,197` (attach after save). Files frozen only once cancelled (`src/integration/files/files.service.ts:114,142,194`).
- Rights: read `orderreceivedreport_read`, create & **accept** `orderreceivedreport_create`, update & **cancel** `orderreceivedreport_update` (`compat-customer-pos.controller.ts:17-19,75-113`).
- List scope by company/plant (`reports/customer-po.service.ts:37,54`).

### Robustness controls (and their limits)
- State machine: received → accepted; received/accepted → cancelled (`sales.module.ts:46-53`).
- Locks: advisory lock on PO number; the CPO row itself is **not** locked at the start of update/accept/cancel. Double accept is still safe because the final `transition()` takes `FOR UPDATE` and re-checks the status, rolling back the loser. **Possible race (not tested):** `update()` (`:101-111`) reads status unlocked, then `putLines` deletes and re-inserts every line (`:83-86`); if an accept commits in between, the update can re-insert lines without their `order_id`.
- Unique constraints: PO number per client (`sales.ts:30`), one line per Order (`sales.ts:53`), qty > 0 check (`:54`).
- Audit: create records only `poNo` (`:96`); **update records only a `poNo` change** (`:109`) — line, date, plant, client edits on a received PO leave no field-level history. Accept/cancel are recorded by the transition.
- Plant scoping on writes: **not found.** The compat controller checks the right anywhere (guard) and never `assertCan`s the PO's plant on create/update/accept/cancel or on `GET :id` (`compat-customer-pos.controller.ts:75-113`); accept then calls `OrdersService.create` which has no authz of its own. A user with `orderreceivedreport_create` at plant A can create and accept a PO for plant B (code reading; no test found).
- Tests: `test/orders.test.ts:370-410` (one PO many products), `:473-600` (record, refusals, accept all-or-none, join, cancel, delivery dates, list tabs). No HTTP rights/plant test for `/customer-pos` found; no race test.

### Missing / weak vs SAP, D365, print MIS
- No PO amendment / revision record (SAP: customer PO change → order change with change documents; D365: sales order versions). After acceptance the CPO lines are **overwritten** by Order edits (`orders.service.ts:301`: quantity, rate, product copied onto the line) without a CPO change-log entry, so "what the customer's PO said" is lost; only the Order's history keeps it.
- No header value, currency, tax, payment terms, Incoterms, price list or customer reference date on the CPO beyond PO no/date.
- Original PO file is optional; accept does not require one (SAP/D365 would at least flag it; print MIS keeps the PO as the order's source document).
- Duplicate detection is exact PO number only: no warning for the same client + same products + same quantities under a different number, or the same PO number at another client of the same group.
- Cancel uses the update right, not a delete/cancel right (Orders need `_delete`), and accept uses the create right: no separate "release/accept" authority.
- No credit / blocked-customer check at accept (see 2).

---

## 2. Order (Order Received, doc type OR, `OR-{#}`)

Files: `src/modules/sales/orders.service.ts`, `src/modules/sales/order-flow.service.ts`, `src/modules/sales/domain/order-rules.ts`,
`src/modules/sales/sales.controller.ts`, `src/compat/orders/sales/compat-sales.controller.ts`, schema `src/db/schema/sales.ts:66-144`,
lifecycle `sales.module.ts:55-71`.

### What exists
- Create (`orders.service.ts:225-247`): one Order per product (several products saved together, refuses duplicates in the list and a rate/GSM given for several, `:228-233`). Validation in `values()` `:110-189`: dates (not future; new order ≤ `orders.max_days_back` days back, default 6, setting `sales.module.ts:36`; PO date ≤ 3 months back and ≤ order date; `order-rules.ts:44-51`), active order mode/client/product, product must be the client's, paper type in the category, GSM 1-999, rate ≥0 up to 4 dp, batches (named once, whole qty, expiry ≥ mfg, sum = order qty; `order-rules.ts:64-95`), delivery client/address consistency, consignee GSTIN normalised, ETC 1-365 days (`:174-175`, DB check `sales.ts:117`).
- Repeat order: `artworkKind` new/repeat; repeat must name the artwork number (`:170-173`); a design number may not be another product's (`:195-202`).
- Lifecycle (`sales.module.ts:61-70`): pending → complete; complete → pending (reopen, no open successors); pending/complete → cancelled (reason, no open successors); complete → closed (by dispatch, refused while a job is on the floor `orders.service.ts:359-366`); closed → complete (reopen for dispatch, reason). Restore of a cancelled order back to its prior status (`:391-396`, `documents.service.ts:256-271`).
- Complete → SOB in the same transaction (`order-flow.service.ts:32-36`; `sob.service.ts:81-92`). Test `orders.test.ts:187`.
- Edit rules (`:256-304`): cancelled never; closed only Update Quantity; client/product/plant fixed once complete (`:66-67,275-279`); plant never changes (`:280`); nothing but quantity once a Job Card is open (`:262-263`). Test `orders.test.ts:212`.
- Update Quantity (`order-flow.service.ts:80-101`): on the SOB, reason required, batches must add up, refused if nothing changes; reaches Job Sheets and Dispatch through hooks (`src/modules/production/production.module.ts:198`, `src/modules/dispatch/dispatch.module.ts:49`) and an outbox event `OR.quantity_change`. Test `orders.test.ts:268`. Note: the hook comment says the ArtWork follows too (`order-flow-hooks.ts:33`); no ArtWork handler is registered (only `onSobCompleted`, `artwork.module.ts:56`).
- Cancel with reason, stored on the row and in the change log (`orders.service.ts:380-385`).
- Rate / GSM change control: a rate or GSM different from the product's is written to the **product master** with source `order_received` and the order's date (`:205-210`); a real change (both > 0 and different, `masters/domain/products.ts:50`) needs a reason from a fixed list (`products.ts:58-70`) and emits `PRODUCT_RATE_CHANGE` / `PRODUCT_GSM_CHANGE` (`masters/products.service.ts:176-200`). Open orders are not rewritten (`orders.service.ts:78-84`). Test `orders.test.ts:175`.
- Delivery date: one due date = order date + `etcDays`; from the CPO line's date at accept (`customer-pos.service.ts:126`).
- Place of supply shown (GST state vs company), nothing taxed (`orders.service.ts:398-418`). Test `orders.test.ts:318`.
- Plant scoping: platform controller checks the doc's plant per action via `owned()` (`sales.controller.ts:29-31`) and the new order's plant after create (`:47`); list scope by company/plant (`orders.service.ts:486`).
- Rights: `orderreceivedreport_create/read/update/delete`; cancel & restore need `_delete` (`sales.controller.ts:119-128`; compat `compat-sales.controller.ts:167-172`).

### Robustness controls
- Row lock `select … for update` on the order for every step (`orders.service.ts:250-254`); SOB steps lock order then SOB, always in that order (`sob.service.ts:95-101`).
- Change log: every edit's field diff incl. batches (`:288-292`), reason optional for plain edits (`optionalText`), required for quantity change, cancel, reopen-for-dispatch.
- DB: qty > 0, ETC range, batch name unique per order (`sales.ts:116-117,143`), all FKs tenant-composite.
- Tests: `test/orders.test.ts:121-316`, `test/compat-orders.test.ts` (lists, rights 403, ETC/batches/history on SOB page `:454`), unit `test/unit/order-rules.test.ts`.

### Missing / weak
- **Credit check: not found.** Looked in `src/db/schema/order-masters.ts:72-103` (clients: no credit limit, payment terms, blocked flag, dunning), `orders.service.ts`, `order-flow.service.ts`, grep `credit` over `src/` (only GST input credit and debit notes). SAP SD credit management (FSCM) and D365 credit limits / holds have no counterpart.
- **ATP / delivery promise: not found.** ETC is a typed number of days (`:174-175`); nothing checks capacity, material or the schedule at order entry (print MIS: Pace/PrintVis estimate-to-order with a due date from capacity).
- **Price approval: not found.** The order taker sets the rate and thereby the product master's rate (`:205-210`) with the order right only; a CPO line's rate does this automatically with the reason `Other: Customer PO …` (`customer-pos.service.ts:127`). A rate of 0 or a change from/to null skips the reason (`isRealChange`, `products.ts:50`). No price list / condition records, no minimum price or margin check, no approval band. An Order may be completed with no rate at all (`markComplete` checks only batches, `orders.service.ts:344-349`).
- No sales quotation / estimate before the order (grep `estimate`/`quotation` in sales: none; print MIS starts from an estimate).
- **Plant scope hole in the compat create route:** `plantFor` returns a given `plantId` without checking the right there (`src/compat/orders/orders-shared.ts:61-62`), and `compat-sales.controller.ts:128-139` creates the order without an `assertCan` afterwards (the platform route does, `sales.controller.ts:47`). No test found for it.
- Compat SOB edit writes the Order's artwork number with only the SOB update right (`compat-sales.controller.ts:321`, calls `OrdersService.update` directly).
- No optimistic version check on Order forms (see 0): two users' full-form saves are serialised by the row lock but the second silently overwrites the first.
- No HTTP idempotency key: a resubmitted create makes a second Order (no duplicate-order warning on same client + product + qty + date).
- Rate/quantity edits after completion have no approval or tolerance (D365 / SAP: change of a confirmed order can trigger re-approval or credit re-check).
- Delivery date can be edited freely (no reason, no "promised date" kept apart from "requested date").

---

## 3. SOB (Sales Order Booking, doc type SOB, `SOB-{#}`): the process spec

Files: `src/modules/sales/sob.service.ts`, `order-flow.service.ts:38-58`, `src/db/schema/sales.ts:146-222`, `drizzle/0107_sob_revisions.sql`,
lifecycle `sales.module.ts:72-92`.

### What exists
- Fields (`sob.service.ts:24-47`, schema `sales.ts:164-205`): size (starts from the product's, `:85-89`), box style (list), board direction, process side, reference, front/back print side (CMYK, Pantone inks, coatings, laminations, foils with details, spot UV, pages), die cut, emboss, cutting, folding, binding, pesting, back-to-back / window pesting, comment.
- Validation (`:117-145`; `order-rules.ts:118-133`): enumerations, Pantone named when chosen, inks must be active ink items, coatings/laminations/binding/pesting must be active options of their kind.
- One open SOB per order: checked with the order locked (`:82-83`, `restore` `:230-231`); the DB has only a plain index (`sales.ts:202`), no partial unique index.
- Complete = submit for approval (`:196-206`): the order must be complete, process side set and each processed side prints something. No rule → approved at once (`approval.defaultSteps: []`, `sales.module.ts:91`; `workflow.service.ts:137-142`). With a rule: `pending_approval`, unchangeable (`:120`), approver decides via `order-flow.service.ts:46-53` (`salesOrderBooking_approve` route right, `compat-sales.controller.ts:348-358`, then the step right at the SOB's plant, `_own`, four eyes). Reject needs a comment; recall (take back) withdraws the request (`:172-177`).
- Revisions: each approval freezes V01, V02… in `sob_revisions` (snapshot of all process fields, reason, approver, time; unique `(tenant, sob, revision)` `sales.ts:221`) (`:156-169`). Tests `orders.test.ts:411-472`.
- Complete → ArtWork through the hook in the same transaction (`order-flow.service.ts:55-58`, `artwork.module.ts:56`).
- Change after completion: allowed (not while pending approval or cancelled); each change of a complete SOB writes the next revision at once (`:150`) and the open Job Card follows (`runSobChanged`, `:151` → `src/modules/production/job-card.service.ts:257-278`), refused while the card is released/in production (`:260-261`) or while an MR of it is open (`:267-269`).
- Reopen / cancel only with nothing open made from it (lifecycle `sales.module.ts:86-87`); cancel withdraws a pending approval (`:217`); restore only with the order live and no other open SOB (`:227-235`).
- BOM selection by the system: nothing is picked on the SOB; the Job Sheet row takes the most specific valid approved BOM and freezes it at Complete (`src/modules/production/job-sheet.service.ts:42,327,450-458`); tests `orders.test.ts:601-653`.

### Robustness controls
- Locks: order then SOB `FOR UPDATE` (`:95-101`) on every step; approval request `FOR UPDATE` (`workflow.service.ts:151`).
- Audit: field diff with optional reason (`:145-148`); transitions with reasons; approvals in append-only `approval_decisions`.
- RLS on `sales_order_bookings`, `sob_revisions` (`0107_sob_revisions.sql:19-23`).
- Rights: `salesOrderBooking_read/update/delete/approve`, plant-checked by `owned()` (`sales.controller.ts:164-204`) and `ownedDoc` (compat).

### Missing / weak
- **Engineering change after release bypasses approval.** A change to an approved SOB becomes the next revision immediately with the editor recorded as `approvedBy` (`sob.service.ts:159-160`), the reason is optional (`:150`, `optionalText`), and no approval rule is consulted (also flagged by the team: `docs/final-flow-plan.md` step 3, `docs/feature-audit.md:334`). SAP ECM / D365 engineering change management would route it through change records and approval.
- The approved ArtWork is **not invalidated** when the SOB's printing (colours, Pantones, size, finishing) changes: no `onSobChanged` handler in the artwork module (grep: only production registers, `production.module.ts:199`). Job Sheets record the ArtWork revision, not the SOB revision (grep `sobRevision` in production: none).
- Approval amount is always `null` (`sob.service.ts:204`), so value bands in rules cannot apply to SOBs.
- Default is no approval at all (`defaultSteps: []`).
- Size, box style and board direction are not required to complete (only process side and colours, `:199-203`).
- `sob_revisions` is not in the append-only list (`src/db/migrate.ts:6-8`).
- No partial unique index for "one open SOB per order"; relies on the order lock.
- No optimistic version check on the SOB form.

---

## 4. ArtWork (doc type AW, `A-{#}`)

Files: `src/modules/artwork/artwork.service.ts`, `artwork-approval.service.ts`, `artwork.controller.ts`, `domain/artwork-rules.ts`,
`domain/tokens.ts`, `src/core/links/secrets.ts`, `src/db/schema/artwork.ts`, compat `src/compat/orders/artwork/compat-artwork.controller.ts`,
lifecycle `src/modules/artwork/artwork.module.ts:34-54`.

### What exists
- Made pending when the SOB is approved (`artwork.service.ts:89-99`), one open per SOB checked under the SOB lock (`:91-92,102-106`); the product master keeps the design number (`:97`).
- Versions: append-only `artwork_versions` entries (sent / internal), version + 1 once the latest has a decision, else another entry of the same version (`artwork-rules.ts:127-130`; unique `(artwork, entry_no)` `artwork.ts:92`). Design = Google Drive links (pattern-checked, `artwork-rules.ts:35,78-104`), page images, preview image (URL or `files/<uuid>`).
- Send to client (`artwork.service.ts:194-242`): NVZ required, optional prepress checks (setting `artwork.prepress_required`, default off, `artwork.module.ts:29`; `:312-317`); one link per recipient — client email, artwork email, viewers (viewers never decide; ≤20; someone must be able to decide, `artwork-rules.ts:112-124`); sent again while waiting withdraws the earlier link first (`:196-199`).
- Tokenised links: 32 random bytes, only SHA-256 stored (`secrets.ts:10-15`; unique `artwork_tokens_hash` `artwork.ts:123`); expiry from setting `artwork.link_valid_days` default 30, 1-365 (`artwork.module.ts:30`; `:220-221`); revoke reasons withdrawn / replaced / cancelled (`artwork-rules.ts:150-160`); link path `/public/art-work/approval/<id>?company=&token=` (`domain/tokens.ts:10-11`).
- Device binding: first open binds the device id's hash with a conditional update (race-safe, `artwork-approval.service.ts:61-80`); later calls must present it (cookie httpOnly / header), compared in constant time (`secrets.ts:21-26`); decide requires it (`:85-86`). Tests `test/artwork.test.ts:156,251`.
- Reminders 1-5, in order, only while waiting (`artwork.service.ts:249-282`; `artwork-rules.ts:192-198`; unique `(version, reminder_no)` + check 1-5 `artwork.ts:171-172`); each reminder replaces every live link with a new one on the same device, expiry renewed (`:262-268`). Test `artwork.test.ts:285`.
- Client decisions (`artwork-approval.service.ts:83-109`): approve / need correction / reject, notes, name, annotations (≤200, ≤200 KB), one attachment link; "signed copy required" flag enforced on approve (`:94`); once per entry (unique `artwork_decisions_one_per_entry` `artwork.ts:152`), only the latest entry, never a viewer (`artwork-rules.ts:163-168`); ArtWork row locked `FOR UPDATE` (`:88`). Concurrency test: two recipients decide at once → one 200, one 409, one decision row (`artwork.test.ts:188-199`).
- Approve ourselves (`artwork.service.ts:288-310`): from pending or correction required (not rejected, not waiting; `artwork.module.ts:45`), NVZ + final design required, internal entry + decision by user. Compat route accepts an uploaded image, attached to the AW as a stored file (`compat-artwork.controller.ts:337-345`; `compat/admin/compat-upload.controller.ts:35-42`). Tests `artwork.test.ts:314`, `compat-orders.test.ts:164,288`.
- Withdraw (reason, links revoked, `:352-362`), revert an approval (own right `artWork_revert`, reason, refused while a Job Sheet made from it is open, `artwork.module.ts:50`; `:365-370`), cancel (`artWork_delete`, reason, no open successors, every link revoked, `:373-379`), restore (`:386-395`; waiting comes back pending, links stay withdrawn). Test `artwork.test.ts:334,381`.
- Audit: field diffs on details (`:181-184`), sends with recipients (`:226-229`), reminders, checks, transitions with the client's email/name/notes as the reason (`artwork-approval.service.ts:97`); outbox events `AW.send_link`, `AW.reminder`, `AW.decision` (`:33-35`).
- Job Sheet gate: Job Sheet **Complete** refuses unless every ArtWork on it is `approved` and the approved revision hasn't moved since (`job-sheet.service.ts:434-445,451-453`); Job Card generation re-checks (`job-card.service.ts:118`); a cancelled ArtWork can't be put on a sheet (`job-sheet.service.ts:228`). A **pending** Job Sheet can be planned with unapproved ArtWorks (by design).
- Rights: `artWork_create/read/update/delete`, `artWork_revert`; every route plant-checked by `owned()` (`artwork.controller.ts:34-37`).

### Robustness controls
- State machine `artwork.module.ts:39-53`; `allowed()` pre-checks before any write (`artwork.service.ts:127-129`).
- Row lock on every step (`:120-124`), decision lock (`artwork-approval.service.ts:88`).
- DB constraints listed above; versions/decisions/reminders append-only (`migrate.ts:7`).
- Same error for wrong company, token or format (`artwork-approval.service.ts:45-51`).
- Tests: `test/artwork.test.ts:130-457`, `test/unit/artwork-rules.test.ts`, `compat-orders.test.ts:345` (public page).

### Missing / weak
- **No checksum / immutability of the approved design.** `artwork_versions` keeps links and `files/<id>` references, no hash of the content (`artwork.ts:69-95`). Google Drive links are mutable after approval. An uploaded file has a SHA-256 in `stored_files` (`communication.ts:89`), but the version doesn't pin it and the file can be removed while the ArtWork is approved (only cancelled freezes files, `files.service.ts:188-194`). Esko WebCenter / print MIS approve a specific file version (PDF with checksum, locked).
- **No digital signature / signer authentication.** The decision records the token's email and a typed name (`artwork-approval.service.ts:95-96`); no OTP, no e-signature, no IP / user agent kept (`artwork.ts:135-154`). The "signed copy" is a pasted URL; the public upload is refused (`compat-artwork.controller.ts:506-509`).
- Approve internally needs only `artWork_update` (the same right as sending), no reason, no four eyes, no record of the customer's offline consent (`artwork.controller.ts:106-110`; lifecycle `approve_internal` has no `requiresReason`).
- No rate limit on the public link routes (grep `Throttle`: only login lock-out, `src/modules/auth/auth.module.ts:37`); the 256-bit token makes guessing impractical, but no abuse throttling. Token is in the query string (logs/referrers). Device id is also echoed in the body and `X-Device-Id` (`artwork.controller.ts:167-169`), so the cookie's httpOnly protection is partial. Trust-on-first-open: whoever opens a forwarded link first binds it.
- Repeat artwork: a repeat order gets a **new pending ArtWork** with no link to the previous approved one and no carry-over of its approved file; nothing checks that the repeated design number was ever approved (`orders.service.ts:170-173,195-202`; `artwork.service.ts:89-99`; compat `check-number-exists` skips repeats, `compat-artwork.controller.ts:266-276`).
- No re-approval trigger when the SOB process changes or when batches change (NVZ "Batch No" prints batch data; batches are read live on the approval page, `artwork-approval.service.ts:131`). No ArtWork handler for quantity changes though the hook doc says there is one (`order-flow-hooks.ts:33`).
- Prepress checks are off by default (`artwork.module.ts:29`).
- No annotation/proof tool on our side beyond storing the client's marks JSON (no PDF viewer with soft proofing, separations, barcode grading as in WebCenter).
- No optimistic version check on the ArtWork form.

---

## Where I looked for things reported "not found"

- Credit: `src/db/schema/order-masters.ts:72-103`; grep `-i credit` over `src/` (hits: GST input credit, debit notes, data-move only).
- ATP / capacity at order entry: `orders.service.ts`, `order-flow.service.ts`, `customer-pos.service.ts`; scheduling exists only in production (job cards).
- Price approval / price list: `orders.service.ts`, `masters/products.service.ts`, `masters/domain/products.ts`; no price-list or condition table in `src/db/schema/`.
- Sales quotation / estimate: grep `estimate|sales_quot` in `src/modules`, `src/db/schema` (only "estimated days to complete" and manufacturing standards).
- Idempotency: grep `idempoten` over `src/`.
- Optimistic concurrency: `src/compat/compat-version.ts:26` table list.
- Digital signature / IP capture: `src/db/schema/artwork.ts`, `artwork-approval.service.ts`.
- Rate limiting: grep `Throttle|rateLimit|RateLimit` over `src/`.
- Plant checks on `/customer-pos`: the whole of `src/compat/admin/compat-customer-pos.controller.ts`; `orders-shared.ts:61-71`.
- Race / attack tests for these stages: `test/attacks/races.test.ts` (stock/MR only), `test/attacks/security.test.ts` (JWT), `test/orders.test.ts`, `test/artwork.test.ts`.
