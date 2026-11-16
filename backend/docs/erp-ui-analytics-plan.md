# Inventory and manufacturing against ERPNext: analytics and plan (2026-11-16)

Seven read-only reviews of our code against ERPNext (`~/Desktop/erpnext`) and the Frappe desk
(`frappe-bench/apps/frappe`), plus the owner's E2E flow document:

1. Inventory and buying screens
2. Manufacturing screens
3. Stock and buying features
4. Manufacturing features
5. Validation, errors, toasts and notices
6. Audit log and document history
7. Duplicate code

The owner's decisions are not counted as gaps: no BOM, no Production Plan, no purchase invoice or payment, the older look kept on SOB, ArtWork, Job Sheet and Job Card, and connections in the right panel. The two most serious findings were checked again by hand in the code: the blank print, and the GRN duplicate / lost reason.

## 1. Where we stand

| Area | Score /10 | High | Medium | Low | Verdict |
|---|---|---|---|---|---|
| Inventory and buying screens | 6.5 | 4 | 10 | 6 | Workflow ahead of ERPNext. The desk basics (filters, print, export, bulk, comments, leave guard) and the reports are missing |
| Manufacturing screens | 7 | 2 | 12 | 9 | Flow and form layout close to ERPNext. Print is broken, and due dates, time logs, lists, export and a home page are missing |
| Stock and buying features | 7.5 | 1 | 7 | 10 | Stock engine stricter than ERPNext. Buying breadth is short: return after acceptance, rate contracts, readings, reports |
| Manufacturing features | 8 | 1 | 6 | 7 | Shop-floor flow is complete. What happens to FG stock and gang-job cost after production is weak |
| Validation and messages | 6 | 4 | 7 | 13 | Good shared pieces, used almost nowhere. Two places lose data |
| Audit log and history | 5 | 5 | 7 | 4 | Recording is sound. Edits and rows are uneven, manufacturing events are not recorded, and there are five different displays |
| Duplicate code | 4 | 3 | 12 | 13 | Manufacturing is consistent. Inventory has four page systems; about 8,000 frontend lines can go |
| **Overall** | **6.3** | **20** | **61** | **62** | The backend is ready. The work now is one shared frontend standard, then applying it |

## 2. Biggest gaps (merged across reviews)

| # | Gap | Found by | Sev | Effort | Fix |
|---|---|---|---|---|---|
| 1 | **Print is broken or missing.** On Job Work Challan, FG QC and in-process QC, `window.print()` prints a blank page, because `Admin/Admin.css` shows only `.print-content`. That includes the Rule 55 challan that must travel with the goods. No inventory Doc page passes `onPrint`. The GRN and MI templates are reachable only from old forms. There is no return challan, debit note print or issue slip | mfg UI 1, inv UI 4, dup 14 | high | M | Server PDFs per document, the same way as the PO PDF, plus Print on every Doc page. Fix the challan first |
| 2 | **GRN form can make a duplicate GRN.** If the create succeeds and Submit for QC then fails, the page stays on /new, and the next click creates a second GRN (`GoodsReceiptNoteForm.jsx:643-679`) | validation 1 | high | S | Go to the saved GRN straight after the create. Send a `clientRequestId` on every create |
| 3 | **Reason dialogs close before the server answers.** A refusal throws away the typed reason. Affects 7 manufacturing pages, e.g. `OperationCardDoc.jsx:68-71` | validation 2 | high | S | Close the dialog only on success; show the refusal inside the dialog |
| 4 | **No unsaved-work guard.** Missing on 8 inventory create/edit forms and on every manufacturing dialog; a click outside EntryDialog loses it silently. Only MR and PO show "Not saved" | validation 3, inv UI 2 | high | S–M | `useLeaveGuard`, a `dirty` flag on page heads, and `ErpDialog` that does not close on an outside click while dirty |
| 5 | **Validation is shown one message at a time.** Save shows the first error in a toast and highlights no field. The backend quietly accepts bad input: PO discount ignored, negative freight made 0, fractions of a sheet, NaN on job-work inward | validation 4, 5, 16–21 | high | M | `FormBar` on every form, red fields, `NumberField {whole,min,max}`. Backend refuses instead of coercing |
| 6 | **Edits are not recorded the same way.** Each service hand-builds its `changes`. Lines are kept as one blob of ids. Production entries, reversals, job-work inward and bill, rework, reprint and stop/resume are not in `change_log` at all | audit 1–3 | high | M | `audit.recordSave(before, after)` driven by a per-document audit spec, with row diffs; `audit.event()` for manufacturing events |
| 7 | **History is missing or shown five ways.** No history at all on Production Receipt, FG QC, Process QC, Job Work Challan, Downtime, Stock Transfer, Stock Count, Dispatch, Job Sheet, Job Card or the masters. Unlisted fields are silently dropped ("edited this") | audit 4–7, 12, 13; mfg UI 8 | high | M | One `/documents/:id/timeline` endpoint and one `DocTimeline` component, worded like Frappe |
| 8 | **Order-tagged finished goods can't be moved.** Surplus after an order closes, and rejected pieces in quarantine, can't be written off, counted, moved to another order or scrapped | mfg feat 1 | high | M | An "FG disposal" document with a reason: to another order, to free stock, or to scrap. Allow counts on order stock |
| 9 | **No return to the supplier after QC has accepted the goods** (e.g. board found curled at the press) | stock feat 1 | high | M | "Return to supplier" from a usable lot, then the existing return, debit note and replacement flow |
| 10 | **Stock count has no screen.** The backend is complete; the client points at a route nobody serves | inv UI 1 | high | M | Stock Count list and Doc page under Stores |
| 11 | **Lists are bare.** No field filters (supplier, item, date, job), no export (the backend `/export` routes exist), no sort, no bulk actions. Manufacturing lists are hand-drawn tables | inv UI 3, 5, 6; mfg UI 10, 11; dup 4 | high | M | One `ErpList` with a filter row, sort, Download, page size and selection |
| 12 | **Jobs show no due date or planned start/end, and planning ignores due dates** | mfg UI 2, mfg feat 6 | high | S–M | Due / Planned start / Planned end on the job and its list, "late" in red, sort by due date |
| 13 | **Two copies of every inventory document.** The create forms (8,285 lines) duplicate the Doc pages, and there are two doc-page kits (`shared/doc` and `shared/erp`) | dup 1, 2 | high | L | A "new" mode on each Doc page, then delete the forms. One visual kit |
| 14 | **No comments; attachments only on MR, RFQ and PO** (no supplier bill on a GRN, no mill certificate on QC, no defect photos) | audit 11, inv UI 11–12, mfg UI 8 | medium | M | `doc_comments` plus attachments on every document, shown in the timeline |
| 15 | **Reports missing:** a cross-item stock ledger, a period stock summary (opening/in/out/closing), purchase follow-up reports. Stock Balance has no On order / Projected / Reorder level columns | inv UI 7–9, stock feat 7 | medium | M | Built on the existing projected-stock and ledger services, with export |

## 3. Strengths to keep

- **Stock engine stricter than ERPNext.** The ledger is append-only and corrected only by reversal. Negative stock is impossible (a DB check plus back-dated checks). Periods close. Job holds are derived and enforced at every outflow. Projected stock has more buckets than ERPNext's Bin, and the documents behind each figure.
- **Buying traceability.** The MR line is kept on every RFQ and PO line. The quote comparison shows landed cost, and a dearer award needs a reason. PO Revise / Hold / Close short. Last purchase rate.
- **Receiving.** Gate entry, then GRN into quality stock, then a QC gate. Rejects are held at value, and the purchase return, replacement and debit note follow by themselves. Catch weight (paper by the Kg, counted in sheets).
- **Manufacturing for a carton plant.**
  - Each step in its own unit (sheets, then pieces × UPS).
  - A step can't take more than the one before gave.
  - Gang jobs with a stream per product.
  - The QC splits a lot into accepted and rejected.
  - Floor stock is topped up at its Min.
  - No over-issue, and no dispatch of rejected pieces.
  - Job work with ITC-04.
  - Waste against allowance.
- **Shared pieces that are already good:**
  - `httpErrors.js`
  - `ReasonDialog`
  - `FormBar` (Frappe's "Missing Fields")
  - `useConfirm`
  - `useLeaveGuard`
  - `DocNotFound`
  - the 409 reload dialog
  - `ActivityFeed`'s Frappe-style wording
  - the ERP page head with Status ▾ / Create ▾

  Backend messages are plain words with the fix in them, and HTTP codes are consistent (422 / 409 / 404).

## 4. One standard for the whole app

**(a) Page layout and buttons.** `shared/erp` is the visual layer, and `DocPage` is built from its parts.
- Page head: title, one status pill, Status ▾ / Create ▾, one primary action, and a ⋯ menu (Print, Duplicate, Copy link, Reload). It also carries an optional `dirty` ("Not saved"), `prev`/`next`, and shortcuts (Ctrl+S save, Ctrl+P print).
- Below the head: one headline notice, then sections and tabs, then the Activity timeline at the bottom.
- Connections and attachments go in the right panel.
- Lists use `ErpList`: status buttons beside the search, a filter row, sort, Download, page size 20 or 100, and selection with an Actions ▾ menu.

**(b) Errors, toasts, success, notices and confirmations.**
- **Errors:** `getErrorMessage(err, fallback)` is the only extractor. The backend always sends `message` and `errorCode`.
- **Actions:** one `useAction()` (`shared/doc/useAction.js`) for all actions. It handles a single busy flag, success and failure toasts or a rethrow for dialogs, the cache refresh and `__v`. It replaces `useDocAction`, `useDocActions` and the ~10 `run()` copies.
- **Toasts:** `useCustomToast` only, at the bottom: success and info 4 s, warning 8 s, error 10 s and closable. The title is the outcome, e.g. "GRN-0004 saved" or "GRN not saved", and the description is the server reason. Never "Success" or "Error".
- **Field errors:** `FormBar` (and `DialogBar` inside `ErpDialog`). Fields go red, the bar lists "N problems to fix" and focuses the first one. Save stays enabled, with no validation toasts. A `NumberField` with `whole/min/max/unit` handles numbers.
- **Confirmations:** `useConfirm` for a plain yes/no. `ReasonDialog` when a reason is kept; it closes only on success. A warning the user may accept means confirming in the server's own words, then re-sending with `confirm: true`.
- **Notices:** one `NoticeLine` (ErpHeadline becomes an alias of it), built by a pure `noticeOf(doc)`.
- **Page states:** `DocLoading`, `DocNotFound`, and `LoadProblem` with "Try again". A 401 opens a sign-in dialog over the page.

**(c) Audit log and timeline.**
- **Database:** `change_log` gains `kind` and `meta`.
- **Recording:**
  - `audit.recordSave(ctx, type, id, before, after)` diffs the fields and child rows (rows keyed by id or business key, links stored as `{id,label}`) against a per-document **audit spec** of labels, tables, keys and ignored fields.
  - `audit.event()` covers production entries, reversals, inward, bill, stop/resume, reprint and rework.
  - `audit.access()` covers prints and downloads.
  - Transitions store the action and its lifecycle label.
- **One endpoint:** `GET /documents/:id/timeline` merges `change_log`, approvals, outbound emails and WhatsApp, attachments, comments and the documents made from this one. `POST /documents/:id/comments` adds a comment.
- **One component:** `shared/doc/DocTimeline.jsx`, grown from `ActivityFeed`. Wording like Frappe:
  - "Aryan changed Rate from 14 to 14.5 · 2 h ago"
  - "added row 3 to Items: Kraft 250 gsm, 1,200 kg"
  - "created this from MR-…"
  - "reversed entry 5"

  It has a comment box at the top. It replaces ErpTimeline, ChangeHistory, ActivityTimeline and the two dead components.

**(d) Shared pieces to build or extend.**
- **Frontend:** `useAction`, `ErpDialog` + `DialogBar`, `NumberField`, `LoadProblem`, `ErpList`, `DocTimeline`, `useItemSearch` / `<ItemPicker>`, `useLocations` / `<LocationSelect>`, one `KPICard`, `format.js` with `amountInWords` and one date style.
- **Backend:** `requireReason()`, `DocumentsService.lock()` / `children()`, `common/words` (`qtyText`, `moneyText`), the paging / like / list-counts helpers used everywhere, and a server PDF per document.

## 5. Plan

Days are working days for one developer. Each phase is tested on its own: only its tests, and one full run at the end.

| Phase | Goal | Items | Days | Depends on | Tested by |
|---|---|---|---|---|---|
| **0. Urgent fixes** | Stop the data loss and the blank prints this week | Gaps 2 and 3. Job Work Challan / QC / Pick List print inside `.print-content` (temporary until server PDFs). Backend silent input: PO discount, negative charges, whole sheets and NaN on entries, job-work NaN, corrective whole numbers, scrap price. Delete the ~1,810 lines of verified dead code | 1–2 | – | Backend unit / service tests for each refusal; one Playwright check per fixed page |
| **1. Foundations** | Build the standard once (section 4) | `useAction`, toast rules, `FormBar`/`DialogBar`/`ErpDialog`/`NumberField`, `LoadProblem`, one `NoticeLine`, 401 dialog. The audit shape, `recordSave`/`event`/`access`, the timeline endpoint, `DocTimeline`, comments, attachments on every document. `ErpList` (filters, sort, Download, bulk). The server PDF pattern. Backend helpers (`requireReason`, `lock`, paging, words) | 8–10 | 0 | Unit tests for `diffDoc`/`recordSave` (rows added, removed, changed), the timeline service, `useAction`, and `ErpList` against a mock list |
| **2. Inventory screens** | Every inventory document gets the standard | Stock Count screen (gap 10). Print / PDF on every Doc page: return challan, debit note, issue slip, transfer challan, RFQ per supplier. `ErpList` on the 14 lists with filters and export. PO list date and % received, received bar. Stock Balance On order / Projected / Reorder, plant filter, period mode. Stock Transfer Doc page. Leave guard and FormBar on the forms. Timeline, comments and attachments on all. Specs and `recordSave` for PO, GRN, MR, transfer, adjustment, count | 8–10 | 1 | Service tests for the specs. Playwright: each Doc page prints, the filters change the rows, Download returns a file, leaving a dirty form asks |
| **3. Manufacturing screens** | Every manufacturing document gets the standard, and the floor gets what it misses | Prints (challan, QC report, receipt, job, scrap sale). Due / planned dates (gap 12). Time-log grid and crew on the Operation Card. Actual figures on the job's Operation Cards tab. Receipt list and in-process QC list. Downtime from the machine screen with End. Timeline on the five documents plus `event()` calls. Report export and print. `/manufacturing` home with number cards. Entry dialog prefill, date-time field, finish preview | 7–9 | 1 | production / manufacturing service tests for events and dates; Playwright through job → card → entry → receipt → QC → print |
| **4. Missing features** | Close the business gaps | FG disposal (gap 8). Return after acceptance (gap 9). In-process QC as a gate (setting stop / warn). Entry needs time (setting). Stop / Close end timers. Change machine on a card. Gang-job cost split. Supplier MOQ, pack and lead time read at RFQ / PO. Incoming QC readings (GSM, caliper, moisture). Consumption issue for spares. Purchase and stock reports (gap 15). Value revaluation. Customer return. Then, if wanted: rate contracts, customer-provided board, operator kiosk with scan, machine OEE | 12–15 | 1 (2 and 3 for their screens) | A test per feature; the ten-order scenario re-run for FG disposal, returns and cost split, on both systems where ERPNext has it |
| **5. Clean-up** | One way to do each thing | Create forms become a "new" mode on the Doc pages (PO first, then MR, GRN, MI, SA, RFQ), then delete the 6 forms. One doc kit. Statuses only from `statusRegistry`, one StepBar. Compat helpers and one activity mapper. Lock / children helpers. One time-zone source, one `_pct` naming (with a migration of stored values). About −7,000 to −8,500 frontend lines and −500 to −800 backend lines | 10–15 | 2, 3 | The existing e2e journey suites after each document moves; the full run once at the end |

**Phase 0 done (2026-11-16):**
- **Prints.** Job Work Challan, FG QC report, in-process check and Pick List print as server PDFs (`integration/pdf/manufacturing-pdfs.ts`, `GET …/pdf`), opened from the page by `shared/doc/openPdf.js`.
- **GRN.** A GRN whose send to QC is refused opens as its draft, so a second click can't make a second one.
- **Reason dialogs.** On 8 manufacturing pages they stay open on a refusal and show it (`act(…, { rethrow: true })`).
- **PO edits.** A direct PO's discount and terms are kept when edited; a bad discount, terms or negative charge is refused.
- **Bad numbers are refused, not dropped or set to 0:**
  - fractions of a sheet or piece on an entry;
  - waste or floor quantities that are not numbers;
  - a word on a job-work inward;
  - a fractional rework;
  - a blank scrap price.
- **Dead code.** 8 files deleted (−1,838 lines).

**Phase 1 done (2026-11-16):**
- **1a: one timeline.** `change_log` kind and meta (migration 0146), `diffDoc` / `recordSave` / `event` / `printed`, `doc_comments`. `GET /documents/:id/timeline` with comments. `DocTimeline` on 7 manufacturing pages; the manufacturing events are recorded.
- **1b: one messages standard.** Toast titles say what happened. One error reader (`getErrorMessage`), held by a lint rule. `LoadProblem`. ErpHeadline is the NoticeLine. One message when a page can't load.
- **1c: one dialog (ErpDialog).** It guards unsaved edits and lists every problem on Save. FieldsDialog and 8 manufacturing dialogs use it. Confirms replace the unconfirmed actions and the browser pop-up.
- **1d: one list (ErpList).** Server sort, From / To, rows a page, Download as Excel. Used by Production Jobs, Operation Cards and Downtime.
- **1e: one way to refuse.**
  - `errorCode` on every refusal.
  - A duplicate is a 409, a missing link a 422, removing what is still used a 409 (never a 500).
  - One reason constant.
  - An ended session opens a sign-in dialog over the page.

**Left to the later phases:**
- `recordSave` audit specs per inventory document (Phase 2).
- Attachments on every document (Phase 2).
- The "Not saved" pill on ErpPageHead (Phase 2, with the forms).
- `DocumentsService.lock()` / `children()` (Phase 5).

**Total: about 46–61 working days.** Phases 0 and 1 come first and are the same for both modules. After that, inventory (2) and manufacturing (3) can go in either order, and phase 4 items can start as soon as their screen exists.

## 6. Decisions the owner must take

1. **Gang-job cost split.** Today the cost is split equally per piece. Choose: by sheet area (UPS × blank size), by a % set on the Gang Job, or keep it equal.
2. **Finished goods left over.** After an order closes short or over, do surplus pieces go to free stock, to the next order of the same product, or to scrap? Who approves the write-off?
3. **Rate contracts and customer-provided board.** Are agreed rates for a period with a mill or ink supplier, and jobs on the customer's own board, actually used? Each is 3–5 days.
4. **In-process QC as a gate.** Should a first-sheet / colour OK be needed before a step's final entry? At which steps (printing, die-cut), and stop or only warn?
5. **Inventory lists in the new ERP look.** Can the 14 inventory lists move from the current list layout to the ERP list, with filters beside the search as now?
6. **Shop-floor terminals.** Will operators use a tablet or screen at the machines (operator screen with Job Card scan, crew per card), or does the supervisor enter from the desk?

## 7. Not done / not checked

- The findings come from reading the code. No browser run was made in this round, and ERPNext was compared from its code, not a live desk.
- The dev database holds only masters after the clean-up, so document history was not checked against real rows.
- Effort figures are estimates. The duplicate-code line counts come from `wc -l`, not from a trial removal.
- The three supplier-link / portal e2e failures from the earlier run are still open.

## Appendix: the other findings

**Inventory screens**
- Pick list is a view, not a document.
- No row duplicate / insert or Excel upload in item grids.
- No Duplicate or Copy link in ⋯.
- MR and RFQ lists have no document date or "updated" column.
- Stock Balance uses tabs and loses its state on reload.
- No list keyboard navigation and no Ctrl+B.
- Gate Entry is a form only.

**Manufacturing screens**
- No operator kiosk: no scan, no job details, no inline QC.
- Plant Floor shows no output / utilisation / OEE per tile.
- Machine Planning can't be dragged and has no unbooked tray; a holiday is removed without asking.
- Booking time is a typed text field.
- Production Receipt has no ledger link.
- Finish dialog doesn't preview material used and doesn't open the receipt.
- Production Job has no Print and no "machine screens" jump; queue rows aren't links.
- Machine master has no connections or hours.
- Entry dialog doesn't show the operator from Start.
- Scrap sale has no gate-pass print.
- No prev/next arrows or shortcuts.

**Stock and buying features**
- Supplier scorecard is a stub.
- Landed cost for bills that come later.
- No delivery date per PO line.
- No units master.
- Putaway fields are saved but not read.
- No transit between plants.
- No per-item over-receipt % or QC skip.
- Idempotency keys missing on PR review/retest and batch retest.
- FIFO and repack: not needed now.

**Manufacturing features**
- No planned maintenance / machine holidays.
- One scrap item only: no grades, no used CTP plates as scrap.
- No extra-issue allowance for whole paper packets.
- No make-ready / running toggle on the machine screen.
- No floor-stock panel on Plant Floor.
- Disassemble: not needed.

**Validation and messages**
- Raw Chakra toasts in ArtWork (top-right, short).
- 16 dead error extractors.
- Double feedback on a 404.
- Red "Could not read" with no retry.
- Three notice looks.
- Seven hand-made confirm dialogs and one `window.confirm`.
- The GRN over-receipt cap is silent.
- `errorCode` not sent by the platform filter.
- 23505 / 23503 become 500.
- A booking can start in the past.

**Audit log**
- Feed grouped by 10 s instead of by save.
- Create doesn't say which document it was made from.
- Audit Logs page is 3,219 lines in the old style.
- Prints and emails are not in the history.

**Duplicate code**
- Three status filters.
- Status words in four places.
- Step bar in four versions.
- Local number and date formatting (64 inline calls; two date styles).
- 40 inline error chains.
- Seven modal shells in manufacturing.
- Item and location pickers duplicated.
- Two KPICards.
- `quotationReviewRequired` is always true.
- Hand-built list queries, LIKE escaping and pagination.
- `MIN_REASON` ×4 plus bare `< 5` checks.
- About 20 private `locked()` methods.
- Message number formatting ×28.
- `round2`/`round3` copies.
- Compat mini-helpers (`text` ×29) and five activity mappers.
- "Ordered vs done" status ×5.
- Flow-children filter ×10.
- Time zone defined twice, and `_pct` vs `_percent` naming.
