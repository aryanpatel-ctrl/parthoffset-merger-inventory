# Finished goods from production through quality to customer delivery: SAP S/4HANA and Dynamics 365 SCM, checked against our plan

How to read the sources in these notes (checked 2026-11-06):
- SAP pages marked **S/4 2025** were read in full at version "2025 FPS02 (Oct 2026)". **Cloud 2608** is S/4HANA Cloud Public Edition. **ERP EHP8** is the older SAP ERP 6.0 help: the concept normally carries into S/4HANA, but that page does not itself confirm 2026 behaviour. **4.6C** is decades old and is used only where nothing newer was found.
- **[search extract]** means the SAP Best Practices page could not be opened directly, so the wording comes from the search tool's extract of that page. **[SAP wiki]** is SAP's SUPPORT_CONTENT knowledge pages: published by SAP, but less formal than product help. **[Community]** is a forum source, the backup tier, and not confirmed.
- Microsoft pages show their `ms.date` where it matters. The Dynamics AX 2012 page is official but dated 2014.
- Standard = behaviour in the delivered product. Configurable = depends on Customizing or parameters. Unconfirmed = recalled knowledge with no official page found; these items sit under Gaps, not under findings.

## SAP: goods receipt from a production order, movement 101, automatic GR, final confirmation, tolerances, DLV

### Takeaway
Goods receipt is a separate posting from confirmation, in movement 101, either manual or automatic. Automatic GR hangs off a confirmation (partial ones too), not only the final one. DLV comes from goods-received quantity against the order and its tolerances, not from operations being confirmed.

### Cited Findings
- Standard: a goods receipt for an order is entered "as normal using the movement type 101", and if the item is assigned to a sales order the system sets the special stock indicator itself — [Sales Order Stock, ERP EHP8](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/6362bd534f22b44ce10000000a174cb4.html).
- Standard: the manual flow is MIGO, Goods Receipt, reference Order, movement 101. Partial quantities can be received before production ends — [Best Practices 1E1, Post Goods Receipt for Order, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/quality-management-in-discrete-and-process-manufacturing-1e1-rs/post-goods-receipt-for-order).
- Cloud also has the app Post Goods Receipt for Production Order (F3110), with batch creation, shelf-life checks and reason codes — [Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/819c7ae2d9754969a865280f0e9ec5ca.html).
- Configurable, automatic GR route 1: the control key of an operation can post the finished material to stock when that operation is confirmed. "A posting is also carried out for a partial confirmation." — [Automatic Goods Receipt, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e003b753128eb44ce10000000a174cb4.html).
- Only one operation per order may post automatic GR, normally the last. If several carry that control key, the system warns and posts nothing, to avoid double receipt, and the GR is then manual — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e003b753128eb44ce10000000a174cb4.html).
- Configurable, automatic GR route 2: the production scheduling profile can activate it. It then runs at the confirmation of the last operation that requires confirmation. The profile is ignored as soon as any operation has the control key setting. In collective orders it works only for the leading order — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e003b753128eb44ce10000000a174cb4.html).
- Tolerance behaviour: at GR the system proposes the open order quantity, the user can change it, and the system compares it and reports under or over delivery at once. The functions are the same as for purchase orders — [Underdeliveries, Overdeliveries, and Final Deliveries, ERP EHP8](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/fa63bd534f22b44ce10000000a174cb4.html).
- Delivery completed indicator: it means no more GR is expected, the order has status fully delivered, and the open quantity becomes zero even if the full quantity did not arrive. "You can still post goods receipts for remaining quantities, but these no longer change the status." — [same page](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/fa63bd534f22b44ce10000000a174cb4.html).
- Normally the final delivery indicator is set automatically at GR from the total quantity delivered, or manually by users — [Setting Final Delivery Indicator, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3dcec353b677b44ce10000000a174cb4.html).
- Status rule: "partially delivered" holds until the delivered total reaches order quantity minus underdelivery tolerance, or the indicator is set manually. "Final delivery" holds once the total is within tolerance limits or the indicator is set. This page is process-order help, ERP EHP8 — [Delivery to Stock: Updates in the Order](https://help.sap.com/docs/SAP_ERP_SPV/698b19fa88b846359bc611f11184c810/9687bf53f106b44ce10000000a174cb4.html).
- A partial GR sets PDLV on the order header and a complete one sets DLV. TECO still allows GR and CLSD does not — [SAP wiki, Production order and process order](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697900.html).
- The API that sets the indicator requires at least status REL and sets PDLV or DLV — [Set Delivery Completed Indicator, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/32b7021bba8048d4bdbf0a4623aae67a.html).
- Technical completion ends the order logistically: reservations and capacity requirements are deleted, the order cannot be changed, and it can be revoked. "After technical completion you can still make postings for the order" — [Technical Completion, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html).
- Old but direct on the dispatch link: with a control key that auto-posts GR, the order gets DLV "(delivered to warehouse)" and notifies workflow about the possible dispatch of the sales order — [4.6C](https://help.sap.com/saphelp_46c/helpdata/en/e3/cc9267463111d2a64e00104b57eaa3/content.htm?no_cache=true).
- Confirmation parameters (OPK4, per plant and order type) define the system reaction to under or overdelivery, referring to the tolerances on the order header's Goods receipt tab — [SAP wiki, Customizing of order confirmation](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697946.html).
- Costing: variances are not determined until DLV or TECO — [SAP wiki, Variance Calculation, search extract](https://help.sap.com/docs/SUPPORT_CONTENT/ficontrolling/3361878040.html).

### Inferences
- The accurate phrasing is "automatic GR is tied to a confirmation", not "tied to final confirmation". With the control key route, each partial confirmation of the packing step receives goods, which is close to D6's "packing posts FG receipt".
- The order's goods-receipt status and its confirmation status are two separate facts. Our plan's single "produced (last op final)" merges them; D6 still gives per-entry receipt quantities, so a delivered-quantity figure can be derived (rule 5).

### Gaps
- No official page found giving the exact message class or number for GR above tolerance on a production order. The purchase order equivalent is below, under over-receipt.
- That the order's tolerances default from the material master's work scheduling view is unconfirmed. Search found purchasing tolerances only.

## SAP: inspection type 04, inspection lot, quality stock, usage decision and postings, can quality stock be delivered

### Takeaway
With QM active for type 04, the whole GR goes to stock in quality inspection and a lot is created. Only the usage decision moves it out, and it can split by quantity. Quality stock is not withdrawable in the standard system, though Customizing can change that.

### Cited Findings
- Lot origin 04 is "Goods receipt from production", automatic or manual; origins are predefined by SAP and cannot be added — [Inspection Lot Origin, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2bc3ee8d1c83404e8cf62418640004f2/3a14c453f57eb44ce10000000a174cb4.html).
- Inspection type 04 is "Goods receipt inspection from production"; customers may define additional types — [Inspection Type, ERP EHP8](https://help.sap.com/docs/SAP_ERP/250374f0514e4e0f9057066374265eba/e6dfbd53e3acb64ce10000000a174cb4.html).
- Configurable: a lot is created automatically when a lot origin is assigned to the movement type and an inspection type is active in the material master — [Inspections for Goods Movements, ERP EHP8](https://help.sap.com/docs/SAP_ERP/250374f0514e4e0f9057066374265eba/af13c453f57eb44ce10000000a174cb4.html).
- At GR the default stock type is unrestricted, but when inspection at GR from production is set up in the material master, the stock posts to quality inspection instead — [Best Practices 1E1, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/quality-management-in-discrete-and-process-manufacturing-1e1-jp/post-goods-receipt-for-production-order?locale=en-US&state=PRODUCTION&version=2608). The order's stock type field shows the same proposal — [SAP wiki](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697900.html).
- "If you post the goods to inspection stock, you can only post the goods out of inspection stock via the usage decision in QM." — [Inspection for a Goods Receipt, ERP EHP8](https://help.sap.com/docs/SAP_ERP/250374f0514e4e0f9057066374265eba/2514c453f57eb44ce10000000a174cb4.html).
- Usage decision prerequisites: authorization, released lot, results for all required characteristics, all characteristics closed, all samples valuated, no blocking status. It can be manual or automatic through scheduled jobs — [Usage Decision for Inspection Lot, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2bc3ee8d1c83404e8cf62418640004f2/3a7fb6535fe6b74ce10000000a174cb4.html).
- After inspection completion the results can no longer be changed. Stock postings happen for lots created from goods movements, for example to unrestricted, blocked or scrap — [Inspection Lot Completion, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2bc3ee8d1c83404e8cf62418640004f2/c164ba53422bb54ce10000000a174cb4.html).
- Usage decision stock posting targets are: unrestricted, scrap, sample consumption, blocked, reserves, new material, return inventory posting. The quantity is free but "must not be higher than the remaining stock to be posted for the inspection lot" — [Create Stock Postings for an Inspection Lot, S/4 2025 API](https://help.sap.com/docs/PRODUCT_ID/a08e12a754cf4891b41a01a285d065bb/17fa05fae05847a68edc485d1dd33dca.html).
- 321 is "a transfer of goods from inspection stock to unrestricted-use stock" — [ERP EHP8](https://help.sap.com/docs/SAP_ERP/250374f0514e4e0f9057066374265eba/af13c453f57eb44ce10000000a174cb4.html).
- SAP's table lists 349 "blocked stock to QI stock" and 350 "blocked stock to QI stock - reversal", 322 as the 321 reversal, and 343 as blocked to unrestricted — [Movement Types for Customer Stock, ERP](https://help.sap.com/docs/SAP_ERP/486a00b003484f8e982245cb8d61a3bd/96d7c353b677b44ce10000000a174cb4.html).
- Scrapping is 551 from unrestricted, 553 from inspection, 555 from blocked; 122 is "Return deliveries to vendor" — [Goods Movement Type, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/ee6ff9b281d8448f96b4fe6c89f2bdc8/8b7b5fe73ef54063a2bfcfbe83cebd38.html).
- Best Practices flow: reject posts stock from "Q" to "B", accept posts to unrestricted — [Make Usage Decision, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/warehouse-internal-inspections-5ok-gr-f32d6e5a4e6b5a908db4fb6515fb9570/make-usage-decision?locale=en-US&state=PRODUCTION&version=2608).
- Can quality stock be delivered: "Stock in quality inspection or blocked stock is not available for withdrawals in the standard system. They can be defined as available in the Customizing system." — [Inventory Management: Stock Types, older retail build](https://help.sap.com/doc/a6a8c7536e8e2a4be10000000a174cb4/700_SFIN3E%20006/en-US/299bc7536e8e2a4be10000000a174cb4.html).
- Availability is a separate setting: quality stock (S2) is a selectable category in the checking rule's scope of check — [Scope of Availability Check, search extract](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f132c385e0234fe68ae9ff35b2da178c/d0960a564b52fb37e10000000a44147b.html).
- For a delivery the check "only considers stock and deliveries" — [Defining the Product Availability Check, Cloud, search extract](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/741d645473c50d4ee10000000a423f68.html).
- Alternative inspection point: origin 10 "Delivery to a customer with sales order" is automatic only — [Inspection Lot Origin](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2bc3ee8d1c83404e8cf62418640004f2/3a14c453f57eb44ce10000000a174cb4.html). Delivery creation is among its triggers — [Creation of Inspection Lots, search extract](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/2bc3ee8d1c83404e8cf62418640004f2/3714c453f57eb44ce10000000a174cb4.html).

### Inferences
- "350" reads oddly in SAP's own text: as the reversal of "blocked to QI" it moves QI to blocked, which is the reject direction. So our Movements list pairing 321 / 350 is the right pair, assuming the labels are explained to users.
- "122-like" has no production equivalent. 122 is a return to a vendor. For a production lot the reject paths are blocked, scrap or rework.
- Partial decisions are normal in SAP (900 accepted, 100 blocked from one lot). D8 should post by quantity rather than one status per receipt.

### Gaps
- No official page states which movement the usage decision posts for each target beyond 321. "To blocked = 350", "to scrap = 553", "to sample = 331" are unconfirmed at the level of a stated rule.
- Whether an outbound delivery can actually post goods issue from QI stock once Customizing makes it withdrawable is not confirmed. Do not rely on it.
- Whether an origin 10 lot blocks goods issue until its usage decision is not confirmed.
- Whether each 101 makes its own lot, or partial receipts collect into one lot, is configuration and not confirmed.
- Whether a 101 can be reversed (102) while the lot is open or after a usage decision is not confirmed.

## SAP: make-to-order, sales order stock E, 601 from E, 411 E, settling the production order

### Takeaway
A sales-order-linked production order receives into stock E, tied to that order item. It leaves by delivery on that order, or by 411 E into own stock. Settlement depends on whether E is valuated.

### Cited Findings
- Sales order stock is allocated directly to a sales order; "the finished product can only be delivered to the customer via the sales order" — [Sales Order Stock, ERP EHP8](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/6362bd534f22b44ce10000000a174cb4.html).
- It cannot be used for other sales order items or general inventory — [Make-to-Order, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/1427c273802f4052a64933db7d7bdf9a.html).
- GR against an order copies the sales order and item from the order. Other movements need movement type + E + sales order and item. Transfer between QI, blocked and unrestricted is allowed within E, as are scrap and sampling. Transfer to own stock is 411 E — [Sales Order Stock](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/6362bd534f22b44ce10000000a174cb4.html).
- 411 is "Transfer of special stock to own stock (only for sales order stock)" and 601 is "Goods issue for delivery" — [Goods Movement Type, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/ee6ff9b281d8448f96b4fe6c89f2bdc8/8b7b5fe73ef54063a2bfcfbe83cebd38.html).
- The special stock number is sales order (10 digits) + item (6 digits) — [Types of Stock, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/b2dee5e83e2446149294f9860a7c08f0/4f5bc4530b29b44ce10000000a174cb4.html).
- Configurable: E can be valuated or non-valuated. Non-valuated stock is managed via a cost collector and has no stock value overview until period-end settlement; valuated stock gives immediate value in FI — [Sales Order Stock](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/6362bd534f22b44ce10000000a174cb4.html).
- Valuated E can carry quantity separately only, or quantity and value separately, set in the requirements class — [Valuated Sales Order Stock, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/bba4b9537cceb44ce10000000a174cb4.html).
- Settlement: actual cost is debited to the order, each GR credits it, and settlement transfers the difference. At standard price it goes to a price difference account; at moving average it goes to inventory and revalues — [Settlement in Product Cost by Order or Period, ERP EHP8](https://help.sap.com/docs/SAP_ERP/6fe2dad9dab7486fb4469d13552824f2/5c35d85275c8d142e10000000a4450e5.html).
- Receiver: material for make-to-stock and valuated E; sales order item for non-valuated E — [same page, search extract of its table](https://help.sap.com/docs/SAP_ERP/6fe2dad9dab7486fb4469d13552824f2/5c35d85275c8d142e10000000a4450e5.html).
- In the Cloud edition, costs stay on the manufacturing order with valuated sales order stock, and variances are analysed after the entire planned quantity has been put into inventory — [Make-to-Order, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/1427c273802f4052a64933db7d7bdf9a.html).

### Inferences
- E2's "pieces above become free FG" is SAP's 411 E exactly: job-tied stock moved to own stock as a posted movement. Our lots with jobCardId and row need the same explicit document if extra FG is to become free.

### Gaps
- No single SAP page walks through 601 with E from a delivery. That the delivery issues from E with movement 601 follows from "Issues: goods issue for sales order" plus the 601 definition, but the sequence is not spelled out in what was found.

## D365: Report as finished journal, error quantity, Accept error, End job, reversal

### Takeaway
RAF is one transaction that puts good quantity on hand, optionally backflushing material and route. "Accept error" has nothing to do with error quantity: it skips the completeness checks. "End job" appears at two stages with different effects.

### Cited Findings
- RAF updates inventory as on-hand, allows partial quantities, allows error quantities with a reason, and can backflush, generate putaway work, post standard cost to ledger and create a quality order. Once the order reaches Reported as finished, "you can't report any more quantity" — [Report production orders as finished, 2026-05-27](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-production-orders-as-finished).
- Ways in: the status update function, route or job card journals, the RAF journal, the production floor execution interface (on the last job) and the Warehouse Management mobile app — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-production-orders-as-finished).
- Dialog fields: Good quantity, Error quantity, Error cause, End job, Accept error ("Set as needed"), and the result is a posted RAF journal; adjustments mean a new journal — [Report a production order as finished, 2025-06-17](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tasks/report-production-order-finished).
- Accept error, the only official definition found: RAF runs a process "to make sure that all operations are completed, and that material consumption is registered in inventory. To omit the verification process, select the Accept error check box." — [AX 2012 R3 help, 2014](https://learn.microsoft.com/en-us/dynamicsax-2012/appuser-itpro/report-production-orders-as-finished). Current docs only list the field; it still exists as `AcceptError` in the MES API — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration).
- [Community] Accept error suppresses the log for finished above started, unreported operations and undelivered materials, with a warning about under-consumption — [Dynamics Community thread](https://community.dynamics.com/forums/thread/details/?threadid=63584642-6d9c-4e85-9faf-7d6895a38601).
- Error quantity value: it can be allocated to the good quantities or posted to a dedicated scrap account — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting).
- The parameter "Increase remain qty with error qty" exists on Production control parameters; the KB uses it to fix a journal error — [KB 4612891](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/quantity-ordered-cant-reduced-post-report-as-finished-journal).
- End job at RAF: "If the production order is completed, select the End job check box to change the remaining status to Ended. Otherwise, leave the field empty to enable reporting of additional quantities" — [Production process overview, 2025-07-10](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview). AX 2012 says this moves the order to Reported as finished — [AX 2012](https://learn.microsoft.com/en-us/dynamicsax-2012/appuser-itpro/report-production-orders-as-finished).
- End job at cost calculation: actual cost replaces estimates and the order becomes Ended, which prevents further cost posting — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview).
- Ledger: RAF updates inventory through the journal; with WIP accounting a ledger journal reduces WIP and raises finished goods at the product's standard cost — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting).
- Reversal by status: from Reported as finished the order can go back, then estimation and scheduling must be rerun. Started to Released "reverts all items that were reported as finished" and also reverses picked material and route reporting — [Reverse the production order status, 2025-09-19](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status).
- Reversal by journal: a Full reversal proposal creates negative RAF lines per inventory dimension set. This is preview, needs 10.0.50+ and a feature flag, for orders in Released, Started or Reported as finished — [Create RAF journal lines from a proposal, 2026-10-15](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-report-finished-journal-lines).
- Known issue: reversing a marked RAF leaves an open transaction with the same dimensions, batch included, because marked sales transactions inherit the batch — [KB 4612469](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/inventory/reverse-report-as-finished-creates-open-transaction).

### Inferences
- Do not borrow "Accept error" as a word for "accept the rejected pieces". It is a force option, the nearest thing in standard D365 to "report finished although the shop-floor record is incomplete". It still needs a production order, and it still posts a receipt with cost.
- D365 runs on one stage field, which is simpler than SAP's separate CNF and DLV, but it means a single End job choice has to carry "no more quantity expected".

### Gaps
- No current Microsoft page defines Accept error. The 2014 definition is assumed to hold.
- No Microsoft SCM page says whether RAF can be reversed after the goods shipped. Business Central refuses reversal when output is applied to an outbound transaction — [BC doc](https://learn.microsoft.com/en-us/dynamics365/business-central/production-cancel-production-orders-that-have-consumption), but BC is a different product and this does not carry over.

## D365: quality orders, quality associations, inventory blocking

### Takeaway
Quality is driven by rules on events, not by a stock type. By default the block covers only the quality order's quantity, so unsampled quantity stays free unless Full blocking is set. That is the largest difference from SAP's 100 percent into Q.

### Cited Findings
- A quality association defines the event, tests, AQL and sampling plan. For production, the event type is Report as finished or Registration — [Quality associations, 2026-07-27](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).
- Production quality orders can generate before or after RAF; destructive tests only after, since material must be on hand. Execution is Before or After — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).
- Per updated quantity Yes makes a new quality order for each RAF. No makes orders on the first RAF only. Example: 10 percent, RAF 30 gives QO for 3, RAF 70 gives QO for 7 — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).
- Event blocking: End "Blocks processing of the document until the associated quality order is validated and closed"; None does not — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).
- "While there are open quality orders, inventory quantities are automatically blocked from being issued." Full blocking decides whether that is the quality order quantity or the source line quantity — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).
- An automatically generated order follows the item sampling for both blocked and inspected quantity; Full blocking blocks the whole line "regardless of the item sampling quantity". The Expected receipts option is on by default for quality order blocks, so planning treats them as coming back — [Inventory blocking, 2025-08-13](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking).
- Conflict in Microsoft's own docs: the Item sampling page says Full blocking blocks the lot "when a test fails" — [Quality item sampling, 2026-03-11](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-item-sampling), while Inventory blocking and Quality orders say it applies "during inspection" — [Inventory blocking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking).
- Blocking inventory statuses cannot be used for sales orders or outbound transactions — [Inventory blocking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking).
- Failure route: Quarantine upon validation failure can create a quarantine order automatically — [Quality associations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations). A quality order "can update the inventory status or the batch attributes" — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview).
- Quality order flow: results, then Validate. A validated order can be reopened. A certificate of analysis can come from a quality order, and approval workflows are preview — [Quality orders, 2026-10-23](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-orders); [Inspect the quality of goods, 2021](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/tasks/inspect-quality-goods).
- A sales-side quality order can generate before picking or before the packing slip update — [Quality associations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).

### Inferences
- Printing/pharma packaging wants SAP's model: nothing ships until the job's lot is decided. In D365 that takes Full blocking; the default sample-only block would be wrong for us. D8 as planned (all FG into quality stock) is the SAP model.

### Gaps
- What happens to the blocked quantity after a failed validation, outside the quarantine route, is not clearly stated in the pages read. The warehouse page describes only blocking reducing as orders validate — [Quality management for warehouse processes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-management-for-warehouses-processes).

## D365: make-to-order through marking, reservation of output, sales order packing slip

### Takeaway
D365 has no special stock. The sales link is marking or reservation on ordinary inventory. The packing slip is the physical issue, with an optional ledger posting.

### Cited Findings
- Production orders can be created directly from a sales order line — [Production order lifecycle overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders).
- Marking links supply and demand, is optional and "almost permanent", and was introduced for FIFO and LIFO costing. At firming, Update marking offers No, Standard, Extended and single-level variants — [Inventory marking, 2025-07-21](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/marking).
- Reservation can apply to specially ordered items and production orders: "you can mark items that are produced for and adjusted to specific orders". The Reserve ordered items option allows reserving receipts on order against issues; when cleared, only physically received items can be reserved — [Reserve inventory quantities](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/reserve-inventory-quantities).
- Packing slip posting: Quantity is All, Deliver now or Picked, and a partial shipment leaves the order Open. Status becomes Delivered once all lines are fully shipped — [Ship sales orders without warehousing](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/tasks/ship-sales-orders-without-warehousing).
- Configurable ledger effect: a packing slip posts to GL only if Post packing slip in ledger, the item model group's Post physical inventory and the posting profile accounts are set; standard cost items post regardless — [Sales order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/sales-order-posting).
- Picking requirements on the item model group blocks a packing slip or invoice before the picking list is posted; Deduction requirements blocks an invoice before the packing slip — [Inventory costing FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq).
- Reversal of RAF on a marked order passes through the sales line, because "the sales order transactions will inherit the batch number" — [KB 4612469](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/inventory/reverse-report-as-finished-creates-open-transaction).
- Fulfilment policies can require a percentage physically reserved before release to the warehouse — [Make-to-order supply automation](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/make-to-order-supply-automation).

### Inferences
- SAP makes the customer tie a stock segment. D365 makes it a link on a transaction. Our "lot carries jobCardId" is the SAP pattern, and it fits our rule 3 better.

### Gaps
- No documentation found for a "Reservation" field at RAF that reserves output for the sales line. The MES RAF message lists no such field — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration). How RAF flips a marked or reserved-ordered sales line to reserved physical is not described in the pages read.

## Central question: can a delivery be posted for goods production has not received, and is "Mark Produced" a recognised practice?

### Takeaway
Neither product offers this as a normal path. The only way in either is to allow negative stock, a configuration switch that both vendors frame as an exception to be corrected. Direct delivery does not apply, since it is vendor-supplied. "Receipt with no production order" exists in both products as a posted, numbered document, never as a status flag. A status-only Mark Produced has no equivalent; a posted one does, but it loses cost and batch links.

### Cited Findings
- SAP negative stock, intent: "required if, for example, goods issues are entered before the corresponding goods receipts for organizational reasons and the material is already physically located in the warehouse." — [Allowing Negative Stocks, ERP EHP8](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/3657b953cccbb34ce10000000a174cb4.html). The same wording appears in [Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/7f47a6d9441c46ac86c96fd27f6015f0/04c8a518f5934c1faf690f30f4b74722.html).
- SAP negative stock, configuration: it must be allowed per valuation area and storage location, and the indicator set in the material master. For special stock, sales order stock E included, it is activated in the valuation area and for the special stock in the plant. The page scopes it to unrestricted-use stock — [same ERP page](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/3657b953cccbb34ce10000000a174cb4.html).
- SAP negative stock, duty: once the receipts are posted "the book inventory balance must no longer be negative", and "Negative stocks always indicate that physical movements must be entered in the system at a later stage." — [same page](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/3657b953cccbb34ce10000000a174cb4.html).
- SAP negative stock, value: at moving average price the system switches to standard-price logic while negative, the last price is held, and differences from receipts go to the price difference account — [Negative Stocks at Moving Average Price, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/7f47a6d9441c46ac86c96fd27f6015f0/04c8a518f5934c1faf690f30f4b74722.html).
- Picking before goods issue: the picked quantity is entered, the delivery becomes Ready to Post GI, then GI is posted — [Best Practices, Perform Picking and Post Goods Issue, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/empties-for-retail-5fk-tw/perform-picking-and-post-goods-issue-for-outbound-delivery-ea37be55773c446fb403cf5891fade30?locale=en-US&state=PRODUCTION&version=2608).
- [Community, 2014] A forum poster describes creating the delivery after the goods receipt as the usual process, with some cases of delivery before it. This is weak, single-thread evidence, read only as a search extract — [archive.sap.com thread](https://archive.sap.com/discussions/thread/3501422).
- D365: "In general, don't allow physical negative inventory, because you can't have less than zero of a tangible item in your warehouse." Microsoft asks for a clear correction process "because it can adversely affect costing". Disabling Physical negative prevents items "from being picked, packed, or sold on sales orders and production orders" — [Inventory costing FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq).
- D365 cost effect: a negative issue uses the default item price, or zero if none exists, which distorts later averages. Include physical value with Physical negative can inflate running average cost — [same FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq).
- D365 scope: item model group negative settings affect all inventory and warehouse processes, and the location profile cannot override them — [KB 4613622](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/warehousing/location-profile-set).
- Direct delivery is vendor-based in both. SAP third-party: "you pass the order along to a third-party supplier who then ships the goods directly to the customer" — [Third-Party Order Processing, search extract](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/7b24a64d9d0941bda1afa753263d9e39/6f66b65334e6b54ce10000000a174cb4.html). D365 direct delivery posts the sales packing slip from the purchase receipt, net inventory zero — [Ship orders as direct deliveries, search extract](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/tasks/ship-orders-direct-deliveries).
- Receipt with no order, SAP: 521, 523, 525 are "Goods receipt without order" to unrestricted, inspection, blocked; 561 is initial entry of stock balances — [Goods Movement Type, S/4 2025](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/ee6ff9b281d8448f96b4fe6c89f2bdc8/8b7b5fe73ef54063a2bfcfbe83cebd38.html).
- Inventory offsets depend on the account grouping of the movement type. Standard groupings include AUF for goods receipts for orders and for order settlement, and ZOF "for goods receipts without production orders" — [GBB Offsetting Entry For Inventory Posting, SAP Best Practices, search extract](https://help.sap.com/docs/s4hana-best-practices/ycoa-1f2ae10b96f740759d66e695f953aa8f/gbb-offsetting-entry-for-inventory-posting). No page was found that links ZOF to 521 by number.
- Backflush with no order, SAP: repetitive manufacturing posts GR (131) and issue (261) with BOM explosion at the end of production, and needs a production version and a product cost collector — [Carrying Out the Backflush, S/4, search extract](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/48b24fbadbee4e0b9dae0e2b72762e68/6a6bb6531de6b64ce10000000a174cb4.html); [Best Practices, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/produce-and-sell-standard-products-inventory-management-54u-cl/confirm-repetitive-manufacturing-inclusive-backflush-of-materials).
- Receipt with no order, D365: BOM Report as finished is, "conceptually", the same as an order RAF, for "simple assembly and kitting processes". It consumes per BOM, and the Max page limits by on-hand components — [Report BOMs as finished](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-boms-as-finished).
- Traceability: SAP's where-used records are "formed from the data from inventory postings", and batches in production are linked via production, process and subcontract orders — [Batch Where-Used List, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/64feb753128eb44ce10000000a174cb4.html).

### Inferences
Ranking of the routes, from what the sources show:

| Pattern | Recognised? | What it posts | Accounting effect | What is lost |
|---|---|---|---|---|
| Normal: confirm or RAF, then deliver | Standard | Order receipt, then issue | Order credited, COGS at delivery | Nothing |
| Backflush at end (SAP 131, D365 RAF with auto consumption, Accept error) | Standard, a sanctioned shortcut | Receipt plus assumed consumption | Costed from BOM | Accuracy of actuals. With Accept error, the check itself |
| No-order receipt (SAP 521/523, D365 BOM RAF without order) | A real movement, with a separate account path | Stock in, no order link | Offset goes to a no-order account (521) or BOM-driven consumption (D365 BOM). The order, if any, is not credited, so its cost stays open | Order link. Input-to-output batch trace for 521 |
| Initial entry (SAP 561) | Standard for go-live stock, not for production | Stock in as an opening balance | Offset to an initialisation account (not confirmed here) | Everything before cutover |
| Negative stock, then GR later | Vendor-tolerated exception that needs explicit configuration | Issue first, receipt catches up | Issue valued at last price, default price or zero; differences later to price difference | Availability truth meanwhile, cost quality; D365 warns explicitly |
| Status flag only, no stock document | No equivalent found in either product | Nothing | None at all | No document, so nothing to reverse, QC or trace |

- Our situation is not SAP's negative stock case. SAP's example assumes goods physically arrived and only data entry lags. That matches "the job really ended, the floor has not typed it", which is the real reason for Mark Produced. So negative stock is a usable analogy for cause, but our rule "Stock never goes negative" rules it out, and it would add a value distortion.
- If a temporary Mark Produced is kept, the recognised shape is SAP's 523: a numbered document, an actual quantity typed (not the planned quantity), a reason and a right, posted to quality stock through its own movement type (not 101), so that reports can always separate real production from marked. It should state clearly that it claims no material consumption and no input batches.
- A Mark Produced that posts nothing can never satisfy D9, because D9 picks FG lots. It would keep dispatch on planned quantity, which is the behaviour the plan calls the gap today, and it would be a second flow against rule 9. If it posts, it satisfies rules 2 and 3 and D9 runs unchanged.
- For a pharma customer, a marked lot has no input batch trail, so the job would fail the audit question the plan itself cites for ink ("which batch went into a job"). It should be refused, or at least flagged, on such jobs. The accounting consequence for D11 is that the job has no actual cost to set against the marked quantity, so a marked job's FG value can only be the frozen planned cost (E6).

### Gaps
- No official statement was found on whether SD's delivery availability check, or any standard control, stops goods issue into negative stock when negative stock is allowed. The extracts show the check considers stock and deliveries only, and that picking precedes GI. Whether a delivery can be created at all with zero stock depends on the item category and checking rule (unconfirmed).
- No statement found on negative stock for batch-managed materials in either product, or for items under QM.
- No vendor source treats a "mark as produced" step by name. The ranking above is my inference from adjacent documented functions.
- The accounting effect of 521 is inferred from the account grouping description, not from a documented posting example.

## Ganged job: one sheet, several products for different customers

### Takeaway
Neither product has a "gang". The nearest standard is joint production (SAP co-products) or batch order co-products (D365). Both receive per product on one order, and both split cost by a rule.

### Cited Findings
- SAP: one production order yields co-products. The main product is on the header with its own item, and each co-product gets a separate order item. BOM items carry negative quantities and the co-product indicator. Benefits: "Main product and co-products are settled to different receiving stocks", and goods movements can post simultaneously — [Joint Production, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/753b77a7bb224b5dac3c80ebc0f57b13.html).
- SAP GR: all co-products are proposed by default at GR, and the credit goes to the relevant order item — [Co- and By-Products, search extract](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/af04b753128eb44ce10000000a174cb4.html). Co-product GR can also post in the confirmation — [Goods Receipt of Co-Products in Confirmation, search extract](https://help.sap.com/docs/SAP_ERP_SPV/39d6d7a325d04826b95328b25fad91ab/2deac353b677b44ce10000000a174cb4.html).
- SAP cost: costs land on the header, then distribute to items by equivalence numbers, by rules PP1 (apportionment structure), PP5 or PP6 — [Joint Production](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/753b77a7bb224b5dac3c80ebc0f57b13.html).
- SAP MTO: valuated sales order stock works for co-products, with "the special stock ... on manufacturing order item level" — [Make-to-Order, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/1427c273802f4052a64933db7d7bdf9a.html).
- D365: batch orders use Formula BOMs where co-products and by-products can be end products — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview). RAF lines can carry `ProductionType` Co_Product — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration).
- D365 cost: Total cost allocation splits cost between formula item and co-products as a weighted average over reported quantities; the allocation page helps when reported quantities differ from scheduled ones — [Total cost allocation](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/methodology-total-cost-allocation).

### Inferences
- D2 and D6 (per-row pieces after die-cut) and D11 (sheet cost split by UPS share) follow the same shape as SAP co-product items and equivalence numbers. Ours is cleaner because rows are peers. SAP forces one product on the header as "main", while a gang has no main product.
- Per-row receipt, per-row QC, per-row lot carrying the order/customer is right: the SAP equivalent is special stock at order item level.
- One rejected row should not block other rows' lots. SAP's per-item receipts suggest that shape, but no page confirms how inspection lots form per co-product.

### Gaps
- No vendor documentation on printing gang runs was found in official sources.
- Inspection lot creation per co-product item in SAP is not confirmed.
- D365 co-products tied to different sales orders by marking or reservation is not confirmed. Co-products are documented for batch orders, not plain production orders.

## Over-receipt: receiving and shipping more than ordered

### Takeaway
Two separate limits exist: over-receipt from production against the production order, and over-delivery on the sales line against the sales order. Both are percentages on the document (or "unlimited"), not "whatever was produced". Our dispatch uses the produced quantity as its limit, which is a different rule.

### Cited Findings
- SAP PP: GR above open quantity is compared and reported, with the functions the same as for purchase orders — [ERP EHP8](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/fa63bd534f22b44ce10000000a174cb4.html). The tolerance sits on the order header Goods receipt tab, and OPK4 sets the confirmation reaction — [SAP wiki](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697946.html).
- SAP purchasing rule, by reference from the above: no message within tolerance; a message beyond it; "Unlimited over-delivery" exists — [SAP wiki, Under and Overdelivery Tolerances](https://help.sap.com/docs/SUPPORT_CONTENT/spmm/3362168122.html).
- SAP delivery: under and over tolerances are percentages set in the reference document and "You cannot change the tolerances in the delivery process". Outside tolerance the system issues a warning; Unlimited Overdelivery allows any size with no message — [Tolerance Check, S/4 2025](https://help.sap.com/docs/PRODUCT_ID/9832125c23154a179bfa1784cdc9577a/a9cbcb53ad377114e10000000a174cb4.html). That page is delivery-processing help and names inbound and outbound delivery orders, EWM style.
- SD item fields: overdelivery tolerance (UEBTO), underdelivery tolerance (UNTTO), partial delivery at item level (KZTLF), max partial deliveries (ANTLF) — [Sales and Distribution Monitor, 2023](https://help.sap.com/doc/650a1d76a07c4c82933e289e6ad7bae2/2023.1/en-US/SDM-EN_1.pdf).
- D365 production: RAF can post above the order quantity. The MES API has `RespectFlushingPrincipleDuringOverproduction` — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration).
- [Community] An RAF of 8 on an order of 7 posted; the suggested control was quantity validation in manufacturing execution defaults, unconfirmed — [dynamicscommunities thread](https://dynamicscommunities.com/community/groups/dynamicsfoax/forum/topic/prevent-report-as-finished-quantity-to-exceed-production-order-quantity/).
- D365 sales: the Overdelivery percent is on the order line (Line details, Delivery). A packing slip above it errors: "Overdelivery of line is %1 percent, but the allowed overdelivery is only %2 percent." — [KB, quantity exceeds over-delivery](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/warehousing/quantity-exceeds-over-pack-slip). Warehouse over-picking respects the same line limit — [Over-picking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/over-picking-for-sales-and-transfer-orders).

### Inferences
- In all three systems over-production is a receipt fact first and a shipment decision second. In MTO SAP, extra received into E can only ship on that order; beyond tolerance it must go 411 E to own stock.
- The comment in dispatch-rules.ts calls the produced limit "as SAP's over-delivery tolerance". It is not the same: SAP's limit is a percentage on the sales item, and ours lets everything produced go. The sensible future shape is two checks: `dispatched + qty ≤ QC-passed FG on hand` (a stock fact) and `≤ ordered × (1 + over %)` (a commercial limit, warning or approval), with Completed (Extra) kept. Printing's habit of over-running makes the second one a real setting.
- The plan has "FG over-receipt %" for production but no sales over-delivery % for D9. It needs a decision, because the owner decision of 2026-10-31 sets no percentage.

### Gaps
- SD-level enforcement in S/4HANA (warning vs error at delivery or at PGI, including picking) was not confirmed beyond the page above. The field-level text on the sales item was not read.
- Exact D365 setting that stops RAF above order quantity is unconfirmed.

## Batch and expiry: order batch on finished goods, tracing FG batch to input batches

### Takeaway
Both products keep traceability from posted movements, so trace quality depends on batch being posted at every issue and receipt. SAP has a documented weakness that matches ours: several output batches on one order total together.

### Cited Findings
- SAP batch: header batches on an order are created with CORW, and when the material is batch-managed, goods are received in batches — [SAP wiki](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697900.html). F3110 can create and edit batches at GR — [Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/819c7ae2d9754969a865280f0e9ec5ca.html).
- SAP expiry, configurable: the check must be active for plant and movement type, with minimum remaining shelf life or total shelf life in the material master. If so, the SLED or production date must be entered at GR — [same page](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/819c7ae2d9754969a865280f0e9ec5ca.html).
- SAP calculates SLED from production date + total shelf life at GR — [Checking and Calculating the SLED, ERP, search extract](https://help.sap.com/docs/SAP_ERP/3db8848948314edeabbea684714e1055/1effb753128eb44ce10000000a174cb4.html). The system rejects a GR under minimum remaining life, and the date lives on the batch — [Expiration Date Check, ERP, search extract](https://help.sap.com/docs/SAP_ERP/96bf9ad642cf4b26a29595e3d573fb8c/c763bd534f22b44ce10000000a174cb4.html).
- SAP where-used: it answers in which batches a batch was used and from which batches it was created, for complaints and product safety. Top-down is usage, bottom-up is origins. It shows orders, supplier batches, material documents and inspection lots with usage decision status — [Batch Where-Used List, Cloud 2608](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/64feb753128eb44ce10000000a174cb4.html).
- SAP limits: only batches with a receipt or issue posting appear (those chosen at release do not); plant-to-plant and storage location transfers are excluded; every material in the chain must be batch-managed — [same page](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/64feb753128eb44ce10000000a174cb4.html).
- SAP constraint: "When several output batches are produced in a process order or a production order, the system forms a total for the input and output batches... the batch where-used list cannot distinguish between various production runs (charges)." It also cannot be used for "production orders with account assignment" — [same page](https://help.sap.com/docs/SAP_S4HANA_CLOUD/32da8359c8ee4e8b8e8c5e15cacba5aa/64feb753128eb44ce10000000a174cb4.html).
- SAP rework: components on a rework order are not shown in top-down analysis, but bottom-up works — [Best Practices 6A9, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/rework-with-quality-management-consumer-products-6a9-us/batch-information-cockpit-top-down-and-bottom-up-analysis?locale=en-US&state=PRODUCTION&version=2608).
- D365 tracing: Item tracing needs a tracking dimension. Backward finds the source and production orders; forward finds sales orders and customers. Details include quality orders and nonconformances, exportable as XML — [Item and raw material tracing](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/trace-items-raw-materials-inventory-production-sales).
- D365 tracked components: associates component batch numbers with finished batch numbers, from 10.0.40, on by default from 10.0.45 — [Tracked components](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tracked-components). A Traceability add-in with an API is preview — [Traceability app](https://learn.microsoft.com/en-us/dynamics365/supply-chain/traceability/traceability-app-use). Batch records exist for process manufacturers — [Electronic batch records](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/quality-electronic-batch-record).
- D365 expiry: shelf life needs batch tracking; expiry is manufacturing date + shelf life period; FEFO is set on the item model group; customer sellable days stop near-expiry shipment; disposition codes can block reservation for sales — [Master planning for limited shelf life, search extract](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/shelf-life); [Reserve the same batch for a sales order, search extract](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/reserve-same-batch-sales-order).
- D365 caution: master planning does not support both batch expiry and blocking inventory status; Microsoft recommends disposition codes for expired batches — [Inventory blocking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking).
- D365 RAF carries `ItemBatchNumber` per line, and quality orders can be per tracking dimension — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration); [Quality associations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations).

### Inferences
- For a job with one paper batch and several FG rows or order batches, SAP's total is the honest answer at sheet level: every row used that paper. Our trace can do better than SAP only if entries record which input batches were on which operation or round (D6, D4, the floor batch). That matches the plan's backward trace on WIP and floor usage. Reprints (E4) are a second "charge" and should stay separable.
- FG lot expiry should be derived and stored on the FG lot at receipt, and D9 should warn or refuse on it. The plan does not say so yet.

### Gaps
- Whether the where-used constraint on "production orders with account assignment" hits sales-order stock orders is not stated. It seems aimed at receipts without a batch number; verify before relying on either reading.
- How D365 assigns a finished batch at RAF when none is typed (number sequence setup) was not confirmed.
- SAP's batch derivation (passing attributes such as SLED from input to output) exists as a Best Practices scope, [Batch Derivation](https://help.sap.com/docs/s4hana-cloud-best-practices/batch-derivation-consumer-products-77g-cz/overview-table), but was not read in detail.

## How our plan compares: D6, D8, D9, E5, E9, Movements, dispatch today

### Takeaway
D6, D8 and D9 follow SAP's order closely and are sound. The gaps are: E9 and moved cards have no route into D9; the Movements list lacks scrap, sample and rework movements; there is no sales over-delivery percentage; and QC decisions need quantity splits.

### Cited Findings
- Our plan and code, read directly: [manufacturing-plan.md](/Users/aryanpatel/Desktop/parthoffset-platform/backend/docs/manufacturing-plan.md) and [dispatch-rules.ts](/Users/aryanpatel/Desktop/parthoffset-platform/backend/src/modules/dispatch/domain/dispatch-rules.ts). Today `checkLine` refuses when produced is 0 or `dispatched + quantity > produced`, allows above ordered up to produced as Completed (Extra), and posts no stock. Per the plan, "produced" today means Job Cards' planned production quantity.
- SAP rework flow: a partial confirmation with rework quantity creates a rework order, stock moves blocked to unrestricted, goods issue of the defective material, rework confirmed, GR, then re-inspection and a new usage decision — [Best Practices 6A9 Overview Table, search extract](https://help.sap.com/docs/s4hana-cloud-best-practices/rework-with-quality-management-consumer-products-6a9-be/overview-table).
- D365 alternatives for failed goods: quarantine orders, nonconformances, and a new quality order after correction — [Quality management processes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-management-processes).

### Inferences
| Our item | SAP | D365 | Verdict |
|---|---|---|---|
| D6: packing posts FG receipt per row/batch | Auto GR on packing control key, partials too; 101 | RAF at last job, PFE | Matches. Per-entry receipt = partial confirmations. Keep receipt out of earlier operations (one operation only, as SAP requires) |
| D6: receipt goes into FG quality stock | 101 + QM type 04 sends all to QI | Only sample blocked unless Full blocking | Follows SAP. Correct for us |
| D6 undo: refused once QC'd or dispatched | No stated rule found | Reset status or negative RAF, with marked-batch issue | Stricter and clear. Keep |
| "FG QC per category" setting | QM active per material | Association per item/group/site | Matches. Where QC is off, receipt goes straight to usable (SAP's default unrestricted) |
| D8: accepted/rejected/rework | Usage decision, split by quantity; scrap, sample, blocked, unrestricted | Validate; quarantine | Add quantity split per outcome, as a single receipt often has both. Add sample consumption |
| D8 after decision | Results locked after completion | Reopen allowed | Decide if a reopen exists; rule 2 suggests reversal, latest first |
| D9: only QC-passed FG; lines pick FG lots | Delivery from unrestricted/E; QI not withdrawable by default | Packing slip; open QO blocks issue | Matches SAP. Stricter than D365 default |
| D9 limit | SD % tolerance plus stock available | Line % errors at packing slip | Add a commercial over % alongside the stock check |
| D9 cancel reverses (602) | Reverse PGI | Packing slip correction (not read here) | Fine. 602 is not in the SAP list read; treat as unconfirmed |
| E5: blocked FG → job WIP → rework → receipt → new inspection | Blocked → unrestricted → 261 to rework order → 101 → new lot and usage decision | Quarantine order | Same loop, including the second inspection. SAP uses a separate rework order; ours reuses job WIP. Movements list has no movement for blocked to WIP, and the rework's value is not addressed |
| E9: card counts once produced; moved complete counts as made | Nothing comparable; go-live stock uses 561 | Opening balance journals (not read) | Conflict: under D9 a moved complete card has no FG lots to pick. Needs an opening-FG movement at cutover or a rule that D9 skips lot picking for those cards, which is a second flow against rule 9 |
| Movements: 101, 321/350, 601/602 | All exist | Not movement-coded | Missing from ours: scrap (553/555), sample (331, unconfirmed), blocked-to-WIP, FG to free stock (411 E for E2), customer return (653). Also the "plants on/off" wording in D9 and Movements conflicts with rule 9 |
| Rule 3 special stock (WIP lots with jobCardId) | Sales order stock E | Marking | Extend to FG lots if extras must stay tied to the order until released |

### Gaps
- D365's correction of a posted packing slip and its opening balance journals were not read. Those table cells are not sourced and are labelled as such.
- How much of E9 remains after M4 is a decision for the owner, not a product fact.
