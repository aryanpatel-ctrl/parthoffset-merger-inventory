# Frontend: our order flow against SAP Fiori and Dynamics 365

*9 November 2026. What we measured against: SAP Fiori design guidelines, Dynamics 365 / Fluent form and list patterns, and the PrintVis and Esko approval UI where public. We reviewed every screen from Home to the Job Card, with file and line references. Detailed notes and the 50-rule checklist are in `research_notes/Frontend ERP UI check/`.*

## Where we stand

**The structure is already right.**
- All six lists use the shared list (search, filters, status tabs with counts, sortable headers, ⋯ per row).
- All six document pages use the shared document page, with the next step as its one main button.
- This matches Fiori's list report and object page and Dynamics 365's list and details pages.

**What separates us from them is consistency and finish, not layout:**
- **Copied code drifts.** The same 15–40 lines are copied into every document page (loading, actions, toasts, facts, reason boxes). Each copy has drifted a little, so the same thing looks or behaves differently from page to page.
- **Statuses aren't kept in one place.** 13 separate status maps for 7 document types. "Cancelled" is red on one screen and grey on another; "Pending" is two different oranges.
- **Quantities have two names.** "Printing sheets / Paper sheets" on the Job Sheet, but "Good Sheets Needed / Sheets From Store" on the job page. The same goes for Client vs Customer and Due vs Delivery.
- **The five forms are still the old look.** Each is 900–4,200 lines: small blue buttons at the bottom left, no unsaved-changes guard, and no jump to the first error.
- **Pages are heavier than they need to be:**
  - The client's artwork approval page loads 1.7 MB.
  - Forms download master lists of 5,000–50,000 rows every time they open.
  - Document pages cache nothing, so Back reads everything again.

## Already fixed (four hazards)

1. **Ctrl+S could run a workflow step.** It could complete an Order, approve an SOB, release a job or email the client. It now only saves unsaved edits.
2. **The reason dialog could be confirmed twice.** It now has its own busy state, says how long the reason must be, and is the one shared dialog.
3. **Customer PO Accept buttons spun together.** Each row now has its own. Cancelling a PO needs a reason, through the shared dialog.
4. **Lists showed the old status after an action.** Any save or action now marks the flow's lists, counts and Home stale.

## The plan

### A. Shared foundation (once, then every screen uses it)

| # | Change | Fiori / D365 rule it meets |
|---|---|---|
| A1 | **One status registry** for every flow document. Its word and its colour, by five meanings: neutral, positive, critical, negative, information. Lists and pages read only from it | Status uses five meanings, colour plus a word |
| A2 | **`useFlowDoc` + `useDocAction`** on react-query. One way to read a document (cached, so Back is instant), with loading and not-found handled. One way to run an action: busy, a toast in plain words, the server's reason on failure, related lists refreshed | One busy pattern; errors say what to do next |
| A3 | **`FactsRow`** (header facts, at most 5) and **`RowLink`** (a link in a row that also opens in a new tab) | Header has at most 5 facts; the first column is the record's link |
| A4 | **Theme tokens instead of hard-coded colours.** Drop the forced capitals on table headers and dropdowns, so names show as typed | One look; sentence case |
| A5 | **Messages.** Errors are red and stay until closed (Fiori: errors are never toasts). Success toasts drop "Saved" and say what happened | Message rules 41–43 |

### B. Screen by screen, in the flow's order, each checked with you

The order is Order → Customer PO → SOB → ArtWork → Job Sheet → Gang Job → Job Card. Each one gets:
- **One vocabulary:** the same words for the same quantity on every page, and one date format (9 Nov 2026).
- **Header facts:** at most 5, through `FactsRow`; the job page gets real header facts too.
- **A form that behaves like an ERP form:**
  - labels above fields, required marks from the field itself;
  - a sticky Save / Cancel bar at the bottom right in the brand style;
  - "Leave without saving?" when there are edits;
  - on Save, the first error is focused and every error listed;
  - after Save, back to the document's page.
- **One job page address** with one title and breadcrumb.

### C. Speed

| # | Change | Gain |
|---|---|---|
| C1 | Artwork approval page: load the PDF and print libraries only when used, and host the PDF reader ourselves instead of unpkg.com | 1.7 MB → about 0.3 MB for the client's first open |
| C2 | Forms: search master data as you type (paper, inks, users) instead of downloading 5,000–50,000 rows; keep the small lists cached | Forms open in a fraction of the time |
| C3 | Job page: its first reads in parallel; one cache key for the floor signals; no full re-read on every window focus | Fewer round trips; Home → Jobs on Floor stops asking twice |
| C4 | Lodash per function instead of the whole library; the repeat-order dialog loaded on demand | Smaller pages |
| C5 | Forms: split the 3,000–4,000-line forms into sections so a keystroke re-draws one section, not the whole form | Typing stays smooth on a factory tablet |

## Order of work

A1 → A2 → A3 → A4 → A5. Then each screen in B with its share of C, one at a time, checked by you before the next. The approval page fix (C1) can go first on its own, since the client sees it.

## Done on 10 Nov 2026

| Item | What changed |
|---|---|
| C1 | The ArtWork approval page loads its PDF and print libraries only when they are used. The PDF reader's worker, character maps and fonts are ours (`public/pdfjs`), not unpkg.com. Its first download went from 1,682 KB to 209 KB. |
| B, forms | One Save bar (`shared/form/FormBar`) on the Order, SOB, ArtWork, Job Sheet and Job Card forms. It sits at the bottom right in the brand style, and Ctrl+S saves. After a refused Save it lists every problem and puts the cursor on the first. Leaving with unsaved edits asks "Discard changes?". Only the user's own typing or picking counts as an edit, so an untouched form never asks. After a Save the form opens the document's page (Order, SOB, Job Sheet; ArtWork and Job Card already did). DocPage uses the same guard (`shared/doc/useLeaveGuard`). |
| B, words | The Job Sheet and Gang Job pages say Good Sheets Needed and Sheets From Store, as Jobs on Floor and the job page do. Jobs on Floor, the job page and its export say Client, as every other flow page does. Four copies of "today in India" now use the shared `dayInIndia()`. |
| C2 | The Job Sheet and Job Card forms read the 3,236 inks from the cached dropdown list shared with the SOB form, not a fresh full download on every open. |
| C4 | Lodash: only the three functions used are bundled (the 72 KB library chunk is gone). The repeat-order dialog loads when Repeat Order is pressed. |
| Bug | Ctrl+S did nothing on a page whose layout held a closed popover: a hidden popover still counts as `role=dialog`. Only a visible dialog now stops the key. |

Still open: C5 (splitting the 3,000–4,000-line forms into sections) needs its own pass, one form at a time.
