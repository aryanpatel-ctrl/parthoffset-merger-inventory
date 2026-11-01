# Speed checks

`npm run test:perf` (its own run, never part of `npm test`): a throwaway local PostgreSQL filled to factory size, the
main pages timed over HTTP as the screens call them, and the database's indexes audited.

| File | What it does |
|---|---|
| `test/perf/volume.perf.ts` | 2,000 items, 3,000 MRs, 1,500 direct POs, 60,000 stock movements; times the main lists, counts, reports and screens (median and slowest of 5); a page over 1 s is printed `SLOW` |
| `test/perf/aging.perf.ts` | the stock aging report alone on 60,000 lots, its database error printed whole |
| `test/perf/indexes.perf.ts` | lists the `*_id` columns that no index starts with (an audit list, nothing fails) |

Both seed scripts run `analyze` before timing: a running server's autovacuum keeps the planner's statistics, and
without them the planner chooses plans the server never would.

## Results (2026-11-01, this Mac, PostgreSQL 14, 60,000 lots in stock)

Median of 5 calls, in ms, after the changes below:

| Page | ms | | Page | ms |
|---|---|---|---|---|
| MR list / submitted / search | 7 / 5 / 13 | | screens: MR list | 32 |
| MR counts | 21 | | screens: Review queue | 23 |
| PO list / counts | 7 / 6 | | screens: PO list | 7 |
| dashboard summary / counts | 8 / 1 | | screens: RFQ waiting list | 14 |
| stock of one item / its ledger | 2 / 2 | | screens: paper / items picker | 2 |
| stock balances (all) | 501 | | screens: MR export (Excel) | 86 |
| stock balance report | 352 | | screens: stock list | 830 |
| ledger check | 157 | | screens: Stock Balance (per item) | 869 |
| **stock aging report** | **1,729** | | screens: Stock Balance figures | 850 |
| | | | screens: quarantine | 796 |

What was slow, and the change:

- **Stock aging report** 4.0–4.7 s → 1.5 s. The batch's first receipt (`batch_since`, a subquery per lot) was copied
  by the planner into every place that read it (since, age, bucket): six runs over 60,000 lots. The `dated` step is
  now `materialized`, so it is worked out once per lot.
- **Stock balance report** 4.8 s → 0.42 s. Lots were grouped per item by copying the item's list for every lot
  (quadratic); now one list per item (`common/collections.ts` `pushTo`). The same pattern fixed in the RFQ screens'
  rows and the data move steps.
- **Stock Balance screen** (`stock/items`, `stock/summary`, both called on opening) 1.8 s → 0.8 s each. Each item's
  lots were found by scanning every lot, and each item's reservations by scanning every reservation; both grouped
  once now.
- **Stock lists for some items** (item totals, the Stock Transfer form) read every lot of the factory and kept the
  asked ones; the stock ledger's `balances` now takes the items (`itemIds`) and reads only theirs.
- **Screens' stock list** builds only the page's rows in the current app's shape (it still reads every lot to filter
  and count them).

What is left, and why it stays:

- The stock screens read every lot in stock (0.4 s of their 0.8 s at 60,000 lots is that read, most of it the sort by
  item, bin and batch). On this Mac the database's `en_US.UTF-8` text order is slow to sort; more sort memory
  (`work_mem` 4 → 32 MB) changed nothing. Not measured on the Linux server yet.
- The row security rule on each table (`tenant_id = current_setting(…)`) was checked: about 13 ms on 60,000 rows, so
  it is not the cost.
- 179 linking columns have no index starting with them (`indexes.perf.ts`). None is on a page timed here as slow.
