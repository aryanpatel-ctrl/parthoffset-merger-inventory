# Inventory Edge Cases Explained

Each item names a problem and explains, in simple words, what can go wrong in real work.

## 1. Material Requisition (MR)

**#1 MR used before approval**
Someone could make an RFQ or PO from an MR that nobody has approved yet. Money gets committed for material that may not be needed.

**#2 MR without a reason**
An MR could be raised with no Job Card and no explanation. Then nobody knows why the material was bought, and extra stock piles up. In this factory, material for an order is always requested from its Job Card.

**#3 Buying what is already in stock**
If the system asks for the full quantity without subtracting free stock and quantity already ordered, the company buys the same material twice.

**#4 Big purchases with no extra check**
A large MR could go through with the same approval as a small one. A costly mistake would not be caught by a senior person.

**#5 Two MRs for the same Job Card**
Two people could raise an MR for the same Job Card line. The same material then gets ordered two times.

**#6 Job Card changed after the MR**
The customer reduces the order or cancels the job, but the MR and PO still ask for the old quantity. Material arrives that no job needs.

**#7 MR edited after the RFQ or PO**
If the MR quantity or item is changed after the RFQ or PO is made, the documents no longer match. The PO may order the wrong item or wrong quantity.

**#8 Substitute item**
The exact paper is not available, so another GSM or brand is used. Without a proper record, nobody knows what was really used or who agreed to it.

**#9 Several MRs in one RFQ or PO**
When many MRs are combined into one order, the system must still know how much belongs to each MR. Otherwise one job gets material meant for another.

**#10 Sales Order MR before the Job Card exists**
Material is ordered for a Sales Order before the Job Card is made. When the Job Card comes, it may raise a second MR for the same material. This factory never buys before the Job Card, so the system now refuses such an MR and the problem cannot happen.

## 2. RFQ and supplier quotations

**#11 Choosing on rate only**
One supplier quotes a lower rate but charges high freight, or charges GST that cannot be claimed back. Picking the lowest rate can be the more expensive choice.

**#12 Using an expired quote**
A supplier's price was valid only until a certain date. If a PO is made after that, the supplier may refuse the old price.

**#13 One supplier cannot supply everything**
Sometimes the full quantity must be split between two or three suppliers. The system must track how much each one supplies.

**#14 Minimum order and pack size**
A supplier sells only in full packs or above a minimum quantity. If the PO ignores this, the supplier rejects it or sends a different quantity.

**#15 Different supplier tax types**
Composition, unregistered, SEZ and overseas suppliers are taxed differently. Wrong GST on the PO means wrong cost and wrong tax filing.

**#16 Extra quantity needed later**
After the order, more material is needed, for example because goods were rejected. Starting a new RFQ wastes time when the second-best quote already exists.

## 3. Purchase Order (PO)

**#17 Creator approves their own PO**
If the person who made the PO can also approve it, there is no real check on large spending.

**#18 Supplier cannot accept the PO**
The supplier says no to the price, quantity or date. The PO gets stuck unless it can be revised, resent or cancelled.

**#19 No history of PO changes**
If a PO is changed and the old version is lost, nobody can see what was agreed first or who changed it.

**#20 PO changed after goods arrive**
If the PO is edited after material is received, the PO no longer matches what came in, and billing goes wrong.

**#21 Cancelling a PO**
When a PO is cancelled, the MR still thinks the material is on order. The material is then never re-ordered and the job waits.

**#22 Going to the next supplier after a cancel**
After a PO is cancelled, the buyer needs to order from the second-lowest bidder without starting the RFQ again.

**#23 No supplier performance record**
Without a rating for on-time delivery, quality and price, bad suppliers keep getting orders.

**#24 One status for the whole PO**
If only the whole PO has a status, nobody can see which lines are received and which are still pending.

**#25 Small over or under delivery**
Paper often comes slightly more or less than ordered. Without an allowed percentage, every small difference blocks the receipt.

**#26 Delivery in parts on different dates**
A big order may come in several lots on agreed dates. Without a schedule, nobody knows what is late.

**#27 Fixed-price yearly agreement**
The company agrees a price with a supplier for a period and a total quantity. Each small PO must use that price and stay within the total.

**#28 Receiving against a cancelled or closed PO**
If goods can be received against a PO that is cancelled or closed, the company takes in material it did not order.

## 4. Receiving goods (gate and GRN)

**#29 No record at the gate**
If the truck is not recorded at the gate, goods can enter or leave the premises without any record.

**#30 No batch or lot number**
Without the batch number, a bad lot cannot be traced, and its remaining stock cannot be found and blocked.

**#31 Using goods before QC**
If received goods can be issued before quality check, bad material reaches the machine.

**#32 Partial delivery**
The supplier sends only part of the order. The PO must stay open for the rest instead of closing.

**#33 Receiving more than ordered**
Extra quantity gets accepted without approval. Two GRNs open at the same time can also together receive more than the PO.

**#34 Goods with no PO or the wrong item**
A truck arrives with material that was never ordered, or with a different item. It must be linked to a correct PO or sent back.

**#35 Challan quantity differs from actual count**
The challan says 100 but only 95 are counted, because of transit loss or damage. Without a reason recorded, the supplier gets paid for 100.

**#36 Different units**
Paper is bought in Kg but used in Sheets. Without correct conversion, stock figures are wrong.

**#37 Same challan entered twice**
The same delivery could be entered on two GRNs. Stock is then counted double and the supplier is paid twice.

**#38 Mistake in a posted GRN**
If a posted GRN can simply be edited or deleted, stock and accounts change with no trace.

**#39 Backdated stock entries**
Someone enters stock with an old date after the month is closed. Closed reports and valuations change.

## 5. Quality check (QC)

**#40 Part accepted, part rejected**
Some of the delivery is good and some is bad. Both quantities and the reason for rejection must be recorded.

**#41 Everything rejected**
The full delivery fails QC. Nothing should go into usable stock, and the whole quantity must go into a return.

**#42 Material destroyed in testing**
Some sheets are cut or burnt during the test. If this is not recorded, received quantity never matches accepted plus rejected.

**#43 Using goods with a small defect**
The material is not perfect but still usable, and the company might want to pay less. This factory decided not to handle it in the system: QC accepts or rejects goods, and anything not good enough is rejected and returned.

**#44 QC result changed later**
If the QC result can be changed after stock is posted, stock and returns no longer match.

**#45 Defect found later at the machine**
Material passed QC but fails during printing. It still needs a way back to the supplier.

**#46 Replacement also rejected**
The supplier sends a replacement and it is bad again. The return must not be closed as "replaced".

**#47 Supplier disputes the rejection**
The supplier says the goods are fine. The company must decide whether to keep the rejection or accept the goods.

**#48 Rejected goods kept for a long time**
Rejected goods sit in a corner and are forgotten. Nobody sends them back or scraps them, and they get mixed with good stock.

## 6. Returns and settlement

**#49 Replacement arrives**
When the supplier sends a replacement, the system must count it against the return automatically. Otherwise it is treated as a new delivery.

**#50 Part replaced, rest settled by money**
The supplier replaces some quantity and gives money back for the rest. Both parts must be tracked correctly.

**#51 Supplier will not replace**
The supplier gives a debit note instead. The PO must close the short quantity, and the material must be ordered again urgently.

**#52 Urgent re-order not linked to the job**
The urgent MR must be tied to the original Job Card. Otherwise the job loses track of its material.

**#53 Goods sent back not recorded**
If sending goods back is not recorded, the stock and the supplier account do not match.

**#54 Return never closes**
After the debit note is settled, the return must close. Otherwise it stays open forever in reports.

**#55 Supplier already paid**
The defect is found after the supplier was paid. The money must still be recovered through a debit note.

**#56 Supplier bills wrongly**
The supplier bills more quantity than received, a higher rate than the PO, or wrong GST. Without checking the bill against the PO and GRN, the company overpays.

**#57 Freight not in the item cost**
If freight is not spread into the item cost, the stock value is too low and job costing is wrong.

## 7. Storage

**#58 No bin location**
Goods are received but not put in a known rack or bin. Store staff cannot find them later.

**#59 Stock taken by another job**
Material bought for one Job Card is issued to another job. The first job then has nothing when it starts.

**#60 Old stock left unused**
New stock is used first while old stock ages or expires. Ink and chemicals with expiry dates go to waste.

**#61 Stock below zero**
If more can be issued than is in stock, the figures show negative stock, which is impossible.

**#62 Adjustment while a GRN is open**
Someone corrects stock while goods are still being received. The correction may be undone or doubled when the GRN posts.

## 8. Data safety

**#63 Two users edit at the same time**
Two people open the same document and both save. The second save silently overwrites the first person's work.

**#64 Same figure stored in many places**
If the same quantity is saved in several documents, the copies drift apart over time and nobody knows which is right.

**#65 Posted documents edited or deleted**
If a posted document can be changed, there is no trail of what really happened.

**#66 Lines not linked to their source**
If a PO line does not know which MR line it came from, quantities are matched by guess and go to the wrong job.

**#67 Stock figures drift silently**
Small errors build up between stock balances and the stock ledger. Without an automatic daily check, nobody notices.

## 9. Confirmed bugs

**B1 Same stock counted for every MR**
One lot of free stock was shown as available to every MR. Each MR thought it was covered and nothing was ordered.

**B2 One-MR-per-Job-Card check skipped**
The new MR page did not run the check, so two MRs could be made for one Job Card.

**B3 Wrong return closed**
When a replacement was rejected, the system closed the first return as "Replaced" even though nothing good arrived.

**B4 Wrong short quantity after debit note cancel**
Cancelling a debit note reduced the closed-short quantity on the PO by too much.

**B5 GRN details not saved**
Supplier invoice number, invoice date, driver, number of packages and warehouse were typed but never saved.

**B6 HSN code lost**
The HSN code was lost when the RFQ became a PO, so GST classification went missing.

**B7 Urgency sort backwards**
Sorting by urgency sorted the words alphabetically, so urgent items did not come first.

**B8 Job Work outward fails**
Sending material out for job work fails with "No reservation found".

## 10. Reported findings

**R1 Expired quote usable through the backend**
The screen blocked an expired quote, but a direct request to the server could still select it and make a PO.

**R2 Supplier with no state**
A supplier with no state was treated as same-state, so CGST and SGST were charged even when IGST was correct.

**R3 RFQ stuck after PO cancel**
After the RFQ's PO was cancelled, the RFQ could neither be awarded again nor cancelled.

**R4 Line using another item's MR quantity**
If a line link was wrong, an RFQ or PO line could use the MR quantity of a different item.

**R5 Paper line counting all paper**
A paper line with no item link and no paper type counted all paper stock as available.

**R6 QC switched off without permission**
A user with only edit rights on the GRN could turn QC off and skip it.

**R7 Different units mixed in stock**
Stock in a different unit was added to the same stock row without conversion, for example Kg added to Sheets.

**R8 Fully rejected GRNs hidden**
GRNs where everything was rejected did not show in the "ready to post" list, so they were never completed.

**R9 Short close matched by position**
When closing a PO short, open GRN lines were matched by their position in the list instead of by the actual line.

**R10 Return changed after closing**
"Goods sent back" could still be overwritten after the return was closed.

## 11. Other

**T1 Old automated tests out of date**
Five older test suites still checked the old rules and failed after the new rules were added.

**P1 Substitute used without production approval**
A substitute item could be used without the production team agreeing that it works for the job.

**P2 Freight and unloading not recovered**
When goods are returned, the freight and unloading the company paid were not added to the debit note.
