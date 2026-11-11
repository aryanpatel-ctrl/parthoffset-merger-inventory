# Frontend order-flow review (read-only), 2026-11-09

Scope: Home, Customer PO, Order (list, doc, form), SOB (list, doc, form), ArtWork (list, doc, form, client approval page),
Job Sheet (list, doc, form), Gang Job (list, doc), Job Card / Jobs on Floor (list, job page, its components, Job Card form,
calculation, ink, product cards), routing and lazy loading. Paths below are relative to `frontend/src/`.
Method: read every screen, grep for patterns, `npx eslint` on the 15 main files, `npx vite build` (dist only). No browser run.

Short verdict: the **new list and document screens are in good shape** (one list look via ListReport, every doc page on
DocPage, real flow path, notice lines, one primary action, lint clean). The debt is (a) the same 15-40 lines copied into
every doc page instead of a hook/component, (b) statuses and words not centralised, so colours and names drift between
stages, (c) the five 900-4,200-line forms still on the old CustomButton/FormLayout look with no unsaved guard, and (d) one
1.7 MB chunk on the public client approval page. Two real hazards were found: **Ctrl+S runs workflow actions** on doc pages,
and **ReasonDialog / Accept buttons allow double submits / spin together**.

---

## 0. Hazards found on the way (fix first)

| # | What | Evidence |
|---|------|----------|
| H1 | **mod+S runs the page's primary action on read-only doc pages**, and there the primary is a workflow step, not Save. Ctrl+S on an Order completes it (makes its SOB), on an SOB approves it, on a Job Sheet makes its Job Card, on an ArtWork with the client sends a reminder email, on a job with no warnings releases it to the floor. No tooltip says so (the tooltip only shows when `primaryAction.shortcut` is set). | `shared/doc/DocPage.jsx:63-77` binds unconditionally; `shared/doc/DocHeader.jsx:248` shows the shortcut only if `shortcut` given. Primaries: `OrderDoc.jsx:137`, `SobDoc.jsx:97-101`, `ArtWorkDoc.jsx:140-143`, `JobSheetDoc.jsx:104-108`, `GangJobDoc.jsx:90-94`, `JobFloorDoc.jsx:302` |
| H2 | ReasonDialog never shows its own loading state; callers do not pass `isLoading`, so the confirm button can be clicked again while the request runs (release twice, unrelease twice, hold twice). | `modules/inventory/components/ReasonDialog.jsx:64-81,117`; callers `JobFloorDoc.jsx:320-339`, `JobsOnFloor.jsx:293-298` |
| H3 | Customer PO list: every row's **Accept** uses the one `saving` flag, so clicking one spins all of them and blocks them. | `CustomerPos.jsx:55,172` |
| H4 | Customer PO cancel has no reason check at all (other pages need 1, 3 or 5 characters). | `CustomerPos.jsx:284-285` |
| H5 | After an action on a doc page nothing invalidates the list / counts / home caches (doc pages use useState, lists use react-query with `staleTime: 15s`), so going back shows the old status and counts for up to 15 s. | `shared/list/useListReport.js:183,216-228`; doc pages reload only themselves, e.g. `SobDoc.jsx:61-75` |
| H6 | Possible off-by-one on the Order's Due: computed client-side as `date + etc days`, compared via `toISOString()` (UTC) against today in India, while the list uses the server's `dueDate`. | `OrderDoc.jsx:19,48-51` vs `OrderReceived.jsx:64-66` |

---

## 1. Repeated code

Each item: where, how many copies, the proposed shared piece.

### 1.1 Document load / not-found / loading (6 copies)
`useState(null)` + `failed` + `useCallback(load)` + `useEffect(load)` + `if (failed) <DocNotFound…/>` + `if (!doc) <Box>Reading the X…</Box>`:
- `OrderDoc.jsx:25-43`, `SobDoc.jsx:39-78`, `ArtWorkDoc.jsx:40-81`, `JobSheetDoc.jsx:30-71`, `GangJobDoc.jsx:28-61`
- `JobFloorDoc.jsx:80-117,197-205` (its own variant: own red text + link instead of DocNotFound, a sequential waterfall, a focus reload).

The inventory module already has the hooks for this and they are unused here: `api/query/hooks.js` `useDocQuery`, `useDocMutation`,
`useDocLoadProblem` (used by `PurchaseOrderDoc`, `MaterialRequisitionDoc`, …).

**Proposal** `modules/order/components/useFlowDoc.js` (or `shared/doc/useFlowDoc.js`):
```js
const { doc, extra, trail, isLoading, error, refetch } = useFlowDoc({
  key: ["sob", id],                       // react-query key
  path: `/sales-order-booking/${id}`,
  extra: { approval: `/sales-order-booking/${id}/approval` }, // optional side reads, in parallel, errors -> null
});
if (error || isLoading) return <DocState name="SOB" backTo="/admin/sales-order-booking" error={error} loading={isLoading} />;
```
`DocState` = DocNotFound when `error`, a header + 3-line Skeleton when loading (replaces the five "Reading the …" texts).
`useDocTrail` (`DocTrail.jsx:319-332`) becomes a `useQuery(["trail", id])` inside it.

### 1.2 The act()/busy/toast helper (7 copies)
- `SobDoc.jsx:61-75`, `ArtWorkDoc.jsx:65-78`, `JobSheetDoc.jsx:54-68`, `GangJobDoc.jsx:44-58` (four near-identical `act`)
- `OrderDoc.jsx:53-65` and `72-86` (the same twice, inline)
- `CustomerPos.jsx:72-87` (`done`), `GangJobs.jsx:61-74` (`make`)
- JobFloorDoc has three more shapes: `planned` 131-141, `choosePress` 142-153, `act` 176-181, `resume` 160-168.

All `await load(); await reloadTrail();` in sequence (could be parallel) and all read `err?.response?.data?.message` (axios
shape; `api/client.js:57-61` throws `error.data` / `error.message`, so that branch is always undefined and works only by
falling through to `err.message`). 11 copies of that dead branch: `OrderDoc.jsx:61,82`, `SobDoc.jsx:71`, `ArtWorkDoc.jsx:74`,
`JobSheetDoc.jsx:63`, `GangJobDoc.jsx:53`, `GangJobs.jsx:70`, `CustomerPos.jsx:82`, `JobCalculation.jsx:22`,
`ProductJobCards.jsx:24`, `SobApprovalPanel.jsx` (dead file).

**Proposal** `useDocAction({ docKey, invalidate: ["orders", "sob", "dashboard-home"] })` built on `useDocMutation`:
```js
const { run, busy } = useDocAction({ docKey: ["sob", id], invalidate: ["sob", "orders"] });
run(() => apiClient.post(...), { done: `${sob.sobNo} approved`, failed: "Not approved", then: (res) => navigate(...) });
```
Error text via `getErrorMessage(err)` (`api/query/queryClient.js:24`). Ignores a second call while one runs (H2 for buttons).

### 1.3 Reason dialog (6 hand-built + 1 shared that exists)
- Hand-built Modal + Textarea: `OrderDoc.jsx:151-164` (min 5), `SobDoc.jsx:219-232` (min 1), `ArtWorkDoc.jsx:266-271,364-369` (min 5,
  inside its multi-purpose modal), `JobSheetDoc.jsx:240-253` (min 5), `GangJobDoc.jsx:213-226` (min 3), `CustomerPos.jsx:278-288` (none).
- Shared one already exists and is used by Jobs on Floor and the job page, plus ~25 inventory pages:
  `modules/inventory/components/ReasonDialog.jsx` (min 5 default, inline error, autofocus, maxLength 500).

Differences a user sees: minimum length 0/1/3/5, and when it is not met the button is just disabled with no reason given
(ReasonDialog says "Reason must be at least 5 characters" — the hand-built ones say nothing); button sizes `sm` (doc pages)
vs `xs` (ReasonDialog `:114-118`); cancel button labels "Keep it", "Back", "Close", "Keep it released"; Gang Job cancel uses
`variant="primary"` (`GangJobDoc.jsx:223`) while Order/SOB cancel use `danger`.

**Proposal**: move ReasonDialog to `shared/doc/ReasonDialog.jsx` (re-export from inventory for the old imports), add an
internal `busy` state around `await onConfirm()` (fixes H2), a `tone="danger" | "primary"` prop that maps to the theme
variants instead of `colorScheme`, sizes `sm`, and a counter hint "at least 5 characters". Replace the six modals.

### 1.4 The facts row under the head (5 copies, 1 page different)
Same `Flex gap wrap px pt pb` + `Text xs fg.subtle` label + `Text md semibold` value, three with an optional link:
`OrderDoc.jsx:88-102`, `SobDoc.jsx:112-145` (plus an extra Amount block 139-144 outside the array), `ArtWorkDoc.jsx:161-182`,
`JobSheetDoc.jsx:120-138`, `GangJobDoc.jsx:110-129` (value as a JSX Link). The job page shows its facts as a FieldGrid
instead (`JobFloorDoc.jsx:236-242`), so the last stage looks different from the five before it.

**Proposal** `shared/doc/FactsRow.jsx`:
```jsx
<FactsRow testId="sob-facts" facts={[
  { label: "Quantity", value: "12,000 pieces" },
  { label: "Due", value: "16 Nov 2026", tone: late ? "red" : undefined },
  { label: "Order", value: "OR-0012", to: "/admin/order-received/view/…" },
  amount > 0 && { label: "Amount", value: formatMoney(amount) },
]} />
```
(falsy entries skipped; `tone` -> `indicator.<tone>.fg`; `to` -> RouterLink). Better still: make it a `facts` prop of DocPage
so it sits in the same place on every page (Fiori "header KPIs").

### 1.5 Status word maps (13 maps for 7 document types)
| Document | Copies |
|---|---|
| Order | `OrderReceived.jsx:16`, `OrderDoc.jsx:18` (identical) |
| SOB | `SalesOrderBooking.jsx:14`, `SobDoc.jsx:21` (identical) |
| ArtWork | `ArtWork.jsx:14-16`, `ArtWorkDoc.jsx:25-27`, `JobSheetDoc.jsx:21` (identical, 3 copies) |
| Job Sheet (derived: Cancelled / Job Card made / Complete / Pending) | `JobSheetDoc.jsx:79`, `JobSheetPreparation.jsx:68` (inline, **different Cancelled colour**) |
| Gang Job | `gang-words.js:2` (shared, good) but `JobSheetDoc.jsx:23` keeps its own (no `cancelled`), `JobSheetPreparation.jsx:31` its own next-step words |
| Job Card | `floorWords.js:4-14` (STAGES), `ProductJobCards.jsx:6` (**other colours**), `JobFloorDoc.jsx:68` (raw `status.replace(/_/g," ")`) |
| Customer PO | `CustomerPos.jsx:25` plus a colour remap `TONE` `:33` |
| Material / calculation | `JobMaterialTab.jsx:20`, `JobCalculation.jsx:5` |

`shared/doc/statusRegistry.js:1-4` says it is "the only place document status labels and colours live" but has only inventory
doctypes (mr, rfq, po, grn, …). **Proposal**: add `order`, `sob`, `artwork`, `jobSheet` (resolve: cancelled / card made / complete /
pending), `gangJob` (resolve: cards made), `jobCard` (floorWords' STAGES with hold/ready resolve), `cpo`; let `ListStatus` take
`docType` + `doc` like `StatusIndicator` already does, and delete the 13 maps.

### 1.6 "Link inside a clickable row" (5 copies, 3 styles)
- `<Link href onClick={preventDefault; stopPropagation; navigate}>`: `SalesOrderBooking.jsx:38,42`, `ArtWork.jsx:54`,
  `JobSheetPreparation.jsx:76`, `GangJobs.jsx:105`
- `<Link as={RouterLink} onClick={stopPropagation}>`: `JobsOnFloor.jsx:220` (the right way)
- `<Button variant="link" onClick={navigate}>`: `CustomerPos.jsx:184` (not a link: no middle-click / open in new tab / copy link)

**Proposal** `shared/list/RowLink.jsx`: `<RowLink to={path}>{label}</RowLink>` = RouterLink, `color="link"` token, `onClick` stops
propagation so the row does not open as well.

### 1.7 Smaller helpers repeated
- Today in India: `CustomerPos.jsx:34`, `OrderDoc.jsx:49`, `OrderReceived.jsx:35`, `ArtWorkDoc.jsx:32` — while `utils/dateUtils.js:81`
  `dayInIndia()` exists. `utils/dateHelpers.js:127` `getTodayForInput()` (used by `JobFloorDoc.jsx:93,279`, `JobStepsTable.jsx:60`)
  uses the **browser's** local date, not India (its own comment says UTC).
- `dayAfter`: `OrderDoc.jsx:19`, `SobDoc.jsx:22`. `nameOf`: `SobDoc.jsx:24`, `ArtWorkDoc.jsx:29` (different field lists).
- Number/money formatters re-implemented instead of `shared/doc/format.js`: `CustomerPos.jsx:22-23`, `Home.jsx:19`,
  `JobMaterialTab.jsx:18-19`, `ProductJobCards.jsx:5`, `JobCalculation.jsx:6,40`, `JobsOnFloor.jsx:21`, `floorWords.js:36` (shortDay).
- `GangJobDoc.jsx:21` defines its own `plural(n, one, many)` that shadows format.js `plural(count, word, pluralWord)` (different signature).
- Response unwrapping `res?.data?.data?.data || res?.data?.data || res?.data` in the forms: JobSheet form 7, JobCard form 5,
  Order form 3, SOB 1, RepeatJobSetupModal 1 — one `listOf(res)` helper (already exists in `useCategoryFilters.js:255`).
- Tab-of mappings (`tabOf`) in all six lists (`OrderReceived.jsx:26`, `SalesOrderBooking.jsx:23`, `ArtWork.jsx:27`,
  `JobSheetPreparation.jsx:23`, `GangJobs.jsx:29`, `CustomerPos.jsx:32`): each accepts the same aliases (`cancelled|deleted`, `all`).
  Fine as data, but they exist only because Home passes `location.state.activeTab` in old words (`Home.jsx:28-32`). If Home sent
  `?tab=<key>` (the list's own key, as it already does for Jobs on Floor's `?view=`), the six `tabOf`s and
  `useListReport.js:188,211` state handling could go.
- Document types → page paths: `DocTrail.jsx:301-311` (FLOW_STEPS) and `JobFloorDoc.jsx:33-36` (DOC_TYPES) — and they disagree on the
  SOB's name ("SOB" vs "Sales Order Booking").
- Empty-state texts: fine as per-list words; but the "nothing" glyph differs: `—` (doc facts, ArtWork version, lists) vs `-`
  (`JobFloorDoc.jsx:250`, `JobsOnFloor.jsx:24,54,62,231-234`, `JobStepsTable.jsx:9,49,61,72`, `JobPrintSheet.jsx:11,19-21`,
  `JobMaterialTab.jsx:121`, `JobPlanHistory.jsx:25`) vs `"none"` (`JobPlanHistory.jsx:5`, `JobCalculation.jsx:7,56`).
- Permission checks with alias pairs repeated: `hasPermission("orderreceivedreport_update") || hasPermission("orderReceived_update")`
  in `OrderDoc.jsx:47,87`, `OrderReceived.jsx:40-41`, `CustomerPos.jsx:49-50` (the CPO page checks only one alias of each, so a
  user with only `orderReceived_create` sees Orders' New button but not Add customer PO). Proposal: `usePermission().can("order.update")`
  with the alias list in one place (`routesRegistry.js:96-104` has the same lists).

### 1.8 Dead code
- `modules/order/pages/SalesOrderBooking/components/SobApprovalPanel.jsx` (81 lines) and
  `modules/production/pages/ArtWork/CancelApprovalModal.jsx` (300 lines): imported nowhere.
- Lint: OrderReceivedForm 17 errors, SOB form 26 problems, JobSheet form 9, ArtWorkApprovalPage 40 (31 errors, mostly unused
  vars, one `no-constant-binary-expression`); every doc page, list and Home are lint clean.

---

## 2. Bypassing the shared standard

### 2.1 Fine (uses the standard)
All six lists use ListReport + useListReport; Jobs on Floor feeds ListReport its own `report` object (`JobsOnFloor.jsx:237-241`)
— a reasonable adapter. All six document pages use DocPage, DocTabs (through DocPage), FieldSection, StatusIndicator, NoticeLine.

### 2.2 Bypasses
- **Forms** (`OrderReceivedForm.jsx`, `SalesOrderBookingUpdateForm.jsx`, `ArtWorkUpdateForm.jsx`, `JobSheetPreparationUpdateForm.jsx`,
  `JobCardGenerateForm.jsx`): FormLayout / SectionLayout / ButtonsLayout / CustomButton / CustomSelect / CustomInput / CustomFormLabel,
  no DocPage, no FieldGrid. `<Custom…>` usages: 38 / 49 / 10 / 33 / 43. CustomButton = Chakra `colorScheme="blue"` solid
  (`shared/components/forms/CustomButton.jsx:5-8`, Chakra's #3182CE) while the doc pages' primary is brand #275B9B
  (`styles/theme.jsx:167-172`): **two different blues for "the main button"** depending on whether you are reading or editing.
  Buttons shrunk by inline style `{ height: "1.5rem", fontSize: "0.75rem" }` (`OrderReceivedForm.jsx:2655-2672`) and placed bottom
  left (`Admin/layouts/ButtonsLayout.jsx:12-24`, sticky commented out) — the doc pages put actions top right.
- **Customer PO**: modal form with CustomButton/CustomSelect/CustomFormLabel next to the new Buttons, inline `small` style object
  (`CustomerPos.jsx:9,19,256,263`); Badge for timing / dates differ (`:146,156,192`) instead of ListStatus/StatusIndicator.
- **Job page tabs**: `JobCalculation.jsx`, `ProductJobCards.jsx`, `JobCardInk.jsx` are bordered cards with Badge, `gray.600`,
  `orange.700`, `red.600`, `border="1px solid #CBD5E0"` (`JobCardInk.jsx:21`), title-cased headers ("Pieces In One Pack", "Its Stream",
  `ProductJobCards.jsx:41`) inside an otherwise FieldSection page. JobMaterialTab's warning box is hand-built
  (`JobMaterialTab.jsx:85-90`) rather than NoticeLine.
- **Raw `<select>` with inline style** in the ArtWork revision dialog (`ArtWorkDoc.jsx:348`) next to Chakra inputs.
- **Shared standard's own hard-coded colours**: `shared/list/ListReport.jsx:23-24` `LINE = "#4C585B"`, `TONES.orange = "#FFA800"`,
  `teal.500`; `:31,38` `gray.50`, `gray.600`, `white`. So the list's orange status word (#FFA800, the old toast colour) is not the
  doc page's orange pill (`indicator.orange.fg` #bd3e0c) — the same "Pending" is two oranges. `Admin/utils/lazyLoad.jsx:13` spinner
  `#275B9B` (use `brand.500`). `styles/theme.jsx:178,206-207` danger / form error / required colours as hex.
- **Hard-coded colours in forms** (hex count): JobCard form 113 (`#CBD5E0` ×57, `#F7FAFC` ×20, `#4C585B` ×11), SOB form 63
  (`#275B9B` ×21, `#4C585B` ×12), JobSheet form 39, Order form 26, ArtWork form 14; `"gray.N"`-style literals 30-40 per form.
  `#4C585B` appears in 20+ files (CustomSelect, CustomMultiSelect, Pagination, SearchBar, Breadcrumb, master lists) — it is the
  de facto control border and needs a token (`border.control`).
- **Inline `style={{` objects**: JobCard form 51, SOB form 32, JobSheet form 25, Order form 20, ArtWorkApprovalPage 15.
- Links coloured `blue.600` everywhere (doc pages, FlowPath, lists) — fine visually, but a `link` semantic token would let it follow the theme.
- **Global CSS fights the standard**: `styles/theme.jsx:106-109` forces `text-transform: capitalize !important` on every `th`,
  badge, tag and **`option`**, while the standard and every new page write sentence case. Result: "Comes off the press" shows as
  "Comes Off The Press", "Waste allowed" as "Waste Allowed", and every dropdown option is word-capitalised — including
  product/client names and "Choose the press".

---

## 3. Inconsistencies a user would notice

### 3.1 Status words and colours
| Same thing | Where it differs |
|---|---|
| **Cancelled** | red: Order, SOB, CPO, Job Sheet list (`JobSheetPreparation.jsx:68`), Jobs on Floor (`floorWords.js:13`); **gray**: ArtWork list + page (`ArtWork.jsx:15`, `ArtWorkDoc.jsx:26`), Gang Job (`gang-words.js:2`), **Job Sheet page** (`JobSheetDoc.jsx:79`). The Job Sheet is red in its list and gray on its page. |
| Waiting for approval | yellow (SOB `SobDoc.jsx:21`, Gang `gang-words.js:2`), while the registry rule says orange = waiting on someone (`statusRegistry.js:11-13`) and Jobs on Floor's "Waiting" is orange. |
| Released / In production | cyan / purple in the head pill (`floorWords.js:8,10`), green / green in the Products tab of the same page (`ProductJobCards.jsx:6`). |
| Dispatched | gray status (`OrderReceived.jsx:16`), blue tab (`:20`). |
| Complete vs Completed | SOB tab "Completed", its status "Complete" (`SalesOrderBooking.jsx:18` vs `:14`). |
| CPO "Received" | tab says "To accept" (`CustomerPos.jsx:27`), status says "Received", shown orange via a remap of blue (`:25,33`). |
| Pending orange | list orange #FFA800 vs pill orange #bd3e0c (see 2.2). |

### 3.2 The same quantity / field, different names along the flow
| Thing | Job Sheet page / Gang Job page | Job page / Jobs on Floor |
|---|---|---|
| printing sheets (good sheets) | "Printing sheets" (`JobSheetDoc.jsx:123`, `GangJobDoc.jsx:114`), list "Sheets" (`JobSheetPreparation.jsx:65`) | "Good Sheets Needed" (`JobFloorDoc.jsx:238`, `JobsOnFloor.jsx:228`) |
| sheets from the store | "Paper sheets" (`JobSheetDoc.jsx:124`, `GangJobDoc.jsx:115`) | "Sheets From Store" (`JobFloorDoc.jsx:239`, `JobsOnFloor.jsx:227`) |
| the buyer | "Client" (Orders, SOBs, ArtWorks, Job Sheets, Gang Jobs, CPO) | "Customer" (`JobsOnFloor.jsx:225`, `JobFloorDoc.jsx:247`) |
| the date owed | "Due" (Order, SOB), "First due" (CPO), "Delivery date" / "Delivery" (job) | |
| quantity | "Quantity … pieces" (Order/SOB/AW facts), "Pieces" (CPO, job rows), "Production" (Job Sheet), "Planned" (Gang Job, Product cards) | |
| the SOB | "SOB" everywhere except "Sales Order Booking" in the job's Documents table (`JobFloorDoc.jsx:34`) | |
| Title Case vs sentence case | "Good Sheets Needed", "Sheets From Store", "Held For This Job", "Free Stock" (`JobMaterialTab.jsx:95`) vs sentence case everywhere else (the commit e7425f55 introduced the title-case ones on purpose; then make it one rule). | |

### 3.3 One document, two URLs
The job page answers at `/admin/job-card-generate/view/:id` (title "Job Card", `routesRegistry.js:126`; FlowPath links there,
`DocTrail.jsx:308`; Gang Job, Job Sheet and their lists link there) **and** `/admin/manufacturing/jobs/:id` (title "Job on Floor",
`routesRegistry.js:277`; Jobs on Floor links there via `floorWords.js:2`). Breadcrumb, browser title and highlighted menu differ
with the way you came. The flow routes also lack the `docPage` / `doc` keys the inventory docs use for the breadcrumb number
(`routesRegistry.js:22-30` doc vs `:100-103,115,126`). JobFloorDoc and JobsOnFloor have no `<Helmet><title>` (every other flow page has).

### 3.4 Dates
- Doc pages and lists: `formatDate` "16 Nov 2026" (`shared/doc/format.js`). Jobs on Floor: `shortDay` "16 Nov", no year
  (`floorWords.js:36`, `JobsOnFloor.jsx:232,234`). Calculation: own `toLocaleString` with 2-digit hour (`JobCalculation.jsx:6`).
  Forms: `toDisplayDate` / `formatDateForDisplay` "16/11/2026" (`utils/dateUtils.js:13-19`, `utils/dateHelpers.js:46-64`) plus the
  browser's native date input. So the same date reads "16 Nov 2026" on the page and "16/11/2026" one click later in its form.

### 3.5 Buttons, messages, after-save
- Reading vs editing: brand-blue primary top right (DocHeader) vs Chakra-blue small buttons bottom left (forms). Label style
  "Complete order" vs "Update Order" / "Create Order " (trailing space, `OrderReceivedForm.jsx:2665`).
- After Save the forms go to different places: Order -> the list (`OrderReceivedForm.jsx:1545`), SOB -> `navigate(-1)`
  (`SalesOrderBookingUpdateForm.jsx:1072`), ArtWork -> its doc page (`ArtWorkUpdateForm.jsx:613-619`, the right one), Job Sheet ->
  `navigate(-1)` (`JobSheetPreparationUpdateForm.jsx:1970`). Should always be the saved document's page.
- Errors: doc pages toast them (3 s); the job page and Jobs on Floor show them inline (notice line `JobFloorDoc.jsx:223`, text
  `JobsOnFloor.jsx:245`); job page tabs show red text (`JobCalculation.jsx:26`, `ProductJobCards.jsx:28`); forms inline + toast.
- Toasts: every action success is titled "Saved" (`SobDoc.jsx:65`, `ArtWorkDoc.jsx:69`, …) even for Approve / Send / Cancel.
  Error toast is dark grey #3F4254 and disappears after 3 s (`hooks/useCustomToast.jsx:17-22,45,83-85`) — a long server refusal
  ("Release stops until …") is gone before it is read.
- Late shown in red on the Order page and list, not on the SOB page (same due date, `SobDoc.jsx:115`).

### 3.6 Loading / empty
- Doc pages: a grey sentence "Reading the SOB…" (5 pages + "Reading the job…", "Reading the material…"); lists: Skeleton rows
  (`ListReport.jsx:116`); Home: a sentence (`Home.jsx:132`); route chunks: a spinner (`lazyLoad.jsx:11-15`). Three loading looks.
- Empty: lists word theirs well ("No SOBs here. An SOB is made when its Order is completed.") — good; doc tabs: "No change recorded
  yet." / "Nothing sent or approved yet." / "Nothing has changed on this job's plan yet." — fine.
- History tab: five doc pages use ChangeHistory (`DocTrail.jsx:401-421`), the job page its own JobPlanHistory (`JobPlanHistory.jsx`)
  with different columns ("What changed" vs "What"), and the job page has no FlowPath (StagePath instead, `JobFloorDoc.jsx:39-56`).

---

## 4. UI quality vs an enterprise ERP (Fiori / Dynamics 365)

| Area | State | Gap |
|---|---|---|
| Header facts | Good on 5 doc pages (key figures, late in red, links). | Job page has none in the head (FieldGrid below), SOB has no late colour. Make facts a DocPage slot. |
| One emphasized action | Good: each doc page computes its next step as primary (Fiori "next action"); lists have one primary (New …). | Ctrl+S runs it (H1). Job page always shows "Job schedule" as secondary (navigation competing with Release, `JobFloorDoc.jsx:303`). |
| Message handling | Notice line (one sentence, next step / blocker) is excellent. | Toast errors vanish in 3 s, grey not red; no message log (Fiori message popover); "Saved" for every action. |
| Form validation | Inline FormErrorMessage exists (11-19 per form) and useFormSubmit suppresses duplicate toasts. | On a 3,000-line form an error at the top is invisible when Save at the bottom is pressed: no scroll/focus to the first error (`hooks/useFormSubmit.jsx:253-262`; `scrollIntoView` count 0 in four of five forms). Reason dialogs disable their button silently. |
| Unsaved-changes guard | DocPage has a full guard (`DocPage.jsx:79-95`) — but doc pages are read-only, and the five forms that are edited have none (no `useBlocker` / `beforeunload`), although each computes `isDirty` already (Order 2, SOB `:868`, JobSheet `:1875`, …) and uses it only to disable Update. `modules/inventory/hooks/useUnsavedChanges.js` exists. |
| Keyboard | Rows open with Enter (`ListReport.jsx:124-125`), tabs are real tabs, StatTiles focus ring. | Sort headers are click-only `Th` (`ListReport.jsx:103-107`): not focusable. Material rows expand on click only (`JobMaterialTab.jsx:114`, `Tr` not focusable). mod+S hazard. |
| Accessibility | Good aria-labels on list search/filters/checkboxes, `aria-sort`, `aria-current` in FlowPath, `role=status` on notices. | Reason textareas labelled only by aria-label; JobReadyCheck icons `aria-label` on a non-role Box (`JobReadyCheck.jsx:19`); colour-only "late" on SOB; global `capitalize` changes names read by screen readers too. |
| Tablet | DocPage, FieldGrid, lists wrap / scroll horizontally; facts wrap. | Controls are 24-28 px high (`theme.jsx:161-163`), the row ⋯ button 28 px (`ListReport.jsx:54`), Jobs on Floor toggle has 11 tabs in a scroller; forms use fixed widths in inline styles. Fiori's compact density is for mouse; a factory tablet wants "cozy" (≥ 36-40 px) at `md` and below. |
| Loading skeletons | Lists yes. | Doc pages, Home, job tabs: text only; every back-navigation to a doc page flashes "Reading…" because nothing is cached. |
| Long forms | 933-4,160 lines, 20-32 `useState`s in one component, no sections nav, no sticky action bar. | Fiori object page: anchor bar of sections + sticky footer toolbar. Medium term: DocPage edit mode with FieldSection/FieldGrid per section and section anchors; long term split each form into section components. |

---

## 5. Performance

### 5.1 Build (`npx vite build`, built in 19 s, 330 JS chunks, ~8.3 MB JS total)
Largest chunks (raw / gzip):
| Chunk | Size | Notes |
|---|---|---|
| ArtWorkApprovalPage | **1,682 KB / 536 KB** | The **public page the client opens from the email** (`App.jsx:34-45`). Statically imports `html2canvas`, `jspdf`, `pdfjs-dist`, `@react-pdf/renderer` and the ArtworkPDF template (`ArtWorkApprovalPage.jsx:65-69`); pdf worker from `unpkg.com` at runtime (`:71`, cmaps/fonts `:780-862,2167-2171,3222-3226`). PDF building is only needed on Download / annotate; viewing needs pdfjs. |
| pdf.worker.min | 1,087 KB | bundled for `dispatch/utils/pdfChallanParser.js` (and unused by the approval page, which uses unpkg). |
| index (main) | 909 KB / 291 KB | React + Chakra v2 + framer-motion + emotion + router + query. Normal for Chakra v2; no stray heavy lib found in it. |
| jspdf.es.min | 597 KB / 177 KB | approval page + ProductDetailReport. |
| pdf (pdfjs) | 329 KB / 96 KB | |
| index.es (@react-pdf / html2canvas) | 159 KB / 53 KB | |
| JobSheetPreparationUpdateForm | 145 KB / 38 KB | |
| JobCardGenerateForm | 104 KB / 24 KB | |
| SalesOrderBookingUpdateForm | 93 KB / 23 KB | |
| lodash | 72 KB / 27 KB | whole lodash for `cloneDeep`, `isEqual`, `isEqualWith` only (all five forms `import _ from "lodash"`). |
| OrderReceivedForm | 71 KB / 20 KB | |
| OrderReceived (list) | **34 KB / 11 KB** | vs 3.8 KB for the SOB list: statically imports RepeatJobSetupModal (1,340 lines) shown only on "Repeat an order" (`OrderReceived.jsx:14,91`). |
| JobFloorDoc 32 KB, ArtWorkDoc 18 KB, ArtWorkUpdateForm 17 KB, JobsOnFloor 14 KB, CustomerPos 13 KB, JobSheetDoc 10 KB, SobDoc 10 KB, GangJobDoc 9 KB, OrderDoc 8 KB, ListReport 6 KB, Home 6 KB, lists 4-6 KB | fine |

Lazy loading itself is good: every route is `lazyPage` with preload on sidebar hover and a one-time reload on stale chunks
(`Admin/utils/lazyLoad.jsx:36-82`). Fonts: Poppins 4 weights incl. Devanagari subsets (~50 KB each, only if used — fine).

### 5.2 Requests
- **Master lists of 5,000-50,000 rows on every form open, cache off**: Order form `/product?limit=10000`, `/client?limit=10000`,
  `useCache: false` (`OrderReceivedForm.jsx:444-450`) and again `clientService.getAll({ limit: 10000 })` on refresh (`:471`); SOB form
  clients 10,000, products 5,000, inks **50,000** (`SalesOrderBookingUpdateForm.jsx:170-177`); ArtWork form clients 10,000, products
  5,000 (`ArtWorkUpdateForm.jsx:129-132`); Job Sheet form inks 50,000, laminations, pestings, coatings 1,000 each plus categories,
  paper types, machines with raw `apiClient.get` in effects (`JobSheetPreparationUpdateForm.jsx:571,581,628,691-694`); Job Card form
  the same 3 **in sequence** (`JobCardGenerateForm.jsx:2087-2089`). Customer PO already uses server search (`useRemoteSearch`,
  `CustomerPos.jsx:57`) — the pattern to copy.
- **Waterfall** on the job page: `[job, ready-check]` → `operations` → `plan-options` (`JobFloorDoc.jsx:100-111`); plan-options
  does not depend on the first answer. Repeated on **every window focus** (`:119-123`), no debounce.
- **Same heavy request, two cache keys**: `/job-floor/signals` (reads every open job) as `["home-release-signals"]` on Home
  (`Home.jsx:85-91`) and `["job-floor-signals", plantId]` on Jobs on Floor (`JobsOnFloor.jsx:106-114`): Home → Jobs on Floor asks twice.
- **No caching on doc pages**: all six use `useEffect` + `useState`, so Back, FlowPath hops and tab returns re-read the document,
  its trail and its side reads each time; actions reload `load` then `reloadTrail` in sequence. Lists, Home and Jobs on Floor use
  react-query with staleTime 15-60 s — good.
- Data fetched maybe unused: ArtWorkDoc reads `/user/dropdown` (all users) on every open just to name designers
  (`ArtWorkDoc.jsx:52-54`); CustomerPos reads `/customer-pos/options` on mount even if the form is never opened (`CustomerPos.jsx:60-63`).
- Polling: Home 60 s, Jobs on Floor list 30 s + `refetchOnWindowFocus: "always"`, signals 60 s/300 s. Acceptable; with the key fix
  above they share.
- `URL.createObjectURL` preview never revoked (`ArtWorkDoc.jsx:113`) — small leak per upload.

### 5.3 Re-renders
- The forms are single components of 3-4 k lines with 20-32 `useState`; every keystroke re-renders the whole JSX tree.
  `isDirty = !_.isEqual(salesOrderBooking, initial)` deep-compares the whole SOB on every render
  (`SalesOrderBookingUpdateForm.jsx:868`). JobCard form has 0 `useMemo/useCallback`. This is the main hotspot; the doc pages and
  lists are small and fine.
- `useCustomToast` returns new functions each render (`hooks/useCustomToast.jsx:79-103`), which is why `CustomerPos.jsx:62` disables
  the deps lint.
- Jobs on Floor renders up to 100 rows client-side with up to three Chakra Tooltips per row (`JobsOnFloor.jsx:56,61,209`) and
  re-sorts on every render (`:164-171`, not memoized). Fine at today's volume; memoize `shown` if jobs grow.
- ListReport: `columns`/`rowMenu` re-created per render in every list; `Toggle` is memoized. Fine for 25 rows/page.

### 5.4 Lists and images
- Lists are server-paged (25/page) except Jobs on Floor (all active jobs, client paging 100, and it says when some are beyond
  the server cap, `JobsOnFloor.jsx:268`) — acceptable.
- Child tables on doc pages render everything (Job Sheet rows, Gang streams, materials, steps): small by nature, fine.
- Images: ArtWork design and Job Sheet print files have max sizes but no width/height or `loading="lazy"`
  (`ArtWorkDoc.jsx:185`, `JobSheetDoc.jsx:206-209`) — minor layout shift.

---

## 6. Ranked plan

| # | Change | Gain | Effort | Files |
|---|---|---|---|---|
| 1 | mod+S only for real Save: DocPage binds the shortcut only when `primaryAction.shortcut` (or `kind: "save"`) is set. | safety (H1) | S | `shared/doc/DocPage.jsx:63-77` |
| 2 | Lazy-load the PDF stack on the client approval page: `await import("jspdf")`, `import("html2canvas")`, `import("@react-pdf/renderer")` + template inside the download/annotate handlers; pdfjs worker self-hosted (`pdfjs-dist/build/pdf.worker.min.js?url`) instead of unpkg. Expect the page chunk to drop from 1.7 MB to roughly a few hundred KB (pdfjs stays for viewing). | speed for clients | M | `production/pages/ArtWork/ArtWorkApprovalPage.jsx:65-71, 780-862, 2167, 3205-3268, 3642` |
| 3 | `useFlowDoc` + `useDocAction` on react-query (`useDocQuery`/`useDocMutation`), trail as a query, invalidate list/counts/home keys after each action; `DocState` with skeleton. Removes 6 load + 7 act copies, fixes stale lists (H5), instant Back. | consistency + speed | M | new `modules/order/components/useFlowDoc.js`; `OrderDoc`, `SobDoc`, `ArtWorkDoc`, `JobSheetDoc`, `GangJobDoc`, `JobFloorDoc`, `DocTrail.jsx:319-332`, `CustomerPos.jsx:72-87`, `GangJobs.jsx:61-74` |
| 4 | Order-flow statuses into `statusRegistry.js`; `ListStatus` by docType; list tones from `indicator.*` tokens. One word and one colour per status everywhere (Cancelled, Waiting, Released…). | consistency | M | `shared/doc/statusRegistry.js`, `shared/list/ListReport.jsx:23-27`, the 13 maps in 1.5 |
| 5 | Shared ReasonDialog in `shared/doc` with built-in busy, `tone`, size sm, min-length hint; replace the 6 hand-built modals; same min length everywhere. | consistency + H2/H4 | S-M | `inventory/components/ReasonDialog.jsx` → `shared/doc/ReasonDialog.jsx`; `OrderDoc:151-164`, `SobDoc:219-232`, `ArtWorkDoc:364-369`, `JobSheetDoc:240-253`, `GangJobDoc:213-226`, `CustomerPos:278-288` |
| 6 | `FactsRow` (or DocPage `facts` prop) and `RowLink`; job page gets head facts too. | consistency | S | `shared/doc/FactsRow.jsx`, `shared/list/RowLink.jsx`; 5 doc pages, 5 lists, `CustomerPos.jsx:184`, `JobFloorDoc.jsx:236-242` |
| 7 | One vocabulary for the flow: sheets (Printing/Paper vs Good Sheets Needed/Sheets From Store), Client vs Customer, Due vs Delivery, SOB name, one case rule; one URL for the job page (redirect `/job-card-generate/view/:id` → `/manufacturing/jobs/:id` or the reverse), Helmet titles, `docPage` registry keys. | clarity | S | `JobSheetDoc.jsx:123-124`, `GangJobDoc.jsx:114-115`, `JobSheetPreparation.jsx:65`, `JobsOnFloor.jsx:225`, `JobFloorDoc.jsx:34,247`, `JobMaterialTab.jsx:95`, `DocTrail.jsx:308`, `floorWords.js:2`, `routesRegistry.js:100-126,277` |
| 8 | Toasts: errors red, stay until closed (or 8 s), success titled by the action; one `getErrorMessage(err)` replacing the 11 `err?.response?.data?.message`. | message handling | S | `hooks/useCustomToast.jsx:17-22,45,83-85` + call sites in 1.2 |
| 9 | Forms: unsaved-changes guard from their existing `isDirty` (`useBlocker` + `beforeunload`, as DocPage does), scroll + focus the first invalid field in `useFormSubmit`, sticky ButtonsLayout with `variant="primary"/"secondary"` instead of CustomButton; after save go to the document's page. | data safety + clarity | M | `hooks/useFormSubmit.jsx:253-262`, `Admin/layouts/ButtonsLayout.jsx`, `shared/components/forms/CustomButton.jsx`, 5 forms (onSuccess lines in 3.5) |
| 10 | Stop loading 10k-50k master rows per form open: server search (`useRemoteSearch`) for clients/products/inks, cached dropdowns (drop `useCache:false`), `Promise.all` in the Job Card form. | speed | M | `OrderReceivedForm.jsx:444-471`, `SalesOrderBookingUpdateForm.jsx:170-177`, `ArtWorkUpdateForm.jsx:129-132`, `JobSheetPreparationUpdateForm.jsx:571-694`, `JobCardGenerateForm.jsx:2087-2089` |
| 11 | Requests on the job floor: one key for `/job-floor/signals` (Home + Jobs on Floor), job page first read in one `Promise.all`, focus reload throttled (≥ 30 s) or via react-query `refetchOnWindowFocus`. | speed | S | `Home.jsx:85-91`, `JobsOnFloor.jsx:106-114`, `JobFloorDoc.jsx:98-123` |
| 12 | Theme: drop `capitalize !important` on `th`/`option`/badge/tag (check the old master lists after), add `border.control` (#4C585B) and `link` tokens, danger/error colours as tokens, list orange = indicator orange. | consistency | S-M | `styles/theme.jsx:106-109,178,206-207`, `ListReport.jsx:23-38`, `lazyLoad.jsx:13`, `CustomSelect.jsx`, `CustomMultiSelect.jsx` |
| 13 | Small bundle wins: lazy `RepeatJobSetupModal` (Orders list 34 → ~5 KB), lodash per-method imports or `structuredClone` + a small deep-equal (72 KB chunk), revoke object URLs. | speed | S | `OrderReceived.jsx:14,91`, 5 forms' `import _`, `ArtWorkDoc.jsx:113` |
| 14 | Keyboard and tablet: sort headers as buttons, material rows focusable with Enter/Space, `cozy` sizes (≥ 36 px) below `lg` for buttons, inputs and the row ⋯ button; job page tabs (Calculation, Products, Ink) moved onto FieldSection/StatusIndicator/tokens. | accessibility | S-M | `ListReport.jsx:52-60,103-107`, `JobMaterialTab.jsx:114`, `theme.jsx:158-164`, `JobCalculation.jsx`, `ProductJobCards.jsx`, `JobCardInk.jsx` |
| 15 | Clean-up: delete `SobApprovalPanel.jsx`, `CancelApprovalModal.jsx`; fix the lint errors in the four forms and the approval page. Longer term (L): move the forms onto DocPage edit mode with FieldSection/FieldGrid sections and an anchor bar, and split each into section components (memoized). | maintainability | S (clean-up) / L (forms) | files named |

What is fine and should stay: ListReport/useListReport (URL-kept state, server sort/paging, separate counts query, debounced
search, keepPreviousData), DocPage/DocHeader (one primary, notice line, tabs in the URL, side panel), FlowPath/ChangeHistory,
next-step-as-primary logic on every doc page, disabled primaries explained by the notice (Job Sheet, Gang Job), route-level lazy
loading with preload and stale-chunk reload, the `__v` version check in the API client.
