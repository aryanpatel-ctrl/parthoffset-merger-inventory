# Data move: the owner's rules

Rules the data-move scripts (current app on MongoDB → this platform) must apply. Each one is an owner decision; the
date says when it was made. A script that cannot apply a rule stops and names it; nothing is guessed.

## Rights given to existing roles

The platform checks rights the current app did not have. When roles are copied, these are added:

| Rights | Given to | Why (decision) |
|---|---|---|
| `dispatch_read`, `dispatch_create`, `dispatch_update`, `dispatch_delete`, `shippingLabel_read`, `shippingLabel_create`, `shippingLabel_update`, `shippingLabel_delete` | every role that can open the Dispatch or Shipping Label screen in the current app today | the current app checks no right for them (2026-10-30, question 4) |
| `user_pick` | every role | the user pickers on the PO and process forms list active users' names to anyone signed in today (2026-10-30, question 7) |
| `pendingQty_update`, `productWiseProgress_read` | the roles the current app lets in by name: Admin and Super Admin | the current app checks the role name, not a right (2026-10-30, question 8) |
| `settings_read` | every role that holds the current app's `inventorySettings_read` | reading a setting needs a right on the platform; the forms' GST, approval-rule and option lists stay open to anyone signed in, as today (2026-10-31, round 2 question 1; on the platform: GET /admin/form-settings, the fixed list in core/settings/form-settings.ts) |

Which role "can open" a screen is read from the current app's role permissions and menu settings at the time of the
move, and the list is shown to the owner before it is applied.

## Opening stock

- Each opening stock line carries the date the current app received that stock (its batch's or its lot's oldest
  receipt), stored as the line's age (`stock_movements.aged_from`). Otherwise every lot would age from go-live
  (2026-10-31, round 2 question 17).

## Material requisitions

- Each MR keeps its requesting department and its urgency (2026-10-31): the current app's `department` (a Department
  master record) becomes `department_id`, the moved department of that record; an MR with only the older text
  `requestingDepartment` (pre-press, printing, post-press, packing, production, store, other, or an id) takes the moved
  department of that name (spaces, hyphens and case aside) or of that id. An MR whose department can't be found that
  way stops the script and is named (the owner adds the department, e.g. "Production" for the Job Card MRs, or says
  which one it is); an MR with neither keeps none. `urgencyLevel` (normal, high, critical) becomes `urgency` as it
  is; none: normal.

## Clients

- A client without a GSTIN (unregistered) takes its GST state code from the state of its billing address: the office
  address, else its first address, matched to the GST state list (`src/core/tax/indian-states.ts`, old names such as
  Orissa or Daman and Diu included). A client whose address state is not on the list, or whose billing address is
  abroad while the client is not overseas, stops the script and is named; overseas clients keep no state (export)
  (2026-10-31).
- A client whose address has no state at all stops the move too (rule `clients.addresses` / `clients.state`): there is
  no "state unknown" on the platform. The dry run lists every such client with its code, name and what is missing
  (an address in India needs its state, city, district and PIN code, as the platform's address check), so the owner
  completes them in the current app before the real run (lead decision 2026-10-31: clean the data before the move,
  never guess).

## Order flow

- Two Job Cards that are not cancelled on one Job Sheet (the current app's revoke of a cancelled card while another
  was made) stop the move (rule `jobcards.one_open`): the platform keeps one open card per sheet. The dry run names the
  sheet and both cards; the owner cancels one in the current app first (lead decision 2026-10-31).
- A cancelled (or deleted) order, SOB, ArtWork or Job Sheet with documents made from it that are not cancelled (the
  current app's "cancelled things still move forward") is moved as it is, every document with its exact status, and
  each such chain is listed in the dry run and in the reconciliation under "Review after the move:" (check
  `order flow: inconsistent chains (review after the move)`), for the owner to settle on the platform (lead decision
  2026-10-31).

## Settings at go-live

- `WHATSAPP_ENABLED=true` is set on purpose on the factory's server: WhatsApp is off unless it is set
  (2026-10-30, question 15). Test servers keep it off.
- `MAIL_ALLOWED_RECIPIENTS` is set on test servers only (the owner's two test addresses), never on the factory's.

## Not carried over

- The Stock Summary's "below reorder" filter: the low-stock list replaces it (2026-10-30, question 9).
- The current app's order quantity / product rate / GSM alert emails: none are sent (2026-10-30, question 14).
