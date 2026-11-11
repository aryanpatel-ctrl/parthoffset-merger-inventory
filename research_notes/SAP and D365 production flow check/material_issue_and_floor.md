# Material from store to production order, and bulk/floor material: SAP S/4HANA and D365 SCM, checked against the plan

Scope: `backend/docs/manufacturing-plan.md` rule 3, D4, D5, "Floor material", "Movements to add". Nothing in the project was changed.

How to read the tags: **[Std]** is standard behaviour with no setup choice. **[Cfg]** depends on configuration. **[Archived]** is an official but retired Microsoft page (AX 2012). **[Unofficial]** is a forum or partner source. **[Snippet]** means I saw only the search excerpt of an official page, not the whole page.

Source basis: SAP text is from S/4HANA on-premise 2025 FPS02 (portal build dated 2026-10-06). help.sap.com pages render client-side and came back empty through the normal fetch tool, so I read the same topics through the portal's own content service; the links below open the same pages in a browser. Much of this text is long-standing ECC wording carried forward. Microsoft pages show their own review date in brackets where it matters.

The phrase "311 (to the order)" is not verbatim in the plan. The plan's actual words are rule 3 "lots in a `wip` location carry jobCardId = special stock; never reservable" and "issue to job (store → WIP, 311)".

## 1. SAP: how material moves from store to a production order, and whether WIP is stock

### Takeaway
In SAP the normal path has no WIP stock at all: the order creates a reservation, goods issue 261 takes the quantity out of stock and debits the order, and WIP is only a value calculated on the order. A 311 to a production storage location is an optional staging step that leaves the material as ordinary plant stock.

### Cited Findings
Step by step, standard path:
- **Reservation.** [Std] Creating the order generates a reservation, with a separate reservation item for each component. Reserved material can be withdrawn only once the operation it is assigned to is released. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- **Three kinds of withdrawal.** [Std] Planned (reference the order or reservation), unplanned (no reservation to reference), and backflush (material already at the production site, reported at confirmation). — [Goods Issue with Reference to an Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/8064bd534f22b44ce10000000a174cb4.html)
- **Goods issue 261.** [Std] The system proposes 261 and all components not marked bulk or backflush. Actual costs update on the order at withdrawal. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- **What 261 does.** [Std] Creates a material document and accounting document, reduces total valuated stock, unrestricted stock and reserved stock, and updates the reservation item. Available stock does not change on a planned issue because the quantity was already reserved. — [Results of a Goods Issue Posting](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/8964bd534f22b44ce10000000a174cb4.html)
- **Physical meaning.** [Std] SAP describes the goods issue as components being "withdrawn from the warehouse and staged for production", so stock falls and costs land on the order at that moment, while the material may still be waiting at the machine. — [Goods Issue for the Manufacturing Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/c339c95360267614e10000000a174cb4.html)
- **Issue without a reference leaves the requirement open.** [Std] If you do not reference the reservation or order, the reservation stays outstanding although the need no longer exists. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- **Reversal 262.** [Std] 261 is reversed by 262. — [Cancel Confirmation (process order API)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/a6f0333202384ba2b48a841a4a6deb1b/cc86c401ad5c40e1a09a6b5e49672b8d.html); also shown for project stock as "262 Q, reversal of 261Q" in [Movement Types (Project Stock)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/cc8f759e1b0e4f3b8048c3cf808d4068/674ad2784d654e45ae9e4cea9b5dedcc.html)

Staging with 311 and supply areas:
- **What 311 is.** [Std] "Transfer posting of unrestricted use stocks from one storage location to another": same stock type at both ends, plant stock unchanged, and no accounting document. — [One-Step Procedure Without a Reservation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/a764bd534f22b44ce10000000a174cb4.html)
- **Value does not move.** [Std] A storage-location transfer "simply causes an update of the stock quantities", value is unchanged and it is not relevant for accounting. — [Transfer Postings and Stock Transfers: Overview](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/9e64bd534f22b44ce10000000a174cb4.html)
- **Planning sees the plant.** [Std] Materials Planning operates at plant level. — [Transfer Postings and Stock Transfers: Overview](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/9e64bd534f22b44ce10000000a174cb4.html)
- **Production storage location.** [Cfg] It is read from the BOM item, or by a strategy set per MRP group (component's location, assembly's proposal location). — [Storage Location/Supply Area Determination](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/48b24fbadbee4e0b9dae0e2b72762e68/ba6bb6531de6b64ce10000000a174cb4.html)
- **WM staging example.** [Cfg] Warehouse stock in location 0091 and production stock in 0092: staging creates a transfer requirement and transfer order, then a cumulative posting change moves the stock from 0091 to 0092. — [Material Staging for Production](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/b2dee5e83e2446149294f9860a7c08f0/5592c95360267214e10000000a174cb4.html)
- **Pick parts.** [Cfg] Staged in the quantity the order asks for, with direct reference to the order, into a fixed bin or a dynamic bin "production order". — [Pick Part](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/b2dee5e83e2446149294f9860a7c08f0/f48fc95360267214e10000000a174cb4.html)
- **Release order parts.** [Cfg] Requested for several orders at once. — [Release Order Part](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/b2dee5e83e2446149294f9860a7c08f0/29cabd53e3acb64ce10000000a174cb4.html)
- **EWM staging.** [Cfg] A stock transfer from an EWM source location to an MM-IM- or EWM-managed destination location, one-step or two-step, with deliveries as replenishment elements, triggered from the order or the pull list MF60. The PSA names the destination location. — [Material Staging (with EWM)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/8800b753128eb44ce10000000a174cb4.html). The two-step example uses movement types 313 and 315. — [Staging of Release Order Parts](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2d95c3180a974e0aad07556ee4d28e94/9041745ad9a64152aac6af6f0ae015d8.html)
- **EWM advanced production integration.** [Cfg] Cross-order, single-order, and single-order with warehouse request. With single-order staging the document reference stays on the production material request (PMR) after stock reaches the PSA, and consumption is posted on the PMR. — [Overview of Staging Methods](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/7b0a404f190e430998530ea3e844adc4.html). You can post goods issue above or below the PMR quantity. After Technically Complete you cannot stage more but can still consume, reverse and clear the PSA. — [Staging and Consumption for Production](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/a39aeb535cbb5d1ee10000000a441470.html)
- **Pull list.** [Snippet] MF60 plans staging by calculating shortfall quantities and creating replenishment elements; a warehouse clerk does the physical staging. — [Stage Materials for Production (MF60)](https://help.sap.com/docs/SAP_S4HANA_CLOUD/2bba750d1e124e1ea2a039bb1cd9b6c5/6b10b8535c39b44ce10000000a174cb4.html)

WIP:
- **WIP is a value.** [Std] "Work in process is the difference between the debit and credit of an order that has not been fully delivered." It is valuated at period end and capitalised to the balance sheet through settlement. — [Work in Process in Product Cost by Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- **Exception, WIP batches.** [Cfg] A WIP batch is created only in a confirmation, for the header material, a co-product or a reference material, not for components. Its stock can be booked at operation level, generally to blocked stock, so it is normally outside MRP and ATP. — [Work-in-Process (WIP) Batch](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6400b753128eb44ce10000000a174cb4.html); [Inventory Management for WIP Batches](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7f00b753128eb44ce10000000a174cb4.html)

### Inferences
- Stock in a production storage location is still inventory: same stock type, same value, still plant stock. It stops being stock only at 261.
- After 261 the material is in no stock figure. WIP cannot be read as a quantity per job, only as order cost, unless you read it from goods issues minus consumption yourself. No SAP page says this in those words; it follows from the 261 and WIP pages together.
- The reservation is not reduced by a 311, because the page lists 311 as stock-only. So in SAP the requirement stays open until 261. I did not find a page that states this directly.

### Gaps
- Whether a 311 in staging references the order's reservation in any standard transaction. The pages read describe the staging tools, not a reservation reference on the 311 itself.
- Whether production storage location stock is excluded from availability when a location is marked as excluded from MRP. Not checked.
- Classic WM pages are still in the 2025 help, but I did not confirm its current support status in S/4HANA.

## 2. SAP: is there a "stock of a production order" special stock, and is a transfer to the order real?

### Takeaway
No. The plan's "special stock" wording does not match SAP: no special stock indicator exists for a production order, and 311 moves stock between storage locations, not to an order. Goods issue 261 is the only standard way material reaches the order's account; the job tag on a WIP lot is our own design.

### Cited Findings
- **The indicator list.** [Std] SAP's released view of supported special stock values lists B, C, E, F, I, J, K, M, O, P, Q, R, T, V, W, Y. None is a production order. The nearest are E (sales order stock, shown as "Orders on Hand") and Q (project stock). — [Inventory Special Stock Type](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/ee6ff9b281d8448f96b4fe6c89f2bdc8/e9f5f3f2683d4a5f8b2620623680f790.html)
- **Stock determination confirms the set.** [Std] It works on unrestricted, K, P, E and Q stocks. — [Stock Determination](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/eb64bd534f22b44ce10000000a174cb4.html)
- **Negative stock list.** [Std] The special stocks named are K, O, W, E, Q, V, R, again with no order stock. — [Allowing Negative Stocks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/3657b953cccbb34ce10000000a174cb4.html)
- **311 target.** [Std] A storage location, not an order. — [One-Step Procedure](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/a764bd534f22b44ce10000000a174cb4.html); [Goods Movements table](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/95f56a29a41e4861ba3424598848ee2b/4d6df0468bf051b0e10000000a42189c.html) gives 311 "Transfer of storage location to storage location in one step".
- **Project stock can feed an order.** [Cfg] 261 Q "issues the project stock to a production order". — [Movement Types (Project Stock)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/cc8f759e1b0e4f3b8048c3cf808d4068/674ad2784d654e45ae9e4cea9b5dedcc.html)
- **Things that look like order stock but are not.** A pick part in a dynamic bin "production order" is a warehouse bin reference ([Pick Part](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/b2dee5e83e2446149294f9860a7c08f0/f48fc95360267214e10000000a174cb4.html)). EWM single-order staging keeps a document reference to the PMR ([Overview of Staging Methods](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/7b0a404f190e430998530ea3e844adc4.html)). The fashion add-on can assign batches or storage location stock to orders ([Fixed Assignment of Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9905622a5c1f49ba84e9076fc83a9c2c/2316fb55cdbc7b43e10000000a4450e5.html)). A WIP batch belongs only to its own order but is for the produced material ([WIP Batch](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6400b753128eb44ce10000000a174cb4.html)).

### Inferences
- Correct wording for the plan. Rule 3: "lots in a `wip` location carry jobCardId (our own job-tagged lot; SAP has no order special stock; nearest ideas are E/Q special stock and EWM single-order staging)". Movements: "issue to job (store → production location, 311-like, plus a job tag that is ours)".
- The design itself is valid. Only the claim that it is SAP-standard is wrong. In SAP terms it is 311 to a production storage location, plus a tag SAP does not carry, and the tag is what makes the lot not reservable. Plain SAP 311 stock stays available to other orders, which is the opposite of "never reservable".
- The behaviour of the job-tagged lot is closer to D365's Picked status (section 5) than to anything in SAP MM-IM.

### Gaps
- The view lists standard values. I found no SAP page that says in one sentence "there is no production-order special stock"; the conclusion comes from the absence across four official lists.

## 3. SAP: backflush, bulk material, phantom, pick lists

### Takeaway
A backflushed component is posted as 261 at operation confirmation from its issue location, so it still needs stock, a batch and a location. A bulk material is the opposite: an information-only line with no planned goods movement and no cost on the order. SAP's bulk indicator is not the same thing as our ink path.

### Cited Findings
Backflush:
- **Trigger.** [Std] Confirming an order or operation with components that carry the indicator posts a goods issue automatically. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)
- **Where it is set.** [Cfg] Material master key (never, always, or work center decides), work center, and routing component. The routing indicator always wins, and it can be changed in the order. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html); [Backflushing](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/000598f44016404fa82337e65a45264c/5486b6535fe6b74ce10000000a174cb4.html)
- **Automatic goods receipt.** [Cfg] Comes from the operation's control key or the production scheduling profile, and is posted at confirmation. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)
- **Backflush at goods receipt.** One SAP BOM page says the goods issue is posted "when you post the production order to stock" — [Additional Data for the Item](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18ee18df146f46e9a7738186eebceaa7/2406c453f57eb44ce10000000a174cb4.html); the production-order pages instead tie it to confirmation — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html). A true receipt-time backflush is the repetitive manufacturing function. [Snippet] — [Carrying Out the Backflush](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/48b24fbadbee4e0b9dae0e2b72762e68/6a6bb6531de6b64ce10000000a174cb4.html)
- **Decoupling.** [Cfg] Goods movements can be stored and posted later by program CORUPROC. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)

Bulk material:
- **Definition.** [Std] "A material component to which you have direct access at the work center (a loose material, such as grease or washers)." Set in the material master or BOM item; the master wins. — [Additional Data for the Item](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18ee18df146f46e9a7738186eebceaa7/2406c453f57eb44ce10000000a174cb4.html)
- **Planning.** [Std] Dependent requirements are not relevant to MRP; MRP for bulk is based on consumption. — [Additional Data for the Item](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18ee18df146f46e9a7738186eebceaa7/2406c453f57eb44ce10000000a174cb4.html)
- **No cost, no location.** [Std] The item cannot be relevant to costing, and you cannot enter a production storage location. — [Additional Data for the Item](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18ee18df146f46e9a7738186eebceaa7/2406c453f57eb44ce10000000a174cb4.html)
- **Information only.** [Std] "It is not withdrawn specially for the order, rather it is staged to the work center. A bulk material item is only for information." — [Data from Bills of Material](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2102b753128eb44ce10000000a174cb4.html)
- **Excluded from goods issue.** [Std] Not proposed at goods issue, and not listed in order picking. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html); [Pick Components (CO27)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/cb03b753128eb44ce10000000a174cb4.html)
- **Bulk via kanban.** [Cfg] Loose material that cannot be assigned to an assembly is posted to a cost center as material overhead. The example is lubricant. Setting the kanban to Empty posts the goods issue to the cost center. — [Withdrawal to Cost Center](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2d95c3180a974e0aad07556ee4d28e94/b9945a8ee6d04f37a2ee07c1a56dc342.html)

Phantom and pick list:
- **Phantom.** [Std] Only for engineering/design and "does not occur physically in the course of production". — [Special Procurement Key](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18ee18df146f46e9a7738186eebceaa7/0706c453f57eb44ce10000000a174cb4.html). No match for ink or paper; recorded only for completeness.
- **Pick list CO27.** [Std] Finds components not yet issued and posts the goods issue, online or in background. It skips orders that are Created, Locked or Technically complete. It excludes backflushed, phantom, direct production, final-issue, bulk and deletion-flagged components. — [Pick Components for Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/cb03b753128eb44ce10000000a174cb4.html)

### Inferences
- Our ink has a job hold, job cost, a named batch and typed usage. SAP's bulk indicator gives none of those four. So ink in our design maps to a normal stock component issued from a production storage location, with a corrected quantity at confirmation, not to SAP bulk.
- If a plant ever wants glue with no per-job figure, SAP's pattern is cost center consumption (section 9).
- The Send To Floor list in the plan matches MF60's job of working out shortfalls and leaving physical staging to a person.

### Gaps
- No official page says what happens if someone manually posts a 261 for a bulk component. Likely allowed as an unplanned withdrawal, but unconfirmed.
- The BOM page's "post the production order to stock" wording conflicts with the confirmation pages. I treat confirmation as correct for discrete orders, but did not test it.

## 4. SAP: failed goods movements (COGI) and negative stock

### Takeaway
A failed backflush does not stop the confirmation being saved: the goods movement waits as a separate record and is corrected and re-posted later. Negative stock is off until switched on at two levels, and if on it replaces that waiting record.

### Cited Findings
- **When records arise.** [Std] When posting confirmations, for reasons such as missing storage location, missing batch, locked material data, insufficient stock, or a wrong accounting period. — [Failed Goods Movements Processing](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1904b753128eb44ce10000000a174cb4.html)
- **Record shape.** [Std] One separate postprocessing record per error, referenced in the confirmation and carrying its date. Oldest first. Post a record individually only if its complete quantity can be posted. — [Postprocessing Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/fc50c95360267614e10000000a174cb4.html)
- **Correcting at entry.** [Cfg] Customizing can show an error log before the confirmation is saved. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)
- **Clearing.** [Std] Select the movement, read the error, change it (for example replace the storage location) or delete it, then save to re-run. — [Reprocessing Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/1c04b753128eb44ce10000000a174cb4.html)
- **Delete caution.** [Std] Deleting does not adjust reservations automatically. — [Reprocessing Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/1c04b753128eb44ce10000000a174cb4.html)
- **Stock will never arrive.** [Std] Reduce the quantity to what can post, make a zero-quantity confirmation with the alternative goods movement added manually, post with PPCGO. — [Postprocessing Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/fc50c95360267614e10000000a174cb4.html)
- **Negative stock instead of waiting.** [Cfg] Allow negative stock in Customizing and set the material master indicator, and negative stock posts instead of a backlog. — [Postprocessing Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/fc50c95360267614e10000000a174cb4.html)
- **Negative stock setup.** [Cfg] Allowed per valuation area and storage location, plus "Neg. stocks in plant" on the material. Its stated purpose is goods issued before the receipt is entered while the goods are physically there; the book balance must be positive again after receipt. — [Allowing Negative Stocks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/3657b953cccbb34ce10000000a174cb4.html)
- **Serial exception.** [Std] Automatic goods movements are not permitted for serial-numbered materials. The error record can be displayed but not posted, must be deleted, and the movement done manually. — [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)
- **Closing the order.** [Std] TECO deletes reservations but goods movements can still be posted. CLSD forbids them, needs a zero order balance, no open requisitions or purchase orders, and no "future change records from confirmation processes". — [Technical Completion](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html); [Closing a Production Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)

### Inferences
- The plan's Usage Waiting list is a true match for COGI with negative stock off, including "the entry always saves" and "a missing batch also waits".
- COGI lets a person change or delete the waiting record, and has a route for stock that will never come. The plan names only waiting until stock arrives. Usage Waiting needs edit (quantity, batch), delete with a reason, and a rule for the hold when a waiting line is deleted, because SAP's own caution is that deletion leaves the reservation untouched.
- Plan D10 "no usage waiting for floor stock" at close is stricter than TECO and is the right place for it, since CLSD is the SAP stage that stops postings.

### Gaps
- Whether open COGI records block TECO or CLSD. The official prerequisites do not name them unless "future change records" means this, which I could not confirm. From memory there is an order status for failed goods movements and a block at close, but I found no official page for it, so treat as unconfirmed.

## 5. D365: how material moves from warehouse to a production order, and what WIP is

### Takeaway
D365 keeps material as on-hand at a production input location, marked Picked for the order, until consumption. Consumption deducts on-hand and turns the value into WIP in the ledger, so WIP is an account balance, never on-hand. This is structurally close to our store → WIP lot → consumption design.

### Cited Findings
Step by step:
- **Estimated.** [Std] Raw material transactions are generated with status On order, and items are reserved per the order's reservation strategy. — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview) (2025-07-10)
- **Released.** [Cfg] With warehouse management, release sends BOM lines to warehouse management, and waves and work are generated. Release of lines can be part of order release, a batch job, or manual, per the Production line release parameter. — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview); [Release BOM and formula lines](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/releasing-bom-and-formula-lines-to-warehouse) (2017-10-30)
- **Staging to the input location.** [Std] If material is already at the input location, it is picked from there at once. If not, raw material picking work moves it there. — [Release BOM and formula lines](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/releasing-bom-and-formula-lines-to-warehouse). Release can be limited by operation number or by a partial finished quantity (same page).
- **Status while staged.** [Cfg] After picking work, material has the status "Picked on the production input location"; depending on the parameter "Issue status after put on the warehouse form" it can be Picked or Reserved physical. — [Register material consumption](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/register-material-consumption-hand-held-device) (2017-06-20)
- **Where the location is defined.** [Cfg] On the resource where the job is planned, or as a warehouse default. — [Production floor execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use) (2026-06-15); [Register material consumption](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/register-material-consumption-hand-held-device)
- **Surplus at the location.** [Cfg] Policy per product. *Staging*: only the estimated quantity is allocated to the order and the remainder stays unallocated at the input location. *Order picking*: the full picked quantity is allocated to the order. — [Over-pick materials](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/over-pick-materials-for-production-and-batch-orders) (2025-09-19)
- **Consumption.** [Std] "Deducts material from the on-hand inventory and sets the value of the consumed materials to Work in progress (WIP)." Before consumption, materials are moved to the input location. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles) (2025-07-10)
- **Journals.** [Std] Picking list: material. Route card or Job card: time, by operations or job scheduling. Report as finished: finished goods. — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting) (2026-05-06); [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)
- **Auto-created picking lists.** [Archived] If BOM consumption is reported through a route card, job card or report as finished journal with no picking list yet, a picking list journal is generated automatically. — [Production journal (form), AX 2012](https://learn.microsoft.com/en-us/previous-versions/dynamicsax-2012/production-journal-form?redirectedfrom=MSDN) (2014)

WIP in the ledger:
- **Physical then financial.** [Std] The picking list is a physical update. Ending the order reverses the physical postings and updates financially. — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- **Optional posting.** [Cfg] A picking list reaches the ledger only if "Post picking list in ledger" is on (overridable by site), Post physical inventory is on for the item, and the accounts are set. — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- **Accounts.** [Cfg] Estimated cost of materials consumed (credit, inventory) and Estimated cost of materials consumed, WIP (debit), both auto-reversed at end, then Cost of materials consumed and its WIP counterpart. Ledger posting level can be Item and resource, Item and category, or Production groups. — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting). The older SCM page names them "Picking list account" and "Picking list offset account" — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting) (2025-01-24). The newer Finance page is the better guide.

Floor-managed material:
- **Not a Microsoft term.** Microsoft Learn searches for "floor-managed" returned nothing relevant in D365 SCM. The documented equivalent is material consumed directly from a location with manual reservation (section 6).

### Inferences
- Our WIP lot is the D365 picked quantity at the input location, under another name. Both are on-hand, both belong to one order, and both come off at consumption. D365's *Order picking* policy equals our whole-transfer-belongs-to-the-job; *Staging* equals putting ink on the floor for anyone.
- This means rule 3 is better explained by D365 than by SAP. Both end WIP at a ledger value after consumption, whereas the plan's "WIP is real stock of the job" is true only before consumption, which matches D365.
- Our transfer is stock-only, like D365 picking and SAP 311: neither posts value until consumption. Our M7 cost must take value at consumption, not at MI, or it would differ from both products.

### Gaps
- Whether "Picked" stock can be taken by another order. The over-pick page says allocated versus unallocated, but I found no page stating the rule for Picked quantities being re-used.
- Non-WMS flow: the docs imply a picking list can be posted without warehouse work, but no page walks through it.

## 6. D365: flushing principles, and what happens when stock is short

### Takeaway
Four flushing principles decide when a line is consumed, gated by Automatic BOM consumption on three stages. If stock is short, I found no waiting queue like COGI in D365: on the evidence available, with negative inventory off the posting fails with an error log for a person to fix. The detail rests partly on an archived page.

### Cited Findings
Principles:
- **Default and override.** [Cfg] Released product default is Start, overridable on BOM or formula lines, and copied to the production BOM. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Manual.** [Std] Registered in a production picking list journal, with a hand-held flow for WMS items. For when the "quantity of consumed batch numbers or serial numbers must be accounted for". — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Start.** [Std] Automatic at order start, proportional to started quantity; with manufacturing execution, also at operation or job start. Relevant for low variance, low value, no tracking needs. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Finish.** [Std] Automatic at report as finished, or when an operation set up to consume is completed, proportional to the finished quantity. Same fit as Start, for longer run times where material should not go to WIP until the operation completes. Not usable with planning items. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Available at location.** [Std, WMS items only] Consumed when registered as picked: when picking work completes, or when material is at the input location and the line is released to warehouse. The picking list posts in a batch job. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Automatic BOM consumption.** [Cfg] Set on Start, Operations and Report as finished tabs, as Flushing principle, Always or Never. Never on all three means manual deduction. A mismatched setup can deduct twice or not at all. — [Production parameters for manufacturing execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-parameters-manufacturing-execution) (2025-08-13). Always ignores the line setting. [Snippet] — [Flushing principle settings not respected](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/flushing-principle-not-respected-bom-lines)
- **Backflushing on operations.** [Cfg] Example setup: Never at Start, Always at Operations, Never at Report as finished. — [Production parameters](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-parameters-manufacturing-execution)

Short stock and negative:
- **Physical negative off.** [Cfg] "Disable the Physical negative option for the item model group to prevent items from being picked, packed, or sold on sales orders and production orders." — [Inventory costing FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq) (2025-11-26)
- **General advice.** [Std] "In general, don't allow physical negative inventory." Process manufacturers are given as an exception. Negative issues can cost at default price or zero and distort cost. — [Inventory costing FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq)
- **Location versus item.** [Cfg] The location profile setting applies only to warehouse processes such as picking. An item model group that allows negative affects all processes, and the location profile does not override it. — [Location profile disallows negative inventory](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/warehousing/location-profile-set) (2021-04-11)
- **Journal options.** [Archived] *Pick negative*: allows on-hand to go negative; otherwise picking occurs only if physically available and "an error log is created". *Physical reduction*: reduces consumption to available on-hand. *Accept error*: errors are ignored and report as finished runs. Post can move failed lines to another journal. — [Production journal (form), AX 2012](https://learn.microsoft.com/en-us/previous-versions/dynamicsax-2012/production-journal-form?redirectedfrom=MSDN)
- **Accept error still exists.** [Snippet] Current work policy docs show Accept error on the Report as finished dialog. — [Work policies](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/warehouse-work-policies)
- **Max for BOM journals.** [Std] For BOM report as finished, the max reportable quantity comes from physically available on-hand per line. This is the BOM journal, not production orders. — [Report BOMs as finished](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-boms-as-finished) (2017-06-20)
- **License plate limit.** Production orders do not support backflushing for non-batch-controlled items in license plate controlled locations; make the input location non-license-plate. — [KA-23672, Dynamics community, Microsoft footer, undated](https://community.dynamics.com/article/KA-23672). Microsoft's consumption example also uses a non-license-plate input location — [Register material consumption](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/register-material-consumption-hand-held-device).

### Inferences
- The closest D365 setting to the plan's ink is Manual flushing, Manual reservation, on a production input location, registered per process step.
- Our "entry saves and waits" comes from SAP, not D365. D365 leaves an open or failed journal and a person retries; it has no named list for this.
- The plan's "never negative" matches Microsoft's general advice and SAP's default.
- *Physical reduction* is an option we do not need, because silently cutting a consumption quantity would break typed usage as a fact.

### Gaps
- No current D365 SCM page states the exact error or dialog when flushing hits short stock. Findings rest on the costing FAQ plus the archived AX 2012 form. I could not confirm that Pick negative and Physical reduction still appear with those names today.
- The exact error text was not found in official docs.

## 7. Batch and serial: how the consumed batch is named, for an audit trail

### Takeaway
Neither product names a batch for free on backflushed or bulk material. SAP needs a batch at posting, or a documentary batch at confirmation; bulk has no goods movement to hold one. Microsoft says plainly that automatic flushing suits items with no tracking needs and that manual registration is the route when traceability is strict. The plan's typed batch at entry follows the right practice.

### Cited Findings
SAP:
- **Batch at backflush.** [Std] A missing batch is a listed cause of a failed goods movement. — [Failed Goods Movements Processing](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1904b753128eb44ce10000000a174cb4.html)
- **Batch determination.** [Cfg] Available for goods issues, including withdrawal for production orders. Stock and batch determination for backflush is set in Shop Floor Customizing. — [Batch Determination in IM](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/4eb099dbc8a6435c9b36a854a7e05522/25feb753128eb44ce10000000a174cb4.html); [Goods Movements for Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/1604b753128eb44ce10000000a174cb4.html)
- **Process messages.** [Std] For a batch-managed material, the batch is taken from the message, then the reservation; if neither has it, the message errors. — [Goods Issue Posting](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/f787bf53f106b44ce10000000a174cb4.html)
- **Documentary batch.** [Cfg] "A batch that is not inventory-managed", giving traceability without managing stock in batches. — [Documentary Batch](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/95cbcb53ad377114e10000000a174cb4.html). [Snippet] No availability check and no QM check at batch level. — [Documentary Batches (LO-BM)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/4eb099dbc8a6435c9b36a854a7e05522/24ffb753128eb44ce10000000a174cb4.html)
- **Documentary batch in confirmation.** [Cfg] Must be entered on the goods movement overview, and the confirmation cannot be saved without it. It cannot be entered in reprocessing. A temporary where-used record becomes real when the goods movement posts, including after successful COGI. Not supported in collective entry, mass processing, fast entry, or BAPI confirmations. — [Documentary Batches in Production](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/4eb099dbc8a6435c9b36a854a7e05522/36ffb753128eb44ce10000000a174cb4.html)
- **HU loss.** [Std] If a material is backflushed, the handling unit loses its inventory management information. — [Production Supply](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/25a41481f62e469ba0e61015a0d39d20/d026bd534f22b44ce10000000a174cb4.html)
- **Trace across steps.** [Cfg] WIP batches automatically record n:m relations between input and receipt batches. — [WIP Batch](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6400b753128eb44ce10000000a174cb4.html)
- **Serials.** [Std] No automatic goods movement. See section 4.

D365:
- **Flushing fit.** [Std] Start and Finish are for cases where "there are no tracking requirements"; Manual is for tracked batches. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- **Hand-held registration.** [Std] For strict traceability, "the exact time and quantity must be reported", as opposed to pre- or back-flushing. The worker enters order, location, item, batch, quantity; each OK adds a line to an open Production picking list journal; Done posts it. Example: operator weighs batch-controlled material from the input location and registers weight and batch. — [Register material consumption](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/register-material-consumption-hand-held-device)
- **Production floor interface.** [Cfg] Workers can reserve specific batches or serials to meet traceability, and register tracked components. For WMS items the list shows only physically available stock at the input location. Adjust material is GA for non-WMS items and preview for WMS items. — [Production floor execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)
- **Oldest batch.** [Cfg] Mobile picking can warn or force picking the oldest batch in a location. — [Mobile device menu items](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/configure-mobile-devices-warehouse) (2026-10-30)

### Inferences
- The plan's rule, supervisor names the batch at entry, is exactly what Microsoft's consumption workflow does: order, location, item, batch, quantity, against what is at that location.
- The plan's "the named batch must be on the floor, otherwise the line waits" is stricter than a documentary batch, which does no batch-level availability check. It is right for us because floor lots are real stock.
- SAP's lesson on timing: the batch must be captured at entry, because SAP cannot add a documentary batch in reprocessing. In our Usage Waiting, the batch on a waiting line should remain visible and traceable before it posts, as SAP's temporary where-used does, and the backward trace should show pending lines as pending.

### Gaps
- No official page states that a bulk item carries no batch trace. It follows from there being no goods movement.
- Whether a pharma auditor accepts a documentary batch was not researched.

## 8. Over-consumption, return to store, and final issue

### Takeaway
Both allow consuming more than planned. SAP's returns go back with 262 against the reservation, or via an ad hoc move out of the PSA, while the final issue indicator closes a reservation item automatically or by hand. D365 has unpick and a last-pallet path, but I could not find "Consumption final" or "End picking list" in current official docs.

### Cited Findings
SAP:
- **Over-consumption.** [Std] An extra quantity found during production is an unplanned withdrawal with no reservation. — [Goods Issue with Reference to an Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/8064bd534f22b44ce10000000a174cb4.html). It uses 261, names the storage location, and updates order actual costs. — [Executing Unplanned Withdrawal](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/d703b753128eb44ce10000000a174cb4.html). Excess against expected scrap is analysed in a Fiori app. — [Excess Component Consumption](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/4c6c3c99e6e94a92a626f424add61cba/4ad9d0d7e9e84595958538e225a6d2c7.html)
- **Unplanned at confirmation.** [Cfg] Any number of planned or unplanned goods movements can be entered on the material overview at confirmation. — [Goods Movements and Confirmations (process orders)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/4087bf53f106b44ce10000000a174cb4.html)
- **Return against the reservation.** [Std] Reference either the material document or the reservation. The old reservation is reactivated and the open quantity grows. Without a reference, the reservation stays withdrawn. Results: a reversal material document, an accounting document, stocks back up, consumption reduced, withdrawn quantity reduced, final issue indicator reset. A deleted reservation cannot be reactivated. — [Reversing a Planned Goods Issue](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/9564bd534f22b44ce10000000a174cb4.html)
- **Physical leftovers from the PSA.** [Cfg] An ad hoc warehouse task can return leftovers to the warehouse, or quickly stage for excess consumption. With a separate production location, the posting change back happens on arrival. — [Ad Hoc Movements in the Production Supply](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/51e82bfc69a74b6fa39277f636524a20.html)
- **Order of reversal.** [Std] In the process order API, multiple confirmations must be cancelled in reverse order of creation, and a confirmation cancellation reverses its goods movements. — [Cancel Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/a6f0333202384ba2b48a841a4a6deb1b/cc86c401ad5c40e1a09a6b5e49672b8d.html)

SAP final issue:
- **Meaning.** [Std] Marks a reservation item as completed. Set automatically when the entire reserved quantity is withdrawn. Once set, the item is no longer proposed. — [Changing the Final Issue Indicator](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9905622a5c1f49ba84e9076fc83a9c2c/4a64bd534f22b44ce10000000a174cb4.html)
- **Partial.** [Std] For a partial withdrawal, set it manually at goods issue or in the reservation, and it can be reset to reserve more. — [Goods Issue With Reference to a Reservation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/7a64bd534f22b44ce10000000a174cb4.html); [Changing the Final Issue Indicator](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9905622a5c1f49ba84e9076fc83a9c2c/4a64bd534f22b44ce10000000a174cb4.html)
- **Planning effect.** [Std] The reservation no longer carries a requirement and is not taken into account in MRP. — [Goods Issue for the Manufacturing Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/c339c95360267614e10000000a174cb4.html)
- **Item grain.** [Std] Each component has its own reservation item. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- **Ending all holds.** [Std] TECO deletes reservations and takes the order out of MRP; used when an order stops early. — [Technical Completion](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)

D365:
- **Over-consumption.** [Std] "Material can be overconsumed", for example 105 lbs against 100 estimated. Only items on the order's BOM or formula can be registered in that flow. — [Register material consumption](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/register-material-consumption-hand-held-device)
- **Worker adjustment.** [Cfg] Adjust material shows Proposal, Consumption and Reserved. It creates a production picking list that posts with the report, or at once with Post now. Cancel deletes it. GA for non-WMS, preview for WMS. — [Production floor execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)
- **Over-pick.** [Cfg] Percentage threshold per product, overridable per BOM line, with worker and menu item switches. WMS items only. — [Over-pick materials](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/over-pick-materials-for-production-and-batch-orders)
- **Returning picked but unconsumed.** [Std, WMS] *Unpick* reverses inventory transaction status from Picked. — [Warehouse management processes are currently being used](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/warehouse-management-processes-used) (2024-05-16). *Production last pallet*: order goes to Reported as finished; raw materials not consumed go from Picked to On order and can be returned to inventory. — [Mobile device menu items](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/configure-mobile-devices-warehouse)
- **Status reversal.** [Std] Reversing Started to Released reverses picks and consumption, and moves BOM line Remain status from Ended to Material consumption. — [Reverse the production order status](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status) (2025-09-19)
- **Negative picking list.** [Unofficial, search excerpts only] Forum sources describe a "full reversal" picking list or a manual negative picking list, per lot, with the error "Quantity returned exceeds updated physical and financial quantity". — [Posting negative picking list](https://www.dynamicsuser.net/t/posting-negative-picking-list/55690); [Reversing Production Output and Consumption](https://warisdynamicax.blogspot.com/2020/03/reversing-production-output-and.html). Not found in current official docs.
- **Reverse pick for dispensing.** [Snippet] "Allow over-dispensing with reverse pick" returns the remainder through a generated pick list, for dispensing only. — [Production dispensing](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/quality-production-dispensing)

### Inferences
- The plan's final-issue mark on the MR line matches SAP closely: set at a decisive event, cleared by reversal, frees the requirement. SAP lets a person set it too. The plan sets it only by the last step's final entry, which is safer, but a job that stops early needs Close to act as TECO does.
- One difference to weigh: SAP's reservation item is per component line, so "one ink, front and back" could be two items, one per step, and final issue would then be a plain per-line event. The plan keeps one MR line and solves it with "the last step that uses the item". Either works, and the plan's is fine if the steps' planned material is frozen at release, as it says.
- D5 is right to name 312/262 as two things. Stock still in WIP moves back by a transfer. Stock already consumed comes back by 262, which must reference the original issue or line so the requirement reopens.
- D5 "job A → job B = return + issue" matches SAP. I found no direct order-to-order transfer for components.
- D5's reason code is ours; SAP pages read do not require one.
- D4's "≤ MR line still-to-issue" is stricter than SAP, which allows extra by unplanned 261. The plan's route for extra material should be stated (a new MR line, or an allowed over-issue with reason), or a job needing extra paper is blocked.

### Gaps
- "Consumption final" and "End picking list" were not found on any current Microsoft page. Search of Learn found no match, and GitHub code search on the docs repo returned nothing. From memory, picking list journal lines have an End flag that closes the remaining quantity on the BOM line, but this is not confirmed. The documented related terms are BOM line Remain status and the End job check box on the Report as finished journal. Check in a live system.
- 312 as the reversal of 311 is standard SAP numbering from memory; I did not find a page in this pass stating it. Page lists show 311 only.
- No official statement on whether a 262 needs its own batch to match the original issue.

## 9. Can you consume with no WIP step? Is our plain 'issue' the SAP 261?

### Takeaway
Yes on both counts. A goods issue straight from a storage location against an order is SAP's normal 261, and our MR-line 'issue' to a Job Card is functionally that. Issue to a cost center is a different movement, 201. D365 also has no step that must be a WIP transfer.

### Cited Findings
- **Movements by cost object.** [Std] 201 cost center, 221 project, 251 sale without sales order, 261 order, 281 network, 291 any account assignment. — [Goods Movements](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/95f56a29a41e4861ba3424598848ee2b/4d6df0468bf051b0e10000000a42189c.html)
- **Direct 261.** [Std] Choose goods issue, To order, and SAP proposes 261 and the components. Nothing in the procedure requires a prior transfer. — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- **Effect on the order.** [Std] Stock falls, reservation falls, material costs go to the order. — [Goods Issue for the Manufacturing Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f899ce30af9044299d573ea30b533f1c/c339c95360267614e10000000a174cb4.html)
- **Unplanned consumption.** [Std] EWM unplanned consumption posts 201, 261 or 291. — [Posting of Unplanned Goods Issue](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9832125c23154a179bfa1784cdc9577a/d6f87c227f894ba1b2c0d697189b73c4.html)
- **Bulk to cost center.** [Cfg] See section 3. — [Withdrawal to Cost Center](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2d95c3180a974e0aad07556ee4d28e94/b9945a8ee6d04f37a2ee07c1a56dc342.html)
- **D365.** [Cfg] "Available at location" consumes the moment material is picked; a Start-flushed line goes straight to consumption at order start; a material already at the input location needs no pick work. — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles); [Override default reservation principle](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/override-default-reservation-principle) (2025-06-17)
- **Plan's description of today.** "Material issue today = MR line issue, movement 'issue' straight out of the store." — `backend/docs/manufacturing-plan.md`

### Inferences
- Today's 'issue' against a Job Card's MR line is the SAP 261 in everything but name: it references the requirement, reduces stock and the hold, and needs no WIP step.
- Therefore the plan's WIP lot is an extra stage beyond SAP's simplest flow, not a requirement for SAP alignment. It earns its place by giving a job-level view of what is on the floor and allowing return before consumption. SAP's simple flow gives up that view; D365 keeps it.
- Where today's issue differs from 261: 261 needs a released operation and it debits order cost. I did not check the current code for either.
- Today's 'issue' would be 201 only if it were to a department with no job. The plan's `at_close` removal keeps ink away from that pattern.

### Gaps
- I did not read the platform code; this section relies on the plan's description.
- No D365 page on non-production consumption to a cost object (for example a movement journal to expense) was read.

## 10. What this means for D4, D5 and Floor material

### Takeaway
The flow holds up well. One wording claim is wrong (special stock and "311 to the order"), and ink should be described as a normal component at a production location, not SAP bulk. The rest are additions: edits on Usage Waiting, a route for extra material, and value at consumption.

### Cited Findings
- All findings are in sections 1 to 9. The table below applies them. Its right-hand column is my judgement, not a source.

### Inferences
| Plan item | SAP | D365 | Verdict |
| --- | --- | --- | --- |
| Rule 3 "jobCardId = special stock" | No order special stock; closest E, Q | Picked at input location for the order | Correct the wording; design stands |
| D4 store → WIP "311" | 311 is location to location, no value, stays plant stock, not tied to order | Raw material picking to input location | "311-like, plus our job tag" |
| D4 "takes its reservation" | Reservation stays until 261 | Status moves to Picked | Follows D365, not SAP; say so |
| D4 "≤ still-to-issue" | Extra allowed as unplanned 261 | Over-pick by % | Add a route for extra |
| D4 "cancel only while in WIP" | 262 possible while the order allows postings | Unpick before consumption | Fine and stricter; consumed stock uses D5 |
| D5 return 312/262 | 262 with reference reopens the reservation | Unpick, last pallet; negative picking list unofficial | Keep; require reference to the MI line |
| D5 job A → job B | Return plus issue | No direct route found | Matches |
| D6 first op consumes paper | 261 or backflush at op | Flush at op start or finish | Matches; post value here |
| Floor: one item, two places | Two storage locations, one material | Warehouse locations, one item | Matches |
| Floor: hold by quantity, no tin | Reservation; but bulk has none | Manual reservation means no physical hold | Stronger than both products' bulk pattern; keep |
| Floor: Stock Transfer any time, hold unchanged | 311 leaves reservation alone | *Staging* policy, unallocated | Matches |
| Send To Floor list | MF60 pull list | Replenishment or release to warehouse | Matches |
| Using: typed at step, 261 from production location | Confirmation with corrected quantity | Manual flush, mobile or floor interface, picking list | Matches D365 almost exactly |
| Using: batch named | Real batch or documentary batch at confirmation | Batch on the journal line | Matches |
| "skips reservation, line and job status checks" | Backflush goes to COGI rather than refusing; unplanned 261 needs no reservation | Must be a BOM item in the mobile flow | Reasonable; keep the job and item identity check |
| Freeing a hold: final-issue mark | Final issue indicator, auto or manual, reset on reversal | Remain status; exact end flag unconfirmed | Matches SAP |
| Over the hold | Unplanned 261 | Overconsume allowed | Matches |
| Short on floor: Usage Waiting | COGI, negative off | No queue; error log | Follows SAP; add edit, delete and write-off rules |
| Never negative | Default unless enabled twice | Advice is to disable | Matches |
| Close ends remaining hold | TECO deletes reservations; postings still possible; CLSD stops them | End job gives status Ended, which prevents further costs | Matches; D10 is stricter than TECO |
| Ink as bulk | Bulk is information only, no cost, no goods movement | No bulk flag; Manual reservation at location | Do not call it SAP bulk |

Practical wording fixes for a later edit by the owner:
1. Rule 3: replace "= special stock" with "job-tagged stock, our own design".
2. Movements: "issue to job (store → WIP, transfer like 311, with job tag)". State that value moves at consumption.
3. Usage Waiting: add change quantity, change batch, delete with reason, and what the hold does on delete.
4. D4: state how a job gets more than its MR line.

### Gaps
- The verdict column is my reading of the plan against documented behaviour; no system was tested.
- D365 "Replenishment" for Send To Floor was not read in detail; only linked from the release page.
