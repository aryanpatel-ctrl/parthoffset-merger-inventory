# Ten orders, order to store stock: our platform against ERPNext (2026-11-16)

The owner asked to clean the database to its masters and take ten received orders through to stock in our store (not
into manufacturing), the same in ERPNext, and to note every small difference. This page fixes the scenario both
sides run. The findings are in `scenario-10-orders-findings.md`.

## Masters used (from parthoffset_dev; ERPNext gets the same names)

| Key | Item | Code | Unit |
|---|---|---|---|
| PA | FBB - 350 GSM, 20 x 28 in | PAPM00005 | Sheets |
| PB | FBB - 350 GSM, 18 x 23 in | PAPM00015 | Sheets |
| PC | FBB - 350 GSM, 19.5 x 25 in | PAPM00003 | Sheets |
| PD | Art Card - 300 GSM, 18 x 25 in | PAPM00315 | Sheets |
| PE | FBB - 350 GSM, 17 x 23 in | PAPM00023 | Sheets |
| PF | FBB - 350 GSM, 21 x 23 in | PAPM00007 | Sheets |
| C, M, Y, K | Cyan (C), Magenta (M), Yellow (Y), Black (K) | INK00002–5 | Kg (floor stock items) |

Vendors (paper):
- **V1** Arham Papers (24ACPPJ5550M1Z7, Gujarat).
- **V2** Asian Papers (24BFSPH4139F1ZF, Gujarat).
- **V3** Shree Ashtavinayak Papers Pvt. Ltd. (27AATCS0933Q1ZI, Maharashtra: inter-state, IGST).
- **V4** Shree Gajanan Paper Corporation (unregistered).

Opening stock, entered first:

| Item | Store | Production floor |
|---|---|---|
| PB | 300 sheets at ₹14 | — |
| PC | 2,000 sheets at ₹15 | — |
| C, M, Y, K | 20 Kg each at ₹900 | 5 Kg each |

## The ten orders (all Box, 350 GSM unless said; one product each but order 9)

| # | Product (client) | Pieces | Paper | UPS | Sheets + wastage | What it tests |
|---|---|---|---|---|---|---|
| 1 | P00001BO (Sainath Poly-Lam) | 10,000 | PA | 8 | 1,250 + 100 | the shared paper (with 2, 3, 9) |
| 2 | P00002BO (Vimson Derma) | 6,000 | PA | 6 | 1,000 + 80 | shared paper |
| 3 | P00004BO (Schwitz Biotech) | 8,000 | PA | 8 | 1,000 + 80 | shared paper |
| 4 | P00006BO (Schwitz Biotech) | 6,000 | PB | 6 | 1,000 + 80 | partly in store (300 of 1,080): hold 300, buy 780 |
| 5 | P00036BO (Noctis) | 12,000 | PC | 12 | 1,000 + 80 | fully in store: nothing bought, all held |
| 6 | P00041BO (Bueno Salud) | 5,000 | PE | 5 | 1,000 + 60 | inks: floor stock against store stock |
| 7 | P00085BO (Balona, 300 GSM) | 9,000 | PD | 9 | 1,000 + 80 | two vendors quote; part delivery then the rest |
| 8 | P00045BO (Bueno Salud) | 10,000 | PE | 10 | 1,000 + 80 | QC rejection at receipt; purchase return, debit note |
| 9 | P00055BO + P00057BO (Bueno Salud), ganged | 4,000 + 4,000 | PA | 4 + 4 | 1,000 + 80 | a gang job on the shared paper |
| 10 | P00061BO (Bueno Salud) | 7,000 | PF | 7 | 1,000 + 70 | the order cancelled after its MR and PO: the hold, the PO, the stock |

## Buying

- **Paper PA** (orders 1, 2, 3, 9: 1,350 + 1,080 + 1,080 + 1,080 = **4,590 sheets**): one RFQ to V1, V2 and V3. Rates: V1 ₹16.50, V2 ₹16.00, V3 ₹15.20 (IGST). Choose V2 (local, no IGST). One PO for 4,590. One delivery.
- **PB** (order 4, short 780): RFQ to V1 and V2, V1 ₹14.50 chosen; one GRN.
- **PD** (order 7, 1,080): RFQ to V1, V2 and V4; V4 ₹13.80 (unregistered) chosen. GRN 1: 600 delivered; GRN 2: 480 delivered.
- **PE** (orders 6 and 8: 1,060 + 1,080 = 2,140): one PO to V1 at ₹15.80. Delivered in full; QC rejects 200 sheets (moisture). Purchase return of 200, debit note. Still short 200: what each system asks then.
- **PF** (order 10, 1,070): PO to V2 at ₹16.00, sent. Then order 10 is cancelled. Note what happens to the MR, the hold, the PO, and then the stock when the PO is received anyway.
- **Inks:** what each order asks. Floor stock 5 Kg each, store 20 Kg each. Note whether the job's material asks the store or uses the floor, and what is bought.

## What to note at each step (both systems)

1. **Demand:** how each order's material need is raised (per order or together), and what holds stock for an order.
2. **Shared paper:** whether the four needs of PA become one RFQ/PO, and the link from each order to its share of it.
3. **Partly and fully in stock:** what is held, what is bought, and the projected quantity seen.
4. **Quotes:** comparing them; GST (IGST against CGST + SGST; unregistered).
5. **Partial delivery:** PO and MR status after GRN 1; what is due.
6. **QC rejection:** where rejected stock goes; the return and debit note; whether the shortage is asked again.
7. **Cancellation:** what happens to the order's MR, hold and PO, and what the stock is free for.
8. **Store against floor stock:** what is issued, used and asked.
9. **At the end:** stock in the store per item, held per order, free; open POs; each order's material status.
