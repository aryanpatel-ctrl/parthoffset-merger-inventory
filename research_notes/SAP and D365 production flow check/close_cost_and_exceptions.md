# Closing, costing and exceptions on a production order: SAP S/4HANA and Dynamics 365 Supply Chain Management, compared to our manufacturing plan

Sources and marks used in these notes:
- SAP pages were read in full from help.sap.com, S/4HANA on-premise version 2025.002 and S/4HANA Cloud Public Edition version 2608.500, unless the bullet says otherwise. help.sap.com shows nothing to a plain page fetch, so the text came from the portal's own content service; the links below are the normal page links.
- Microsoft pages were read in full from learn.microsoft.com. Most were last built in Sept or Oct 2026; the page date is given where it matters.
- **[Standard]** = default product behaviour. **[Config]** = depends on a setting. **[Support Content]** = SAP's knowledge pages on help.sap.com, official site but not product documentation. **[Community]** = SAP Community, backup only, old threads. **[Not confirmed]** = no official text found; do not rely on it.
- Plan references (D5, E2, rule 2 and so on) are to `backend/docs/manufacturing-plan.md`.

## SAP: how an order is ended (DLV, TECO, CLSD, reservations, postings, dispatch)

### Takeaway
SAP ends an order in separate layers: DLV says goods are in, TECO ends logistics, settlement clears the money, and CLSD locks the order. TECO is a light step that removes open demand, blocks order changes, and still allows postings; the hard lock and the checks (balance 0, no open purchase documents) sit on CLSD.

### Cited Findings

**DLV (delivered)**
- [Standard] Goods receipt sets "partially delivered" until total delivered reaches order quantity minus underdelivery tolerance, or until "Del.compl." is set by hand at goods receipt — [Delivery to Stock: Updates in the Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ef03b753128eb44ce10000000a174cb4.html)
- [Standard] Final delivery means no further goods receipt is expected, "However, it is still possible to post goods receipts for remaining quantities." — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ef03b753128eb44ce10000000a174cb4.html)
- [Config] Delivery outside the header's under/over tolerances gives a warning or an error — [What Checks are Carried out During a Goods Receipt?](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e303b753128eb44ce10000000a174cb4.html)
- [Standard] The delivery completed indicator needs at least status REL; setting it sets PDLV or DLV and the actual finish date — [Set Delivery Completed Indicator](https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/32b7021bba8048d4bdbf0a4623aae67a.html)

**TECO (technically completed)**
- [Standard] Purpose, as written: ending an order "from a logistical viewpoint", usually when execution must stop early or could not run as required and open requirements should be deleted — [Technical Completion of a Production Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Config] The only prerequisite is that no system or user status forbids business transaction BTAB — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Standard] What TECO does: order no longer relevant to MRP; reservations deleted; capacity requirements deleted; purchase requisitions for external operations or non-stock materials deleted; order and operations get TECO — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Standard] After TECO the order cannot be changed, only displayed — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Standard] Postings stay open: "After technical completion you can still make postings for the order", for example a forgotten material withdrawal or confirmation — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Standard] Reversible: Functions > Restrict processing > Revoke technical completion. TECO can also be set in mass processing — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)

**CLSD (closed)**
- [Standard] CLSD: no more costs can be posted, "confirmations and goods movements are no longer permitted"; the order cannot be changed except to revoke CLSD or set the deletion flag; all TECO actions are also executed — [Closing a Production Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)
- [Standard] Prerequisites: status REL or TECO; order balance 0; no open purchase requisitions, purchase orders or commitments; no future change records from confirmation processes — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)
- [Standard] CLSD is set by hand or in mass processing; it is automatic only for subordinate orders in a collective order — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)

**Stock, components and dispatch**
- [Standard] Issuing a component is a cost event: reserved materials can be withdrawn only if the operation is released, movement 261 is proposed, and the value updates the order as actual cost — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html)
- [Standard] Materials not on the order can be issued as an unplanned withdrawal and update actual cost — [Executing Unplanned Withdrawal](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/d703b753128eb44ce10000000a174cb4.html)
- [Standard] Goods can leave stock before settlement: SAP documents the case where stock is below the order quantity at settlement "because goods have since been issued from stock" — [Settlement in the Case of Stock Shortage](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7904b753128eb44ce10000000a174cb4.html)
- [Standard, make-to-order] Sales order stock belongs to one sales order item and can only be delivered in the context of that item — [Valuated Sales Order Stock](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/bba4b9537cceb44ce10000000a174cb4.html)

### Inferences
- Dispatch does not depend on TECO. No SAP page says so in those words, but goods are in stock from goods receipt and the stock-shortage page shows issue before settlement.
- TECO touches no stock. It deletes demand, not goods. Nothing in the page moves leftover material; returns remain a normal goods movement, which the TECO note allows.
- A goods movement after TECO has no reservation to refer to, because reservations were deleted. It would run like an unplanned withdrawal against the order number. This is a reading of the two pages together, not a stated rule.
- The real lock in SAP is CLSD, not TECO. Our `complete` has CLSD-grade checks under a TECO meaning (see the comparison section).

### Gaps
- [Not confirmed] What happens to reservations at DLV alone. The pages read do not say. Do not assume DLV deletes them.
- [Not confirmed] Whether reservations and capacity come back when TECO is revoked. The official page is silent. A search summary claimed they do not; no SAP text supports that claim, so it is not repeated as fact. Test in a system.
- Order Change Management behaviour after TECO was not read.

## SAP: costing (settlement, WIP, variances, standard against actual, preliminary against final)

### Takeaway
In SAP the order is a cost collector: issues debit it, goods receipt credits it at a preliminary price, and the difference is WIP until DLV or TECO, then a variance. Settlement moves that difference to a price difference account (price control S) or into stock value (price control V), leaving balance 0.

### Cited Findings

**WIP**
- [Standard] In Product Cost by Order, WIP is valued at actual cost: "the difference between the debit and credit of an order that has not been fully delivered" — [Work in Process in Product Cost by Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- [Standard] Status decides WIP: with REL the system can calculate WIP; "Once the order receives the status DLV (Delivered) or TECO (Technically completed), the work in process calculated in a previous period is canceled." — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- [Standard] At DLV or TECO the system "no longer interprets the difference between the debit and the credit as WIP but as a variance", and orders "never have WIP and variances at the same time" — [Product Cost by Order versus Product Cost by Period](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/e9e314532403e50be10000000a441470.html)
- [Standard] SAP's month example: period 1 Released, WIP 200; period 2 Released, WIP 300; period 3 Delivered, WIP 0 — [Work in Process in Product Cost by Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- [Standard] WIP is transferred to FI by settlement, debiting unfinished goods on the balance sheet and crediting inventory change; a cutoff period protects earlier periods — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- [Standard] Constraint: "Work in process cannot be calculated separately by operation or phase." — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)
- [Standard] If cost to date is below the goods receipt credit, SAP makes reserves for unrealized costs; negative WIP shows as a liability — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html); [Calculating Work in Process](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/86230d53eba81d71e10000000a423f68.html)
- [Config] With periodic settlement, WIP and scrap are valued at target cost; SAP recommends full settlement for costing at order level — [Settlement in Product Cost by Order or Period](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/5c35d85275c8d142e10000000a4450e5.html)
- [Standard, Cloud] Event-based orders show WIP in real time for any key date; once the last part is delivered "any remaining work in process value must be zero" — [Work in Process - Event-Based](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/96d3274aa4a04d84a9acac37343f8748.html)

**Period-end order and costing stages**
- [Standard] Sequence in Product Cost by Order: cost estimate; create order; preliminary cost estimate at save or release, on the order's own quantity structure; actual costs post once released; goods receipt credits the order at a preliminary price, normally standard; at period end process cost allocation, revaluation at actual prices, overhead, WIP calculation, variance calculation, settlement — [Product Cost by Order: Scenario](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/abc9d8530439414de10000000a174cb4.html)
- [Standard] Simultaneous costing can be viewed at any time; after full settlement an order can be deleted or archived — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/abc9d8530439414de10000000a174cb4.html)
- [Config] Status RESA marks WIP calculated; VCAL marks variances calculated in a settlement-relevant target cost version — [Calculating Work in Process](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/86230d53eba81d71e10000000a423f68.html); [Calculating Variances](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/a91a04533b8a8d4ae10000000a441470.html)

**Variances**
- [Support Content] Variances can be calculated as soon as the order has DLV or TECO; target cost in version 0 is plan cost from the standard estimate / lot size x actual output; if TECO or DLV is reversed, variance calculation sets target costs and variances to zero — [Variance Calculation](https://help.sap.com/docs/SUPPORT_CONTENT/ficontrolling/3361878040.html)
- [Standard] Input side categories: input price, resource-usage, input quantity, remaining input, scrap. Output side: mixed price, output price, lot size, remaining — [Variance Categories](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/c4324152fe4eaa1ae10000000a445394.html)
- [Standard] Only target cost version 0 can be settled to Profitability Analysis — [Calculating Variances](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/a91a04533b8a8d4ae10000000a441470.html)

**Settlement**
- [Standard] The amount settled to material is actual cost minus the credit at delivery. "Following the credit posting, the order has a balance of zero." Price control S debits a price difference account; price control V changes total stock value and moving average price — [Result of Settlement](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7304b753128eb44ce10000000a174cb4.html)
- [Standard] Worked example, order cost 105, credit 100 at delivery: with S, 5 goes to price difference and stock stays 200; with V, stock becomes 205 and the moving price 10.25 — [Interaction Between Settlement and Material Master](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/68cad8530439414de10000000a174cb4.html)
- [Standard] If stock is below the order quantity at settlement, cost for the part still in stock goes to the stock account and the rest to a price difference account — [Settlement in the Case of Stock Shortage](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7904b753128eb44ce10000000a174cb4.html)
- [Standard] By default all actual cost settles 100% to the material, so scrap raises the average price; to avoid that a user changes the distribution rule by hand and sends the scrap share to a cost center — [Settling Scrap](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7f04b753128eb44ce10000000a174cb4.html)

**Standard against actual cost of FG, including make-to-order**
- [Standard recommendation, Cloud] SAP recommends price control S for semi-finished and finished products, and warns about V: variance can land on a few remaining pieces. Its example: 20 orders each post USD 100 to 1 piece left, price USD 3000. Cancelling goods receipt can also distort value. If actual prices are wanted, use Actual Costing — [Restrictions for Variance Settlement with Moving Average Price](https://help.sap.com/docs/SAP_S4HANA_CLOUD/4032610758dc437089f0c28320eec93f/0ab8c1db86d64c10980a7105cba8597c.html)
- [Config] Two make-to-order types: mass production on sales orders, cost object is the manufacturing order; complex make-to-order, cost object is the sales order item — [Cost Object Controlling: Sales-Order-Related Production](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/92c9d8530439414de10000000a174cb4.html)
- [Config] Valuated sales order stock is either valued separately per sales document (entry M) or together with make-to-stock (entry A). With M, stock is valued at the first goods receipt and that value is the standard price from then on; the value comes from the make-to-stock standard price or a strategy sequence — [Standard Price with Valuated Sales Order Stocks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/dbb51453e0023047e10000000a44538d.html)
- [Standard] In make-to-order, variances are calculated on the orders, not on the sales document item — [Variances with a Valuated Sales Order Stock](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/a4714253f860d873e10000000a4450e5.html)
- [Standard] Joint production: order costs are distributed to items by equivalences, and WIP is shown per co-product at order item level — [Product Cost by Order: Scenario](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/abc9d8530439414de10000000a174cb4.html); [Work in Process in Product Cost by Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html)

### Inferences
- SAP WIP is a value on the order, not a stock quantity. Our plan's WIP is real stock in a `wip` location (rule 3). These are different designs, so "WIP" in the two systems is not the same object.
- TECO is what turns an unfinished order's remaining cost into a variance. An order stopped early does not need its WIP worked out; TECO cancels the WIP and the rest becomes variance.
- A ganged Job Sheet is closest to SAP joint production, where one order yields several products and cost splits by equivalence numbers. Our UPS share in D11 plays the role of the equivalence number.

### Gaps
- The term "final costing" did not appear on the pages read; SAP's pages call this stage period-end closing. "Preliminary cost estimate" and "simultaneous costing" are SAP's own terms.
- Reversal of a settlement document for a production order was not found on the pages read. It is outside what is confirmed here.

## D365: Reported as finished, Costing and End

### Takeaway
D365 has one closing step where SAP has several: End runs the cost calculation, replaces estimated postings with actuals, settles WIP and sets the order to Ended in the same run. Before that, picking list and report-as-finished journals post physical updates only, and the ledger effect depends on parameters.

### Cited Findings

**Order of steps**
- [Standard] Life cycle: Created, Estimated, Scheduled, Released, Prepared/Picked, Started, Report progress, Reported as finished, Quality assessment, Put away and Ship to order, Ended, Period closure. Not all are order statuses — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)
- [Standard] Shipping stands before Ended in that list, and a quality order can follow product receipt — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)

**Reported as finished**
- [Standard] It updates on-hand for the finished quantity; partial quantities can be reported; error quantities can be reported with a reason — [Report production orders as finished](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-production-orders-as-finished)
- [Config] With WIP accounting on, a ledger journal reduces WIP and increases FG at the standard cost defined for the product; with **Use estimated cost price**, the order's estimated cost is used instead — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- [Config] With **End job** ticked at report as finished the order moves to Ended; left empty, more quantity can be reported — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview). The [Report production orders as finished](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/report-production-orders-as-finished) page says of the stage that "you can't report any more quantity"; the two pages read differently.

**End**
- [Standard] Procedure: select an order in *Reported as finished*; Production order > End; enter date; choose Scrap method; OK; then Manage costs > View cost comparison — [End a production order](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tasks/end-production-order) (page date 2026-05-27)
- [Standard] Before ending, actual costs are calculated for the quantity produced; all estimated costs of material, labor and overhead are reversed and replaced by actuals; with **End job** the status becomes Ended — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting)
- [Standard] What End posts: debit **Manufactured cost**, credit **Manufactured cost, WIP**; credit **Cost of materials consumed**, debit **Cost of materials consumed, WIP**. Physical clearing postings (Estimated ...) are reversed automatically — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- [Standard] Time postings go to WIP when route or job card journals post; "After the production order is registered as ended, the WIP accounts are settled." — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting)
- [Config] Error quantity value is either allocated to the good quantity or posted to a dedicated scrap account (Production control parameters > Standard update) — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- [Standard] The Ended status "prevents any additional costs from being unintentionally posted to a completed production order" — [same page](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting). The MES page says Ended means "no more quantities will be produced" — [MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration)
- [Config] The ledger picks up a picking list only with **Post picking list in ledger**, and a report as finished only with **Post report as finished in ledger**; both can differ by site. **Ledger posting** can be Item and resource, Item and category, or Production groups — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)

**Consumption, picking lists and unconsumed items**
- [Standard] Consumption is a deduction from on-hand that sets value to WIP. Flushing principles: Manual, Start, Finish, Available at location; the released product default is Start — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)
- [Config] **Automatic BOM consumption** is set per stage (Start, Operations, Report as finished) to Flushing principle, Always or Never; a poor setup can deduct material twice or not at all — [Production parameters for manufacturing execution](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-parameters-manufacturing-execution)
- [Standard] Line-level end marks exist under other names: BOM lines have a **Remain status** field ([Reverse the production order status](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status)); the picking list message has `IsConsumptionEnded`; the report as finished message has `EndPickingList`, `EndRouteCard`, `EndJob` ([MES integration](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/mes-integration))
- [Config] A feature lets floor workers mark consumption of a material as completed with an **End** flag on the material line — [Configure the production floor execution interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-configure)
- [Standard, partly preview] **Adjust material** creates a production picking list journal for the changed quantities. Generally available for non-WMS items, still preview for WMS items — [How workers use the production floor execution interface](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)
- [Standard] The **Materials in process** report warns that issued quantity is not reduced by quantity reported as finished, so raw material in process "might be overstated" — [Production order cost analysis](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-order-cost-analysis)

**Variances, costing method, indirect cost**
- [Standard] Four variances: lot size, production quantity, production price, production substitution. They compare reported activity to the item's standard cost calculation, not to the order's estimate — [Production order cost analysis](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-order-cost-analysis)
- [Standard] Over-issue or under-issue of a component and over-receipt or under-receipt of good quantity are production quantity variance; a component not on the BOM is substitution variance — [Common sources of production variances](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/common-sources-of-production-variances)
- [Standard] With standard cost, any gap between actual and standard goes to the account that shows profit or loss — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting)
- [Config] Moving average supports produced items, and Microsoft says to select **Use estimated cost price** on Production control parameters. Inventory close does not affect moving average products — [Moving average](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/moving-average) (page date 2026-06-22)
- [Standard] FIFO, LIFO, moving average, periodic weighted average and standard are all supported — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)
- [Config] Indirect cost comes from the costing sheet. Physical transactions appear at picking list or report as finished, financial ones at End; route and job card indirect costs are reversed and posted financially at End — [Production order posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting)
- [Standard] Surcharge is a percentage of value, rate is an amount per hour for a routing operation; one costing sheet per legal entity; rates are site specific (read from search extract, page not opened in full) — [Costing sheets](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/costing-sheets)

**Reset status**
- [Standard] Reversal goes back one step at a time. From *Report as finished* it is possible, but estimation and scheduling must be rerun because remaining reservations must be reset — [Reverse the production order status](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status) (page date 2025-09-19)
- [Standard] From Started to Released: finished items reverted; picked material and deliveries reversed; registered time reversed; WIP reversed; quantities and dates reset — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status)
- [Standard] From Estimated to Created: consumption removed, and with **Derived purchases** and **Derived production** selected, underlying purchase or production orders are deleted — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status)

### Inferences
- D365 has no calculated WIP run like SAP's. WIP sits on ledger accounts as journals post, and for long orders across periods production journals report progress at period end ([overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)). That makes the WIP figure dependent on the ledger parameters above.
- Because End does both, D365 has no state equal to "logistically closed, cost still open". SAP has that state (TECO, unsettled).
- Dispatch does not wait for End in D365: on-hand is updated at report as finished, and shipping comes before Ended in the life cycle.

### Gaps
- **"Set remaining quantity to zero" and "Consumption is final" were not found.** Neither phrase appears in the pages fetched, nor in a search of Microsoft's public documentation source for `articles/supply-chain` (193 files in that repository's production control and cost management folders, a subset of what is live). They may be UI labels, or from another product. The documented equivalents are the **End** flag, `IsConsumptionEnded` and `EndPickingList`. Check the UI before quoting either label.
- [Not confirmed] What End does to open reservations and unpicked BOM lines. No Microsoft page read says. A search dedicated to this found nothing.
- [Not confirmed] Whether inventory transactions, as opposed to cost, are refused on an Ended order. Microsoft only says additional costs are prevented.
- [Not confirmed] Resetting from Ended. The reversal page covers four named transitions and Report as finished; Ended is not mentioned.
- [Not confirmed] How the difference at End is treated under moving average with estimated cost price.

## Do SAP or D365 require WIP to be zero before closing, or is the remainder settled as a variance?

### Takeaway
Neither product checks physical WIP. Both turn the remaining value into a variance or cost difference at the close: SAP through TECO or DLV then settlement, D365 through End. SAP's "balance must be 0" on CLSD is a money test that settlement itself satisfies, so our "job WIP 0" rule is stricter than both.

### Cited Findings
- SAP: CLSD requires "The order balance must be 0" — [Closing a Production Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)
- SAP: settlement is what produces that zero: "Following the credit posting, the order has a balance of zero." — [Result of Settlement](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7304b753128eb44ce10000000a174cb4.html)
- SAP: DLV or TECO cancels previous WIP, and the remaining difference is a variance — [Work in Process in Product Cost by Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/ebfe8c53d7d8ec23e10000000a174cb4.html); [Product Cost by Order versus Product Cost by Period](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/e9e314532403e50be10000000a441470.html)
- SAP: archiving separately checks that the order is settled, and needs inspection lots completed and failed goods movements processed — [Archiving Production Orders Using PP_ORDER](https://help.sap.com/docs/SAP_S4HANA_CLOUD/2bba750d1e124e1ea2a039bb1cd9b6c5/f16a00da3ad246f98c049536521a848f.html)
- D365: at End, estimates are replaced with actuals and WIP accounts are settled; the difference to standard goes to profit or loss — [Production posting](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting)
- D365: over-issue and under-issue are named as production quantity variance — [Common sources of production variances](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/common-sources-of-production-variances)
- D365: semi-finished products "are accounted in work in progress (WIP), but they aren't posted or tracked in inventory" — [Manage subcontracting work in production](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production)

### Inferences
- The difference comes from the data model. In SAP and D365, issued material has left stock, so there is no quantity to count at close. Our material stays as real lots until a step uses it, so a physical test is possible, and it catches what those systems let through: ink or paper issued, unused, never returned. In SAP that amount ends up as a variance on the order unless someone reverses the issue.
- Our rule stays sound if "write off with approval" is the safety valve, so a residue cannot trap a job. It should feed the job's variance in D11, by reason, and the frozen reconciliation should show it. Otherwise close would hide the very cost that SAP shows as an input quantity variance.
- D10 refuses close while WIP is left, so an order stopped early (E3, a stopped job) needs its WIP returned or written off first. SAP lets the order close first. The plan's order is the stricter one and is defensible, but it should be a deliberate choice.

### Gaps
- No official statement in either product says "physical leftover is not checked". This conclusion comes from the listed prerequisites being complete as published, plus the material-leaves-stock model.

## Cancelling, stopping, changing quantity, adding material, splitting, rework

### Takeaway
SAP has no cancel status: an order that has started is stopped with TECO, and DLFL is a housekeeping step towards archive. Both products let the production BOM move while running, with SAP more open after release; a shortfall or rework is handled by added operations or a separate order, and SAP has a real order split, which D365 does not document.

### Cited Findings

**Stop and cancel**
- [Standard] SAP stop: TECO is the stated function for an order that must stop early — [Technical Completion](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html)
- [Standard] SAP reorganization: deletion flag, then deletion indicator, then archive with deletion from the database, each after a residence time — [Archiving Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/8504b753128eb44ce10000000a174cb4.html)
- [Standard] Setting a deletion indicator needs status DLFL; after archiving the order is usually deleted from the database — [Set Deletion Indicator](https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/756a590e8f7942a1a25549e80762e74f.html). The flag is set in the order or by POST to `DeletionFlagOrder` — [Set Deletion Flag](https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/8e9067167e7a4344be1e49e46a13af7c.html)
- [Standard] The deletion flag is one of two allowed changes on a CLSD order — [Closing a Production Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html)
- [Standard] To archive, the order must be settled with actual cost zero, with no assigned purchase requisitions, purchase orders or commitments, inspection lots completed, and no failed goods movements — [Archiving Production Orders Using PP_ORDER](https://help.sap.com/docs/SAP_S4HANA_CLOUD/2bba750d1e124e1ea2a039bb1cd9b6c5/f16a00da3ad246f98c049536521a848f.html)
- [Support Content] DLFL can be unset by hand, not in mass; DLT cannot be unset in standard. SAP suggests flagging completed, fully settled orders soon, as period-end programs select orders until they are closed or flagged — [Archiving the order](https://help.sap.com/docs/SUPPORT_CONTENT/prodord/3138697915.html); [Variance Calculation](https://help.sap.com/docs/SUPPORT_CONTENT/ficontrolling/3361878040.html)
- [Standard] D365: the route is a status reversal, which undoes consumption, time and quantities when going from Started to Released — [Reverse the production order status](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status)

**Order quantity and components after release**
- [Standard] SAP: components "can be added to, changed or deleted from a production order that has been created or released at any time"; deleting a component on a released operation keeps it displayed with a deletion indicator — [Manually Creating or Changing Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2a02b753128eb44ce10000000a174cb4.html)
- [Standard] SAP: the Manage Production Orders app can change dates and quantities — [Manage Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/a45cd17e107c4948815794534be34920.html)
- [Standard] SAP: quantity or date changes adjust the purchase requisition automatically, but once a purchase order exists, changes are not copied to it — [Changes in the Order](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/b603b753128eb44ce10000000a174cb4.html)
- [Standard] D365: the production BOM and route can be edited before the order is started — [Production order lifecycle overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders)
- [Standard] D365: the **Change BOM item** bulk function works only on Estimated or Scheduled orders — [React to last-minute changes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/react-to-last-minute-changes)
- [Standard] D365: more material goes on by additional picking list journals, and a component not on the BOM or added by hand is substitution variance — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview); [Common sources of production variances](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/common-sources-of-production-variances)

**Order split**
- [Standard] SAP: split off part of the quantity from a chosen operation into a child order; needs header status partially released, released or partially confirmed, and split operation and successors opened, released or partially confirmed. Stated reasons include a quality problem on part of the lot, partial material availability, and a machine outage after partial confirmation — [Order Split](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/9400b753128eb44ce10000000a174cb4.html)
- [Standard] SAP methods: same material, different material, split to warehouse. Same material can take a different sales order — [Split Methods](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/8500b753128eb44ce10000000a174cb4.html)
- [Config] SAP cost: a batch-managed, individually valued by-product carries planned cost to the child — [Cost Distribution at Order Split](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/8200b753128eb44ce10000000a174cb4.html); or **Split Actual Costs**, which posts 262 on the parent and 261 on the child — [Order Split with Actual Costs](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6007799fdf6147869e67c2693a051def.html)

**Rework and reprint**
- [Standard] SAP rework has three forms: insert operations, insert a reference operation set, or create a separate order without a material and assign it to the original order; trigger points can do it automatically — [Rework](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0305b753128eb44ce10000000a174cb4.html)
- [Standard] SAP rework quantity is the amount that needs more processing before it counts as yield; order quantity changes do not affect a rework operation, and rework operations allow no automatic goods receipt — [Rework Operations and Rework Quantities](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0605b753128eb44ce10000000a174cb4.html); "Any reworked goods must be posted to stock manually" — [Rework and Confirmation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0905b753128eb44ce10000000a174cb4.html)
- [Standard] SAP: rework order cost is settled to the original order by Preliminary Settlement for Co-Products, Rework, which is always run before WIP, variance calculation and settlement — [Preliminary Settlement of Rework](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/09c8d8530439414de10000000a174cb4.html)
- [Standard] SAP corrections: every confirmation can be cancelled, in full or part; a trigger-point function such as a created rework operation is not revoked by cancelling — [Canceling Confirmations](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3a04b753128eb44ce10000000a174cb4.html)

### Inferences
- A reprint is a shortfall, not rework in SAP's sense, because SAP rework improves existing defective items. E4 (round 2 on the same card) fits SAP's "insert operations" pattern. The other common SAP path is a new order.
- SAP's split-with-actual-cost posting (262 on one order, 261 on the other) is the same pattern as D5's "job A to job B = return + issue".
- SAP has no order-level "stop one row". E3's Stop Row has no direct equal, and the nearest idea is splitting that part off. This is a plan-specific need of ganged sheets.

### Gaps
- [Not confirmed] SAP's exact status rules for DLFL on a production order with goods already issued. The on-premise PP guide read has no DLFL topic. The process-order page says only that the status must allow it — [Setting the Deletion Flag Online (PP-PI)](https://help.sap.com/docs/SAP_ERP_SPV/1b3849a12adb4f1e9f2f409dbe175c8e/9d70bd534f22b44ce10000000a174cb4.html?locale=en-US&state=PRODUCTION&version=6.18.25), SAP ERP documentation. The archive check shows that the balance has to be cleared before archive, not before the flag.
- [Not confirmed] D365 rules for deleting or cancelling an order with consumption. No Microsoft Supply Chain page was found. Business Central has a page on this, but it is a different product and is not used here.
- [Not confirmed] D365 rule for changing a production order's own quantity after release. Not found.
- [Not confirmed] D365 production order split. Not found on a started order; search summaries pointed only to splitting planned orders in Planning Optimization, and that page was not opened. Starting an order in part quantities is documented.
- [Not confirmed] D365 rework or reprint order. No Microsoft page read covers it, and the public documentation source has no use of the word in the two folders searched. Using a new order is common practice, not documented here.

## Subcontracting and job work, with Indian rules

### Takeaway
SAP has two models: a subcontract PO (item category L, 541 out, 101 in with 543 automatic) for a whole material, and an external operation inside a production order. D365 uses a stocked service item on the BOM. In the operation model, in both products, the half-made goods are not stock, which is the same open point as our JWO: the challan must carry goods that our ledger does not hold.

### Cited Findings

**SAP subcontract order (material level)**
- [Standard] Components provided are a transfer posting from unrestricted to stock provided to vendor. At goods receipt of the end product, a consumption posting of components follows, with component quantity adjustable at receipt; later differences are a subsequent adjustment — [Subcontracting in Inventory Management](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/dd61bd534f22b44ce10000000a174cb4.html)
- [Standard] Movement types: 541 and 542 (provided to vendor, and reversal), 543 and 544 (consumption, and reversal), 551 O and 552 O (scrapping); stock type O — [Subcontracting](https://help.sap.com/docs/SAP_S4HANA_CLOUD/0e602d466b99490187fcbb30d1dc897c/857bfa75f4c3453bacf512c3f9a1a970.html)
- [Standard] For stock at vendor, 543 goes with the 101 receipt of the subcontracting PO — [Movement Types (Project Stock at Vendor)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/cc8f759e1b0e4f3b8048c3cf808d4068/d91e80d13a994653be5a1caf17aad224.html) (read from search extract; special stock variant)
- [Standard] Cloud process is described as make-to-stock of externally produced materials — [Subcontracting](https://help.sap.com/docs/SAP_S4HANA_CLOUD/0e602d466b99490187fcbb30d1dc897c/857bfa75f4c3453bacf512c3f9a1a970.html)

**SAP operation subcontracting**
- [Standard] An operation can be external only if its control key allows or prescribes it. A purchase requisition is created when the order is created; a PO copies the data; goods receipt sets EOPD (partial) or EODL (final) — [External Processing of Operations](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ad03b753128eb44ce10000000a174cb4.html)
- [Config] A BAdI can confirm an external operation automatically, so by default the goods receipt updates the status above — [same page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ad03b753128eb44ce10000000a174cb4.html)
- [Standard] Goods receipt debits the order with actual external cost and posts consumption accounts, but "does not cause an increase in the quantity and value of the warehouse stock" — [Costs of External Processing/Procurement](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/bf03b753128eb44ce10000000a174cb4.html)
- [Config] Components are sent only if assigned to the external operation with the **Subcontracting** indicator on; a BOM item can opt out. Goods receipt consumes them and debits the production order — [Provision of Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/b903b753128eb44ce10000000a174cb4.html)
- [Community, backup, old threads] PP02 is the usual external control key; requisition timing depends on an order-type setting; item category L on the requisition needs OPJP and document type settings; flow described as ME58, ME2O with 541, MIGO 101. Threads differ on some details — [SAP Community example](https://community.sap.com/t5/enterprise-resource-planning-q-a/pp-subcontracting-with-one-operation-external/qaq-p/9336071); [another](https://community.sap.com/t5/enterprise-resource-planning-q-a/pp-order-external-process-with-key-pp02-not-getting-purchase-requisition/qaq-p/9694929)

**SAP India localization**
- [Standard, Cloud India] Procedure: PO with item category L; transfer posting from Subcontracting Cockpit (541); subcontracting challan; send with materials; goods receipt; service invoice; reconcile challans with goods receipt, which accounts for raw material consumed — [Processing Subcontracting with Challans](https://help.sap.com/docs/SAP_S4HANA_CLOUD/634261119fec4d58970471f2c4a9a740/f510c179d97644e5bcda510e8cc90616.html)
- [Support Content] On-premise transactions are J1IGSUBCON and J1IGRECON; the process can run with or without challan — [Subcontracting process /Jobwork in GST](https://help.sap.com/docs/SUPPORT_CONTENT/ficountry/3362168616.html)

**D365**
- [Standard] Two methods. Route operations on production orders: service product must be stocked and on the BOM, supports FIFO or standard, semi-finished goods are represented by the service product, and cost lands in material cost. Lean activities: non-stocked service, purchase agreements, backflush costing — [Manage subcontracting work in production](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production) (page date 2025-08-13)
- [Config] Set-up for route operations: Service type product with **Stocked product** Yes; BOM line of type Vendor allocated to the operation; operation's costing resource of type Vendor — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production)
- [Standard] A purchase order for the service is created at estimation. The **Subcontracted work** page ships material and receives the result; "When the purchase order line is received, the production operation is updated as completed." — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production)
- [Standard] Semi-finished goods "can only be transferred logically" by the picking list journal from Subcontracted work, which creates a delivery note. Raw material can go by transfer order, transfer journal, kanban or direct purchase to a vendor-managed warehouse — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production)
- [Standard] A production route cannot cross sites, so vendor warehouses must be in the same site — [same page](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/manage-subcontract-work-production)

**Indian law (official CBIC text, read directly)**
- Rule 45(1): inputs, semi-finished goods or capital goods go under a challan issued by the principal, including goods sent directly to a job worker. From one job worker to another the challan may be issued by the principal or the job worker, and can be endorsed with quantity and description — [CGST Rule 45](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter5/rule45_v1.00.html)
- Rule 45(2): the challan carries the rule 55 details. Rule 55(1)(b) covers "transportation of goods for job work". Details include date and number, GSTINs, HSN and description, quantity, taxable value, tax where relevant, place of supply for inter-State, signature; serially numbered up to 16 characters — [CGST Rule 55](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule55_v1.00.html)
- Rule 45(3): challans go into FORM GST ITC-04 by the 25th of the month after the specified period. The period is six months from 1 April and 1 October if prior-year aggregate turnover exceeds Rs 5 crore, and a financial year otherwise (Notification 35/2021-CT, from 01.10.2021) — [CGST Rule 45](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter5/rule45_v1.00.html)
- Rule 45(4) and section 143(3): inputs not back in time are deemed supplied on the day they were sent out, declared in GSTR-1, with tax and interest — [same rule](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter5/rule45_v1.00.html); [Section 143](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter21/section143_v1.00.html)
- Section 143(1): inputs within one year and capital goods within three years of being sent out; moulds and dies, jigs and fixtures, or tools are excluded from those limits; extendable on sufficient cause by up to one and two years — [Section 143](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter21/section143_v1.00.html)
- Section 143 Explanation: for job work "input includes intermediate goods" arising from any process on the inputs. Section 143(5) covers waste and scrap at the job worker — [same section](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter21/section143_v1.00.html)
- Rule 138(1) proviso: goods sent by a principal in one State or UT to a job worker in another need an e-way bill irrespective of value, by the principal or the registered job worker — [CGST Rule 138](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter16/rule138_v1.00.html)

### Inferences
- D7 is closest to SAP's external operation and D365's route subcontracting, not to the item-L material-level flow, because inward is an operation fact ("inward = that op's entry").
- **Main risk in D7.** D6 consumes paper at the first step, and rule 4 says in-between quantities are not stock. So printed sheets going out for lamination are no longer stock lots, and "supplied material WIP to vendor" has nothing to move for them. But law treats them as inputs needing a challan with quantity and taxable value, a one-year clock and ITC-04 lines. SAP's GR on an external operation has the same gap and D365 calls it a logical transfer. JWO therefore needs its own quantity-out, quantity-back and balance per challan, separate from the stock ledger, and a value basis for the sheets (for example cost so far).
- The 541/543 rows in the plan's movement list apply only to real stock sent out, such as film or foil. Note 543 in SAP posts automatically with receipt; our "inward = op's entry" should post it the same way, in one transaction (rule 7).
- D7 cites Rule 55, but the job work rule is Rule 45, with Rule 55 giving the challan contents and Section 143 giving the time limits. The 1-year alert is right for sheets and materials. Dies and tools sent to a vendor are outside those limits and would give false alerts if treated as inputs.
- Rule 45(1) allows direct job worker to job worker movement, such as lamination vendor to die-cut vendor. D7 as written has no path for it.
- Under/over consumption at the vendor (SAP's adjustment at receipt and subsequent adjustment) has no equal in D7 yet. Waste at the vendor needs a home in the challan balance, given section 143(5).

### Gaps
- PP02 is not on any official SAP page reached. Only SAP Community confirms it. Control key names are customizing values and could differ by system.
- No official on-premise SAP page was found that shows 541, 543 and 101 together for plain (non-project) stock. The pieces are confirmed across the pages above.
- [Not confirmed] Whether D7's value basis for printed sheets satisfies "taxable value" on a job work challan. This needs a tax adviser.

## Step-level comparison with our plan

### Takeaway
The plan is closest to SAP's layered close, with the physical gates tighter than either product. Three points deserve a decision: `complete` carries CLSD-type gates but is named as technical close; D11's revaluation needs SAP's stock coverage rule; and D7 needs a document balance for goods that are not stock.

### Cited Findings

Status mapping (mapping is my own; each product column rests on findings above):

| Our status | SAP nearest | D365 nearest | Note |
|---|---|---|---|
| open | CRTD | Created, Estimated, Scheduled | |
| released | REL | Released | |
| in_production | PCNF, PDLV | Started | |
| produced | CNF with DLV | Reported as finished | SAP and D365 allow more receipts here; see D6 |
| complete | TECO plus CLSD-style gates, before settlement | no equal | |
| cost settled (D11) | settled, then CLSD | Ended (includes the previous row) | |
| cancelled | no equal; TECO stops, DLFL archives | status reversal | |
| reopen | Revoke TECO, revoke CLSD | Reverse status | |

Item by item (plan text quoted from `backend/docs/manufacturing-plan.md`):

| Plan item | SAP | D365 | Result |
|---|---|---|---|
| D5 return, job A to B = return + issue | 262 then 261 is SAP's own pattern in [split with actual costs](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6007799fdf6147869e67c2693a051def.html) | Picking list journal adjusts consumption ([Adjust material](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-floor-execution-use)) | Matches SAP |
| D6 FG receipt at packing | Goods receipt; tolerances warn or stop ([checks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e303b753128eb44ce10000000a174cb4.html)) | Report as finished | Matches; plan's FG over-receipt % = SAP's overdelivery tolerance |
| D6 undo latest entry only | Every confirmation can be [cancelled](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3a04b753128eb44ce10000000a174cb4.html) | Reversal goes [step by step](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status) | Plan stricter than SAP |
| D7 job work | See previous section | See previous section | Same model; needs document balance |
| D10 all ops final or skipped | Not a TECO or CLSD check as published | Not stated | Plan stricter |
| D10 no job work out | [CLSD](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/daffb753128eb44ce10000000a174cb4.html): no open requisition, PO or commitment. TECO deletes requisitions only | Not stated | Matches CLSD |
| D10 FG QC decided | Only an [archive](https://help.sap.com/docs/SAP_S4HANA_CLOUD/2bba750d1e124e1ea2a039bb1cd9b6c5/f16a00da3ad246f98c049536521a848f.html) check | Not stated | Plan stricter |
| D10 job WIP 0 | Value test only, cleared by settlement | No check | Plan stricter; see the WIP section |
| D10 dispatch continues after close | Yes (inferred) | Yes (inferred) | Matches |
| D11 planned frozen at release | Preliminary estimate at [save or release](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/abc9d8530439414de10000000a174cb4.html) on the order's structure | Estimate; but variances compare to [standard](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-order-cost-analysis), not the estimate | Matches SAP's preliminary estimate |
| D11 sheet cost split by UPS | Joint production by [equivalences](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/abc9d8530439414de10000000a174cb4.html) | Not read | Matches SAP |
| D11/E6 FG on hand revalued | Price control V behaviour with [stock coverage](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7904b753128eb44ce10000000a174cb4.html) | With standard, difference goes to [P&L](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/production-posting) | Needs the coverage rule stated |
| E2 quantity down | Components and quantity can [change](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2a02b753128eb44ce10000000a174cb4.html); short delivery via Del.compl. | [Under-receipt](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/common-sources-of-production-variances) becomes quantity variance | Compatible |
| E3 stop row | No equal; TECO is whole-order | No equal found | Plan-specific |
| E4 reprint | [Inserted operations](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0305b753128eb44ce10000000a174cb4.html) or new order | Not documented | Fits SAP pattern |
| E5 rework after FG QC | Separate order or added operations; [stock posted by hand](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0905b753128eb44ce10000000a174cb4.html); [settled to original first](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/09c8d8530439414de10000000a174cb4.html) | Not documented | Fits SAP; D5 and D11 must include this cost |
| E6 planned cost per piece frozen | Goods receipt at preliminary price; S or V; [MTO first GR sets standard](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/dbb51453e0023047e10000000a44538d.html) | Standard or [estimated cost price](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/production-posting) | Matches both |
| E7 night shift date | Not researched | Not researched | No source read |
| Rule 2 latest first, never after next step used | No such order rule published | Step-by-step reversal | Plan stricter |
| Reopen before cost settled | Revoke TECO and CLSD both possible; variances [reset to zero](https://help.sap.com/docs/SUPPORT_CONTENT/ficontrolling/3361878040.html) [Support Content] | Ended not documented | Plan stricter |

### Inferences
- **`complete` naming.** The plan defines `complete` as technical close, but SAP's technical close has one status check and its effect is removing demand. The gates in D10 sit nearer CLSD, except that CLSD comes after settlement. This is fine as a design, but a future reader should not assume TECO's meaning. In particular, TECO's central effect (delete open reservations) is what Close does at "Close ends whatever the MR still holds with a reason". So `complete` does both jobs.
- **Stopping early.** SAP's TECO is the tool for stopping a job early. The plan has no equal once anything is issued: `cancelled` needs nothing issued or entered, and D10 needs all operations final or skipped. A stopped job must therefore skip its steps, return or write off WIP, then close. That works, but it should be a named path rather than something users work out.
- **D11 revaluation.** SAP's stock coverage rule answers what the plan leaves open: variance for pieces still on hand revalues them, and the rest goes to a variance or cost account, because those pieces are already dispatched. Plan text covers only "FG on hand". The FG item is one per product, so to avoid SAP's example (many orders loading one remaining piece), revaluation should be limited to that job's own lots.
- **Scrap in D11.** SAP by default loads scrap into FG cost unless the distribution rule is changed by hand; D365 makes it a choice between allocation and a scrap account. The plan's per-reason waste could give a cleaner split than either, but the choice between "in FG cost" and "expensed" needs to be made explicitly.
- **Separate cost step.** Keeping `complete` and cost settled apart follows SAP. D365's single End would suit us less, because job work invoices and rate updates can arrive after the physical close.
- **Reopen.** Limiting reopen to before cost settled is stricter than SAP. It is safe, and it avoids SAP's reset of target costs and variances. Costs arriving after settlement, such as a late vendor invoice, then need a path. SAP handles this by further postings on the unlocked order; with `complete` we would need a rule.

### Gaps
- E1 and E8 to E12 were not in this assignment and were not checked.
- E7: no SAP or D365 source on shift-date handling was read.
- SAP status codes CRTD, PCNF and CNF in the mapping table are standard names from general knowledge; the pages read here confirm REL, PDLV, DLV, TECO, CLSD, DLFL, DLT, EOPD, EODL, RESA, VCAL and LSPL only.
