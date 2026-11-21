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

### Checked, no change needed

- Tab leaves every dropdown; PDF upload type error ("Only a PDF can be uploaded") shows; the Complete-without-PDF dialog asks a reason of at least 5 characters and says so inside the dialog; the Gang Job Cancel dialog (reason of at least 3).
- Not run: the Gang Job approval path, because its checks need the PDFs read (Ghostscript is not installed on this Mac); `gang-jobs.spec.js`, `job-sheet-ink.spec.js` (49, 79) and `job-sheet-quantity.spec.js` (101) fail for that reason only.

---

## Art Work: the Designer list

- **Before:** the Designer dropdown on Art Work was empty for a user whose role is named "Designer".
- **Cause (not a bug in the page):** the list is the users whose role holds the **Art Work Update** right, not users whose role is named Designer (owner decision 2026-10-31). A role named Designer with only Art Work Read gives no designer; with Update it does (checked: both cases, in the Users picker the server answers).
- **After:** an empty list now says "No designer yet: give a role the Art Work Update right, then assign it to a user." in all four Designer dropdowns. The rule itself is unchanged.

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
