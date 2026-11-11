# Production order release and the material and tool checks in SAP S/4HANA and Dynamics 365 SCM

Reading guide for the report writer:

- **Tags:** [Standard] = how the product works in every system. [Config] = a setting decides it. [Unconfirmed] = not found in official docs; the source is named.
- **SAP sources:** help.sap.com pages for S/4HANA on-premise version 2025.002, read in full through the Help Portal's content service. Links render in a browser. Much of the PP-SFC text is old material carried forward unchanged; it is still the current published text. SAP Community pages refused direct fetch (HTTP 403), so community points come from search excerpts only and are marked.
- **D365 sources:** learn.microsoft.com, read in full unless marked. Docs snapshot 2026-09-01. Some articles are old: the release task guide is dated 2018-08-29 and the BOM line release article 2017-10-30. Latest release notes seen: 10.0.49 (September 2026).
- **Our side:** `backend/docs/manufacturing-plan.md` and `backend/src/modules/manufacturing/domain/ready-check.ts` only. No other project code was read.

## SAP: what are CRTD, REL and PREL, what does release do, and how does collective release work?

### Takeaway
Release is the gate that opens confirmations, printing and goods movements. It works at order level (REL) or operation level (PREL), one at a time or in bulk. Checks and printing at release are optional and set in Customizing.

### Cited Findings
- [Standard] A production order must be released before it can be processed. A new order gets CRTD. While CRTD, confirmations, shop floor papers and goods movements are not possible; release lifts these restrictions — [Order Release](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2f03b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] Header release gives the order and all operations REL. Releasing one operation gives that operation REL and the order PREL; when all operations are released the order becomes REL — [Order Release](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2f03b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] An operation can only be released if the preceding operation has been released. For a partly released order, papers can be printed, released operations confirmed, and material moved for components assigned to a released operation — [Release of Operations](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3803b753128eb44ce10000000a174cb4.html?version=2025.002). That page calls PREL "partially confirmed"; Order Release and CO05N call it "partially released", so the first wording looks like a doc error.
- [Standard] Release is possible in create or change mode, manually or automatically — [Release at Order Header Level](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3503b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Automatic actions at release: the production scheduling profile can print papers or schedule the order; checking control can check material, capacity and PRT availability — [Release at Order Header Level](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3503b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Whether reservations and purchase requisitions count for MRP before release is set by the Res./Purc.req. key: not relevant, not relevant until release, or immediately relevant (the standard setting). Released objects are always relevant to MRP — [Operations/Components Not Relevant to MRP](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ac00b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] Collective release selects orders with the same order type, plant and MRP controller, filtered by material, order interval, sales order, WBS element, release date interval or status selection profile — [Collective Release](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/3e03b753128eb44ce10000000a174cb4.html?version=2025.002). The app is CO05N, at header or operation level — [Release Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/73653beedd5241ed9ec3b4cee5229faa.html?version=2025.002)
- [Standard] Mass processing offers Release with a test mode, run now, in background or as a preselection. It can release one order, its order network, a single operation, or an operation with all preceding ones — [Mass-Processing Functions](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/3905b753128eb44ce10000000a174cb4.html?version=2025.002)

### Inferences
- SAP's partial release is its standard way to send only the early steps to the floor. Our plan has one release per job, with a warning for later tools.
- Since material movement is tied to released operations, partial release also limits which components can be issued.

### Gaps
- No official page says how collective release treats an order with missing parts under each checking-control option. The capacity page says collective processing can release or leave a user decision for afterwards, but that page covers capacity only.
- The Automatic Release page linked from Order Release did not appear in the index searches. Its content rests on the order-header and process-order pages.

## SAP: how does the availability check work at creation and release, and what stops a release?

### Takeaway
The check is configured per order type and plant, and separately for creation, release and save. It can run ATP logic, check against planning, or not run. A shortage sets a status. The block-or-decide choice for material at release is well attested but appears only in community and third-party sources, not on the help.sap.com pages I could read. No special authorisation for overriding a shortage is documented.

### Cited Findings
- [Config] Checking control is defined per order type and checking rule: no automatic check at creation, release or partial release; ATP check; check against planning; check on save. It also assigns rules for PRTs and capacity. Path: Shop Floor Control > Operations > Availability Check > Define Checking Control — [Checking Control](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/d202b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] The automatic overall check can run at creation, at release, or when a created or released order is saved. An individual check covers one component and is manual only — [When is the Availability Checked?](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/db02b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] An overall check that finds a component unavailable on the required date sets a missing-part status in the header. A later check clears it when all components have become available "according to ATP logic" — [When is the Availability Checked?](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/db02b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The status is Material shortage (MSPT), and committed is Material committed (MACM) — [Collective Availability Check: Criteria](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e102b753128eb44ce10000000a174cb4.html?version=2025.002). The [Missing Parts](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/5c03b753128eb44ce10000000a174cb4.html?version=2025.002) page instead says "PRT shortage (MSPR)", which conflicts with the Criteria page and appears to be a doc error.
- [Standard] Only an overall check changes the status; an individual check does not — [Missing Parts](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/5c03b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] A check at release writes its result to the release log. The availability log and missing parts list are not kept after exiting the order; the missing parts overview always shows the last check — [When is the Availability Checked?](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/db02b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] Date or quantity changes do not re-run the check; a manual re-check is needed unless the automatic check on save is active — [When is the Availability Checked?](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/db02b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Scope comes from the checking group on the material and the checking rule. They set which MRP elements, which inventory categories, whether replenishment lead time counts, and whether storage location level is checked — [Monitor Product Availability (CO09)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c602b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The standard checking rule for production orders is PP — [Availability Check, Demand Management](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/eedc1019283a438a8b73fdde490abc4f/2c24bf53d25ab64ce10000000a174cb4.html?version=2025.002)
- [Standard] The missing parts information system lists missing parts across orders by plant, MRP controller or requirements date, and branches to backorder processing — [Missing Parts](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/5c03b753128eb44ce10000000a174cb4.html?version=2025.002). The transaction code CO24 is not on that page; it comes from [a third-party article](https://masteringsap.com/3-steps-to-identify-missing-parts-and-evaluate-shortages-for-production-orders/).
- [Config, not official] OPJK is the transaction for checking control. Business function 1 is creation and 2 is release. For release, a "release material" field offers: user decides, release even if parts are missing, no release if parts are missing. "No check" must stay unticked — search excerpts from [SAP Community, marked backup](https://community.sap.com/t5/enterprise-resource-planning-q-a/material-availability-check-during-production-order-release/qaq-p/12219246); page refused direct fetch.
- [Config, third party] [SAP PRESS](https://blog.sap-press.com/availability-check-in-sap-s4hana) describes settings per order type and plant and per business function, a strict setting where the system "doesn't allow the release of a production order until the material is available", and "the option in which the user decides", which lets partial production start. It places the scope of check in OPJJ. It does not name all three options.
- [Config] The same kind of choice is official for capacity: Customizing sets whether a release is allowed with insufficient capacity or needs a user decision — [Capacity Availability Check](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/c00ad2cac7be4ef29a4461ba114e4f91/1608b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Release authorisation can be split from create and change through object C_AFKO_REL (S/4HANA 2022). It needs scenario PP_MFG_ORDER_REL_ACTY and roles are not updated automatically — [Segregation of Duties](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/e296651f454c4284ade361292c633d69/ecc7e8cbe9cd4556a0694596dc4a2347.html?version=2022.000). This separates who may release, not who may release short.
- [Standard, S/4HANA 2021] A release that auto-adds documents the user has no authorisation for is rejected — [Tightened Authorization Checks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/e296651f454c4284ade361292c633d69/ca2d6c36965743a69e1871d3404718fb.html?version=2021.000)
- [Standard] A goods receipt can warn on a missing part and email the MRP controller, if activated in Customizing — [Missing Parts Check](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/8161bd534f22b44ce10000000a174cb4.html?version=2025.002)

### Inferences
- "User decides" most likely means whoever may release sees a prompt. I found nothing showing a separate right or a mandatory reason, so our `jobcardgenerate_release_short` plus reason looks stricter than SAP's standard, but this is an absence of evidence rather than a documented fact.
- The missing-part status is live, not a snapshot: a later check can clear it. The release log is the snapshot. D1's frozen check matches the log, but D1 has no live equivalent described in the plan.

### Gaps
- No official page in reach lists the "release material" values or OPJK by name. IMG field help is not on help.sap.com; only a system or SAP Support access could confirm the exact text.
- No official source on what the prompt looks like, or whether a reason is captured, under "user decides".
- Whether a dedicated authorisation exists for releasing with missing parts: none found, not proven absent.
- The transaction code for backorder processing (commonly CO06) is not on the pages read.

## SAP: how are production resources and tools (PRTs) checked?

### Takeaway
PRT availability can be checked at release, and settings decide whether a shortage still allows release. The check looks at a master-data status and, depending on PRT type, stock or a usage counter.

### Cited Findings
- [Config] Depending on Customizing, scheduled PRTs are checked automatically at release, for one operation or a whole order. If some are not available, "your system settings determine whether or not you can still release the order" — [Availability Check for PRTs](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/efc7922405fd4d56b7571930c5eaa798/70c9b65334e6b54ce10000000a174cb4.html?version=2025.002) (maintenance and service order docs).
- [Standard] A PRT's status can temporarily lock it, for example a defective one. For production orders the status applies at assignment and at the availability check. Material PRTs also get a static stock determination at the time of the check; equipment also has its usage counter checked — [Releasing/Locking PRTs](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/7e02b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] CO09 covers "material components, product resources, and tools" — [Monitor Product Availability](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c602b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] PRT assignment needs a master record, a status released for use, and a task list usage for routings — [Assignment of PRTs to Operations](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/9902b753128eb44ce10000000a174cb4.html?version=2025.002)

### Inferences
- Plates and dies map to SAP PRTs. SAP's route for "printing can start, the die can wait" would be to release only the operations whose tools are ready, not a warn state on one release.

### Gaps
- The explicit "can still release" sentence is on the maintenance order page. No PP-SFC page says the same in those words, though Checking Control assigns PRT rules for production orders too.
- PRT order status: no official page found for the header status when PRTs are missing. The MSPR wording on the Missing Parts page hints at it but is not reliable.

## SAP: can an order be un-released or locked, what is a hold, and can anything be posted before release?

### Takeaway
No official un-release function was found. Lock (LKD) is documented in community sources only. Status management can forbid any business transaction, which is the formal mechanism behind a hold. Goods movements and confirmations before release are officially not possible.

### Cited Findings
- [Standard] Before release, confirmations and goods movements cannot be executed — [Order Release](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2f03b753128eb44ce10000000a174cb4.html?version=2025.002). Reserved components can only be withdrawn if the operation they are assigned to is already released — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] Activated reservations and requisitions cannot be cancelled; the header key is set to "immediately" at release — [Operations/Components Not Relevant to MRP](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/ac00b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The Manage Production Orders app offers release and read master data for orders in status Created. For shop floor orders it allows read master data in Released if work has not started — [Manage Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/a45cd17e107c4948815794534be34920.html?version=2025.002)
- [Unconfirmed] Community threads say "Read PP Master Data" in CO02 moves REL back to CRTD if nothing is confirmed, forbidden with PCNF or GMPS, and that it re-explodes master data; other posts say REL cannot be reverted — search excerpts from [SAP Community, undo release](https://community.sap.com/t5/enterprise-resource-planning-q-a/undo-release-an-production-order/qaq-p/6614051), [REL to CRTD](https://community.sap.com/t5/enterprise-resource-planning-q-a/production-order-status-rel-to-crtd/qaq-p/3878845), [cancel release](https://community.sap.com/t5/enterprise-resource-planning-q-a/cancelling-the-release-status-of-production-order/qaq-p/1891285). Old threads, conflicting, and not confirmed for S/4HANA. Direct fetch was refused.
- [Unconfirmed] LKD is set through Functions > Restrict Processing > Lock. Which transactions it forbids is viewable under system status I0043 in BS22. One post says it stops confirmations, goods receipts and consumption — search excerpts from [answers.sap.com](https://answers.sap.com/questions/12599896/locked-production-order.html) and [archive.sap.com](https://archive.sap.com/discussions/thread/3819145); not confirmed which goods movements are blocked in a current release.
- [Standard] A status can allow, warn on, or forbid a business transaction. To proceed, at least one active status must allow it and none may forbid it. The system status changes only through a business transaction. User statuses are defined per order type in a status profile, can allow or forbid transactions, and influence transactions in the same way — [General SAP Status Management](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5e23dc8fe9be4fd496f8ab556667ea05/0ed49753858ced23e10000000a174cb4.html?version=2025.002); [Business Transactions](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/7287bf53f106b44ce10000000a174cb4.html?version=2025.002)
- [Standard] Mass processing can set or delete a user status — [Mass-Processing Functions](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/21aead0c98bd4755abdacd91c99e3393/3905b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The change process uses system statuses as locks: NOCH (changes forbidden, actual data still allowed) and CGFB (confirmation and goods movement forbidden) — [Change Process](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0c01b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard, shop floor orders only] Manage Production Orders can temporarily block production by putting an order or material on hold, with a reason code and note, then release the hold. This is stated only for those working with shop floor orders (Production Engineering and Operations) — [Manage Production Orders](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/a45cd17e107c4948815794534be34920.html?version=2025.002)
- [Standard] Technical completion is the official way to end early: the order leaves MRP; reservations, capacity requirements and open requisitions go; status TECO is set. It can be revoked, and forgotten postings are still possible afterwards — [Technical Completion](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/2801b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The production order API (API_PRODUCTION_ORDER_2_SRV) lists release, operation release and technical completion. A search of the page finds no lock or hold action — [Production Order (Version 2)](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/a6f0333202384ba2b48a841a4a6deb1b/0a4262096d2e43258df27c594bdd1468.html?version=2025.002)

### Inferences
- D1's Unrelease (only while nothing is issued or entered) has no clean official SAP match. It is closer to D365's Released to Scheduled reset.
- A hold in SAP blocks named transactions. Our `hold` item in `readyCheckOf` stops Release; the plan text alone does not say it also stops issue or entries after release.

### Gaps
- No official help.sap.com page found defining LKD for production orders, or the exact transactions it forbids.
- No official statement either way on REL back to CRTD through Read PP Master Data in S/4HANA 2025.
- I did not check whether a hold in our code blocks issue or entries after release.

## D365: what are the statuses, and how does release differ from start?

### Takeaway
Release hands the order to the floor and warehouse: papers print and warehouse work is created. Start is when consumption can be reported and automatic flushing can post. Created, Estimated, Scheduled, Released, Started, Reported as finished and Ended are the lifecycle stages, while Prepared/Picked is mainly a line state.

### Cited Findings
- [Standard] Not all lifecycle steps are explicit order statuses — [Production process overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-process-overview)
- [Standard] Created: made manually, from firmed planned orders, or from demand signals — same source.
- [Standard] Estimated: calculates material and resource estimates, creates raw material transactions with status On order, generates receipts, creates pegged supply orders for Pegged supply lines, and reserves according to the order's reservation strategy — same source.
- [Standard] Scheduled: by operations (rough) or by jobs (detailed) — same source.
- [Standard] Released: possible "when the schedule is finished and the material is available to be picked or prepared". The material availability check "helps the shop floor supervisor assess" availability. Documents can be printed. With warehouse management, BOM lines go to the warehouse and waves and work are generated by setup — same source.
- [Standard] Prepared/Picked: when material and resources are staged, the BOM lines are updated to Picked — same source.
- [Standard] Started: material and resource consumption can be reported. Configured preflushing can post automatically at start. Orders can be started in batches of the requested quantity — same source.
- [Standard] Reported as finished: finished quantity goes to inventory; back-flushing can post remaining consumption. End job moves remaining status to Ended — same source.
- [Standard] Ended: follows cost calculation with End job selected, and prevents further costs — same source.
- [Standard] The BOM and route can be edited before the order is started. A parameter setting in each stage configures the step, for one user or all users — [Production order lifecycle overview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/create-production-orders)
- [Standard] The Release dialog confirms a range of orders and selects reports to print: job card, route job, route card. Warehouse work for raw material picking is generated — [Release a production order](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tasks/release-production-order) (dated 2018). The steps name no material option.
- [Standard] The Start dialog includes From Oper. No., Automatic route consumption, Post route card now, Automatic BOM consumption, Post picking list now, Print picking list — [Start a production order](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tasks/start-production-order)
- [Config] Flushing principles: Manual, Start, Finish, Available at location (WMS only). The released product's default is Start, overridable on the BOM line — [Flushing principles](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles)

### Inferences
- Our `released` to `in_production` (first entry) resembles D365 Released to Started, except that ours has no separate start action.
- D4 issue while `released` maps to D365 staging after release, not to consumption after start. D365's consumption usually needs Started; our first entry triggers that move.

### Gaps
- Whether a picking list can be posted on an order still in Released status is not stated in the docs read.

## D365: what is checked at release, which parameters block release or start, and how do reservations work?

### Takeaway
No documented standard release check stops an order for short material. The check is an advisory view for the supervisor. The documented hard stops come later: physical reservation, warehouse work, and consumption under the Physical negative setting.

### Cited Findings
- [Standard] Supervisors check availability before releasing through Production floor management > Production orders to release, which lists and indicates availability for both Schedule operations and Schedule jobs orders — [10.0.34 notes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/get-started/whats-new-scm-10-0-34); [2023 release plan, archived](https://learn.microsoft.com/en-us/dynamics365/release-plan/2023wave1/finance-operations/dynamics365-supply-chain-management/check-material-availability-scheduled-operations)
- [Config] The on-demand feature replaces the check on page open with a toolbar button for selected orders — [10.0.24 notes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/get-started/whats-new-scm-10-0-24). The operations-scheduled feature was mandatory in 10.0.41 and 10.0.42 but "can now be turned off" — [10.0.43 notes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/get-started/whats-new-scm-10-0-43)
- [Config] The Production line release parameter (Production control > Setup > Production parameters) sets whether BOM lines release to the warehouse with order release or by batch job or manual action — [Release BOM and formula lines](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/releasing-bom-and-formula-lines-to-warehouse) (dated 2017).
- [Standard] The batch job covers orders that are Released, Started or Reported as finished, and releases up to the physically reserved plus physically available quantity, so 100 remaining with 20 reserved and 70 available releases 90 — same source.
- [Config] The Reservation field on the General tab of Production parameters sets the default point at which inventory is reserved — [Reserve inventory quantities](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/reserve-inventory-quantities)
- [Config] The principles are Manual, Estimation, Scheduling, Release, Start, each meaning physical reservation at that point; Manual means none automatic. The principle is chosen when creating an order. The Override default production reservation feature sets it per item model group — [Override the default reservation principle](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/override-default-reservation-principle)
- [Standard] Physical reservation is a prerequisite for warehouse work. Materials consumed directly from a location typically use Manual, which generates no pick work — same source.
- [Standard] If more is reserved than on hand, a message appears; you can reserve anyway or change the quantity, and "the shortage is covered the next time that items are available for delivery" — [Reserve inventory quantities](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/reserve-inventory-quantities)
- [Config] Disabling Physical negative on the item model group prevents items being picked, packed or sold on sales orders and production orders without enough on-hand — [Inventory costing FAQ](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq)
- [Config] With finite material scheduling, operations cannot be scheduled until capacity and material are available together; cleared, materials are treated as available — [Operations scheduling options](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/operation-scheduling-options) (from a search excerpt, page not fetched in full).
- [Standard, WMS items] The Stopped flag prevents any status update; Stop and unpick and Remove stop are on the Warehouse tab, visible only for WMS-enabled items — [Warehouse management processes are currently being used](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/warehouse-management-processes-used)

### Inferences
- From the absence of any blocking parameter in these docs, D365 release is effectively "warn, do not stop" for material. Ink in D1 under the plant's warn setting is similar. D1 in block mode is stricter than the documented D365 behaviour.
- D365 controls shortage at the point of picking and consumption, and supports partial staging. D1 stops at the gate.

### Gaps
- The Production parameters form (ProdSetupRelease and other tabs) is not documented field by field in the sources found, so I cannot exclude a parameter that blocks release or start. Confirm in a live system.
- What the Production orders to release check counts (on-hand only, or including orders) is not stated.

## D365: can a status be reset backwards, and with what limits?

### Takeaway
Yes, step by step, and the system undoes postings on the way. Released to Scheduled changes only the status. Started to Released reverses reported work and material. Picked lines must be unpicked before a reset to Created.

### Cited Findings
- [Standard] A reset goes through each preceding status: Scheduled to Created passes through Estimated — [Reverse the production order status](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/reverse-production-order-status)
- [Standard] Reported as finished can be reversed, but estimation and scheduling must be re-run because reservations of remaining consumption must be reset — same source.
- [Standard] Started to Released: reverts finished quantities, reverses picked material and deliveries, Remain status on BOM lines goes from Ended to Material consumption, time and finished quantities on the route are reversed, Remain status goes to Route consumption, WIP settings are reversed, quantity and date fields reset — same source.
- [Standard] Released to Scheduled: "the only change is the value in the status field" — same source.
- [Standard] Scheduled to Estimated: removes dates, capacity reservations and jobs — same source.
- [Standard] Estimated to Created: removes consumption, deletes BOM line transactions, removes manual reservations and estimated costs, and deletes underlying purchase or production orders if Derived purchases and Derived production are selected — same source.
- [Standard] Lines in Picked status prevent a reset to Created. Unpick reverses transactions from Picked through On order — [Warehouse management processes are currently being used](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/warehouse-management-processes-used)

### Inferences
- D365 lets you reverse real work; D1 refuses unrelease once anything is issued or entered. D1 is stricter, and simpler to keep consistent with stock and cost.
- Released to Scheduled keeps reservations and any warehouse work, since only the status changes.

### Gaps
- Reversal from Ended is not covered by the article. Reported as finished is the last named case.
- The effect on open warehouse work of Released to Scheduled is not described.

## Do SAP and D365 treat purchased goods on order as covering the requirement, or only stock? What is ATP vs a stock-only check?

### Takeaway
SAP's ATP counts planned receipts when the scope includes them, so an order can pass with no stock in hand. D365's advance views count incoming supply through pegging, and on-order reservation is allowed by a parameter, but physical reservation and picking need stock. A stock-only check is a narrower scope than ATP. D1's rule is stock-only.

### Cited Findings
- [Standard] ATP quantity is calculated from warehouse stock, planned inward movements (production orders, purchase orders, planned orders) and planned outward movements (sales orders, deliveries, reservations) — [Types of Availability Check](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/7b24a64d9d0941bda1afa753263d9e39/5a63b753128eb44ce10000000a174cb4.html?version=2025.002) (Sales docs; same checking logic).
- [Standard] In the production order, the ATP check tests whether each component's dependent requirements are "covered by specific receipt and issue elements or by stock", recalculated on each check — [Monitor Product Availability](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c602b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Elements that can be included: safety, transfer, quality and blocked stock; purchase orders, requisitions, planned orders, production orders, reservations, dependent reservations and requirements, sales and delivery requirements — [Defining the Scope of Availability Checks](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/7b24a64d9d0941bda1afa753263d9e39/427bbb53707db44ce10000000a174cb4.html?version=2025.002). Removing all receipts gives a stock-based check.
- [Config] With replenishment lead time, availability is checked only up to the end of that time; beyond it, an item can be confirmed despite insufficient stock — [Types of Availability Check](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/7b24a64d9d0941bda1afa753263d9e39/5a63b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] The check against planning uses only open planned independent requirements; ATP, receipts and stocks are excluded — [Monitor Product Availability](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c602b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] ATP is "always performed when production orders are processed" — [Availability Check, Demand Management](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/eedc1019283a438a8b73fdde490abc4f/2c24bf53d25ab64ce10000000a174cb4.html?version=2025.002). This is in tension with the [Checking Control](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/d202b753128eb44ce10000000a174cb4.html?version=2025.002) page, which offers no check and a check against planning.
- [Config] D365: Reserve ordered items (Inventory and warehouse management parameters) allows reserving ordered receipts against issues including Production control. Cleared, only physically received items can be reserved — [Reserve inventory quantities](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/reserve-inventory-quantities)
- [Standard] D365: Ordered reserved items "aren't physically available in inventory" and "can't be directly picked and delivered". Total available = Available physical + Ordered in total − On order — [Inventory on-hand list](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-on-hand-list)
- [Standard] D365 Gantt: a job shows a material shortage icon based on the material availability date, which comes from pegging in the dynamic master plan. The doc's example is a material pegged to a purchase order whose receipt is later than the job's planned start — [Gantt chart for job scheduling](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/visual-scheduling-production). So a purchase order arriving before the start counts as cover in this view. The doc's general sentence says the job's start is later than the availability date, which reads the opposite way to its own example; the example is the logical one.
- [Standard] D365: the batch release job uses only physically reserved plus physically available — [Release BOM and formula lines](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/releasing-bom-and-formula-lines-to-warehouse)

### Inferences
- ATP asks "will it be there on the requirement date, given everything coming and going?" A stock-only check asks "is it here now?"
- D1 says goods on order are not held, so Release waits for QC (plan line 46). That is stricter than an SAP system with purchase orders in scope, and the same as SAP with receipts out of scope. It also matches D365's picking rule.
- D1 ignores dates: paper needed next month and held now uses a "now" test, while SAP tests the requirement date.

### Gaps
- The exact default of rule PP with a standard checking group (does it include purchase orders?) is not in the pages read. Community posts point to OPJJ as where it shows. Confirm in a live system.
- Whether Advanced ATP applies to production order component checks is not confirmed. The [aATP scope page](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f132c385e0234fe68ae9ff35b2da178c/d0960a564b52fb37e10000000a44147b.html?version=2025.002) lists production order reservations as ATP categories, withdrawable and non-withdrawable, but does not address the check inside the order.

## Is reservation firm for a released order, and how does priority between orders work?

### Takeaway
SAP's reservation is a planning request and its commitment can be reset or redistributed, so it is not a lock on stock. D365's physical reservation is firm: reserved stock cannot go to other orders unless the reservation is cancelled. In both, first come first served is the base rule. SAP lets a planner reorder it; D365 respects marking first.

### Cited Findings
- [Standard] SAP generates a reservation automatically when the order is created, one item per component — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] A reservation is "a request to the warehouse to keep materials ready for withdrawal", at plant, storage location or batch level, and is used by MRP — [Reservation](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/ade0ba538c95b54ce10000000a174cb4.html?version=2025.002)
- [Standard] If a withdrawal does not refer to the reservation or order, the reservation stays outstanding although the need is physically gone — [Withdrawing Material Components](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c803b753128eb44ce10000000a174cb4.html?version=2025.002). A goods issue without reference reduces available stock for planning — [Results of a Goods Issue Posting](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/91b21005dded4984bcccf4a69ae1300c/8964bd534f22b44ce10000000a174cb4.html?version=2025.002)
- [Standard] A successful ATP check enters the committed quantity in the dependent requirements and reduces ATP, so the next check can commit only what remains — [Monitor Product Availability](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/c602b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] The collective check runs top down in list order, and the sort can be changed. A reset first deletes committed quantities and the MSPT and MACM statuses — [Collective Availability Check: Criteria](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/e102b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Standard] Manage Production Orders: Reset and Check Availability clears committed quantities and re-checks. When a component is short, "the ones that are first in the list get their required quantities committed" — [How to Check the Component Availability](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/28a1b1ef9dd6455ea4e86d45208fdc80.html?version=2025.002)
- [Standard] Backorder processing recalculates ATP, shows quantities committed to orders and reservations, and allows changing them — [Missing Parts](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/5c03b753128eb44ce10000000a174cb4.html?version=2025.002). A different checking rule there can give a different result — [Checking Rule](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/6e03b753128eb44ce10000000a174cb4.html?version=2025.002)
- [Config] Checking group 02 passes individual requirements; 01 passes daily ones — [Availability Check, Demand Management](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/eedc1019283a438a8b73fdde490abc4f/2c24bf53d25ab64ce10000000a174cb4.html?version=2025.002)
- [Standard] D365: reservation means reserved inventory can't be withdrawn for other orders unless cancelled; reasons include first ordered, first delivered and priority orders — [Reserve inventory quantities](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/reserve-inventory-quantities) (written around sales orders, and also covers production stages).
- [Standard] D365 stores available physical, available ordered, reserved physical and reserved ordered at each level of the reservation hierarchy. The hierarchy sets how specific a reservation is, from site down to licence plate, and strategies are hard coded — [Reservations in Warehouse management](https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/reservations-in-warehouse-management)
- [Standard] D365 marking links supply and demand, is optional and "almost permanent", and is removed manually or by a sales order line explosion. Pegging order: marking, on-hand reservations, on-order reservations. The firming dialog's Update marking sets it — [Inventory marking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/marking)

### Inferences
- D1's "paper reserved" holds stock against the job, which is D365-style firmness, not SAP's soft commitment. The stock stays held for the job through release.
- SAP's lesson for priority is the reset-and-recheck action. D1's holds' queue would need an equivalent if a planner should ever move stock between jobs. I did not read how D1's queue orders jobs.

### Gaps
- I found no D365 doc giving a priority rule between two production orders for reservation, beyond first come and marking.
- No SAP doc on whether a posting without reference is blocked when stock is reserved for another order. It depends on stock levels and is not addressed in the pages read.

## How does D1 Release line up against SAP and D365?

### Takeaway
D1 is close to SAP's gate design: a check at release, a block or a decision. It differs in four ways: it tests held stock not ATP, it blocks by material class, it has a named right with a reason, and it can unrelease. Two phrases in the plan overstate the match with SAP.

### Cited Findings
- D1: ready check is artworks, plates or reused plates, later-step tools warn, MR approved, paper reserved in full, inks and other materials stop it, right `jobcardgenerate_release_short` passes with a reason, a plant setting can make it a warning, every op has a work centre, not on hold; freezes the check and makes operations — `backend/docs/manufacturing-plan.md` line 31.
- D1 code: `overridable` is true only when the sole stopped item is `materials`; paper short, hold, artworks, tools, MR and plan blocks are never overridable — `backend/src/modules/manufacturing/domain/ready-check.ts` lines 31-73.

### Inferences

| Point | D1 | SAP S/4HANA | D365 SCM |
| --- | --- | --- | --- |
| Gate before floor | Release | Release, order or operation | Release, then Start |
| Material test | Held stock, now | ATP on requirement date, or planning, per setup | Advisory view; hard stop at picking if set |
| Short material at release | Paper always stops; ink stops, right passes, or plant warns | Per order type and plant, not per material class | No documented stop |
| Override | Named right plus reason | User decides; no separate right found | Not needed |
| Tools | Plates stop; later tools warn | PRT check; settings decide if release is allowed | No equivalent found |
| Goods on order | Do not count | Count if in scope | Count for pegging; not for picking |
| Reservation firmness | Firm hold | Soft commitment, resettable | Firm when physical |
| Unrelease | Only if nothing issued or entered | No official function found | Released to Scheduled is status only; deeper resets reverse postings |
| Hold | Stops release, stays through unrelease | Status forbids transactions; LKD in community sources | Stopped flag, WMS items |
| Collective release | Built | Standard | Range of orders in Release dialog |
| Issue or entry before release | Refused | Refused | Staging after release; consumption after start |

Points worth correcting or deciding in the plan:

1. "SAP's no release" and "SAP's user decides" (plan line 31) are fair names for the outcomes. But SAP's test is ATP on a date, usually with receipts in scope, while D1's is held stock now. The wording should not imply the same trigger.
2. SAP sets this per order type and plant, so paper-always-stops and ink-can-pass is finer than SAP. It is a local choice, not a SAP pattern.
3. A named right with a reason looks stricter than SAP. Keep it, and label it as our rule.
4. SAP keeps a live missing-part status that a later check clears. D1 freezes the check. If a job is released short, the plan does not say what shows that it is still short, or when it stops being short. "Partly Ready" (plan line 49) may already cover this, but the link is not stated.
5. For "printing can start before the tool is ready", SAP's own pattern is operation-level release, not a warning. D1's warning is simpler and suits one-order-one-release, but it does not stop a later step from being started without the tool.

### Gaps
- Everything above rests on the plan and `ready-check.ts`. The release service, hold handling after release, and the holds' queue were not read.
