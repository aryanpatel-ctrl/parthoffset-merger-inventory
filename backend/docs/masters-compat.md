# Order masters: current app → platform

For the compatibility layer that will let the current frontend talk to the platform. For each master: the current
app's API path and field names, the platform's, and what the current frontend sends that the platform does not keep.
Current app: `main:backend/modules/master/**` (routes mounted under `/admin`). Platform: `src/modules/masters/**`.

## Common to all five

| | Current app | Platform |
|---|---|---|
| Paths | `/admin/<singular>`: `/admin/client`, `/admin/product`, `/admin/category`, `/admin/paper-type`, `/admin/order-mode` | `/admin/<plural>`: `/admin/clients`, `/admin/products`, `/admin/categories`, `/admin/paper-types`, `/admin/order-modes` |
| Create / read / edit | `POST /`, `GET /:id`, `PUT /:id` and `PATCH /:id` | `POST /`, `GET /:id`, `PATCH /:id` (no `PUT`) |
| Status | `status` (0 / 1) in the create and edit body; create always saves 1 whatever is sent | `POST /:id/status` `{ status: 0 \| 1, reason? }`; not taken from the create / edit body |
| Delete | `DELETE /:id?reason=…`: soft delete (status 2), refused while open documents use the record; "Deleted" tab (`?status=2` / `?status=deleted`) | No delete: deactivate (`status: 0`) with a reason. Nothing is ever status 2 |
| Ids | `_id` (ObjectId); links are ObjectIds or populated objects | `id` (UUID); links are `<name>Id` fields, plus a small summary object where useful |
| Envelope | `{ status, message, data }`, errors `{ status: false, message, errorFields? }` (400 for every refusal) | `{ status, message, data }`, errors `{ status: false, message }`: 404 not found, 409 duplicate, 422 invalid, 403 no right. No `errorFields` |
| List query | `page`, `limit` (≤ 100), `search`, `sort` (list pages send `-updatedAt`), `filter` (JSON), `status` (default: active **and** inactive; `all`; `0`; `1`), `populate`, `join` | `page`, `limit` (≤ 200), `q`, `status` (default: **active only**; `0`; `all`), plus the filters named below. Always sorted by name. No `sort`, `filter`, `populate`, `join` |
| List answer | `data: { data: [...], pagination: { total, page, limit, totalPages, hasNextPage, hasPrevPage } }` | the same shape |
| Dropdowns | `GET /dropdown` (active; `status=all` adds inactive; up to 5000 rows; light fields) | none: the list (`limit` ≤ 200, more pages beyond) |
| Rights | list, `/dropdown`, `/next-code`: any signed-in user; `GET /:id`: `<x>_read`; create / edit / delete: `<x>_create` / `<x>_update` / `<x>_delete` | list and `GET /:id`: `<x>_read`; `next-code`: `<x>_create`; create: `<x>_create`; edit and status: `<x>_update`. Same names (`client_read`, `paperType_read`, `orderMode_read` …); `<x>_delete` is not used. Roles that only took orders need the `_read` rights now |
| Edit reasons | `editReasons` / `_editReasons` / `reasonForEdit` / `editReason` (logged as plate logs) | `reason` in the `PATCH` body, kept on the change document |
| Who / when | `createdBy`, `updatedBy` (populated users), `createdAt`, `updatedAt` | `createdAt`, `updatedAt`; who changed what: `GET /admin/documents/:id/changes` |
| Duplicate check on blur | `POST /admin/custom-api/existingField { collection, field, value, objectId }` (any field, a warning only) | none; a list with `q` finds the same name, GSTIN, email or code |

## Paper type

`/admin/paper-type` → `/admin/paper-types`. Rights `paperType_create`, `paperType_read`, `paperType_update`.

| Current | Platform | Notes |
|---|---|---|
| `name` | `name` | Now unique per tenant (spaces and case ignored), active or not: "Paper type Art Paper already exists". The current app does not check |
| `code` (`PARPT-AP`; the form sends its own preview) | `code` (`AP`) | Without the `PARPT-` prefix: the layer adds it for the screens and strips it on the way in. Worked out from the name when not given, as the current app (initials of the first two words, or a one-word name's first two letters); a new name brings a new code unless one is sent. Not unique (as now) |
| `paperTypeName` (read by the order service as an alias) | — | not kept |

## Category

`/admin/category` → `/admin/categories`. `/admin/category/allowed` and `/admin/category/all` (both: every category
now) → `GET /admin/categories`. Rights `category_create`, `category_read`, `category_update`.

| Current | Platform | Notes |
|---|---|---|
| `name` | `name` | Unique (as now). The current app also ignores a leading `PARC-` in names when comparing; the platform does not |
| `code` (`PARC-BO`; the form sends its preview, the server recomputes it from the name on every save) | `code` (`BO`) | Without the `PARC-` prefix. From the name when not given, with the current app's table (Box BO, Brochure BR, Label LB, Catch Cover CC, Leaflet LF, Table Calendar TC, Wall Calendar WC, Visual - Ad VA) and its fallback; may be given (1–6 capital letters or digits, starting with a letter); unique. **Never changes once made** (a rename keeps it), because product codes carry it; the current app recomputes it on rename |
| `allowedPaperTypes` (ObjectId[], populated on read) | `paperTypeIds` (UUID[]) on write; read: `paperTypeIds` and `paperTypes: [{ id, code, name, status }]` | At least one (as now). A newly added paper type must be active; one the category already had may stay while inactive |
| — | `sizeDimensions` (2 or 3) | New: a product's size is L x B (2) or L x B x H (3). Default 3 for Box and Catch Cover, 2 otherwise: the rule the current product form applies by category name |
| `usedInOrders` (count of completed orders, on list and read) | — | Not available until the order flow is built (it will own the count) |
| — | list filter `paperTypeId` | categories that allow this paper type |

For the order flow: `CategoriesService.assertPaperTypeAllowed(ctx, categoryId, paperTypeId)` (both active, the paper
type allowed for the category). The current server does not check this; its order form filters the choice.

## Order mode

`/admin/order-mode` → `/admin/order-modes`. Rights `orderMode_create`, `orderMode_read`, `orderMode_update`.

| Current | Platform | Notes |
|---|---|---|
| `name` | `name` | Now unique (as for paper types) |
| — | `POST /admin/order-modes/standard` | Adds the standard modes a tenant starts with (Courier, EMail, Physical, Whatsapp) where missing; test mode's reset adds them too |

The current order service treats an order mode whose name contains "repeat" as a repeat order (artwork). No standard
mode is named so; the order flow should read `artWork: 'repeat'` only.

## Client

`/admin/client` → `/admin/clients`. Rights `client_create`, `client_read`, `client_update`.
`GET /admin/client/next-code` → `{ clientCode }` becomes `GET /admin/clients/next-code` → `{ code }` (a preview: nothing
is taken; the code is given on save).

| Current | Platform | Notes |
|---|---|---|
| `clientCode` | `code` | Tenant pattern `code_pattern.client` (default `CLI{####}`; Parth Offset sets `PARC{####}`). A code may be given (import): capital letters, digits, `/ _ -`, up to 30 (the current app accepts only `PARC` + 4 digits). **Can't change** (the current app lets it be edited) |
| `clientName` | `name` | |
| `mailingName` | `mailingName` | |
| `companyNumber` | `phone` | Same check as suppliers: optional `+`, then digits, spaces or `-`, 6–20 characters (the form asks 10–15 digits) |
| `email` | `email` | Lower-cased. Another active client's email is saved with a warning naming it (`warnings` in the answer; `GET /admin/clients/duplicates?email=` for the form). The current form refuses any existing client's email; the server does not check |
| `website` | `website` | |
| `gstNo` | `gstin` | Validated: shape and check character. A foreign tax number kept in `gstNo` / `pan` (the current app allows any text up to 50 for clients abroad) → `gstRegistrationType: 'overseas'` + `taxId` |
| — | `gstRegistrationType` | `registered` / `composition` / `unregistered` / `sez` / `overseas`. Not sent: `registered` with a GSTIN, `unregistered` without; an edit that adds or removes the GSTIN without a type moves a registered / unregistered client to the other |
| `pan` | `pan` | Taken from the GSTIN when there is one (a different PAN is refused) |
| — | `stateCode` | GST state code from the GSTIN (read only) |
| — | `taxId` | Overseas clients only |
| `concernPersonName`, `concernPersonPhoneNo`, `concernPersonEmail` | `contactName`, `contactPhone`, `contactEmail` | |
| `officeAddress`, `officeCountry`, `officeState`, `officeCity`, `officeDist`, `officePincode`, `officeConcernPersonName`, `officeConcernPersonPhoneNo`, `officeConcernPersonEmail` | `addresses[]` item `{ kind: 'office', address, country, state, city, district, pincode, contactName, contactPhone, contactEmail }` | At most one office |
| `isFactory: "true"`, `factoryAddress`, `factoryCountry`, `factoryState`, `factoryCity`, `factoryDist`, `factoryPincode`, `factoryConcernPerson…` | `addresses[]` item `{ kind: 'factory', … }` (the first factory) | `isFactory` is not kept: a client has a factory when it has a factory address |
| `addMoreFactories: "true"`, `factoryUnits[]: { _id, unitName, address, country, state, city, dist, pincode, concernPersonName, concernPersonPhoneNo, concernPersonEmail }` | more `addresses[]` items `{ id, kind: 'factory', name, … }` | `unitName` → `name`, `dist` → `district`, unit `_id` → address `id`. At most 3 factory addresses (the main factory and 2 units, as now). `addMoreFactories` is not kept |
| `isSameAddress` (factory same as office) | — | not kept; the factory address itself is |
| Location objects: `{ name, iso2 }` country, `{ name, iso2 }` state, `{ id, name }` city | `country`, `state`, `city` as names | `iso2` and city `id` are not kept: the layer rebuilds the objects from the names (location service) |
| `cancelReason`, `editReasons`, `isRevoked` (edit body) | `reason` | `isRevoked` not kept |
| `status` | `POST /:id/status` | |

Address rules (platform): every address has its address line; in India also state, city, district and a PIN code
(6 digits, not starting with 0), as the current server requires when the country is India. Edits: an address sent with
its `id` is that address changed, one without an `id` is new, one left out is removed; sent back unchanged, nothing
changes and the ids stay. Order documents will copy the delivery address as text when they are made (point-in-time).

Rule differences to know:
- A GSTIN may be on two clients (as now: the current form only warns, on blur): saved with a warning, as an email.
  The list finds them: `?q=<GSTIN>`.
- Required: the name, and the GSTIN or an address (an Indian one has its state: GST's place of supply), except
  overseas clients. The current form also requires mailing name, company phone, email,
  the office address and the office contact's name and phone (the current server requires none of them).
- No delete: the current delete is refused while open orders, SOBs, artworks, offset dies, emboss or foil blocks use
  the client; on the platform a client is deactivated instead.
- GST verification through the GST portal (captcha, `gstService`) is not part of the masters.
- List rows: `{ id, code, name, mailingName, gstin, stateCode, phone, email, city, status }` (`city`: the office's,
  else the first factory's). The current `/dropdown` also carries `officeAddress`, `factoryAddress`, `factoryUnits`:
  on the platform the order form reads them from `GET /admin/clients/:id` (`addresses`).
- List search (`q`): code, name, mailing name, GSTIN, PAN, email (the current `search`: clientName, mailingName,
  email, gstNo, pan).

## Product

`/admin/product` → `/admin/products`. Rights `product_create`, `product_read`, `product_update`.
`GET /admin/product/next-code?category=<id>` → `{ productCode }` becomes `GET /admin/products/next-code?categoryId=<id>`
→ `{ code }` (a preview). `GET /admin/product/rate-gsm-history` becomes `GET /admin/products/rate-gsm-history`.

| Current | Platform | Notes |
|---|---|---|
| `productCode` | `code` | Tenant pattern `code_pattern.product`, which may end with the category part `{CAT}`: Parth Offset sets `P{#####}{CAT}` → `P00001BO` (Box), `P00002LB` (Label); the default is `PRD{#####}`. One running number for every category, as now. A code may be given (import); a given code's number is never issued again under any category. **Can't change** (the current app lets it be edited, keeping its format) |
| `productName` | `name` | One active product per name, category and client (the current app: per name, category and client among records not deleted) |
| `category` (ObjectId, populated on read) | `categoryId`; read also `category: { id, code, name, sizeDimensions, status }` | Required (the current model allows none; its forms require one). Must be active. **Can't change**: the code carries it (make a new product) |
| `client` (ObjectId, populated on read) | `clientId`; read also `client: { id, code, name, status }` | Required (as the forms). Must be active to be chosen |
| `gsm` | `gsm` | Required, whole number 1–999 |
| `size` (`"L x B"` / `"L x B x H"`) | `size` | Same text, one spelling (`"100 x 50 x 30"`); 2 or 3 measures by the category's `sizeDimensions`; optional (the current master form requires it, its quick-add modal does not) |
| `artWork` | `artwork` | |
| `rate` | `rate` | 0 or more, at most 2 decimals |
| `rateChangeReason` | `rateChangeReason` | Same list and format: `Price Hike`, `GSM Change`, `Paper Change`, `Process Change`, `Other: <text>`, comma separated. Needed when a rate above 0 changes to another above 0 (as now) |
| `rateEffectiveDate` (Date) | `rateEffectiveDate` (`YYYY-MM-DD`) | Made in the product master: today only (as now), in the tenant's time zone (setting `masters.time_zone`, default `Asia/Kolkata`) |
| `rateChangeSource` (`Product Master` / `Sales Order Booking` / `Order Received`) | `rateChangeSource` (`product_master` / `sales_order_booking` / `order_received`) | Set by the platform, never taken from the body |
| `rateChangeRef` (order / SOB number) | `rateChangeRef` | Set by the order flow (service call) |
| `gsmChangeReason`, `gsmEffectiveDate`, `gsmChangeSource`, `gsmChangeRef` | the same four names | Reasons `Client Request`, `Other: <text>` (one) |
| `categoryLabel`, `clientLabel`, `categoryName` (screen-only fields the form sends back) | — | dropped |
| `status` | `POST /:id/status` | Making a product active again checks its category and client are active and there is no other active product of the same name |

Rate and GSM changes elsewhere: the current product master writes a changed rate or GSM straight into the Order
Received, SOB, ArtWork, Job Sheet and Job Card documents dated on or after the effective date. The platform announces
it instead (business events `PRODUCT.rate_change` and `PRODUCT.gsm_change`, payload `{ code, from, to, reason,
effectiveDate, source, ref }`); the order flow updates its own documents when it is built. An order document that
agrees a new rate calls `ProductsService.update(ctx, id, { rate, rateChangeReason, rateEffectiveDate }, { source:
'order_received', ref: '<order no>' })` (its own date, not in the future, is the effective date).

Rate / GSM history: current rows `{ _id, productId, createdAt, productCode, productName, oldRate, newRate, oldGsm,
newGsm, rate, gsm, rateChanged, gsmChanged, rateReason, gsmReason, rateEffectiveDate, gsmEffectiveDate, rateSource,
rateRef, gsmSource, gsmRef, oldQuantity, quantity, qtyChanged, userName, source }` (query `page`, `limit` or
`limit=all`, `search`, `productId` / `product`). Platform rows `{ productId, code, name, at, userId, rate: { from, to,
reason, effectiveDate, source, ref } | null, gsm: { … } | null }` (query `productId`, `page`, `limit`), newest first,
from the change documents. Not on the platform yet: the order quantity rows (`oldQuantity`, `quantity`, `qtyChanged`,
from orders and SOBs), `search`, `limit=all`, and the user's name (`userId` only).

Other differences:
- The current list runs one-time backfills (client, GSM, rate copied from orders onto products that lack them): a
  data-migration job, not part of the platform.
- The current Order Received save "syncs" a product variant per name and category (reusing a product without a
  category, or creating one; as read, the new one gets no `productCode`, which the model requires, so that save fails
  and is only logged). On the platform
  the order flow asks `ProductsService` to find or create the product.
- Legacy codes `PO#####` (the current code counter also reads them): an import sets the product counter
  (`master_code_counters`, kind `product`) past the highest number, so new codes never reuse one.
- List rows: `{ id, code, name, categoryId, categoryName, clientId, clientName, gsm, size, rate, status }`; filters
  `clientId`, `categoryId`; search (`q`): code, name, artwork (the current `search`: productName, artWork).
