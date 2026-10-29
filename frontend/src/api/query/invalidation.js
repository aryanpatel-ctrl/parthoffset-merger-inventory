/**
 * What a change to one inventory document makes out of date.
 *
 * After an action on a document, these keys are invalidated: screens on show refetch them in the
 * background, everything else is only marked stale (refetched next time it is opened). Nothing
 * else is touched.
 *
 * An entry is a query key prefix, or { dropdown: "/endpoint-prefix" } for the dropdown cache
 * (useDropdownData) - e.g. the "approved MRs" list a PO form picks from.
 */

import { qk } from "./keys.js";

const I = qk.inventory;
const dd = (prefix) => ({ dropdown: prefix });

export const RELATED = {
  // MR status drives what can be put on an RFQ / PO and what stock is reserved
  mr: [I.mr.all, I.rfq.all, I.stock.all, I.reorder.all, dd("/inventory/material-requisition"), dd("/inventory/rfq")],
  // RFQ: the MRs it covers change status; a converted RFQ creates a PO
  rfq: [I.rfq.all, I.quotationReview.all, I.mr.all, I.po.all, I.reorder.all, dd("/inventory/rfq"), dd("/inventory/material-requisition"), dd("/inventory/purchase-order")],
  // Quotation Review (CS): selecting / sending for PO changes its RFQ (awards, status), the MRs and makes draft POs
  quotationReview: [I.quotationReview.all, I.rfq.all, I.mr.all, I.po.all, I.reorder.all, dd("/inventory/rfq"), dd("/inventory/material-requisition"), dd("/inventory/purchase-order")],
  // PO: MR / RFQ quantities ordered; POs pending receipt feed the GRN form (a cancelled PO reopens its CS's award)
  po: [I.po.all, I.mr.all, I.rfq.all, I.quotationReview.all, I.grn.all, I.reorder.all, dd("/inventory/purchase-order"), dd("/inventory/material-requisition")],
  // GRN post / QC: PO received quantities, stock + ledger, QC rejects raise purchase returns. A GRN made / cancelled /
  // deleted takes its gate entry (received) or gives it back (open again): the gate entry pages and the GRN form's picker
  grn: [I.grn.all, I.po.all, I.stock.all, I.reorder.all, I.transaction.all, I.purchaseReturn.all, I.debitNote.all, I.mr.all, I.gateEntry.all,
    dd("/inventory/grn"), dd("/inventory/purchase-order"), dd("/inventory/stock")],
  // Purchase return: replacement / debit note / urgent MR, GRN + PO balances, stock out
  purchaseReturn: [I.purchaseReturn.all, I.debitNote.all, I.grn.all, I.po.all, I.mr.all, I.stock.all, I.reorder.all, I.transaction.all,
    dd("/inventory/grn"), dd("/inventory/purchase-order"), dd("/inventory/stock")],
  debitNote: [I.debitNote.all, I.purchaseReturn.all],
  // Issue: stock out + ledger, MR fulfilment
  issue: [I.issue.all, I.stock.all, I.reorder.all, I.transaction.all, I.mr.all, dd("/inventory/stock"), dd("/inventory/material-requisition")],
  adjustment: [I.adjustment.all, I.stock.all, I.reorder.all, I.transaction.all, dd("/inventory/stock")],
  stockTransfer: [I.stockTransfer.all, I.stock.all, I.reorder.all, I.transaction.all, dd("/inventory/stock")],
  supplierTerms: [I.supplierTerms.all],
  gateEntry: [I.gateEntry.all, I.grn.all],
  stock: [I.stock.all, I.transaction.all, I.reorder.all, dd("/inventory/stock")],
  // Reorder levels: Low stock, the badge, the item page; an MR made from Low stock
  reorder: [I.reorder.all, I.mr.all, I.stock.all, dd("/inventory/material-requisition")],
};

/** Keys for a document type ("po") or an explicit list of keys / dropdown specs */
export const resolveKeys = (what) => {
  if (!what) return [];
  if (typeof what === "string") return RELATED[what] || [];
  return what;
};

/**
 * Invalidate keys (fire and forget). Active queries refetch in the background; a refetch already
 * running for the same key is reused rather than cancelled.
 * @param {QueryClient} queryClient
 * @param {string|Array} what - document type from RELATED, or keys / { dropdown } specs
 */
export const invalidateRelated = (queryClient, what) => {
  resolveKeys(what).forEach((entry) => {
    if (entry && !Array.isArray(entry) && entry.dropdown) {
      const prefix = entry.dropdown;
      // Dropdowns are not observed by mounted forms; mark stale so the next form opened refetches
      queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === "dropdown" && typeof q.queryKey[1] === "string" && q.queryKey[1].startsWith(prefix),
        refetchType: "none",
      });
      return;
    }
    queryClient.invalidateQueries({ queryKey: entry }, { cancelRefetch: false });
  });
};
