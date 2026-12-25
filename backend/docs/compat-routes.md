# Compatibility routes: the current screens on the platform

The current React screens (`../../frontend`, unchanged) run on the platform through the compatibility layer
(`src/compat`). It answers the current app's paths, in its shapes and HTTP codes, under **`/compat/admin`**: the screens
are built with `VITE_SERVER_URL=http://<host>/compat/admin`. The platform's own `/admin` API is untouched.

This file lists **every path the screens call** (found from `frontend/src`, 2026-10-31), by module, each marked:

- **mapped (Sn)**: answered by the compat layer (the phase that built it)
- **not yet (Sn)**: still to build, in that phase (S2 inventory, S3 orders and production, S4 the rest); until then the
  route answers 404 (`Cannot GET /compat/admin/...`)
- **not needed**: defined in the frontend but never called (last section)

It is the progress tracker for phases S2 to S4: change a row's status in the same commit that maps it.

| Status | Routes |
|---|---|
| mapped (S1) | 10 |
| mapped (S2) | 163 |
| mapped (S5a) | 11 |
| not needed (S5a) | 3 |
| mapped (S5b) | 40 (receiving and stock: gate entries, GRN post / reset / amend, debit note disputes, return cancel / switch, stock transfers, material issues, adjustment amend, `POST /upload`) |
| not needed (S5b) | 5 (skip QC, debit note send / accept: owner rules; two Cancelled Records revokes of documents the platform never deletes) |
| not on platform (S5b) | 2 (the supplier's return page: its link and its dispute) |
| mapped (S5c) | 12 (procurement: Create PO from the RFQ list (preview, confirm), the review's drop-award / reaward / fallback options, asking a supplier to extend a quote, the earlier RFQ and its quotes, an older PO version's PDF, one RFQ line for several MRs, the user pickers) |
| not needed (S5c) | 6 (the RFQ's own select / undo / generate PO and its drop-award / reaward / fallback options: the Quotation Review decides, owner rule 2026-10-25) |
| not on platform (S2) | 13 (supplier terms and the SOB order-increase panel, answered as true empties or a clear 400; see each row) |
| mapped (S3) | 132 (6 of them answer a refusal in words) |
| not needed (Job Work: the owner has not decided it) | 4 (the Job Work Outward / Inward screens were removed 2026-11-11; only the Cancelled Records lists remain) |
| mapped (S4) | 45 (src/compat/admin; tests: test/compat-admin.test.ts, browser: e2e-compat/admin-screens.spec.mjs) |
| not yet (S4) | 1 (`POST /auth/check-password`: left as it is) |
| **called by the screens** | **448** |
| not needed (never called) | 192 |

## How a compat route is built

Files: `src/compat/<area>/compat-<area>.controller.ts`, one Nest module per phase (`src/compat/<area>/compat-<area>.module.ts`)
imported once in `src/compat/compat.module.ts`. Use the helpers, keep each mapping a small function next to its controller.

| Helper | File | What it gives |
|---|---|---|
| `@CompatController('<current path>')` | `compat-http.ts` | The route at `/compat/admin/<path>` with the current app's error shape and codes (use it instead of `@Controller`) |
| `oldOk(message, data)` | `compat-http.ts` | `{ status: true, message, data }` |
| `CompatError(status, message, extra)` | `compat-http.ts` | An error answered exactly so (the current app's own 400 words, `errorCode: 'ERR_3004'` for a version conflict …) |
| `@OldStatus({ 409: 400 })` | `compat-http.ts` | A route's own code changes, where the current app answers a refusal with another code than the platform |
| `legacyId(uuid)` | `compat-ids.ts` | A platform UUID as the screens' 24-hex id: its first 24 hex characters |
| `platformId(tx, table, id, 'MR not found')`, `platformIds(…)` | `compat-ids.ts` | An id the screens send (24-hex legacy id, or a UUID) as the row's UUID, by a primary-key range query in the caller's transaction; the current app's 404 when there is none |
| `withMongoId`, `mongoIds` | `compat-shapes.ts` | `_id` next to `id`, and every UUID-valued field (`supplierId`, `createdBy`, nested lines …) as its legacy id (one level / deep) |
| `renamed(row, { from: 'to' })` | `compat-shapes.ts` | Platform field names to the current app's |
| `oldPage(page, mapRow)` | `compat-shapes.ts` | The list shape `data: { data: [...], pagination: { total, page, limit, totalPages, hasNextPage, hasPrevPage } }` |
| `collectPages(query, fetchPage)` | `compat-shapes.ts` | Lists asked with `limit` above the platform's 200 (the screens ask 500 … 20000): read in pages of 200 |
| `oldListQuery(query)`, `conditionsOn(filter, field)` | `compat-shapes.ts` | The list screens' query (`sort, search, searchFields, status, page, limit`, and the MongoDB-style `filter` JSON) read, never run |
| `oldWord(set, v)`, `oldCode(set, v)` | `compat-shapes.ts` | Statuses in the current app's words ("Sent to Vendor") or stored codes (`sent_to_vendor`), from `common/display-words.ts` (add missing words there, not in compat) |
| `toCurrentKeys`, `toPlatformRights` | `rights-map.ts` | Rights in the current app's keys and back |
| `OldUserService.build(ctx, userId)` | `auth/old-user.service.ts` | A user document as the current app's (roles populated, `permissions` in its keys) |

Rules (src/compat/compat.module.ts): a compat controller only calls the platform's services, in
`DbService.inContext` / `forTenant` (no business rule, no table of its own); every route has exactly one of `@Public`,
`@RequirePermission`, `@SignedIn`, `@RightInService`, the same right as the platform route it calls
(`test/unit/route-rights.test.ts` lists the public and signed-in compat routes one by one); answers keep the current
app's field names, `_id`, list shape and status values.

Errors (compat-http.ts): `{ status: false, message, errorCode }`; a platform refusal 422 is answered 400 (the current app
answers its refusals 400); a missing right is 403 "You do not have permission for this action" (the platform's words
kept in `detail`); 401 / 404 / 409 as they are; anything else 500 "Internal Server Error". Creates answer 201 where the
current app's do (`ApiResponse.created`): Nest's default for `@Post`, so put `@HttpCode(200)` on the POSTs the current
app answers with 200 (actions, login …).

Things every phase meets:

- **List queries.** The list screens send `?sort=-updatedAt&search=&searchFields=&status=&page=&limit=&filter=` with a
  MongoDB-style `filter` (`{"$and":[{"poStatus":{"$in":[...]}}, ...]}`): map the conditions to the platform list's own
  filters (`conditionsOn`), never run them.
- **Big limits.** MasterDataContext loads 19 master lists on every page (`/product?limit=15000`,
  `/ink-and-chemical?limit=20000` …): `collectPages`. Until a master is mapped its preload answers 404, which the
  screens ignore silently (only the browser's "Failed to load resource" line).
- **Dropdowns.** `hooks/useDropdownData.jsx` rewrites `/supplier`, `/client`, `/user` … to `<path>/dropdown` when only
  status / limit are asked.
- **Delete vs cancel.** Inventory and manufacturing lists send `DELETE <list>/:id?reason=`; the other lists send
  `PUT <list>/:id { status: 3, editReasons, cancelReason }`.
- **Public pages.** The screens' public base is `VITE_SERVER_URL` without `/admin`: `/compat/api/public/...` here
  (the artwork approval page). The supplier pages are the platform's own `/api/public/...` (links it builds itself).
- **Ids** (lead decision 2026-10-31). The screens and their browser tests keep 24-hex MongoDB-style ids (they test
  them with `/^[0-9a-f]{24}$/` in many places, listed below): every id the compat layer answers is the record's
  **legacy id**, the first 24 hex characters of its platform UUID without dashes (`legacyId`; `withMongoId` /
  `mongoIds` turn `_id`, `id` and every UUID-valued field into it, nested ones too), and every id it is sent goes
  through `platformId(tx, table, id)`: `id between <legacy>00000000 and <legacy>ffffffff` on the primary key (its
  index, no new column, fine in read-only transactions), the current app's 404 when not found (409 in the negligible
  case of two rows). The data move gives each moved row the UUID `<MongoDB _id>00000000`, so the current app's ids and
  the links in old emails resolve unchanged; new rows keep `gen_random_uuid()`. The control server of the browser
  tests answers and takes legacy ids too.

## Rights: the platform's and the current app's keys

`src/compat/rights-map.ts`. The screens build menus and route guards from `permissions` of `GET /auth/currentUser` in
the current app's keys; the Super Admin role holds every key (and the screens know it by its name). Same names in
both apps need no entry. The ones that differ:

| Platform right | Current app keys | Broadens | Why |
|---|---|---|---|
| `settings_read` | `inventorySettings_read` |  | reading settings (data-move rule 2026-10-31) |
| `settings_manage` | `inventorySettings_update` |  | changing settings |
| `org_manage` | `inventoryLocation_read`, `inventoryLocation_create`, `inventoryLocation_update`, `inventoryLocation_delete` | yes | storage locations are organisation levels (also companies and plants) |
| `user_update` | `user_update`, `user_delete` | yes | a user is deactivated, never deleted (user_update) |
| `role_read` | `role_read`, `permission_read` |  | the rights list is read with role_read (GET /admin/permissions) |
| `role_update` | `role_update`, `role_delete` | yes | a role is deactivated, never deleted |
| `department_update` | `department_update`, `department_delete` | yes | deactivated, never deleted |
| `designation_update` | `designation_update`, `designation_delete` | yes | deactivated, never deleted |
| `deletelogs_read` | `deletelogs_read`, `deleteLogs_read` |  | the Audit Logs screen (both spellings of the current app) |
| `item_read` | `paper_read`, `inkAndChemical_read` | yes | one item master (paper, ink & chemical, films, packing, other) |
| `item_create` | `paper_create`, `inkAndChemical_create` | yes | one item master |
| `item_update` | `paper_update`, `paper_delete`, `inkAndChemical_update`, `inkAndChemical_delete` | yes | one item master; deactivated with _update |
| `supplier_update` | `supplier_update`, `supplier_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `supplier_read` | `vendor_read` |  | vendors are tooling suppliers (one supplier master; S2) |
| `supplier_create` | `vendor_create` |  | vendors are tooling suppliers (S2) |
| `supplier_update` | `vendor_update`, `vendor_delete` | yes | vendors are tooling suppliers; deactivated with _update (S2) |
| `paperType_update` | `paperType_update`, `paperType_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `category_update` | `category_update`, `category_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `orderMode_update` | `orderMode_update`, `orderMode_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `client_update` | `client_update`, `client_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `product_update` | `product_update`, `product_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `machine_update` | `machine_update`, `machine_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `coating_update` | `coating_update`, `coating_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `lamination_update` | `lamination_update`, `lamination_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `binding_update` | `binding_update`, `binding_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `pesting_update` | `pesting_update`, `pesting_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `offsetDie_update` | `offsetDie_update`, `offsetDie_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `embossBlock_update` | `embossBlock_update`, `embossBlock_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `foilsBlock_update` | `foilsBlock_update`, `foilsBlock_delete` | yes | deactivated with _update (docs/masters-compat.md) |
| `orderreceivedreport_read` | `orderreceivedreport_read`, `orderReceived_read` |  | both spellings of the current app |
| `orderreceivedreport_create` | `orderreceivedreport_create`, `orderReceived_create` |  | both spellings of the current app |
| `orderreceivedreport_update` | `orderreceivedreport_update`, `orderReceived_update` |  | both spellings of the current app |
| `orderreceivedreport_delete` | `orderreceivedreport_delete`, `orderReceived_delete` |  | both spellings of the current app |
| `stock_read` | `inventoryStock_read`, `materialIssue_read`, `stockTransfer_read` | yes | stock, the ledger, issues and transfers are read as stock |
| `stock_post` | `inventoryStock_adjust`, `materialIssue_create`, `materialIssue_update`, `materialIssue_issue`, `materialIssue_cancel`, `stockTransfer_create`, `stockTransfer_update`, `stockTransfer_post`, `stockTransfer_delete` | yes | issues, returns from production, transfers and scrap are stock postings |
| `stock_update` | `inventoryStock_update` |  | reorder levels |
| `materialRequisition_update` | `materialRequisition_update`, `materialRequisition_cancel`, `materialRequisition_delete` | yes | edit, submit, cancel and close MRs |
| `materialRequisition_approve_own` | `materialRequisition_approveOwn` |  | own-work right |
| `rfq_read` | `vendorRFQ_read` |  | RFQs |
| `rfq_create` | `vendorRFQ_create`, `vendorRFQ_cancel`, `vendorRFQ_delete` | yes | making and cancelling RFQs |
| `rfq_send` | `vendorRFQ_update` |  | send, remind, deadline, suppliers (the current app's vendorRFQ_update) |
| `rfq_quote` | `vendorRFQ_update` |  | recording quotes (the current app's vendorRFQ_update) |
| `quotationReview_approve_own` | `quotationReview_approveOwn` |  | own-work right |
| `purchaseOrder_update` | `purchaseOrder_update`, `purchaseOrder_cancel`, `purchaseOrder_delete`, `purchaseOrder_approve` | yes | edit, hold and cancel POs; no PO approval on the platform, so the current app's purchaseOrder_approve (its PO page's Close short and Hold) is this right (S5c) |
| `grn_create` | `grn_create`, `grn_update` | yes | GRNs and gate entries: make, send to QC, cancel |
| `grn_qc_own` | `grn_qcOwn` |  | own-work right |
| `stockAdjustment_update` | `stockAdjustment_update`, `stockAdjustment_delete` | yes | edit, submit, cancel |
| `stockAdjustment_approve_own` | `stockAdjustment_approveOwn` |  | own-work right |
| `notification_read_all` | `notification_readAll` |  | everyone's notifications and the ones addressed to no one (owner 2026-11-30; was the Super Admin's) |
| `inventoryAudit_update` | `inventoryAudit_update`, `inventoryAudit_delete` | yes | stock counts: count, submit, cancel |
| `dashboard_read` | `dashboard_read`, `inventoryDashboard_read` | yes | the inventory dashboard is the dashboard's inventory figures (lead decision 2026-10-31) |
| `salesOrderBooking_read` | `salesOrderBooking_read`, `salesOrderBookingReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `artWork_read` | `artWork_read`, `artWorkReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `jobSheetPreparation_read` | `jobSheetPreparation_read`, `jobSheetPreparationReport_read`, `jobSheetReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `jobcardgenerate_read` | `jobcardgenerate_read`, `jobcardgeneratereport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `foils_read` | `foils_read`, `foilsReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `emboss_read` | `emboss_read`, `embossReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `dieDrawing_read` | `dieDrawing_read`, `dieDrawingReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `printingPlate_read` | `printingPlate_read`, `printingPlateReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |
| `coatingPlate_read` | `coatingPlate_read`, `coatingPlateReport_read` | yes | the report is the document's own list: its read right (lead decision 2026-10-31) |

Current keys with no platform right (dropped when read in, never answered):

| Current key | Why |
|---|---|
| `vendorRFQ_approve` | the RFQ's own select / generate PO: the quotation review chooses (quotationReview_approve) |
| `grn_post` | QC posts the accepted goods at once: no separate Post to stock |
| `debitNote_create` | no manual debit notes (owner rule) |
| `debitNote_update` | a debit note is settled (debitNote_settle); no send / accept / dispute |
| `salesOrderBooking_create` | an SOB is made when its order is completed |
| `materialRequisition_substitute_signoff` | no substitutes on the platform yet |
| `notification_read` | anyone signed in reads their notifications: every user holds this key on the screens (`SIGNED_IN_KEYS`, lead decision 2026-10-31) |
| `impersonationLog_read` | question: impersonations are in the user's change log (audit_read) |

Other current keys the screens or the current backend check that have no platform right, so a role that has only
them opens nothing on the platform (each to be paired, or left out, by the phase that maps its screen; for the owner
where it is a decision): the report pages' own keys (`orderReceivedReport_*`, `salesOrderBookingReport_*`,
`artWorkReport_*`, `jobSheetPreparationReport_*` / `jobSheetReport_read`, `jobcardgeneratereport_read`,
`printingPlateReport_*`, `coatingPlateReport_*`, `dieDrawingReport_*`, `foilsReport_*`, `embossReport_*`,
`pendingQtyReport_*`: the platform reads these reports with the documents' own read rights), `vendor_*` (the Vendor
master), `jobWork_*` / `jobWorkInward_*` / `jobWorkOutward_*`, `supplierTerms_*`, `jobcardgenerate_stock_*`,
`processApproval_*` and `jobCard_*` (the screens' older spellings), `permission_create` / `_update` / `_delete` (the
platform's rights list is fixed in code), `deleteLogs_create` / `_update` / `_delete`, `whatsapp_read`.

"Broadens" marks a current key whose platform right also allows more: reading the current roles in (the data move, the
browser-test server's `/create-user`) gives that more. For the owner to confirm before the data move.

## Browser tests on the platform

`PW_API_PORT=4614 npx playwright test <spec>` (from `frontend/`; the platform is its only target) starts
`backend/scripts/e2e-platform-server.mjs` (in place of the current app's `main:backend/scripts/e2e-server.js`): the platform built and started in
test mode on a throwaway local PostgreSQL database (`e2e_platform_<pid>_<time>_test`, dropped when it stops; ones left by
a killed run are dropped at the next start), the screens on `VITE_SERVER_URL=http://localhost:4614/compat/admin`. The
tests' own API clients (`frontend/e2e/fixtures.js` `api`, `journey/support.js` `team.api`) call `/admin/...` with the
current app's paths: on this server `/admin/...` is answered by `/compat/admin/...` (`E2E_ADMIN_ALIAS=false` turns it off).

Control server (E2E_PORT + 1), the current app's endpoints:

| Endpoint | Status | What |
|---|---|---|
| GET `/session` | built | { token, user, approver: { id, name, token }, supplier, bin, org } |
| POST `/reset` | built | empties the database and seeds again |
| POST `/create-user` | built | { name, permissions (current keys) } → { id, name, token, permissions }: a role of its own with the rights read in through rights-map.ts |
| POST `/grant` | built | { userId, permissions, remove? } → { permissions }: rights added to (or taken off) the user's roles |
| POST `/set-password` | platform only | { userId, password, temporary? } → { ok } |
| POST `/seed-stock` | built (S2) | opening stock in the bin through the ledger (an opening posting; the item made in the item master when missing) → { id: the stock row (lot) id } (scripts/e2e-s2/stock.mjs) |
| POST `/seed-item-stock` | built (S2) | opening stock of a master item (its legacy id) → { id } |
| POST `/seed-bin` | built (S2) | another storage location at the session's plant (locationType warehouse / receiving → store, quarantine, production, scrap, in_transit → transit; named `Test Store - A - <n>`) → { id, name } |
| POST `/set-setting` | built (S2, S5b) | the platform setting of the same meaning (stock_aging_retest_days → reports.stock_aging_retest_days; S5b: over_receipt_tolerance_percent → receiving.over_receipt_percent, require_batch_number → receiving.batch_required) → { key, value, platformKey }; adjustment_approval_threshold → an approval rule for stock adjustments with no steps up to that value (the one before switched off) → { key, value, approvalRule }; qc_allow_receiver, qr_allow_self_review, mr_allow_self_approval, adjustment_allow_self_approval → { ignored: true, why } (owner rule 2026-10-25: own-work is a role right, never a global switch); any other key → { ignored: true, key } |
| POST `/age-po` | built (S2) | { poId, days } → a PO's expected delivery date moved `days` into the past (scripts/e2e-s2/po.mjs) |
| POST `/seed-list-docs` | not built (S5b) | 501. It stores documents as they are, in any status and with no lines. The statuses it asks for do not all exist after S5b: a purchase return `disputed` (raised on the supplier's return page, not built) or `cancelled` (a return is reviewed, never cancelled), a debit note `draft` / `partially_settled` (no manual debit notes; settled once, for its whole amount). And no platform service makes a document without its lines (writing rows directly would bypass the services' rules) |
| POST `/seed-job-sheet` | built | a complete Job Sheet through the order flow ({ sheets }: its paper sheets; { dieCut }) (scripts/e2e-seed-orders.mjs). `/seed-job-card`, `/seed-floor-job`, `/job-card-stage`, `/job-in-process` and `/make-outside` were removed with manufacturing after the Job Sheet (2026-12-24): the tests that used them are skipped until the rebuilt production step |
| POST `/seed-order-masters` | built | the masters a sales order needs, its lamination and pesting, CMYK inks as production.process_inks (scripts/e2e-seed-orders.mjs) |

The seed, as the current one: a Super Admin "E2E Admin" (`e2e`) and a second Super Admin "E2E Approver" (`approver`),
the supplier "Shree Paper Mart", the store bin "Main Store", in the tenant `test` (company TEST, plant MAIN); only the
owner's email addresses. The current seed's `po_approval_threshold` setting has no platform counterpart.

S2 adds to every seed (scripts/e2e-s2/seed.mjs, `afterSeed`): a storage location "Quarantine" (kind quarantine), the
departments the MR form offers without a Department master (Pre-Press, Printing, Post-Press, Packing, Production,
Store, Other) and supplier codes PARS{####}.

S2 browser results on the platform (2026-10-31): journey 13 of 68, the other inventory specs 43 of 176. What keeps the
rest from passing is mostly not the compat layer:
- direct POs (`POST /inventory/purchase-order`, journey `sentPo`): not on the platform (a PO comes from a quotation
  review or an earlier quote) — about 90 tests set up with one
- the specs' GSTINs (`24AAACA1234A1Z5`, `27AAACB1234B1Z5`, `24AAACO1234O1Z5`) fail the platform's check character
  (valid: …1ZQ, …1ZH, …1ZJ) — the happy path and 9-forward-back
- `/seed-job-card` (S3) — every Job Card MR test (removed 2026-12-24 with the Job Card)
- not on the platform: gate entries, stock transfers, material issues, MR send-back / undo-send / amend / reopen /
  resubmitting a rejected line / changing a decision taken, PO revise / amend / short close, RFQ release (drop-award,
  reaward), a separate GRN post and reset QC, debit-note send / accept / dispute, an adjustment approved by itself
  below a value, recording a quote already expired, an expected delivery set on a PO made from a review
- other phases' routes the pages load (`/category`, `/paper-type`, `/department/dropdown` …: 404 until S3 / S4) and
  the platform's rights on master pickers (`/paper/dropdown`, `/ink-and-chemical/dropdown` need item_read; the current
  app opened them to anyone signed in): the break specs count those refusals

Also mapped, not called by the screens: `POST /auth/refresh` (the platform's token refresh; the current app has none and
its screens never refresh: a 401 sends them to sign in) and `POST /user/:id/reset-password` (the current app has the
route; the browser tests give a user a temporary password with it on both backends).

### S1's browser tests

The current suite has no browser test of signing in, out, the first login or the session (its specs store a token).
They are in `backend/e2e-compat/auth-navigation.spec.mjs`:

```bash
cd frontend
PW_TEST_DIR=../backend/e2e-compat PW_API_PORT=4614 npx playwright test
```

Sign-in (a wrong password refused on the form, the right one opens the app), first login (temporary password →
new one → sign in with it), sign-out (from the user panel; the platform also ends the token: the current app's logout
only forgets it in the browser, the intended change), the session (ended by an administrator's password reset, or a
broken token: back to sign-in, no white screen), the sidebar (Super Admin: every section; a requester and an approver:
only their pages) and the route guards (the 403 page outside the role, the pages inside open, the home page by the
rights). Of the existing specs, `break/05-roles.spec.js` "Create forms outside the role" passes on both;
`smoke.spec.js` (sidebar) passes its sidebar checks on the platform but fails its no-console-error check on the PO list's
and the masters' routes (S2); `break/05-roles.spec.js` "Pages outside the role", `journey/08-roles.spec.js` "Screens
follow the rights" and `break/08-network-and-input.spec.js` "session expired …" make their documents through S2 routes
first (`POST /supplier`, `/inventory/material-requisition`).

Worktrees whose `node_modules` is a link to another folder: Vite refuses the Poppins font files (403 "Failed to load
resource" in the console), which fails `smoke.spec.js`'s console check on the current app too. Not a compat matter.


## IDs: where the screens and their tests expect a 24-hex MongoDB id

Found in `frontend/` (2026-10-31; `grep` for `{24}`, `ObjectId`, `isMongoId`, `OBJECT_ID` and the like). None needs
a change: the compat layer answers 24-hex legacy ids (above). They are why: with UUIDs these places would drop or hide
ids, so every compat answer must give legacy ids (`mongoIds`), never a raw UUID.

What the screens do with a value that looks like a MongoDB id:

| File (`frontend/src/…`) | Lines | What it does |
|---|---|---|
| `modules/order/pages/OrderReceived/OrderReceivedForm.jsx` | 1454, 1457, 1469, 1471–1474, 2106, 2107, 2116 | **Drops** `paperType`, `orderMode`, `client`, `category`, `product` from the saved order unless 24-hex; reads ids by the same test |
| `modules/master/pages/Vendor/VendorUpdateForm.jsx` | 562 | **Drops** `machineId` from the save unless 24-hex |
| `modules/process_approval/pages/EmbossUpdateForm.jsx` | 78, 84, 92, 95, 164–176, 303–315, 662–668, 817–821, 1790, 1793, 1803, 1807, 1916, 1969, 1987, 2145 | Job Card number vs id; designer / vendor names vs ids; **sends the vendor id only when 24-hex** (1987, 2145) |
| `modules/process_approval/pages/FoilsUpdateForm.jsx` | 75, 81, 89, 92, 142–154, 304–316, 649–655, 759–763, 1677, 1729, 1749, 1907 | The same as Emboss (**vendor id sent only when 24-hex**: 1749, 1907) |
| `modules/process_approval/pages/Foils.jsx`, `Emboss.jsx` | 177, 183, 191, 194, 606/626, 607/627, 619/639, 622/642 | Job Card number vs id in the lists |
| `modules/process_approval/pages/JobCardGenerateForm.jsx` | 227, 232, 236, 774, 792, 807, 1831, 1835, 4769 | Names vs ids (inks, materials): an id not found among the masters shows nothing |
| `modules/process_approval/pages/PrintingPlateUpdateForm.jsx` | 301, 316 | Ink name vs id |
| `modules/process_approval/pages/DieDrawingUpdateForm.jsx` | 146 | Strips a `<24-hex>_<n>_` prefix from stored file names (the current app's file naming) |
| `modules/process_approval/components/JobCardPrintView.jsx` | 207, 211, 236, 352, 358, 363 | Ink / name ids printed as nothing |
| `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx` | 92, 97, 101, 692, 716, 736, 2010, 2011 | Names vs ids (materials) |
| `modules/inventory/pages/MaterialRequisitionForm.jsx` | 85, 669, 683 | The department: 24-hex → `department` id, else the old `requestingDepartment` text; **an item is linked (`item`, `itemModel`) only when 24-hex** |
| `modules/inventory/pages/MaterialRequisitionDoc.jsx` | 47, 216 | The department, as the form |
| `modules/inventory/components/mr/mrForm.js` | 34, 195 | An item reference vs a typed name |
| `modules/inventory/components/reorder/projectedQuery.js` | 10, 59, 62 | Projected stock asked by item id only when 24-hex, else by name |
| `modules/inventory/utils/stepView.js` | 236, 241 | A user given as a bare id shows as nothing |
| `modules/master/pages/Product/ProductUpdateForm.jsx` | 250 | Category id vs name for the code preview |
| `modules/audit/pages/AuditLogs/AuditLogs.jsx` | 1197, 1251, 1534 | Change values that are ids resolved or hidden |
| `modules/reports/pages/CancelledRecords.jsx` | 151, 157, 165, 168, 186, 187 | Job Card number vs id |
| `modules/reports/pages/PrintingPlatereport.jsx`, `CoatingPlatereport.jsx`, `Foilsreport.jsx`, `Embossreport.jsx`, `ProductDetailReport.jsx` | 86–93; 40; 98–115; 98–115; 363 | Names vs ids in the report rows |
| `Admin/components/ArtworkSelectionModal.jsx` | 109, 590, 613 | Names vs ids |
| `Admin/components/topbar/Breadcumb.jsx` | 86, 108, 118, 198, 220 | A 24-hex URL segment is a document id: not a crumb of its own, not clickable, the title from the document |
| `shared/components/forms/CreatedInfoFields.jsx` | 14, 18 | `createdBy` as an id vs a name |
| `utils/dataUtils.js` | 145, 164 | Name fallback skips raw ids |

The browser tests (`frontend/e2e`) wait for document URLs and match API paths with `[0-9a-f]{24}` (30 files):
`fixtures.js` 76 (the PO send path); `adjustment.spec.js` 28; `aggr-mr-to-grn-journey.spec.js` 226, 369, 383, 469;
`backward.spec.js` 45; `break/01-deeplinks.spec.js` 114; `break/02-double-clicks.spec.js` 139, 158, 218, 262, 307;
`break/03-stale-tabs.spec.js` 168, 198; `break/04-forms.spec.js` 83, 94; `break/08-network-and-input.spec.js` 45, 50,
88, 94, 134; `create-forms.spec.js` 36, 87; `erp-gaps.spec.js` 104, 178; `gate-entry.spec.js` 44; `issue.spec.js` 54;
`journey/00-happy-path.spec.js` 65, 158, 282, 299, 373; `journey/01-mr.spec.js` 93, 283; `journey/03-rfq.spec.js` 254;
`journey/04-po.spec.js` 232; `journey/05-gate-entry.spec.js` 116; `journey/06-grn.spec.js` 70, 132, 173;
`journey/09-forward-back.spec.js` 176, 229, 298, 350; `journey/10-quotation-review.spec.js` 155, 322;
`low-stock-reorder.spec.js` 73, 74; `order-increase.spec.js` 87, 115, 140; `perf/perf.spec.js` 147;
`procure-to-stock.spec.js` 51; `rfq-per-type.spec.js` 68, 72; `rfq.spec.js` 133, 150, 250; `supplier-links.spec.js` 97.

## S3 notes: orders and production (src/compat/orders)

One sub-module, `CompatOrdersModule`, one controller list per area (masters, sales, artwork, production, process steps,
dispatch); shared access helpers in `orders-shared.ts` (a document id checked for its type, the platform controller's
plant check, the plant of a new document, the screens' paging). Tests: `test/compat-orders.test.ts`; browser:
`backend/e2e-compat/orders-screens.spec.mjs` (both targets).

- **Extra routes the browser tests' API clients call** (not in the screens' list): `PATCH` on `/order-received/:id`,
  `/sales-order-booking/:id`, `/art-work/:id`, `/job-sheet-preparation/:id` (the same edit as `PUT`),
  `GET /sales-order-booking/by-order/:orderReceivedId`, `GET /art-work/by-sob/:sobId`.
- **The plant of a new document**: the current app has none. The plant sent (`plantId`), else the first active plant
  (company code, plant code) where the user holds the create right. A tenant with several plants takes the screens'
  new orders and Job Sheets at that plant until the screens choose one.
- **Status 3 / revoke**: a list's Cancel (`PUT {status:3, cancelReason}`) is the platform's cancel (the `_delete` right);
  the Cancelled Records' Restore (`{status:1, isRevoked:true}`, the same right) is the platform's way back: a Job Card's
  revoke, a process step's reinstate, and (lead decision 2026-11-01, SAP: the rejection reason removed) the restore of
  an order, SOB, ArtWork or Job Sheet (POST /admin/<list>/:id/restore): back to the status it had (an ArtWork waiting
  for the client comes back pending), only while its parent is not cancelled and it has no open twin (an order's
  other SOB, an SOB's other ArtWork; a sheet's production still pending), its change document saying "Restored from
  Cancelled Records"; what was made after the cancel stays as it is. A master's Cancel deactivates it, with its reason
  or "Deactivated on the screens" (the screens send none); a master list's Active tab (no status, all, 1) shows its
  active rows only, its Deleted tab (deleted, 0, 3) the inactive ones, as the current app and S4's lists
  (platformListStatus); the dropdowns keep the current getDropdown's (active; status=all both).
- **Job Card stock check**: verify-stock (the user's status) and auto-verify-stock (worked out) are kept with the
  material figures of that moment, who and when (job_card_stock_checks, migrations 0059/0060); the card answers the
  latest status as jobCardStatus; the full details show `stock.atCheck` ("At the stock check (date)") and `stock.now`.
- **ArtWork approved without the client** (`artWorkStatus: complete | approved` or `markAsFinalRevision`, no link to
  send): the platform's approve-internal, which needs the NVZ and the final design (image, Drive links or pages); the
  current app sets the status alone. `frontend/e2e/order-increase.spec.js` sends neither, so it stops there on the
  platform (it also needs S2's MR / RFQ / PO routes after the Job Card).
- **The client's approval link**: the platform sends `/public/art-work/approval/<the ArtWork's 24-hex id>?company=<code>&token=<secret>`,
  the screens' own page (ArtWorkApprovalPage), which asks `/compat/api/public/art-work/approval/:id?company=&token=`;
  the device cookie's path is `/compat/api/public/art-work`.
- **Job Sheet body**: the paper by `paperItemId` or by its words (quality, GSM, mill, `jobPaperSize`); rows from
  `artWorkDetails` (each row's ArtWork: `artWorkId`, else the `artWork` list's at its place); the paper cut 1 when not
  sent; `jobCardNo` (the current form's typed number) is not kept: the platform numbers sheets and cards.
- **SOB create** (`POST /sales-order-booking`): an SOB is made when its order is completed, so the create names its
  order (`orderReceivedId`) and completes it, then saves the process sent.
- **The Job Sheet form's artwork picker** (`GET /art-work/batches-for-job-sheet`): the ArtWorks not cancelled with something
  still to plan, the Pending Qty report's figures per order or batch (PendingQtyService.stillToPlanByLine).

## Phase S4 (users admin, audit logs, dashboard, reports): how the current screens' words are read

- **Lists' status.** The Active tab (`status` none / `all`) is the platform's active rows, the Deleted tab (`deleted`) and
  Cancelled Records its inactive ones: the screens make a row inactive only with the list's Cancel (`{ status: 3 }`),
  and the platform has one inactive state, so a cancelled user, role, department or designation leaves the list as now.
  The dropdowns keep the current meaning (none: active, `all`: both).
- **Edits.** The forms send the whole record back: only what changed is saved. Rights are edited in the current keys
  and read back without loss (only a key taken off takes its platform rights, only a key added gives its own:
  `rightsAfterEdit`); roles and a user's own rights need `access_manage` (the platform's routes for them); the screens
  give tenant-wide roles (one for a company or plant stays as it is).
- **The rights list** (`/permission`) is the platform's catalogue in the current keys, read only (ids made from the keys).
- **Designers** on the pickers (`/user/dropdown`) are the users given `artWork_update` (owner decision 2026-10-31), marked
  with the role name the screens look for (`roles: [{ roleName: 'Designer' }]`).
- **Rights.** Every route has the platform route's right (the current app's audit, dashboard and report routes had
  none, or a role's name); the department / designation dropdowns need their read right (the current app: anyone
  signed in).
- **Pincode lookup**: the current app's "not found" (the platform makes no outside calls); **duplicate check**: the
  users admin's collections only, with their read right.
- No control endpoint of its own: the browser spec makes its records through the current app's API.

# Routes the screens call

## Auth & users / roles / permissions

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| not yet (S4) | POST | `/auth/check-password` | `Admin/components/PasswordFields.jsx:39` | svc authService.checkPassword; the Profile page's password fields only. The screen reads `response.data.isSame` while the current app answers `isSame` at the top: it never warns today (a TypeError, caught and logged). Needs a PasswordsService method (is this the current password?) with the lock-out: not built in S1; **left as it is**: the screen never warns today (it reads `data.isSame`), so its 404 here changes nothing; a check needs a PasswordsService method with the lock-out |
| mapped (S1) | GET | `/auth/currentUser` | `Admin/App.jsx:58`, `modules/auth/pages/Profile.jsx:43` | svc authService.getCurrentUser; camelCase `/auth/currentUser`; the dead constant ENDPOINTS.AUTH.CURRENT_USER and dead hook useAuth use `/auth/current-user` |
| mapped (S1) | POST | `/auth/first-time-change-password` | `modules/auth/pages/Signin.jsx:290` | svc authService.firstTimeChangePassword |
| mapped (S1) | POST | `/auth/forgot-password` | `modules/auth/pages/ForgotPassword.jsx:94` | svc authService.forgotPassword |
| mapped (S1) | POST | `/auth/impersonate/:userId` | `modules/auth/pages/User/DirectLoginButton.jsx:54` | svc authService.impersonate; token swap handled in UserContext.startImpersonation |
| mapped (S1) | POST | `/auth/login` | `modules/auth/pages/Signin.jsx:190` | svc authService.login; body {userName,password,latitude,longitude,accuracy}; tokens at response root |
| mapped (S1) | POST | `/auth/logout` | `Admin/components/topbar/Breadcumb.jsx:203`, `Admin/components/topbar/Breadcumb.jsx:578` | svc authService.logout |
| mapped (S1) | POST | `/auth/reset-password` | `modules/auth/pages/ResetPassword.jsx:125` | svc authService.resetPassword |
| mapped (S4) | GET | `/permission` | `modules/auth/pages/Permission/Permission.jsx:54` | Permission list (`/permission/`, trailing slash); also CancelledRecords list |
| mapped (S4) | POST | `/permission` | `modules/auth/pages/Permission/PermissionUpdateForm.jsx:144` | svc roleService.createPermission |
| mapped (S4) | GET | `/permission/:id` | `modules/auth/pages/Permission/PermissionUpdateForm.jsx:71` | svc roleService.getPermissionById |
| mapped (S4) | PUT | `/permission/:id` | `modules/auth/pages/Permission/Permission.jsx:57`, `modules/auth/pages/Permission/PermissionUpdateForm.jsx:145` | list Cancel PUT {status:3,…}; CancelledRecords revoke; svc roleService.updatePermission |
| mapped (S4) | GET | `/permission/all` | `Admin/components/ManagePermissions.jsx:143` | svc roleService.getAllPermissionsUnpaginated |
| mapped (S4) | GET | `/role` | `modules/auth/pages/Role/Role.jsx:58`, `modules/auth/pages/User/UserUpdateForm.jsx:42` | Role list (`/role/`, trailing slash); dropdowns ?status=1&limit=500 / ?limit=500 (RoleUpdateForm.jsx:42) / ?status=all&limit=500 (User.jsx:27); /role is NOT in the /dropdown rewrite map |
| mapped (S4) | POST | `/role` | `modules/auth/pages/Role/RoleUpdateForm.jsx:100` | svc roleService.create |
| mapped (S4) | GET | `/role/:id` | `modules/auth/pages/Role/RoleUpdateForm.jsx:57` | svc roleService.getById |
| mapped (S4) | PUT | `/role/:id` | `modules/auth/pages/Role/Role.jsx:61`, `modules/auth/pages/Role/RoleUpdateForm.jsx:103` | list Cancel PUT {status:3,…}; CancelledRecords revoke PUT {status:1,isRevoked:true}; svc roleService.update |
| mapped (S5c) | GET | `/user` | `modules/auth/pages/User/User.jsx:86`, `modules/master/pages/Machine/MachineUpdateForm.jsx:81` | User list (`/user/?join=roles`, trailing slash); AuditLogs user filter ?status=1&limit=1000&select=_id,name,userName,email; also JobCardGenerateForm.jsx:2565 (?status=1&limit=500), PendingQtyreport.jsx:204, MasterDataContext.jsx:42 (?status=1&limit=500, not rewritten to /dropdown); svc userService.getAll; default ?limit=1000&join=roles; S5c: user_read or user_pick (every role): with user_pick only, the active users' names (_id, name, userName, status, the Designer mark), paged; the inactive ones (status deleted / 0) 403 |
| mapped (S4) | POST | `/user` | `modules/auth/pages/User/UserUpdateForm.jsx:179` | svc userService.create |
| mapped (S4) | GET | `/user/:id` | `modules/auth/pages/User/UserUpdateForm.jsx:97` | svc userService.getById |
| mapped (S4) | PUT | `/user/:id` | `modules/auth/pages/User/User.jsx:89`, `modules/auth/pages/Profile.jsx:87` | list Cancel = PUT {status:3, editReasons, cancelReason} (admins); CancelledRecords.jsx:1444 revoke = PUT {status:1,isRevoked:true}; svc userService.update |
| mapped (S5c) | GET | `/user/dropdown` | `modules/process_approval/pages/EmbossUpdateForm.jsx:1320`, `modules/inventory/pages/PurchaseOrderForm.jsx:113` | useMultipleDropdowns; also /user {status,limit} rewritten here by useDropdownData (MaterialIssueForm.jsx:176); also Foils.jsx:256, FoilsUpdateForm.jsx:1159, CoatingPlateUpdateForm.jsx:77, DieDrawingUpdateForm.jsx:204, PrintingPlateUpdateForm.jsx:86, ArtWorkUpdateForm.jsx:157, usePoEditor.js:159; S5c: user_pick or user_read |

## Dashboard

The dashboard also reads module list endpoints for counts (`/order-received`, `/sales-order-booking`, `/art-work`, `/job-sheet-preparation`, `/job-card-generate`, `/foils`, `/emboss`, `/die-drawing`, `/printing-plate`, `/coating-plate` with `?status=1&limit=1|100|5000`): those rows are in the Sales group. The product-progress widget uses `/report-product-progress/list` (Reports group). The inventory dashboard is in the Inventory group.
| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S4) | GET | `/dashboard/chart-stats` | `modules/dashboard/pages/Dashboard.jsx:271` | callApi |
| mapped (S4) | GET | `/dashboard/process-approval-stats` | `modules/dashboard/pages/Dashboard.jsx:298` | callApi; falls back to /foils,/emboss,/die-drawing,/printing-plate,/coating-plate ?status=1&limit=5000 |
| mapped (S4) | GET | `/dashboard/summary-counts` | `modules/dashboard/pages/Dashboard.jsx:151` | callApi; falls back to list counts (see Sales rows) when it fails |

## Notifications

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S1) | GET | `/notification` | `Admin/context/NotificationContext.jsx:20`, `modules/notifications/pages/Notifications.jsx:488` | raw fetch() + Bearer; ?unreadOnly=true (bell), ?userFilter=&bypassCache=true (page) |
| mapped (S1) | PATCH | `/notification/:id/read` | `Admin/context/NotificationContext.jsx:42` | raw fetch() |
| mapped (S1) | PATCH | `/notification/read-all` | `Admin/context/NotificationContext.jsx:62` | raw fetch() |

## Masters

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S3) | GET | `/binding` | `Admin/context/MasterDataContext.jsx:49` | ?status=1&limit=500 (MasterDataContext, no /dropdown rewrite) |
| mapped (S3) | POST | `/binding` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2487` | svc bindingService.create |
| mapped (S3) | GET | `/binding/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:180` | rewrite of /binding ?status=all |
| mapped (S3) | GET | `/category` | `modules/master/pages/Category/Category.jsx:76`, `modules/master/pages/Product/ProductUpdateForm.jsx:79` | list; many direct fetches ?status=1&limit=500 (SalesOrderBooking.jsx:65, JobCardGenerate.jsx:132, JobSheetPreparation.jsx:453, PendingQtyreport.jsx:186, JobSheetPreparationUpdateForm.jsx:493, RepeatJobSetupModal.jsx:600, MasterDataContext.jsx:31); svc categoryService.getAll |
| mapped (S3) | POST | `/category` | `shared/components/modals/CustomCategoryModel.jsx:90`, `modules/master/pages/Category/CategoryUpdateForm.jsx:140` | svc categoryService.create |
| mapped (S3) | GET | `/category/:id` | `modules/master/pages/Category/CategoryUpdateForm.jsx:103` | svc categoryService.getById |
| mapped (S3) | PUT | `/category/:id` | `modules/master/pages/Category/Category.jsx:79`, `modules/master/pages/Category/CategoryUpdateForm.jsx:141` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc categoryService.update |
| mapped (S3) | GET | `/category/all` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:178`, `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:440` | useMultipleDropdowns endpoint `/category/all` (not in the /dropdown rewrite map) ?status=all&limit=500 / ?limit=500 |
| mapped (S3) | GET | `/category/dropdown` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:156`, `modules/production/pages/ArtWork/ArtWork.jsx:127` | useDropdownData rewrites `/category` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); ArtWork.jsx via fetchCachedDropdown |
| mapped (S3) | GET | `/client` | `modules/master/pages/Client/Client.jsx:57`, `shared/components/modals/CustomClientModel.jsx:836` | list `/client/` (trailing slash); RepeatJobSetupModal ?status=1&limit=10000&select=clientName,name; ShippingLabelForm.jsx:124 (axios ?limit=10000&select=clientName,officeAddress,factoryAddress,factoryUnits); MasterDataContext.jsx:37 ?status=all&limit=10000; svc clientService.getAll |
| mapped (S3) | POST | `/client` | `shared/components/modals/CustomClientModel.jsx:910`, `modules/master/pages/Client/ClientUpdateForm.jsx:1142` | svc clientService.create |
| mapped (S3) | GET | `/client/:id` | `modules/master/pages/Client/ClientUpdateForm.jsx:564` | svc clientService.getById |
| mapped (S3) | PUT | `/client/:id` | `modules/master/pages/Client/Client.jsx:60`, `modules/master/pages/Client/ClientUpdateForm.jsx:1145` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc clientService.update |
| mapped (S3) | GET | `/client/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:175`, `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:438` | useDropdownData rewrites `/client` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also ArtWorkUpdateForm.jsx:153, OffsetDie/EmbossBlock/FoilsBlock UpdateForms (?status=all) |
| mapped (S3) | GET | `/client/next-code` | `shared/components/modals/CustomClientModel.jsx:322`, `modules/master/pages/Client/ClientUpdateForm.jsx:755` | svc clientService.getNextCode |
| mapped (S3) | GET | `/coating` | `Admin/context/MasterDataContext.jsx:46` | ?status=1&limit=500 (MasterDataContext, no /dropdown rewrite); also JobCardGenerateForm.jsx:2561 / JobSheetPreparationUpdateForm.jsx:606 ?status=all&limit=1000 |
| mapped (S3) | GET | `/coating/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:172` | rewrite of /coating ?status=all |
| mapped (S4) | GET | `/department` | `modules/master/pages/Department/Department.jsx:54`, `modules/master/pages/Machine/MachineUpdateForm.jsx:64` | list `/department/`; MasterDataContext.jsx:43; CancelledRecords list; svc departmentService.getAll |
| mapped (S4) | POST | `/department` | `modules/auth/pages/User/UserUpdateForm.jsx:289`, `modules/master/pages/Department/DepartmentUpdateForm.jsx:59` | svc departmentService.create |
| mapped (S4) | GET | `/department/:id` | `modules/master/pages/Department/DepartmentUpdateForm.jsx:35` | svc departmentService.getById |
| mapped (S4) | PUT | `/department/:id` | `modules/master/pages/Department/Department.jsx:57`, `modules/master/pages/Department/DepartmentUpdateForm.jsx:62` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc departmentService.update |
| mapped (S4) | GET | `/department/dropdown` | `modules/auth/pages/User/UserUpdateForm.jsx:43`, `modules/inventory/pages/MaterialRequisitionDoc.jsx:192` | useDropdownData rewrites `/department` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also MaterialRequisitionForm.jsx:202; S5b: department_pick / designation_pick (every role, data move) or the read right |
| mapped (S4) | GET | `/designation` | `modules/master/pages/Designation/Designation.jsx:54` | list `/designation/`; CancelledRecords list |
| mapped (S4) | POST | `/designation` | `modules/auth/pages/User/UserUpdateForm.jsx:339`, `modules/master/pages/Designation/DesignationUpdateForm.jsx:60` | svc designationService.create |
| mapped (S4) | GET | `/designation/:id` | `modules/master/pages/Designation/DesignationUpdateForm.jsx:36` | svc designationService.getById |
| mapped (S4) | PUT | `/designation/:id` | `modules/master/pages/Designation/Designation.jsx:57`, `modules/master/pages/Designation/DesignationUpdateForm.jsx:63` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc designationService.update |
| mapped (S4) | GET | `/designation/dropdown` | `modules/auth/pages/User/UserUpdateForm.jsx:44` | useDropdownData rewrites `/designation` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); S5b: department_pick / designation_pick (every role, data move) or the read right |
| mapped (S3) | GET | `/emboss-block` | `modules/master/pages/EmbossBlock/EmbossBlock.jsx:79` | list `/emboss-block/?join=clientName,vendorName`; MasterDataContext ?status=1&limit=500; CancelledRecords list |
| mapped (S3) | POST | `/emboss-block` | `modules/master/pages/EmbossBlock/EmbossBlockUpdateForm.jsx:135` | svc embossBlockService.create |
| mapped (S3) | GET | `/emboss-block/:id` | `modules/master/pages/EmbossBlock/EmbossBlockUpdateForm.jsx:97` | svc embossBlockService.getById |
| mapped (S3) | PUT | `/emboss-block/:id` | `modules/master/pages/EmbossBlock/EmbossBlock.jsx:82`, `modules/master/pages/EmbossBlock/EmbossBlockUpdateForm.jsx:138` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc embossBlockService.update |
| mapped (S3) | GET | `/foils-block` | `modules/master/pages/FoilsBlock/FoilsBlock.jsx:79` | list `/foils-block/?join=clientName,vendorName`; MasterDataContext ?status=1&limit=500; CancelledRecords list |
| mapped (S3) | POST | `/foils-block` | `modules/master/pages/FoilsBlock/FoilsBlockUpdateForm.jsx:137` | svc foilsBlockService.create |
| mapped (S3) | GET | `/foils-block/:id` | `modules/master/pages/FoilsBlock/FoilsBlockUpdateForm.jsx:99` | svc foilsBlockService.getById |
| mapped (S3) | PUT | `/foils-block/:id` | `modules/master/pages/FoilsBlock/FoilsBlock.jsx:82`, `modules/master/pages/FoilsBlock/FoilsBlockUpdateForm.jsx:140` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc foilsBlockService.update |
| mapped (S3) | GET | `/gst/getCaptcha` | `hooks/useGSTVerification.jsx:59`, `modules/master/pages/Supplier/SupplierUpdateForm.jsx:199` | svc gstService.getCaptcha; refused in words: no GST portal lookup on the platform (owner decision, see S3 notes) |
| mapped (S3) | POST | `/gst/getGSTDetails` | `hooks/useGSTVerification.jsx:225`, `modules/master/pages/Supplier/SupplierUpdateForm.jsx:233` | svc gstService.getGSTDetails; refused in words: no GST portal lookup on the platform (owner decision, see S3 notes) |
| mapped (S2) | GET | `/ink-and-chemical` | `modules/master/pages/InkAndChemical/InkAndChemical.jsx:55`, `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2507` | list `/ink-and-chemical/?join=supplierName`; JobCardGenerateForm ?filter={_id:{$in}}&status=all&populate=[]&select=…; :2563 ?status=all&limit=50000; JobSheetPreparationUpdateForm.jsx:603; MasterDataContext.jsx:41 ?status=1&limit=20000; svc inkAndChemicalService.getAll; S2: items of type ink, item_read (the current app: any signed-in user); any limit (pages of 200); ?filter {_id:{$in}} read; join/sort not read; supplierName, estimatedRate, productGroupName, otherStockCode answered null (not kept) |
| mapped (S2) | POST | `/ink-and-chemical` | `shared/components/modals/CustomInkAndChemical.jsx:456`, `modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:125` | svc inkAndChemicalService.create; S2: ItemsService.create (type ink); itemCode = the item code; supplier, estimated rate, product group, other stock code not kept |
| mapped (S2) | GET | `/ink-and-chemical/:id` | `modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:54` | svc inkAndChemicalService.getById; S2: item_read; another type's item: 404 "InkAndChemical not found" |
| mapped (S2) | PUT | `/ink-and-chemical/:id` | `modules/master/pages/InkAndChemical/InkAndChemical.jsx:58`, `modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:128` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc inkAndChemicalService.update; S2: ItemsService.update (details merged over the stored ones) + setStatus (3/0/2: inactive with the reason; 1: active); the code can't change; minimumStockLevel + reOrderQty / reOrderQuantity = the item's reorder level for the main plant's company (the one place, owner 2026-11-02): a level above 0 sets it, sent empty or 0 removes it |
| mapped (S2) | GET | `/ink-and-chemical/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:179`, `modules/inventory/components/mr/MrItemsGrid.jsx:285` | useDropdownData rewrites `/ink-and-chemical` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also ExtraPlateQtyCell.jsx:95, PrintingPlateUpdateForm.jsx:85, ReorderRuleDialog.jsx:58, usePoEditor.js:187, PurchaseOrderForm.jsx:418, MaterialRequisitionForm.jsx:216 (?limit=100); useRemoteSearch('/ink-and-chemical/dropdown'); S2: plain array (≤ 5000); ?search word by word (name, code, quality), ?ids, ?status=all; item_read |
| mapped (S3) | GET | `/lamination` | `Admin/context/MasterDataContext.jsx:47` | ?status=1&limit=500 (MasterDataContext, no /dropdown rewrite); also JobCardGenerateForm.jsx:2562 / JobSheetPreparationUpdateForm.jsx:604 ?status=all&limit=1000 |
| mapped (S3) | POST | `/lamination` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2449`, `modules/process_approval/pages/JobCardGenerateForm.jsx:4616` | svc laminationService.create |
| mapped (S3) | GET | `/lamination/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:173` | rewrite of /lamination ?status=all |
| mapped (S3) | GET | `/machine` | `modules/master/pages/Machine/Machine.jsx:80`, `shared/components/modals/CustomVendorModel.jsx:131` | list `/machine/`; MasterDataContext.jsx:44 ?status=1&limit=500; CancelledRecords list; svc machineService.getAll |
| mapped (S3) | POST | `/machine` | `modules/master/pages/Machine/MachineUpdateForm.jsx:286` | svc machineService.create; the main plant; speed, make-ready / change-over times, cost per hour and sheet sizes kept as numbers (owner 2026-11-02); operators and user list not kept (no column yet) |
| mapped (S3) | GET | `/machine/:id` | `modules/master/pages/Machine/MachineUpdateForm.jsx:96` | svc machineService.getById |
| mapped (S3) | PUT | `/machine/:id` | `modules/master/pages/Machine/Machine.jsx:83`, `modules/master/pages/Machine/MachineUpdateForm.jsx:289` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc machineService.update |
| mapped (S3) | GET | `/machine/dropdown` | `modules/process_approval/pages/PrintingPlate.jsx:43`, `modules/process_approval/pages/CoatingPlateUpdateForm.jsx:78` | useDropdownData rewrites `/machine` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also CoatingPlate.jsx:44, PrintingPlateUpdateForm.jsx:87, CoatingPlatereport.jsx:78, PrintingPlatereport.jsx:192, CancelledRecords.jsx:1335 |
| mapped (S3) | GET | `/offset-die` | `modules/master/pages/OffsetDie/OffsetDie.jsx:57` | list `/offset-die/?join=clientName,vendorName`; MasterDataContext ?status=1&limit=500; CancelledRecords list |
| mapped (S3) | POST | `/offset-die` | `modules/master/pages/OffsetDie/OffsetDieUpdateForm.jsx:121` | svc offsetDieService.create |
| mapped (S3) | GET | `/offset-die/:id` | `modules/master/pages/OffsetDie/OffsetDieUpdateForm.jsx:83` | svc offsetDieService.getById |
| mapped (S3) | PUT | `/offset-die/:id` | `modules/master/pages/OffsetDie/OffsetDie.jsx:60`, `modules/master/pages/OffsetDie/OffsetDieUpdateForm.jsx:124` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc offsetDieService.update |
| mapped (S3) | GET | `/order-mode` | `Admin/context/MasterDataContext.jsx:45` | ?status=1&limit=500 (MasterDataContext does not rewrite to /dropdown) |
| mapped (S3) | POST | `/order-mode` | `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:2800` | svc orderModeService.create |
| mapped (S3) | GET | `/order-mode/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:174`, `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:439` | rewrite of /order-mode; also ArtWorkUpdateForm.jsx:152 |
| mapped (S2) | GET | `/paper` | `modules/master/pages/Paper/Paper.jsx:57`, `modules/process_approval/pages/JobCardGenerateForm.jsx:2564` | list `/paper/`; JobCardGenerateForm ?status=1&limit=500; MasterDataContext.jsx:40 ?status=1&limit=1000; CancelledRecords list; S2: items of type paper, item_read (the current app: any signed-in user); any limit; ?filter {_id:{$in}} read; sort not read |
| mapped (S2) | POST | `/paper` | `modules/master/pages/Paper/PaperUpdateForm.jsx:125` | svc paperService.create; S2: ItemsService.create (type paper, named from quality, GSM, mill); sizes in inches ("23.00 (584.20 mm)" read); sizeUnit inch / cm (owner 2026-11-03): a size typed in cm ("58.42", "58.42 (23.00 in)") is kept in inches, sizeWidth / sizeLength always answered in inches (the MR, RFQ and PO screens read the first number as inches), the form shows them in its unit; isStandardPaper Yes/No; purchaseRateType, rateToCharge, otherStockCode, productGroupName not kept; minimumStockLevel + reOrderQty / reOrderQuantity = the item's reorder level for the main plant's company (the one place, owner 2026-11-02): a level above 0 sets it, sent empty or 0 removes it |
| mapped (S3) | GET | `/paper-type` | `modules/master/pages/PaperType/PaperType.jsx:51`, `shared/components/modals/CustomCategoryModel.jsx:39` | list; direct fetches ?status=1&limit=1000 (SalesOrderBooking.jsx:66, JobCardGenerate.jsx:133, JobSheetPreparation.jsx:454, PendingQtyreport.jsx:187, JobSheetPreparationUpdateForm.jsx:540, RepeatJobSetupModal.jsx:601, MasterDataContext.jsx:32); svc paperTypeService.getAll |
| mapped (S3) | POST | `/paper-type` | `modules/master/pages/PaperType/PaperTypeUpdateForm.jsx:82` | svc paperTypeService.create |
| mapped (S3) | GET | `/paper-type/:id` | `modules/master/pages/PaperType/PaperTypeUpdateForm.jsx:58` | svc paperTypeService.getById |
| mapped (S3) | PUT | `/paper-type/:id` | `modules/master/pages/PaperType/PaperType.jsx:54`, `modules/master/pages/PaperType/PaperTypeUpdateForm.jsx:83` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc paperTypeService.update |
| mapped (S3) | GET | `/paper-type/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:177`, `modules/production/pages/ArtWork/ArtWork.jsx:128` | useDropdownData rewrites `/paper-type` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also OrderReceivedForm.jsx:441, ArtWorkUpdateForm.jsx:155 |
| mapped (S2) | GET | `/paper/:id` | `modules/master/pages/Paper/PaperUpdateForm.jsx:46` | svc paperService.getById; S2: item_read; another type's item: 404 "Paper not found" |
| mapped (S2) | PUT | `/paper/:id` | `modules/master/pages/Paper/Paper.jsx:60`, `modules/master/pages/Paper/PaperUpdateForm.jsx:128` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc paperService.update; S2: ItemsService.update (details merged; the name follows them) + setStatus as the supplier's; minimumStockLevel + reOrderQty / reOrderQuantity = the item's reorder level for the main plant's company (the one place, owner 2026-11-02): a level above 0 sets it, sent empty or 0 removes it |
| mapped (S2) | GET | `/paper/dropdown` | `modules/inventory/components/mr/MrItemsGrid.jsx:284`, `modules/inventory/pages/MaterialRequisitionForm.jsx:210` | useDropdownData rewrites `/paper` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also ReorderRuleDialog.jsx:57, usePoEditor.js:183, PurchaseOrderForm.jsx:413; useRemoteSearch('/paper/dropdown') ?search=&limit=20 / ?ids= (MrItemsGrid.jsx:287, ReorderRuleDialog.jsx:60, usePoEditor.js:190, PurchaseOrderForm.jsx:125, MaterialRequisitionForm.jsx:248); S2: plain array (≤ 5000); ?search word by word (name, code, finish, size 23x36; "gsm" ignored), ?ids, ?status=all; item_read |
| mapped (S3) | GET | `/pesting` | `Admin/context/MasterDataContext.jsx:48`, `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:605` | ?status=1&limit=500 / ?status=all&limit=1000; no /pesting/dropdown caller |
| mapped (S3) | POST | `/pesting` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:2468` | svc pestingService.create |
| mapped (S3) | GET | `/product` | `modules/master/pages/Product/Product.jsx:376`, `modules/master/pages/Product/ProductUpdateForm.jsx:111` | list `/product/?join=category,client`; RepeatJobSetupModal ?status=1&limit=10000&select=…; ShippingLabelForm.jsx:114 axios ?limit=10000&select=…&includeHistory=false; MasterDataContext.jsx:36 ?status=1&limit=15000; svc productService.getAll |
| mapped (S3) | POST | `/product` | `shared/components/modals/CustomProductModel.jsx:192`, `modules/master/pages/Product/ProductUpdateForm.jsx:450` | svc productService.create |
| mapped (S3) | GET | `/product/:id` | `modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx:727`, `modules/master/pages/Product/ProductUpdateForm.jsx:152` | direct apiClient (besides productService.getById); svc productService.getById |
| mapped (S3) | PUT | `/product/:id` | `modules/master/pages/Product/Product.jsx:379`, `modules/master/pages/Product/ProductUpdateForm.jsx:453` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc productService.update |
| mapped (S3) | GET | `/product/dropdown` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:176`, `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:437` | useDropdownData rewrites `/product` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); also ArtWorkUpdateForm.jsx:154 |
| mapped (S3) | GET | `/product/next-code` | `modules/master/pages/Product/ProductUpdateForm.jsx:184` | svc productService.getNextCode; ?category=<id> optional |
| mapped (S3) | GET | `/product/rate-gsm-history` | `modules/master/pages/Product/Product.jsx:38`, `modules/order/pages/OrderReceived/components/ProductRateGsmHistoryModal.jsx:56` | ?productId=&limit=all (&includeOrders=true in the modal); also ProductHistory.jsx:233 as a ListingLayout list (adds sort/status/page/limit/filter) |
| mapped (S2) | GET | `/supplier` | `modules/master/pages/Supplier/Supplier.jsx:71`, `shared/components/modals/CustomInkAndChemical.jsx:286` | list `/supplier/`; MasterDataContext.jsx:39 ?status=1&limit=1000; CancelledRecords list; svc supplierService.getAll; S2: suppliers with the role material, supplier_read (the current app: any signed-in user); status none/all → all, 1 active, 0/2/3/deleted → inactive; search → q (code, name, GSTIN); any limit |
| mapped (S2) | POST | `/supplier` | `modules/master/pages/Supplier/SupplierUpdateForm.jsx:542` | svc supplierService.create; S2: SuppliersService.create; the platform's GSTIN check character (the journey specs' 24AAACA1234A1Z5 / 27AAACB1234B1Z5 / 24AAACO1234O1Z5 are refused 400); WhatsApp consent |
| mapped (S2) | GET | `/supplier/:id` | `modules/master/pages/Supplier/SupplierUpdateForm.jsx:368` | svc supplierService.getById; S2: supplier_read; location objects rebuilt from the names |
| mapped (S2) | PUT | `/supplier/:id` | `modules/master/pages/Supplier/Supplier.jsx:74`, `modules/master/pages/Supplier/SupplierUpdateForm.jsx:545` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc supplierService.update; S2: SuppliersService.update (fields sent only) + WhatsApp consent + setStatus (3/0/2 inactive with the reason, 1 active); the code can't change |
| mapped (S2) | GET | `/supplier/by-item-types` | `modules/inventory/components/po/usePoEditor.js:104`, `modules/inventory/pages/PurchaseOrderForm.jsx:369` | svc supplierService.getByItemTypes; ?itemTypes=a,b&status=1; S2: plain array, the platform list per item type merged, by name; status none/all → active and inactive; supplier_read |
| mapped (S2) | POST | `/supplier/check-duplicates` | `modules/master/pages/Supplier/SupplierUpdateForm.jsx:575` | svc supplierService.checkDuplicates; S2: a lookup (old-masters.ts findDuplicates): blocking = same GSTIN on an active supplier, else warnings; supplier_read; 200 |
| mapped (S2) | GET | `/supplier/dropdown` | `modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm.jsx:32`, `modules/inventory/components/po/usePoEditor.js:118` | useDropdownData rewrites `/supplier` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); usePoEditor/PurchaseOrderForm.jsx:408 ?limit=30; useRemoteSearch (usePoEditor.js:115, PurchaseOrderForm.jsx:124) ?search=&limit=20 and ?ids=a,b&limit=n; S2: plain array (≤ 5000); ?search word by word (name, code, mailing name, email, GSTIN), ?ids, ?status=all; supplier_read |
| mapped (S2) | GET | `/supplier/next-code` | `modules/master/pages/Supplier/SupplierUpdateForm.jsx:378` | svc supplierService.getNextCode; S2: SuppliersService.nextCode (platform addition), supplier_create; the tenant's code pattern (PARS{####} for the form's PARS check) |
| mapped (S2) | GET | `/vendor` | `modules/master/pages/Vendor/Vendor.jsx:57`, `modules/master/pages/OffsetDie/OffsetDieUpdateForm.jsx:421` | list `/vendor/`; MasterDataContext.jsx:38 ?status=1&limit=1000; CancelledRecords list; svc vendorService.getAll; S2: suppliers with the role tooling (no Vendor master on the platform), supplier_read; as /supplier |
| mapped (S2) | POST | `/vendor` | `shared/components/modals/CustomVendorModel.jsx:298`, `modules/master/pages/Vendor/VendorUpdateForm.jsx:536` | svc vendorService.create; S2: SuppliersService.create with roles [tooling]; GST type from the GSTIN; machineId not kept; the suppliers' code series (not PARV) |
| mapped (S2) | GET | `/vendor/:id` | `modules/master/pages/Vendor/VendorUpdateForm.jsx:358` | svc vendorService.getById; S2: supplier_read |
| mapped (S2) | PUT | `/vendor/:id` | `modules/master/pages/Vendor/Vendor.jsx:60`, `modules/master/pages/Vendor/VendorUpdateForm.jsx:539` | list Cancel PUT {status:3,editReasons,cancelReason} via TableComponent.jsx:1163; CancelledRecords.jsx:1444 revoke PUT {status:1,isRevoked:true}; svc vendorService.update; S2: as PUT /supplier/:id (supplier_update) |
| mapped (S2) | GET | `/vendor/dropdown` | `modules/manufacturing/pages/JobWorkChallanForm.jsx:97`, `modules/process_approval/pages/EmbossUpdateForm.jsx:1319` | useDropdownData rewrites `/vendor` {status,limit} to /dropdown (status 1 -> none, missing/all -> ?status=all, limit<500 kept); called directly as /vendor/dropdown by Foils/Emboss/DieDrawing/CoatingPlate/PrintingPlate forms; via rewrite in OffsetDie/EmbossBlock/FoilsBlock forms (?status=all); S2: plain array of tooling suppliers; as /supplier/dropdown |
| mapped (S2) | GET | `/vendor/next-code` | `shared/components/modals/CustomVendorModel.jsx:120`, `modules/master/pages/Vendor/VendorUpdateForm.jsx:372` | svc vendorService.getNextCode; S2: SuppliersService.nextCode as vendorCode (supplier_create) |

## Sales / order flow (order received, SOB, artwork, job sheet, job card, process approval steps)

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S3) | GET | `/art-work` | `modules/production/pages/ArtWork/ArtWork.jsx:234`, `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:689` | list `/art-work/?join=client,product,category,salesOrderBookingId`; JobSheetPreparationUpdateForm ?limit=&status=all&populate=&filter={_id:{$in}}; also Dashboard.jsx:169, PendingListing.jsx:123, ArtWorkreport.jsx:491, RepeatJobSetupModal.jsx:728 (?filter={product}), CancelledRecords list |
| mapped (S3) | POST | `/art-work` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1238` | svc artWorkService.create |
| mapped (S3) | GET | `/art-work/:id` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:535`, `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1521` | direct ?populate=<long space-separated list>; svc artWorkService.getById |
| mapped (S3) | PUT | `/art-work/:id` | `modules/production/pages/ArtWork/ArtWork.jsx:237`, `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1239` | list Cancel PUT {status:3,…}; CancelledRecords revoke (+artWorkStatus); svc artWorkService.update |
| mapped (S3) | POST | `/art-work/:id/cancel-approval` | `modules/production/pages/ArtWork/CancelApprovalModal.jsx:113` | svc artWorkService.cancelApproval |
| mapped (S3) | POST | `/art-work/:id/send-link` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1517`, `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:2502` | svc artWorkService.sendGoogleDriveLinks; body {googleDriveLinks,designerName,email,artWorkNumber,artworkPages,viewerEmails,isAttachmentRequired} |
| mapped (S3) | POST | `/art-work/:id/send-reminder` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:525` | svc artWorkService.sendReminder |
| mapped (S3) | POST | `/art-work/:id/sync-links` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:469` | svc artWorkService.syncGoogleDriveLinks; refused in words: reading a Google Drive folder needs Google's API, which the platform does not call |
| mapped (S3) | GET | `/art-work/batches-for-job-sheet` | `Admin/components/ArtworkSelectionModal.jsx:354` | svc artWorkService.getBatchesForJobSheet; ?categoryIds&paperTypeIds&selectedArtworkIds&search&page&limit |
| mapped (S3) | GET | `/art-work/check-number-exists` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:387`, `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:1503` | svc artWorkService.checkArtWorkNumberExists; ?artWorkNumber=&excludeId=&isRepeat= |
| mapped (S3) | GET | `/coating-plate` | `modules/process_approval/pages/CoatingPlate.jsx:162` | list ?join=jobCardNo; Dashboard.jsx:316, PendingListing.jsx:356, CoatingPlatereport.jsx:436, CancelledRecords |
| mapped (S3) | POST | `/coating-plate` | `modules/process_approval/pages/CoatingPlateUpdateForm.jsx:422` | svc coatingPlateService.create |
| mapped (S3) | GET | `/coating-plate/:id` | `modules/process_approval/pages/CoatingPlateUpdateForm.jsx:279` | svc coatingPlateService.getById |
| mapped (S3) | PUT | `/coating-plate/:id` | `modules/process_approval/pages/CoatingPlate.jsx:165`, `modules/process_approval/pages/CoatingPlateUpdateForm.jsx:423` | list Cancel (non-pending tab) PUT {status:3,…}; ListingLayout edit-reason PUT {_editReasons} before editing a completed record; CancelledRecords revoke (+<proc>Status); svc coatingPlateService.update |
| mapped (S3) | POST | `/coating-plate/:id/send-plate` | `modules/process_approval/pages/CoatingPlateUpdateForm.jsx:567` | svc coatingPlateService.sendPlate |
| mapped (S3) | PUT | `/coating-plate/cancel-pending/:id` | `modules/process_approval/pages/CoatingPlate.jsx:165`, `Admin/components/TableComponent.jsx:1163` | deleteurl on the Pending tab is `/coating-plate/cancel-pending`; TableComponent cancel mode = PUT `${deleteurl}/${row._id}` {status:3,editReasons,cancelReason}; built dynamically; verify the backend route shape (/cancel-pending/:id) |
| mapped (S3) | GET | `/die-drawing` | `modules/process_approval/pages/DieDrawing.jsx:165` | list ?join=jobCardNo; Dashboard.jsx:314, PendingListing.jsx:290, DieDrawingreport.jsx:393 (?join=jobCardNo&populate=<JSON>), CancelledRecords |
| mapped (S3) | POST | `/die-drawing` | `modules/process_approval/pages/DieDrawingUpdateForm.jsx:672` | svc dieDrawingService.create |
| mapped (S3) | GET | `/die-drawing/:id` | `modules/process_approval/pages/DieDrawingUpdateForm.jsx:406` | svc dieDrawingService.getById |
| mapped (S3) | PUT | `/die-drawing/:id` | `modules/process_approval/pages/DieDrawing.jsx:168`, `modules/process_approval/pages/DieDrawingUpdateForm.jsx:673` | list Cancel (non-pending tab) PUT {status:3,…}; ListingLayout edit-reason PUT {_editReasons} before editing a completed record; CancelledRecords revoke (+<proc>Status); svc dieDrawingService.update |
| mapped (S3) | POST | `/die-drawing/:id/designer-action` | `modules/process_approval/pages/DieDrawingUpdateForm.jsx:930` | svc dieDrawingService.designerAction |
| mapped (S3) | POST | `/die-drawing/:id/send-plate` | `modules/process_approval/pages/DieDrawingUpdateForm.jsx:865` | svc dieDrawingService.sendPlate |
| mapped (S3) | PUT | `/die-drawing/cancel-pending/:id` | `modules/process_approval/pages/DieDrawing.jsx:168`, `Admin/components/TableComponent.jsx:1163` | deleteurl on the Pending tab is `/die-drawing/cancel-pending`; TableComponent cancel mode = PUT `${deleteurl}/${row._id}` {status:3,editReasons,cancelReason}; built dynamically; verify the backend route shape (/cancel-pending/:id) |
| mapped (S3) | GET | `/emboss` | `modules/process_approval/pages/Emboss.jsx:942` | list ?join=productId,artWorkId,jobCardNo,jobCardNos,vendorName,selectedEmbossIds; EmbossUpdateForm.jsx:280 ?filter=<pending>&join=…&limit=500; Dashboard.jsx:313, PendingListing.jsx:264, Embossreport.jsx:664, CancelledRecords |
| mapped (S3) | POST | `/emboss` | `modules/process_approval/pages/EmbossUpdateForm.jsx:1742`, `modules/process_approval/pages/EmbossUpdateForm.jsx:1980` | svc embossService.create |
| mapped (S3) | GET | `/emboss/:id` | `modules/process_approval/pages/EmbossUpdateForm.jsx:1537`, `modules/process_approval/pages/EmbossUpdateForm.jsx:2009` | svc embossService.getById |
| mapped (S3) | PUT | `/emboss/:id` | `modules/process_approval/pages/Emboss.jsx:945`, `modules/process_approval/pages/EmbossUpdateForm.jsx:1743` | list Cancel (non-pending tab) PUT {status:3,…}: a draft is thrown away, pending again (the current app's draft cancel; owner 2026-11-02), any other open step cancelled; ListingLayout edit-reason PUT {_editReasons} before editing a completed record; CancelledRecords revoke (+<proc>Status); svc embossService.update |
| mapped (S3) | POST | `/emboss/:id/send-plate` | `modules/process_approval/pages/EmbossUpdateForm.jsx:2002`, `modules/process_approval/pages/EmbossUpdateForm.jsx:2160` | svc embossService.sendPlate |
| mapped (S3) | PUT | `/emboss/cancel-pending/:id` | `modules/process_approval/pages/Emboss.jsx:945`, `Admin/components/TableComponent.jsx:1163` | deleteurl on the Pending tab is `/emboss/cancel-pending`; TableComponent cancel mode = PUT `${deleteurl}/${row._id}` {status:3,editReasons,cancelReason}; built dynamically; verify the backend route shape (/cancel-pending/:id) |
| mapped (S3) | GET | `/foils` | `modules/process_approval/pages/Foils.jsx:880` | list ?join=productId,artWorkId,jobCardNo,jobCardNos,vendorName,selectedFoilIds; FoilsUpdateForm.jsx:281 ?filter=<pending>&join=…&limit=500; Dashboard.jsx:312 ?status=1&limit=5000, PendingListing.jsx:238, Foilsreport.jsx:650 (?join=…&populate=<JSON>), CancelledRecords |
| mapped (S3) | POST | `/foils` | `modules/process_approval/pages/FoilsUpdateForm.jsx:1604`, `modules/process_approval/pages/FoilsUpdateForm.jsx:1742` | svc foilsService.create |
| mapped (S3) | GET | `/foils/:id` | `modules/process_approval/pages/FoilsUpdateForm.jsx:1270`, `modules/process_approval/pages/FoilsUpdateForm.jsx:1773` | svc foilsService.getById |
| mapped (S3) | PUT | `/foils/:id` | `modules/process_approval/pages/Foils.jsx:883`, `modules/process_approval/pages/FoilsUpdateForm.jsx:1605` | list Cancel (non-pending tab) PUT {status:3,…}: a draft is thrown away, pending again (the current app's draft cancel; owner 2026-11-02), any other open step cancelled; ListingLayout edit-reason PUT {_editReasons} before editing a completed record; CancelledRecords revoke (+<proc>Status); svc foilsService.update |
| mapped (S3) | POST | `/foils/:id/send-plate` | `modules/process_approval/pages/FoilsUpdateForm.jsx:1766`, `modules/process_approval/pages/FoilsUpdateForm.jsx:1924` | svc foilsService.sendPlate |
| mapped (S3) | PUT | `/foils/cancel-pending/:id` | `modules/process_approval/pages/Foils.jsx:883`, `Admin/components/TableComponent.jsx:1163` | deleteurl on the Pending tab is `/foils/cancel-pending`; TableComponent cancel mode = PUT `${deleteurl}/${row._id}` {status:3,editReasons,cancelReason}; built dynamically; verify the backend route shape (/cancel-pending/:id) |
| mapped (S3) | GET | `/job-card-generate` | `modules/process_approval/pages/JobCardGenerate.jsx:304`, `modules/dashboard/pages/Dashboard.jsx:171` | list `?join=jobCardNo,category,paperType`; also PendingListing.jsx:212, JobCardSchedullingreport.jsx:417, CancelledRecords list |
| mapped (S3) | POST | `/job-card-generate` | `modules/process_approval/pages/JobCardGenerateForm.jsx:2959`, `modules/process_approval/pages/JobCardGenerateForm.jsx:3277` | svc jobCardService.create |
| mapped (S3) | GET | `/job-card-generate/:id` | `modules/process_approval/pages/JobCardGenerateForm.jsx:1789` | direct ?populate=<JSON>&status=all; jobCardService.getById unused |
| mapped (S3) | PUT | `/job-card-generate/:id` | `modules/process_approval/pages/JobCardGenerate.jsx:307`, `modules/process_approval/pages/JobCardGenerateForm.jsx:2958` | list Cancel PUT {status:3,…}; CancelledRecords revoke; svc jobCardService.update |
| mapped (S3) | PUT | `/job-card-generate/:id/auto-verify-stock` | `modules/process_approval/pages/JobCardGenerateForm.jsx:2917` | svc jobCardService.autoVerifyStock |
| mapped (S3) | PUT | `/job-card-generate/:id/complete` | `modules/process_approval/pages/JobCardGenerateForm.jsx:2900` | svc jobCardService.complete; PUT with no body |
| mapped (S3) | GET | `/job-card-generate/:id/full-details` | `modules/process_approval/components/JobCardDetailsPopup.jsx:240` | svc jobCardService.getFullDetails |
| mapped (S3) | PUT | `/job-card-generate/:id/verify-stock` | `modules/process_approval/pages/JobCardGenerateForm.jsx:2893` | svc jobCardService.verifyStock |
| mapped (S3) | GET | `/job-sheet-preparation` | `modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:799`, `modules/order/pages/OrderReceived/OrderReceived.jsx:149` | list `?join=artWork,category`; OrderReceived/OrderReceivedForm.jsx:752 ?status=1&limit=…&filter=…; also Dashboard.jsx:170, PendingListing.jsx:182, JobSheetPreparationreport.jsx:564, RepeatJobSetupModal.jsx:731 (?filter={productId}), CancelledRecords list |
| mapped (S3) | POST | `/job-sheet-preparation` | `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1829` | svc jobSheetService.create |
| mapped (S3) | GET | `/job-sheet-preparation/:id` | `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:838`, `modules/process_approval/pages/JobCardGenerateForm.jsx:1185` | ?join=category,paperType,paperTypes,artWork,createdBy&populate=…&status=all; JobCardGenerateForm raw fetch ?populate=paperType,category&status=all; jobSheetService.getById itself is unused |
| mapped (S3) | PUT | `/job-sheet-preparation/:id` | `modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:802`, `modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:917` | list Cancel PUT {status:3,…}; CancelledRecords revoke; svc jobSheetService.update; also the list's inline update (JobSheetPreparation.jsx:917) |
| mapped (S3) | POST | `/job-sheet-preparation/create-job-card/:id` | `modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx:479` | svc jobSheetService.createJobCardFromSheet |
| mapped (S3) | POST | `/job-sheet-preparation/send-to-process-approval/:id` | `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1945` | direct apiClient; body {processType: foils\|emboss}; jobSheetService.sendToProcessApproval itself unused |
| mapped (S3) | GET | `/order-received` | `modules/order/pages/OrderReceived/OrderReceived.jsx:268`, `modules/dispatch/pages/DispatchForm.jsx:163` | list `/order-received/?join=client,product,category,products`; Dashboard ?status=1&limit=1 and ?status=1&limit=100 (:219); also PendingListing.jsx:57, OrderReceivedreport.jsx:415 (?join=…,updatedBy), RepeatJobSetupModal.jsx:730 (?filter={$or:[{product},{products}]}&limit=10&sort=-createdAt), CancelledRecords list; svc orderReceivedService.getAll |
| mapped (S3) | POST | `/order-received` | `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1408` | svc orderReceivedService.create |
| mapped (S3) | GET | `/order-received/:id` | `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:878` | svc orderReceivedService.getById |
| mapped (S3) | PUT | `/order-received/:id` | `modules/order/pages/OrderReceived/OrderReceived.jsx:271`, `modules/order/pages/OrderReceived/OrderReceivedForm.jsx:1409` | list Cancel PUT {status:3,…} (also OrderReceivedreport.jsx:418); CancelledRecords revoke; svc orderReceivedService.update |
| mapped (S3) | GET | `/printing-plate` | `modules/process_approval/pages/PrintingPlate.jsx:162` | list ?join=jobCardNo; Dashboard.jsx:315, PendingListing.jsx:315 (?join=jobCardNo,salesOrderBookingId), PrintingPlatereport.jsx:576, CancelledRecords |
| mapped (S3) | POST | `/printing-plate` | `modules/process_approval/pages/PrintingPlateUpdateForm.jsx:891` | svc printingPlateService.create |
| mapped (S3) | GET | `/printing-plate/:id` | `modules/process_approval/pages/PrintingPlateUpdateForm.jsx:525` | direct ?populate=<fields>&status=all; printingPlateService.getById unused |
| mapped (S3) | PUT | `/printing-plate/:id` | `modules/process_approval/pages/PrintingPlate.jsx:165`, `modules/process_approval/pages/PrintingPlateUpdateForm.jsx:892` | list Cancel (non-pending tab) PUT {status:3,…}; ListingLayout edit-reason PUT {_editReasons} before editing a completed record; CancelledRecords revoke (+<proc>Status); svc printingPlateService.update |
| mapped (S3) | POST | `/printing-plate/:id/send-plate` | `modules/process_approval/pages/PrintingPlateUpdateForm.jsx:1142` | svc printingPlateService.sendPlate |
| mapped (S3) | PUT | `/printing-plate/cancel-pending/:id` | `modules/process_approval/pages/PrintingPlate.jsx:165`, `Admin/components/TableComponent.jsx:1163` | deleteurl on the Pending tab is `/printing-plate/cancel-pending`; TableComponent cancel mode = PUT `${deleteurl}/${row._id}` {status:3,editReasons,cancelReason}; built dynamically; verify the backend route shape (/cancel-pending/:id) |
| mapped (S3) | GET | `/sales-order-booking` | `modules/order/pages/SalesOrderBooking/SalesOrderBooking.jsx:162`, `modules/dispatch/pages/DispatchForm.jsx:161` | list `/sales-order-booking/?join=client,product,category`; OrderReceived/OrderReceivedForm.jsx:730 ?status=1&limit=…&filter=…; JobCardGenerateForm.jsx:1811 ?filter={sobNo}&populate=category&status=all; also Dashboard.jsx:168, PendingListing.jsx:94, SalesOrderBookingreport.jsx:399, RepeatJobSetupModal.jsx:729, CancelledRecords list; svc salesOrderBookingService.getAll |
| mapped (S3) | POST | `/sales-order-booking` | `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:1020` | svc salesOrderBookingService.create |
| mapped (S3) | GET | `/sales-order-booking/:id` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:872`, `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:151` | direct ?populate=orderReceivedId orderMode client product category paperType; svc salesOrderBookingService.getById |
| mapped (S3) | PUT | `/sales-order-booking/:id` | `modules/order/pages/SalesOrderBooking/SalesOrderBooking.jsx:165`, `modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx:1021` | list Cancel PUT {status:3,…}; CancelledRecords revoke; svc salesOrderBookingService.update |
| mapped (S3) | PUT | `/sales-order-booking/:id/update-quantity` | `modules/order/pages/SalesOrderBooking/components/UpdateQuantityModal.jsx:413` | callApi; body {newQuantity,batches,reason,remark} |

## Inventory

### Material requisition (MR) + Review

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/material-requisition` | `modules/inventory/listConfigs.js:316`, `modules/inventory/pages/VendorRFQForm.jsx:144` | MR list (MaterialRequisition.jsx:355) + sidebar prefetch; ListingLayout params sort/search/searchFields/status/page/limit/filter; VendorRFQForm dropdown ?status=all&limit=500&filter={mrStatus:{$in:[approved,partially_fulfilled]},approvedAt:{$ne:null}}; CancelledRecords list; list buttons (MR_VIEWS) → platform status words; search → q; other filter keys not read; rows in full (items, rfqSummary) |
| mapped (S2) | POST | `/inventory/material-requisition` | `modules/inventory/pages/MaterialRequisitionForm.jsx:750` | svc materialRequisitionService.create; 201; origin/mrType/isReorder → mrType; typed items → item masters (resolveItem create); requestingDepartment matched to a Department by name, else none; supplementaryReason.category not kept (text → purpose) |
| mapped (S2) | GET | `/inventory/material-requisition/:id` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:117`, `modules/inventory/pages/PurchaseOrderForm.jsx:546` | svc materialRequisitionService.getById; figures live; dates/people of steps + reviewHistory from change documents |
| mapped (S2) | PUT | `/inventory/material-requisition/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/pages/MaterialRequisitionDoc.jsx:303` | CancelledRecords revoke {status:1,isRevoked:true}; svc materialRequisitionService.update; draft / rejected only (platform); revoke {isRevoked} and after-approval edits refused 400 |
| mapped (S2) | DELETE | `/inventory/material-requisition/:id` | `modules/inventory/pages/MaterialRequisition.jsx:360`, `Admin/components/TableComponent.jsx:1150` | list Delete ?reason=<text> (inventory lists use DELETE, not PUT status 3); = cancel with ?reason (no delete on platform: kept as cancelled, GET still answers it) |
| mapped (S5a) | POST | `/inventory/material-requisition/:id/amend` | `modules/inventory/pages/MaterialRequisition.jsx:81` | svc materialRequisitionService.amend; 400 "Amending a cancelled MR is not on the platform yet"; S5a: a cancelled MR amended into a new draft linked from it |
| mapped (S2) | POST | `/inventory/material-requisition/:id/approve` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:347` | svc materialRequisitionService.approve; body {comment}; = review with every open line approved; own MR 403 in the current words |
| mapped (S2) | POST | `/inventory/material-requisition/:id/cancel` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:440`, `modules/inventory/pages/MaterialRequisition.jsx:99` | svc materialRequisitionService.cancel |
| mapped (S2) | POST | `/inventory/material-requisition/:id/close` | `modules/inventory/pages/MaterialRequisition.jsx:76` | svc materialRequisitionService.close |
| mapped (S2) | GET | `/inventory/material-requisition/:id/connections` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:165` | svc materialRequisitionService.getConnections; Job Card, RFQs, POs, their GRNs; gate entries / issues / movements none |
| mapped (S2) | GET | `/inventory/material-requisition/:id/decision-locks` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:500` | svc materialRequisitionService.getDecisionLocks; decisions taken locked ("Edit decisions … not on the platform yet"); held / undecided lines free; selfLocked from the own right |
| mapped (S5c) | GET | `/inventory/material-requisition/:id/earlier-rfq` | `modules/inventory/pages/VendorRFQForm.jsx:506` | svc materialRequisitionService.earlierRfq; null for job / advance MRs; S5c: the earlier RFQ in full (compat-earlier-rfq.controller: why — the return and debit note / the main MR —, the RFQ, who was asked, every quote, the review's choice, the POs after and their receipts; rates only with rfq_read, the debit note's money only with debitNote_read) |
| mapped (S2) | POST | `/inventory/material-requisition/:id/reject` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:348` | svc materialRequisitionService.reject; = review with every open line rejected (reason required) |
| mapped (S2) | POST | `/inventory/material-requisition/:id/rejected-lines` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:283` | svc materialRequisitionService.resolveRejectedLines; accept → accept-rejection; resubmit not on platform (400) |
| mapped (S5a) | POST | `/inventory/material-requisition/:id/reopen` | `modules/inventory/pages/MaterialRequisition.jsx:77` | svc materialRequisitionService.reopen; 400; S5a: a closed MR approved again |
| mapped (S2) | POST | `/inventory/material-requisition/:id/review-lines` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:390` | svc materialRequisitionService.reviewLines; lines {decision approved/hold/rejected, approvedQty} → review decisions; reviewVersion checked against reviewHistory ("was just … by …") |
| mapped (S2) | PUT | `/inventory/material-requisition/:id/review-lines/edit` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:614` | svc materialRequisitionService.editDecisions; held / undecided lines decided again; changing a decision taken → 400 not on platform |
| mapped (S2) | GET | `/inventory/material-requisition/:id/rfq-plan` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:157`, `modules/inventory/pages/VendorRFQForm.jsx:411` | svc materialRequisitionService.getRfqPlan; from the line figures + projected stock (need, toBuy, toRfq, sendPending) |
| mapped (S5a) | POST | `/inventory/material-requisition/:id/send-back` | `modules/inventory/pages/VendorRFQPage.jsx:85` | svc materialRequisitionService.sendBack; 400; S5a: the buyer sends approved lines back to Review (reason; refused while an RFQ / PO buys them) |
| mapped (S2) | POST | `/inventory/material-requisition/:id/send-for-rfq` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:408` | svc materialRequisitionService.sendForRfq; body {lineIds?}; 409 → 400 ("Nothing to buy …") |
| mapped (S5c) | GET | `/inventory/material-requisition/:id/shortfall-sourcing` | `modules/inventory/components/OldQuotesPoDialog.jsx:24`, `modules/inventory/pages/VendorRFQForm.jsx:493` | svc materialRequisitionService.shortfallSourcing; {applies:false} for job / advance MRs; S5c: RfqService.earlierQuoteOptions per line still to buy, grouped by quote on the earlier RFQ (the one asking most of the lines): need, rate, free, enough, total, cheapest first; never a debit-noted supplier; option quoteId = the quote the from-old-quote PO takes |
| mapped (S2) | POST | `/inventory/material-requisition/:id/submit` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:329`, `modules/inventory/pages/MaterialRequisition.jsx:127` | svc materialRequisitionService.submit; stale: 400 "Cannot submit MR in …"; raced: 409 "… was submitted in the meantime. Reload it." |
| mapped (S5a) | POST | `/inventory/material-requisition/:id/undo-send` | `modules/inventory/pages/MaterialRequisitionDoc.jsx:425` | svc materialRequisitionService.undoSend; 400; S5a: the approver takes back Send for RFQ (refused while an RFQ / PO buys the line) |
| mapped (S2) | GET | `/inventory/material-requisition/approved` | `modules/inventory/pages/MaterialIssueForm.jsx:173` | useMultipleDropdowns ?limit=500 (service getApproved unused) |
| mapped (S2) | GET | `/inventory/material-requisition/by-job-card/:jobCardId` | `modules/inventory/pages/MaterialRequisitionForm.jsx:268` | svc materialRequisitionService.getByJobCard |
| mapped (S2) | GET | `/inventory/material-requisition/dropdown-for-po` | `modules/inventory/pages/PurchaseOrderForm.jsx:110`, `modules/inventory/components/po/usePoEditor.js:163` | useMultipleDropdowns (service getDropdownForPO itself unused); approved MRs with something to RFQ, itemsNeedingPO |
| mapped (S2) | GET | `/inventory/material-requisition/free-stock` | `modules/inventory/pages/MaterialRequisitionForm.jsx:440` | svc materialRequisitionService.getFreeStock; query params passed through; ReservationService.allocation at the default plant; right MR_READERS |
| mapped (S2) | POST | `/inventory/material-requisition/from-job-card/:jobCardId` | `modules/process_approval/pages/JobCardGenerateForm.jsx:3335` | svc materialRequisitionService.createFromJobCard; JobCardService.raiseMr (paper + process inks) |
| mapped (S2) | GET | `/inventory/material-requisition/job-card-lines/:jobCardId` | `modules/inventory/pages/MaterialRequisitionForm.jsx:300` | svc materialRequisitionService.jobCardLines; JobCardService.materials |
| mapped (S5c) | GET | `/inventory/material-requisition/order-increase/:sobId` | `modules/inventory/components/OrderIncreasePanel.jsx:31` | svc materialRequisitionService.orderIncrease; left unmapped: the platform grows the Job Card itself (POST /admin/job-cards/:id/order-increase; undone by cancelling its MR); the SOB panel hides on 404 |
| mapped (S5c) | POST | `/inventory/material-requisition/order-increase/:sobId` | `modules/inventory/components/OrderIncreasePanel.jsx:99` | svc materialRequisitionService.applyOrderIncrease; left unmapped (see GET) |
| mapped (S5c) | POST | `/inventory/material-requisition/order-increase/:sobId/undo` | `modules/inventory/components/OrderIncreasePanel.jsx:52` | svc materialRequisitionService.undoOrderIncrease; left unmapped (see GET) |
| mapped (S2) | GET | `/inventory/material-requisition/review-queue` | `modules/inventory/listConfigs.js:325` | Inventory > Review list (MaterialReview.jsx:170) ?reviewStatus=pending\|approved\|rejected\|all; reviewStatus → the platform review tabs |
| mapped (S2) | GET | `/inventory/material-requisition/review-stats` | `modules/inventory/listConfigs.js:329`, `modules/inventory/pages/MaterialReview.jsx:61` | svc materialRequisitionService.getReviewStats; KPI cards of Inventory > Review; right MR_READERS (platform counts) |
| mapped (S2) | POST | `/inventory/material-requisition/simple-from-job-card/:jobCardId` | `modules/process_approval/components/JobCardDetailsPopup.jsx:349`, `modules/process_approval/pages/JobCardGenerate.jsx:169` | svc materialRequisitionService.createSimpleFromJobCard; JobCardService.raiseMr |
| mapped (S2) | GET | `/inventory/material-requisition/stats` | `modules/inventory/listConfigs.js:321`, `modules/inventory/pages/MaterialRequisition.jsx:120` | svc materialRequisitionService.getStats |

### Quotation review (CS)

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/quotation-review` | `modules/inventory/listConfigs.js:345` | Quotation Review list (QuotationReview.jsx:88) ?status=<view> (omitted for all); quotationReviewService.getAll itself unused |
| mapped (S2) | GET | `/inventory/quotation-review/:id` | `modules/inventory/pages/QuotationReviewDoc.jsx:96` | svc quotationReviewService.getById; cs.history from the review's change documents |
| mapped (S2) | POST | `/inventory/quotation-review/:id/cancel` | `modules/inventory/pages/QuotationReviewDoc.jsx:191` | svc quotationReviewService.cancel |
| mapped (S5c) | POST | `/inventory/quotation-review/:id/drop-award` | `modules/inventory/pages/QuotationReviewDoc.jsx:319`, `modules/inventory/pages/QuotationReviewDoc.jsx:370` | svc quotationReviewService.dropAward; 400: nothing is dropped or re-awarded on a review (owner decision); S5c: QuotationReviewService.dropAward (POST /admin/quotation-reviews/:id/drop-award): { purchaseOrderId | quoteId, reason } → what the cancelled PO left released back to the MR; nothing chosen any more: pending review again; the failed supplier awardWithdrawn, never selected again |
| mapped (S5c) | GET | `/inventory/quotation-review/:id/fallback-options` | `modules/inventory/pages/QuotationReviewDoc.jsx:317`, `modules/inventory/pages/QuotationReviewDoc.jsx:368` | svc quotationReviewService.fallbackOptions; ?purchaseOrderId= or ?fromQuoteId=; 400, as drop-award; S5c: QuotationReviewService.fallbackOptions (GET /admin/quotation-reviews/:id/fallback-options): { open, options } in the RFQ line's unit, cheapest first, never a failed supplier |
| mapped (S5c) | POST | `/inventory/quotation-review/:id/reaward` | `modules/inventory/pages/QuotationReviewDoc.jsx:318`, `modules/inventory/pages/QuotationReviewDoc.jsx:369` | svc quotationReviewService.reaward; 400, as drop-award; S5c: QuotationReviewService.reaward (POST /admin/quotation-reviews/:id/reaward): the open quantity to another supplier's current, valid quote that can take it; the review selected again (Send for PO) |
| mapped (S2) | POST | `/inventory/quotation-review/:id/select` | `modules/inventory/pages/QuotationReviewDoc.jsx:185`, `modules/inventory/pages/QuotationReviewDoc.jsx:186` | svc quotationReviewService.select; { quoteId } or { awards } → award per RFQ line (by supplier); a new selection replaces the earlier one |
| mapped (S2) | POST | `/inventory/quotation-review/:id/send-back` | `modules/inventory/pages/QuotationReviewDoc.jsx:190` | svc quotationReviewService.sendBack |
| mapped (S2) | POST | `/inventory/quotation-review/:id/send-for-po` | `modules/inventory/pages/QuotationReviewDoc.jsx:202` | svc quotationReviewService.sendForPo; purchaseOrders: { _id, poNumber, poStatus, supplier, totalAmount } (the PO area answers the PO itself) |
| mapped (S2) | POST | `/inventory/quotation-review/:id/undo-selection` | `modules/inventory/pages/QuotationReviewDoc.jsx:189` | svc quotationReviewService.undoSelection; every line undone with the reason (platform addition: QuotationReviewService.undo remark) |
| mapped (S2) | GET | `/inventory/quotation-review/counts` | `modules/inventory/listConfigs.js:352`, `modules/inventory/pages/QuotationReview.jsx:41` | svc quotationReviewService.getCounts |
| mapped (S2) | POST | `/inventory/rfq/:rfqId/send-for-review` | `modules/inventory/pages/VendorRFQDoc.jsx:285` | svc quotationReviewService.sendFromRfq |

### RFQ

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/rfq` | `modules/inventory/listConfigs.js:333`, `modules/inventory/listConfigs.js:296` | RFQ list (VendorRFQPage.jsx:361) ?rfqStatus=<csv>&inReview=exclude; KPI: ?rfqStatus=waiting_for_rfq&limit=1 (reads pagination.total); CancelledRecords list; waiting rows (?rfqStatus=waiting_for_rfq, and the list without rfqStatus) from the platform's Waiting to buy, one per MR and item type, first; inReview=exclude needs nothing (sent_for_review is its own platform status) |
| mapped (S5c) | POST | `/inventory/rfq` | `modules/inventory/pages/VendorRFQForm.jsx:613` | svc vendorRFQService.create; lines by the MR line index / id (asked in another unit: converted to stock units); one line for several MRs (sources): S5c, asked as one RFQ line per MR line with its own quantity (SAP: an RFQ item references one requisition item); payment terms net_30 unless chosen (the current app's default) |
| mapped (S2) | GET | `/inventory/rfq/:id` | `modules/inventory/pages/VendorRFQDoc.jsx:120`, `modules/inventory/pages/VendorRFQForm.jsx:368` | svc vendorRFQService.getById; suppliers[]._id = the supplier's legacy id (one row per RFQ and supplier); quoteId = the quote document (QT), kept by its revisions; awards / quotationReview from its live review |
| mapped (S2) | PUT | `/inventory/rfq/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/pages/VendorRFQForm.jsx:614` | CancelledRecords revoke; svc vendorRFQService.update; a draft only; the CancelledRecords revoke ({ status }) is 400 not on platform |
| mapped (S2) | DELETE | `/inventory/rfq/:id` | `modules/inventory/pages/VendorRFQPage.jsx:382`, `modules/inventory/pages/VendorRFQDoc.jsx:231` | list Delete ?reason=; svc vendorRFQService.delete; the platform keeps every RFQ: cancelled with the reason; S5c: a draft is deleted (RfqService.deleteDraft: kept, cancelled "Deleted while a draft", its deletion flag, migration 0075; 404 and off the lists after), a sent RFQ cancelled with the reason |
| mapped (S2) | POST | `/inventory/rfq/:id/cancel` | `modules/inventory/pages/VendorRFQPage.jsx:117` | svc vendorRFQService.cancel |
| mapped (S2) | PATCH | `/inventory/rfq/:id/deadline` | `modules/inventory/components/SupplierResponsesPanel.jsx:276` | svc vendorRFQService.changeDeadline; only PATCH call in the app besides notifications; the platform keeps the day of validUntil |
| not needed (S5c) | POST | `/inventory/rfq/:id/drop-award` | `modules/inventory/components/RfqFallbackPanel.jsx:92` | svc vendorRFQService.dropAward; 400: a cancelled PO's quantity goes back to its MR (owner decision); S5c: owner rule 2026-10-25 (quotation-review-cs): with Quotation Review the reviewer decides on open awards (/quotation-review/:id/drop-award); 400 "On RFQ-… the supplier is selected in Quotation Review: send it for review (CS-…)." as the current app |
| not needed (S5c) | GET | `/inventory/rfq/:id/fallback-options` | `modules/inventory/components/RfqFallbackPanel.jsx:82` | svc vendorRFQService.fallbackOptions; ?purchaseOrderId= or ?fromQuoteId=; 400, as drop-award; S5c: owner rule 2026-10-25: the review's (/quotation-review/:id/fallback-options); 400 as drop-award |
| not needed (S5c) | POST | `/inventory/rfq/:id/generate-po` | `modules/inventory/pages/VendorRFQDoc.jsx:271` | svc vendorRFQService.generatePO; 400 "On RFQ-… the supplier is selected in Quotation Review": Send for PO is the review's; S5c: owner rule 2026-10-25 (quotation-review-cs): the supplier is selected, undone and sent for PO on the Quotation Review only (the current app with review on refuses these the same way) |
| mapped (S2) | POST | `/inventory/rfq/:id/quote` | `modules/inventory/pages/VendorRFQDoc.jsx:243` | svc vendorRFQService.recordQuote; lines by rfqItemId / rfqItemIndex; GST 18% when none given (the current model's default); an expired validity is refused by the platform (the current app recorded it with a warning) |
| mapped (S2) | POST | `/inventory/rfq/:id/quotes/:quoteId/extend` | `modules/inventory/pages/VendorRFQDoc.jsx:265` | svc vendorRFQService.extendQuote; accepts the supplier's open extension request (asked on its link); none open: 400 not on platform |
| mapped (S2) | POST | `/inventory/rfq/:id/quotes/:quoteId/remove` | `modules/inventory/pages/VendorRFQDoc.jsx:258` | svc vendorRFQService.removeQuote |
| mapped (S5c) | POST | `/inventory/rfq/:id/quotes/:quoteId/request-extension` | `modules/inventory/pages/VendorRFQDoc.jsx:260` | svc vendorRFQService.requestExtension; 400: the supplier asks on its quote link; S5c: QuoteExtensionService.askSupplier (POST /admin/rfqs/:id/quotes/:quoteDocId/ask-extension): the supplier emailed a new quote link (RFQ.extension_asked, quote_extension_ask), where it asks for the date; the buyer accepts or refuses it (extend / extension-requests); in the quote's and RFQ's change documents; email off: "Could not email … record the extension here." 400 |
| not needed (S5c) | POST | `/inventory/rfq/:id/reaward` | `modules/inventory/components/RfqFallbackPanel.jsx:91` | svc vendorRFQService.reaward; 400, as drop-award; S5c: owner rule 2026-10-25: the review's (/quotation-review/:id/reaward); 400 as drop-award |
| mapped (S2) | POST | `/inventory/rfq/:id/remind` | `modules/inventory/components/SupplierResponsesPanel.jsx:200` | svc vendorRFQService.remind; RfqReminderService (where each supplier was reached) |
| not needed (S5c) | POST | `/inventory/rfq/:id/select-quote` | `modules/inventory/pages/VendorRFQDoc.jsx:252`, `modules/inventory/pages/VendorRFQDoc.jsx:253` | svc vendorRFQService.selectQuote; 400 "On RFQ-… the supplier is selected in Quotation Review: send it for review (CS-…)."; S5c: owner rule 2026-10-25 (quotation-review-cs): the supplier is selected, undone and sent for PO on the Quotation Review only (the current app with review on refuses these the same way) |
| mapped (S2) | POST | `/inventory/rfq/:id/send` | `modules/inventory/pages/VendorRFQDoc.jsx:223` | svc vendorRFQService.send; sendVia is not a platform choice: each quote link goes by email / WhatsApp wherever set up |
| mapped (S2) | POST | `/inventory/rfq/:id/suppliers` | `modules/inventory/components/AddRfqSupplierDialog.jsx:126` | svc vendorRFQService.addSuppliers |
| mapped (S2) | GET | `/inventory/rfq/:id/suppliers/:entryId/link` | `modules/inventory/components/SupplierResponsesPanel.jsx:178`, `modules/inventory/components/SupplierResponsesPanel.jsx:186` | svc vendorRFQService.getSupplierLink; the raw link from its RFQ.quote_link event while it still works (the platform keeps its hash); else 400 "create a new one" |
| mapped (S2) | POST | `/inventory/rfq/:id/suppliers/:entryId/regenerate-link` | `modules/inventory/components/SupplierResponsesPanel.jsx:249` | svc vendorRFQService.regenerateSupplierLink; RfqService.resendLink (a new link, the earlier one stops) |
| mapped (S2) | POST | `/inventory/rfq/:id/suppliers/:entryId/resend` | `modules/inventory/components/SupplierResponsesPanel.jsx:217` | svc vendorRFQService.resendEmail; RfqService.resendLink: always a new link on the platform |
| mapped (S2) | POST | `/inventory/rfq/:id/suppliers/:entryId/whatsapp` | `modules/inventory/components/SupplierResponsesPanel.jsx:210` | svc vendorRFQService.sendWhatsApp; resendLink while WhatsApp is on; off: 400 with the reason |
| mapped (S2) | POST | `/inventory/rfq/:id/suppliers/:entryId/withdraw` | `modules/inventory/components/SupplierResponsesPanel.jsx:236` | svc vendorRFQService.withdrawSupplier; the platform requires the reason |
| not needed (S5c) | POST | `/inventory/rfq/:id/undo-selection` | `modules/inventory/pages/VendorRFQDoc.jsx:230` | svc vendorRFQService.undoSelection; 400, as select-quote (the review undoes); S5c: owner rule 2026-10-25 (quotation-review-cs): the supplier is selected, undone and sent for PO on the Quotation Review only (the current app with review on refuses these the same way) |
| mapped (S2) | GET | `/inventory/rfq/email-status` | `modules/inventory/components/PoSupplierPanel.jsx:102`, `modules/inventory/components/SupplierResponsesPanel.jsx:138` | svc vendorRFQService.getEmailStatus; from the mail / WhatsApp transports and PUBLIC_APP_URL |
| mapped (S2) | PUT | `/inventory/rfq/quote/:quoteId` | `modules/inventory/pages/VendorRFQDoc.jsx:239` | svc vendorRFQService.updateQuote; recorded as the supplier's next revision (number kept) |
| mapped (S2) | GET | `/inventory/rfq/ready-for-rfq` | `modules/inventory/pages/VendorRFQForm.jsx:154` | useMultipleDropdowns ?limit=200 (no cache); from Waiting to buy, one per MR |
| mapped (S2) | GET | `/inventory/rfq/stats` | `modules/inventory/listConfigs.js:294` | svc vendorRFQService.getStats; from the list's tab counts; vendorSelected 0 (chosen on the review) |

### Purchase order (PO)

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/purchase-order` | `modules/inventory/listConfigs.js:356` | PO list (PurchaseOrderPage.jsx:311); Overdue view adds ?overdue=true; others filter via ?filter=; CancelledRecords list; → InventoryListsService.pos (PO_VIEWS filter → status words / onHold, ?overdue, search → q); rows with their lines |
| mapped (S2) | POST | `/inventory/purchase-order` | `modules/inventory/pages/PurchaseOrderForm.jsx:863` | svc purchaseOrderService.create; 400: a direct PO is not on the platform (POs come from a quotation review or an earlier quote); S2: the platform's direct PO (POST /admin/purchase-orders, source direct, lead decision 2026-10-31) |
| mapped (S2) | GET | `/inventory/purchase-order/:id` | `modules/inventory/pages/PurchaseOrderDoc.jsx:151`, `modules/inventory/pages/PurchaseOrderForm.jsx:321` | svc purchaseOrderService.getById; → PoService.get + supplier, MRs, RFQ, review, GRNs, users, outbound messages; revision 0, no approval / confirmation |
| mapped (S2) | PUT | `/inventory/purchase-order/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/components/po/poForm.js:193` | CancelledRecords revoke; svc purchaseOrderService.update; → PoService.update (expectedDeliveryDate, modeOfTransport, remarks, charges, lowered lines by _id; locked terms / rates refused; lines not added / removed). CancelledRecords revoke: refused (only a draft is edited) |
| mapped (S5a) | DELETE | `/inventory/purchase-order/:id` | `modules/inventory/pages/PurchaseOrderPage.jsx:314`, `modules/inventory/pages/PurchaseOrderDoc.jsx:280` | list Delete ?reason=; svc purchaseOrderService.delete; 400: cancel the draft instead (the platform deletes no document); S5a: a draft deleted (deletion flag, cancelled "Deleted while a draft") |
| mapped (S5a) | POST | `/inventory/purchase-order/:id/amend` | `modules/inventory/pages/PurchaseOrderPage.jsx:141`, `modules/inventory/pages/PurchaseOrderForm.jsx:841` | svc purchaseOrderService.amend; 400: no PO amendment on the platform; S5a: a cancelled PO copied into a new draft, within the RFQ plan |
| not needed (S5a) | POST | `/inventory/purchase-order/:id/approve` | `modules/inventory/pages/PurchaseOrderDoc.jsx:267` | svc purchaseOrderService.approve; 400: no PO approval (UNMAPPED purchaseOrder_approve); S5a decision: no PO approval (owner decision 2026-10-23: the supplier, rates and terms were decided at the RFQ; submit approves at once) |
| mapped (S2) | POST | `/inventory/purchase-order/:id/cancel` | `modules/inventory/components/PoSupplierPanel.jsx:232`, `modules/inventory/pages/PurchaseOrderPage.jsx:113` | svc purchaseOrderService.cancel; → PoService.cancel |
| mapped (S5a) | POST | `/inventory/purchase-order/:id/discard-revision` | `modules/inventory/pages/PurchaseOrderDoc.jsx:279`, `modules/inventory/pages/PurchaseOrderForm.jsx:481` | svc purchaseOrderService.discardRevision; 400: no PO revisions on the platform; S5a: back to the version last sent |
| mapped (S2) | POST | `/inventory/purchase-order/:id/hold` | `modules/inventory/pages/PurchaseOrderDoc.jsx:275` | svc purchaseOrderService.hold; → PoService.hold; the current toasts |
| mapped (S5c) | GET | `/inventory/purchase-order/:id/pdf` | `modules/inventory/components/PoSupplierPanel.jsx:58`, `modules/inventory/components/PoSupplierPanel.jsx:143` | raw fetch() + Bearer, blob; ?version=<revision>; svc purchaseOrderService.downloadPdf; raw fetch(); raw fetch() with Bearer header, saved as blob (PoSupplierPanel.jsx:58 adds ?version=<revision>); → DocumentPdfService.po; ?version other than 0: 404 (no revisions); S5c: ?version=<revision> an earlier version as it was sent (its po_versions copy: lines, rates, terms, charges, amounts, the supplier as sent), filename <number>-R<n>.pdf after revision 0; a version never sent 404 |
| not needed (S5a) | POST | `/inventory/purchase-order/:id/reject` | `modules/inventory/pages/PurchaseOrderDoc.jsx:268` | svc purchaseOrderService.reject; 400: no PO approval; S5a decision: no PO approval (owner decision 2026-10-23) |
| mapped (S2) | POST | `/inventory/purchase-order/:id/remind-delivery` | `modules/inventory/pages/PurchaseOrderDoc.jsx:277` | svc purchaseOrderService.remindDelivery; → PoService.remindDelivery |
| mapped (P4) | POST | `/inventory/purchase-order/:id/reopen` | `modules/inventory/pages/PurchaseOrderDoc.jsx` | svc purchaseOrderService.reopen; → PoService.reopen: ERPNext's Re-open after Close (purchaseOrder_update), back to the status its figures give. The current app's "send a declined PO again" is gone (suppliers never decline POs, owner decision 2026-10-28) |
| new (P4) | POST | `/inventory/purchase-order/:id/close` | `modules/inventory/pages/PurchaseOrderDoc.jsx` | svc purchaseOrderService.close; → PoService.close: ERPNext's Status › Close, { reason } (purchaseOrder_update); refused while a GRN, gate entry or return replacement is open on it |
| mapped (S2) | POST | `/inventory/purchase-order/:id/resend-email` | `modules/inventory/components/PoSupplierPanel.jsx:163` | svc purchaseOrderService.resendEmail; → PoResendService.resend (email, cc) |
| mapped (S2) | POST | `/inventory/purchase-order/:id/resend-whatsapp` | `modules/inventory/components/PoSupplierPanel.jsx:146` | svc purchaseOrderService.resendWhatsApp; → PoResendService.resend (whatsapp) |
| mapped (S2) | POST | `/inventory/purchase-order/:id/resume` | `modules/inventory/pages/PurchaseOrderDoc.jsx:278` | svc purchaseOrderService.resume; → PoService.resume |
| mapped (S5a) | POST | `/inventory/purchase-order/:id/revise` | `modules/inventory/components/PoSupplierPanel.jsx:220`, `modules/inventory/pages/PurchaseOrderDoc.jsx:270` | svc purchaseOrderService.revise; 400: no PO revisions on the platform; S5a: a revision prepared on the sent PO, sent as the next version (po_versions) |
| mapped (S2) | POST | `/inventory/purchase-order/:id/send-to-vendor` | `modules/inventory/pages/PurchaseOrderDoc.jsx:282`, `modules/inventory/pages/PurchaseOrderForm.jsx:902` | svc purchaseOrderService.sendToVendor; → PoService.send (sendVia manual / email / whatsapp, cc); the number given now |
| mapped (S5a) | POST | `/inventory/purchase-order/:id/short-close` | `modules/inventory/pages/PurchaseOrderDoc.jsx:320`, `modules/inventory/pages/PurchaseOrderPage.jsx:133` | svc purchaseOrderService.shortClose; 400: a PO is closed short only by its purchase return there; S5a: SAP delivery completed, with a reason |
| mapped (S5a) | POST | `/inventory/purchase-order/:id/submit` | `modules/inventory/pages/PurchaseOrderForm.jsx:865` | svc purchaseOrderService.submit; 400: the number is given on send (no separate submit); S5a: no PO approval (owner decision 2026-10-23): the draft answered as it stands |
| mapped (S5a) | GET | `/inventory/purchase-order/:id/supplier-link` | `modules/inventory/components/PoSupplierPanel.jsx:170`, `modules/inventory/components/PoSupplierPanel.jsx:175` | svc purchaseOrderService.getSupplierLink; 400: the link goes with the PO's email / WhatsApp (kept as a hash); owner question: a buyer's copy-link; S5a: a new link for a PO sent and not finished |
| mapped (S2) | GET | `/inventory/purchase-order/dropdown-for-grn` | `modules/inventory/pages/GoodsReceiptNoteForm.jsx:163`, `modules/inventory/pages/GateEntryForm.jsx:57` | useMultipleDropdowns (all POs open for receipt); svc purchaseOrderService.getDropdownForGRN; → InventoryListsService.pos (sent, partly received, not on hold) + lines; bare array |
| mapped (S5c) | POST | `/inventory/purchase-order/from-mr` | `modules/inventory/pages/PurchaseOrderDoc.jsx:297` | svc purchaseOrderService.createFromMr; S5c: PoProposalService.create (POST /admin/purchase-orders/from-mr): { materialRequisition, itemType, expected } → 201 the draft PO; without the preview's fingerprint 400, a changed draft 409 (the screen reloads the preview); owner decision 2026-10-25 |
| mapped (S5c) | POST | `/inventory/purchase-order/from-mr/preview` | `modules/inventory/pages/PurchaseOrderDoc.jsx:160` | svc purchaseOrderService.previewFromMr; S5c: PoProposalService.preview (POST /admin/purchase-orders/from-mr/preview): { po (the current shape, unsaved: made in a savepoint rolled back), supplierName, supplierReason, fingerprint }; supplier: the last purchase, else the supplier master (no rate contracts on the platform) |
| mapped (S2) | POST | `/inventory/purchase-order/from-old-quote` | `modules/inventory/components/OldQuotesPoDialog.jsx:38` | svc purchaseOrderService.fromOldQuote; → EarlierQuotePoService.create { mrId, quoteId } |
| mapped (S2) | GET | `/inventory/purchase-order/prefill/:mrId` | `modules/inventory/components/po/poForm.js:224`, `modules/inventory/components/po/usePoEditor.js:262` | svc purchaseOrderService.prefillFromMr; ?itemType= optional; 400: no direct PO; S2: the MR lines approved, sent for RFQ, with something to buy (toRfq) |
| mapped (S2) | GET | `/inventory/purchase-order/stats` | `modules/inventory/listConfigs.js:360`, `modules/inventory/pages/PurchaseOrderPage.jsx:82` | svc purchaseOrderService.getStats; → InventoryListsService.poCounts (the current keys + views) |

### Gate entry

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S5b) | GET | `/inventory/gate-entries` | `modules/inventory/listConfigs.js:398`, `modules/inventory/pages/GoodsReceiptNoteForm.jsx:427` | Gate entry list (GateEntry.jsx:37) ?entryStatus=<csv>; svc gateEntryService.getAll; query params passed through (?entryStatus=… from the list); S5b: GateEntryService.list (?entryStatus one or a list, ?search, ?unordered); pagination with pages |
| mapped (S5b) | POST | `/inventory/gate-entries` | `modules/inventory/pages/GateEntryForm.jsx:83` | svc gateEntryService.create; S5b: GateEntryService.create (a PO's lines by poItemId, or typed unordered lines; no PO: the default plant); clientRequestId not kept |
| mapped (S5b) | GET | `/inventory/gate-entries/:id` | `modules/inventory/pages/GateEntryForm.jsx:42` | svc gateEntryService.getById; S5b: GateEntryService.get |
| mapped (S5b) | PUT | `/inventory/gate-entries/:id` | `modules/inventory/pages/GateEntryForm.jsx:83` | svc gateEntryService.update; S5b: GateEntryService.update (open entries only) |
| mapped (S5b) | POST | `/inventory/gate-entries/:id/cancel` | `modules/inventory/pages/GateEntryForm.jsx:181` | svc gateEntryService.cancel; S5b: GateEntryService.cancel (reason ≥ 5) |
| mapped (S5b) | POST | `/inventory/gate-entries/:id/link-po` | `modules/inventory/pages/GateEntryForm.jsx:97` | svc gateEntryService.linkPo; S5b: GateEntryService.linkPo (the supplier's own PO; every line on it) |
| mapped (S5b) | POST | `/inventory/gate-entries/:id/return` | `modules/inventory/pages/GateEntryForm.jsx:180` | svc gateEntryService.returnAtGate; S5b: GateEntryService.returnAtGate (reason ≥ 5) |
| mapped (S5b) | GET | `/inventory/gate-entries/counts` | `modules/inventory/listConfigs.js:402` | svc gateEntryService.getCounts; S5b: GateEntryService.counts |

### GRN + Quality check (QC)

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/grn` | `modules/inventory/listConfigs.js:372`, `modules/inventory/listConfigs.js:381` | GRN list (GoodsReceiptNote.jsx:240) and Quality Check list (QualityCheck.jsx:63, same endpoint, ?filter on grnStatus); CancelledRecords list; S2: filter grnStatus / qcSubmittedAt / retestPending / purchaseOrder / supplier read; S5b: qc_passed / qc_failed are a QC recorded and not posted |
| mapped (S2) | POST | `/inventory/grn` | `modules/inventory/pages/GoodsReceiptNoteForm.jsx:637` | svc grnService.create; S2: one storage location per GRN; transporter, driver, supplier invoice, lot, packages not kept; S5b: gateEntry taken (GateEntryService.claimForGrn; its challan fills what is not given), attachments / dcChallan uploads attached; items[].countedStockQty: the sheets counted of paper bought by the Kg / Ream (catch weight, owner 2026-11-03), answered with expectedStockQty and countDifference; stockValue then shows the counted quantity at the weight's value |
| mapped (S2) | GET | `/inventory/grn/:id` | `modules/inventory/pages/GoodsReceiptNoteDoc.jsx:97`, `modules/inventory/pages/GoodsReceiptNoteForm.jsx:281` | svc grnService.getById; S2: lines in the PO unit, stockValue, afterQc |
| mapped (S2) | PUT | `/inventory/grn/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/pages/GoodsReceiptNoteForm.jsx:634` | CancelledRecords revoke; svc grnService.update; S2: a draft edited; restoring a cancelled GRN 400 |
| mapped (S2) | DELETE | `/inventory/grn/:id` | `modules/inventory/pages/GoodsReceiptNote.jsx:245` | list Delete ?reason=; S2: a draft only, cancelled on the platform |
| mapped (S5b) | POST | `/inventory/grn/:id/amend` | `modules/inventory/pages/GoodsReceiptNote.jsx:55`, `modules/inventory/pages/GoodsReceiptNoteDoc.jsx:119` | svc grnService.amend; S5b: GrnService.amend (a new draft for the same delivery, numbered from the range; the gate entry taken again) |
| mapped (S2) | POST | `/inventory/grn/:id/cancel` | `modules/inventory/pages/GoodsReceiptNote.jsx:81`, `modules/inventory/pages/GoodsReceiptNoteDoc.jsx:138` | svc grnService.cancel; S2: before the QC only |
| mapped (S2) | POST | `/inventory/grn/:id/complete-qc` | `modules/inventory/pages/QualityCheckDoc.jsx:221` | svc grnService.completeQC; S2: PO unit → stock units; S5b: posted at once when the inspector holds grn_post (posted: true), else QC passed / failed, not posted (posted: false, postError) |
| mapped (S5b) | POST | `/inventory/grn/:id/post` | `modules/inventory/pages/QualityCheckDoc.jsx:242` | svc grnService.post; S5b: GrnService.post (grn_post; a QC passed / failed GRN; never twice) |
| mapped (S5b) | POST | `/inventory/grn/:id/reset-qc` | `modules/inventory/pages/QualityCheckDoc.jsx:241` | svc grnService.resetQC; S5b: GrnService.resetQc (QC passed / failed, not posted: the round set aside, kept as recorded) |
| not needed (S5b) | POST | `/inventory/grn/:id/skip-qc` | `modules/inventory/pages/QualityCheckDoc.jsx:240` | svc grnService.skipQC; every receipt is inspected on the platform (grn_skip_qc is read in as grn_qc, data-move rule); answers the current refusal "needs a quality check; it cannot be skipped" |
| mapped (S2) | POST | `/inventory/grn/:id/submit-qc` | `modules/inventory/pages/GoodsReceiptNote.jsx:65`, `modules/inventory/pages/GoodsReceiptNoteDoc.jsx:136` | svc grnService.submitQC; S2: sendToQc |
| mapped (S2) | GET | `/inventory/grn/counts` | `modules/inventory/listConfigs.js:376`, `modules/inventory/listConfigs.js:385` | svc grnService.getCounts; status button counts of GRN and Quality Check lists; S2: every current code; retestPending, sentToQc |

### Purchase return

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/purchase-return` | `modules/inventory/listConfigs.js:364` | Purchase return list (PurchaseReturn.jsx:68); CancelledRecords list; S2: filter returnStatus / grn / purchaseOrder / supplier read |
| mapped (S2) | GET | `/inventory/purchase-return/:id` | `modules/inventory/pages/QualityCheckDoc.jsx:148` | svc purchaseReturnService.getById |
| not needed (S5b) | PUT | `/inventory/purchase-return/:id` | `modules/reports/pages/CancelledRecords.jsx:1444` | only caller is CancelledRecords revoke (purchaseReturnService.update unused); only caller is CancelledRecords revoke: a purchase return is never deleted on the platform (data-move rule), so none is brought back (400) |
| mapped (S5b) | POST | `/inventory/purchase-return/:id/cancel` | `modules/inventory/pages/PurchaseReturnDoc.jsx:285` | svc purchaseReturnService.cancel; S5b: { reason, disposition: kept | scrapped } → PurchaseReturnService.review of every line (keep all / scrap all; the return closes); a sent return refused in the current words |
| mapped (S2) | POST | `/inventory/purchase-return/:id/decision` | `modules/inventory/pages/PurchaseReturnDoc.jsx:268` | svc purchaseReturnService.recordDecision; S2: type → decision; byName not kept |
| mapped (S2) | GET | `/inventory/purchase-return/:id/full` | `modules/inventory/pages/PurchaseReturnDoc.jsx:164` | svc purchaseReturnService.getFull |
| mapped (S2) | POST | `/inventory/purchase-return/:id/goods-returned` | `modules/inventory/pages/PurchaseReturnDoc.jsx:274` | svc purchaseReturnService.recordGoodsReturned; S2: dispatch; transporter not kept |
| mapped (S2) | POST | `/inventory/purchase-return/:id/remind` | `modules/inventory/pages/PurchaseReturnDoc.jsx:246` | svc purchaseReturnService.remind |
| mapped (S2) | POST | `/inventory/purchase-return/:id/resend-email` | `modules/inventory/pages/PurchaseReturnDoc.jsx:245` | svc purchaseReturnService.resendEmail |
| not on platform (S5b) | POST | `/inventory/purchase-return/:id/resolve-supplier-dispute` | `modules/inventory/pages/PurchaseReturnDoc.jsx:306` | svc purchaseReturnService.resolveSupplierDispute; the supplier disputes a rejection on its return page (supplier-link), which is not built: 400 |
| mapped (S2) | POST | `/inventory/purchase-return/:id/retest-result` | `modules/inventory/pages/QualityCheckDoc.jsx:168` | svc purchaseReturnService.retestResult; S2: grn_qc |
| mapped (S2) | POST | `/inventory/purchase-return/:id/review` | `modules/inventory/pages/PurchaseReturnDoc.jsx:743` | svc purchaseReturnService.review; S2: line unit → stock units |
| mapped (S2) | POST | `/inventory/purchase-return/:id/send-to-vendor` | `modules/inventory/pages/PurchaseReturnDoc.jsx:262` | svc purchaseReturnService.sendToVendor |
| not on platform (S5b) | GET | `/inventory/purchase-return/:id/supplier-link` | `modules/inventory/pages/PurchaseReturnDoc.jsx:232`, `modules/inventory/pages/PurchaseReturnDoc.jsx:241` | svc purchaseReturnService.getSupplierLink; the supplier's return page is not built on the platform (S5b left it): 400; returns go by email or by hand and staff record the decision |
| mapped (S5b) | POST | `/inventory/purchase-return/:id/switch-to-debit-note` | `modules/inventory/pages/PurchaseReturnDoc.jsx:295` | svc purchaseReturnService.switchToDebitNote; S5b: PurchaseReturnService.switchToDebitNote (reason ≥ 5; what is still owed is debited and re-ordered) |
| mapped (S2) | GET | `/inventory/purchase-return/counts` | `modules/inventory/listConfigs.js:368` | svc purchaseReturnService.getCounts |

### Debit note

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/debit-note` | `modules/inventory/listConfigs.js:422` | Debit note list (DebitNote.jsx:107); CancelledRecords list; S2: raised → accepted |
| mapped (S2) | GET | `/inventory/debit-note/:id` | `modules/inventory/pages/DebitNoteDoc.jsx:153` | svc debitNoteService.getById |
| mapped (S5b) | PUT | `/inventory/debit-note/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/pages/DebitNoteDoc.jsx:207` | CancelledRecords revoke; svc debitNoteService.update; S5b: remarks only (DebitNoteService.setRemarks; the allow-on-submit field); the CancelledRecords revoke refused (400) |
| mapped (S5b) | DELETE | `/inventory/debit-note/:id` | `modules/inventory/pages/DebitNote.jsx:110` | list Delete ?reason= (permission debitNote_update); S5b: refused in the current words: every debit note is raised from a purchase return (owner rule: no manual debit notes) |
| not needed (S5b) | POST | `/inventory/debit-note/:id/accept` | `modules/inventory/pages/DebitNoteDoc.jsx:188` | svc debitNoteService.accept; owner rule 2026-10-15 (no manual debit notes): a debit note is raised from the supplier's own decision, already accepted; answers the current refusal for an accepted note |
| mapped (S5b) | POST | `/inventory/debit-note/:id/cancel` | `modules/inventory/pages/DebitNoteDoc.jsx:192` | svc debitNoteService.cancel; S5b: a disputed debit note → PurchaseReturnService.cancelDebitNote (re-order MR withdrawn, PO due again, return reopened); others refused in the current words |
| mapped (S5b) | POST | `/inventory/debit-note/:id/dispute` | `modules/inventory/pages/DebitNoteDoc.jsx:190` | svc debitNoteService.dispute; S5b: DebitNoteService.dispute (debitNote_update) |
| mapped (S5b) | POST | `/inventory/debit-note/:id/resolve-dispute` | `modules/inventory/pages/DebitNoteDoc.jsx:29` | svc debitNoteService.resolveDispute; S5b: accept → DebitNoteService.agree; cancel → PurchaseReturnService.cancelDebitNote |
| not needed (S5b) | POST | `/inventory/debit-note/:id/send` | `modules/inventory/pages/DebitNoteDoc.jsx:187` | svc debitNoteService.send; owner rule 2026-10-15 (no manual debit notes): the supplier chose the debit note itself; answers the current refusal for an accepted note |
| mapped (S2) | POST | `/inventory/debit-note/:id/settle` | `modules/inventory/pages/DebitNoteDoc.jsx:193` | svc debitNoteService.settle; S2: whole amount only (a part settlement 400) |
| mapped (S2) | GET | `/inventory/debit-note/counts` | `modules/inventory/listConfigs.js:426` | svc debitNoteService.getCounts |

### Material issue

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S5b) | GET | `/inventory/material-issue` | `modules/inventory/listConfigs.js:389` | Material issue list (MaterialIssue.jsx:252); CancelledRecords list; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue` | `modules/inventory/pages/MaterialIssueForm.jsx:536` | svc materialIssueService.create; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | GET | `/inventory/material-issue/:id` | `modules/inventory/pages/MaterialIssueForm.jsx:293`, `modules/inventory/pages/MaterialIssueDoc.jsx:95` | svc materialIssueService.getById; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | PUT | `/inventory/material-issue/:id` | `modules/reports/pages/CancelledRecords.jsx:1444`, `modules/inventory/pages/MaterialIssueForm.jsx:543` | CancelledRecords revoke; svc materialIssueService.update; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | DELETE | `/inventory/material-issue/:id` | `modules/inventory/pages/MaterialIssue.jsx:257` | list Delete ?reason=; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue/:id/amend` | `modules/inventory/pages/MaterialIssueDoc.jsx:112` | svc materialIssueService.amend; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue/:id/cancel` | `modules/inventory/pages/MaterialIssue.jsx:106`, `modules/inventory/pages/MaterialIssueForm.jsx:523` | svc materialIssueService.cancel; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue/:id/issue` | `modules/inventory/pages/MaterialIssue.jsx:90`, `modules/inventory/pages/MaterialIssueForm.jsx:595` | svc materialIssueService.confirmIssue; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue/:id/return` | `modules/inventory/pages/MaterialIssueForm.jsx:654` | svc materialIssueService.recordReturn; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/material-issue/:id/returns/:returnIndex/cancel` | `modules/inventory/pages/MaterialIssueDoc.jsx:140` | svc materialIssueService.cancelReturn; returnIndex = position in the issue's returns; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped (S5b) | GET | `/inventory/material-issue/counts` | `modules/inventory/listConfigs.js:394` | svc materialIssueService.getCounts; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |
| mapped | GET | `/inventory/material-issue/places` | `modules/inventory/pages/MaterialIssueForm.jsx` | svc materialIssueService.getPlaces ?materialRequisition: per open MR line the item's issue location (storage policy) and usable stock by place, for the line's From (none picked: the issue location first, then the other usable places for what it is short of; FEFO then FIFO in each) |
| mapped (S5b) | GET | `/inventory/material-issue/stats` | `modules/inventory/listConfigs.js:393`, `modules/inventory/pages/MaterialIssue.jsx:72` | svc materialIssueService.getStats; S5b: MaterialIssueService (issue slips of an approved MR: draft → issued lot by lot through MrService.issue → returns to stock or quarantine; cancel by reversal while nothing is back; amend; Delete: a draft, kept cancelled) |

### Stock transfer

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S5b) | GET | `/inventory/stock-transfers` | `modules/inventory/listConfigs.js:406` | Stock transfer list (StockTransfer.jsx:42) ?transferStatus=<csv>; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/stock-transfers` | `modules/inventory/pages/StockTransferForm.jsx:110`, `modules/inventory/pages/Quarantine.jsx:45` | svc stockTransferService.create; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | GET | `/inventory/stock-transfers/:id` | `modules/inventory/pages/StockTransferForm.jsx:52` | svc stockTransferService.getById; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | PUT | `/inventory/stock-transfers/:id` | `modules/inventory/pages/StockTransferForm.jsx:108` | svc stockTransferService.update; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | DELETE | `/inventory/stock-transfers/:id` | `modules/inventory/pages/StockTransfer.jsx:47`, `modules/inventory/pages/Quarantine.jsx:50` | list Delete ?reason=; svc stockTransferService.delete; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/stock-transfers/:id/cancel` | `modules/inventory/pages/StockTransferForm.jsx:136` | svc stockTransferService.cancel; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | POST | `/inventory/stock-transfers/:id/submit` | `modules/inventory/pages/StockTransferForm.jsx:116`, `modules/inventory/pages/StockTransferForm.jsx:133` | svc stockTransferService.submit; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |
| mapped (S5b) | GET | `/inventory/stock-transfers/counts` | `modules/inventory/listConfigs.js:410` | svc stockTransferService.getCounts; S5b: StockTransferService (draft → submitted as one material document → cancelled by reversal; lines by their stock row id; Delete: a draft, kept cancelled) |

### Stock adjustment

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| new (P4) | GET | `/inventory/stock-entries` | `modules/inventory/pages/StockEntry.jsx` | ERPNext's Stock Entry list (?docStatus, purpose, stockEntryTypeId, plantId, search, fromDate, toDate, page, limit): StockEntryService.list |
| new (P4) | GET, POST, PUT | `/inventory/stock-entries`, `/inventory/stock-entries/:id` | `modules/inventory/pages/StockEntryDoc.jsx` | one Stock Entry (approvals, history), make / edit a draft; `/plants`, `/places?plantId=`, `/items?q=` feed its form |
| new (P4) | POST | `/inventory/stock-entries/:id/:action` | `modules/inventory/pages/StockEntryDoc.jsx` | submit, approve, reject, post (ERPNext's Submit), cancel ({ reason }), amend |
| new (P4) | GET, POST, PUT | `/inventory/stock-entry-types`, `/:id`, `/:id/status`, `/options` | `modules/master/pages/StockEntryTypes/StockEntryTypes.jsx` | Master › Stock Entry Types (ERPNext: Stock Entry Type); options: the purposes and the active types a Stock Entry takes |
| mapped (S2) | GET | `/inventory/adjustments` | `modules/inventory/listConfigs.js:414` | Stock adjustment list (StockAdjustment.jsx:377) ?adjustmentStatus=<csv>; S2: InventoryListsService.adjustments, each row as the current StockAdjustment |
| mapped (S2) | POST | `/inventory/adjustments` | `modules/inventory/pages/StockAdjustmentForm.jsx:369` | svc stockAdjustmentService.create; S2: StockAdjustmentService.create (lines: a picked stock row, or item + bin + batch typed) |
| mapped (S2) | GET | `/inventory/adjustments/:id` | `modules/inventory/pages/StockAdjustmentDoc.jsx:109`, `modules/inventory/pages/StockAdjustmentForm.jsx:204` | svc stockAdjustmentService.getById; S2: StockAdjustmentService.get + workflow history (approvedBy …) |
| mapped (S2) | PUT | `/inventory/adjustments/:id` | `modules/inventory/pages/StockAdjustmentForm.jsx:370` | svc stockAdjustmentService.update; S2: StockAdjustmentService.update |
| mapped (S2) | DELETE | `/inventory/adjustments/:id` | `modules/inventory/pages/StockAdjustment.jsx:382` | list Delete ?reason=; S2: a draft only: cancelled with the reason (the platform deletes no document) |
| mapped (S5b) | POST | `/inventory/adjustments/:id/amend` | `modules/inventory/pages/StockAdjustment.jsx:95`, `modules/inventory/pages/StockAdjustmentDoc.jsx:143` | svc stockAdjustmentService.amend; S5b: StockAdjustmentService.amend (a cancelled one into a new draft) |
| mapped (S2) | POST | `/inventory/adjustments/:id/approve` | `modules/inventory/pages/StockAdjustment.jsx:118`, `modules/inventory/pages/StockAdjustmentDoc.jsx:167` | svc stockAdjustmentService.approve; S2: StockAdjustmentService.decide approve (no auto-approval below a value on the platform) |
| mapped (S2) | POST | `/inventory/adjustments/:id/cancel` | `modules/inventory/pages/StockAdjustment.jsx:170`, `modules/inventory/pages/StockAdjustmentDoc.jsx:170` | svc stockAdjustmentService.cancel; S2: StockAdjustmentService.cancel |
| mapped (S2) | POST | `/inventory/adjustments/:id/post` | `modules/inventory/pages/StockAdjustment.jsx:154`, `modules/inventory/pages/StockAdjustmentDoc.jsx:169` | svc stockAdjustmentService.post; S2: StockAdjustmentService.post |
| mapped (S2) | POST | `/inventory/adjustments/:id/reject` | `modules/inventory/pages/StockAdjustment.jsx:137`, `modules/inventory/pages/StockAdjustmentDoc.jsx:168` | svc stockAdjustmentService.reject; S2: StockAdjustmentService.decide reject |
| mapped (S2) | POST | `/inventory/adjustments/:id/submit` | `modules/inventory/pages/StockAdjustment.jsx:103`, `modules/inventory/pages/StockAdjustmentDoc.jsx:162` | svc stockAdjustmentService.submit; S2: StockAdjustmentService.submit |
| mapped (S2) | GET | `/inventory/adjustments/counts` | `modules/inventory/listConfigs.js:418` | svc stockAdjustmentService.getCounts; S2: InventoryListsService.adjustmentCounts |
| mapped (S2) | GET | `/inventory/stock-adjustment` | `modules/reports/pages/CancelledRecords.jsx:368` | CancelledRecords only, `?join=updatedBy`; SUSPECT: every other screen uses /inventory/adjustments; S2: an empty list (TRUE: the platform deletes no adjustment, so none can be brought back) |
| not needed (S5b) | PUT | `/inventory/stock-adjustment/:id` | `modules/reports/pages/CancelledRecords.jsx:1444` | CancelledRecords revoke; SUSPECT path (see above); CancelledRecords revoke: the platform deletes no adjustment (a deleted draft is cancelled), so none is brought back |

### Stock / ledger / quarantine / reorder / low stock / locations

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/locations` | `modules/inventory/pages/StockTransferForm.jsx:66`, `modules/inventory/pages/Quarantine.jsx:33` | svc inventoryLocationService.getAll; S2: storage locations of every plant (org structure), a plain array; @SignedIn as GET /admin/org/structure |
| mapped (S2) | GET | `/inventory/locations/dropdown` | `modules/manufacturing/pages/JobWorkChallanForm.jsx:98`, `modules/inventory/pages/GoodsReceiptNoteForm.jsx:166` | useMultipleDropdowns (also StockAdjustmentForm.jsx:113); inventoryLocationService.getDropdown itself unused; S2: the default plant's active storage locations; @SignedIn |
| mapped (S2) | GET | `/inventory/reorder/count` | `Admin/navigation/NavBadge.jsx:15` | svc reorderService.getCount; S2: ReorderService.count |
| mapped (S2) | POST | `/inventory/reorder/create-mr` | `modules/inventory/pages/LowStock.jsx:130` | svc reorderService.createMr; S2: ReorderService.createMr at the default plant; answers the MR with requisitionNo |
| mapped (S2) | GET | `/inventory/reorder/low` | `modules/inventory/pages/LowStock.jsx:106` | svc reorderService.getLow; ?search=; S2: ReorderService.low, rows in the current shape (old-stock.ts oldReorderRule) |
| mapped (S2) | GET | `/inventory/reorder/projected` | `modules/inventory/components/reorder/projectedQuery.js:46` | svc reorderService.getProjected; ?itemType=&item\|itemName=&unit=&excludeMrId=; S2: ReorderService.projectedForItem + line figures in the asked unit (ItemsService.toStockUnits); an item not in the master: all 0 |
| mapped (S2) | GET | `/inventory/reorder/rules` | `modules/inventory/pages/LowStock.jsx:111` | svc reorderService.getRules; ?search=; S2: ReorderService.listRules |
| mapped (S2) | POST | `/inventory/reorder/rules` | `modules/inventory/pages/StockItemPage.jsx:61`, `modules/inventory/pages/LowStock.jsx:151` | svc reorderService.createRule; S2: ReorderService.createRule (a typed item made in the item master; names with spaces collapsed); the duplicate refusal in the current words (400) |
| mapped (S2) | PUT | `/inventory/reorder/rules/:id` | `modules/inventory/pages/StockItemPage.jsx:61`, `modules/inventory/pages/LowStock.jsx:151` | svc reorderService.updateRule; S2: ReorderService.updateRule |
| mapped (S2) | DELETE | `/inventory/reorder/rules/:id` | `modules/inventory/pages/StockItemPage.jsx:62`, `modules/inventory/pages/LowStock.jsx:152` | svc reorderService.deleteRule; S2: ReorderService.removeRule |
| mapped (S2) | GET | `/inventory/stock` | `modules/inventory/pages/StockAdjustmentForm.jsx:112`, `modules/inventory/pages/StockTransferForm.jsx:70` | useMultipleDropdowns ?limit=500 (not rewritten); svc inventoryStockService.getAll; S2: StockLedgerService.balances per lot (24-hex lot id: lot-id.ts), reservation shared over usable lots, itemTotal; quality-inspection stock is not a stock row |
| mapped (S2) | GET | `/inventory/stock/:id` | `modules/inventory/pages/StockAdjustmentForm.jsx:238`, `modules/inventory/pages/StockLotRedirect.jsx:15` | svc inventoryStockService.getById; S2: one lot by its lot id; 404 InventoryStock not found |
| mapped (S2) | POST | `/inventory/stock/:id/rebuild` | `modules/inventory/pages/StockReconcile.jsx:50` | svc inventoryStockService.rebuild; S2: no repair on the platform (balances change only with postings): a matching lot says so, a mismatch is refused 400; right stock_read (the ledger check) |
| mapped (S2) | GET | `/inventory/stock/item/:itemType/:itemId` | `modules/process_approval/pages/JobCardGenerateForm.jsx:2787` | svc inventoryStockService.getByItem; S2: the item's lots as stock rows |
| mapped (S2) | GET | `/inventory/stock/items` | `modules/inventory/pages/InventoryTracking.jsx:251` | Stock Balance list (ListingLayout) ?low=1 \| ?itemType= \| ?zero=hide + list params; S2: Stock Balance: one row per item from the lots (old-stock.ts oldItemRow) |
| mapped (S2) | GET | `/inventory/stock/items/:itemType/:ref` | `modules/inventory/pages/StockItemPage.jsx:151` | svc inventoryStockService.getItem; ref is URL-encoded (item id or name); S2: item page: lots, holders, coming in (projection docs, receipts in QC), every movement with its document |
| mapped (S2) | GET | `/inventory/stock/quarantine` | `modules/inventory/pages/Quarantine.jsx:29` | svc inventoryStockService.getQuarantine; S2: held lots (blocked / quarantine-kind bins / blocked batch) with their last inflow and the returns holding them (PurchaseReturnService.heldIn) |
| mapped (S2) | GET | `/inventory/stock/reconcile` | `modules/inventory/pages/StockReconcile.jsx:44` | svc inventoryStockService.reconcile; S2: StockReportsService.ledgerCheck in the current shape |
| mapped (S2) | GET | `/inventory/stock/summary` | `modules/inventory/pages/InventoryTracking.jsx:148` | svc inventoryStockService.getSummary; S2: the Stock Balance KPIs from the same rows |

### Settings

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/settings/approval-rules` | `modules/inventory/hooks/useQuotationReviewOn.js:14`, `modules/inventory/pages/MaterialRequisitionDoc.jsx:464` | svc inventorySettingsService.getApprovalRules; S2: own rights from the user's _own rights; quotationReviewRequired true; selfApproval.po false (no PO approval on the platform); @SignedIn |
| mapped (S2) | GET | `/inventory/settings/enums` | `modules/inventory/hooks/useInventoryEnums.js:41` | svc inventorySettingsService.getEnums; S2: old-enums.ts: the platform's values (item types, units, adjustment types/reasons, payment terms …) with the current words; @SignedIn |
| mapped (S2) | GET | `/inventory/settings/gst` | `modules/inventory/components/QuoteEntryModal.jsx:75`, `modules/inventory/components/po/usePoEditor.js:207` | svc inventorySettingsService.getGst; S2: roundOff false, overReceiptTolerance 0 (what the platform does); @SignedIn |
| mapped (S2) | GET | `/inventory/whatsapp/enabled` | `modules/inventory/hooks/useWhatsAppOn.js:15` | svc whatsappService.enabled; on when the WhatsApp transport is not disabled (WHATSAPP_ENABLED and a transport) |

### Activity

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/activity/:docType/:docId` | `shared/doc/ActivityFeed.jsx:102` | docType = mr \| rfq \| quotationReview \| po \| grn \| pr \| issue \| adjustment \| gateEntry \| debitNote; mapped for mr, rfq, quotationReview, po, grn, pr / purchaseReturn, debitNote, adjustment (from the change documents, in the current texts); gateEntry and issue answer 404 (not on the platform) |

### Attachments

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/attachments/:docType/:id` | `modules/inventory/components/AttachmentsPanel.jsx:25` | svc attachmentService.list; docType = mr \| rfq \| po; → FilesService.list (mr \| rfq \| po) |
| mapped (S2) | POST | `/inventory/attachments/:docType/:id` | `modules/inventory/components/AttachmentsPanel.jsx:36` | svc attachmentService.upload; multipart; multipart (apiClient.upload), field `file`; docType = mr \| rfq \| po; → FilesService.attach (multipart file); answers the list |
| mapped (S2) | DELETE | `/inventory/attachments/:docType/:id/:attachmentId` | `modules/inventory/components/AttachmentsPanel.jsx:49` | svc attachmentService.remove; → FilesService.remove + purge; answers the list |
| mapped (S2) | GET | `/inventory/attachments/:docType/:id/:attachmentId/download` | `modules/inventory/components/AttachmentsPanel.jsx:60` | svc attachmentService.download; raw fetch(); raw fetch() with Bearer header, saved as blob; → FilesService.content |

### Supplier terms

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| not on platform (S2) | GET | `/inventory/supplier-terms/contracts` | `modules/inventory/components/po/usePoEditor.js:199`, `modules/inventory/pages/SupplierTerms.jsx:36` | svc supplierTermsService.listContracts; read answered TRUE and empty (no supplier terms / rating on the platform): [] / {} |
| not on platform (S2) | POST | `/inventory/supplier-terms/contracts` | `modules/inventory/pages/SupplierTerms.jsx:49` | svc supplierTermsService.saveContract; POST when new, PUT /:id when editing; 400: supplier terms are not on the platform yet |
| not on platform (S2) | PUT | `/inventory/supplier-terms/contracts/:id` | `modules/inventory/pages/SupplierTerms.jsx:49` | svc supplierTermsService.saveContract; POST when new, PUT /:id when editing; 400: supplier terms are not on the platform yet |
| not on platform (S2) | POST | `/inventory/supplier-terms/contracts/:id/activate` | `modules/inventory/pages/SupplierTerms.jsx:130` | svc supplierTermsService.activateContract; 400: supplier terms are not on the platform yet |
| not on platform (S2) | POST | `/inventory/supplier-terms/contracts/:id/close` | `modules/inventory/pages/SupplierTerms.jsx:141` | svc supplierTermsService.closeContract; 400: supplier terms are not on the platform yet |
| mapped (phase 1) | GET | `/inventory/supplier-terms/items` | `modules/inventory/pages/SupplierTerms.jsx:35` | svc supplierTermsService.listItems; read answered TRUE and empty (no supplier terms / rating on the platform): [] / {} |
| mapped (phase 1) | POST | `/inventory/supplier-terms/items` | `modules/inventory/pages/SupplierTerms.jsx:43` | svc supplierTermsService.saveItem; POST when new, PUT /:id when editing; 400: supplier terms are not on the platform yet |
| mapped (phase 1) | PUT | `/inventory/supplier-terms/items/:id` | `modules/inventory/pages/SupplierTerms.jsx:43` | svc supplierTermsService.saveItem; POST when new, PUT /:id when editing; 400: supplier terms are not on the platform yet |
| mapped (phase 1) | DELETE | `/inventory/supplier-terms/items/:id` | `modules/inventory/pages/SupplierTerms.jsx:85` | svc supplierTermsService.deleteItem; 400: supplier terms are not on the platform yet |
| not on platform (S2) | GET | `/inventory/supplier-terms/rating` | `modules/inventory/components/QuoteComparisonTable.jsx:149` | svc supplierTermsService.rating; ?suppliers=id1,id2; read answered TRUE and empty (no supplier terms / rating on the platform): [] / {} |

### Inventory dashboard

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/dashboard` | `Admin/components/topbar/InventoryDashboard.jsx:139` | svc inventoryDashboardService.getAll; S2: left unmapped (404): no inventory dashboard endpoint on the platform (rights-map: inventoryDashboard_read); S2: from the platform's stock, lists and reorder levels (stock_read) |

### Inventory reports

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S2) | GET | `/inventory/reports/stock-aging` | `modules/inventory/pages/StockAging.jsx:37` | svc inventoryReportsService.getStockAging; query params passed through; S2: StockReportsService.aging (ids as legacy ids, stockId the lot id) |
| mapped (S2) | GET | `/inventory/reports/stock-summary` | `modules/inventory/pages/InventoryTracking.jsx:62` | svc inventoryReportsService.getStockSummary; query params passed through; S2: StockReportsService.balance |

## Manufacturing / job work

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| not needed (Job Work) | GET | `/inventory/job-work-inward` | `modules/reports/pages/CancelledRecords.jsx:389` | CancelledRecords only `?join=updatedBy`; SUSPECT: job work lives at /manufacturing/job-work |
| not needed (Job Work) | PUT | `/inventory/job-work-inward/:id` | `modules/reports/pages/CancelledRecords.jsx:1444` | CancelledRecords revoke; SUSPECT path |
| not needed (Job Work) | GET | `/inventory/job-work-outward` | `modules/reports/pages/CancelledRecords.jsx:379` | CancelledRecords only `?join=updatedBy`; SUSPECT: job work lives at /manufacturing/job-work |
| not needed (Job Work) | PUT | `/inventory/job-work-outward/:id` | `modules/reports/pages/CancelledRecords.jsx:1444` | CancelledRecords revoke; SUSPECT path |

## Dispatch / shipping label

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S3) | GET | `/dispatch` | `modules/dispatch/pages/DispatchListing.jsx:447`, `modules/dispatch/pages/DispatchForm.jsx:162` | svc dispatchService.getAll; ?sort=-createdAt&limit=1000, ?limit=1000, ?search=<challanNo>&limit=10 |
| mapped (S3) | POST | `/dispatch` | `modules/dispatch/pages/DispatchForm.jsx:1523` | svc dispatchService.create |
| mapped (S3) | GET | `/shipping-label` | `modules/shippingLabel/pages/ShippingLabelListing.jsx:149` | ListingLayout list (deleteurl set but deletePermission={false}) |
| mapped (S3) | POST | `/shipping-label` | `modules/shippingLabel/pages/ShippingLabelForm.jsx:687` | axios |
| mapped (S3) | GET | `/shipping-label/:id` | `modules/shippingLabel/pages/ShippingLabelForm.jsx:280` | axios |
| mapped (S3) | PUT | `/shipping-label/:id` | `modules/shippingLabel/pages/ShippingLabelForm.jsx:684` | axios |
| mapped (S3) | GET | `/shipping-label/:id/download` | `modules/shippingLabel/pages/ShippingLabelListing.jsx:26`, `modules/shippingLabel/pages/ShippingLabelForm.jsx:610` | axios responseType blob (PDF) |

## Reports

The report pages' on-screen tables use the module list endpoints (Sales group); the rows here are their download / dedicated endpoints. CancelledRecords (`modules/reports/pages/CancelledRecords.jsx`) lists soft-deleted rows of ~38 modules (`<module>?join=updatedBy` + `filter={status:{$ne:1}}`, status=deleted) and revokes with `PUT <module>/:id {status:1,isRevoked:true}`: those are noted on each module's rows.
| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S4) | GET | `/order-received-download/order-received` | `modules/reports/pages/OrderReceivedreport.jsx:139` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-artwork/artwork` | `modules/reports/pages/ArtWorkreport.jsx:143` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-coating-plate/coating-plate` | `modules/reports/pages/CoatingPlatereport.jsx:165` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-die-drawing/die-drawing` | `modules/reports/pages/DieDrawingreport.jsx:124` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-emboss/emboss` | `modules/reports/pages/Embossreport.jsx:350` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-foils/foils` | `modules/reports/pages/Foilsreport.jsx:336` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-jobcard/job-card` | `modules/reports/pages/JobCardSchedullingreport.jsx:129` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-jobsheet/job-sheet` | `modules/reports/pages/JobSheetPreparationreport.jsx:133` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-pending-qty/pending-qty` | `modules/reports/pages/PendingQtyreport.jsx:248` | ListingLayout list; ?categoryIds=&categoryName=&paperTypeIds=&paperTypeName=&showClosedHistory=true&fromDate=&toDate= (built dynamically) |
| mapped (S4) | GET | `/report-pending-qty/pending-qty-download` | `modules/reports/pages/PendingQtyreport.jsx:397` | raw fetch() download |
| mapped (S4) | POST | `/report-pending-qty/set-pending-zero` | `modules/reports/pages/PendingQtyreport.jsx:355` | svc pendingQtyReportService.setPendingZero |
| mapped (S4) | GET | `/report-printing-plate/printing-plate` | `modules/reports/pages/PrintingPlatereport.jsx:278` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |
| mapped (S4) | GET | `/report-product-progress/job-card-track` | `modules/reports/components/JobCardTrackModal.jsx:298` | ?id=&jobSheetNo=&jobCardNo=&sobNo=&designer=&client=&page=&limit= |
| mapped (S4) | GET | `/report-product-progress/list` | `modules/reports/pages/DetailedProductWiseProgressReport.jsx:442`, `modules/dashboard/components/ProductWiseProgressWidget.jsx:45` | ?search=&stage=&client=&overdueOnly=true&page=&limit= (also ProductDetailReport.jsx:181 ?search=&limit=10, DetailedProductWiseProgressReport.jsx:662); dashboard widget ?limit=5 |
| mapped (S4) | GET | `/sales-order-booking-report/sales-order-booking-download` | `modules/reports/pages/SalesOrderBookingreport.jsx:133` | raw fetch() download (Excel/file) with the filter query string; the report's on-screen table uses the module list endpoint (Sales rows) |

## Audit logs / impersonation log

No impersonation-log screen exists in `src/`; impersonation itself is `POST /auth/impersonate/:userId` (Auth group). The Pending views (`modules/audit/pages/PendingViews/PendingListing.jsx`) reuse the Sales list endpoints and their cancel PUTs (noted there).
| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S4) | GET | `/audit-logs` | `modules/audit/pages/AuditLogs/AuditLogs.jsx:1689` | ListingLayout list (AuditLogs.jsx:3022) ?moduleName=&action=&userId= + list params; auditLogsService.getAll unused |
| mapped (S4) | GET | `/audit-logs/:id` | `modules/audit/pages/AuditLogs/AuditLogs.jsx:1649` | raw fetch() + Bearer |
| mapped (S4) | GET | `/audit-logs/modules` | `modules/audit/pages/AuditLogs/AuditLogs.jsx:1602` | raw fetch() + Bearer |

## Public pages (no /admin)

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S3) | GET | PUBLIC `/api/public/art-work/approval/:id` | `modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:1157` | client approval page (frontend route /public/art-work/approval/:id, App.jsx:43); passes the page query string through (?version=&token=); Bearer added only for the internal preview /admin/production/art-work/preview |
| mapped (S3) | POST | PUBLIC `/api/public/art-work/approval/:id/submit` | `modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:2670` | JSON body; page query string passed through |
| mapped (S3) | GET | PUBLIC `/api/public/art-work/raw/:fileId` | `modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:322`, `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:639` | PDF/file bytes fetched by the viewer (fetch, pdf.js); UpdateForm adds ?t=<timestamp>; 404 in words: the platform does not fetch Google Drive file bytes |
| mapped (S3) | GET | PUBLIC `/api/public/download-vendor-attachment/:modelName/:docId/:responseIndex` | `modules/process_approval/pages/DieDrawingUpdateForm.jsx:84` | download link built from VITE_SERVER_URL with /admin stripped (modelName default DieDrawing); 404 in words: the vendor's attachment is its response's own link |
| mapped (S3) | POST | PUBLIC `/api/public/upload-feedback` | `modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:2625` | multipart FormData; refused in words: the attachment is the decision's link (no public upload) |
| not needed | GET | PUBLIC `<server-supplied path>` | `modules/production/pages/ArtWork/ArtWorkUpdateForm.jsx:75`, `modules/production/pages/ArtWork/ArtWorkApprovalPage.jsx:1132` | annotation / feedback file paths returned by the server are prefixed with PUBLIC_API_BASE_URL (also ArtWorkUpdateForm.jsx:2925 window.open) |

## Other

| Status | Method | Path | Called from | Notes |
|---|---|---|---|---|
| mapped (S4) | POST | `/custom-api/existingField` | `shared/components/forms/CustomInput.jsx:225`, `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx:1641` | uniqueness check {collection, field, value, objectId[, caseInsensitive]}; CustomInput builds the URL with styles/urlCreator.js; used by CustomVendorModel fields etc. |
| mapped (S4) | GET | `/location/pincode/:pincode` | `hooks/useGSTVerification.jsx:130`, `hooks/usePincodeLookup.js:87` | svc locationService.getPincodeDetails; 6-digit pin validated client-side first |
| mapped (2026-11-03) | GET | `/location/countries`, `/location/states/:country`, `/location/cities/:country/:state` | `api/services/master.service.js` location.getCountries / getStates / getCities (useLocationCascade, the client, supplier, vendor and order forms) | they called countriesnow.space from the browser (refused there: "getStates error"); now system data: the 249 ISO countries (CLDR names), India's 36 states with ISO codes (core/geo), a state's cities those the tenant's client addresses and suppliers already have (a new city is typed) |
| mapped (S5b) | POST | `/upload` | `Admin/utils/fileUpload.js:14`, `modules/inventory/pages/QualityCheckDoc.jsx:247` | raw fetch() multipart field `files` + folderName; callers: Profile.jsx:154 (users), GoodsReceiptNoteForm.jsx:1030 (grn), Emboss/FoilsUpdateForm, JobSheetPreparationUpdateForm (x2), ArtWorkUpdateForm.jsx:662/3561; S5b (lead decision 2026-10-31): each file staged on the files store for its uploader for 24 hours (FilesService.stage), answered { status, files: ['files/<id>'] }; the GRN and QC saves take their files by that path (attachUploads); a file no record took is removed by the scheduler; the other screens' saves (user photo, ArtWork, Job Sheet, Emboss / Foils) do not attach yet: their phases' work |

## Masters added with the feature audit (2026-11-07)

Screens that had none before; every path **mapped**. Added after the list above was first drawn up.

| Method | Path | Screen |
|---|---|---|
| GET | `/job-sheet-preparation/:id/checks` | Job Sheet: Technical Checks |
| GET | `/job-card-generate/:id/products` | Job Card: Product Job Cards |
| GET | `/job-card-generate/:id/calculation` | Job Card: Job Calculation |
| GET | `/job-card-generate/:id/demand` | Job Card: Material Demand |
| GET | `/job-card-generate/:id/availability` | Job Card: Material Availability |
| GET | `/job-card-generate/:id/material-list` | Job Card: Material for this job (owner 2026-11-17: paper and inks calculated, the rest typed on the card; no stock figures) |
| GET | `/job-card-generate/material-options` | Job Card: the material picker (`?search=`; active items, not finished goods, with their stock unit) |
| POST, PUT, DELETE | `/job-card-generate/:id/materials`, `/:id/materials/:lineId` | Job Card: a material typed on the card (`itemId`, `quantity`, `uom`, `remark`), while it is open; its demand and MR follow. The Material Rules routes are gone (owner 2026-11-17) |
| GET | `/inventory/material-planning`, `/requisitions`, `/count` | Material Planning; `count`: the menu badge, open Buy, Expedite and Transfer proposals of the latest run |
| POST | `/inventory/material-planning/run`, `/proposals/:id/dismiss`, `/requisitions`, `/requisitions/:id/decide` | Material Planning; a requisition takes `department`, else the department of the person making it |
| POST | `/job-card-generate/:id/mr` | The Job Card's Create MR (owner 2026-11-11): its MR made with all the material the Job Card works out, one per Job Card, waiting on Review (decided item by item there, its quantities the Job Card's); the Job Card's `demandStatus` says where it stands (`draft`: not made yet, then its MR's status). Material Planning's page is gone; its routes stay for the older tests until they move |
| GET, POST | `/inventory/planning-policies` | Planning Policy |
| GET | `/inventory/planning-policies/export`, `/items` | Planning Policy |
| POST | `/inventory/planning-policies/import` | Planning Policy |
| DELETE | `/inventory/planning-policies/:id` | Planning Policy |
| GET, POST | `/inventory/storage-policies` | Storage Policy |
| DELETE | `/inventory/storage-policies/:id` | Storage Policy |
| GET, POST, PUT | `/inventory/organisation...` | Organisation |
| GET, POST, PUT | `/inventory/shifts...` | Shifts |
| GET, POST, PUT | `/inventory/other-items...` | Other Materials |
| GET | `/inventory/reasons/options`, `/inventory/reasons` | Reasons |
| POST, PUT | `/inventory/reasons`, `/:id`, `/:id/status` | Reasons |
| GET | `/inventory/floor-people/options`, `/inventory/floor-people`, `/:id` | Floor People |
| POST, PUT | `/inventory/floor-people`, `/:id`, `/:id/status` | Employees (was Floor People; mobile and role since 2026-11-19) |
| GET | `/inventory/tools/options`, `/inventory/tools`, `/:id` | Tools (the Tool master: plates, dies, blocks; tab `toolTab` = a kind or `inactive`; machine rights) |
| POST, PUT | `/inventory/tools`, `/:id`, `/:id/status` | Tools |
| GET, PUT | `/production-planning/:id` | Production Planning: a job's operations, machines, operators, tools and needs (jobcardgenerate rights; PUT `steps` in order: `{ id \| operation + sobId, machineId?, operatorId?, toolIds? }`) |
| GET, POST | `/inventory/operation-standards`, GET `/options` | Operation Standards |
| GET | `/inventory/approval-rules/options`, `/inventory/approval-rules` | Approval Rules |
| POST, PUT | `/inventory/approval-rules`, `/:id`, `/:id/status` | Approval Rules |
| GET | `/inventory/routings/options`, `/products`, `/inventory/routings` | Routings |
| POST, PUT | `/inventory/routings`, `/:id`, `/:id/status` | Routings (category and product routings only) |
| GET, POST, PUT | `/customer-pos`, `/options`, `/products`, `/:id`, `/:id/accept`, `/:id/cancel`, `/adopt-orders` | Customer POs |
| GET, POST | `/art-work/:id/prepress` | ArtWork page, prepress checks |
| GET, POST | `/sales-order-booking/:id/approval`, `/:id/decide` | SOB page, approval panel |
| GET, PUT, DELETE | `/inventory/system-settings`, `/:key` | System Settings |

## Manufacturing F2: Production Jobs (2026-11-13)

`modules/manufacturing/pages/ProductionJobs.jsx` (the list) and `ProductionJobDoc.jsx` (a job's page); backend/docs/manufacturing-erp-flow.md F2. Read with `jobcardgenerate_read`, moved with `jobcardgenerate_update`, at the job's plant.

| Method | Path | Screen |
|---|---|---|
| GET | `/production-jobs` | The list: `?status=` open, not_started, in_process, stopped (none: all), `?q=`, `?plantId=`, `?page=`, `?limit=`; `{ data, pagination, counts }` |
| GET | `/production-jobs/board` | Manufacturing › Home (owner 2026-11-17): every job that needs something by its stage (`to_submit`, `waiting_material`, `on_floor`, `to_finish`, `qc`, `to_close`), `{ jobs, counts }`; also read by Issue Material and Leftovers to Return |
| GET | `/production-jobs/receipts` | Production Receipts list, newest first: `?q=` (its number or its job's), `?page=`, `?limit=` |
| GET | `/production-jobs/counts` | The tabs' counts with the same search: `{ open, not_started, in_process, stopped, all }` |
| GET | `/production-jobs/:id` | A job's page: figures, products, its check (open) or the check frozen at submit, why it is stopped, its Operation Cards |
| POST | `/production-jobs/:id/submit` | Submit to production `{ reason }` (asked when the check warns); refused while it blocks |
| POST | `/production-jobs/:id/withdraw` | Back to open `{ reason }`: its Operation Cards cancelled; refused once material went to it |
| POST | `/production-jobs/:id/stop` | Stop `{ reason }` |
| POST | `/production-jobs/:id/reopen` | Re-open a stopped job |

## Defined in the frontend but never called: not needed

Paths in `frontend/src` that no screen reaches (service methods without a caller, dead constants in `api/endpoints.js`, components never rendered). Not to be mapped unless a screen starts calling them.

| Method | Path | Why not needed |
|---|---|---|
| DELETE | `/art-work/:id` | service method artWorkService.delete has no caller |
| POST | `/art-work/:id/revert-approval` | service method artWorkService.revertApproval has no caller |
| DELETE | `/art-work/:id/version` | service method artWorkService.deleteVersion has no caller |
| ANY | `/art-work/by-sales-order/:salesOrderId` | dead constant: ENDPOINTS.ART_WORK.BY_SALES_ORDER defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/attributes` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/attributesType` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/audit-logs/document/:documentId` | service method auditLogsService.getDocumentHistory has no caller |
| GET | `/audit-logs/statistics` | service method auditLogsService.getStatistics has no caller |
| ANY | `/auth/change-password` | dead constant: ENDPOINTS.AUTH.CHANGE_PASSWORD defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/auth/current-user` | hooks/useAuth.js:157 / :180 (dead hook); also dead constant ENDPOINTS.AUTH.CURRENT_USER; dead constant: ENDPOINTS.AUTH.CURRENT_USER defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/binding/:id` | service method bindingService.getById has no caller |
| PUT | `/binding/:id` | service method bindingService.update has no caller |
| DELETE | `/binding/:id` | service method bindingService.delete has no caller |
| GET | `/campaign` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/categories` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| DELETE | `/category/:id` | service method categoryService.delete has no caller |
| DELETE | `/client/:id` | service method clientService.delete has no caller |
| POST | `/coating` | service method coatingService.create has no caller |
| DELETE | `/coating-plate/:id` | service method coatingPlateService.delete has no caller |
| GET | `/coating/:id` | service method coatingService.getById has no caller |
| PUT | `/coating/:id` | service method coatingService.update has no caller |
| DELETE | `/coating/:id` | service method coatingService.delete has no caller |
| ANY | `/countries` | dead constant: ENDPOINTS.COUNTRIES.LIST defined in api/endpoints.js but never referenced by any service or screen |
| ANY | `/countries/:countryId/states` | dead constant: ENDPOINTS.COUNTRIES.STATES defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/customer-category` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/dashboard` | service method dashboardService.getStats has no caller |
| GET | `/dashboard/charts` | service method dashboardService.getCharts has no caller |
| DELETE | `/department/:id` | service method departmentService.delete has no caller |
| DELETE | `/designation/:id` | service method designationService.delete has no caller |
| DELETE | `/die-drawing/:id` | service method dieDrawingService.delete has no caller |
| GET | `/dispatch/:id` | service method dispatchService.getById has no caller |
| PUT | `/dispatch/:id` | service method dispatchService.update has no caller |
| DELETE | `/dispatch/:id` | service method dispatchService.delete has no caller |
| DELETE | `/emboss-block/:id` | service method embossBlockService.delete has no caller |
| DELETE | `/emboss/:id` | service method embossService.delete has no caller |
| DELETE | `/foils-block/:id` | service method foilsBlockService.delete has no caller |
| DELETE | `/foils/:id` | service method foilsService.delete has no caller |
| ANY | `/forgot-password` | dead constant: ENDPOINTS.AUTH.FORGOT_PASSWORD defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/gst` | service method gstService.getAll has no caller |
| POST | `/gst` | service method gstService.create has no caller |
| GET | `/gst/:id` | service method gstService.getById has no caller |
| PUT | `/gst/:id` | service method gstService.update has no caller |
| DELETE | `/gst/:id` | service method gstService.delete has no caller |
| DELETE | `/ink-and-chemical/:id` | service method inkAndChemicalService.delete has no caller |
| GET | `/inventory/adjustments/by-audit/:auditId` | service method stockAdjustmentService.getByAudit has no caller |
| GET | `/inventory/adjustments/pending-approvals` | service method stockAdjustmentService.getPendingApprovals has no caller |
| GET | `/inventory/adjustments/summary-by-reason` | service method stockAdjustmentService.getSummaryByReason has no caller |
| GET | `/inventory/audits` | service method inventoryAuditService.getAll has no caller |
| POST | `/inventory/audits` | service method inventoryAuditService.create has no caller |
| GET | `/inventory/audits/:id` | service method inventoryAuditService.getById has no caller |
| PUT | `/inventory/audits/:id` | service method inventoryAuditService.update has no caller |
| DELETE | `/inventory/audits/:id` | service method inventoryAuditService.delete has no caller |
| POST | `/inventory/audits/:id/bulk-count` | service method inventoryAuditService.bulkCount has no caller |
| POST | `/inventory/audits/:id/cancel` | service method inventoryAuditService.cancel has no caller |
| POST | `/inventory/audits/:id/complete` | service method inventoryAuditService.complete has no caller |
| POST | `/inventory/audits/:id/count/:itemIndex` | service method inventoryAuditService.recordCount has no caller |
| POST | `/inventory/audits/:id/generate-adjustments` | service method inventoryAuditService.generateAdjustments has no caller |
| POST | `/inventory/audits/:id/initialize` | service method inventoryAuditService.initialize has no caller |
| POST | `/inventory/audits/:id/recount/:itemIndex` | service method inventoryAuditService.recordRecount has no caller |
| POST | `/inventory/audits/:id/start` | service method inventoryAuditService.start has no caller |
| POST | `/inventory/audits/:id/submit` | service method inventoryAuditService.submit has no caller |
| GET | `/inventory/audits/:id/variance-summary` | service method inventoryAuditService.getVarianceSummary has no caller |
| GET | `/inventory/audits/in-progress` | service method inventoryAuditService.getInProgress has no caller |
| GET | `/inventory/audits/pending-review` | service method inventoryAuditService.getPendingReview has no caller |
| GET | `/inventory/dashboard/document-counts` | service method inventoryDashboardService.getDocumentCounts has no caller |
| GET | `/inventory/dashboard/expiring-items` | service method inventoryDashboardService.getExpiringItems has no caller |
| GET | `/inventory/dashboard/low-stock-count` | service method inventoryDashboardService.getLowStockCount has no caller |
| GET | `/inventory/dashboard/monthly-trend` | service method inventoryDashboardService.getMonthlyTrend has no caller |
| GET | `/inventory/dashboard/pending-approvals` | service method inventoryDashboardService.getPendingApprovals has no caller |
| GET | `/inventory/dashboard/recent-transactions` | service method inventoryDashboardService.getRecentTransactions has no caller |
| GET | `/inventory/dashboard/stock-by-category` | service method inventoryDashboardService.getStockByCategory has no caller |
| GET | `/inventory/dashboard/stock-summary` | service method inventoryDashboardService.getStockSummary has no caller |
| GET | `/inventory/dashboard/today-activity` | service method inventoryDashboardService.getTodayActivity has no caller |
| GET | `/inventory/dashboard/top-items` | service method inventoryDashboardService.getTopItems has no caller |
| POST | `/inventory/debit-note` | service method debitNoteService.create has no caller |
| GET | `/inventory/debit-note/by-purchase-return/:prId` | service method debitNoteService.getByPurchaseReturn has no caller |
| GET | `/inventory/debit-note/by-vendor/:vendorId` | service method debitNoteService.getByVendor has no caller |
| GET | `/inventory/debit-note/pending` | service method debitNoteService.getPending has no caller |
| GET | `/inventory/debit-note/stats` | service method debitNoteService.getStats has no caller |
| GET | `/inventory/grn/by-po/:poId` | service method grnService.getByPO has no caller |
| GET | `/inventory/grn/by-supplier/:vendorId` | service method grnService.getByVendor has no caller |
| GET | `/inventory/grn/pending-qc` | service method grnService.getPendingQC has no caller |
| GET | `/inventory/grn/ready-to-post` | service method grnService.getReadyToPost has no caller |
| GET | `/inventory/grn/stats` | service method grnService.getStats has no caller |
| POST | `/inventory/locations` | service method inventoryLocationService.create has no caller |
| GET | `/inventory/locations/:id` | service method inventoryLocationService.getById has no caller |
| PUT | `/inventory/locations/:id` | service method inventoryLocationService.update has no caller |
| DELETE | `/inventory/locations/:id` | service method inventoryLocationService.delete has no caller |
| POST | `/inventory/locations/:id/toggle-active` | service method inventoryLocationService.toggleActive has no caller |
| GET | `/inventory/locations/grouped` | service method inventoryLocationService.getGrouped has no caller |
| GET | `/inventory/material-issue/by-job-card/:jobCardId` | service method materialIssueService.getByJobCard has no caller |
| GET | `/inventory/material-issue/by-mr/:mrId` | service method materialIssueService.getByMR has no caller |
| GET | `/inventory/material-issue/pending` | service method materialIssueService.getPending has no caller |
| GET | `/inventory/material-issue/pending-returns` | service method materialIssueService.getPendingReturns has no caller |
| GET | `/inventory/material-requisition/:id/stock-review` | service method materialRequisitionService.getStockReviewData has no caller |
| POST | `/inventory/material-requisition/:id/substitute` | service method materialRequisitionService.substitute has no caller |
| POST | `/inventory/material-requisition/:id/substitute-signoff` | service method materialRequisitionService.signOffSubstitute has no caller |
| GET | `/inventory/material-requisition/pending-approvals` | service method materialRequisitionService.getPendingApprovals has no caller |
| GET | `/inventory/purchase-order/by-supplier/:vendorId` | service method purchaseOrderService.getByVendor has no caller |
| GET | `/inventory/purchase-order/pending-approvals` | service method purchaseOrderService.getPendingApprovals has no caller |
| GET | `/inventory/purchase-order/pending-receipt` | service method purchaseOrderService.getPendingReceipt has no caller |
| POST | `/inventory/purchase-return` | dead constant: ENDPOINTS.PURCHASE_RETURN.CREATE defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/inventory/purchase-return/:id` | service method purchaseReturnService.delete has no caller; PurchaseReturn.jsx:73 sets deleteurl but deletePermission={false}; purchaseReturnService.delete unused |
| GET | `/inventory/purchase-return/by-grn/:grnId` | service method purchaseReturnService.getByGRN has no caller |
| GET | `/inventory/purchase-return/by-supplier/:vendorId` | service method purchaseReturnService.getByVendor has no caller |
| GET | `/inventory/purchase-return/can-create/:grnId` | service method purchaseReturnService.canCreateFromGRN has no caller |
| GET | `/inventory/purchase-return/pending` | service method purchaseReturnService.getPending has no caller |
| GET | `/inventory/purchase-return/stats` | service method purchaseReturnService.getStats has no caller |
| GET | `/inventory/reports/consumption` | service method inventoryReportsService.getConsumption has no caller |
| GET | `/inventory/reports/dead-stock` | service method inventoryReportsService.getDeadStock has no caller |
| GET | `/inventory/reports/low-stock` | service method inventoryReportsService.getLowStock has no caller |
| GET | `/inventory/reports/stock-movement` | service method inventoryReportsService.getStockMovement has no caller |
| GET | `/inventory/reports/supplier-purchase` | service method inventoryReportsService.getVendorPurchase has no caller |
| GET | `/inventory/reports/transaction-history` | service method inventoryReportsService.getTransactionHistory has no caller |
| GET | `/inventory/rfq/by-supplier/:vendorId` | service method vendorRFQService.getByVendor has no caller |
| GET | `/inventory/rfq/pending` | service method vendorRFQService.getPending has no caller |
| GET | `/inventory/rfq/quote/:quoteId` | service method vendorRFQService.getQuote has no caller |
| GET | `/inventory/settings` | service method inventorySettingsService.getAll has no caller |
| PUT | `/inventory/settings` | service method inventorySettingsService.updateBulk has no caller |
| GET | `/inventory/settings/:key` | service method inventorySettingsService.getSetting has no caller |
| PUT | `/inventory/settings/:key` | service method inventorySettingsService.updateSetting has no caller |
| GET | `/inventory/settings/by-category` | service method inventorySettingsService.getByCategory has no caller |
| POST | `/inventory/settings/seed-defaults` | service method inventorySettingsService.seedDefaults has no caller |
| PUT | `/inventory/stock/:id/levels` | service method inventoryStockService.updateLevels has no caller |
| GET | `/inventory/stock/:id/transactions` | service method inventoryStockService.getTransactions has no caller |
| POST | `/inventory/stock/adjust` | service method inventoryStockService.adjustStock has no caller |
| GET | `/inventory/stock/integrity` | service method inventoryStockService.getIntegrity has no caller |
| GET | `/inventory/stock/low-stock` | service method inventoryStockService.getLowStock has no caller |
| GET | `/inventory/supplier-terms/contracts/:id` | service method supplierTermsService.getContract has no caller |
| GET | `/inventory/transaction` | service method inventoryTransactionService.getAll has no caller |
| GET | `/inventory/transaction/:id` | service method inventoryTransactionService.getById has no caller |
| GET | `/inventory/transaction/by-item/:stockId` | service method inventoryTransactionService.getByItem has no caller |
| GET | `/inventory/transaction/stats` | service method inventoryTransactionService.getStats has no caller |
| DELETE | `/job-card-generate/:id` | service method jobCardService.delete has no caller |
| ANY | `/job-card-generate/by-job-sheet/:jobSheetId` | dead constant: ENDPOINTS.JOB_CARD_GENERATE.BY_JOB_SHEET defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/job-card-generate/stock-stats` | service method jobCardService.getStockStats has no caller |
| DELETE | `/job-sheet-preparation/:id` | service method jobSheetService.delete has no caller |
| ANY | `/job-sheet-preparation/by-art-work/:artWorkId` | dead constant: ENDPOINTS.JOB_SHEET_PREPARATION.BY_ART_WORK defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/lamination/:id` | service method laminationService.getById has no caller |
| PUT | `/lamination/:id` | service method laminationService.update has no caller |
| DELETE | `/lamination/:id` | service method laminationService.delete has no caller |
| GET | `/lead-type` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/lead_status` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| ANY | `/login` | dead constant: ENDPOINTS.AUTH.LOGIN defined in api/endpoints.js but never referenced by any service or screen |
| ANY | `/logout` | dead constant: ENDPOINTS.AUTH.LOGOUT defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/machine/:id` | service method machineService.delete has no caller |
| GET | `/methods_of_contact` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| DELETE | `/offset-die/:id` | service method offsetDieService.delete has no caller |
| GET | `/order-mode/:id` | service method orderModeService.getById has no caller |
| PUT | `/order-mode/:id` | service method orderModeService.update has no caller |
| DELETE | `/order-mode/:id` | service method orderModeService.delete has no caller |
| DELETE | `/order-received/:id` | service method orderReceivedService.delete has no caller |
| ANY | `/order-received/by-client/:clientId` | dead constant: ENDPOINTS.ORDER_RECEIVED.BY_CLIENT defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/paper-type/:id` | service method paperTypeService.delete has no caller |
| DELETE | `/paper/:id` | service method paperService.delete has no caller |
| DELETE | `/permission/:id` | service method roleService.deletePermission has no caller |
| GET | `/pesting/:id` | service method pestingService.getById has no caller |
| PUT | `/pesting/:id` | service method pestingService.update has no caller |
| DELETE | `/pesting/:id` | service method pestingService.delete has no caller |
| DELETE | `/printing-plate/:id` | service method printingPlateService.delete has no caller |
| DELETE | `/product/:id` | service method productService.delete has no caller |
| POST | `/productAttributes/bulk-add` | Admin/components/ImportCSV.jsx:275 (never rendered) |
| GET | `/promotional_activity` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/promotions` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| GET | `/referrals` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| ANY | `/refresh-token` | dead constant: ENDPOINTS.AUTH.REFRESH_TOKEN defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/reports/art-work` | service method artWorkReportService.getReport has no caller |
| GET | `/reports/coating-plate` | service method coatingPlateReportService.getReport has no caller |
| GET | `/reports/die-drawing` | service method dieDrawingReportService.getReport has no caller |
| GET | `/reports/emboss` | service method embossReportService.getReport has no caller |
| GET | `/reports/foils` | service method foilsReportService.getReport has no caller |
| GET | `/reports/job-sheet-preparation` | service method jobSheetPreparationReportService.getReport has no caller |
| GET | `/reports/order-received` | service method orderReceivedReportService.getReport has no caller |
| GET | `/reports/pending-qty` | service method pendingQtyReportService.getReport has no caller |
| GET | `/reports/printing-plate` | service method printingPlateReportService.getReport has no caller |
| GET | `/reports/sales-order-booking` | service method salesOrderBookingReportService.getReport has no caller |
| ANY | `/reset-password` | dead constant: ENDPOINTS.AUTH.RESET_PASSWORD defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/role/:id` | service method roleService.delete has no caller |
| ANY | `/role/:id/permissions` | dead constant: ENDPOINTS.ROLE.UPDATE_PERMISSIONS defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/sales-order-booking/:id` | service method salesOrderBookingService.delete has no caller |
| ANY | `/sales-order-booking/by-order/:orderId` | dead constant: ENDPOINTS.SALES_ORDER_BOOKING.BY_ORDER defined in api/endpoints.js but never referenced by any service or screen |
| ANY | `/states/:stateId/cities` | dead constant: ENDPOINTS.COUNTRIES.CITIES defined in api/endpoints.js but never referenced by any service or screen |
| DELETE | `/supplier/:id` | service method supplierService.delete has no caller |
| DELETE | `/user/:id` | service method userService.delete has no caller |
| ANY | `/user/:id/status` | dead constant: ENDPOINTS.USER.UPDATE_STATUS defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/user/profile` | service method userService.getProfile has no caller; dead constant: ENDPOINTS.USER.PROFILE defined in api/endpoints.js but never referenced by any service or screen |
| PUT | `/user/profile` | service method userService.updateProfile has no caller; dead constant: ENDPOINTS.USER.PROFILE defined in api/endpoints.js but never referenced by any service or screen |
| GET | `/users` | Admin/components/ImportCSV.jsx (legacy CRM template; only re-exported from components/forms/index.js:35, never rendered) |
| DELETE | `/vendor/:id` | service method vendorService.delete has no caller |
| ANY | `<searchUrl>/?search=` | Admin/components/SearchAndSelect.jsx:43 - component never rendered |
| POST | `<uploadUrl prop>` | Admin/components/ImportCSV.jsx:574 (never rendered) |
| GET | `undefined` | roleService.getAllPermissionsFlat uses ENDPOINTS.PERMISSION.FLAT, which is not defined (would request `<base>undefined`) |

| GET | `/process-master` (`?all=1`: inactive own ones too), `/process-master/:code` | Process Master (one page, 2026-11-19): basics, needs, machines, standard figures |
| POST, PUT | `/process-master` (add a process), `/process-master/:code` (save all its sections), `/process-master/:code/status` | Process Master |
