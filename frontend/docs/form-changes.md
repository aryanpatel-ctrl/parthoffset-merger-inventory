# Frontend form changes

A record of every change made to a frontend form: which form, which field, how it behaved **before** (with an example), what we did, and how it behaves **after**.

Rules behind these changes (owner, 2026-11-20):
- A **success** message is a toast at the **top** of the screen.
- A **required or invalid field** is shown **only inline**, in red under its own field. It never appears as a toast.
- Warning icons and warning toasts are used as little as possible.
- The frontend should catch a mistake before it is sent, so the backend is not asked for nothing. The backend still checks everything, as a safety net.

Each entry has: **Where** (file), **Before**, **After**, **Why**. Add new entries at the top of the form's section, and add a new section for a new form. Keep the numbering per form.

---

## Order Received form

File: `frontend/src/modules/order/pages/OrderReceived/OrderReceivedForm.jsx`
Date: 2026-11-20 and 2026-11-21. Changes: 9.

### 1. PO date cannot be after the order date

- **Field:** PO date (under "PO date", next to Order date)
- **Before:** The form only checked that the PO date was not in the future and not older than 3 months. It did not compare it with the order date.
  - Example: Order date = 18 Nov, PO date = 20 Nov. The form accepted it and sent it to the server.
  - The server then refused it, and an **error toast** appeared: "The PO date 2026-11-20 is after the order date 2026-11-18: the client's PO comes first". The user had to read a toast, and the server was asked for nothing.
- **After:**
  - On Save, a **red inline error** appears under the PO date: "PO Date cannot be after the Order Date." Nothing is sent to the server.
  - The calendar popup of the PO date also stops at the order date, so a later date can't be picked.
  - This applies only when **creating** a new order. Editing an existing order is not affected, because the server does not apply this rule to edits (so older orders with such dates can still be edited).
- **Why:** The server already refuses it, so a mistake that could be caught on the screen should be caught there, inline.

### 2. Quantity must be more than 0

- **Field:** Quantity (pieces)
- **Before:** The "required" check only looked for an empty box. The text `0` counts as filled in, so it passed.
  - Example: type `0` in Quantity and click Save. The form sent it. The server refused with a toast: "The quantity is a whole number of pieces, more than 0".
- **After:** A **red inline error** under the field: "Total Quantity must be more than 0." Nothing is sent.
- **Why:** Typing `-1` was already impossible (the box accepts digits only), but `0` was possible.

### 3. GSM must be more than 0

- **Field:** GSM
- **Before:** A single `0` was already blocked ("GSM must be at least 2 digits"), but `00` has two digits, so it passed.
  - Example: type `00` and Save. The server refused with a toast: "The GSM is a whole number from 1 to 999".
- **After:** A **red inline error**: "GSM must be more than 0."
- **Why:** Same reason as the quantity: catch it on the screen.

### 4. Unused "Product Limit Reached" warning removed

- **Field:** none (code only)
- **Before:** The file contained a function `showLimitToast` that would show a **warning toast** ("Product Limit Reached: You can only add up to 20 products."), and the form asked for `showWarning` only to use it. **Nothing ever called the function**, so users never saw it.
- **After:** The function and the unused `showWarning` are removed. Nothing changes on screen.
- **Why:** The owner wants warnings used as little as possible, and unused code can be mistaken for a feature.
- **Safety check done:** We searched the whole frontend, its e2e specs and the compat specs for `showLimitToast`, `showWarning` and the message text. They appeared only in this file. The shared hook that provides `showWarning` was **not** changed, so other pages are not affected.

### 5. GSM "at least 2 digits" is checked by value, not by characters

- **Field:** GSM
- **Before:** The rule "GSM must be at least 2 digits" counted **characters**. The owner tested `001`: it has 3 characters, so no error appeared.
  - Example: type `001` (or `05`) and Save. The form accepted it and sent the **number 1** (or 5). The server accepts any whole number from 1 to 999, so the order was saved with a GSM of 1. That is not a real paper weight and would give wrong paper weight and material figures.
- **After:** The rule compares the **value**: a GSM below 10 shows the inline red error "GSM must be at least 2 digits."
  - `0`, `00`, `000` → "GSM must be more than 0."
  - `001`, `05`, `9` → "GSM must be at least 2 digits."
  - `10`, `010`, `150`, `999` → accepted. `1000` → "GSM must not exceed 3 digits."
- **Why:** The original rule meant a value of 10 or more. Counting characters let leading zeros slip through.
- **Safety check done:** The rule was tried on 11 sample inputs (listed above), and the file still compiles. The server's own rule (1 to 999) is wider, so nothing the server needs is blocked. A GSM below 10 on an existing order would now need correcting before saving.

### 6. Client and Product: one Tab leaves an open dropdown

- **Field:** Client, Product (the two dropdowns with a search box, `InlineSearchSelect` in this file)
- **Before:** Open the dropdown (Enter), then press Tab.
  - Example: on Client, press Enter, then Tab. The list closed, but focus went **back to the Client box**. A second Tab was needed to reach PO number. The same on Product (Category was the next field).
  - Cause: Chakra's menu blocks the Tab key while a list is open, and the old handler only put focus back on the button.
- **After:** One Tab closes the list and moves to the **next** field (Client → PO number, Product → Category). Shift+Tab moves to the **previous** field (Product → Order date). Tab also works when focus is on an option, not only in the search box.
- **Why:** Owner asked for Tab to work smoothly through the form.
- **Safety check done:** Tested in real Chrome with the keyboard only (Tab and Shift+Tab from both dropdowns; choosing with Enter; Escape). The old handler could also fail if no `ref` was passed to the dropdown; the dropdown now keeps its own reference to its button, and still passes it on to the form's `clientsRef` / `productsRef`. Two other files (`CustomInkAndChemical.jsx`, `RepeatJobSetupModal.jsx`) have their own separate copies of this dropdown. They are **not** changed.

### 7. Dropdowns get the same blue border as the text boxes when focused

- **Field:** every dropdown on the form: Client, Product (the form's own search dropdown) and Received by, Category, Paper type, Deliver to (`CustomSelect`)
- **Before:** Click or Tab into a **text box** (PO number, GSM, Quantity …) and it gets a **blue border** (`#275B9B`) with a thin blue ring. Do the same on a **dropdown** and it stayed **grey**: a grey border and a grey ring.
  - Example: tab from PO number (blue) to Received by: the blue moved away and the dropdown showed grey, so the form looked inconsistent.
- **After:** A focused dropdown, or one with its list open, shows the **same blue border and ring** as the text boxes. A dropdown marked invalid (a red message under it) **stays red**.
- **Why:** Owner asked for the dropdown border colour to match the other fields.
- **How:** the colour comes from the project's own setting, `select.focusBorderColor` in `frontend/src/styles/style.js` (declared next to the text boxes' `input1.focusBorderColor`), read through `getStyles("select")`, as `CustomSelect` already did for its corner radius. **No new file and no new colour** were added. Changing that one setting changes every dropdown.
- **Safety check done:** Looked at real screenshots in Chrome (Client focused next to PO number focused: the same blue), and read the computed colours: focused and open both end at `rgb(39, 91, 155)` with a 1px ring; an invalid dropdown stays `rgb(229, 62, 62)`, focused or not. Only colours changed, not the layout or behaviour.
- **Left as it is:** At rest (not focused) a text box is a filled grey box with no visible border, while a dropdown is a white box with a thin grey border. Hovering a Client or Product dropdown turns its border blue, while the other dropdowns turn light grey. These were not asked for.

### 8. A PO dated today was refused as "in the future" between midnight and 5:30 in the morning

- **Field:** PO date
- **Before:** The check compared the PO date with the **exact current time**. A date has no time, so it counts as midnight at the start of that day in UTC. India is 5½ hours ahead of UTC, so from 00:00 to 05:30 India time, **today's date was still ahead of the clock**.
  - Example: at 00:46 on 21 Nov, type 21/11/2026 as the PO date and click Create Order. The form said **"PO Date cannot be in the future."** and the order could not be saved, though the date was today. It worked normally the rest of the day. The same rule happened with the "older than 3 months" limit, a few hours at the edge of the day.
  - How it was found: an end-to-end test that created a real order at that hour. It was in the original code, not caused by the other changes.
- **After:** Both PO date limits compare **whole days** in India's calendar (`YYYY-MM-DD`, using the same `today` the form already uses and the same three-months-back date as the date picker). The server counts days the same way. The order date check was already day-based, and was not affected.
- **Safety check done:** Created a real order from start to finish in Chrome at 00:46 India time with today's PO date: it saved as OR-1, the app moved to the order's page, and the green "Created successfully" message appeared at the top of the screen. No other place in the form, the popup or the batch popup compares a date with the clock.

### 9. Batches popup: the date boxes no longer turn red from tabbing through

- **Where:** the batches popup the form opens from "In batches? Yes" (`frontend/src/modules/order/components/BatchModal.jsx`); fields **Mfg Date** and **Exp Date**
- **Before:** Tab through the empty popup and, with nothing typed, **"MFG Date is required."** and **"EXP Date is required."** appeared. Merely entering and leaving a date box counted as a change, and the box's check called an empty value "required". The other fields in the popup stayed quiet until Add.
- **After:** Tabbing shows nothing. **Add** still lists everything missing (No. of Batches, Batch No., Mfg Date, Exp Date), and a "required" message already shown stays until the box is filled. A wrongly typed date is still flagged as before.
- **Safety check done:** Real Chrome: tab through the empty popup (0 red); Add empty (the 4 required messages); filled batch and dates (no red, the popup closes). The same tab-through test was run on the order form, Add New Product, Add New Client, Consignee and the Repeat popup: all quiet.

### 10. Batch rows showed through a gap under the "Unsaved changes" bar

- **Field:** The bottom bar (Unsaved changes, Cancel, Create Order)
- **Before:** With many batches added, scrolling the form showed table rows peeking out in a thin strip between the bar and the "2026© Parthoffset" line. The bar was stuck 16px above the bottom of the scrolling area (the area keeps 16px padding), so whatever scrolled underneath showed in that strip. Example: add 12 batches, scroll up a little: the half-cut "Qw11" row appears under the bar.
- **After:** The bar sits flush against the bottom, directly above the copyright line, and nothing shows under it. At the end of the form it sits where it did.
- **Why:** Owner reported the glitch.
- **Safety check done:** Real Chrome, 12 batches, scrolled halfway and to the end: strip gone, bar ends at the bottom edge (before: 16px short). Only this form uses the bar.

### Checked, no change needed

- **Red `*` on required fields:** Client, PO No, PO date, Received by (order mode), Order date, Product, Category, Paper type, GSM, Quantity and Delivery At all show it. They match what the form checks.
- **GSM or rate different from the product's:** the server asks for a reason in that case. On this form the GSM is locked to the product's value, and there is no rate box, so the case does not arise here. The repeat-job popup passes its own reason.
- **Duplicate PO warning:** the dialog "This PO already has this product" already matches the server rule.
- **The other popups the form opens** were each opened in Chrome, submitted empty, and checked for inline errors, toasts, browser alerts and Tab staying inside the popup. All are clean:
  - **Add New Product:** 4 inline errors, no toast, no alert.
  - **Add New Client** (after its "Skip" step): 11 inline errors, no toast, no alert. A commented-out `alert(` in the file is not live.
  - **Consignee:** 2 inline errors.
  - **Batch mode choice, Batches and the "delete all batch data?" confirm:** the batches popup shows 4 inline errors; the confirm asks a clear question.
  - **A dropdown inside a popup** (Category in Add New Product): one Tab goes to the next field in the popup and Shift+Tab to the previous; the list closes.
  - **Not opened:** the factory-location popup (needs a client with several factories) and the order-mode popup (no button opens it). Reading the code found no alerts or toasts in either.
  - **The order's own page** (`OrderDoc.jsx`, 138 lines): no alerts or toasts.

### Known gaps left as they are (not done)

- **Order date limit:** the form allows an order date up to 5 days back and has this fixed in the code. The server allows 6 days and reads the setting `orders.max_days_back`. The form is stricter by one day, which is harmless. It would only matter if the setting is changed.
- **Repeat order without an artwork number:** the server requires the number, the form does not. In the normal repeat flow the number is filled in automatically, so this is rare. The server gives a clear message.
- **Paper type, category, PO No, PO date** are required in the form but optional on the server. The form is stricter, which is not a problem.

---

## "Repeat an order" popup (Repeat Job Setup)

File: `frontend/src/modules/order/pages/OrderReceived/components/RepeatJobSetupModal.jsx` (opened by **Repeat an order** on the Order Received list; its **Proceed** button opens the Create Order form).
Date: 2026-11-21. Changes: 6. The popup was not covered by the first round of Order Received changes; this brings it in line with them. No browser spec covers this popup.

### 1. Products: one Tab leaves an open dropdown

- **Field:** Products (the only dropdown here you can use; Category, Client Name, Paper Type and Artwork Number are read-only and filled from the product)
- **Before:** Open the list (Enter), then press Tab or Shift+Tab: **nothing happened**. Focus stayed in the search box and the list stayed open. This popup has its own copy of the dropdown, which had none of the earlier fix.
- **After:** Tab closes the list and moves to the next field (GSM); Shift+Tab to the previous one (Date).
- **Safety check done:** Real Chrome, keyboard only, before and after: before, both keys failed with the list still open; after, both pass. The Tab order through the popup is unchanged (Products → GSM → Artwork Number → Total Quantity → Rate → Size).

### 2. Products: blue border when focused

- **Before:** Reached with Tab, the dropdown had a **grey** border (`rgb(226, 232, 240)`) while the Date box next to it turned blue.
- **After:** The same blue as the text boxes (`rgb(39, 91, 155)`), also while its list is open. A dropdown marked invalid stays red. The colour comes from `select.focusBorderColor` in `styles/style.js`, as in the main form.

### 3. Proceed is no longer greyed out: a missing product is said under the field

- **Before:** With no product chosen, **Proceed to Create Order was disabled** and the popup said nothing about why.
  - Example: open the popup, pick nothing. The button is grey and the user has no hint what to do.
- **After:** The button is always active. Clicked with no product, a red message **"Product is required."** appears under Products, the dropdown turns red and focus goes to it.
- **Why:** The project's own standard for dialogs is that Save is never greyed out and each problem is shown at its field.

### 4. Three browser `alert()` boxes removed

- **Before:** The code contained three browser pop-ups: "Please select a Product first.", the date error, and "Please select a Product first to view its history." They never appeared in practice, because the button was disabled and the History buttons show only after a product is chosen, but they were still there.
- **After:** All three are gone. A missing product and a wrong date are shown inline (the date error already was); the History buttons simply do nothing without a product.
- **Safety check done:** `alert(` no longer appears in the file, and the test saw 0 browser alerts.

### 5. GSM is checked before it travels to the form

- **Field:** GSM
- **Before:** Any digits were accepted, including `05` or `001`. In a repeat order the **main form locks the GSM** once it has a value, so the form then showed "GSM must be at least 2 digits" on a locked box and the user could not fix it without starting again.
- **After:** On leaving the box, or on Proceed, the popup shows **"GSM must be more than 0."** or **"GSM must be at least 2 digits."** under the field. The "reason for the GSM change" dialog is asked only for a GSM that can be used, and still opens for a valid change.
  - Example: product GSM 300, type `05`, click out: red message, no reason dialog. Type `150`: the reason dialog opens as before.
- **Safety check done:** Same rule as the form (below 10 is refused). The reason dialog was checked to still open for `150` (my first check for it was wrong, not the code; the original code behaves the same).

### 6. Total Quantity must be more than 0

- **Field:** Total Quantity
- **Before:** `0` was accepted and sent on to the form.
- **After:** On leaving the box, or on Proceed, **"Total Quantity must be more than 0."** appears under the field. The box may still be left empty (the form asks for it).
- **Proceed with problems:** the popup stays open and focus moves to the first problem (GSM, then Quantity). Once the values are right the errors clear and Proceed opens the Create Order form (checked end to end).

### Checked, left as it is

- **The dropdown is now a third copy:** the Order Received form, this popup and `CustomInkAndChemical.jsx` each have their own copy of the search dropdown. The first two now behave the same. Sharing one component would be the tidier fix, but the copies differ (the form's has an "Add new" item, this one has tooltips), so it was not done here. `CustomInkAndChemical.jsx` is **not** changed.
- **Date window:** like the form, the popup allows the last 5 days and has this fixed in the code, while the server allows 6 and reads the setting `orders.max_days_back`.
- **Old unused variables** that the editor flags in this file (`masterCache`, `repeatJobCards`, `isClientDisabled`, `isGsmDisabled`, `autoFetchMsg` and others) were there before and were left alone.
- **The two small dialogs it opens** were read: the reason dialog already shows its error inline, and the history dialog has no toasts or alerts. No change needed.

---

## "Add New Client" popup (opened from the Client dropdown of the order form)

File: `frontend/src/shared/components/modals/CustomClientModel.jsx`. It is shared: the Order Received form, the Product master form and the Offset Die, Emboss Block and Foils Block forms open it.
Date: 2026-11-21. Changes: 5. Tested end to end in Chrome: open the Client dropdown, choose "Add New Client Name", fill the form, save, and check the order form.

### 1. Every new email was refused as "Email already exists." once one client existed

- **Field:** Email
- **Before:** The popup checked for a duplicate by asking the client list for a match on the email, with a MongoDB-style filter. The platform's list does not run that filter on the email: it returned the first client whatever the email was.
  - Example: with one client in the system, type a brand-new email such as `new.client@example.com` and click Add. The popup said **"Email already exists."** and **no client could be added.** The server itself said that email was free.
- **After:** The check asks the list to search by the typed email, then compares the emails **exactly, ignoring case**. A brand-new email passes; a real duplicate (also `PATELARYAN2707+Mehta-Pharma@gmail.com` against `patelaryan2707+mehta-pharma@gmail.com`) is still refused with the same inline message. The server still checks duplicates when the client is saved.
- **Safety check done:** Before the fix the Add button never sent a request; after it the server answered "Client created successfully". The case-insensitive duplicate was re-tested. The same broken filter is also in the **Client master form** (`ClientUpdateForm.jsx`); it was **not** changed here.

### 2. Choosing a State wiped the pincode

- **Field:** Pincode and State (India)
- **Before:** This platform makes no outside pincode calls, so a pincode lookup answers "Pincode not found — please select State and enter City manually." Choosing the State then **cleared the pincode** (and the city and district), so the user had to type the pincode again.
  - Example: type 380001, pick Gujarat: the pincode box was empty again.
- **After:** A pincode the lookup could not find **stays** when the state is chosen. A pincode that did fill the address is still cleared if the state is then changed by hand (it would no longer match). The same for the factory address.
- **Safety check done:** Measured in Chrome: after choosing the state the pincode still reads 380001, and the client saved.

### 3. No message after the client was saved

- **Before:** After Add the popup closed and the client was selected, but nothing said it had been saved. Add New Product said "Product created successfully".
- **After:** A green **"Client created successfully"** toast appears at the top, as for the product. No page that opens this popup showed its own message, so it is not shown twice (checked).

### 4. With India selected, the State list was empty until a pincode was typed

- **Field:** State (and so City)
- **Before:** The popup opens with Country = India, but clicking **State** showed an **empty list** ("Select State" and "No results found"). The City box stayed locked because no state could be chosen. The list only filled after a six-digit pincode had been typed.
  - **Not caused by the order-form changes:** the same test on the original code (before this branch) gave the identical empty list. The server had already sent India's 36 states.
  - **Cause:** when the popup opens it resets the form, and the reset **emptied the state list**. The list is fetched again only when the country changes, but the reset puts the country back to India, which it already was, so nothing fetched it again.
- **After:** The reset no longer empties the states: they depend only on the country. Clicking State shows India's **36 states** at once; choosing one unlocks City, where the city can be typed. Closing and opening the popup again keeps the list and starts the form clean. The cities are still cleared on reset.
- **Safety check done:** Real Chrome: 36 states on first open and again after closing and reopening; Gujarat chosen, City then accepts typing; switching the country to the United States (which has no states on this platform: "No results found") and back to India reloads all 36.
- **Note:** the pincode flow is unchanged (a pincode the lookup cannot find keeps the pincode and lets the user pick the state, see change 2).

### 5. Required errors only when Add is pressed, not from tabbing through

- **Fields:** Email, Pincode (office and factory), and City, Dist and Pincode after a State is chosen
- **Before:** Every other empty field stayed quiet until **Add** was pressed, but three things turned red on their own.
  - **Email:** tab through the empty popup and, the moment focus left the Email box, **"Email is required."** appeared under it.
  - **Pincode:** leaving the empty Pincode box showed **"Office Pincode is required."**
  - **Choosing a State:** City, Dist and Pincode (just emptied by the reset) all showed "… is required." at once.
  - Example: open Add New Client, press Tab a few times without typing anything: Email goes red while the other fields stay calm.
- **After:** Tabbing through, or choosing a State, shows nothing. **Add** shows every required message together (11 on an empty form, Email and Pincode included), as it did. What is wrong **after typing** is still said as you leave the box: `not-an-email` gives "Enter a valid email address…", pincode `123` gives "Pincode must be exactly 6 digits." A "required" message already shown after Add **stays** on a field that is still empty and goes once it is filled; choosing the State clears the State message and leaves City, Dist and Pincode red until filled.
- **Why:** Owner asked for the popup to behave like the other fields.
- **Safety check done:** Real Chrome: tab through the whole empty popup (0 red), Add (11 red), wrong email and wrong pincode flagged, State chosen after Add (State clears, City, Dist and Pincode stay red), and then the full create flow again (client created, toast at the top, client selected). Also the duplicate-email check still runs when Add is pressed.

### 6. A real pincode now fills State and City (backend change)

- **Fields:** Pincode, State, City (office and factory)
- **Before:** Every pincode, even a real one like 380001, showed **"Pincode not found — please select State and enter City manually."** The backend route `GET /compat/admin/location/pincode/:pincode` was a stub that always answered "not found" (the platform makes no outside calls), so State and City always had to be entered by hand.
- **After:** The backend asks the public India Post service (`api.postalpincode.in`) and answers State, District and the post-office areas. Typing `380001` selects **Gujarat**, sets Dist **Ahmedabad** and offers the areas (Ahmedabad, Dariapur (Ahmedabad), …) in City. The answer is kept 24 hours, the call has a 3-second limit, and only the 6-digit pincode is sent out. A pincode that does not exist (`999999`) still shows the "not found" message; if the service is down, the form says "Pincode service temporarily unreachable…" and falls back to manual entry as before.
- **Why:** Owner reported the message for real pincodes. Same behaviour as the old app.
- **Safety check done:** Handler called directly: 380001 found (Gujarat / Ahmedabad / areas), 999999 not found, `abc` rejected, second call served from the cache. Files: `backend/src/compat/admin/compat-other.controller.ts` only; the form needed no change.

### Checked, works as it should

- **Add New Product** from the Product dropdown, by keyboard: created, "Product created successfully" at the top, the order form selected it and filled the client, category and GSM, and focus went back to the Product dropdown.
- **Add New Client:** after saving, the new client is selected on the order form and focus returns to the Client dropdown.
- **Inside the popups, dropdowns:** the list no longer starts with a placeholder row (see "All forms (shared)" change 4), so one arrow key from the search box reaches the first real option; the mouse always worked.
- **State list:** the State dropdown lists India's 36 states and territories, but in this popup it fills once a pincode has been typed (manual mode). That is how it was designed and was left.

---

## Client master form (Create Client)

### 1. The server's own Client ID was refused: "Format must be PARCXXXX"

- **Field:** Client ID (read-only, filled by the server)
- **Before:** The form asked the server for the next ID and showed it (a new company gets `CLI0001`; Parth Offset's tenant can set `PARC{####}`), but the check on **Create Client** accepted only `PARC` + 4 digits. With `CLI0001` filled in, the field turned red with "Format must be PARCXXXX (e.g. PARC0001)." and no client could be created. The placeholder also promised `PARC0001`.
- **After:** The ID is not checked against a fixed prefix; it follows the same rule as the Add New Client popup (letters, numbers and `- . _ / & @ # ( )`, up to 30 characters). Placeholder is "Auto-generated". The server still decides the real code and refuses a duplicate.
- **Why:** The prefix is a per-company setting in the backend (`code_pattern.client`), so the form must not hard-code one.
- **Safety check done:** Only the Client form's own check changed; the backend already accepts any valid code.

---

## Sales Order Booking (SOB) form and its popups

Tested in real Chrome on a throwaway server; every number below was seen on screen. Order-form checks that already hold here through the shared dropdowns: Tab leaves an open list, blue focus border, no hover hints, required messages only after **Update** (not from tabbing), the success toast at the top.

### 1. Size accepted `0` and `99999999`

- **Field:** Size in mm (L x B x H)
- **Before:** Only "Size is required." was checked. `0 x 60 x 70` and `99999999 x 60 x 70` were saved (the server answered 200).
- **After:** Each side must be more than 0 and at most 99,999 mm; the message is under the field: "Each side of the size must be more than 0." / "Each side of the size cannot be more than 99,999 mm." A stray `12.3.4` also gets the first message.
- **Why:** Owner asked for the checks of the Order Received form here too.
- **Safety check done:** Real Chrome: `0x60x70`, `100000x60x70`, `125x60x0`, `12.3.4x60x70` refused with no request sent; `125x60x70` saves.

### 2. Rate accepted `0`

- **Field:** Rate
- **Before:** `0` passed (a reason was then asked and it was saved).
- **After:** "Rate must be more than 0." under the field (owner: a rate of 0 is not valid).
- **Safety check done:** `0` and `0.0` refused; `2.5` saves as before (four decimals still kept).

### 3. Update Quantity popup (completed bookings): messages

- **Fields:** Quantity to Add / Reduce, Reason for Change
- **Before:** An empty quantity said "Please enter Quantity to Add first." with a warning symbol; `0` gave the same words. A total of 100,000,000,999 pieces was accepted.
- **After:** "Quantity to add is required." (or "reduce"), "Quantity must be more than 0.", "Total Quantity must not exceed 8 digits." (the same limit as the Order Received form). The warning symbols in front of the messages were removed (plain red text under the field).
- **Safety check done:** Real Chrome: empty, `0`, `99999999` added, each message shown and nothing sent.

### 4. Reducing more than the order has: refused on the form, not by the server

- **Field:** Quantity to Reduce
- **Before:** `5000` from an order of 1000 showed a red sum "1,000 - 5,000 = 0", but pressing **Update Quantity** wiped the message and sent the old total (1000), and the server answered with a grey "Failed / OR-1 already has 1000" message that explained nothing.
- **After:** "You can reduce by at most 999 (the order keeps at least 1)." under the field, while typing and again on Update; nothing is sent. Reducing `100` with a reason saves.
- **Safety check done:** Reduce 5000 and 1000 (of 1000) refused with no request; reduce 100 saved (PUT 200).

### 5. "Reason for Change" was pre-filled although required

- **Field:** Reason for Change
- **Before:** It started as "Client Change Request", so the reason could be sent without anyone choosing it.
- **After:** It starts on "Select reason"; **Update Quantity** shows "Reason for change is required." under the field. Choosing "Other" and leaving the box empty shows "Specify the reason." under that box only (before, the same message was shown under both).
- **Safety check done:** Empty reason refused; "Other" with and without text; a saved reduce carried "Client called".

### 6. Clicking a process name did nothing (Process Selection popups)

- **Fields:** Every process name in the side chooser (Front / Back / Both) and in Process Selection (Pantone, Gloss, Foils, Pesting, Emboss and the rest)
- **Before:** Only the small box answered a click; clicking "Pantone" did nothing.
- **After:** Clicking the name ticks / unticks its box. Where one name has a Front box and a Back box showing together, the name does not say which, so only the boxes answer.
- **Safety check done:** Clicking "Pantone" ticked it (the ink picker appeared) and clicking again cleared it; the box still works.

### 7. Wording of the ink message

- **Field:** Select Ink Chemical (Pantone)
- **Before:** "please select ink chemical" (small letters, no full stop, unlike every other message).
- **After:** "Ink Chemical is required." (form check, Process Selection **Save**, front and back).
- **Safety check done:** Pantone ticked and Save pressed: the new text appears in red under the field.

### 8. Coating, Lamination, Pesting and Binding lists (put back as they were)

- **Field:** Coating and Lamination (Process Selection), Pesting (Box), Binding
- **Before / After:** Owner 2026-11-21 asked for these lists to be fixed in the form, then asked for them back exactly as they were so the masters can drive them later. They are as they were: Coating comes from the Coating master, Lamination shows its ten standard names plus any the Lamination master adds, **+ Add New Lamination** is there again (hidden for Box, Brochure, Catch Cover and Label), and the server again keeps only names that are in the master ("add it to the … master first" for any other).
- **Kept from this round:** clicking a process name ticks its box (item 6) and "Ink Chemical is required." (item 7); these do not depend on where the lists come from.
- **Why:** Owner wants to build the masters for these later and keep this part untouched until then.
- **Safety check done:** the form and the server file match their state before the fixed-list change; see the build result.

---

## Art Work form

Tested in real Chrome on a throwaway server. Held already through the shared parts: no premature errors from tabbing, Update disabled until something changes, required messages in red under the field after **Update**, no hover hints on dropdowns. Left as it is on purpose: the hints on icon buttons (Send artwork link, View viewer emails, zoom, the reason a reminder is disabled, the status dot in the list), and the rule that "Mark As Final Revision" is mandatory when Send For Approval is "No" (the workflow).

### 1. Client Artwork Number accepted anything

- **Field:** Client Artwork Number
- **Before:** No rule: 60 characters, `<script>` and an emoji were all accepted and saved.
- **After:** Optional, but when typed: letters, numbers, spaces and `- . _ / & @ # ( )` only, up to 30 characters (the same rule as the Client ID). The message is red under the field after **Update**; clearing or editing the box removes it.
- **Safety check done:** 31 characters, `<script>` and `😀x` refused; 30 characters and `CA-1/2 (new)` accepted.

### 2. Send to Client showed its problems in two rounds

- **Field:** Google Drive Link (File or Folder), beside Designer Name and Email
- **Before:** With the designer missing and the link empty, **Send to Client** said only "Designer Name is required."; once the designer was chosen, "Link is required." appeared on the next press. A link such as `hello` or `javascript:alert(1)` passed the form and was refused later.
- **After:** Designer, Email and the link are checked together: "Link is required." for an empty one and "Enter a Google Drive file or folder link (https://drive.google.com/...)." for one that is not a Drive, Docs, Sheets or Slides link (the same pattern the server accepts). Both Send buttons do the same.
- **Safety check done:** Nothing filled, `hello` and `javascript:alert(1)`: each shows the link message beside the designer one, nothing is sent; a `https://drive.google.com/file/d/…` link shows no link message.

### 3. Hover hints on a field and on table cells

- **Fields:** P.O. NO (the box) and the client's notes cell in the viewers table
- **Before:** Resting the mouse on them showed a tooltip / browser hint repeating their text.
- **After:** No hint. The long value is still cut with "…".
- **Safety check done:** Hovering the P.O. NO box shows no tooltip.

### 4. Client's signature accepted anything (client approval page)

- **Field:** Authorized Signature (Type Name), on the page the client opens from the emailed link
- **Before:** Only emoji were refused: `a`, `12345`, `<b>x</b>` and a 150-character text were all taken as the client's name and stamped on the approved design.
- **After:** A name: letters, spaces and `. ' -` (accented letters and the curly apostrophe allowed), 2 to 60 characters. The message is red under the box and the decision button stays grey until it is a name: "Enter your full name (letters only)." / "Maximum 60 characters allowed."
- **Safety check done:** `a`, `12345`, `<b>x</b>` and 61 characters refused; `José Núñez`, `Mary-Anne O’Neil Jr.` and `John Doe` accepted; approving with a valid name saved (POST 200).

### 5. "Ask for changes" and "Reject" went through with no words (client approval page)

- **Field:** Revision Notes
- **Before:** The client could pick "Ask for changes", type nothing and press **Send my changes**: "Feedback submitted successfully", and the designer received a correction request with nothing in it. Rejecting without a reason did the same.
- **After:** Both need notes: "Say what needs to change." / "Say why you reject the design." in red under the notes box; the button is grey until something is typed. Approving still needs no notes.
- **Safety check done:** Both refused with no request sent; typing a note enables the button; the existing client-approval spec passes.

### 6. Curly quotes, dashes and "..." were refused as "Emojis are not allowed." (client approval page)

- **Fields:** Signature and Revision Notes
- **Before:** The emoji check covered the whole punctuation block (U+2000 to U+3300), so a phone's automatic "don’t", “quotes”, – and … were refused (a client typing "O’Neil" could not sign).
- **After:** Only emoji and pictograms (and © ®) are refused.
- **Note, not changed:** the same pattern is in 18 other files (Master and other popups); they refuse those characters too. Say if they should be changed the same way.

### 7. Artwork image: any file was uploaded, and the refusals were toasts

- **Field:** Artwork Image (Mark As Final Revision)
- **Before:** The file picker said "image" but a text file (`notes.txt`) was uploaded to the server (200) as the artwork image; a file over 2 MB was refused with a toast, not under the field; after a good upload "Artwork Image is required." stayed on screen.
- **After:** Only JPG, PNG, WebP or GIF: "Choose an image file (JPG, PNG, WebP or GIF)."; over 2 MB: "Image size must be less than 2MB." Both in red under the field, nothing uploaded; a good upload clears the message. A real upload failure from the server is still a toast.
- **Safety check done:** `.txt`, fake and 13 MB files in Chrome (the text file was uploaded before this change; the refusal itself is read from the code and the build, then covered by the type and size checks, not re-run after the last edit).

### Checked, works as it should

- **List:** status tabs, row actions (view, edit, cancel as icons), the status-dot hint kept.
- **Cancel Approval popup:** "Please select a cancellation reason." and, for "Other", "Please enter the reason for 'Other'." under the field; Tab from the Other box (inside the list) now moves on instead of dropping focus (see shared change 7).

---

## Order Received: the same look as Sales Order Booking and Art Work (2026-11-22)

Owner asked for Order Received to look and read like the other pages (screenshots of the Create, Update, View and list pages were the reference). The server, the checks and the messages are unchanged: only where things sit and what they are called.

### 1. The list

- **Before:** Pending, Complete, Dispatched, Cancelled and All tabs; columns Order No, PO No, Date, Client, Product, Category, Quantity, Job Type, Due, Order Status; View opened the order's own page; a "Repeat an order" button beside Create.
- **After:** the Sales Order Booking / Art Work list: search, All Categories, All Paper Types, **Pending | Completed** (Completed also holds the dispatched orders, shown as "Dispatched"), Create. Columns in this order: Order No, Date, Client, Product, PO, Category, Qty, Job Type, Or Status. Each row's actions: View (the form, read-only, in a popup titled "View Details"), Edit (while pending) and Cancel. Create asks "New Job or Repeat Job" in a popup, as before the redesign.
- **Why:** one list look for every order page.
- **Safety check done:** Real Chrome: Pending and Completed show their own order each, the columns read as above. Cancelled orders are in neither tab (they were under Cancelled).

### 2. The form: one grid, the same names and order as the screenshots

- **Before:** four headed groups ("Customer and PO", "Product", "Quantity and delivery", "Notes") with the labels Order date, Product, Client, PO number, PO date, Received by, Category, Paper type, GSM, Artwork number, Quantity (pieces), In batches?, Deliver to, Extra notes, and a Delivery date line under ETC and a hint under Artwork number.
- **After:** one grid in this order and with these names: Date, Products, Client Name, P.O. NO, P.O. Date, Order Mode, Category, Total Quantity, Is batch required?, Paper Type, Gsm, ArtWork Number, Delivery At, Extra Notes, ETC (Estimated Time of Completion), Comment; when editing or viewing, then Order Status, Created Date & Time, Created By. The two extra lines under the fields are gone. ETC is shown to everyone; only the Super Admin can change it (as the server already decides).
- **Why:** the same field names and order as the other pages.
- **Tab order** follows the new grid, so item 6 above now reads: Client Name → P.O. NO, Products → Client Name (Shift+Tab → Date).
- **Safety check done (re-run 2026-11-22, real Chrome):** quantity 0 shows "Total Quantity must be more than 0."; the required messages are under their fields in red with no toast; Tab / Shift+Tab out of an open dropdown go to the neighbouring field; a focused dropdown has the blue border; a saved order shows "Created successfully" at the top.

### 3. Order Status back on the Update and View form

- **Before:** the Update and View form had no Order Status (it was taken out on 2026-11-11), so an order could only be completed from its own page.
- **After:** a Pending / Complete dropdown, as before 2026-11-11; it is locked in View and once the order is complete. The Active / Inactive box stays out. Choosing Complete and saving makes the Sales Order Booking, as the server does for the order's page.

### 4. Buttons

- **Before:** a bar fixed at the bottom with "Save", an unsaved-changes note, a list of problems after a refused Save, Ctrl+S, and "Discard changes?" when leaving with edits.
- **After:** **Create Order** / **Update Order** and **Cancel** under the form, as on Sales Order Booking and Art Work. A refused press shows the messages under the fields. Not kept: the problems list in the bar, Ctrl+S and the "Discard changes?" question.
- **Not changed:** after a saved change the page still goes to the order's own page (it opens from the flow links too); Cancel goes to the list.
- **Specs:** `order-doc.spec.js` and `form-bar.spec.js` now check these screens.

---

## Job Sheet Preparation form and Gang Jobs (2026-11-22)

Files: `modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx`, `SheetChecks.jsx`, `JobSheetPreparation.jsx` (list), `modules/production/pages/GangJobs/GangJobs.jsx`, `GangJobDoc.jsx`, `Admin/components/ArtworkSelectionModal.jsx`. Changes: 9 (and the Art Work designer list, below).

### 1. Update with an empty Job Card No did nothing and said nothing

- **Field:** Job Card No.
- **Before:** Clear the box and press Update: nothing was saved and no message showed (Create showed "Job Card No is required"). A 400 ms duplicate check, started by the typing, ran after the press and wiped the message. Example: clear "JC-1001", press Update at once: no message.
- **After:** "Job Card No is required." stays under the box. The timer only removes its own "already exists" message, is stopped when Update is pressed, and is stopped when the form closes.
- **Safety check done:** Real Chrome: empty and spaces-only show the message and send nothing.

### 2. Technical Checks accepted any number and the refusal was never shown

- **Field:** Pieces In One Pack; Separated Width, Separated Length, From One Printed Sheet (ganged sheets).
- **Before:** 0, -3, 1.5, 1e5 and 99999999 went to the server, which refused with a clear reason ("Row 1: the separated sheet's width is a size in inches, more than 0 and at most 200") and the page showed nothing: no toast, no red text. The boxes also took `e`, `+` and `-`.
- **After:** the server's own rules are checked first and said in red under the box: Pieces a whole number, more than 0, at most 1,000,000,000; Width and Length more than 0 and at most 200 inches; Sheets from one printed sheet a whole number from 1 to 100; the three separated boxes all given or all empty ("Give all three, or leave all three empty."). The message goes when that row is changed. `e`, `+`, `-` are not accepted (and `.` only in the two sizes).
- **Safety check done:** Real Chrome with 0, -3, 1.5, 99999999, 1e5 and a part-filled row: each said under its box, nothing sent; 250 / 5.5 / 7.25 / 3 saved (PUT 200). `job-sheet-checks.spec.js` now expects the message under the boxes.

### 3. Job Card No took anything

- **Before:** spaces only, `JC#@!` and an emoji were saved.
- **After:** letters, numbers, spaces and `- . _ / & @ # ( )`, at most 20 (the Client Artwork Number rule). Spaces only counts as empty. "Job Card No can have only letters, numbers, spaces and - . _ / & @ # ( )."

### 4. One wording for "required"

- **Before:** "Front PDF Is Required", "UPS is Required", "Pro.Qty is Required", "Pro.Qty cannot be 0", "Choose the paper from the list", "At least one Artwork is required", "Job Sheet Quantity comes from the rows: enter each row's UPS and production".
- **After:** "Front PDF is required.", "Back PDF is required.", "UPS is required.", "Production Quantity is required.", "Production Quantity must be more than 0.", "Paper is required.", "Artwork is required.", "Job Sheet Quantity is required: fill UPS and Production Quantity in each row." Every message ends with a full stop. The spec for the Front PDF message is updated.

### 5. Pasted text was changed silently

- **Before:** Pasting "1.5" into UPS or Production Quantity gave 15, "-5" gave 5.
- **After:** a value with anything but digits is not taken (the box keeps what it had).

### 6. Hover hints removed (icon-button hints kept)

- Job Sheet list: the Complete and Job Card buttons (the button words already say "Approval Pending"); the form: Job Sheet Quantity, the front and back image boxes, the Pend/Exceed header; Gang Jobs list: Client and Products cells; the artwork popup: the name and client cells. The zoom buttons of the printed sheet view and the Previous / Next page icons keep theirs.

### 7. Messages that were toasts are under the field

- "Please correct production quantity limit errors before saving." is gone (each row already says "Max limit is N ..." under its box).
- Choosing Complete with artworks not approved: "Cannot mark Complete: all artworks must be approved." under Job Sheet Status, no toast.
- Artwork popup, Confirm with nothing chosen: "Select at least one artwork batch." beside the buttons, no toast.
- Gang Job Send back and Cancel: a refusal from the server shows inside the dialog with the typed reason kept (it was a toast behind the dialog).
- **Safety check done:** Real Chrome: Cancel with 2 characters says "Reason must be at least 3 characters", with a reason the Gang Job is cancelled and the dialog closes.

### 8. A save check that could let a bad UPS through

- **Before:** the UPS length check showed a toast and returned `false`, which the save code read as "no errors".
- **After:** it is a normal message under the UPS box ("UPS can have at most 5 digits.").

### 9. A wrong paper could be saved

- **Before:** changing Category kept the old paper; a paper of another Paper Type showed a red note but saved.
- **After:** changing Category clears the paper (and its size); a paper whose type is not among the sheet's Paper Types is refused: "The chosen paper is X, not the Paper Type: choose the paper again."

### 10. Wording

- "Pro.Qty" is "Production Quantity" in the messages. "✓ Ready to Sent" is kept as it is (owner 2026-11-22).

### 11. The Paper dropdown said "No results found" when no paper matched

- **Before:** the Paper box lists only the papers of the Paper Master that match the sheet (Quality equal to the first Paper Type, GSM equal to the first Artwork's, a size, Active). When none matched, the closed box said why ("No Art Card 300 GSM paper with a size in the paper master") but the opened list just said "No results found": it looked empty for no reason.
- **After:** the opened list says the same, and what to check: "... add it, or check its Quality, GSM, size and that it is Active". Before a Paper Type and an Artwork are chosen it says "Choose the Paper Type and an ArtWork first".
- **Safety check done:** real Chrome: with a matching paper the list shows it; with the paper's GSM changed the new message shows; paper-picker and job-sheet-checks specs.

### Checked, no change needed

- Tab leaves every dropdown; PDF upload type error ("Only a PDF can be uploaded") shows; the Complete-without-PDF dialog asks a reason of at least 5 characters and says so inside the dialog; the Gang Job Cancel dialog (reason of at least 3).
- Not run: the Gang Job approval path, because its checks need the PDFs read (Ghostscript is not installed on this Mac); `gang-jobs.spec.js`, `job-sheet-ink.spec.js` (49, 79) and `job-sheet-quantity.spec.js` (101) fail for that reason only.

---

## Art Work: the Designer list

- **Before:** the Designer dropdown on Art Work was empty for a user whose role is named "Designer".
- **Cause (not a bug in the page):** the list is the users whose role holds the **Art Work Update** right, not users whose role is named Designer (owner decision 2026-10-31). A role named Designer with only Art Work Read gives no designer; with Update it does (checked: both cases, in the Users picker the server answers).
- **After:** an empty list now says "No designer yet: give a role the Art Work Update right, then assign it to a user." in all four Designer dropdowns. The rule itself is unchanged.

---

## Process Approval: Foils form and list (2026-11-22)

Files: `modules/process_approval/pages/FoilsUpdateForm.jsx`, `Foils.jsx`, `modules/process_approval/components/StepReceived.jsx`, `shared/components/modals/CustomVendorModel.jsx`. Changes: 12. The Designer list was checked and left as it is (owner 2026-11-22).

### 1. Creating a Foils draft from the Pending tab was always refused

- **Before:** pick a pending Job Card, a Vendor, a Designer and the UPS, press Create: the server answered "A foils step has foils on the front, the back or both" and nothing was made. The form sent the foils sides as empty text, which the server read as "no foils on either side".
- **After:** the form sends the record's own Yes / No for Front and Back (and leaves them out when unknown). "Draft Foils entry created successfully" and the draft shows under Draft.
- **Safety check done:** real Chrome, from Pending to Draft; the Update form of that draft opens.

### 2. Date accepted 31/02/2026

- **Before:** typed 31/02/2026, no message, sent as `2026-02-31`. A date after today typed by hand was accepted too (only the picker had a limit).
- **After:** "Enter a real date, for example 28/02/2026." or "Date cannot be in the future." under the box when Create is pressed; the message goes when the date is changed. An empty date is still allowed.

### 3. Foils Image took any file

- **Before:** a `.txt` file was accepted and uploaded; a file over 2 MB was refused with a toast ("File too large"), an upload failure with a toast.
- **After:** only JPG, PNG, WebP or GIF; the refusals ("Foils Image must be a JPG, PNG, WebP or GIF picture.", "Image size must be less than 2MB.", the upload failure) are red text under the field, no toast, nothing uploaded for a refused file.

### 4. Google Drive link accepted text before the link

- **Before:** "foo https://drive.google.com/x" was accepted.
- **After:** the whole text must be one drive.google.com link: "Enter a valid Google Drive link." ("Google Drive link is required." when empty).

### 5. One wording for "required"

- "At least one Job Card No must be selected." is "Job Card No is required."; "Designer Name must be selected." and "Vendor Name must be selected." are "... is required." (as the same fields on Create); "Select at least one recipient (Vendor or Any Other(CC))." is "Recipient is required: choose Vendor or Any Other(CC)."; "Email address is required when Any Other(CC) is selected." is "Email address is required."

### 6. Checks that blocked Create or Update with no message

- The rules for Status (the box is not on the form), "At least one Foil", and "UPS Foils Front/Back" (boxes that are not on the form) are removed: they could stop a save and show nothing. The two checks on a record's own Art Work and Product are now said under Job Card No.

### 7. Hover hint

- The image thumbnail's "Click to preview" is removed (the Zoom buttons of the preview keep theirs).

### 8. Tabbing through the CC email box

- **Before:** Tab through an empty "Any Other(CC)" email box showed "Email address is required ...".
- **After:** nothing on Tab; a wrong address ("Invalid email address.") still shows on leaving, and the Send press says "Email address is required."

### 9. Pending Job Cards that could not load showed an empty list

- **Before:** the list was read with a plain fetch: a session that ran out, or a server refusal, showed "No pending Job Cards available".
- **After:** it goes through the API client (a session is renewed) and a failure says "Could not load the pending Job Cards: <reason>".

### 10. Take Back reason (all process pages: Plate, Coating Plate, Foils, Emboss, Die)

- "Why take it back?" under 5 characters showed only a greyed-out Take Back; it now says "At least 5 characters." in red.

### 11. Add New Vendor popup and the Foils list

- Vendor Name: the emoji check refused curly apostrophes, dashes and ellipses ("Vendor’s"); only pictures are refused now (as the other forms).
- The Foils list's Create, Edit and Delete showed to everyone (`|| true`); they follow the user's rights now (Super Admin, or foils_create / foils_update / foils_delete). The server already checked them.
- An unused function (`handleAddVendor`, which called a missing `setVendors`) is removed.

### 12. Vendor Name dropdown looked and behaved unlike the others

- **Before:** the Foils Vendor Name box was its own menu: a grey 1 px border on a transparent box, no blue focus ring the way the other dropdowns have, its own Tab handling.
- **After:** the shared dropdown (the same as Designer Name and every other form): same box and radius, the blue border and ring on focus and when open, Tab and Shift+Tab move to the next and previous field from an open list, search by typing, "Add New Vendor" at the top (opens the same popup), a vendor already on the record stays shown even if the list no longer holds it, red when required and empty. The email under each vendor name in the list is not shown any more (the Vendor Email is in the Send section).
- **Safety check done:** real Chrome: border, radius and focus ring read the same as the Designer box (8 px, blue 1 px ring), Tab goes to Designer Name, Shift+Tab to Job Card No, choosing a vendor and the required message work, Add New Vendor opens its popup; process-types, process-inks specs.

### Checked, no change needed

- The Designer list (a user with the Art Work Update right shows), the UPS box (one digit 1 to 9), Tab out of every dropdown, the empty-submit messages (inline, no toast), specs: process-types, process-inks, job-sheet-checks, gang-jobs, artwork-prepress, form-bar.
- Same `|| true` was in Emboss (done below) and may be in the other Process Approval lists: to be done with those pages.

---

## Process Approval: Emboss form and list (2026-11-22)

Files: `modules/process_approval/pages/EmbossUpdateForm.jsx`, `Emboss.jsx`; backend (the Emboss Type): `db/schema/process-steps.ts`, `modules/process-steps/domain/process-step-rules.ts`, `compat/orders/process-steps/step-shapes.ts`. Changes: 11. The Foils fixes of the same day (items 2 to 9 of that section) are applied here too.

### 1. The Emboss Type was never saved, and a draft could not be updated

- **Before:** Emboss Type is required on the form (Brand Name, Brail, Picture), but the server kept only the description and the mode of an Emboss step, so the choice was thrown away: the saved record always came back with no type. On Update the form then asked for it again, and read the saved (empty) list instead of the row's own choice: whatever was chosen, Update did nothing and said nothing. Example: create a draft with Brand Name, open it with Edit, change the vendor, press Update: no request, no message.
- **After:** the server keeps the chosen kinds with the Emboss step (optional: a step without any is as before). The Emboss Type of each row is kept on Create and Update and shown again on Edit; Update checks each row's own choice, as Create does. The server refuses a word that is not Brand Name, Brail or Picture.
- **Why:** a required field has to be kept, and a save that does nothing is worse than a refusal.
- **Safety check done:** real Chrome: create with Brand Name and Picture on two rows, both are on the records; Edit shows them; Update with another vendor saves (PUT 200, "Updated successfully"). Backend tests (process-steps, compat-orders, order-flow-lists: 45) pass. Emboss steps saved before this have no type: the form asks for it once on their next Update.

### 2. Update sent the vendor and the designer by name

- **Before:** the Update sent `vendorName` and `designerName` as the person's name; the server reads an id there (a vendor name was refused as "Vendor not found", a designer name was ignored and the old designer kept).
- **After:** both go by id (as Create does).

### 3. Emboss Type chooser

- **Before:** a menu of its own for each row, with its own keyboard handling (Tab went to a box that is not on the page).
- **After:** the shared multi-select (the one Art Work uses): chips, blue focus, Tab and Shift+Tab, Escape.

### 4. Vendor Name dropdown

- Replaced by the shared dropdown (as Foils item 12): the same box, radius and blue focus ring as Designer Name, search, "Add New Vendor", Tab and Shift+Tab.

### 5. Date (Create)

- 31/02/2026 and a date after today were accepted. Now "Enter a real date, for example 28/02/2026." or "Date cannot be in the future." under the box.

### 6. Emboss Image, Google Drive link, wording

- The image: only JPG, PNG, WebP or GIF; refusals (type, over 2 MB, upload failure) are red text under the field, not toasts.
- The link must be one whole drive.google.com link ("Enter a valid Google Drive link."); "Google Drive link is required.".
- "Job Card No is required.", "Designer Name is required.", "Vendor Name is required.", "Recipient is required: choose Vendor or Any Other(CC).", "Email address is required.".

### 7. Silent and hidden checks

- "Status is required." (the box is not on the form) is removed; the record's own "Art Work ID is required." check is said under Job Card No; the image thumbnail's hover hint is removed.

### 8. Tabbing through the CC email box

- Nothing is said on Tab through an empty box (a wrong address still says "Invalid email address."; the Send press says "Email address is required.").

### 9. Pending Job Cards that could not load

- Through the API client now; a failure says "Could not load the pending Job Cards: <reason>" instead of an empty list.

### 10. The list's rights

- Create, Edit and Delete showed to everyone (`|| true`); they follow the user's rights now (Super Admin, or emboss_create / emboss_update / emboss_delete).

### 11. Cleanup

- The old vendor menu's state, the unused add-vendor function and the old Emboss Type handlers are removed.

### Checked, no change needed

- The create-from-Pending payload (it did not send empty values the server reads as "off", unlike Foils), Send Emboss to Vendor with a valid image, link and recipient ("Plate sent to vendor successfully."), the Take Back message (shared, Foils item 10).
- Specs: process-types, process-inks, gang-jobs, job-sheet-checks.

---

## Process Approval: Die Drawing form (2026-11-22)

File: `modules/process_approval/pages/DieDrawingUpdateForm.jsx`. Changes: 9. The list had no problems (its Create, Edit and Delete already follow the user's rights).

### 1. Send Die Drawing to Vendor was always refused for a Google Drive link

- **Before:** with a normal Drive link ("https://drive.google.com/file/d/.../view") the server answered "A die drawing file is a CDR (.cdr) or PDF (.pdf): give the file's name with its Google Drive link", shown only as a toast, and the form had no box for a file name: a die drawing could not be sent.
- **After:** a **File Name (.cdr / .pdf)** box under the link (required for a Drive link, sent with it): "File Name is required." and "File Name must end in .cdr or .pdf."; a link that itself ends in .cdr or .pdf needs none. It is cleared after a send, like the link.
- **Safety check done:** real Chrome: with the link and "die-1001.cdr", the send goes through ("Die Plate sent to vendor successfully."); the three refusals show under their boxes.

### 2. The Designer chosen on Update was not saved

- **Before:** the form sent `designer`; the server reads `designerName`: the record always came back with no designer, and the Designer box was empty again on the next open.
- **After:** the designer goes as `designerName` (an id): saved, and shown when the record is opened again.

### 3. Vendor Name dropdown

- Replaced by the shared dropdown (as Foils item 12): the same box and blue focus ring as Designer, search, "Add New Vendor", Tab and Shift+Tab. The Enter key in its old search box did not clear a red "required" message.

### 4. Die Drawing Status

- **Before:** a Pending / Complete choice that Update never kept (the server sets it when the designer approves).
- **After:** shown only (read-only).

### 5. Wording

- "Designer must be selected." is "Designer is required."; "Vendor Name must be selected." is "Vendor Name is required."; "Select at least one recipient ..." is "Recipient is required: choose Vendor or Any Other(CC)."; "Email address is required when Any Other(CC) is selected." is "Email address is required."; "Google Drive file link is required." is "Google Drive link is required."

### 6. Google Drive link

- The whole text must be one drive.google.com link ("Enter a valid Google Drive link."); text before the link was accepted.

### 7. Tabbing through the CC email box

- Nothing is said on Tab through an empty box; a wrong address still says "Invalid email address.".

### 8. Reference Die Drawing ID (Repeat)

- A curly apostrophe, a dash or an ellipsis was silently removed as it was typed (the old wide emoji range); only pictures are removed now. At most 100 characters (the server's limit).

### 9. Cleanup

- The old vendor menu's state, the unused add-vendor function, a leftover `console.log` and the unused `plateFile` state are removed.

### Found, not changed (owner to decide)

- The **Approval / Correction Details** section (Correction Required, revision rows, Mark as Final Revision, Received Approval Date and Received By) never shows: its switch (`sendForApproval`) is never turned on and the server does not return it. The server keeps the revisions, but this form can neither show nor edit them, and does not keep Mark as Final Revision, Received Date or Received By.
- Create is not reachable (the form cannot pick a Job Card); die drawings are made from the Job Sheet.
- Not run: the designer's Approve / Need Corrections / Reject (they need the vendor's reply).
- The Printing Plate and Coating Plate pages will have the same file-name need for a Drive link (the server's CDR / PDF rule).

---

## Process Approval: Printing Plate form and list (2026-11-22)

Files: `modules/process_approval/pages/PrintingPlateUpdateForm.jsx`, `PrintingPlate.jsx`. Changes: 10.

### 1. The machine was never saved

- **Before:** the form kept and sent the machine's name; the server reads an id there and, finding no machine of that name, left it empty. Choose a machine, press Update: "Updated successfully", and the machine was empty when the record was opened again (so was the plate size, which comes from the machine).
- **After:** the machine goes by id (the form still shows its name). It is saved, and shown when the record is opened again.
- **Safety check done:** real Chrome: vendor and machine chosen, Update, reopened: both there; the plate size shows 20 x 30 from the machine.

### 2. Send Printing Plate to Vendor was refused for a Google Drive link

- Same as Die Drawing item 1: the server needs a file name with a Drive link (a plate is a CDR or PDF). A **File Name (.cdr / .pdf)** box under the link ("File Name is required.", "File Name must end in .cdr or .pdf."), sent with the plate; with "plate-1001.cdr" the send goes through ("Printing Plate sent to vendor successfully.").

### 3. The designer of an extra plate was lost

- A new extra plate entry carried the designer's name, which the server does not read: every extra plate was saved with no designer. The entry now carries the designer's id too.

### 4. Vendor Name dropdown

- The shared dropdown (as Foils item 12), the same box and blue focus ring as the machine box, search, "Add New Vendor", Tab and Shift+Tab.

### 5. Entry Date of an extra plate

- A day that does not exist (31/02/2026) or a half-typed date passed the form and the server refused it in a toast. Now "Enter a real date, for example 28/02/2026." under the box; a later date says "Date cannot be in the future."

### 6. Google Drive link and wording

- The whole text must be one drive.google.com link ("Enter a valid Google Drive link."), "Google Drive link is required."; "Vendor Name must be selected." is "Vendor Name is required."; "Select at least one recipient ..." is "Recipient is required: choose Vendor or Any Other(CC)."; "Email address is required when Any Other(CC) is selected." is "Email address is required."; "At least one color (Front or Back) must be selected." is "Extra plate color is required."

### 7. Tabbing through the CC email box

- Nothing is said on Tab through an empty box; a wrong address still says "Invalid email address.".

### 8. Hover hint on the list

- The "Sent 1, Sent 2" badges had a hover hint ("Plate sent to vendor N time(s)"); removed (the badges say it).

### 9. A crash on a new record

- A reference to a name that did not exist (`plate._id`) would have crashed the page on Create; fixed (Create is not offered from the list).

### 10. Cleanup

- The old vendor menu's state, the unused add-vendor function and the unused "Add New Ink and Chemical" popup (it could never open and called a missing function) are removed.

### Found, not changed

- Not run here: the extra plate entry itself (colours, quantities, reasons, Entry Designer) and the colour code and plate count boxes, because the test job sheet carried no print colours; the Designer Name field and its check are commented out in the code.
- The server keeps the plate counts as 0 to 99 ("The front plates is a whole number from 0 to 99") while the form checks up to 9 digits; the counts are calculated and read-only.
- Coating Plate will have the same file-name need for a Drive link.

---

## Process Approval: Coating Plate form and list (2026-11-22)

Files: `modules/process_approval/pages/CoatingPlateUpdateForm.jsx`, `CoatingPlate.jsx`. Changes: 11. Printing Plate (same day) is its closest sibling: items 1 to 4 and 7 to 10 there apply here too.

### 1. The machine and the designer were never saved

- **Before:** the form sent both by name; the server reads an id for each: the machine was left empty and the designer ignored, whatever was chosen and whatever "Updated successfully" said. Reopened, the Machine, Plate Size and Designer were empty again.
- **After:** both go by id (the form still shows names), on Update and on Send. Saved and shown when the record is opened again.
- **Safety check done:** real Chrome: vendor, machine "Coater 1668" and designer chosen, Update, reopened: all three there.

### 2. Send Coating Plate to Vendor was refused for a Google Drive link

- A **File Name (.cdr / .pdf)** box under the link (as Die Drawing item 1 and Printing Plate item 2); "plate-1001.cdr" style names; a send with a Drive link and "coating-1001.cdr" goes through ("Plate sent to vendor successfully.").

### 3. Vendor Name dropdown

- The shared dropdown (as Foils item 12): the same box and blue focus ring as the machine box, search, "Add New Vendor", Tab and Shift+Tab.

### 4. Numbers

- **No. of Plate:** "0", "2.5" and a negative number were accepted or called "required": now "No. of Plate must be a whole number, more than 0." and "No. of Plate cannot be more than 99." (the server's limit).
- **No. of Extra Plates (Extra Plate? = Yes):** no check at all; now "No. of Extra Plates is required.", "... must be a whole number, more than 0.", "... cannot be more than 99."
- **Extra Plate Color Code:** at most 50 characters (the server's limit).

### 5. Errors that were set and never shown

- "Extra Plate Reason is required." and "Other reason is required." now show under the Reason box; "Color Code is required." under its box (a silent block before). "Please specify the other reason." is "Other reason is required.".

### 6. Tabbing through the Extra Plate Date & Time

- Leaving the box ran the whole form's checks and turned every other empty required field red; it no longer does.

### 7. Google Drive link, wording

- The whole text must be one drive.google.com link ("Enter a valid Google Drive link."); "Designer Name must be selected." and "Vendor Name must be selected." are "... is required."; "Select at least one recipient ..." is "Recipient is required: choose Vendor or Any Other(CC)."; "Email address is required when Any Other(CC) is selected." is "Email address is required."

### 8. Tabbing through the CC email box

- Nothing is said on Tab through an empty box; a wrong address still says "Invalid email address.".

### 9. Hover hint on the list

- The "Sent 1, Sent 2" badges' hover hint is removed.

### 10. A crash on a new record

- `coating._id` (not defined) would have crashed Create; fixed (Create is not offered from the list).

### 11. Cleanup

- The old vendor menu's state and the unused add-vendor function (it called a missing function) are removed.

### Found, not changed

- With several reasons ticked, the server keeps the typed "Other" text only when "Other" is the only reason: with "Wrong Gripper" and "Other" together the typed text is dropped.
- The Colour Code box is fixed at "K" (read-only); the create-only Date box can never show (create is not offered) and the server ignores it.
- Not run: saving an extra plate end to end (the test record lacked the other required fields in the last run); the earlier run saved the plate itself.

---

## All forms (shared)

### 1. Success toast shown at the top

- **Where:** `frontend/src/hooks/useCustomToast.jsx` (`showSuccess`)
- **Before:** Every toast, including success, appeared at the **bottom** of the screen.
  - Example: save an order, and "Created successfully" appeared at the bottom.
- **After:** A success toast appears at the **top**. Error, warning and info toasts stay at the bottom, as before.
- **Why:** Owner's rule: success at the top, field errors inline.
- **Note:** This is **app-wide**: every page that uses `showSuccess` is affected. No e2e spec depends on where a toast appears (checked).

### 2. Tab works inside an open dropdown (`CustomSelect`)

- **Where:** `frontend/src/shared/components/forms/CustomSelect.jsx`, with a new helper `frontend/src/utils/focusMove.js` (`focusNeighbour`)
- **Used by:** 62 files, 193 dropdowns across the app (Received by, Category, Paper type, Deliver to and many more).
- **Before:** Open a dropdown (Enter or an arrow key) and press Tab: **nothing happened**. Focus stayed on the option and the list stayed open. The only ways out were Escape or choosing an option.
  - Cause: Chakra's menu deliberately blocks the Tab key while it is open.
  - A closed dropdown was never affected: Tab always moved on.
- **After:** With a list open, **Tab** closes it and moves to the next field, and **Shift+Tab** to the previous one, like a normal form. Choosing with Enter, arrow keys and Escape work as before.
  - The helper follows the page's own order and skips what Tab skips (disabled fields, `tabindex -1`, hidden things, the list's own options), stays inside the open dialog when the dropdown is in one, and counts a group of radio buttons as one stop.
- **Why:** Owner asked for the best standard behaviour, even if it changes other forms too.
- **Safety check done:**
  - Real Chrome, keyboard only: Received by, Category and Deliver to on the Order form (Tab and Shift+Tab), choosing with Enter, Escape, and three dropdowns on the Product master form. 15 of 15 checks passed (one first read as a failure only because the list was still closing).
  - Existing browser specs, on a clean server: adjustment, order-doc, machine-master, floor-masters, number-series and all 8 MR-page specs pass.
  - One spec fails: the PO form in `create-forms.spec.js`. It fails the **same way on the untouched code** (checked on a clean copy of the last commit), so it is not caused by these changes.
  - **Not changed:** 23 files that draw their own dropdown with Chakra's menu directly still have the old behaviour.

### 3. Dropdown focus border is blue, like the text boxes (`CustomSelect`)

- **Where:** `frontend/src/shared/components/forms/CustomSelect.jsx`; the colour is `select.focusBorderColor` in `frontend/src/styles/style.js`
- **Used by:** 62 files, 193 dropdowns across the app.
- **Before:** A focused text box has a blue border and ring; a focused dropdown had Chakra's default **grey** border and ring. (`select.focusBorderColor` already existed in `style.js` but the dropdown never applied it.)
- **After:** A focused dropdown, or one that is open, has the same blue border and ring as the text boxes. An invalid dropdown stays red.
- **Why:** Owner asked for the colours to match. See Order Received change 7 for the details and the checks.
- **Note:** This changes how **every** `CustomSelect` looks when focused, in all forms. It is colour only: no layout or behaviour change. The other dropdown styles (multi-select, combobox, the 23 files with their own Chakra menu) were **not** changed.

### 4. A dropdown list no longer repeats its placeholder as a row

- **Where:** `frontend/src/shared/components/forms/CustomSelect.jsx`
- **Used by:** 62 files, 193 dropdowns across the app (for example Category and Client Name in **Add New Product**, and Received by, Paper type and Deliver to on the order form).
- **Before:** Every list began with a row that repeated the box's own placeholder, such as "Select Category" or "Select Client Name". That row exists to clear a choice, but it was shown even when nothing was chosen and for required fields, where it does nothing.
  - Example: in **Add New Product**, open Category when there are no categories: the list showed **"Select Category"** and, under it, **"No results found"**. Open Client Name: **"Add New Client Name"**, **"Select Client Name"**, **"No results found"**. The extra row made an empty list look like it had something to pick.
  - By keyboard it also cost a key press: Enter then ArrowDown landed on the placeholder, so an option needed two arrows.
- **After:** The placeholder row is shown **only when it can do something**: the field is **optional** and **a value is chosen** (then it is the way to clear it). Otherwise the list holds only the real options.
  - The empty Category list shows just **"No results found"**; the empty Client Name list shows **"Add New Client Name"** and **"No results found"**.
  - A required field (Category, Client Name, Received by …) never shows it. An optional field (for example Box Style on the Product form) shows it once a value is chosen, and choosing it empties the field, as before.
  - By keyboard, one ArrowDown from the search box reaches the first real option, and Enter in a plain list picks the first real option.
- **Why:** Owner asked for the lists in Add New Product to be fixed and consistent. This matches the Client and Product dropdowns of the order form, which never had such a row.
- **Safety check done:**
  - Real Chrome: Category and Client Name in Add New Product with data and with **empty lists** (the empty lists were served to the page to reproduce your screenshots); Received by on the order form; an optional dropdown (Box Style) before and after choosing a value, and clearing it. 9 of 9 checks passed.
  - Existing browser specs: adjustment, create-forms, floor-masters, machine-master, mr-page-edit, number-series and order-doc: 19 pass; the one failure (the PO form in `create-forms.spec.js`) fails the same way on the untouched code.
  - No spec picks the placeholder row by name (searched).
- **Not changed:** the rule is "required" as the form marks it: a dropdown inside a `FormControl isRequired`. A required dropdown can no longer be set back to empty from its list.

### 5. "No results found" looks the same in every dropdown

- **Where:** a new small shared part, `frontend/src/shared/components/forms/DropdownEmpty.jsx`, used by `CustomSelect.jsx`, `CustomMultiSelect.jsx`, `CustomCombobox.jsx`, `CustomInkAndChemical.jsx`, the order form's search dropdown (Client and Product) and the Repeat popup's Products dropdown.
- **Before:** Six places drew the empty-list message six ways.
  - The plain dropdown: centred, small, grey (the look it should have).
  - The order form's Client/Product dropdown and the ink popup: **left-aligned, black**, tighter spacing.
  - The Repeat popup's dropdown, and the combobox: **"No matching options"** in the other wording.
  - A plain dropdown whose search found nothing used a larger gap than when its list was empty.
  - Example: open Client on the order form with no clients: the message sat on the left in black; open Client Name in Add New Product: it sat in the middle in grey.
- **After:** One look everywhere: **centred, 12px, grey, same spacing**, and the same words, **"No results found"**. A list that has a better answer still passes its own (for example "No pending Job Cards available" on the Emboss and Foils forms).
- **Why a shared part:** the same three lines were written six times and had drifted apart; one part keeps them identical. It sits next to the other shared form parts and is exported from `forms/index.js`.
- **Safety check done:** Measured in Chrome with every list empty: the order form's Client, Category and Client Name in Add New Product, and Products in the Repeat popup all read `12px`, grey `rgb(153, 153, 153)`, centred, 10px padding. No spec mentions the old wording (searched). Existing browser specs: 19 pass; the one failure (the PO form in `create-forms.spec.js`) fails the same way on the untouched code.

### 6. No hover hint on dropdowns (`CustomSelect`) and in the Order Received page

- **Fields:** Every dropdown on the Order Received form (Client, Product, Category and the like), the Repeat popup's Products dropdown, and every `CustomSelect` in the app
- **Before:** Resting the mouse on a dropdown's closed box, or on an option in its list, showed a small hint with the same text (a browser `title` hint, or a black Chakra tooltip with an arrow beside the option). The "History" buttons beside GSM and Rate in the Repeat popup showed "View GSM History" / "View Rate History", and the Client and Product cells of the Order Received list showed their full name.
- **After:** No hover hint appears on dropdowns, their options, or the History buttons. A long value is still cut with "…" in the box and is read in full when opened. The code that tracked the hovered option, which only fed the tooltip, was removed with it.
- **Why:** Owner asked for no hover hints on the Order Received page.
- **Safety check done:** Search of the Order Received folder and the shared dropdown files shows no `Tooltip` or `title=` left; the production build passes. Selecting by mouse and keyboard is unchanged, since the removed handlers only set the hint.

### 7. Multi-select dropdowns (NVZ and the rest) behave like the single dropdown (`CustomMultiSelect`)

- **Fields:** Every multi-select in the app (NVZ on the Art Work form, and others)
- **Before:** Tab from an open list sent focus back to the NVZ box (a second Tab was needed). The border changed radius when the box was active: the hidden button laid over it drew its own square outline, and there was no blue border like the other dropdowns.
- **After:** One Tab (or Shift+Tab) from the search box, from "Select All" or from any option closes the list and goes to the next (previous) field. The box gets the same blue border and ring as the single dropdown, with the same radius, when it is reached by keyboard or open; the square outline is gone. An invalid box stays red.
- **Safety check done:** Real Chrome: focused by Tab and open: radius 8px, border and ring `rgb(39, 91, 155)`; one Tab from the open list lands on Send For Approval; Shift+Tab lands on Client Artwork Number; Tab from the "Select All" row works; the inline "Other" text box inside the list (Cancel Approval popup) also hands focus on with Tab.

### 8. A typed date that does not exist was moved to another date (`CustomDateTimePicker`)

- **Fields:** Every Date & Time box (Art Work, Emboss, Coating Plate, Die Drawing, Job Card forms)
- **Before:** Typing `31/02/2026 10:00` became `03/03/2026 10:00` without a word (the day rolled into the next month), and the form then said "Past date more than 1 month is not allowed." about a date nobody typed.
- **After:** The typed text stays as typed, the date is not stored, and the box says "Enter a real date, for example 28/02/2026." under it; typing a real date, or picking from the calendar, Today or Clear, removes it.
- **Safety check done:** `31/02/2026 10:00` shows the message and keeps the text; `28/02/2026 10:00` accepted, message gone.

### 9. One toast look for the whole site: the original one (teal, top right)

- **Before:** the app's shared toast (`hooks/useCustomToast`) was dark green at the top centre for a success, red or amber at the bottom for the rest; the server-call toasts of `ApiCallContext` were teal at the top right with the title "Success" and the server's words under it; about ten pages (Dispatch, Shipping Label, Process Master, Art Work approval, Cancelled Records, Pending Qty report, Step Received, Cancel Approval) made their own Chakra toast in its default look. One screen could show three looks.
- **After (owner 2026-11-22, from the original code `erp-software-new-invt`):** every toast is the original look: **teal** success, **dark grey** error, **orange** warning, **purple** information, at the **top right**, white text, the bold title with the words under it, the icon at the left. A success lasts 3 s, a warning 8 s, an error 10 s (the two longer ones can be closed). `useCustomToast` and the server-call toasts are the same look; the pages that made their own toast now call the shared `useStyledToast` (the same call as Chakra's `toast({...})`, `close` and `update` included), so nothing else in those pages changed.
- **Not changed:** the words of each message; the loading toast of the Art Work approval page (it still closes as before; it now shows in the same look).
- **Safety check done:** real Chrome: a save shows the teal "Updated successfully" at the top right and "Completed with warnings" in orange below it; 22 specs (order, booking, art work, job sheet, gang jobs, process pages, paper picker, home) pass.
- **Note:** at the top right a toast sits over the top bar (the user's name, the page's Create button) for its 3 to 10 seconds, as in the original.

## Masters: Users (list and form)

(Files: `modules/auth/pages/User/UserUpdateForm.jsx`, `User.jsx`, `DirectLoginButton.jsx`, shared `modals/CustomModel.jsx`.)

### 1. The temporary password is shown once after Create

- **Before:** the server made a password for the new user and answered it once, but no screen showed it; the admin never learned the login details.
- **After:** after Create a small popup "User created" shows the user name and the password with a **Copy Password** button; Close returns to the list. The password is shown only at this moment.
- **Safety check done:** Create in Chrome shows the popup (`pwcase_sales901` and the password); the success toast still appears.

### 2. Editing a deactivated user was blocked silently

- **Before:** the form asked for a Status that is never shown ("Status is required."), so saving any deactivated user failed with no visible message.
- **After:** the hidden Status rule is gone; the saved status is sent back unchanged.

### 3. "Add New Department / Designation" works like the other dropdowns

- **Before:** a fake first option with an emoji; the popup closed at once, a refused name (duplicate) only said "Failed to create department", and the new item was neither listed nor chosen.
- **After:** the standard "➕ Add New ..." row at the bottom of the list (`onAddNew`); the list refreshes and the new item is **selected**; a refused name stays in the popup with the server's words under the box ("Department Sales already exists"). Picking a value clears its red message.
- **Shared change:** `CustomModel` lets the caller answer with a message (the popup then stays open and shows it); callers that answer nothing behave as before.

### 4. Name: curly quotes and dashes are ordinary text; spaces only is caught

- **Before:** `O’Neil` and `A–B C` were refused as "Emojis" (the old wide pattern, here and in the Add New popup); a name of only spaces went to the server and came back as a toast.
- **After:** only real emoji are refused (`\p{Extended_Pictographic}`); the name is trimmed first, so spaces only shows "Name is required." under the field. The "name already exists" check on this box is gone (the server allows two users with one name).

### 5. Email: short endings, spaces, capitals

- **Before:** `a@b.in`, `.co`, `.io` were refused (ending had to be 3+ letters); `a..b@x.com` passed and came back as a toast; a trailing space failed.
- **After:** a proper address pattern (ending 2+ letters, no double dots); trimmed and sent in lower case.

### 6. Mobile Number matches the server

- **Before:** `++++++++++` and `0123456789` passed the check by length alone; spaces went to the server untrimmed.
- **After:** optional leading `+`, digits with spaces, 10 to 15 digits, else "Enter a valid mobile number (10 to 15 digits)."; trimmed and spaces tidied before sending. The required message now reads "Mobile Number is required." like its label.

### 7. A user with several roles keeps them

- **Before:** the form loaded only the first role, so saving removed the others.
- **After:** all roles are kept until a role is picked here (the box shows the first).

### 8. Clean-up

- Dead rules removed (unreachable length / "only one role" / hidden User Name length checks), the commented-out block, unused imports; messages end with a full stop.
- User list: the delete text now says "This user will be deactivated and can no longer sign in. Do you want to proceed?" and the toggle reads "Deactivated" (it always showed deactivated users). Direct Login is also hidden for a deactivated user; its header comment now matches the code.

- **Safety check done:** Chrome on the Create form: O’Neil created; `Het 🙂` refused; `   ` inline; `12345` and `++++++++++` refused; `+91 98765 43210`, `a@b.in`, ` MIXED@Example.COM ` created; `a..b@x.com` inline; duplicate department shown in the popup; Tab leaves the open Role list for Mobile Number. Specs create-forms (known PO failure only), own-rights, organisation, floor-masters, home pass.

### 9. Users: Cancel is now "Deactivate", and a deactivated user can be activated from the list

- **Before:** the row action was called Cancel (popup "Cancel This Record", "Reason for deletion", reasons about records created twice); a deactivated user still showed the Cancel icon and could only be brought back from Cancelled Records.
- **After:** the icon says **Deactivate**; the popup is "Deactivate This User" with the button **Deactivate**, "Reason for deactivation:" and user reasons (Left the company, Role changed, On leave, Account no longer needed, Other). A deactivated user (in the **Deactivated** list) shows a green **Activate** icon instead and one click makes them active at once (toast "User activated"); the Deactivate icon is hidden on rows that are not active.
- **Only for users:** other pages keep the Cancel / Delete wording.
- **Safety check done:** real Chrome: Deactivate → row moves to the Deactivated list; Activate → row leaves it, toast shown. own-rights and list-filters specs pass.

---

### 10. Users: a second user with the same email is refused; the "already exists" warning now shows

- **Before:** two users could be created with one email (`dupcase@example.com` twice, both "Created successfully"). The "already exists" check on leaving a box was built in (`CustomInput`) but never showed: the server answers 200 with `status:false` and the box only looked for an error status. This held for every box that uses it (User, Role, Department, Designation names).
- **After:**
  - **Email:** leaving the box, or pressing Create / Update, asks the server; a used email shows **"This email is already used by another user."** under the field and nothing is sent. Capitals and spaces are ignored (`  DupCase@Example.com ` is the same email); a user's own email on Edit is not a duplicate.
  - **Mobile Number:** leaving the box shows "This mobile number is already used by another user." as a warning only (family members may share a number); Save still works.
  - **All boxes with this check:** the server's words ("name already exists in role") now show as intended.
- **Shared change:** `CustomInput` reads `status:false` as "taken" and takes an optional `duplicateMessage`.
- **Edit form tested in Chrome:** opens with the saved name, user name (read-only), mobile, email (lower case), department and role; Update starts disabled; empty Name / Mobile / Email show the three "is required." messages and nothing is sent; changing name, mobile and email saves ("Updated successfully") and the server holds the new values; a deactivated user can be edited and stays deactivated; another user's email is refused.
- **Safety check done:** create-forms (known PO failure only), organisation, floor-masters, home, own-rights, list-filters pass.

## Masters: Department (list and form)

(Files: `modules/master/pages/Department/Department.jsx`, `DepartmentUpdateForm.jsx`; shared `hooks/useDuplicateCheck.js`, `Admin/components/ActivateRowButton.jsx`, `utils/dataUtils.js` (`formatName`), `utils/validationRules.js` (`noEmoji`).)

### 1. Typing silently changed the name

- **Before:** the Name box deleted, as you typed, every character in a wide range: `Plant’s Team` became `Plants Team`, `A–B` became `Ab`, and an emoji just vanished, so the saved name was not what the person typed.
- **After:** nothing is deleted while typing. A real emoji is refused with "Emojis are not allowed." under the box; curly quotes, dashes, `&`, brackets and digits are kept. The emoji check (`noEmoji`, shared) now looks for real emoji only.

### 2. A second department with the same name is refused inline (no error toast)

- **Before:** saving `Sales` again went to the server and came back as a red error toast "Department Sales already exists"; the box under it said "name already exists in department" in different words (only after the shared warning fix).
- **After:** leaving the box or pressing Create / Update shows **"This department already exists."** under Name and nothing is sent; capitals and spaces are ignored (`  sales ` is `Sales`). It also works on Edit (changing `Packing` to `Sales`).
- **Shared:** one helper `useDuplicateCheck` (Users uses it for the email too).

### 3. Name rules

- Spaces only: "Name is required." (the name is trimmed before it is sent); more than 50: "Maximum 50 characters allowed."; the red message goes as soon as the person types again. The unreachable "Status is required." rule on a hidden field is removed.

### 4. Apostrophes no longer capitalise the next letter (all name boxes)

- **Before:** `Plant's` became `Plant'S`.
- **After:** `Plant's`, `O’neil` (a letter right after an apostrophe stays small). Shared `formatName`, so every name box that capitalises words gets this.

### 5. Cancel is "Deactivate", with Activate on a deactivated row (same as Users)

- **Before:** "Cancel" icon and popup ("Cancel This Record", "Reason for deletion", reasons about records created twice); the toggle read "Deleted"; the delete text said it "will cause errors in the backend". The server never deletes a department: it makes it inactive.
- **After:** Deactivate icon, popup "Deactivate This Department", "Reason for deactivation:" with department reasons (No longer used, Replaced by another department, Created by mistake, Other); toggle **Deactivated**; a deactivated row shows the green **Activate** icon (toast "Department activated"); Deactivate is hidden on rows that are not active.
- **Shared:** `ActivateRowButton` (Users now uses it too); the Deactivate wording is shared by Users, Department and Designation.

- **Safety check done:** real Chrome: create `Q… Plant’s Team`, `A–B`, `R&D (2)`, digits, two spaces saved as typed; emoji refused; `Sales` / ` sales ` refused inline with no request; edit opens with the name (Update disabled until a change), duplicate refused, rename saved; Deactivate → row in the Deactivated list → Activate → gone from it. Specs create-forms (known PO failure only), organisation, floor-masters, home, list-filters, own-rights, product-specs, customer-pos pass.

---

## Masters: Designation (list and form)

(Files: `modules/master/pages/Designation/Designation.jsx`, `DesignationUpdateForm.jsx`.) The same page as Department, so the same fixes, in the same words with "designation":

1. **Typing no longer changes the name** (`Plant’s Team`, `A–B`, `R&D (2)` are kept; a real emoji is refused with "Emojis are not allowed.").
2. **A second designation with the same name is refused inline** ("This designation already exists."; capitals and spaces ignored; on Create, Update and when leaving the box; nothing is sent, no error toast).
3. **Name rules:** spaces only = "Name is required." (name trimmed before sending); over 50 = "Maximum 50 characters allowed."; the red message goes when the person types again; the hidden "Status is required." rule is removed.
4. **Cancel is "Deactivate"** (popup "Deactivate This Designation", reasons: No longer used, Replaced by another designation, Created by mistake, Other), the toggle reads **Deactivated**, and a deactivated row has the green **Activate** icon (toast "Designation activated").
- **Safety check done:** real Chrome: names saved as typed; emoji refused; `Sales` / ` sales ` refused inline with no request; edit opens with the name, duplicate refused, rename saved; Deactivate → Deactivated list → Activate. The shared specs listed under Department pass (nothing shared changed after them).

---

## Masters: Supplier (list and form)

(Files: `modules/master/pages/Supplier/Supplier.jsx`, `SupplierUpdateForm.jsx` (also the Add New Supplier popup `SupplierFormModal`, which is this same form), `Admin/routesRegistry.js`.)

### 1. The list had no Create button

- **Before:** the page asked for the right `supplier_create`, but the server gives that right to a user under the name `vendor_create` (a vendor is a supplier of tooling: one master), so nobody saw Create; the Create and Edit pages asked for the same names.
- **After:** either name works (`supplier_*` or `vendor_*`) for the Create button, Edit, Deactivate and the three pages. Checked in Chrome: Create is back.

### 2. A supplier could not be created without a GST No, and nothing said so

- **Before:** GST Registration shows "Registered (regular)" by default, but the default was not sent; skipping the GST step and saving gave a red error toast "A registered supplier needs its GSTIN". A wrong last character of a GST No also came back only as a toast.
- **After:** inline under **GST No**: "GST No is required for this GST Registration. Choose Unregistered if the supplier has none." for Registered / Composition / SEZ; "An unregistered or overseas supplier has no GST No: remove it or change the GST Registration." for the other two; a wrong last (check) character is caught ("The last character of this GST No is wrong: check it for a typing mistake."); the PAN must be the one inside the GST No ("The PAN must be the one inside the GST No (AAACC1206D)."). Changing GST Registration clears the message.
- **Also:** typing a GST No no longer erases a PAN typed before; a PAN is made capital and 10 characters as you type (lower case was refused).

### 3. Names and text

- **Before:** `O’Neil – Sons` was refused as an "Emoji"; emoji in Name, Mailing Name, addresses and Payment Terms were silently deleted; a Supplier Name of only spaces went to the server (toast "A supplier needs a name"); Concern Person Name deleted `. , & ( ) ' / -` as you typed although the rule allows them (`R. Shah & Co`, `Ravi O’Neil` could not be typed).
- **After:** only real emoji are refused, with "Emojis are not allowed." under the box (nothing is deleted while typing); the name is trimmed first ("Supplier Name is required." for spaces); Concern Person Name keeps letters of any language and `. , & ( ) ' ’ / -`.

### 4. Email, phone, pincode, website

- **Email / Concern Person Email:** `x@b.in` (ending of 2 letters) is accepted; `a..b@x.com` is refused inline; trimmed and saved in lower case.
- **Phone No. / Concern Person Phone No:** the server's rule: optional `+`, digits, spaces and `-`, 6 to 20 characters (`079-2550-1234`, `+91 98765 43210` accepted; `1` refused inline: "Enter a valid phone number (6 to 20 digits; spaces and - allowed)."). Before, `-` was deleted as you typed, the length stopped at 15 and `1` went to the server.
- **WhatsApp Number:** a leading `-` or letters-like input is refused inline too.
- **Pincode:** cannot start with 0 ("Pincode must be 6 digits and cannot start with 0."); before, it passed here and failed on the server. Choosing a State no longer wipes a pincode typed before it (a pincode the lookup does not know is typed first, then the State is chosen).
- **Website:** message ends with a full stop.

### 5. The Address box is gone; inactive suppliers can be edited

- **Before:** the form had Office Address, Factory Address and a third **Address**; the server keeps Office Address and throws the third away. A deactivated supplier could not be updated at all (a hidden Status was "required" and the form silently did nothing).
- **After:** the third box is removed; the hidden Status rule is removed; Update works on an inactive supplier (it stays inactive).

### 6. Smaller clean-ups

- Messages end with a full stop; a red message goes as soon as the person types in that box (it stayed before in Supplier Name, Phone, Office Address, PAN, Website, Item Type and State / City); unused Supplier ID properties and the Supplier ID rule (the box is read-only, no star), dead "already exists" checks (the server does not know suppliers there), unused code removed; the duplicate **GST** message shows inline only (no extra toast). The "may already exist" popup (similar name / phone / email / PAN) is unchanged.
- Spaces are trimmed and the places' codes are not sent (the server keeps names).

### 7. List

- **Before:** toggle "Deleted"; delete text "will cause errors in the backend"; Cancel on a supplier (it only deactivates); search by name and email only.
- **After:** same as Users / Department: **Deactivate** icon and popup ("Deactivate This Supplier", reasons: No longer supplies us, Merged with another supplier, Created by mistake, Other), toggle **Deactivated**, green **Activate** icon on a deactivated row (re-checks the GST No on the server), and search also by Supplier ID (code) and GST No.

- **Safety check done:** real Chrome: all of the above on Create (Registered with a valid GST: created; the same GST again: refused inline; unregistered with GST refused; names, emails, phones, pincode, PAN, website cases), Edit (opens with the saved values, Update disabled until a change, rename saved), Deactivate → Deactivated list → edit an inactive supplier (saved) → Activate. Specs zz-screen-sweep, rfq, create-forms (known PO failure only), own-rights, list-filters, po-edit pass; supplier-links `return link` fails because the server answers "The supplier's return page is not on the platform yet" (a server answer, nothing on this page).

### 8. Follow-up checks of the Supplier form (Add New Supplier popup, overseas, WhatsApp, View)

- **Add New Supplier popup** (Vendor RFQ, Purchase Order): opens with the same form (GST step, Skip), starts with the Item Type the host asked for, shows the inline messages on an empty Create, creates the supplier and hands it back to the host page (code PARS0012); Cancel closes it. Tested through a throw-away test page (removed afterwards), because the demo has no material requisition to reach it from the RFQ.
- **WhatsApp Number:** empty is fine; ticking the consent with no number shows "Enter the WhatsApp number the supplier agreed to."; `-9876543210` and `12345` are refused inline; `+91 98250 12345` and `98250 12345` are saved.
- **A supplier outside India could not be created:** the server's state list has India's states only, so State (required for every country) was an empty list and Create was blocked ("State is required."). Now **State, City and Pincode are required for India only** (owner 2026-11-22); for every other country they may be left empty (City can still be typed, State and Pincode filled if wanted). A supplier in Germany with none of the three is created. An overseas supplier (United States, City New York, GST Registration Overseas) is created.
- **A saved overseas supplier showed an empty Country** in View and Edit (the server gives a country code for India only). The country is now matched to the list by name, so "United States" shows; Update stays disabled until a real change.
- **View popup:** opens with every box read-only and Close works.

---

## Masters: Vendor (list, form, and the Add New Vendor popup)

(Files: `modules/master/pages/Vendor/Vendor.jsx`, `VendorUpdateForm.jsx`, the popup `shared/components/modals/CustomVendorModel.jsx` (used by Foils, Emboss, Die Drawing, Coating Plate, Printing Plate, Offset Die, Foils Block and Emboss Block forms), `Admin/routesRegistry.js`, and the new shared `utils/partyValidation.js` that Supplier, Vendor and the popup now use.)

### 1. A vendor could not be created at all

- **Before:** the server gives every new vendor a code like `PARS0019`, but the form (read-only Vendor ID) insisted on `PARV####`; a correctly filled form was refused with "Format must be PARVXXXX (e.g. PARV0001)." and nothing was sent.
- **After:** the Vendor ID is shown (read-only, no star, no format rule). A valid vendor is created.

### 2. Rules now the same as the server's, caught before sending (the Supplier fixes)

- **Vendor Name / Mailing Name / Office / Factory Address / Payment Terms:** only a real emoji is refused ("Emojis are not allowed."), nothing is deleted while typing (`O’Neil – Sons` is kept); spaces only = "Vendor Name is required."; the name is trimmed.
- **Email / Concern Person Email:** `x@b.in` accepted; `a..b@x.com` refused inline; trimmed and saved in lower case.
- **Phone No. / Concern Person Phone No:** the server's rule (optional `+`, digits, spaces, `-`, 6 to 20): `079-2550-1234` accepted, `1` refused inline (before: `-` deleted, 10 digits needed, a short number went to the server).
- **GST No and PAN:** a wrong last character of the GST No and a PAN that is not the one inside the GST No are caught inline; PAN is made capital and 10 characters as you type; typing a GST No no longer erases a PAN typed before. (A vendor with a GST No is registered, without one unregistered: the server decides, so GST stays optional here.)
- **A GST No another supplier or vendor already has** (server answer "GSTIN … is already supplier PARS0011 …") now shows under the GST No box, not as a toast.
- **Pincode:** cannot start with 0 (before it passed here and failed on the server).
- **State, City, Pincode:** required for **India only** (State was required for every country).
- **Concern Person Name:** letters of any language and `. , & ( ) ' ’ / -` (before only A-Z and spaces: `R. Shah & Co` was refused).
- **Website:** message ends with a full stop.

### 3. Inactive vendors can be edited; other leftovers

- **Before:** a deactivated vendor could not be updated (a hidden Status was "required", Update silently did nothing); a saved overseas vendor showed an empty Country (the server gives the country code for India only); a separate "Address" box was thrown away by the server; red messages stayed after typing; dead "already exists" checks and unused code.
- **After:** the hidden Status rule is gone (Update works on an inactive vendor, it stays inactive); the country is matched to the list by name; the Address box is removed (Office Address is the address); a red message goes as soon as the person types in that box; dead properties and unused imports removed; choosing a State no longer wipes a pincode typed before it.

### 4. List: Deactivate / Activate, search, rights

- **Before:** toggle "Deleted"; "Deleting this vendor will cause errors in the backend"; Cancel (the server only deactivates, there is no delete); a deactivated vendor could not be activated again from the list; search by name and email only; the list asked for `vendor_*` rights only.
- **After:** **Deactivate** icon and popup ("Deactivate This Vendor", reasons: No longer works with us, Merged with another vendor, Created by mistake, Other), toggle **Deactivated**, a green **Activate** icon on a deactivated row, search also by Vendor ID and GST No, and the page and its Create / Edit pages accept `vendor_*` or `supplier_*` rights.

### 5. The Add New Vendor popup (a separate copy of the form)

- The same fixes as the page: the same rules (shared `utils/partyValidation.js`), inline messages (a Factory Address message was not even shown before), inline duplicate-GST message instead of a toast, no Address box, State / City / Pincode for India only, trimmed and lower-cased values. Tested through a throw-away test page (removed): empty Create shows the inline messages, an emoji name is refused, a valid vendor (O’Neil name, `079-2550-1234`, `.in` email) is created and the host page is told, a GST No already used shows under the GST box.

### 6. Not changed (for the owner)

- **Machine:** the form and list still have the Machine box and column, but the server does not keep a vendor's machine (it always answers none), so the list's Machine column shows "-" and a chosen machine is gone after saving. Left as it is until you decide (remove it, or keep it for a later server change).
- GST verification (captcha) is switched off on the server: unchanged.

- **Safety check done:** real Chrome on the page: create with all the cases above, edit (opens with the saved values, Update disabled until a change, rename saved), Deactivate → Deactivated list → edit an inactive vendor (saved) → Activate, View popup read-only; Supplier re-tested after moving its rules into the shared file (same results). Specs zz-screen-sweep, rfq, create-forms (known PO failure only), own-rights, list-filters, po-edit, machine-master pass.

---

## Masters: Client (list, form, and the Add New Client popup)

(Files: `modules/master/pages/Client/Client.jsx`, `ClientUpdateForm.jsx`, the popup `shared/components/modals/CustomClientModel.jsx` (opened from the order forms), `Admin/components/TableComponent.jsx`; the shared rules are in `utils/partyValidation.js`. The popup's own earlier fixes are in the "Add New Client" section above.)

### 1. The page's email duplicate check refused every new email once any client existed

- **Before:** leaving the Email box asked the server for a client with that email using a filter the server ignores, so it always got the first active client back and said **"Email already exists."** Real result in Chrome: a brand-new email was refused and no client could be created; on Edit a client's own email was refused too. (The popup's copy was fixed earlier.)
- **After:** the check asks by search, compares the email exactly (capitals ignored), looks at active and inactive clients, and leaves out the client being edited. A used email shows **"Email already exists."** under the box and on Create / Update nothing is sent; a new email passes. Leaving an empty Email box no longer shows "Email is required." (it is said on Save).

### 2. Rules the same as the server's, caught before sending (the Supplier / Vendor fixes)

- **Names, addresses, concern person, unit boxes:** nothing is deleted while typing any more (before: curly quotes, dashes, `₹`, `©` vanished from Client Name, Mailing Name, Concern Person Name, Address and Dist; the "Emojis are not allowed." message could never show). Only a real emoji is refused, under the box. `O’Neil 6524 – Sons ₹` is kept and saved.
- **Lengths as the server's:** Client Name 100, Mailing Name 200, Address 500, Dist 60, Website 200 (before 50 / 50 / 100 / 50 / 250, and the popup's 150 was refused by the server above 100).
- **Phones (company, concern person, factory, units):** the server's rule: `079-2550-1234` accepted, `1` refused inline (before `-` was deleted, 10 digits needed, a short number went to the server).
- **GST No and PAN (an Indian client):** a wrong last character ("The last character of this GST No is wrong …") and a PAN that is not the one inside the GST No are caught inline before sending; the server's "Not a valid GSTIN" toast is no longer the first sign. (An overseas client's tax number stays free text.)
- **Pincode:** cannot start with 0 ("Pincode must be 6 digits and cannot start with 0."); choosing a State no longer wipes a pincode typed before it (office and factory).
- **Credit limit:** an inline message for a negative amount or more than 2 decimals ("Credit limit is an amount of 0 or more, with up to 2 decimals (or empty for no limit)."); `5000.50` saved. Before it was only checked by the server.
- **Trimmed and tidied:** spaces are trimmed, emails are saved in lower case, the GST No in capitals.

### 3. Smaller fixes

- A hidden Status rule ("Status is required.") is removed (it could block a record with no visible field); the Client ID has no star and no dead rules.
- Red messages go as soon as the person types in that box (before they stayed in Email, Website, Company Phone, the concern-person emails and the factory-unit boxes).
- **"Office State is required." and its like no longer appear from a reset** (for instance right after choosing another country): they are said when Create / Update is pressed.
- **A saved overseas client showed an empty Country** on Edit (the server gives a country code for India only): the office, factory and unit countries are matched to the list by name; Update stays disabled until a real edit.
- **Unticking "factory address same as office"** no longer leaves the factory Country empty (it goes back to India).
- **Factory units:** a **Unit Name** box is added (the server keeps it; there was no way to type one); removing a unit takes its place lists and messages with it (before, removing Unit 1 of 2 left Unit 2 with the wrong lists).
- **The server's duplicate warning** (another active client has the same GST No or email) is now shown after the save as a "Please check" warning; before it was never shown.
- Dead properties, unused imports and old console messages removed.

- **Tabbing through an empty Pincode no longer shows "Office Pincode is required."** (owner 2026-11-22): leaving the empty Office or Factory Pincode box said "is required" on its own; now an empty box says nothing and the message appears when Create / Update is pressed (a wrong pincode, such as one starting with 0, is still said on leaving the box). Checked by tabbing through every box of the Client form (with a factory and a unit), the Supplier, Vendor, User, Department and Designation forms in Chrome: no message and no toast appeared.

### 4. List

- **Before:** toggle "Deleted", "Deleting this client will cause errors in the backend", Cancel (the server only deactivates), no way to activate again, search by ID, name and email, the Cancel button shown to a role with `client_delete` only (the server needs `client_update`).
- **After:** **Deactivate** icon and popup ("Deactivate This Client", reasons: No longer our client, Merged with another client, Created by mistake, Other), toggle **Deactivated**, a green **Activate** icon on a deactivated row, search also by GST No; the button needs `client_update`.
- **Shared (all deactivate pages: Users, Department, Designation, Supplier, Vendor, Client):** the success toast now says "Client deactivated" (the server's own words were "Client deleted successfully").

### 5. The Add New Client popup

- The same rules and fixes as the page (shared file), inline: emoji refused not deleted, server phone rule, GST / PAN checks, pincode without 0, the server's lengths, Status rule and console messages removed. Tested through a throw-away test page (removed): empty Add shows the 11 inline messages, an emoji name is refused, a client with an `O’Neil … –₹` name, `079-2550-1234` and a `.in` email is created ("Client created successfully") and handed back to the host, a wrong GST check character and a used email show under their boxes.

- **Safety check done:** real Chrome on the page: create (all the cases above), used email blocked (also in a different case), own email on Edit not flagged, edit saved, Deactivate → Deactivated list → edit an inactive client (saved) → Activate, factory block (same-address untick, units add / remove). Specs zz-screen-sweep, create-forms (known PO failure only), list-filters, artwork-client, customer-pos, home pass; own-rights `Stock adjustment` fails also on the unchanged code (it fails with all today's work set aside), so it is not caused by this page.

---

## Masters: Product (list, form, and the Add New Product popup)

(Files: `modules/master/pages/Product/Product.jsx`, `ProductUpdateForm.jsx`, `ProductHistory.jsx`, the popup `shared/components/modals/CustomProductModel.jsx` (opened from the Order Received form), `Admin/components/TableComponent.jsx`, `CustomAlertDialog.jsx`. The Order popups' own earlier fixes (GSM rules, inline messages) are in the Order Received sections above.)

### 1. Tabbing through empty boxes showed "is required"

- **Before:** tabbing through Product Name, GSM or any Size box (nothing typed) turned them red with "Product Name is required." / "GSM is required." / "Size is required".
- **After:** leaving an empty box says nothing; "is required" is said when Create / Update is pressed. A **typed** name or GSM is still checked on leaving the box (a used name, an emoji). Checked by tabbing through the whole form in Chrome: no message.

### 2. The Product ID check and a clash on create

- **Before:** the check expected `P` + 5 digits (`Format must be PXXXXX …`) while the server gives codes like `PRD00001`; the box is read-only, so the person could not fix it. The code shown (a preview) was also **sent** with the new product: if another person saved a product first, the server answered "Product code … is already used".
- **After:** no format rule; a new product is sent **without** a code (the server gives the next one, also from the Add New Product popup). The Product ID box has no star.

### 3. Nothing is deleted while typing; emoji refused

- **Before:** typing in Product Name deleted `’ “ ” – — ₹ © ®` and emoji silently (the popup flagged `©` and curly quotes as "emoji"); Artwork had no check.
- **After:** nothing is deleted; only a real emoji is refused ("Emojis are not allowed."), in Product Name, Artwork and the popup. `O’Neil ₹` is kept and saved.

### 4. Numbers and lengths as the server's

- **Product Name:** up to 100 characters (before 50; the popup too).
- **Rate:** up to **4 decimals** (before 2, so `0.185` could not be typed; the saved value was cut to 2 on leaving the box). Rates show 2 to 4 decimals in the box, the list and the history rows (0.185 stays 0.185); a rate above 9 digits is refused.
- **Usual UPS:** a whole number from 1 to 500, inline ("Usual UPS is a whole number from 1 to 500."); before `0` and `600` went to the server and came back as a toast.
- **Artwork:** up to 200 characters.
- **Size:** each part must be more than 0 and at most 100000 ("Each part of the size must be more than 0.").
- **GSM:** the message reads "GSM must be a whole number from 1 to 999."

### 5. Size: how many parts, and optional

- **Before:** the form decided between "L x B" and "L x B x H" from the category's **name** ("box", "catch cover"); a category set up with 3 parts under another name got 2 boxes. Size was required on the form, although the server keeps a product without one and the Add New Product popup creates one without.
- **After:** the number of parts follows the category's own setting (the name rule stays only for an older category without one). **Size is optional** (decision: the server and the popup already make products without it, so the master form must not be stricter); when any part is typed, all parts are needed: "Enter both parts of the size (L x B)." / "Enter all three parts of the size (L x B x H)." A size saved with `×` or `*` also loads.

### 6. Messages that belong to one box are shown under it

- **Before:** the server's refusals (a used name in this category for this client, a bad size, UPS, rate, GSM) came back as red error toasts; the used-name check ran only when the category changed.
- **After:** they show under their box; the used-name check also runs when the Client changes; the popup shows the server's duplicate message under the name. Red messages go as soon as the person types in that box (they stayed in Name, Category and Size before).

### 7. Smaller fixes

- A cancelled rate or GSM change reason put the saved value back **silently**; now a short note says "Change cancelled: the saved rate is kept."
- Update stays disabled until a real edit (the category name added on load made the form "changed").
- The hidden Status rule, the unused Category popup and imports, and dead properties are removed; only the needed fields are sent (labels and dates the server keeps for itself are not).
- The list's Product Name / Client Name cells no longer show a hover hint on the text.

### 8. List

- **Before:** toggle "Deleted", "Deleting this product will cause errors in the backend", Cancel (the server only deactivates), no way to activate again, the Deactivate button shown to `product_delete`-only roles (the server needs `product_update`).
- **After:** **Deactivate** icon and popup ("Deactivate This Product", reasons: No longer made, Replaced by another product, Created by mistake, Other), toggle **Deactivated**, a green **Activate** icon on a deactivated row (the server re-checks the category, client and a used name and says so if it refuses); the button needs `product_update`; the toast says "Product deactivated". The history rows no longer use a random key.

### 9. The Add New Product popup

- Same rules: emoji only, 100 characters, GSM 1 to 999, no code sent, the server's used-name message under the name. **Left as it is on purpose:** its "same or similar name" check (it treats `bx`/`box`, punctuation and word order alike), which is stricter than the server and was set by the owner for the order form.

- **Safety check done:** real Chrome (a category with 3 parts and one with 2 were used): create with all the cases above, a used name refused inline (also on leaving the box), tab-through, edit (opens with Update disabled; a rate change asks its reason; cancel keeps the saved rate and says so; rename saved), Deactivate → Deactivated list → edit an inactive product (saved) → Activate; the popup through a throw-away test page (removed). Specs product-specs, zz-screen-sweep, list-filters, customer-pos, artwork-client, home pass; create-forms has only its known PO failure.

---

## Master lists: Active | Inactive tabs (owner 2026-11-22)

(Files: new shared `Admin/components/ActiveInactiveTabs.jsx` (the same tabs as Machine); `User.jsx`, `Department.jsx`, `Designation.jsx`, `Supplier.jsx`, `Vendor.jsx`, `Client.jsx`, `Product.jsx`.)

### 1. One look for the status switch on every master list

- **Before:** the master lists had a single grey/red button, **"Deactivated"** (before this branch "Deleted"), to switch to the deactivated records; Machine had two tabs, Active and Inactive.
- **After:** User, Department, Designation, Supplier, Vendor, Client and Product show the **Active | Inactive** tabs, the same as Machine. **Active** lists the records in use (a deactivated record is not shown there); **Inactive** lists the deactivated ones, each with the green **Activate** icon. The wording in the entries above that says "Deactivated toggle" now means these tabs.
- **Unchanged:** Deactivate (icon, popup and reasons) on the Active tab; Activate on the Inactive tab.
- **Safety check done:** real Chrome: all seven lists show the two tabs and no "Deactivated" button; a deactivated department is not in the Active tab, is in the Inactive tab with Activate, and Activate returned it ("Department activated").

---

## Masters: Machine (list and form)

(Files: `modules/master/pages/Machine/Machine.jsx`, `MachineUpdateForm.jsx`, `Admin/components/TableComponent.jsx`, `CustomAlertDialog.jsx`.) The Machine form had no code box (the server gives the code) and no message from tabbing through, so those were already right.

### 1. Numbers checked as the server checks them (no more red error toasts)

- **Before:** the boxes took `/`, `0`, `1.234`, and any value up to 5 characters; the server then refused them and the answer came back as a red toast (for example a speed of `0` or `123456`, a make-ready time of `99999`, hours `25`, plate size `0`).
- **After:** inline, under the box, the server's own ranges:
  - **Machine Speed:** a whole number from 1 to 1,00,000 (digits only while typing).
  - **Make Ready Time / Job Change Over Time:** 0 to 1440 minutes, up to 2 decimals.
  - **Cost Per Hour:** 0 to 999999999, up to 2 decimals.
  - **Hours A Day:** more than 0 and at most 24 ("More than 0 and at most 24 hours", as before), up to 2 decimals.
  - **Plate Size (length and width):** more than 0, at most 393.7 inches (the server's 10000 mm).
  - **Gripper:** 0 or more, at most 393.7 inches.
  - **Maximum / Minimum Box (or Plate) Size:** more than 0, at most 200 inches; the smallest must not be above the largest ("The smallest size must not be above the largest.").
  - **Next Calibration Due:** not before Last Calibrated ("The next calibration can't be before the last one.").
- The inch boxes now take values like `393.70` (the old limit of 5 characters cut `100.25`).

### 2. Machine Name

- **Before:** on Update a blank name passed the form and the server refused it as a toast; the form wanted at least 2 characters (the server does not); an emoji was not checked; a name was shown as the code again when the box was cleared; a name already used by another machine came back as a toast.
- **After:** "Machine Name is required." on Create and Update; up to 100 characters; only a real emoji is refused ("Emojis are not allowed."; `O’Neil ₹` is saved); the name is trimmed; a used name shows under the box ("Machine MCH003 is already called …"). Serial Number: up to 100 characters, emoji refused.

### 3. Other fixes

- **Red messages go as soon as the person types in that box** (they stayed until the next Save).
- **Changing the Machine Type empties the boxes the new type does not show** (plate size, gripper); before they were kept and still saved.
- **Spelling:** "Pesting Machine" is now **"Pasting Machine"** (the owner, 2026-11-22) in the type list, the list and the form; a machine saved with the old spelling opens as "Pasting Machine" (the server accepts both).
- The hidden "Status is required." rule, unused code and dead properties are removed; the hover hints on Operators and on the Processes cell are removed.
- The server's refusals that belong to one box (speed, times, cost, hours, sizes, calibration, name) show under that box.

### 4. List

- **Before:** wording "Cancel" and "Deleting this machine will cause errors in the backend"; the server's toast "Machine deleted successfully"; no way to activate a machine again; Cancel also shown on an inactive row; the button needed `machine_delete` (the server needs `machine_update`).
- **After:** **Deactivate** icon and popup ("Deactivate This Machine", reasons: Sold or scrapped, Out of service, Created by mistake, Other), toast "Machine deactivated"; the Inactive tab (kept: Active | Inactive) has the green **Activate** icon; Deactivate is hidden on an inactive row; search by code, name, type and department (the server's own).
- **Left as it is:** the server's other machine settings (maximum colours, crew size, labour rate, speed unit, job-worker) are not on this form; the Deactivate icon is shown to admins only, as on every master list.

- **Safety check done:** real Chrome: create (all cases above, Printing / Pasting / Die Cutting), a used name inline, tab-through (no message), edit (Update disabled at load; switch to Lamination removes plate size and gripper; blank name refused; save works), Deactivate → Inactive tab → Activate. Specs machine-master, zz-screen-sweep, list-filters, production-planning, floor-masters pass.

---

## Master: Process Master (list and the process forms)

(File: `modules/master/pages/ProcessMaster/ProcessMaster.jsx`; spec `e2e/machine-master.spec.js` updated for item 2.)

### 1. The list looked smaller than the other master lists

- **Before:** the page sat in its own padded box (16px all round and a background), so it started 16px in from the left and top and was narrower than every other master list; its search box, tabs and "Add process" button were plain Chakra boxes (a square grey search box, a differently shaped button), and its table used the default size text (13px) with other row heights.
- **After:** it starts flush like Machine / Client / Product (same left edge and top, measured in Chrome: the table now starts at x = 216 like theirs), with **the same search bar, the Active | Inactive tabs right after it and the same blue "Add process" button** at the right, the shared table look (header colour, 11px text, row height, left-aligned columns, empty-list text). The rows' **Edit / Deactivate / Activate** keep their buttons (this page's own row actions).

### 2. Validation messages under their boxes (no toast)

- **Outsourced with no job worker:** "Choose its job workers: say which job workers do it, or untick Outsource." under **Job workers** (it was a warning toast); unticking Outsource removes it.
- **Add a process / a process's Name:** "Name is required." (the Add button is no longer greyed out), up to 60 characters, "Emojis are not allowed.", "A process name starts with a letter (e.g. Window patching)."; the server's refusals of the name ("Pasting is a built-in process type already: use it as it is", a name already used) show under the Name box, not as a toast.
- **Standard figures**, the server's ranges, under the box (before they went to the server and came back as a "not saved" toast): Speed a whole number 1 to 1,00,000; Make-ready 0 to 1440 minutes, up to 2 decimals; Make-ready waste a whole number 0 to 1,00,000; Running waste 0 to 100, up to 2 decimals; a figures row needs at least one figure ("Every plant: Give at least one figure."). The messages go when the box is edited.

### 3. Not changed

- The windows' native selects ("Normally done at", the figures' Source, "Add figures for…") stay as they are (the specs drive them); success toasts keep their words.

- **Safety check done:** real Chrome: the page's measurements against Machine, the add-process checks (empty, `1abc`, emoji, a built-in name, a new name added), the process form (outsource with no worker, untick, figure row empty, out-of-range figures, good figures saved), Deactivate and Activate of the new process. Specs machine-master, process-types, rules-routings, zz-screen-sweep pass.

---

## Master: Tools (list and the tool form)

(File: `modules/master/pages/Tools/Tools.jsx`.) The list already shared the other lists' layout and Active/Inactive handling (tabs per kind and Inactive, text Deactivate / Activate on each row), so only the form and a hover hint changed.

### 1. The Save button was greyed out instead of saying what is missing

- **Before:** Save stayed disabled until Code and Name were filled, so the person got no message; every other refusal (a code with spaces, a tool for nothing, UPS `0`, a code already used) came back from the server as a red "Not saved" toast.
- **After:** Save is always available; the messages are under the boxes (nothing is said until Save is pressed; a box's goes when it is edited):
  - **Code** (a new tool): "Code is required."; "Code: capital letters, digits, / _ or - (up to 30 characters)."; a code already used shows under Code ("Printing Plate PP-… already exists").
  - **Name:** "Name is required." (spaces only too), up to 100 characters, no emoji.
  - **Product / Design No.:** "Choose its product and / or give the design number." (a tool is for a product and / or a design number, as the server says).
  - **UPS:** "UPS is a whole number from 1 to 99999." (before `0` went to the server; the box took 4 digits and now 5).
  - **Design No.** up to 50, **Die Type** up to 50, **Reference** up to 100, **Remark** up to 500 characters; emoji refused in each.
- `O’Neil ₹ plate` is kept and saved.

### 2. Hover hints on the list

- The Name, Client and Product cells no longer show a hover hint on the text.

- **Safety check done:** real Chrome: empty Save, bad code, emoji name, spaces-only name, no product / design number, UPS `0`, a valid tool saved, a used code (inline), edit (blank name refused, rename saved), Deactivate and Activate. Specs zz-screen-sweep, process-types, list-filters pass.

---

## Master: Employees (Floor People) (list and the employee form)

(File: `modules/master/pages/FloorPeople/FloorPeople.jsx`; specs `e2e/floor-masters.spec.js` updated for items 1 and the Process Master figures.) The list already shared the other lists' layout and tabs (All | Active | Inactive, text Deactivate / Activate on each row, View popup).

### 1. Validation messages under the boxes, not as toasts

- **Before:** pressing Save on an empty form gave a red toast "Not saved: A person needs a name"; a wrong mobile, a code with odd characters, a code already used all came back from the server as the same toast.
- **After:** under the box (nothing is said until Save is pressed; a box's message goes when it is edited):
  - **Name:** "Name is required." (spaces only too), up to 100 characters, "Emojis are not allowed."
  - **Code** (a new employee, optional): "Code: capital letters, digits, / _ or - (up to 30 characters)."; a code already used shows under Code ("Shop-floor person code … is already used").
  - **Mobile:** "A mobile number is 10 digits, starting 6 to 9." (`+91 97237 38044` and `9723738044` are fine; `12345` and `5123456789` are refused); the box takes up to 16 characters (a +91 number with spaces).
  - A login user already linked to another employee, or an inactive department, is said under that box.
- `O’Neil` is kept and saved.

- **Safety check done:** real Chrome: empty Save, spaces-only name, emoji name, bad code, two wrong mobiles, a valid employee with a code and one without (next number), a used code (inline), View, edit (blank name and a wrong mobile refused, rename and mobile saved), Deactivate and Activate. Specs floor-masters (the mobile, used-code and standard-figures steps now look under the box), machine-master, zz-screen-sweep pass.

---

## Masters: Category and Paper Type (lists and forms)

(Files: `modules/master/pages/Category/Category.jsx`, `CategoryUpdateForm.jsx`, `PaperType/PaperType.jsx`, `PaperTypeUpdateForm.jsx`; shared `Admin/components/TableComponent.jsx`, `CustomAlertDialog.jsx`.)

### 1. Renaming a category could be refused ("A category's code can't change")

- **Before:** on every save the form sent a code worked out from the **name**; the server's code never changes once given, so renaming a saved category (for example `Label` to `Labels`) sent a different code and the server refused it as a red toast. The code box also changed while the name was edited.
- **After:** the code is not sent (the server makes it from the name when the category is created, and keeps it); a saved category's code box shows its own code and stays when the name is changed. Same for a Paper Type (its code follows the name only when the name is changed, as the server does it).

### 2. Size Format: a category now says how many measures its sizes have

- **Before:** the Category form had no way to set it (the server keeps 2 measures "L x B" or 3 "L x B x H"; only "Box" and "Catch Cover" got 3 from their name), although the Product form takes the number of size boxes from it.
- **After:** a **Size Format** box (L x B / L x B x H). A new category's follows its name (Box, Catch Cover: 3) until the person chooses; a saved category shows its own.

### 3. Names and messages

- **Before:** typing deleted `’ “ ” – ₹ © ®` and emoji from the name; the name limit was 50 (Category) while the server allows 100; "Map Paper Type is required." never showed (the rule was in a form the checker did not read, so the server answered with a toast); a name already used came back as a toast; the code needs a letter first ("Give category 123 a code…" from the server); a hidden Status rule.
- **After:** nothing is deleted while typing; only a real emoji is refused ("Emojis are not allowed."); up to 100 characters; the name is trimmed; **"Map Paper Type is required."** shows under the box; a used name shows under the Name box ("Category Box already exists", "Paper type … already exists"); a category name must start with a letter so its code can be made ("Category Name must start with a letter, so its code can be made (e.g. Table Calendar: TC)."); red messages go as the person types; dead properties and the hidden Status are removed. `O’Neil` is saved.

### 4. Lists: Active | Inactive tabs, Deactivate and Activate

- **Before:** Category had a "Deleted" button ("Deleting this category will affect related orders and product mappings"), Paper Type had no way to see or bring back a deactivated one; the server only deactivates.
- **After:** both lists have the **Active | Inactive** tabs, **Deactivate** (popup "Deactivate This Category / Paper Type", reasons: No longer used, Replaced by another …, Created by mistake, Other) and the green **Activate** icon on the Inactive tab; the button needs the update right.

- **Safety check done:** real Chrome: Category create (empty, emoji, a name starting with a digit, no paper type, a used name, Catch Cover with 3 measures, an `O’Neil` name), tab-through (no message), edit (opens with Update disabled and its own code; a rename keeps the code and saves; size format changed), Deactivate → Inactive → Activate; the same for Paper Type (empty, emoji, spaces, used name, rename, tab-through, Deactivate / Activate). Specs zz-screen-sweep, product-specs, list-filters, create-forms (known PO failure only) pass.

---

## Master: Paper (list, form, and the Add New Paper popup)

(Files: `modules/master/pages/Paper/Paper.jsx`, `PaperUpdateForm.jsx` (the popup `PaperFormModal`, used by the Material Requisition screens, is this same form), `Admin/components/TableComponent.jsx`, `CustomAlertDialog.jsx`.)

### 1. Typing deleted characters

- **Before:** Quality, Mill, Finish, Caliper and Packing deleted everything but letters, digits and spaces as you typed (`NS-1`, `A/B`, `S.B.S`, `O’Neil` lost their `- / . ’`), and stopped at 50 characters.
- **After:** nothing is deleted; up to 100 characters (the server's); only a real emoji is refused ("Emojis are not allowed."). `NS-1 A/B O’Neil` as a Quality and `Star-Paper & Co. Ltd` as a Mill are saved.

### 2. Numbers as the server checks them (before: a toast, or a value that was changed)

- **GSM:** a whole number from 1 to 2000 ("GSM must be a whole number from 1 to 2000."); `0` was accepted and the box stopped at 3 digits.
- **HSN Code:** 4, 6 or 8 digits ("HSN Code is 4, 6 or 8 digits."); 5 and 7 digits passed.
- **Size Width / Length (kept required, owner 2026-11-22):** more than 0 and at most 200 inches (508 cm when the paper is in cm): "Size Width must be more than 0.", "Size Width can be at most 200 inches." Before `0` was accepted; typing `1.2.3` was cut on leaving the box to `1.20` without a word, now a second dot is not typed.
- **Purchase Rate:** a number of 0 or more ("Purchase Rate must be a number of 0 or more."; a second dot is not typed).
- **Re Order Qty / Minimum Stock Level:** a whole number of 0 or more, up to 9 digits.

### 3. Units

- **Stock Unit and each Purchase Unit are now lists** of the units the server knows (Sheets, Ream, Kg, g, Ltr, ml, Nos, Pcs, Box, Pkt, Roll, Mtr, Sqm, Set); before they were free text and an unknown one came back as a toast.
- **Purchase unit rows** are checked before sending: "Choose the unit of each purchase unit row, or remove the row.", "Sheets is the stock unit: it needs no conversion.", "A purchase unit is listed twice.", "1 Ream must be more than 0 Sheets: give its factor."
- **Purchase Rate per "Kg":** Kg was always offered, but the server refuses a rate unit the paper does not hold; now "Add Kg to the purchase units (with its factor) to price per Kg." is said under the box (when the paper has purchase units but no Kg).

### 4. Messages under their boxes, and tidy-up

- The server's refusals that belong to one box (HSN, GSM, a size side, a unit, the rate, the stock level) show under it, not as a toast; red messages go as the person types.
- The values are trimmed; the hidden "Status is required." rule, the unused properties on the boxes and the unused older "rate type" (the server does not keep it) are removed.
- **Left as it is:** the soft orange "Saved already as … Use that spelling" note for a spelling variant of the Quality (the server has no duplicate rule on quality, GSM, size and mill).

### 5. List

- **Before:** the old "Deleted" button and "Deleting this paper will cause errors in the backend" (the server only deactivates and has no delete); search by quality and mill; the button needed `paper_delete`.
- **After:** **Active | Inactive** tabs, **Deactivate** (reasons: No longer bought, Replaced by another paper, Created by mistake, Other), the green **Activate** icon on the Inactive tab, search by quality, mill and finish, the update right for the button.

- **Safety check done:** real Chrome: create (every case above: odd characters kept, emoji, GSM 0 / 2001 / 2000, HSN 12345 / 4810, size 0 / 1.2.3 / 201, rate, the four purchase-unit mistakes and a good Ream row, Kg rate without a Kg unit), tab-through (no message), edit (Update disabled at load, mill saved with `/`), Deactivate → Inactive → Activate, search. Specs paper-size-unit, paper-picker, other-materials, mr-page-edit, zz-screen-sweep pass.

---

## Master: Ink And Chemical (list and form)

(Files: `modules/master/pages/InkAndChemical/InkAndChemical.jsx`, `InkAndChemicalUpdateForm.jsx`, `Admin/components/TableComponent.jsx`, `CustomAlertDialog.jsx`.)

### 1. Two of the Unit Symbol choices were refused by the server

- **Before:** the Unit Symbol list offered **Liter** and **Gram** (and ML); the server's units are `Ltr`, `g` and `ml`, so choosing Liter or Gram and saving gave a red toast `Unknown unit "Liter" (use one of: …)`. An ink counted in litres or grams could not be created.
- **After:** the list is Kg, **Ltr**, **g**, **ml**, Nos (the server's own spelling); a saved ink with the older spelling opens as the server's unit, and Update stays disabled until a real change. Tested in Chrome: an ink in Kg, Ltr, g, ml and Nos was created; an ink in ml was opened and saved.

### 2. Item Code is the server's to give

- **Before:** Item Code was required (a person had to invent one) and stayed editable on Edit, where the server refuses any change ("An item's code can't change").
- **After:** **optional** on a new ink ("Left blank: the next code": the server gives INK00010 …); a typed one: capital letters, digits, / _ or - up to 30 characters ("Item Code: capital letters, digits, / _ or - (up to 30 characters).") and a used one shows under the box ("Item code INKX… is already used"); read-only on Edit.

### 3. Typing no longer deletes characters; limits as the server's

- **Before:** Material Quality deleted everything but letters and digits (`Cyan-5/Pro. 1` became `Cyan5Pro1`) and stopped at 25; Material Name and Packing stopped at 50 and only deleted emoji pairs.
- **After:** nothing is deleted; Material Name, Material Quality and Packing up to 100 characters (the server's); only a real emoji is refused ("Emojis are not allowed."). The Packing box now says what it takes: "What one pack holds, e.g. 20".

### 4. Numbers and units

- **HSN Code:** 4, 6 or 8 digits ("HSN Code is 4, 6 or 8 digits."); 5 and 7 passed.
- **Density / Purchase Rate / Minimum Stock Level / Reorder Quantity:** a number of 0 or more (a second dot is not typed; "Density must be a number of 0 or more, up to 4 decimals."); a number cannot be longer than the field allows.
- **Stock Unit and each Purchase Unit are lists** of the server's units (free text before; an unknown one came back as a toast); the purchase unit rows are checked before sending: a blank unit, the stock unit itself, a unit twice, a factor of 0, each with its own message under the box.

### 5. Other

- The server's refusals that belong to one box show under it (not a toast); red messages go as the person types; values are trimmed; the hidden Status rule and the unused properties are removed.

### 6. List

- **Before:** the "Deleted" button, "Deleting this Ink And Chemical will cause errors in the backend" (the server only deactivates), search by id, name and supplier, the button needed `inkAndChemical_delete`.
- **After:** **Active | Inactive** tabs, **Deactivate** (reasons: No longer used, Replaced by another material, Created by mistake, Other), the green **Activate** icon on the Inactive tab, search by material name and item code, the update right for the button.

- **Safety check done:** real Chrome: create (all cases above, a typed code and its duplicate, bad code, HSN, density, rate, three purchase-unit mistakes and a good Pkt row), tab-through (no message), edit (read-only code, quality saved with `/`), Deactivate → Inactive → Activate, search by code. Specs stock-sections, zz-screen-sweep, other-materials, list-filters pass.

---

## Inventory: Material Requisition (owner 2026-11-22)

Files: `MaterialRequisitionForm.jsx` (new MR), `MaterialRequisitionDoc.jsx` (the MR's page), `components/mr/mrForm.js` (shared checks).

### 1. Lines of an un-ticked Item Type

- **Before:** un-ticking an Item Type only hid its tab; its lines stayed in the MR, were **saved**, and could block Save with an error nobody could see.
- **After:** un-ticking removes the type's lines. If a line has something typed in it, a confirmation asks first ("Remove Paper? The line you filled in under Paper will be removed", Cancel / Remove); empty rows go without asking.
- **Also:** one click on an Item Type toggles it once (the box and the row no longer both react).

### 2. Quantity

- **Before:** only "more than 0" was checked; Sheets `2999.5` and `20000000` went to the server and came back as a toast.
- **After:** the server's rules, before sending: more than 0, at most 1,00,00,000, and the decimals the unit keeps (Sheets, g, ml, Nos, Pcs, Box, Pkt, Roll, Set whole; Mtr 2; Ream, Kg, Ltr, Sqm 3). Shared (`quantityProblem`): the new MR form and the MR page. Example: "Qty must be a whole number in Sheets".

### 3. Messages of a line

- **Before:** a line's problem showed only in one red alert above the grid ("Maplitho: Quantity must be greater than 0 (and 2 more)"); it stayed after the fix and, after a row was removed, pointed at the wrong row.
- **After:** the message is under that line's Qty box; it goes when the lines change (edit, add, remove, tick/un-tick). The alert above the lines is only for "At least one complete item is required".

### 4. Extra material (supplementary) reason

- **Before:** Reason and "Why is it needed?" were marked required but not checked; blank went to the server.
- **After:** both are checked on Save, with a message under each ("Choose why extra material is needed", "Say why it is needed").

### 5. Server refusals

- **Before:** a past date, a duplicate line or a quantity the server refused came as a toast.
- **After:** a date refusal shows under Required Date; a line refusal shows in the alert above the lines (new MR form, and the MR page while editing). Anything else stays a toast.

### 6. Required by, typed in the past (MR page)

- **Before:** the picker greyed past days, but a typed one passed the check and the server refused it with a toast.
- **After:** "Required by can't be in the past" under the date on Save / Submit.

### 7. Leaving the new MR form

- **Before:** Cancel / Back / a link dropped everything typed without asking.
- **After:** "Discard changes?" when something was entered (nothing asked on an empty form, or after the MR is saved).

### 8. Fields the server does not keep (new MR form and MR page)

- **Before:** the server keeps only a line's item, quantity, unit and specification. A line's **Remarks**, a film's **type** and **width** and an "other" item's **description** were accepted and then lost (an MR saved with them came back empty).
- **After:** a film's type and width and an "other" item's description go into the line's **specification** (e.g. "BOPP · 500 mm"), which is kept and shown; the dead **Remarks** column is removed from the Ink, Films, Packing and Other tables of the new MR form.
- The line "Remarks" box in the MR page's row detail was removed in the second round (section 13).

### 9. Department list

- **Before:** with no departments in the master, the form offered a built-in list (Pre-Press, Printing …); a name with no department of that name was dropped by the server, so the MR was saved with no department.
- **After:** only the Department master's departments are offered.

### 10. Required Date typed in the past (new MR form)

- **Before:** the picker greyed past days; a typed one reached the server and came back as a toast.
- **After:** "Required Date can't be in the past" under the date on Save.

### 11. Rows keep their own state

- **Before:** rows were keyed by their place, so after removing a row the typed state (open search text) of the rows below could shift.
- **After:** each new row has its own key (new MR form).

### 12. Smaller

- Item name, specification and description boxes of the new MR form stop at 200 characters; the line's decision reason (Review) stops at 500.
- The "Locked · from Job Card" badge no longer has a hover hint (its text says it).
- **Submit from the MR list:** the success toast no longer depends on the response's shape (it could be skipped).

### 13. MR page: the second round (owner 2026-11-22, items 1 to 10 of the remaining list)

- **Cancel while editing (done):** with something changed and not saved, Cancel asks "Discard changes?" (Keep editing / Discard); with nothing changed it just closes. Specs journey/01-mr and mr-page-edit click Discard.
- **Decision messages (done):** a line's problem in the Review decisions (reason too short, approve more than asked …) shows under that line only; the "Check the decisions" toast is gone and the page scrolls to the lines. Specs journey/02-review and 11-edit-decisions look for the text on the line.
- **Line Remarks in the grid's row detail (done):** the box is removed (the server keeps no line remarks). The pencil opens only for rows that have something to edit: a paper with no master (type, length, width, GSM) and an ink (item code, specification); films, packing and other rows have no pencil.
- **Row keys in the MR page's grid (done):** a new row has its own key, like the new MR form.
- **Dead code (done):** the whole-MR Approve/Reject handler of the MR page was never reached (the dialog only opens as "lines"); removed. The line-by-line decision is the only one, as before.
- **Submit from the MR list (no change needed):** a missing item, department, date or urgency there is a toast because the list has no field to show it under.
- **Rejected count on the list (checked):** each status button's count equals its list (Draft 3 = 3 rows; the others 0 = 0 on the demo data); a partly rejected MR is covered by the spec "status buttons after the search bar show only that status".

- **Item Type box (new MR form) is now the shared multi-select (`CustomMultiSelect`):** it was a hand-built menu. (1) **Tab did not work:** after choosing a type the list stayed open and Tab did nothing; the shared dropdowns close on Tab and move on (Tab then goes to the chip's ×, then Remarks, as on the Category page). (2) **Look:** its border, red error ring, focus ring and the blue row highlight are the other dropdowns'. Un-ticking still asks first when the type has lines with data (one question when several are removed). Checked in Chrome: Enter opens, click or arrow keys pick, Tab closes and moves on; the colours of Department, Urgency and Item Type match; specs (47 MR / screen-sweep specs) pass.
- **Remarks (new MR form)** still has its own white bordered look; its border colours now follow the shared select (`#e2e8f0`, hover `#cbd5e0`, theme focus ring). Whether it should be the grey-filled `CustomInput as="textarea"` like the other text boxes is open (the "Why is it needed?" box has the same question).

### 14. Toasts of the MR pages: two lines like the other modules (owner 2026-11-22)

- **Before:** several MR toasts were one bold line with no description ("MR submitted for approval", "Saved", "Material Requisition created successfully", "Job Card data loaded …"); the other modules show a title and the message under it. An error toast on the MR list and on the new form showed only the reason as its title.
- **After:** every MR toast is a short title (what happened) and a description (the detail, with the MR number):
  - MR list, Submit: **Submitted** / "MR-2026-0002 was sent for approval"; failure: **Not submitted** / the reason.
  - New MR form: **Saved** / "MR-… was saved as a draft"; **Job Card loaded** / "Review the items, then save the requisition."; **Job Card not loaded** / the reason; a refusal: **Not saved** / the reason.
  - MR page: **Saved** / "MR-… was saved"; the decisions, review and rejected-items toasts always have a description (the server's words, else a fallback).
- **Look:** unchanged (it is the app's one toast: teal success, dark grey error, orange warning, top right, 13px). Measured in Chrome: solid `rgb(27,197,189)`, fully opaque, 300 px, title 600 weight; the toast in the owner's screenshot is the same toast seen zoomed and mid-fade.
- **Title wording:** titles say what happened, as the project's lint rule (`eslint.config.js`, messages standard) requires for inventory; never "Success" / "Error".
- **Not done yet:** the one-line toasts of the other inventory pages (PO, GRN, Issue, Adjustment, RFQ …) and whether inventory should use Master's generic "Success" / "Error" titles: waiting for the owner's decision.
- **Safety check done:** Chrome (list Submit, measured the toast); specs journey/01-mr, 02-review, mr-page-edit, supplementary-mr, job-card-mr, aggr-mr-to-grn-journey, mr-line-review pass (34).

### 15. Toasts of the other inventory pages: two lines too (owner 2026-11-22)

- **Before:** 52 toasts on the PO, GRN, Material Issue, Stock Adjustment, Vendor RFQ forms and lists, the PO / RFQ supplier panels and the Purchase Return page were one bold line ("Adjustment approved successfully", "Failed to save GRN", the server's reason alone …).
- **After:** each has a short title that says what happened and the old wording as the description: **Submitted / Approved / Rejected / Posted / Issued / Recorded / Uploaded / Saved / Created / Updated** for successes; **GRN not saved, Not issued, Not submitted for QC, PO not sent, MR not loaded, PO not loaded, RFQ not saved, Adjustment not loaded, Not done** … for refusals; **Nothing left to issue / Nothing left to order / Add an item** for warnings. Nothing in the app now shows an inventory toast without a title (checked by a scan of every `showSuccess / showError / showWarning` call in `modules/inventory`).
- **Not done:** the "Success" / "Error" titles of Master (the project's lint rule forbids them in inventory); no page's behaviour changed, only the words of its toast.
- **Specs:** `create-forms:13` and `break/05-roles:182` pick the Item Type with a forced click on the shared multi-select (it draws its label over the box; a real mouse click works). 100 of 104 related specs passed; of the other 4, `create-forms:61` (PO form) and `supplier-links:55` (return link) fail on the unchanged code too, `journey/03-rfq:75` passes when run alone (it was a slow run), and `create-forms:13` is the one fixed above.

### Not changed, for discussion (a doubt remained after reading the code)

- **Cancel a draft asks for a reason of 5 characters** (the server needs none for a draft): a reason is useful in the activity, and a spec expects it. Say if the owner wants it optional.
- **Native selects in the MR page's grid (Type, Unit, Film type) and the row reset when the Type changes:** the grid is a shared design; an item belongs to its type so the row must start again (the quantity is kept). Replacing the selects is a design change, not a fix.
- **Hover hints on the MR page's column headings (Available, Projected, To RFQ):** the owner's rule is to remove hover hints, but these explain figures that are explained nowhere else.
- **Approved quantity of a review decision and the unit's decimals** (2.5 Sheets): the server accepts it; refusing it here would be a new business rule on the Review screen.

### Not changed (decided)

- **Header Remarks** has no length limit: the server has none, and a pasted long text must be kept whole (a spec checks it).
- Messages keep their wording without full stops ("Requesting Department is required"): a spec checks them.

- **Safety check done:** real Chrome: tick/un-tick with and without data (Cancel keeps, Remove removes), quantity 0 / -5 / 2999.5 / 20000000 / 100, errors going on edit, a real Save, leave guard (Keep editing / clean form), MR page: past date, 2999.5, fixed save. Specs journey/01-mr, 02-review, 11-edit-decisions, mr-line-review, backward-to-review, supplementary-mr, job-card-mr, mr-page-edit, break/04-forms, low-stock-mr, order-increase, jmd-review, issue pass (create-forms:61, the PO form, fails on the unchanged code too); after the second round also rfq and zz-screen-sweep. In Chrome: Cancel with a change (Keep editing keeps the typing), no pencil on a films row.

---

## Inventory: Review (Inventory › Review, the approver's list and the MR in review mode) (owner 2026-11-23)

Reviewed in Chrome (list, tabs, decisions, reasons, bulk actions, Tab order) and against the server. No code changed.

### Decided: kept as it is

- **The approved quantity is the approver's final call (owner decision).** The approver may approve less than asked (even a part of a unit such as 12.5 Pcs) and send only that for RFQ, and raise it later from the same screen if it is not enough. This is flexible on purpose; the Review page does not apply the "whole number for this unit" rule that the new MR form applies to what the requester types. (Checked: the server accepts it and carries it to the RFQ.)
- **Submit decision stays disabled until every line has a decision** (by design; "Tick items to decide them together" is on the page).

### Works well (checked)

- List: tabs and counts equal the rows; empty tabs say "No records found"; the department shows for fixed values; same columns as the MR list.
- Decisions: errors under the line only (no toast, since section 13), cleared as the person types; more than asked, 0 and negative are caught; bulk "Select all" then "Reject selected" gives each line its own reason box; the confirm dialog gives the summary ("1 approved, 2 rejected"); Tab order goes Approve, Hold, Reject, row details, next line.

### Left open (small; waiting for the owner)

- The reason messages ("Give the reason for rejecting it" / "… for approving less") do not say the rule is **at least 5 characters**, so "ab" looks like no reason was given.
- The reason box accepts emoji (the master forms do not) and cuts text over 500 characters silently.

---

## Top bar: WhatsApp (connect by QR, groups) (owner 2026-12-05)

(Files: new `Admin/components/WhatsAppConnect.jsx`, `api/services/whatsappWeb.service.js`; `Admin/components/topbar/Breadcumb.jsx` shows it. The backend side: `backend/src/integration/whatsapp/web/` and `backend/src/compat/inventory/whatsapp/`. **Not committed.**)

### 1. A WhatsApp icon next to the bell, with a popup

- **Before:** nothing on the screens: the server could only send WhatsApp through Meta's official API (off on this server).
- **After:** when the server is set to WhatsApp Web (`WHATSAPP_TRANSPORT=web`) and the user may change settings (`inventorySettings_update`; the Super Admin has it), a **WhatsApp icon** sits left of the bell, with a small dot: green connected, red not connected. Otherwise (Meta, off, or no right) **nothing shows**, and no error or toast either (checked on the demo server: no icon, no console error, bell unchanged).
- The popup follows the connection while it is open:
  - **Not connected:** text and a **Connect** button (a refusal, e.g. "Chrome is missing", stays red under the text until the next click).
  - **Starting:** "Starting WhatsApp… this takes a few seconds".
  - **Scan:** the **QR code** with "WhatsApp → Linked devices → Link a device"; it refreshes itself.
  - **Connected:** "Connected as <name> (+<number>)" and the **groups** of that number, each with a **copy icon** (copies the group's id and says "Copied"), a search box, and a reload icon. The id is what goes in the supplier's / vendor's "WhatsApp group" (next step).
  - **Disconnect** (red button): asks first ("WhatsApp is logged out of this number: messages stop … the linked device is removed from the phone"), then logs out; the next connection asks for a scan again.
- **Why:** the owner wants to link and unlink WhatsApp from the ERP itself, and to pick a group from a list instead of typing ids.
- **Safety check done:** real Chrome on the demo app with the server's WhatsApp replies mocked in turn: every state above, search, copy (clipboard holds the id), Cancel keeps it connected, Disconnect logs out, a refused Connect keeps its message. Specs smoke, home, mr-page-edit, fix-ui, own-rights and zz-screen-sweep (100 screens, 0 problems) pass. Not done yet: a real scan with a real phone through this popup.

### 2. "WhatsApp Group" on the Supplier and Vendor masters (owner 2026-12-05)

- **Before:** a supplier had a WhatsApp number and an agreement ("The supplier agreed to receive RFQs and POs on WhatsApp"); a vendor had neither, so nothing could go to a vendor on WhatsApp.
- **After:**
  - **Supplier form:** a new **WhatsApp Group** box under the WhatsApp Number ("Copy it from the WhatsApp icon at the top. With a group, RFQs and POs go to the group, not the number.").
  - **Vendor form:** the same **WhatsApp Group** box and the **WhatsApp messages** agreement tick (the vendor form had none).
  - **The id is checked** under the box: digits, then the group suffix, as the popup copies it ("Paste the group id copied from the WhatsApp icon at the top …"); spaces typed or pasted in it are dropped.
  - **The agreement** can now be given with a group and no number ("Enter the WhatsApp number or group the supplier agreed to." when it has neither).
  - **Sending:** a supplier / vendor with a group and its agreement gets its RFQ and PO **on the group** instead of the number (WhatsApp Web only; Meta's API refuses a group message plainly). Without a group nothing changes: the number, as before. The send dialogs count a group as "has WhatsApp" ("No WhatsApp number or group" otherwise).
- **Backend (needs the migration `0158_supplier_whatsapp_group.sql`, one new column on `suppliers`):** the Supplier and Vendor masters are the same table, so both use one field; the group is in the RFQ's and PO's supplier data the dialogs read; the message log shows the group id as the recipient. A test server's allowed list (numbers) still refuses a group message, so a test server never reaches a real group by mistake.
- **Safety check done:** real Chrome on the demo app: a bad id is refused under the box with nothing sent; spaces are dropped; a good id with the agreement saves on a supplier and on a vendor, and shows again after reopening with the tick on. Backend tests (new `whatsapp-group.test.ts`, vendor and supplier cases in `compat-masters.test.ts`) pass.
- **Needs the owner:** the migration must be run on the real database before the backend is restarted with this code (`npm run build`, then `npm run db:migrate` with the owner's `MIGRATION_DATABASE_URL` and `APP_DB_ROLE`).

### 3. The words of the WhatsApp Web messages: the approved templates (owner 2026-12-05)

- **Before (earlier today):** WhatsApp Web messages used sentences written by the developer.
- **After:** each of the 11 messages reads exactly as the approved Meta template of the same name, copied by the owner from the WhatsApp Manager (e.g. "Dear {{1}}, {{2}} requests your quotation for RFQ {{3}}. Items: {{4}} Please submit it before {{5}}. …"), with the values in place. WhatsApp Web has no button, so the link goes on a new line under the words for the five templates that have a button (RFQ request, reminder, deadline changed; PO order, revised); the two that say "using the button below" now say "using the link below". The others carry no link. The company is the value the ERP gives (the letterhead name), so the messages already name Parth Offset, not another company.
- **Still the owner's:** the wording lives in `backend/src/integration/whatsapp/web/whatsapp-text.ts`; changing a sentence is a code change (an editable Settings text is a later option). Meta's own templates (the `_v2` names in the account) are untouched.

### 3a. WhatsApp round of 2026-12-07 (owner)

(Replaces the group box of section 2 and the group list of section 1.)

- **Message layout:** the 11 WhatsApp Web messages are laid out as the owner's phone shows the approved templates: "Dear <name>," on its own line, short paragraphs, "Total:" / "Deliver by:" on their own lines, an italic **Purchase team** footer, and for the five with a button its label in bold ("Submit quotation", "View & confirm order") with the link under it. **Real buttons are not possible on WhatsApp Web** (the library marks them deprecated) and a link cannot be hidden behind words. The company's name is the company record's ("Parth Offset Pvt Ltd" in the real database): not written in the code.
- **WhatsApp Group is a dropdown** (Supplier and Vendor forms; new `modules/master/components/WhatsAppGroupSelect.jsx`): **before**, the person pasted the group's id; **after**, they choose the group by name (searchable; two groups of one name show the end of their ids; the choose-nothing row clears it) and the id is saved with the form. A kept group still shows when WhatsApp is not connected ("Saved group (…2222)") with the reason under the box; opening the box then reads the list again.
- **The top bar's WhatsApp popup** no longer lists groups: connect / QR, then "Connected as …" and **Disconnect** only.
- **Rights:** the group list (`GET /compat/admin/whatsapp-web/groups`) is now also for who may make or change a supplier (`GROUP_READERS`), so they see the names of the linked number's groups; status, connect and disconnect stay with "change settings".
- **Also:** `.wwebjs_cache/` is git-ignored; the "owner's emails only" test skips the connected login folder and that cache (it crashed on Chrome's socket there once WhatsApp was connected).
- **Safety check done:** real Chrome on the demo app (WhatsApp replies mocked): choose, save, reopen on both forms; not connected; the popup shows only Disconnect. Backend 584 tests (one file, gst-parity, fails as before), then the 40 rights tests after the last change. Browser specs smoke, own-rights, list-filters, zz-screen-sweep (100 screens, 0 problems) pass.

### 3b. "The browser is already running" (2026-12-07)

- **Before:** a backend that was killed, crashed or restarted by `--watch` could leave its hidden Chrome running. It kept the login folder, so Connect failed with "WhatsApp Web could not start: The browser is already running for …/session-client-one" until someone found and killed the process by hand.
- **After:** before connecting, the backend closes such a leftover itself (`backend/src/integration/whatsapp/web/leftover-browser.ts`) and keeps the saved login. Only a leftover: the browser named by the folder's own lock, on this machine, whose command line is on that folder, and that no running backend owns (`owner.pid`). A second backend that is still running is not touched: it is told "another running backend is using WhatsApp: stop it first".
- **Safety check done:** `test/whatsapp-leftover.test.ts` (orphan closed; running owner, unrelated process, other machine untouched). Real Chrome in a temporary folder: a force-killed backend left one browser; the next connection closed it and reached the QR; none left after.

### 3c. An RFQ reminder and a new deadline go to the supplier's current WhatsApp group (owner 2026-12-07)

- **Before:** the reminder and the new-deadline notice went on WhatsApp to the address that got the first RFQ. A supplier's group changed in the master was ignored for RFQs already sent (seen: changed at 18:33, the 18:34 reminder still went to the old group).
- **After:** both go to the supplier's group, else its number, **as the master has it now**, with the same quote link. A supplier whose agreement is unticked gets nothing on WhatsApp (logged as skipped: "The supplier no longer agrees to WhatsApp messages"; the existing email fallback applies).
- **Unchanged:** email still goes where it went; the **withdrawal** notice and the PO's own notices (hold, cancel …) still go where the first message went.
- **Note:** moving a supplier to another group sends that group the supplier's live quote link at the next reminder.
- **Safety check done:** four new cases in `test/whatsapp-group.test.ts` (new group, group removed, agreement withdrawn, new deadline); mailer, deadline, PO reminder, allowed-list and webhook tests pass (one debit-note PDF test fails as it did before this work).

### Found, not fixed: the supplier's PO link has no page (was so before this work)

- The screens have a page for the **quote** link (`/vendor-quote/...`) but **none for the PO link**: `/vendor-po/<company>/<token>` (the WhatsApp button / WhatsApp Web) and `/public/purchase-order/<company>/<token>` (the email's link) both end on the **staff sign-in page**. The backend has the data (`GET /api/public/purchase-order/:company/:token` and `/pdf`). The spec `supplier-portal.spec.js:11` fails for this reason. Needs the owner's decision: build the page.

### 3d. WhatsApp Web: messages and connection made reliable (owner 2026-12-11)

**Messages**
- **While disconnected.** Before: the message was skipped (or given up after about 10 minutes) and never sent. After: it waits, tries every minute and goes by itself on connect. After a whole day it is marked failed.
- **"Sent" when nothing arrived.** Before: a group the connected number is not in was recorded as sent. After: failed, with the reason.
- **A stuck message.** Before: it held every later message, email too. After: it is given up after 60 seconds and marked "check the chat before sending it again" (not repeated by itself, so nobody gets it twice).
- **Email backup.** Before: only with Meta's API. After: an RFQ or PO that WhatsApp Web could not send is emailed once, when the supplier has an email and email is on.

**Connection**
- An internet drop or a dead browser is noticed (checked every 30 seconds) and it reconnects by itself. Logged out from the phone is not retried: scan again.
- "Starting…" gives up after 2 minutes; Disconnect works while it is starting; a double click on Connect opens one browser.
- A QR that was never scanned (or a first start that failed) leaves nothing behind: before, Connect could keep failing after a restart. A browser that closes while the QR shows is noticed.
- An error thrown inside the WhatsApp library no longer stops the backend (a safeguard; the crash was never reproduced).
- On the live server the login is kept in `shared/whatsapp-session`, so an update does not log it out (`deploy/run-api.sh`, `deploy/README.md`). **Not checked on the server yet.**

**Screens**
- RFQ and PO pages say "Waiting for WhatsApp to connect", "Not sent on WhatsApp: <reason>", "Not sent on WhatsApp: tick the agreement on the supplier" and "Not emailed: email is off on this server" (before: "No email address" even when the supplier had one).
- A PO sent to a group says "Sent to the WhatsApp group". Send again on WhatsApp while disconnected says why instead of claiming it was sent.

- **Safety check done:** `backend/test/whatsapp-reliability.test.ts` (16 cases, fake WhatsApp client); real Chrome with a throwaway folder: double click, Disconnect on the QR and while starting, browser killed, server stop, no browser left behind. Full backend run: 4 tests fail outside this work (debit-note PDF, pincode lookup, storage-policy sort order, one speed test that passes alone) and `gst-parity` needs the old app. A real send with the phone is the owner's to check.

### 4. Still to do for WhatsApp Web

- A Settings choice (radio) between Meta's API and WhatsApp Web; until then the choice is `WHATSAPP_TRANSPORT` in `.env`.
- Replies from the group (Yes / No): paused by the owner.
- A real send from the ERP to a real group, through the popup's connection (everything so far was tested with a fake client or mocked replies; one real "WhatsApp testing" message went through the earlier test bridge).

---

## Open questions for the owner (kept here, not decided; 2026-11-23)

These came up while working on the Inventory module. Nothing below is changed in the code yet.

### Q1. Toast titles: Master's "Success" / "Error" or what-happened titles?

- Master, Order Received and Sales Order Booking show a generic title and the message under it ("Success" / "Created successfully", "Error" / the reason).
- Inventory shows a title that says what happened ("GRN not saved", "Submitted") and the detail under it. The project's lint rule (`eslint.config.js`, messages standard in `backend/docs/erp-ui-analytics-plan.md` section 4b) forbids "Success" / "Error" in inventory, manufacturing, production and shared.
- **Done meanwhile:** every inventory toast now has a title and a description (sections 14 and 15), so they have the same two-line shape as Master.
- **Decision needed:** keep what-happened titles (nothing to change), or use Master's generic titles in inventory (relax the lint rule, update the doc, change the titles).
- **Other modules** (process approval, shared popups) still have some one-line toasts; they were not touched.

### Q2. View and edit of the Inventory pages, like Order Received / Sales Order Booking / Job Card Scheduling

- **Wanted by the owner:** View = a read-only popup with no actions; Edit = opens straight to the page with every action button; the action buttons in exactly the same colours and style as Order Received and Sales Order Booking (Update / Cancel in a bar at the bottom); for every inventory page.
- **How it is now:** the 10 document pages (MR, Vendor RFQ, Quotation Review, PO, GRN, Quality Check, Material Issue, Stock Adjustment, Purchase Return, Debit Note) open full screen from the list; Edit is a button on that page which then shows Cancel / Save / Submit; workflow actions (Submit for approval, Cancel this MR, Send for RFQ, Take back, Approve, Reject, Post …) are in the page header and menus (`DocHeader`, "UI standard §3.1"). Many specs click those buttons.
- **How the reference pages work:** `ListingLayout` has a `ViewComponent` (a form shown in a "View Details" popup, read-only, `onClose`, `onSaved`); Edit navigates to the form page (`updateurl`) with the form's own buttons.
- **Proposed plan (not started):** page by page, MR first as a pilot: (1) a read-only popup for the View icon, no actions; (2) Edit opens the MR page with all actions in one bar at the bottom, styled as Order Received; (3) update the MR specs; show the owner; then the other nine pages, each with its specs.
- **Questions to answer first:**
  1. **Review and Quotation Review** are approval screens (the approver decides line by line). Should Approve, Reject and the line decisions move into an edit page too, or stay on those screens?
  2. **Links from other pages** (the Connections panel, a Job Card's MR, notifications) open the document page now. Should they open the read-only popup, or go to the edit page?
  3. **What the popup shows:** the fields and lines only, or also the workflow bar, the timeline / activity and the connections?
  4. **Who sees Edit:** a document that is no longer editable (approved, closed, cancelled) has no Edit. Where then do its actions (Cancel, Close, Re-open, Send for RFQ, Issue, Create PO …) go?
  5. **Specs:** a large part of the e2e specs click the document page's header buttons; they would be rewritten page by page with the change.

---

---

## Template for the next entry

```
### N. <short title>

- **Field:** <field name or "none">
- **Before:** <what happened, with an example>
- **After:** <what happens now>
- **Why:** <the reason>
- **Safety check done:** <what we searched or tested so nothing else broke>
```
