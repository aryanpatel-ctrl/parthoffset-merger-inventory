import PurchaseOrderDoc from "./PurchaseOrderDoc";

/** Create PO on the RFQ list: the PO page showing the draft unsaved, with Cancel and Confirm (user decision 2026-10-25) */
export default function PurchaseOrderPreview() {
  return <PurchaseOrderDoc preview />;
}
