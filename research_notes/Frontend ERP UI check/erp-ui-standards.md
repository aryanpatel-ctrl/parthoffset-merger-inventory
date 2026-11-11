# ERP UI/UX standards to audit our screens against

Researched 2026-11-09 for the Parth Offset platform (offset printing and carton packaging ERP, React + Chakra UI).

## How to read these notes

- Every rule gives the rule, the reason, and the source. Numbers are quoted only when the guideline itself states them.
- **SAP Fiori sources.** experience.sap.com/fiori-design-web now redirects to sap.com/design-system/fiori-design-web/..., and that site refuses automated fetches (HTTP 403). The Fiori text below was read from the Internet Archive snapshot of experience.sap.com (January 2025, guideline version 1.128). URLs are given as the canonical experience.sap.com address, which redirects for a human in a browser. Some pages also have a known sap.com/design-system address, given where we have it.
- **Microsoft sources** are Dynamics 365 Finance & Operations (F&O) and Business Central (BC) pages on learn.microsoft.com, plus Fluent 2. They were read live.
- **Print MIS sources.** Little public UX documentation exists. What was found is in section 8.
- Where SAP and Microsoft disagree, the conflict and a recommendation are listed in section 9.

---

## 1. List and worklist pages

### 1.1 Choosing the page type
- **List report:** finding and acting on items in a large set by search, filter, sort and group. **Worklist:** working through a comparatively small set of items one by one ("Users have numerous work items and need to decide which ones to process first"). **Initial page:** the user already knows the ID (for example a scanned code). Why: each floorplan is tuned for one job, so a list for finding should not double as a queue for processing.
  Sources: https://experience.sap.com/fiori-design-web/list-report-floorplan-sap-fiori-element/ and https://experience.sap.com/fiori-design-web/work-list/ (now https://www.sap.com/design-system/fiori-design-web/v1-142/page-types/floorplans/work-list/usage)
- **D365:** use a stand-alone List Page only when the list has no single matching details page. Otherwise merge list and details into one form (Details Master), "to improve performance when moving between a list and details" and to allow bulk editing in the list.
  Source: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/list-page-form-pattern

### 1.2 Filter bar and search
- The filter bar sits in the page header. The basic search field comes first and uses placeholder text instead of a label. Filter labels sit above their inputs. A mandatory filter has an asterisk. Do not put a search field in the table toolbar.
- **Live update is the default:** filtering happens on every change. Use a Go button (manual mode) only when the unfiltered volume is too large or users must enter several values before results are useful.
- **The filter bar must always describe what is shown.** While data is refreshing, the table is busy. If filters changed but were not yet applied, the content is greyed out.
- **Collapsed summary:** "1 filter active" or "n filters active", plus a comma-separated list of up to **5** filters, then "…". With nothing applied it reads "No filters active". The list report variant uses "Filtered By (x): …" and "Not filtered".
- **Adapt Filters** shows the number of active filters in brackets, because a filter can be active without being visible.
- Ship a default set of filters that are mandatory, frequently used, or vital for cutting the list down. Preset values for mandatory filters so the page never opens with an error. Default date ranges to the period users normally pick.
- Pick the simplest control: select or combo box for a fixed list, date or date-range picker for time, and value help only as a last resort.
- Why: the user must be able to trust that what they see is what the filters say.
  Sources: https://experience.sap.com/fiori-design-web/filter-bar/ and the list report URL above
- **D365:** at most **5** custom filters above a list (otherwise use the filter pane). Workspaces allow **0–5** filter fields, with only one under the page title. The Quick Filter defaults to the most likely field, and focus lands in it when the list opens.
  Sources: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/general-form-guidelines, https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/list-page-form-pattern and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/workspace-form-pattern

### 1.3 Views (variants, saved views)
- **Fiori:** one view control per page, merged with the page title. It saves filters, the selected tab, and all table settings together. There is exactly one default view, which the user can change. A view changed but not saved gets an asterisk (*). Above **10** favourite views, a search appears. Views can be private or public. The pre-shipped Standard view cannot be changed or deleted. Avoid a separate table-level layout view unless users really need to switch filters and layout independently.
  Sources: https://experience.sap.com/fiori-design-web/variant-management/ and the list report URL above
- **D365:** views are never saved automatically. The user saves explicitly, and the view shows an asterisk while modified. Usage state such as column widths and expanded sections is saved automatically. Published (organisation) views are locked, marked with a padlock, and targeted by role. There is a single "Pin as default" view.
  Source: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/get-started/saved-views

### 1.4 Tabs, segmented buttons and counts
- To show the same data split by status (Open / In Process / Completed):
  - Use a **segmented button for up to 3 views**, or a **select control for more than 3** (or when the number of views varies). Both only work when all views share the same actions and sort.
  - Use **tabs** (text-only icon tab bar) when views need their own sort, selection or actions.
- **Each tab shows the number of items in its table.** When tabs pre-filter by status, do not also offer that status filter in the filter bar.
- Tabs sit **below the filters**. The tab bar, table toolbar and column headers are **sticky**.
- In a worklist, an icon on a tab is allowed only to carry a semantic colour (for example red for an Error tab).
  Sources: list report and worklist URLs above

### 1.5 Table columns
- **Count:**
  - Fiori: phone 1–2 columns, tablet or split view 3–5, **about 8 at full desktop width**. If more than about 5 are needed for 80% of use cases, offer column personalisation instead of showing everything.
  - D365 list page: "fewer than 15 fields in the grid". Details Master grid: 2–15 fields. FactBox grid: 1–4 columns.
- **First column:** the identifier. D365: transactions start with the document ID, then the master's ID and name. Masters start with the name, then the ID. The first column is a link to the details page. Fiori: "Use only one key identifier in the table". The identifier column is never hidden or popped in.
- **Importance:** most important columns on the left. D365: amounts are most usable as the rightmost columns.
- **Alignment (Fiori):**
  - Left: text, IDs, phone numbers, URLs, email addresses, status.
  - Right: numbers, amounts, and dates and times.
  - Centre: icons, images, avatars.
  - Column headers follow the alignment of their content.
  - D365 says "Numeric columns should be right-aligned. All other columns should be left-aligned." See section 9 for the conflict on dates.
- **Cell content:**
  - A blank cell stays blank. Never write "N/A".
  - Avoid truncation and prefer wrapping.
  - When one cell combines several fields, use an umbrella header (for example Address).
  - Show a Yes/No value as a read-only checkbox beside the text.
  - Show an ID in brackets after its name when rows are single-line, or below the name when rows are taller.
  - Put an item number of up to 4 characters together with its description. Give longer item numbers their own column.
- **Sorting:** D365 sorts by the first column ascending (document ID or entity name) unless the business needs a date or sequence order. Fiori: sort, group and column settings are icon-only buttons in the table toolbar, in the order Sort, Group, Personalise. No filter button goes in the table toolbar when a filter bar exists.
- Why: scanning starts at the left edge, the identifier anchors the row, and right-aligned numbers line up by place value.
  Sources: https://experience.sap.com/fiori-design-web/responsive-table/, https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/list-page-form-pattern, https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/details-master-form-pattern and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/general-form-guidelines

### 1.6 Table title and count
- Format: "Items (2,534)". The count covers every item the user can reach by scrolling.
- Remove the count when there are zero items.
- Never show a count in the title together with "growing" (load more) mode. The count goes on the More button instead ("x of y").
- Do not repeat a title that the surrounding section already shows.
  Source: responsive table URL above

### 1.7 Actions: page, table and row
- There are four places for actions:
  1. **Header toolbar:** global, non-finalizing actions such as Share. Never Save, Post or Submit here.
  2. **Table toolbar:** create, plus actions on the selected rows.
  3. **Line item:** rare.
  4. **Footer toolbar:** finalizing actions such as Save, Submit and Post.
- **Enable, disable or hide:**
  - Create/Add is always enabled.
  - Selection-dependent actions are disabled while nothing suitable is selected.
  - Actions the user can never use (no right, wrong state) are hidden.
  - Line-item actions are **never disabled, only hidden**.
  - Never disable a selection checkbox. Tell the user after the action instead.
- **Row actions:** "Offer only one action per row (the most important)". In the responsive table, no more than **two** buttons per line item, placed next to their content rather than in a separate button column. Use a row action only for "specific, frequently used tasks" (for example Start/Stop, Approve, Assign).
- **Group related actions** in a menu button (for example Release / Release with Conditions).
- **Partial processing:** when an action applies to only some selected rows, warn first with the number that cannot be processed out of the total, give the reason, and let the user go on with the rest or cancel.
- **Create from the list in a dialog** when the object has **fewer than 8** required fields.
  Sources: list report URL above and https://experience.sap.com/fiori-design-web/action-placement/ (now https://www.sap.com/design-system/fiori-design-web/v1-148/foundations/best-practices/global-patterns/action-placement)
- **D365 Action Pane:**
  - No more than **10** tabs, with **1–8 actions per group**.
  - The first tab is named after the entity, in the singular.
  - Activity tabs are named with verbs.
  - Rare general actions go on a last tab named General.
  - No duplicate New/Delete buttons.
  - Actions on the Action Pane apply to the whole record. Actions on a part of it go in a local toolbar next to that part.
  Source: general form guidelines URL above

### 1.8 Selection and mass actions
- **Multi-select:** checkboxes on the left, Shift-click for a range, and Select All (Ctrl+A) that selects everything the user can reach by scrolling. Prefer Select All over Clear All.
- **Single-select** in list-detail: make one item selected at the start.
  Source: responsive table URL above
- **D365 grids:**
  - The footer shows the number of selected rows, totals of configured numeric columns, and the row count. Totals recalculate over the selected rows.
  - Bulk edit is available as "Edit selected rows".
  - Grouping goes up to **5** levels.
  - Totals are computed locally for up to **25,000** records by default (no more than 50,000 recommended).
  Source: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/get-started/grid-capabilities

### 1.9 Status in lists
- Use semantic colour on the foreground of status text (object status). If the status is actionable, put a transparent icon button next to it. Rows can carry a "highlight" bar.
- Item-state words:
  - "(Modified)" below the identifier.
  - "(Contains errors)" in error state, with the row highlighted.
  - "Locked by [Name]" for a locked row.
  - Draft status is always text-only.
  Sources: responsive table URL above and https://experience.sap.com/fiori-design-web/draft-handling/

### 1.10 Navigation to detail
- **Rows that open a detail page show a chevron (>).** In a responsive table the whole row is clickable and Enter opens it. Only show a navigation indicator when the user is allowed to open the target.
- **Cross-references inside a row** (customer, product) are links that open a quick view.
- **Aggregated amounts** are links that drill down to the items behind them.
- **Working mode:**
  - "Worklist mode" (about 80% of cases): an edited item that no longer matches the filter disappears.
  - "Continuous mode" (about 20%): the item stays, is marked, and a message explains why.
  Source: list report URL above

### 1.11 Empty and loading states
- **Empty text says why and what to do:**
  - "To start, set the relevant filters."
  - "No data found. Try adjusting the filter settings."
  - Basic fallback: "No items available."
- "Avoid loading list report page without any data". Open with a sensible default view instead.
- Illustrated messages (headline + description + optional call to action) are for empty states only, never for decoration.
- The table stays busy until new data arrives.
  Sources: list report URL above, responsive table URL above, and https://experience.sap.com/fiori-design-web/illustrated-message/

### 1.12 Paging or growing
- **Responsive table:**
  - Handles "up to 200 items" of average complexity.
  - Above 100 items, use "growing" mode, preferably scroll-to-load rather than a More button.
  - Always enable scroll-to-load in a list report.
  - Do not show totals in growing mode, because it is unclear which rows they cover.
- **Larger datasets:** reduce with filters, or use a grid table.
  Source: responsive table URL above

### 1.13 Export
- **D365:** Export to Excel is a framework-provided action on every grid (Ctrl+Shift+E). Apps must not add their own duplicate button. Pasting from Excel into an editable grid is supported.
  Sources: details master URL above and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/get-started/shortcut-keys

---

## 2. Object (document) pages

### 2.1 Header
- **Structure:** breadcrumb (optional; only for drill-down levels inside the object), title (mandatory), subtitle **below** the title, key information (status, KPI tags), global actions on the right, and collapsible header content.
- **Header content** is built from "facets":
  - form facet with **no more than 5** label–value pairs in a group
  - key-value facet (a big number or status)
  - micro chart, progress indicator, rating
  - at most one image, always on the left
- Facets wrap. The header snaps closed on scroll.
- **Keep the header short:** "contains only essential information. Too much information impedes the main purpose of providing clear context." When several indicators are needed, put them in header content rather than crowding the title bar.
- Global actions must stay visible when the header collapses.
  Sources: https://experience.sap.com/fiori-design-web/object-page/ and https://experience.sap.com/fiori-design-web/dynamic-page-layout/ (now https://www.sap.com/design-system/fiori-design-web/v1-148/page-types/page-layouts/page-header/usage)
- **D365:**
  - Title format "<ID> : <Description>".
  - Entity status always sits in the upper right, to the right of the title fields.
  - A programmatically set caption is at most **30** characters.
  - The caption names the entity type. It does not carry parent or status information.
  Sources: details master and general form guidelines URLs above
- **Create mode:** until an ID or name exists, the title reads "New <Object>" (for example New Purchase Order).
  Source: object page URL above

### 2.2 Header actions and the one primary action
- "Show only one primary action for the entire page (across both header and footer toolbars)". When both toolbars exist, the footer shows the primary action. "Show a primary action or a semantic action, but never both."
- **Header order:** business actions (Edit, Delete) → manage content → manage layout → generic (Share). Put the most important action at the far left. Actions fall into the overflow from right to left.
- **Business actions are text-only buttons.** Icons are only for generic actions (Share, Favourite), with a tooltip. A button is never icon plus text.
- Button labels are usually a single verb.
- Workflow actions (Save, Post) go in the footer, never the header, "only in exceptional cases".
  Sources: action placement URL above and https://experience.sap.com/fiori-design-web/header-toolbar/
- **D365:** promoted actions appear first in the action bar. The rest sit under "More options". Only promoted actions show on mobile. BC allows up to 10 promoted categories.
  Sources: https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/developer/devenv-designing-card-pages and https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/developer/devenv-promoted-actions

### 2.3 Sections: anchor bar or tabs
- **Anchor bar is the default.** Use tabs "if your page covers different topics that each have complex content, such as long tables or lists".
  - The first section has no title.
  - Sections contain subsections, never controls directly.
  - When a section holds only one table, the section title serves as the table title.
  - Tabs may show an item counter in brackets.
- **Tables on an object page:**

  | Expected rows | What to do |
  |---|---|
  | up to 20 | show directly |
  | up to 100 | lazy load with More (show 10 at first, never more than 20) |
  | more than 50–100 but under 200 | put the table on its own tab |
  | more than 200 | show a 10–20 row preview and link to a full list |

- No more than **4** grid tables on an anchor-bar page.
- A grid table shows at least 4 rows.
- **Subobjects with fewer than 8 fields** are edited in a dialog or inline, not on a separate page.
- **Progressive disclosure:** Show More / Show Less per subsection.
  Source: object page URL above
- **D365 / BC:**
  - Content goes in FastTabs. Several FastTabs can be open at once.
  - The first FastTab holds the most important, most edited fields and "should be fully visible without scrolling". FastTabs never scroll horizontally.
  - Collapsed FastTabs show summary fields.
  - Use "Details Master with Tabs" only above **15** FastTabs.
  - BC: fields in a FastTab flow into two columns by default. The `Importance` setting (Promoted, Standard, Additional) drives Show more and what the collapsed header shows.
  Sources: general form guidelines and details master URLs above, plus the BC card pages URL above

### 2.4 Related documents and the side panel (FactBox)
- **Fiori side content:**
  - Use it only for contextual content. Never put finalizing or global actions, or the object's own information, in it.
  - It takes 25% of the width above 1440 px and 33% below that. It moves under the main content when narrower than 320 px, and hides at 720 px or less.
  - A list-detail layout uses the Flexible Column Layout instead: 2 columns at 33:66 or 66:33, or 3 columns at 25:25:50, 25:50:25 or 50:25:25.
  Sources: https://experience.sap.com/fiori-design-web/dynamic-side-content/ and https://experience.sap.com/fiori-design-web/flexible-column-layout/
- **D365 FactBox:**
  - Shows related data so "the user doesn't have to open additional forms".
  - A card FactBox has **2–10** labelled fields. A grid FactBox has **1–4** columns.
  - No typed data entry in a FactBox.
  - A "More…" link opens the full list.
  - The title is a noun, not a verb, and not truncated.
  - A transaction preview shows at most 5 lines.
  - BC: "one or two FactBoxes to give necessary statistics and quick access to related documents".
  Sources: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/factbox-form-patterns and the BC card pages URL above

### 2.5 Edit or display, draft, footer
- **Same layout in display and edit:** "content should not change location when the user switches between display and edit modes".
- **D365:** pages open in View mode by default. A Posted record opens in View with Edit disabled.
- **Initial focus:**
  - Display mode: the first section.
  - Edit mode: the first empty mandatory field.
  - Otherwise: the first editable field.
- **Footer toolbar:**
  - Floating, always visible, right-aligned, text-only buttons.
  - Order: forward path (primary) → alternative → negative path (Cancel).
  - "Use only one emphasized button per toolbar and never mix emphasized and semantic buttons".
  - The message button sits at the left of the footer.
- **Edit actions while in display mode** are allowed only for small, non-critical changes (add a comment, upload a file). Never for changes with critical impact or ones that need a finalizing step. A delete in display mode always confirms.
- **Draft:**
  - Saved every **20 s** in the background. The lock expires after **30 min** idle.
  - An edit icon next to the title opens "who / when" details.
  - Discard asks for confirmation in a popover: "Discard this draft?" for a new record, "Discard all changes?" for an edit. It ends in a toast: "Draft discarded" or "Changes discarded".
  - Reopening an object that has your draft asks "Resume / Discard".
  Sources: object page URL above, https://experience.sap.com/fiori-design-web/footer-toolbar/, https://experience.sap.com/fiori-design-web/draft-handling/ and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/general-form-guidelines

### 2.6 History and change log
- Neither design system defines a mandatory change-log component. The Fiori draft popover shows who changed the object and when. D365 / BC rely on FactBoxes and record links.
- Recommendation for us: a history list in a side panel or last section, newest first, showing who, when, what and the reason. This is an inference, not a quoted rule.

---

## 3. Forms (create and edit)

### 3.1 Grouping, columns and labels
- **Group fields under titles.** A single-group form uses the form title, not a group title. Give each form its own subsection.
- **Columns on an object page:**

  | Screen size | Columns |
  |---|---|
  | XL | 4 (column layout up to 6) |
  | L | 3 |
  | M | 2 |
  | S | 1 |

- Do not use a two-column layout for forms on an L object page.
- **Full-screen form with one group:** label : field : empty = **3:5:4** of 12 grid columns. Do not stretch inputs across the whole width.
- **Labels:**
  - Top-aligned labels are recommended ("known to reduce completion times").
  - On a multi-column object page, labels are always above the fields.
  - "A label is not a help text": keep it short.
  - Required fields get an asterisk from the component property, never typed by hand. The same goes for the colon.
  - D365: labels in sentence case. Two fields may share one label (for example quantity + unit).
- **Display mode:** an empty field shows an empty indicator. Amounts are **right-aligned in edit mode and left-aligned in display mode**.
- **Units:** placed after the input as part of the layout.
  Sources: https://experience.sap.com/fiori-design-web/form/, the object page URL above and the D365 general form guidelines URL above

### 3.2 Choosing controls
- **Radio buttons:** 2–7 options. More than 7 uses a combo box.
  - One option is always selected by default, and it is the safest one.
  - Selecting an option never runs a command.
- **Toggle or checkbox:** a toggle by default. The label describes the "on" state and is phrased positively.
- **Disabled, read-only or hidden** (D365 semantics):
  - Disabled means the value is not valid in the current state, and the field is skipped in tab order.
  - Read-only means the value is valid but cannot be edited.
  - Hide the field when the user can never change it.
- **Fiori disable rules:**
  - Disable when it is obvious how to enable.
  - Hide when it can never be enabled.
  - Keep it enabled, with a message on use, when the user would not know why it is disabled.
  Sources: D365 general form guidelines URL above and https://experience.sap.com/fiori-design-web/ui-element-states/

### 3.3 Value help for master data
- Use the simplest control that works: select for a short fixed list, combo box or input with suggestions (type-ahead) for medium lists.
- Use the full **value help dialog** only when searching "a dataset that contains more than 1,000 items" or when the user must define conditions (ranges, exclusions). In the dialog, selected values become tokens, and the counter shows how many are selected.
  Sources: https://experience.sap.com/fiori-design-web/value-help-dialog/ and the filter bar URL above

### 3.4 Validation timing and display
- **Prevent errors first:** input types, masks, defaults.
- **Validation points:**
  - **Focus out:** validates only the field just left. Use it when there are few fields.
  - **On Enter:** validates the whole form.
  - **On Save/Create:** "Always use this option, even if you use 'focus out' or 'on Enter' validation", but never as the only one.
- **Display:**
  - Highlight the field and show a useful value-state message on it.
  - A message button with the count of the most severe type appears at the left of the footer.
  - On Save, the **message popover opens automatically** with every error. Each message has a subtitle naming the field and a link that jumps to it. Messages are grouped by section, and action messages are grouped as "Last Action: Save".
  - Messages are removed once fixed.
- **Connected fields** (value/unit, price/currency) share one message.
- **In dialogs and partial-edit areas,** highlight the fields and show no message popover.
  Sources: https://experience.sap.com/fiori-design-web/form-field-validation/ and https://experience.sap.com/fiori-design-web/message-popover/
- **D365:**
  - "All mandatory fields are marked." A validation error on a field that is not marked mandatory "negatively affects" the experience. Required-ness follows the record state (for example required to post).
  - Editable grids show mandatory columns. Telling the user only at save time "is not acceptable".
  Source: D365 general form guidelines URL above

### 3.5 Long forms
- Use sections with an anchor bar, and Show More for rarely used fields.
- Use the **wizard** floorplan when creation is a guided series of steps, non-linear, or for unfamiliar users.
  Source: object page URL above

### 3.6 Unsaved-changes guard
- Leaving with unsaved edits shows a warning message box: a statement or question with the buttons **"Leave Page" and "Cancel"**.
- D365 offers explicit keys for both: close with save (Shift+Esc) and close discarding (Alt+Shift+Q).
  Sources: https://experience.sap.com/fiori-design-web/message-box/ and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/get-started/shortcut-keys

### 3.7 Save and Cancel placement
- Save is the single emphasized button. Cancel is a transparent negative-path button and comes last. Both sit right-aligned in the footer (see 2.5).
- **Dialogs:** at most two buttons (primary + negative path). D365: the default button is "the safest, most secure response". A destructive button is never the default unless the action is easy to undo.
  Sources: message box and D365 general form guidelines URLs above

### 3.8 Keyboard
- **D365 page shortcuts:**

  | Action | Keys |
  |---|---|
  | New record | Alt+N |
  | Save | Alt+S or Ctrl+S |
  | Delete | Alt+Del |
  | Toggle edit mode | F2 |
  | Refresh | Shift+F5 |
  | Revert | Ctrl+Shift+F5 |
  | Close the page | Esc |
  | Open lookup or date picker | Alt+Down |
  | Pick today in a date field | T |
  | Open grid column filter | Ctrl+G |
  | Show available shortcuts | Alt+Shift+K |

- On page load, focus goes to the first editable input.
- **Fiori:**
  - Ctrl+Enter adds a row inline in a table.
  - Arrow keys move between anchors.
  - Enter on a row opens it.
  - Shift+Arrow resizes a focused column.
  Sources: D365 shortcut keys URL above, plus the object page and responsive table URLs above

---

## 4. Status and messages

### 4.1 Semantic colours and status words
- Fiori has **five value states**:

  | State | Use for |
  |---|---|
  | None (neutral) | default, no meaning |
  | Positive | good status, or a process finished without issues |
  | Critical | warning: the user can continue but may hit an error later |
  | Negative | error: the user cannot continue until it is fixed |
  | Information | draws attention, for example a newly added row or a recommendation |

- Never apply the Information colour to text, because blue text is reserved for links. Use bold to emphasise instead.
- Never use semantic colour for decoration.
- **Industry colours:** 10 more "indication" colours for industry meanings. Each must be defined, paired with text, and used consistently. Never mix them with the semantic palette in one control.
- **Colour hierarchy:** when one element has several states, the most severe wins.
- **Colour is never the only signal.** Every colour has a text (object status) for accessibility.
- **Success after an action** is shown with a toast, not by colouring something green.
  Source: https://experience.sap.com/fiori-design-web/how-to-use-semantic-colors/
- **Overview pages:** users expect words like "Urgent" or "Out of Stock" to carry semantic colour. Use active, actionable wording ("Reorder Soon").
  Source: https://experience.sap.com/fiori-design-web/overview-page/

### 4.2 Which message control
| Need | Control | Rule |
|---|---|---|
| Short success after an action | **Toast** | Bottom centre, 15 rem wide. Duration at least **3,000 ms** (never less). No "successfully" in the text. Pattern "[object] [action]" ("Sales order created") or "2 sales orders were deleted." Navigate first, then toast on the target page. Never for errors, warnings, or anything the user must read or copy. |
| Status or issue about the whole object or a section | **Message strip** | In the object page header between title and header content (stays visible when collapsed), or at the top of a section. "Use a single message strip with a single message per area. Do not stack several message strips". Static, without a close button, when it shows a status. Must not repeat the object status. |
| Several field or validation messages | **Message popover** | Opens automatically on Save. A button with a count of the most severe type. Links to fields. |
| Interrupting: technical errors, decisions, confirmations, a success the user must copy (for example a new number) | **Message box (dialog)** | Modal, 25 rem wide. Types: error, warning, success, information, confirmation. Use a toast instead for plain success. Do not use one when the message can be shown on the field. |
| Background or batch results | D365 **Action center** | Messages from a form go to that form's message bar. Asynchronous ones go to the Action center. "The messaging API never fails to show a message." A message can carry one embedded action. |

Sources: https://experience.sap.com/fiori-design-web/message-toast/, https://experience.sap.com/fiori-design-web/message-strip/, the message popover URL above, https://experience.sap.com/fiori-design-web/message-box/ and https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/messaging-api-center-bar-details

- **Fluent 2 MessageBar:**
  - Four intents: info, success, warning, error.
  - "Error and Warning messages must have either a link to content or a button to take action, or both."
  - A page-level bar sits below the command bar. A container-level bar sits at the top of its section or dialog.
  - Several bars stack in order error → warning → success → info.
  - Use a dialog to prevent a destructive action.
  Source: https://fluent2.microsoft.design/components/web/react/core/messagebar/usage

### 4.3 Confirmation dialogs and reasons
- **The dialog title is the action** (Approve, Reject, Delete). The buttons are "<Action>, Cancel".
- Delete without context reads "Delete this <object>?".
- **When a reason is needed** (for example Reject), use a dialog with a Note field. A plain message box cannot hold one.
- **Delete in display mode always confirms**, "the user has no option to undo the action". After the delete, return to the list and show a toast.
- Delete in edit mode may skip the confirmation only for non-critical sub-items.
  Sources: message box URL above and https://experience.sap.com/fiori-design-web/delete-objects/

### 4.4 Error recovery (what to do next)
- **Plain language, no code.** "Describe the issue precisely, and suggest a constructive solution." "Do not just describe the problem; tell the user how to resolve it."
- No system or configuration details in the short text. Use a long text for involved solutions, without repeating the short text. "No message is always preferable to even a good message", so prevent the error instead.
  Source: message box URL above
- **Current SAP UX writing:** a message explains what is happening, why it matters, and what happens next or what the user should do.
  Source: https://www.sap.com/design-system/fiori-design-web/v1-145/foundations/writing-and-wording/ux-writing/ux-writing-guidelines/ui-text
- **Message popover details page:** short text + a longer text "to explain the issue and propose a solution" + an optional help link.
  Source: message popover URL above

### 4.5 Concurrency ("changed by someone else")
- **Fiori draft (exclusive lock):** while one user edits, the object is locked for others and shown as "Locked by <name>". After 30 min idle, others can take over.
- **Saving an outdated draft** shows an error: "[Object] cannot be saved. A more recent version is available. Any changes you didn't save were discarded." The only button is Close.
- **Action matrix:** locked items can never be edited, updated or deleted. An attempt shows an error.
- **Filtering lists by editing status:** All / Own Draft / Locked by Another User / Unsaved Changes by Another User / Unchanged.
  Source: https://experience.sap.com/fiori-design-web/draft-handling/
- **Non-draft (optimistic) concurrency:** SAP RAP/OData uses ETags. A stale save is rejected (HTTP 412) and the user reloads. BC shows "Another user has modified the record for this <Table> after you retrieved it from the database."
  Sources: https://learning.sap.com/courses/introduction-to-sap-cloud-application-programming-model/preventing-lost-updates_c9af89ac-bd17-4511-bed7-c8d4571e3e38 and https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/developer/methods-auto/recordref/recordref-modify-method
- Recommendation for us: on HTTP 409/412, show an error with who and when, offer "Reload", and never silently overwrite.

---

## 5. Overview and home pages

- **Fiori overview page:**
  - Use it when the role needs information from at least two apps and there are **at least 3 cards, not all of the same type**.
  - "Only place cards on the overview page. Never add tiles."
  - The fixed-card layout has at most **5 card columns**.
  - **Personalisation:** users can hide or show cards ("Manage Cards") and drag-reorder them in the resizable layout.
  - "Users assume that bigger cards and cards at the top of the page are more important." Group related cards. Show only cards that support the role.
  - The card header is clickable, opens the source app, and has a counter "x of y". Items on the card show at most 3 digits, the total at most 4, with a scale factor beyond that.
  - The filter bar is in live mode with the header collapsed, because cards already show content.
  - The skeleton is removed when the first card has loaded.
  Sources: https://experience.sap.com/fiori-design-web/overview-page/, https://experience.sap.com/fiori-design-web/overview-page-card/ and https://experience.sap.com/fiori-design-web/placeholder-loading/
- **Worklist KPI tags:** "allow users to track the impact of their actions while processing the worklist". They sit next to the page title.
  Source: worklist URL above
- **D365 operational workspace:**
  - One workspace per significant business activity. It shows the current status, upcoming workload and performance.
  - Users start (ideally finish) typical tasks from it.
  - Fixed structure: **summary tiles → tabbed lists (what needs attention) → optional charts → related links**.
  - All sections have titles, and a section spans 2–4 tiles.
  - Only frequently used, workspace-wide actions. Group variants of a command in a drop-down.
  - 0–5 filters.
  - Tiles all the same height. Users can resize tiles to 4 sizes.
  - Saved views can be added to a workspace as tiles or lists.
  Sources: https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/user-interface/workspace-form-pattern and the saved views URL above

---

## 6. Performance perception and responsiveness

- **Response-time limits (Nielsen):**
  - 0.1 s feels instant, so no feedback is needed.
  - Past 1 s, show that the system is working.
  - About 10 s is the limit of attention, so use percent-done progress and a way to interrupt. For 2–10 s, a busy indicator.
  Source: https://www.nngroup.com/articles/response-times-3-important-limits/
- **Fiori busy indicator:**
  - Do not use it for operations under **1 second**.
  - Use it locally (a row, a section) when the rest stays usable or a cancel is needed. Use a blocking busy dialog only when the user must not do anything else.
  - Avoid several at once. Do not change the cursor.
  Source: https://experience.sap.com/fiori-design-web/busy-indicator/
- **Skeletons** (placeholder loading): used on app start and app-to-app navigation, with one generic skeleton per floorplan (list report, object page, overview page, ALP). The object page loads section by section ("growing"), with a busy indicator on slow sections.
  Sources: placeholder loading URL above and the object page URL above
- **D365 "typing ahead of the system":** grid rows validate asynchronously. A row-status column shows pending (italic), invalid ("Fix this issue"), or paused.
  Source: grid capabilities URL above
- **Density:**
  - 1 rem = 16 px.
  - Cozy touch target is **2.75 rem (44 px)**. In compact, "rows and toolbars may use sizes of 2 rem (32 px)". The font size is the same in both.
  - Compact for mouse and keyboard, cozy for touch. "Never combine 'cozy' and 'compact' modes within the same hierarchy or page."
  Source: https://experience.sap.com/fiori-design-web/cozy-compact/
- **Breakpoints:**
  - Form: S up to 600 px, M 601–1024 px, L 1025–1440 px, XL above 1440 px.
  - Pop-in: the default minimum column width before a column moves into the pop-in area is 8 rem.
  - Phones: hide the filter bar behind a filter dialog. Tablets: collapse it by default.
  - Grid, analytical and tree tables are desktop and tablet only. Build a reduced mobile app instead.
  Sources: form, responsive table, filter bar and list report URLs above

---

## 7. Consistency rules

- **One pattern, one component.** Fiori: "Always use the avatar control for the image in the header". Use standard cards before custom cards ("If your basic requirements can be reasonably covered by one of the standard cards, always use the standard card"). D365: framework-provided New/Delete/Save/Refresh/Export buttons are never duplicated by app buttons.
  Sources: object page, overview page card and details master URLs above
- **Type ramp (Fluent 2 web):**

  | Style | Size / line height |
  |---|---|
  | Caption 2 | 10/14 px |
  | Caption 1 | 12/16 px |
  | Body 1 | 14/20 px |
  | Subtitle 2 | 16/22 px |
  | Subtitle 1 | 20/26 px |
  | Title 3 | 24/32 px |
  | Title 2 | 28/36 px |
  | Title 1 | 32/40 px |
  | Large Title | 40/52 px |

  Body text is 14 px.
  Source: https://fluent2.microsoft.design/typography
- **Icons:**
  - Fiori: icons only for generic actions, always with a tooltip. In a table, icons are centred. In a tab bar, icons appear only to carry semantic colour.
  - D365: an image column for status sits at the left with no column label, and its meaning is in the tooltip. Where icon and text appear together, the icon is left of the text.
  Sources: header toolbar, worklist and D365 general form guidelines URLs above
- **Numbers (Fiori):**
  - Format by locale. Use the standard (full) format by default.
  - **India: 1,00,00,000 and 15,90,000.99** (lakh/crore grouping). The short form is "15.7 लाख" in Hindi; in English for India use "15.7 lakh" / "1.5 crore".
  - Never format IDs or phone numbers as numbers.
  - Keep decimals to a minimum.
  - "If you need to display amount fields without a value, leave them blank. Do not display a text as N/A."
  - Currency follows the currency's own decimals.
  Source: https://experience.sap.com/fiori-design-web/formatting-numbers/
- **Dates (Fiori):** "In general, use the medium date format" (for example 9 Nov 2026). Use relative dates ("yesterday", "in 2 days") only within ±6 days. Show the weekday only with the full format.
  Source: https://experience.sap.com/fiori-design-web/formatting-dates/
- **Units:**
  - Value and unit are connected fields: one label, one validation message. The unit sits after the input.
  - In a micro chart, the unit goes in the footer.
  - D365 FactBox: the currency field comes last.
  Sources: form field validation, form, object page and FactBox URLs above
- **Words:**
  - D365: list page titles are plural, and the first Action Pane tab is the singular entity name.
  - Labels in sentence case. Fiori anchors in title case.
  - Use the same action label for the same action everywhere ("labels for similar actions should be used consistently across all Action Panes").
  Sources: list page and general form guidelines URLs above

---

## 8. Print and packaging MIS (what is documented)

- **PrintVis (on Business Central)** is the closest public reference for a print MIS:
  - The **Case** (job) is the central document. Its General tab "shows some main case information like customer, responsibilities, status".
  - **Status codes** "control the general workflow of a case, controlling whether, for example, you may register job costing, plan, invoice". In other words, status gates which actions are available.
  - **Responsibility areas** decide who owns a case at each status (for example planners own cases in "Ready for Schedule"). The "Allow manual responsible" right controls whether a user may override this.
  - The case **FactBox shows the suggested next status**, worked out from the job planning lines, then the planning-unit status, then the first incomplete line.
  - UX takeaway for us: every job card shows status + owner + next step in the header or side panel, and actions are enabled by status.
  - Sources: https://learn.printvis.com/Pages/pvsstatuscode/, https://learn.printvis.com/Pages/pvsresponsibilityareas/, https://learn.printvis.com/Legacy/Estimation/Case/ and https://learn.printvis.com/Legacy/Planning/NextStatus
- **Esko WebCenter / Share & Approve:**
  - Approval runs as cycles. An "Approval Master" can force-approve or force-reject.
  - Uploading a new version stops the running cycle and starts a new one. A rejected cycle has no further effect on the file.
  - UX takeaway for us: an artwork approval always belongs to one version, and a new version restarts approval visibly.
  - Source: https://docs.esko.com/docs/en-us/automationengine/24.03/userguide/pdf/ae_AEINTegrationSnA.pdf
- **EFI Pace / Radius:** no public UI documentation was found (search returned only Fiery RIP products). No rules are taken from them.

---

## 9. Where the sources disagree, and what to choose

| Topic | SAP Fiori | Microsoft | Recommendation for us |
|---|---|---|---|
| Date alignment in tables | Right-align dates | Only numbers right, everything else left | Right-align dates (Fiori), so they compare like numbers. Keep it consistent. |
| Icon + text on buttons | Never combine on header/footer buttons | Allowed, icon on the left | Header and footer: text-only. Table toolbar Add/Remove: icon + text is acceptable (D365). |
| Stacking banners | One message strip per area, never stacked | Fluent allows stacking, ordered by severity | One strip per area. Put extra issues in the message list/popover. |
| Grid column count | About 8 at full width (responsive table) | Under 15 (list page) | Default view of 8 or fewer columns. Personalisation up to 15. |
| Where the primary action lives | Footer when both bars exist | Promoted actions in the action bar | Finalizing step (Save/Post/Release) in a sticky footer. One emphasized button per page. |

---

## 10. Audit checklist (testable rules)

Each rule is phrased so a screen passes or fails. The source system is in brackets.

### List / worklist
1. The default view of a list shows no more than 8 columns at full desktop width (3–5 in a split view), and never more than 15. [SAP Fiori responsive table; D365 list page]
2. The first column is the record identifier (document no. for transactions; name for masters), shown as a link that opens the record. [D365 list page; Fiori]
3. Each table has exactly one key-identifier column. [Fiori list report]
4. Numbers, quantities, amounts and dates are right-aligned. Text, IDs and status are left-aligned. Icons are centred. Headers follow their column. [Fiori responsive table; D365 grid]
5. A list has a stated default sort (document no. or name ascending, or a business date), applied on first load. [D365 grid]
6. Status-split lists use tabs (or a segmented button for up to 3 views, a select for more than 3), each tab shows its item count, and the same status is not also a filter-bar field. [Fiori list report / worklist]
7. Search sits in the filter area, comes first, has a placeholder instead of a label, and is not repeated in the table toolbar. [Fiori filter bar]
8. Filters apply live, with no Go button unless a documented performance reason exists. [Fiori filter bar]
9. With filters collapsed or applied, the page shows "n filters active" plus up to 5 filter names. [Fiori filter bar]
10. There are no more than 5 custom filter fields above a list or on a home/workspace page. [D365 general / workspace]
11. A list never opens empty for lack of filters: mandatory filters have defaults, and date filters default to the usual period. [Fiori list report / filter bar]
12. The empty-table text says why it is empty and what to do ("No data found. Try adjusting the filter settings."). [Fiori responsive table]
13. The table title shows the count as "Items (n)", hidden at zero, and not shown with load-more paging. [Fiori responsive table]
14. Selection-dependent toolbar actions are disabled with nothing selected. Create is always enabled. Actions the user can never use are hidden. [Fiori list report; UI element states]
15. Each row has at most one inline action (at most two buttons), and a row action that does not apply is hidden, never disabled. [Fiori action placement / list report]
16. A mass action that applies to only some selected rows warns "x of y cannot be processed", with the reason, before running. [Fiori list report]
17. Column headers, tabs and the table toolbar stay sticky while scrolling. [Fiori list report]
18. Empty cells are blank, never "N/A" or "-" text in a table. [Fiori responsive table / number formatting]
19. Saved views: one view selector per page, an asterisk when modified, explicit save, exactly one default view. [Fiori variant management; D365 saved views]

### Object / document page
20. The header shows the title (doc no. / name), a subtitle below it, and the status at top right. A new record reads "New <Object>" until it has a number. [Fiori object page; D365 entity status]
21. A header facet group has no more than 5 label–value pairs. The header shows only context, not working data. [Fiori object page]
22. Each page has exactly one emphasized (primary) button across header and footer, and never an emphasized and a semantic (green/red) button together. [Fiori action placement / footer toolbar]
23. Business actions are text-only buttons. Icon-only buttons are only generic actions (share, print, favourite) and have a tooltip. [Fiori header toolbar]
24. Header actions are ordered business → content → layout → generic, the most important leftmost, overflowing from the right. [Fiori action placement]
25. Finalizing actions (Save, Submit, Post, Release, Approve) sit in a sticky, right-aligned footer, ordered primary → alternative → Cancel, and never in the header. [Fiori action placement / footer toolbar]
26. Display and edit mode use the same layout, so no field changes position when switching. [Fiori object page]
27. In edit mode, focus starts in the first empty mandatory field. [Fiori object page; D365 focus]
28. The first section/FastTab holds the most-used fields and is fully visible without scrolling. [D365 FastTab]
29. A section table expected to exceed 20 rows uses load-more, its own tab, or a 10–20 row preview with a "see all" link. No anchor-bar page has more than 4 grid tables. [Fiori object page]
30. A sub-item with fewer than 8 fields is created or edited inline or in a dialog, not on a separate page. [Fiori object page / list report]
31. A side panel (FactBox) shows related information only: 2–10 labelled fields or 1–4 columns, no data entry, a "More" link, and no finalizing actions. [D365 FactBox; Fiori side content]
32. A posted, closed or locked document opens in display mode with Edit hidden or disabled. [D365 general form]

### Forms
33. Form labels are above fields in multi-column layouts. Required fields show an asterisk from the component's required prop (not typed into the label). Labels are short and in sentence case. [Fiori form; D365]
34. A form uses 1 column on phone, 2 on tablet, and up to 3–4 on desktop, and a single-group form does not stretch inputs across the full page width. [Fiori form / object page]
35. Every field the server can reject as missing is marked mandatory in the UI before the user saves. [D365 mandatory fields]
36. Validation shows on the field (error state + message), and on Save a message list opens with every error, each linking to its field. [Fiori form field validation / message popover]
37. Choices of 2–7 options use radio or segmented controls. More than 7 use a select/combobox. Master-data pickers above about 1,000 records use search-as-you-type or a value-help dialog. [D365 radio; Fiori value help]
38. Leaving a form with unsaved changes asks "Leave Page / Cancel". [Fiori message box]
39. Dialog footers have at most two buttons (action + Cancel), and a destructive action is never the default (Enter) button. [Fiori message box; D365 dialogs]

### Status and messages
40. Status uses exactly five meanings (neutral, positive, critical, negative, information), always as colour plus a word, and blue is never used for non-link text. [Fiori semantic colours]
41. Success is a toast: at least 3 s, bottom-centre, no word "successfully", shown on the page the user lands on. Errors and warnings are never toasts. [Fiori message toast]
42. There is at most one message strip per page area. Strips are not stacked and do not repeat the status badge. [Fiori message strip / object page]
43. Every error or warning message says what to do next (an action, a link, or the fix in words), with no codes or stack traces in the short text. [Fluent MessageBar; Fiori message box]
44. Delete, cancel-document and other irreversible actions open a confirmation dialog titled with the action, with buttons "<Action>" and "Cancel", and a required reason field where the business needs one. [Fiori message box / delete objects]
45. A save that conflicts with someone else's change is rejected with a message naming who/when and a Reload option. Records being edited elsewhere show "Locked by <name>". [Fiori draft handling; BC concurrency]

### Home, performance, consistency
46. The home page uses at least 3 cards of mixed types, each card header opens its full list and shows "x of y", and no more than 5 card columns are used. [Fiori overview page]
47. No spinner appears for operations under 1 s. First page load uses a skeleton. Operations over about 10 s show progress and can be cancelled. [Fiori busy indicator / placeholder; NN/g]
48. One density per app: compact rows of about 32 px on desktop, 44 px touch targets on tablet screens, never mixed on one page. [Fiori content density]
49. Numbers use Indian grouping (1,00,00,000), quantities carry their unit, IDs and phone numbers are not number-formatted, and an empty amount is blank. [Fiori number formatting]
50. Dates use one medium format app-wide (for example 9 Nov 2026, IST), with relative words ("yesterday") only within ±6 days. [Fiori date formatting]
