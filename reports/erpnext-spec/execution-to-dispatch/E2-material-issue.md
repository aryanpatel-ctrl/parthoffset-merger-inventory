# E2: Issue Material (ERPNext: Stock Entry, Material Transfer for Manufacture), ERPNext vs ours (2026-12-02)

Source: ERPNext v16 `stock/doctype/stock_entry/stock_entry.py`, the refusals that touch a Work Order. Legend as in E1.

| ERPNext refusal | Ours |
|---|---|
| Row #{0}: Item {1} cannot be transferred more than {2} against {3} {4} (with Transfer Extra Material %) | Same words (E1 pass, 12-02): against the Material Request, with the over-issue allowance |
| Row {0}: The item {1}, quantity must be positive number / Zero quantity | Same rule: "the quantity to issue must be more than 0" |
| Source and target warehouse cannot be same for row {0} | Same rule: "Source and destination are the same location" (stock transfers) |
| Not enough stock (NegativeStockError: "{0} units of {1} needed in {2} …") | Ours: "Not enough stock of {item} in {place}: {n} there, {m} needed". Same rule, our words kept: the stock ledger's one message, used by every stock document and their tests |
| Transaction not allowed against stopped Work Order {0} | Same words (12-02) |
| Cannot cancel transaction for Completed Work Order | **Diff** (decision 16): the latest receipt of a completed job can be cancelled; the job goes back in process (owner flow, 4 tests) |
| Components can be returned only after Work Order {0} is Completed or Closed | **Diff** (decision 17): leftovers go back while the job is in process too |
| For quantity {0} should not be greater than allowed quantity {1} (Manufacture) | Same rule on the Production Receipt: planned quantity with Over Production %, ERPNext's words |
| Work Order {0}: Job Card not found for the operation {1} / Only one {0} entry … / Stock Entries already created … | Same rule: material goes by the job's MR, one issue slip per MR line at a time |
| BOM, Disassembly, Sample quantity, warehouse-mandatory rows | Not ours (no BOM; fixed store, WIP and FG places per plant) |

## Result

Every ERPNext material-transfer rule that applies without a BOM is in Issue Material. Two deliberate differences are kept for the owner's flow (decisions 16 and 17).
