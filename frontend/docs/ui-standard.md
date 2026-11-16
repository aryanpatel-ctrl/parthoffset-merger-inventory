# UI standard

How a screen of this app looks and behaves. It follows the owner's three rules (2026-11-09):
- **at a glance:** what matters most is at the top;
- **clarity over complexity:** detail goes in tabs and sections, and empty fields are hidden;
- **action-oriented:** each page says what is happening and what to do next, with one clear primary action.

It follows ERPNext / Frappe's document UI, checked against SAP Fiori and Dynamics 365. The background is in `research_notes/Frontend ERP UI check/erp-ui-standards.md`.

The kit is `src/shared/doc` (`index.js` lists its parts). The section numbers below are the ones the kit's code comments cite.

**Old screens:** SOB, ArtWork, Job Sheet, Job Card and Gang Jobs keep their old look (the owner's rule, 2026-11-10). New features on them go inside that look. New documents, including every manufacturing document of `backend/docs/manufacturing-erp-flow.md`, use this standard.

## 1. Lists
- **One list per document type.** The list's views (`?view=` or tabs) are its statuses, each with its count.
- **"All" view:** shown only when the list needs one. Clicking the active view again clears it.
- **Status:** each row's status is a `StatusIndicator` from the registry (§7), never a local colour map.
- **Opening a row** goes to the document's own page (one address per document). It never opens a popup.
- **Workflow actions** (Approve, Issue, Cancel…) are on the document page. A list keeps only actions that need no reading of the document.
- **Empty list:** says what is missing and how to make the first one.
- **Export:** where the list has it, it gives the rows as filtered.

## 2. Home page
One card for each kind of waiting work, each showing a count and opening the list it counts.
- **Red:** late or stuck.
- **Orange:** waiting for someone here.
- **Blue:** waiting for someone outside.
- **Nothing waiting:** a card with nothing in it is listed quietly under "Nothing waiting".

## 3. Document pages (`DocPage`)
### 3.1 Head (`DocHeader`)
- **Sticky head:** it shows the title (the document number), a subtitle, and **one** status pill.
- **Controls, left to right:** `[Create ▾] [print] [⋯] [extra] [Secondary] [Actions ▾] [Primary]`.
- **Exactly one primary action:** the next step of the document's workflow.
- **Actions the user may not take are left out, not greyed out.** If an action is shown but can't be done now, the notice line (§3.2) says why.
- **Dangerous actions** (Cancel, Unrelease…) go in `Actions ▾`, in red, and ask for a reason (§4.3).
- **Print:** every document that leaves the building, or goes to the floor, prints.

### 3.2 Notice line (`NoticeLine`)
At most one sentence under the head, saying where the document stands and what is expected next. Colour: blue for information, yellow for waiting, orange for "needs you", red for an error.

### 3.3 Tabs (`DocTabs`)
- **Order:** Details comes first, Connections last.
- **Hidden:** an empty tab isn't shown, and a single tab shows no tab bar.
- **Address:** the open tab is kept in `?tab=`.

### 3.4 Sections and fields (`FieldSection`, `FieldGrid`)
- **Grouping:** fields are grouped under short headings.
- **Read mode:** each field is a label with plain text. Empty fields are hidden.
- **Edit mode:** the same layout, with inputs.

### 3.5 Editing
- **One page for viewing and editing.** A draft opens ready to edit. A submitted document is read-only, and is changed only by its actions.
- **Save:** mod+S saves while there are edits.
- **No workflow step on a keystroke:** a step (Submit, Approve, Release, Issue) never runs from a key.

### 3.6 Child tables (`ItemsGrid`)
- **One grid for read and edit,** with the same columns, so the page looks the same.
- **Errors:** a row's error shows on that row.

### 3.7 Connections (`ConnectionsPanel`)
- **What it shows:** the linked documents by group (Source, Purchase, Stock…), each with its count and up to five numbers, plus a "+" to make the next one.
- **Every page:** every document page shows its connections here, not in a table of its own.

### 3.8 Side panel (`DocSidePanel`)
From the `lg` width, a 240px panel on the right (owner 2026-11-16) lists who did what and when (created, submitted, approved…), then the document's connections, its related pages and lines; on a phone it comes under the content. A list keeps its status filters on the left (as ERPNext's list sidebar).

### 3.9 Activity (`ActivityFeed`)
- **Where:** under the tabs, on every tab.
- **Entries:** each entry shows one relative time and groups its field changes.
- **Filter:** a switch shows everything, or workflow events only.
- **The only history view:** no page has its own history table.

### 3.10 Progress (`ProgressBar`)
A quantity is shown as one bar of parts: for example received, in process and lost against the job's quantity, as on ERPNext's Work Order.
- **Colours:** the status colours, so green always means done.
- **Words:** the same figures are written under the bar.
- **Over the total:** a bar past its total says by how much.
- **The arithmetic:** `progress.js`, tested by `npm run test:progress`.

### 3.11 After an action
- **Stay on the document:** after Save, Submit or a workflow step, the page stays and shows the next step.
- **Leaving with edits:** leaving the page with unsaved edits asks first (`useLeaveGuard`).

### 3.12 Numbers and dates (`format.js`)
- **Numbers:** Indian grouping (1,00,000); a quantity always shows its unit.
- **Dates:** shown as 13 Nov 2026, with relative times ("3 days ago") in Activity.
- **No raw codes:** no raw status code (`in_process`) or id ever reaches the screen.

## 4. Messages
### 4.1 Words
- **Sentence case:** no ALL CAPS, and no Title Case beyond the first word.
- **Plain words:** say what happened and what to do next, in plain English.

### 4.2 Which control
- **Toast:** a short "Saved" after an action.
- **Notice line:** what stands on the document (§3.2).
- **Dialog:** only to confirm or to ask a reason.
- **Server refusal:** shown in the server's own words.

### 4.3 Reasons
- **A reason is asked:** to cancel, unrelease, put on hold, or accept a warning. One `ReasonDialog` (from the kit) asks for it, with its minimum length.
- **Kept:** the reason is shown in Activity.

### 4.4 Not found and loading
- **Not found:** `DocNotFound` says "<Document> not found" and gives "Back to the list".
- **Loading:** `DocLoading` while the page reads.

## 5. Forms
- **Validation on Save:** each error is shown at its field, and the first one is scrolled to.
- **Pickers:** master data is picked from a search list, never typed.

## 6. A document's derived state
- **One place:** a page's status, notice line and grid read one set of derived rules (e.g. `modules/inventory/utils/materialRequisition.js`). They are never spread over components.

## 7. Status registry (`statusRegistry.js`)
- **The only place** status words and colours live, for every document type.
- **Colours:** gray (draft, closed), orange (waiting for us), yellow (waiting), blue (in hand), green (done), red (cancelled or refused). Purple and cyan are kept for later.
- **Same words everywhere:** the same status reads the same on the list, the page and any other screen.
- **New documents:** a new document type adds its states here first.

## 8. Rollout
- **Already on `DocPage`:** the inventory documents.
- **New documents:** each one is built on it from the start.
- **Old screens:** they move only when the owner asks.
