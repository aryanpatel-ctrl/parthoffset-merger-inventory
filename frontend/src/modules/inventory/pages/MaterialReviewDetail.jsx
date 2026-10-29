import MaterialRequisitionDoc from "./MaterialRequisitionDoc";

/**
 * /admin/inventory/review/:id: the MR as the approver sees it from Inventory › Review. The same document page, in
 * review mode: the only place where an MR waiting for approval is approved or rejected (the MR's own page,
 * /inventory/material-requisition/:id, shows its state and sends an approver here).
 */
export default function MaterialReviewDetail() {
  return <MaterialRequisitionDoc reviewMode />;
}
