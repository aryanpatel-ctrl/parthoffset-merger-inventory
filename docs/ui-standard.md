# UI standard: ERPNext-style desk for the inventory module

Status: proposed 2026-10-16. Replaces the "stepper + info card + sections + bottom buttons" page standard.

**Decisions taken (user, 2026-10-16) — these override the recommendations below where they differ:**
- D1 theme scope: **whole app** (other modules get the visual polish only; their page layouts are not rebuilt now).
- D2/D3 brand: **keep Poppins and our blue `#275B9B`** for primary buttons (not Inter / near-black). All other tokens (neutral greys, one status pill, sentence case, no ALL-CAPS) apply.
- D6/D10 review: **keep the separate Review screen** (restyled), self-approval stays as today.
- D7/D8 lists: **no change for now** — keep KPI cards and page-number paging; only the document page, form and sentence-case/colour rules change.
- D4 draft colour gray, D5 drafts open editable, D9 backend now (cancel reason/by/at fields, linked-document counts, received qty per item in the RFQ plan): taken as recommended.
First implementation: **Material Requisition** (list, document page, create/edit). Then the rollout in §8.

This standard copies the Frappe desk (the UI ERPNext runs on) and maps it onto our React 18 + Chakra UI 2 app.
Every rule cites where it comes from. Path prefixes (all under `frappe-bench/apps/`):

| Prefix | Path |
|---|---|
| `F` | `frappe/frappe/public/js/frappe/` |
| `S` | `frappe/frappe/public/scss/` |
| `E` | `erpnext/erpnext/` |

Where we deviate from Frappe on purpose, the rule says **Deviation** and why.

---

## 1. Principles

| # | Rule | What it means in practice | Source |
|---|---|---|---|
| P1 | **Each fact appears once** on a screen. | The document number is the page title only. It is not repeated in a card, a stepper or a section. Status is the header indicator only. Items live in one grid. A field shown as the subtitle is left out of the field sections. | `F form/toolbar.js` `set_title()` (number goes to title or subtitle, never both) |
| P2 | **One status** per document. | One indicator pill in the header, computed by one function from one registry (§7). No second status badge, no "Draft/Submitted" chip next to a business status. **Amended 2026-10-16 (user decision):** a clickable step bar sits under the head / notice line on every inventory document (see below the table). It shows progress, not a second status. | `F model/indicator.js` `frappe.get_indicator()` returns a single `[label, colour]` |
| P3 | **Colour means something.** | Colour is used only for indicators, the notice line, validation errors and destructive buttons. The rest is neutral gray. No gradients, no tinted cards or banners, no coloured headers, no per-item-type colours. | `S common/indicator.scss`, `F utils/utils.js` `guess_style()` |
| P4 | **Sentence case everywhere.** | "Pending approval", not "PENDING APPROVAL" or "Pending Approval". Doctype names keep their capitals ("Material Requisition", "Vendor RFQ"). `textTransform` is never `uppercase` (badges, table headers, tabs, buttons). | `S espresso/_typography.scss` (only the 11px `tiny` style is uppercase, and we don't use it) |
| P5 | **Hide empty values in read mode.** | A read-only field with no value is not rendered. A section with no visible field is not rendered. A tab with no visible section is not rendered. | `F form/controls/base_control.js` (`hide_empty_read_only_fields`), `F form/layout.js` `refresh_sections()`, `F form/tab.js` `refresh()` |
| P6 | **One URL per document.** | `/admin/inventory/<doctype>/:id` shows the document. There is no separate "view" popup and no separate "edit" page. A draft opens editable, a submitted document opens read-only. List rows navigate to it. | `F list/list_view.js` `get_form_link()`, `setup_list_click()` |
| P7 | **Actions sit where you read.** | Every action for the document is in the sticky page head. There are no bottom button rows and no action buttons inside sections. A grid's own row actions (add/delete row) sit in the grid footer. | `F ui/page.html`, `F form/toolbar.js` |

**Step bar (P2 amendment, user decision 2026-10-16).** Every inventory document page shows the step bar under the head (and the notice line, if any): `StepBar` + `hooks/useStepView` (`modules/inventory`).
- Finished steps and the current step are buttons (`aria-label` "View <Step>", `aria-current="step"` on the current one). Clicking a finished step shows what happened at that step, read-only, with one line under the bar: "Viewing: <Step> · <date> by <user>  ← Back to current step". Steps not reached yet are muted and not clickable ("Not reached yet"). A cancelled or rejected document keeps the steps it reached clickable. On a create page nothing is clickable.
- The viewed step is in the URL as `?step=<n>` (pushed, so Back returns to the previous view). From an edit page with unsaved changes the user is asked "Discard changes?" ("Keep editing" / "Discard") before the read-only view opens.
- Look: the existing `StatusFlowStepper` card, unchanged (circles, colours, labels, separators; the viewed step is highlighted with "← Viewing"). This is a deliberate exception to the §2 tokens and sentence case.
- There are no "Previous step / Next step" buttons and no "Step x of y" text. Clicking a step replaces them.

---

## 2. Design tokens

### 2.1 Values

All values are from Frappe's "espresso" tokens (`S espresso/*.scss`, `S common/css_variables.scss`, `S desk/css_variables.scss`).

**Neutral gray** (`S espresso/_colors.scss`). It replaces Chakra's blue-tinted gray:

| 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 |
|---|---|---|---|---|---|---|---|---|---|
| `#f8f8f8` | `#f3f3f3` | `#ededed` | `#e2e2e2` | `#c7c7c7` | `#999999` | `#7c7c7c` | `#525252` | `#383838` | `#171717` |

**Semantic colours.** Components use only these names, never a raw hex value or a palette step:

| Token | Value | Use | Frappe var |
|---|---|---|---|
| `fg.heading` | gray.900 | page title, section heads | `--heading-color` |
| `fg.default` | gray.800 | values, body text | `--text-color` |
| `fg.muted` | gray.700 | field labels, grid cells | `--text-muted` |
| `fg.subtle` | gray.600 | meta text, timestamps, grid headers, inactive tabs | `--text-light` |
| `fg.placeholder` | gray.500 | placeholders | `$input-placeholder-color` |
| `border.default` | gray.200 | every divider and border | `--border-color` |
| `border.strong` | gray.300 | button groups, hover borders | `--dark-border-color` |
| `bg.page` | white | page and cards | `--bg-color`, `--card-bg` |
| `bg.subtle` | gray.50 | grid body, highlight | `--subtle-accent` |
| `bg.muted` | gray.100 | grid and list header, inputs, secondary buttons, hover | `--subtle-fg`, `--control-bg` |

**Indicator colours.** Pill background is `<colour>-100` and text is `text-on-<colour>` (`S common/css_variables.scss`, `S common/indicator.scss`):

| Colour | bg | text | Meaning (use only for this) | Frappe examples |
|---|---|---|---|---|
| `gray` | `#f3f3f3` | `#525252` | No effect yet or neutral: draft, disabled, closed with nothing pending | Disabled, Return (`E stock/doctype/purchase_receipt/purchase_receipt_list.js`) |
| `orange` | `#fff1e7` | `#bd3e0c` | Waiting on someone; action pending; unsaved | Pending, To Receive, To Bill, **Not Saved** (`F form/toolbar.js` `show_title_as_dirty`) |
| `yellow` | `#fff7d3` | `#ab6e05` | Partly done | Partially Ordered, Partly Billed (`E stock/doctype/material_request/material_request_list.js`) |
| `blue` | `#edf6fd` | `#0070cc` | In effect and open (submitted, in progress) | Submitted (`F model/indicator.js`) |
| `green` | `#e4f5e9` | `#16794c` | Done or positive end state | Completed, Received, Ordered, Approved (`guess_style`) |
| `red` | `#fff0f0` | `#b52a2a` | Stopped, negative or blocked | Cancelled, Rejected, Stopped, Failed |
| `purple` | `#f9f0ff` | `#6e399d` | Reserved. Frappe core gives purple no status meaning. Use it at most once per doctype, only for a state no other colour fits. | n/a |
| `cyan` | `#e0f8ff` | `#267a94` | Reserved (same rule as purple) | n/a |

Frappe makes **Draft red** (`F model/indicator.js`: `docstatus == 0` returns `"Draft", "red"`). **Deviation:** Draft is **gray**. We keep red for cancelled and rejected so that red always means "stopped" (see decision D4).

**Notice-line colours.** Background is `<colour>-100` and text is `<colour>-800` (`S desk/form.scss` `.form-message`):

| Colour | bg | text | Use |
|---|---|---|---|
| blue | `#edf6fd` | `#005ca3` | Information or the next step |
| green | `#e4f5e9` | `#16794c` | Positive outcome that is not shown elsewhere |
| yellow | `#fff7d3` | `#8c5600` | Mild caution |
| orange | `#fff1e7` | `#9e3513` | Something needs doing by the reader |
| red | `#fff0f0` | `#941f1f` | Rejected, cancelled or blocked (always with the reason) |

**Typography.** Frappe uses Inter (`S espresso/_typography.scss`):

| Role | Size | Weight | Colour | Frappe source |
|---|---|---|---|---|
| Page title (document number) | 16px `lg` | 500 | fg.heading | `S desk/breadcrumb.scss` (title is the last crumb, `--text-lg`, medium) |
| Page subtitle | 12px `xs` | 400 | fg.subtle | `S desk/page.scss` `.sub-heading` |
| Section head | 14px `md` | 500 | fg.default | `S desk/form.scss` `.section-head` (`md`, medium) |
| Activity heading | 16px `lg` | 500 | fg.heading | `S desk/form.scss` `.comment-title` |
| Field label | 12px `xs` | 400 | fg.muted | `S desk/form.scss` `.control-label` |
| Field value, body text, list rows, grid cells | 13px `sm` | 400 | fg.default (grid cells use fg.muted) | `S common/grid.scss` `.grid-body .data-row` (`sm`) |
| Grid and list header | 12px `xs` | 400 | fg.subtle | `S common/grid.scss` `.grid-heading-row` |
| Meta (timestamps, counts) | 12px `xs` | 400 | fg.subtle | `S desk/list.scss` |
| Indicator pill | 12px `xs` | 400 | indicator text | `S common/indicator.scss` (`sm` regular) |

**Deviation:** Frappe uses 14px for list rows and inputs. We use 13px for all dense data (list, grid, inputs) to keep one body size. Weights in use are 400, 500 and 600 only. 700 is not used.

**Spacing.** Frappe uses 5, 7/10, 15, 20, 30 and 40 px (`S common/css_variables.scss`). On Chakra's 4px scale, use only `1` (4), `2` (8), `3` (12), `4` (16), `5` (20), `6` (24), `8` (32) and `10` (40).

**Radius.** Frappe: tiny 4, sm/default 8, md 10, lg 12, full (`S espresso/_borders.scss`). Chakra mapping: `sm` 4px (small chips), `md` 8px (inputs, buttons, menus), `lg` 10px (grids, cards, connection cards), `xl` 12px (modals), `full` (indicator pills, avatars).

**Shadows** (minimal, `S espresso/_shadows.scss`):
- `sm`: the page head once the page has scrolled (`F ui/page.js` `setup_scroll_handler`). Nothing else.
- `md`: menus, popovers and modals (`--modal-shadow`).
- Cards and sections have **no shadow**. They use a 1px `border.default` line.
- Focus ring: `0 0 0 2px #c9c9c9` (`--focus-default`).

**Heights:**

| Element | Height | Source |
|---|---|---|
| Inputs and buttons | 28px | `--input-height`, `--btn-height` |
| Page head | 48px | `--page-head-height` |
| Grid header | 32px | `S common/grid.scss` |
| Grid read row | about 32px (padding 6px 8px) | |
| Grid edit row | about 36px | |
| List header | 30px | `--list-row-height` |
| List row | about 40px | |
| Indicator pill | 20px | `.indicator-pill` |

### 2.2 `src/styles/theme.jsx` (complete replacement)

```jsx
import { extendTheme } from "@chakra-ui/react";
// D2: Inter replaces Poppins. Until that is approved, keep the four Poppins imports and the old font stack.
import "@fontsource-variable/inter";

const FONT = `'Inter Variable', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;

// Frappe espresso neutral scale (S espresso/_colors.scss)
const gray = {
  50: "#f8f8f8", 100: "#f3f3f3", 200: "#ededed", 300: "#e2e2e2", 400: "#c7c7c7",
  500: "#999999", 600: "#7c7c7c", 700: "#525252", 800: "#383838", 900: "#171717",
};

// Indicator pills: bg = <c>-100, fg = text-on-<c> (S common/css_variables.scss)
const indicator = {
  gray: { bg: "#f3f3f3", fg: "#525252" },
  orange: { bg: "#fff1e7", fg: "#bd3e0c" },
  yellow: { bg: "#fff7d3", fg: "#ab6e05" },
  blue: { bg: "#edf6fd", fg: "#0070cc" },
  green: { bg: "#e4f5e9", fg: "#16794c" },
  red: { bg: "#fff0f0", fg: "#b52a2a" },
  purple: { bg: "#f9f0ff", fg: "#6e399d" },
  cyan: { bg: "#e0f8ff", fg: "#267a94" },
};

// Notice line: bg = <c>-100, fg = <c>-800 (S desk/form.scss .form-message)
const notice = {
  blue: { bg: "#edf6fd", fg: "#005ca3" },
  green: { bg: "#e4f5e9", fg: "#16794c" },
  yellow: { bg: "#fff7d3", fg: "#8c5600" },
  orange: { bg: "#fff1e7", fg: "#9e3513" },
  red: { bg: "#fff0f0", fg: "#941f1f" },
};

// Inputs: Frappe controls are filled gray, borderless, 28px (S common/form.scss .form-control, $input-bg)
const filledField = {
  bg: "bg.muted",
  border: "1px solid",
  borderColor: "transparent",
  borderRadius: "md",
  color: "fg.default",
  _placeholder: { color: "fg.placeholder" },
  _hover: { bg: "gray.200" },
  _focusVisible: { bg: "white", borderColor: "gray.500", boxShadow: "outline" },
  _invalid: { borderColor: "red.400", boxShadow: "none" },
  _disabled: { opacity: 1, bg: "gray.50", color: "fg.subtle", cursor: "not-allowed" },
};
const fieldSizeSm = { h: "28px", px: 2, fontSize: "sm", borderRadius: "md" };

const theme = extendTheme({
  fonts: { heading: FONT, body: FONT },
  fontSizes: { "2xs": "11px", xs: "12px", sm: "13px", md: "14px", lg: "16px", xl: "18px", "2xl": "20px", "3xl": "24px" },
  fontWeights: { normal: 400, medium: 500, semibold: 600, bold: 600 },
  radii: { none: "0", sm: "4px", base: "6px", md: "8px", lg: "10px", xl: "12px", full: "9999px" },
  shadows: {
    xs: "rgba(0,0,0,0.05) 0px 0.5px 0px 0px, rgba(0,0,0,0.08) 0px 0px 0px 1px, rgba(0,0,0,0.05) 0px 2px 4px 0px",
    sm: "0px 1px 2px rgba(0,0,0,0.1)",
    md: "0px 0px 1px rgba(0,0,0,0.12), 0px 0.5px 2px rgba(0,0,0,0.15), 0px 2px 3px rgba(0,0,0,0.16)",
    lg: "0px 0px 1px rgba(0,0,0,0.35), 0px 6px 8px -4px rgba(0,0,0,0.1)",
    outline: "0px 0px 0px 2px #c9c9c9",
  },
  colors: { gray, indicator, notice },
  semanticTokens: {
    colors: {
      "fg.heading": "gray.900",
      "fg.default": "gray.800",
      "fg.muted": "gray.700",
      "fg.subtle": "gray.600",
      "fg.placeholder": "gray.500",
      "border.default": "gray.200",
      "border.strong": "gray.300",
      "bg.page": "white",
      "bg.subtle": "gray.50",
      "bg.muted": "gray.100",
    },
  },
  styles: {
    global: {
      body: { bg: "bg.page", color: "fg.default", fontSize: "sm", lineHeight: 1.5 },
      "*, *::before, *::after": { borderColor: "border.default" },
    },
  },
  components: {
    Badge: {
      // Chakra default is uppercase + bold: forbidden (P4)
      baseStyle: { textTransform: "none", fontWeight: "normal", fontSize: "xs", borderRadius: "full", px: 2, lineHeight: "20px" },
    },
    Table: {
      baseStyle: {
        th: { textTransform: "none", letterSpacing: "normal", fontFamily: "body", fontWeight: "normal" },
      },
      sizes: {
        sm: {
          th: { px: 2, py: 0, h: "32px", fontSize: "xs" },
          td: { px: 2, py: "6px", fontSize: "sm" },
        },
      },
      variants: {
        simple: {
          th: { color: "fg.subtle", bg: "bg.muted", borderColor: "border.default" },
          td: { color: "fg.muted", borderColor: "border.default" },
        },
      },
      defaultProps: { size: "sm", variant: "simple" },
    },
    Tabs: {
      // S desk/form.scss .form-tabs: no fill, 1px underline on the active tab
      variants: {
        line: {
          tablist: { borderBottom: "1px solid", borderColor: "border.default", gap: 6 },
          tab: {
            px: 0, py: "10px", fontSize: "sm", fontWeight: "normal", textTransform: "none",
            color: "fg.subtle", borderBottom: "1px solid", borderColor: "transparent", mb: "-1px",
            _selected: { color: "fg.heading", borderColor: "gray.800" },
            _active: { bg: "transparent" },
          },
        },
      },
      defaultProps: { variant: "line", size: "sm" },
    },
    Button: {
      baseStyle: { fontWeight: "medium", borderRadius: "md", textTransform: "none" },
      sizes: {
        sm: { h: "28px", minW: "28px", px: 2, fontSize: "sm" },
        xs: { h: "24px", minW: "24px", px: 2, fontSize: "xs" },
      },
      variants: {
        // S common/css_variables.scss: --btn-primary gray-900, --btn-default-bg gray-100 (hover gray-300)
        primary: {
          bg: "gray.900", color: "white",
          _hover: { bg: "gray.800", _disabled: { bg: "gray.900" } },
          _active: { bg: "gray.700" },
        },
        secondary: { bg: "bg.muted", color: "fg.default", _hover: { bg: "gray.300" }, _active: { bg: "gray.300" } },
        ghost: { color: "fg.default", _hover: { bg: "gray.200" }, _active: { bg: "gray.200" } },
        danger: { bg: "#e03636", color: "white", _hover: { bg: "#cc2929" } },
      },
      defaultProps: { size: "sm", variant: "secondary" },
    },
    Input: {
      variants: { filled: { field: filledField, addon: { bg: "bg.muted", border: "none" } } },
      sizes: { sm: { field: fieldSizeSm, addon: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    NumberInput: {
      variants: { filled: { field: filledField } },
      sizes: { sm: { field: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    Select: {
      variants: { filled: { field: filledField } },
      sizes: { sm: { field: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    Textarea: {
      variants: { filled: filledField },
      sizes: { sm: { px: 2, py: "6px", fontSize: "sm", borderRadius: "md" } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    FormLabel: {
      baseStyle: { fontSize: "xs", fontWeight: "normal", color: "fg.muted", mb: "6px", marginEnd: 0 },
    },
    // " *" after required labels (S common/controls.scss .control-label.reqd:after, red-400)
    Form: { baseStyle: { requiredIndicator: { color: "#eb9091", ml: 1 }, helperText: { fontSize: "xs", color: "fg.subtle", mt: 1 } } },
    FormError: { baseStyle: { text: { fontSize: "xs", color: "#cc2929", mt: 1 }, icon: { display: "none" } } },
    Menu: {
      baseStyle: {
        list: { minW: "200px", py: 1, borderRadius: "md", border: "1px solid", borderColor: "border.default", boxShadow: "md", fontSize: "sm" },
        item: { px: 3, py: "6px", _hover: { bg: "bg.muted" }, _focus: { bg: "bg.muted" } },
        groupTitle: { mx: 3, my: 1, fontSize: "xs", fontWeight: "normal", color: "fg.subtle", textTransform: "none" },
        command: { fontSize: "xs", color: "fg.subtle" },
        divider: { my: 1, borderColor: "border.default" },
      },
    },
    Modal: {
      baseStyle: {
        dialog: { borderRadius: "xl", boxShadow: "md" },
        header: { fontSize: "lg", fontWeight: "medium", color: "fg.heading", pb: 2 },
        footer: { gap: 2 },
      },
    },
    Tooltip: { baseStyle: { fontSize: "xs", bg: "gray.800", color: "white", borderRadius: "sm", px: 2, py: 1 } },
    Heading: { baseStyle: { fontWeight: "medium", color: "fg.heading" } },
    Divider: { baseStyle: { borderColor: "border.default", opacity: 1 } },
  },
});

export default theme;
```

Consequences to clean up while rolling out:
- `styles/style.js`: the `table.th` `textTransform: "uppercase"`, the 11px sizes and the `#ECF4FF` header colour are removed.
- `CustomButton`, `CustomSelect` and `CustomInput` drop their inline colours and heights so they inherit the theme.
- Hardcoded hex colours in `ListingLayout` (`#275B9B`, `#1BC5BD`) are removed.

---

## 3. Document page (form view) anatomy

```
topbar breadcrumb:  Inventory / Material Requisitions                      (crumbs end at the list, see §3.1)
┌─ DocHeader ── sticky top:0, h48, border-bottom, shadow sm after scroll ─────────────────────────────┐
│ MR-2026-0012  (● Pending approval)        [Create ▾]  🖨  ‹ ›  [⋯]  [Secondary]  [Actions ▾ | Primary] │
├─ NoticeLine (0 or 1, one sentence) ────────────────────────────────────────────────────────────────┤
├─ DocTabs (sticky under head) ───────────────────────────────────┬─ DocSidePanel (≥lg, 240px) ───────┤
│  Details   Connections                                          │  Assigned to  +                   │
│  ─────────                                                       │  Attachments  +                   │
│  FieldSection (untitled): 3 columns of label/value               │  Tags                             │
│  FieldSection "Items (4)": ItemsGrid                             │  ───────────                      │
│  FieldSection "Remarks"                                          │  Last edited by Asha · 2 h ago    │
├──────────────────────────────────────────────────────────────────┤  Created by Ravi · 3 d ago        │
│  ActivityFeed: "Activity", comment box, entries (newest first)   │                                   │
└──────────────────────────────────────────────────────────────────┴───────────────────────────────────┘
```

### 3.1 Page head (`DocHeader`)

- **Position.** `position: sticky; top: 0; zIndex: 6`, h 48px, `bg.page`, 1px bottom border. Add shadow `sm` once the page scroll box (`PageArea` in `MasterLayout.jsx`) has `scrollTop > 0`. Source: `S desk/page.scss` `.page-head`, `F ui/page.js` `setup_scroll_handler`.
- **Breadcrumb.** Frappe's title is the last breadcrumb (`F views/breadcrumbs.js` `set_form_breadcrumb`). Our breadcrumb is in the topbar, so on document routes **the crumbs end at the list** ("Inventory / Material Requisitions"). Change `useRegistryCrumbs` so that it no longer appends `docLabel` to `items` on a document route. It keeps it in `title` for the browser tab (P1).
- **Title.** The document number, 16px/500. For a new document: "New Material Requisition". Frappe sources: `F form/toolbar.js` `set_title()` ("New {0}"), `S desk/breadcrumb.scss`.
- **Subtitle (optional).** One 12px `fg.subtle` line with the doctype's "title field" when it is not the number (for example PO: supplier name). Clicking it copies the number (`set_title_sub`). That field is then not shown again in the sections (P1).
- **Indicator.** One pill to the right of the title: `StatusIndicator size="md"` with a 6px dot (`S common/indicator.scss` `.indicator-pill::before`). Rules:
  - The label and colour come only from `getIndicator(docType, doc, { dirty })`.
  - It shows "Not saved" (orange) whenever the form is dirty or new. Sources: `F model/indicator.js` (`doc.__unsaved`), `F form/toolbar.js` `show_title_as_dirty`.
  - Below `md` the pill becomes the dot only, with the label in a tooltip (`F ui/page.js` `set_indicator`, mobile branch).
- **Right side, in this order** (`F ui/page.html` `.page-actions`):
  1. **Group buttons** (`Create ▾`, and doc-specific groups such as `Status ▾`). These are Frappe's inner buttons (`F ui/page.js` `add_inner_button(label, action, group)`). Below `xl` they move into the ⋯ menu as "Create › Material issue" (`add_inner_button` adds `hidden-xl` menu copies).
  2. **Icon group.** Print (only if the doctype has a print template), then ‹ › previous/next record (`F form/toolbar.js` `make_navigation`).
  3. **⋯ menu** (`menu-btn-group`). The standard items, in this order (`F form/toolbar.js` `make_menu_items`): Print `Ctrl+P` · Duplicate · New `<Doctype>` `Ctrl+B` · Reload · Copy link · *divider* · Delete `Shift+Ctrl+D` (drafts only, `add_delete`: `docstatus != 1`). The menu is hidden on new documents.
  4. **Secondary button.** At most one. Frappe uses it for Cancel on submitted documents (`set_page_actions`: Cancel is `set_secondary_action`, not primary).
  5. **Actions ▾.** A primary-styled dropdown holding the workflow transitions available to this user, such as Approve and Reject (`F form/workflow.js` `add_action_item`, `F ui/page.html` `.actions-btn-group`). It is hidden while the form is dirty (`add_update_button_on_dirty` clears the actions menu).
  6. **Primary button.** At most one, chosen by `get_action_status()` (`F form/toolbar.js`): `Save` (draft, or new, or dirty) → `Submit` → `Update` (submitted and dirty, for allow-on-submit fields) → `Cancel` (as secondary) → `Amend` (cancelled).
- **Exactly one primary-styled control** is visible at a time: the primary button, **or** Actions ▾, **or** a group made primary (`F ui/page.js` `set_inner_btn_group_as_primary`, used by ERPNext MR for `Create ▾` in `E stock/doctype/material_request/material_request.js`). Everything else uses the `secondary` variant.
- **Permission rule.** A button the user may not use is **not rendered**. It is not shown disabled. Frappe's `set_page_actions` returns early without the permission. The one exception is "Amend" when an amendment already exists: it is shown disabled with the tooltip "Already amended as MR-2026-0012-1" (`set_primary_action`, `is_document_amended`).

### 3.2 Notice line (`NoticeLine`)

- At most **one** line, directly under the head and above the tabs. Sources: `F form/form.js` `set_intro(txt, color)`, `F form/layout.js` `show_message`, `S desk/form.scss` `.form-message`.
- Padding 8px 10px, 13px text, colour pair from §2.1 notice colours, 1px border in the bg colour. No icon, no title, no bold heading. It is permanent (no close ×) when derived from state.
- **One sentence** that tells the reader something the indicator does not, usually the next step or the blocking reason. It may contain links to other documents and must not contain buttons (the action is in the head, P7).
- It is derived by one pure function per doctype, `noticeFor(doc, extra)` → `{ color, text } | null`, so the wording cannot drift between screens.
- Do not use it to repeat the status ("This MR is approved" is forbidden). Submitted documents get **no** "read-only" banner: the indicator already says so. Frappe only adds the `submitted-form` class (`F form/form.js` refresh).

### 3.3 Tabs (`DocTabs`)

- Chakra `Tabs variant="line"` (theme above). The tab list is sticky right under the head (`top: 48px`, `zIndex: 5`, `bg.page`). Source: `S desk/form.scss` `.form-tabs-list`, `F form/layout.js` `setup_events`.
- The active tab is kept in the URL (`?tab=connections`) so reload and back keep it. Clicking a tab while scrolled scrolls the tab content to the top (`setup_events`).
- **Tab content rules** (ERPNext layout, `E stock/doctype/material_request/material_request.json` `field_order`):
  - **Details**: header fields plus the items grid plus totals. Always first.
  - **Doc-specific tabs** where needed, for example *Quotes* on RFQ or *Terms* on PO.
  - **More info**: secondary references (amended from, source documents, print settings, internal flags).
  - **Connections**: linked documents (§3.7). Always last.
- **Hide empty tabs** (P5, `F form/tab.js` `refresh()`). If only Details would remain, render no tab bar at all.
- Activity is **not** a tab. It sits under the tab content on every tab (`F form/templates/form_footer.html`).

### 3.4 Sections and columns (`FieldSection`, `FieldGrid`)

- A section has a vertical padding of 16px and a 1px `border.default` line under it (no line under the last section). There is no card, background or shadow. Source: `S desk/form.scss` `.form-section.card-section`.
- **Section head.** 14px/500 `fg.default`, 8px below. An untitled section has no head (`F form/section.js` `make_head`, `S desk/form.scss` `.section-head`).
- **Collapsible sections.** A chevron after the label (down when open, right when closed). The state is stored in `localStorage` key `ui:<docType>:<sectionKey>:closed`. A section with a missing required field always opens. Sources: `F form/section.js` `collapse`, `F form/layout.js` `refresh_section_collapse`.
- **Columns.** `FieldGrid` uses `templateColumns={{ base: "1fr", md: "repeat(2, minmax(0,1fr))", xl: "repeat(3, minmax(0,1fr))" }}`, `columnGap={6}`, `rowGap={4}`. Fields flow in column order: the author lists them per column, the way a Frappe Column Break works (`F form/column.js`).
- **Width.** Full content width. Frappe's 900px `--page-max-width` is off (Frappe "full width" setting) because our grids need the width.

### 3.5 Field rendering: read and edit

| | Read mode | Edit mode |
|---|---|---|
| When | docstatus 1 or 2, or the user lacks update permission, or the field is read-only | new or draft (and rejected, which we treat as a draft), or an allow-on-submit field on a submitted document |
| Label | 12px `fg.muted`, above the value | same, plus a red " *" when required (`S common/controls.scss` `.reqd:after`) |
| Value | **Plain text** 13px `fg.default`, wraps (`overflow-wrap: break-word`, `S common/controls.scss`). Links are `fg.default` with an underline on hover. Numbers are formatted (§3.12). | Chakra input of the right type (filled, 28px) |
| Empty | **Field not rendered** (P5) | Rendered with a placeholder |
| Disabled inputs | **Never** used for display | Only for an input that is temporarily locked (with a tooltip saying why) |

**Deviation:** Frappe shows read values in a `div.like-disabled-input` box with a gray-50 background (`S common/form.scss`). That div is not an input, but it looks like one. We drop the box and show plain text, as agreed.

### 3.6 Child table (`ItemsGrid`)

Source for the whole section: `F form/grid.js`, `F form/grid_row.js`, `S common/grid.scss`.

**Container**
- 1px `border.default` border, radius `lg`, `bg.subtle` body.
- The section label above it is the grid label plus the row count: "Items (4)".

**Header**
- 32px tall, `bg.muted`, 12px `fg.subtle`, sentence case.
- Required columns get a red " *" (`.static-area.reqd:after`).

**Columns**
- The first column is the row number "No." (40px, sticky left). It is hidden when the grid sits in a narrow column (`S common/grid.scss`).
- The other columns are the in-list-view fields: 4 to 7 columns that fit about 10 of 12 width units (`setup_visible_columns`: Data 2 units, Small Text 3, Check 1, numbers do not grow first).
- Text is left-aligned. **Numbers are right-aligned** (`F form/formatters.js` `_right()` for Int, Float, Currency and Percent).

**Read mode**
- Plain text cells, 13px `fg.muted`, rows about 32px.
- A chevron icon at the row end expands a row detail panel under the row. The panel shows every non-empty field of that row in a `FieldGrid` (Frappe opens `grid_row_form`; **deviation**: we expand inline instead of a modal).
- No checkboxes.

**Edit mode**
- Checkbox column on the left. Inputs in the cells, rows about 36px.
- The footer row, left side: **Add row** (secondary xs). When rows are checked, **Delete** (danger xs) appears with the label "Delete row" or "Delete 3 rows" (`grid.js` template and `update` labels).
- Keyboard: `Ctrl+↓` adds a row below and `Ctrl+↑` adds a row above (`F form/form.js` `grid_shortcut_keys`). Tab and Shift+Tab move between cells.

**Empty grid**
- One centred row "No rows" in `fg.subtle` (`grid.js` `.grid-empty`).

**Totals**
- Frappe never adds a totals row inside the grid. Totals are normal read-only fields in a **Totals** section under the grid (ERPNext `total_qty`, `grand_total`).
- Same rule here: money documents (PO, Debit Note) get a right-aligned 2-column Totals section.
- A grid that mixes units (MR) has **no** totals, only the row count in its label.

**Row validation**
- The invalid cell gets a red border (`F form/controls/base_input.js` `set_invalid`).
- The grid shows a single line under it: "Row 2: Qty is required." This mirrors `F form/save.js` ("In Items, Qty is required in 2 rows").

### 3.7 Connections (`ConnectionsPanel`)

Sources: `F form/dashboard.js`, `F form/templates/form_links.html`, `S desk/form.scss` `.form-links`, `E stock/doctype/material_request/material_request_dashboard.py`.

- Lives in the **right side panel**, under the meta lines (`ConnectionsPanel variant="side"` passed as DocPage `sideBelow`; below `lg` it moves under the page, above Activity). Never a "Connections" tab inside the details (user rule 2026-10-25, all inventory document pages). The card layout below describes the full-width variant.
- Every inventory **list** page has the same status filter group (one button per status with its count, kept in the URL as ?view=; no "All" button: clicking the chosen button again shows everything), as the MR / RFQ / PO / Quotation Review lists (user rule 2026-10-25).
- Groups with a 14px/500 label ("Purchase", "Stock") laid out 3 per row (`col-md-4`).
- Each linked doctype is a card: 1px border, radius `md`, max-width 250px, padding 4px. The card contains:
  - the doctype name as a link (13px). Click opens that doctype's list filtered to this document (`open_document_list`).
  - the count as a gray pill (`bg.muted`, 12px, shows "99+" above 99). The count is hidden when 0, and the link is then disabled (`set_badge_count_*`).
  - a "+" icon button (secondary xs) that creates that doctype from this document. It is shown only when the user may create it **and** the document allows it now (`render_links` `.btn-new`).
- Counts come from one request, `GET /<doc>/:id/connections` → `{ <docType>: count }` (decision D9).

### 3.8 Side panel (`DocSidePanel`)

Sources: `F form/sidebar/form_sidebar.js`, `F form/templates/form_sidebar.html`, `assign_to.js`, `attachments.js`, `share.js`.

- Sits on the **right** at `lg` and wider, 240px, separated by a 1px left border. Frappe puts it on the left. **Deviation:** our app nav already occupies the left.
- Sections in Frappe order, each one line with a "+" button: **Assigned to** (avatars), **Attachments** (file list, "Show all" after 5), **Tags**, **Share**. Then the meta lines in 12px `fg.subtle`:
  - "Last edited by Asha · 2 hours ago"
  - "Created by Ravi · 3 days ago"
  - Sources: `refresh_creation_modified` with `comment_when`; the time text comes from `F utils/pretty_date.js`.
- **Each fact once (P1).** Frappe shows created and last-edited in both the sidebar and the timeline (`F form/footer/form_timeline.js` `get_creation_message`, `get_modified_message`). **Deviation:** when the side panel is visible, ActivityFeed omits those two synthetic entries. Below `lg` the panel is hidden and the two lines render at the top of the Activity block instead.
- A section without backend support is not rendered. The panel renders only if it has at least one section. Today only the meta lines exist (decision D9).

### 3.9 Activity (`ActivityFeed`)

Sources: `F form/footer/form_timeline.js`, `F form/footer/base_timeline.js`, `S desk/form.scss` `.comment-box`.

- Below the tabs, full width of the main column. Heading "Activity", 16px/500.
- A "Show all activity" switch on the right turns the view between comments-only and everything (`setup_activity_toggle`).
- The **comment box** is on top: avatar plus a filled textarea, with a "Comment" button that appears once text is typed. It needs a comments backend (decision D9) and is hidden until that exists.
- **Entries, newest first.** Each entry is a 24px icon or dot, then one sentence, then ` · ` and **one timestamp** in relative form ("3 days ago"), with the absolute date and time in a tooltip (`base_timeline.js` `get_timeline_item`, `comment_when`).
- No second absolute timestamp, no "IST" suffix, no status chip. Comments render as a bordered card (`is_card`).
- **Grouping.** Several field changes by the same user in one save become one entry: "Asha changed the value of Required by from 20 Oct to 24 Oct and Urgency from Normal to High". At most 3 changes are listed, then "and 2 more". This mirrors `F form/footer/version_timeline_content_builder.js`.
- Workflow events (submitted, approved with comment, rejected with reason, RFQ created) keep their icon. Field changes get a dot.

### 3.10 Keyboard shortcuts (`useShortcuts`)

`mod` means Ctrl on Windows/Linux and Cmd on macOS.

| Keys | Action | Source |
|---|---|---|
| `mod+S` | Trigger the primary action (Save, Submit, Update or Amend). It works even while typing in an input. | `F ui/keyboard.js` (`ctrl+s` → `trigger_primary_action`, `ignore_inputs`) |
| `mod+B` | New document of this doctype (on list and document pages) | `F form/toolbar.js` `add_new`, `F list/list_view.js` `set_primary_action` |
| `mod+P` | Print | `F form/form.js` |
| `Shift+mod+D` | Delete (drafts only) | `F form/toolbar.js` `add_delete` |
| `Shift+mod+>` / `Shift+mod+<` | Next / previous record | `F form/form.js` |
| `mod+J` | Jump to field (search box listing field labels) | `F form/toolbar.js` `add_jump_to_field` |
| `mod+↓` / `mod+↑` | Grid: add a row below / above | `F form/form.js` |
| `Esc` | Close the dialog or menu, blur the input | `F ui/keyboard.js` |
| `Shift+/` | Show the shortcut list | `F ui/keyboard.js` |

Menu items display their shortcut on the right (`MenuItem command`).

### 3.11 Dirty state, read-only, cancel and amend

- **Dirty state.**
  - Any edit sets `dirty`. The indicator becomes "Not saved" (orange). Actions ▾ and `Create ▾` hide. The primary button becomes Save, or Update on a submitted document (`F form/toolbar.js` `add_update_button_on_dirty`).
  - Leaving the page while dirty asks "You have unsaved changes. Leave this page?", using `useBlocker` and `beforeunload`.
  - After a successful save: a toast "Saved", the form becomes clean, and the user **stays on the document**. A new document replaces its URL `/create` with `/:id` (Frappe renames `new-…` to the real name in place).
- **Read-only.** Read mode is the default for submitted and cancelled documents. No banner is shown (§3.2).
- **Cancel** (secondary button, docstatus 1, update permission):
  - Opens `ReasonDialog`: title "Cancel MR-2026-0012?", body "This cannot be undone. Linked documents that are still open must be cancelled first.", a required "Reason" textarea, a danger "Cancel document" button and a secondary "Keep" button.
  - This mirrors `F form/form.js` `_cancel` ("Permanently Cancel {0}?") and the linked-docs check. A backend refusal ("Cancel VRFQ-0004 first") shows inline in the dialog.
  - After cancelling: red "Cancelled" indicator and a red notice line with the reason.
- **Amend** (primary, docstatus 2, create permission):
  - Creates the draft copy `<number>-1` and navigates to it. The copy shows "Amended from" as a read-only link field in its first section (`F form/form.js` `amend_doc`, `amended_from` unhidden).
  - If an amendment already exists, Amend is disabled with a tooltip (`F form/toolbar.js` `set_primary_action`).

### 3.12 Formatting (`utils/format.js`)

Sources: `F form/formatters.js`, `F utils/pretty_date.js`.

- **Numbers.** `Intl.NumberFormat("en-IN")` (1,20,000). Floats drop trailing zeros: 1.000 shows as 1 (`formatters.Float`). Quantities carry their unit as plain text: "1,200 Sheets".
- **Currency.** `en-IN`, INR, 2 decimals: "₹ 1,20,000.00" (`formatters.Currency`).
- **Dates.** "16 Oct 2026" (`day: "2-digit", month: "short", year: "numeric"`). Date and time: "16 Oct 2026, 3:40 pm".
- **Relative time.** Uses `prettyDate` thresholds: "just now", "5 minutes ago", "yesterday", "3 days ago", "2 weeks ago". The mini form ("3 d", "2 w") is for list meta.
- **Empty.** Nothing is rendered in read fields. "—" in grid and list cells.

### 3.13 Responsive behaviour

| Width | Behaviour |
|---|---|
| ≥ `xl` (1280px) | Everything as drawn |
| `lg`–`xl` | Group buttons (`Create ▾`, …) move into ⋯ as "Create › …" (`add_inner_button` `hidden-xl`). FieldGrid uses 2 columns. |
| < `lg` (992px) | Side panel hidden; its content moves above Activity (§3.8) |
| < `md` (768px) | FieldGrid uses 1 column. The indicator becomes a dot. The secondary button moves into ⋯. ItemsGrid scrolls horizontally with "No." sticky. Tabs scroll horizontally. |

---

## 4. List page anatomy

Sources: `F list/list_view.js`, `F list/base_list.js`, `F list/list_filter.js`, `F list/list_sidebar_group_by.js`, `F ui/sort_selector.js`, `S desk/list.scss`.

### 4.1 Head

- Same sticky 48px head as documents. The title is the plural doctype name ("Material Requisitions"). The breadcrumb ends at the module.
- **Primary.** "Add Material Requisition", with a plus icon and the `mod+B` shortcut (`set_primary_action`: "Add {0}"). Hidden without create permission.
- **Icon button.** Reload (refresh icon, tooltip "Reload"). It replaces the teal "Reload" button.
- **⋯ menu.** Export (where it exists) · List settings · Toggle sidebar.

### 4.2 Filter area (`FilterBar`)

Laid out in one row, wrapping on small screens (`F list/base_list.js` standard filters, `F ui/sort_selector.js`):

1. **ID search.** Filled input, placeholder "ID". It searches the number field.
2. **Standard filters, 2 to 4 inline fields.** These are the doctype's `in_standard_filter` fields as filled selects or inputs, 160px wide, with the placeholder set to the field label.
3. **"Filter" button** (secondary, with the active filter count, for example "Filter · 2"). It opens the advanced popover: field, operator and value rows. Reuse `FilterMenu.jsx`.
4. **Group-by dropdowns with counts.** Frappe has "Assigned to", "Created by" and "Tags", each listing values with counts (`list_sidebar_group_by.js` `get_group_by_count`). For us: **Status** with counts, which replaces the KPI cards, plus **Created by**.
5. **Sort selector**, right-aligned: "Last updated ↓". It is a button group with the field menu plus an asc/desc toggle (`sort_selector.html`).

All filter state lives in the URL (keep `listQuery.js` and the `urlState` mechanics).

### 4.3 Rows (`ListRow`)

```
☐  MR-2026-0012   (Pending approval)   JC-0451        Shree Packaging   Printing   24 Oct 2026   High   │ 2 h · 💬 3 · (A)
   └ title/name     └ indicator pill     └ 3–5 in-list-view fields                                         └ meta (sticky right)
```

| Part | Spec | Source |
|---|---|---|
| Checkbox | 14px, shown on hover and when any row is checked. Ctrl/Cmd+click on a row toggles it. | `setup_list_click`, `setup_check_events` |
| Title | The document number as an `<a href>` to the document page, 13px `fg.default`. Weight 500 if the user has not opened it yet (optional, Frappe `get_seen_class`). Ctrl/Cmd+click or middle click opens a new tab. | `get_subject_element` |
| Indicator | Pill **without** dot, max 150px. Clicking it filters the list by that status. | `get_indicator_html` (`no-indicator-dot filterable`) |
| Fields | 3 to 5 columns. Link values and select values are clickable filters (`filterable`). Numbers are right-aligned. Empty shows "—". | `setup_columns` (6 on normal screens, 4 at ≤1366px), `get_column_html` |
| Meta, right side | Assigned avatars, then "2 h" (mini relative modified time), then the comment count. 12px `fg.subtle`, sticky right with a left border. Comment count and avatars appear only when those features exist. | `get_meta_html` |
| Row | 1px bottom border, hover `bg.subtle`, cursor pointer. A **click anywhere opens the document page**: no popup, no icon column. | `setup_list_click` |
| Header row | `bg.muted`, radius `md`, 30px. Labels are 12px `fg.subtle`, sentence case. Clicking a header label sorts by it. | `S desk/list.scss` `.list-row-head` |

### 4.4 Count, paging, empty state, selection

- **Count.** "20 of 120" (`get_count_str`), 12px `fg.subtle`, at the right end of the header row.
- **Paging.** A page-size group `20 | 100 | 500` on the left and **Load more** on the right (`base_list.js` `setup_paging_area`). The default is 20, or 100 on large screens. The chosen size is remembered per list (decision D8).
- **Empty state** (`get_no_result_message`). A centred file icon in `fg.subtle`, then:
  - with filters: "No Material Requisitions found with matching filters. Clear filters to see all Material Requisitions." plus a "Clear filters" link.
  - without: "You haven't created a Material Requisition yet" plus a secondary button "Create your first Material Requisition".
- **Selection** (`on_row_checked`). The header row is replaced by "3 items selected" and an **Actions ▾** (primary) menu holding that doctype's bulk actions. The standard ones are Delete (drafts only), Export and Print. Doctype extras are allowed (`listview_settings.onload` `add_action_item`, for example PO Close/Reopen in `E buying/doctype/purchase_order/purchase_order_list.js`).
- **Row button (optional).** One small secondary button at the row end, only when the doctype defines `listSettings.button = { show(doc), label(doc), action(doc) }` (`generate_button_html`). Never more than one per row.
- **List settings.** Column choice and order are stored per user (`F list/list_settings.js`). This is phase 2; until then columns are fixed in code.

### 4.5 Mapping onto `ListingLayout` / `TableComponent`

Build a new `ListPage`. Do not mutate `ListingLayout`, because the master pages keep using it until they move. Reuse:
- `listQuery.js` (URL state, params, fetch),
- the TanStack query key per list,
- `listUrlMemory`,
- `ThinProgress` for refresh.

| Today | Change |
|---|---|
| `ViewComponent` popup, "View Details" modal, `autoViewId` / `?viewId=` | Removed. A row click navigates to `/:id`. `?viewId=<id>` on a list redirects (replace) to `/:id`. |
| Actions column (view / edit / delete icons, `renderExtraActions`) | Removed. Delete moves to bulk actions and the document's ⋯ menu. Edit happens on the document. Workflow buttons move to the document head. |
| `showId` serial number and `showEmpty` blank column | Removed. Checkbox plus title instead. |
| `th` uppercase, 11px, centred | Theme `Table` (13px, sentence case). Text left-aligned, numbers right-aligned. |
| Blue "Create" button, teal "Reload" button | Head primary "Add <Doctype>" and a reload icon button. |
| `SearchBar` (+ status select) | `FilterBar` (§4.2) |
| `KPIGrid` above lists | Removed (decision D7). Status counts live in the Status filter dropdown. KPI cards are allowed on the Inventory dashboard only. |
| `Pagination` (page numbers) | Count, page size and Load more (`useInfiniteQuery`, decision D8) |
| Per-page status badge components (`MRStatusBadge`, …) | `StatusIndicator` + `statusRegistry` |

---

## 5. Create and edit form

The form is the same `DocPage` as §3, in edit mode. There is no separate layout and no "Save as draft / Submit for approval / Cancel" row at the bottom. The step bar (P2 amendment) stays; on a new document its steps are not clickable.

**Layout**
- Same tabs, sections and columns as read mode. Edit mode shows every editable field, including empty optional ones (P5 applies to read mode only).

**Required fields**
- Label plus a red " *" (`S common/controls.scss`). There is no "(required)" text.

**Grouping**
- Header facts go in the first untitled section in 3 columns, then the items grid, then long text (Remarks) in its own section.
- Rarely used fields go in collapsible sections, closed by default.

**Validation**
- Validate on Save. Each invalid field shows a message under it (`FormErrorMessage`, 12px red). Required-but-empty fields say "<Label> is required".
- The page scrolls to the first invalid field and focuses it. Grid errors use the single line described in §3.6.
- A toast is used only for server errors that are not tied to a field.
- Errors clear as soon as the field changes. Frappe sources: `F form/save.js` (`validate_mandatory` then "Missing Fields") and `F form/controls/base_input.js` (`has-error`). **Deviation:** inline messages instead of a dialog listing the missing fields.

**Save**
- The primary button **Save** sits in the sticky head and works with `mod+S`. There is no bottom save bar.
- After the first save the head switches to the next primary step ("Submit for approval"). Frappe forms change the primary from Save to Submit once the document is saved and clean (`get_action_status`).

**Discarding**
- A dirty new document: ⋯ › "Discard" leaves after a confirm (`F form/toolbar.js` `add_discard`).

**Quick entry dialog** (`F form/quick_entry.js`)
- **When.** A doctype with no child table and at most 7 mandatory or quick-entry fields can be created in a modal from a link field's "+ Add new" or from another document. Examples: Paper and Ink master quick add (already `PaperFormModal`, `CustomInkAndChemical`), Department, Supplier contact.
- **Dialog.** Title "New <Doctype>". The fields in one column. Footer: **Save** (primary) and **"Edit full form"** (link button, opens `/create` with the typed values) (`quick_entry.js` `add_custom_action(__("Edit Full Form"))`).
- **On save.** The new record is selected in the field that opened the dialog.

---

## 6. Material Requisition: concrete spec

The ERPNext reference is Material Request: `E stock/doctype/material_request/material_request.{json,js}`, `material_request_list.js` and `material_request_dashboard.py`.

**One data source for every availability or procurement number:**
`GET /inventory/material-requisition/:id/rfq-plan` → `plan`.

- `plan.items[i]` has: `index`, `itemType`, `itemName`, `quantity`, `unit`, `issuedQty`, `poQty`, `availableStock`, `need`, `rfqQty`, `onOrder`, `toRfq`.
- `plan.rfqs[]` lists the open RFQs.
- `plan.summary` has `{ isAdvancePurchase, hasJobCard, totalItems, itemsToRfq, isApproved }`.

The endpoint already works for **any** MR status (`materialRequisition.service.js` `getRfqPlans`). Fetch it for every saved MR with query key `[...qk.inventory.mr.detail(id), "rfq-plan"]`. It is invalidated with the MR (`RELATED.mr`).

The following go away:
- the `stock-review` call,
- the `inventoryStockService.getAll({ limit: 1000 })` client-side matching,
- `stockReviewData`.

Derived helpers (pure functions, `modules/inventory/utils/materialRequisition.js`):

```js
remaining(i)      = i.quantity - (i.issuedQty || 0)
isReadyForIssue   = summary.hasJobCard && isApprovedOpen && items.some(remaining > 0) && items.every(i => i.need === 0)
isWaitingPurchase = summary.itemsToRfq === 0 && items.some(i => i.need > 0)
isPartlyIssued    = items.some(i => i.issuedQty > 0)
```

### 6.1 Status registry (`utils/statusRegistry.js`, entry `mr`)

| `mrStatus` (resolved) | Label | Colour | Note |
|---|---|---|---|
| `draft` | Draft | gray | D4 (Frappe: red) |
| `pending_approval` | Pending approval | orange | waiting on the approver |
| `under_review`, and also `partially_fulfilled` without `approvedAt` (old flow) | In review | orange | `resolve()` maps the old flow here |
| `approved` | Approved | blue | In effect and open. `get_indicator` gives submitted documents blue; green is kept for done. |
| `partially_fulfilled` with `approvedAt` | Partly issued | yellow | ERPNext uses yellow for "Partially …" |
| `fulfilled` | Fulfilled | green | |
| `rejected` | Rejected | red | |
| `cancelled` | Cancelled | red | |
| dirty or new | Not saved | orange | overrides all of the above |

### 6.2 List page

**Columns**

| Column | Content |
|---|---|
| Title | `requisitionNo` |
| Indicator | registry |
| Job Card | `jobCard.jobCardNo.jobCardNo` as a filterable link. Advance purchase shows "Advance purchase" in `fg.subtle`. Re-order shows "Re-order". |
| Customer | |
| Department | |
| Required by | date |
| Urgency | Text only when not Normal: "High" in orange text, "Critical" in red text. This is not a pill (P2). |

Dropped: SOB No. (on the document), Items count (Frappe never lists child counts).

**Standard filters:** ID, Status (with counts), Purpose (Job Card / Advance purchase), Department, Urgency. Sort: Last updated ↓.

**Approver's queue:** Status = Pending approval (and In review). The sidebar keeps a "Review" link that opens exactly this filtered list (decision D6).

**Row button:** "Issue" when `rfqSummary.readyForIssue` and the user has `materialIssue_create`. It opens `/inventory/material-issue/create?mrId=`. Nothing else.

**Bulk actions:** Delete (drafts, pending approval and rejected only, matching today's `isDeleteDisabled`).

**Fix found while reading:** `INVENTORY_LISTS.mr.searchFields` is `["mrNumber", "remarks"]`, but the model field is `requisitionNo`. The ID search must use `requisitionNo`.

### 6.3 Document page: header and actions

- **Title:** `requisitionNo`. New document: "New Material Requisition". No subtitle.
- **Roles below.** "Approver" means `materialRequisition_approve`. The requester is `requestedBy` or `createdBy`. Self-approval is decision D10.

| State | Primary-styled control (exactly one) | Secondary | Create ▾ items | ⋯ extras |
|---|---|---|---|---|
| New, or dirty | **Save** `mod+S` (on a submitted MR: **Update**) | — | hidden | Discard (new only) |
| Draft, user can update | **Submit for approval** | — | — | Duplicate · Delete |
| Pending approval / In review, approver | **Actions ▾**: Approve…, Reject… | — | — | — |
| Pending approval / In review, requester | none | — | — | Delete |
| Rejected, user can update | **Submit for approval** (resubmit; the items are editable) | — | — | Delete |
| Approved or Partly issued, `itemsToRfq > 0`, `vendorRFQ_create` | **Create ▾** (made primary): Vendor RFQ; plus Material issue if `isReadyForIssue` | Cancel (Approved only; backend refuses `partially_fulfilled`) | | Duplicate |
| Approved or Partly issued, `isReadyForIssue`, `materialIssue_create` | **Create ▾** (made primary): Material issue | Cancel (Approved only) | | Duplicate |
| Approved or Partly issued, `isWaitingPurchase` | none | Cancel (Approved only) | | Duplicate |
| Fulfilled | none | — | — | Duplicate |
| Cancelled, `materialRequisition_create` | **Amend** (disabled with tooltip if already amended) | — | — | Duplicate |

Every state also has: Print (when a template exists), New Material Requisition, Reload and Copy link.

- **Approve…** and **Reject…** open the existing `ReviewDecisionDialog`. Approve takes a required comment. Reject takes a required reason. After success the page refetches and the dialog closes. Frappe's workflow can confirm a transition before running it (`F form/workflow.js`, `enable_action_confirmation`).
- **Allow-on-submit fields.** "Required by" and "Remarks" stay inputs on an Approved or Partly issued MR for users with update permission. Editing them makes the page dirty and the primary becomes **Update**.

### 6.4 Notice line (one function `mrNotice(mr, plan, { isApprover })`, first match wins)

| # | Situation | Colour | Exact text |
|---|---|---|---|
| 1 | Cancelled | red | "Cancelled by {name} on {date}: {reason}." (without a reason: "Cancelled by {name} on {date}.") |
| 2 | Rejected | red | "Rejected by {name}: {reason}. Change the items and submit again." |
| 3 | Draft or rejected Job Card MR, editable | blue | "Items come from Job Card {JC no.} and can't be changed here." |
| 4 | Pending or In review, Job Card MR, every `need === 0` | green | "Everything requested is in stock." |
| 5 | Pending or In review, Job Card MR, some `need > 0` | orange | "{n} of {m} items are short in stock. Approving sends the shortfall to purchase." |
| 6 | Pending or In review, advance purchase | blue | "Advance purchase: the full quantity will be bought." |
| 7 | Approved/Partly issued, advance, `itemsToRfq > 0` | orange | "{n} of {m} items are not in an RFQ yet." |
| 8 | Approved/Partly issued, advance, `itemsToRfq === 0`, not everything received | blue | "All items are in an RFQ or on order." (with RFQ links: "…in {VRFQ-0004} or on order.") |
| 9 | Approved, advance, everything received | green | "All items have been received into stock." (needs `receivedQty` per item in the plan, decision D9) |
| 10 | Approved/Partly issued, Job Card, `itemsToRfq > 0` | orange | "{n} of {m} items are short and not in an RFQ yet." |
| 11 | Approved/Partly issued, Job Card, `isReadyForIssue` | blue | Not partly issued: "Everything is in stock and ready to issue." Partly issued: "The rest is in stock and ready to issue." |
| 12 | Approved/Partly issued, Job Card, `isWaitingPurchase` | blue | "The short items are in an RFQ or on order. Issue them once they arrive." |
| — | Draft (advance), Fulfilled, anything else | none | — |

**Rules:**
- `{n}`, `{m}` and the numbers come from `plan`. Write "1 of 4 items is…" for the singular.
- RFQ numbers are links to `/inventory/vendor-rfq/:id`.
- Dates use §3.12.

**Backend note:** the cancel reason is currently stored as `remarks = "Cancelled: <reason>"`, which overwrites the remarks. This needs `cancelReason`, `cancelledBy` and `cancelledAt` fields (decision D9).

### 6.5 Tabs and fields

**Details tab**

**Section 1** (untitled, 3 columns; read mode hides empty fields):

| Column 1 | Column 2 | Column 3 |
|---|---|---|
| Job Card (link to `/admin/process-approval/job-card/view/:id`) | Department * | Required by * (allow on submit) |
| Purpose: shown only when there is no Job Card. Values: "Advance purchase", or "Re-order for {PR no.}" (link) when `isReorder` | Requested by * | Urgency * (Normal / High / Critical) |
| Customer (from the Job Card, read-only) | | Amended from (link, only when set) |
| SOB No. (from the Job Card, read-only) | | |

**Removed fields:**
- "Item type" multi-select. Types are now per row in the grid (P1: the type is a fact of each row).
- "Locked · from Job Card" badge. Replaced by notice 3.
- The `DocumentInfoCard` copies of number, status, customer, raised by, submitted on and urgency.

**Section "Items (m)"** holds the single `ItemsGrid` (§6.6).

**Section "Remarks"** is full width. It is hidden in read mode when empty and is allow-on-submit.

**Connections tab** (`ConnectionsPanel`)

| Group | Doctype | Count source | "+" shown when |
|---|---|---|---|
| Source | Job Card | 0 or 1 (`mr.jobCard`) | never |
| Source | Purchase Return (re-orders) | `sourcePurchaseReturn` | never |
| Purchase | Vendor RFQ | connections endpoint (all non-deleted RFQs) | `plan.summary.itemsToRfq > 0` and `vendorRFQ_create` → `/inventory/vendor-rfq/create?mrId=` |
| Purchase | Purchase Order | `mr.purchaseOrders.length` | never (POs come from RFQs) |
| Purchase | Goods Receipt Note | connections endpoint (GRNs of those POs) | never |
| Stock | Material Issue | `mr.materialIssues.length` | `isReadyForIssue` and `materialIssue_create` → `/inventory/material-issue/create?mrId=` |

There is **no More info tab** for MR: every extra reference already sits in Section 1. Tab bar: **Details · Connections**.

**Side panel.** Meta lines only, until D9 (attachments, assignment, comments).

**Activity.** `ActivityFeed docType="mr"` (existing `/inventory/activity/mr/:id`, restyled per §3.9). The old "Approval Status" vertical timeline, "Approval Confirmation" box, "Rejection Details" box and "Next Step" alerts are all deleted: their facts are in the indicator, the notice line and Activity.

### 6.6 Items grid: one table for every state

The 5 per-type tables, the per-type tabs, the "Stock Verification" table, the "Vendor RFQ" table and the "Items Summary" table become **this one grid**. Every number comes from `plan.items[i]`; while the plan loads, its columns show a skeleton.

**Read-mode columns** (numbers right-aligned, quantities "1,200 Sheets"):

| Column | Shown when | Value |
|---|---|---|
| No. | always | `index + 1` |
| Item | always | `itemName` (`fg.default`, 500). A second line in 12px `fg.subtle`: `"{Type} · {spec}"`. Spec is: paper "300 GSM · 23×36 · {paperType}"; ink specification or colour; films "{filmType} · {width}"; packing and other specification or description. |
| Qty | always | `quantity unit` |
| In stock | not Fulfilled or Cancelled | `availableStock`, plain text |
| Issued | Job Card MR and (Partly issued, Fulfilled, or any `issuedQty > 0`) | `issuedQty` |
| Short / To buy | not Fulfilled or Cancelled | `need`. The header reads "Short" for a Job Card MR and "To buy" for advance purchase. Orange text when > 0, "—" when 0. |
| In RFQ | Approved/Partly issued and the column has a value > 0 | `rfqQty` |
| On order | Approved/Partly issued and the column has a value > 0 | `onOrder` |
| To RFQ | Approved/Partly issued | `toRfq`. Orange text when > 0, "—" when 0. |
| ⌄ | always | Expands: item remarks, the full spec fields, and a link to the master (Paper / Ink) |

- **Approver view** (Pending or In review): No. · Item · Qty · In stock · Short. Stock availability is visible on every row at a glance, with no separate section (requirement). Notices 4 to 6 summarise it.
- **Coloured row backgrounds are forbidden** (red.50 and green.50 rows today) (P3). Status words such as "✓ Available", "Shortfall" or "PO Created" in cells are also gone: the numbers say it.

**Edit-mode columns** (draft or rejected; read-only for Job Card MRs, see notice 3):

| Column | Input |
|---|---|
| ☐ | row select |
| No. | — |
| Type * | Select: Paper, Ink & chemicals, Films, Packing material, Other. The default is the previous row's type. |
| Item * | Paper and Ink: remote search select on the master (`useRemoteSearch`), plus "+ Add new" (quick entry, §5). Films, Packing and Other: text input. |
| Spec | Paper and Ink: read-only text filled from the master. Films: Film type + Width. Packing and Other: Specification text. Extra fields go in the row expand. |
| Qty * | Number input, right-aligned, > 0 |
| Unit * | Select. Defaults: Paper → Sheets, Ink → Kgs, others → Pieces. |
| ⌄ | Row expand: Remarks plus the paper fields when not from the master (paper type, length, width, GSM) |

Footer: **Add row** and, with a selection, **Delete row(s)**. Validation follows §3.6. "Add at least one item" shows under the grid when it is empty.

### 6.7 Review and approval experience

1. The approver opens the list. Filter Status = Pending approval (sidebar "Review" link, D6).
2. A row click opens the MR page. The approver sees:
   - the orange indicator "Pending approval",
   - one notice (4, 5 or 6),
   - the items grid with **In stock** and **Short** per row,
   - **Actions ▾** (primary) in the head.
3. Actions ▾ › Approve… shows the comment dialog. Confirm. The indicator becomes "Approved" (blue). For the buyer, Create ▾ becomes the primary control.
4. Reject… asks for a required reason. The requester then sees the red notice 2 and an editable form with "Submit for approval".
5. `/inventory/review/:id` redirects to `/inventory/material-requisition/:id`. `MaterialReviewDetail` and the `reviewMode` prop are deleted.

### 6.8 Create and edit specifics

- **From a Job Card.** `/inventory/material-requisition/create?jobCardId=…` pre-fills the Job Card, Customer, SOB and items, and the grid is read-only (notice 3). Selecting a Job Card in the Job Card field does the same.
- **Advance purchase.** Leave the Job Card empty and add rows freely.
- **Save.** It stays on the page (`/create` → `/:id`, replace) and shows the indicator "Draft" and the primary "Submit for approval". The current behaviour of going back to the list after an update is removed.
- **Routes:**
  - `/admin/inventory/material-requisition/:id` is the document page.
  - `/edit/:id` redirects (replace) to `/:id`.
  - `?viewId=<id>` on the list redirects to `/:id`.
  - `/create` stays the new-document URL.
  - In `routesRegistry.js` `inventoryDoc()`, add `{ path: \`${base}/:id\`, component: Form, permission: \`${perm}_read\`, title: singular, parent: base, doc }`. Keep `/edit/:id` as a redirect component. React Router ranks the static `/create` above `/:id`.
  - Update `docLifecycle.js`: `viewUrlOf` and `editUrlOf` become one `docUrlOf(docType, id)` that returns `${route}/${id}`.

---

## 7. Shared React components

New folder: `src/shared/components/doc/` (document page) and `src/shared/components/list/` (list page).

**Implemented (MR pilot, 2026-10-16):** the document-page kit lives in `frontend/src/shared/doc/` (index.js lists every part); `statusRegistry.js` and `format.js` are there too (pure, tested by `npm run test:mr-ui`). MR-specific parts: `modules/inventory/utils/materialRequisition.js` (`mrNotice`, `mrFlags`), `modules/inventory/components/mr/`, `modules/inventory/pages/MaterialRequisitionDoc.jsx`.

```ts
// utils/statusRegistry.js: the only place status labels and colours live
type Colour = "gray"|"orange"|"yellow"|"blue"|"green"|"red"|"purple"|"cyan";
registry[docType] = {
  field: string,                              // "mrStatus"
  resolve?: (doc) => string,                  // maps legacy combos to a state key
  states: Record<string, { label: string, color: Colour }>,
};
getIndicator(docType, doc, { dirty }?) => { label, color, filter: { field, value } } | null
statusOptions(docType) => [{ value, label, color }]   // for the Status filter
```

It replaces `MRStatusBadge`, `UrgencyBadge`, `DOCSTATUS_META`, `DocumentInfoCard` `STATUS_COLORS`, the `StatusFlowStepper` status labels (step numbers stay in `utils/stepView.js`), `RFQ_STATUS_LABELS` and `purchaseReturnStatus.js`.

| Component | Props (main) | Responsibility | Frappe origin |
|---|---|---|---|
| `DocPage` | `docType, doc, isNew, dirty, title, subtitle?, primaryAction?, secondaryAction?, actionsMenu?[], groups?[{label, items[], isPrimary?}], menu?[], onPrint?, prevNext?{prevId,nextId}, notice?{color,text}, tabs[{key,label,content}], sidePanel?, activity?` | Shell: sticky head, notice, tabs, side panel, activity, shortcuts, `useBlocker` when dirty. Enforces "one primary-styled control". | `F ui/page.js`, `F form/form.js` |
| `DocHeader` | (subset of the above) | Title, indicator, button order (§3.1), collapse to ⋯ by breakpoint | `F ui/page.html`, `F form/toolbar.js` |
| `StatusIndicator` | `docType, doc, dirty?, size="sm"\|"md", dot?, onClick?` | Pill from `getIndicator`. The list variant has no dot. | `S common/indicator.scss` |
| `ActionsMenu` | `items[{label, onClick, shortcut?, danger?, hidden?}], label="Actions", variant` | Workflow dropdown (primary) or ⋯ menu (icon) | `F form/workflow.js`, `F ui/page.js` |
| `CreateMenu` | `items[{label, onClick, hidden?}], isPrimary` | "Create ▾" group; renders nothing when every item is hidden | `F ui/page.js` `add_inner_button(…, group)` |
| `NoticeLine` | `color, children` | §3.2 | `F form/layout.js` `show_message` |
| `DocTabs` | `tabs[{key,label,content,hidden}]` | Sticky tab bar, `?tab=` sync, hides empty tabs, no bar when only 1 tab | `F form/tab.js`, `F form/layout.js` |
| `FieldSection` | `label?, collapsible?, defaultCollapsed?, sectionKey, children` | Section head and divider; not rendered if no child renders | `F form/section.js` |
| `FieldGrid` | `mode, columns=3, fields[{name,label,value,display?,type,required?,editable?,options?,colSpan?,hidden?}], errors, onChange` | Read: label plus formatted text, hides empty. Edit: the right Chakra input with `FormControl isRequired isInvalid`. | `F form/layout.js`, `F form/controls/*` |
| `ItemsGrid` | `mode, columns[{key,label,width?,align?,required?,render(row),edit?(row,i,set)}], rows, rowKey, onAdd, onDelete, renderExpand?(row), errorLine?, label` | §3.6 grid, row expand, add/delete footer, row validation line | `F form/grid.js`, `F form/grid_row.js` |
| `ConnectionsPanel` | `groups[{label, items[{label, count, to, onCreate?}]}]` | §3.7 cards | `F form/dashboard.js`, `form_links.html` |
| `DocSidePanel` | `assignees?, attachments?, tags?, meta{createdBy, createdAt, modifiedBy, modifiedAt}` | §3.8; renders only available sections | `F form/sidebar/*` |
| `ActivityFeed` | `docType, docId, refreshKey, hideMeta, onComment?` | §3.9; restyle of `ActivityTimeline` (single relative timestamp, grouping, show-all toggle) | `F form/footer/*` |
| `ReasonDialog` | (exists) | Cancel / Reject reason capture | `F form/form.js` `_cancel` |
| `ListPage` | `docType, listKey (INVENTORY_LISTS), columns[{key,label,render,align,filterable?}], standardFilters[], rowButton?, bulkActions[], createTo` | §4 using `listQuery.js` | `F list/list_view.js`, `base_list.js` |
| `FilterBar` | `idField, standardFilters, groupBy[{field,label,counts}], sort` | §4.2 | `F list/base_list.js`, `F ui/sort_selector.js` |
| `ListRow` | `doc, columns, checked, onCheck, to` | §4.3 | `get_list_row_html` |
| `useShortcuts` | `{ "mod+s": fn, … }` | §3.10; ignores inputs except where noted | `F ui/keyboard.js` |
| `utils/format.js` | `formatQty, formatNumber, formatCurrency, formatDate, formatDateTime, timeAgo(mini?)` | §3.12 | `F form/formatters.js`, `F utils/pretty_date.js` |

**What the new components replace on document pages:**

| Old | New |
|---|---|
| `StatusFlowStepper` card | Kept, same look, as the clickable step bar (`StepBar`, P2 amendment, user decision 2026-10-16). |
| "Previous step / Next step / Viewing step x of y" | Deleted. Clicking a step replaces them; "Viewing: <Step> · <date> by <user>" shows only while a past step is open. |
| `DocumentInfoCard` | `DocHeader` (number, status) plus FieldGrid Section 1 (other facts) |
| `ButtonsLayout` (bottom buttons) | `DocHeader` actions |
| `SectionLayout` / `FormLayout` | `FieldSection` / `DocPage` body |
| `KPIGrid` on lists and document pages | Deleted (D7). Dashboard only. |
| `ActivityTimeline` | `ActivityFeed` |
| `POSummaryBox` | Totals `FieldSection` |
| Chakra `Alert` banners inside forms | `NoticeLine` (one), or a field error |
| Table "View Details" modal | Route `/:id` |

---

## 8. Rollout checklist (after MR is accepted)

Each doctype: registry entry, `DocPage`, `ListPage`, `/:id` route with `/edit` and `?viewId` redirects, `noticeFor`, connections, and removal of the old components listed in §7.

- [ ] **Purchase Order.**
  - Subtitle: supplier name.
  - Indicators follow `E buying/doctype/purchase_order/purchase_order_list.js`: Pending approval orange, Approved (to send) blue, To receive orange, Partly received yellow, Received/Closed green, Supplier rejected/Cancelled red.
  - Head: `Status ▾` (Hold/Close/Re-open), `Create ▾` (Goods receipt note, Purchase return).
  - `PoSupplierPanel` becomes a "Supplier" section; `POSummaryBox` becomes the Totals section; `SendPoDialog` stays (Actions ▾ › Send to supplier).
- [ ] **Vendor RFQ.**
  - The compare and quotes routes become tabs (`?tab=quotes`) with `QuoteComparisonTable` inside.
  - `SupplierResponsesPanel` becomes a "Suppliers" grid with each supplier's state as text, not pills (P2).
  - Add/withdraw supplier go in ⋯; `Create ▾` holds Purchase order (after selection).
- [ ] **Goods Receipt Note.** QC accepted/rejected as grid columns. `Create ▾` holds Purchase return when rejected qty > 0. Indicator: Draft, Posted (green), Cancelled.
- [ ] **Purchase Return.** Move `purchaseReturnStatus.js` into the registry. The supplier choice (replacement / debit note) goes in Actions ▾. Connections: GRN, Debit Note, Re-order MR.
- [ ] **Debit Note.** Totals section. Settlement shows "Partly settled" (yellow) / "Settled" (green). Disputed is orange with the reason in the notice line.
- [ ] **Material Issue.** Header links to the MR and Job Card. The `/return/:id` route becomes `Create ▾` › Material return. The grid shows Issued and Returned columns.
- [ ] **Stock Adjustment.** Grid qty change shown as signed numbers (red text only for negative). Approval runs through Actions ▾.
- [ ] **Stock detail (`/inventory/stock/view/:id`).** Read-only `DocPage` without workflow. Title is the item name. Tabs: Details, Ledger (grid). The indicator only shows "Low stock" (orange) when below reorder level.
- [ ] **Stock Reconcile.** A report page, not a document: `ListPage`-style head with the primary "Rebuild" (`inventoryStock_adjust` only), FilterBar and a plain grid. No KPI cards.
- [ ] **Inventory Transactions.** `ListPage`. Row click opens the source document; there is no page of its own.
- [ ] **Review (`/inventory/review`).** Removed in favour of the MR list filter (D6). Delete `MaterialReview`, `MaterialReviewDetail` and `REVIEW_TABS`.
- [ ] **Inventory dashboard.** Out of scope. It is the only place KPI cards remain (Frappe workspace number cards).

---

## Decisions needed (referenced above)

| ID | Question | Recommendation |
|---|---|---|
| D1 | The theme overrides `gray`, `fontSizes` and component defaults **globally**, which changes non-inventory pages too. Accept, or scope to inventory first? | Global. Mixed looks are worse. Masters only get lighter and denser. |
| D2 | Font: Inter (Frappe) instead of Poppins? | Inter. Poppins is wide and hurts 13px tables. |
| D3 | Primary button colour: Frappe near-black (`gray.900`) or brand blue `#275B9B`? | Near-black. Blue is an indicator meaning ("open/in progress"). |
| D4 | Draft indicator: gray (ours) or red (Frappe)? | Gray |
| D5 | Drafts open directly editable on the document page (no Edit button), like Frappe? | Yes |
| D6 | Drop the separate Review screen; the approver queue becomes the MR list filtered to Pending approval? | Yes, keeping a sidebar link to the filter |
| D7 | Remove KPI cards from all list pages? | Yes. Dashboard only. |
| D8 | List paging: Frappe "page size + Load more" instead of numbered pages? | Yes |
| D9 | Backend additions: (a) `cancelReason/cancelledBy/cancelledAt` on documents, (b) `GET /:id/connections` counts, (c) `receivedQty` per item in the RFQ plan, (d) comments, attachments and assignment (side panel and comment box). | (a)–(c) now, (d) later |
| D10 | May the requester approve their own MR? Frappe workflows forbid it unless `allow_self_approval` (`F form/workflow.js` `has_approval_access`). | No |
