/** RFQ statuses whose lines still count as "in RFQ" for their MR lines */
export const OPEN_RFQ = ['draft', 'sent', 'sent_for_review'];
/** PO statuses whose lines still count as "on order" (drafts included, as agreed for projected stock) */
export const OPEN_PO = ['draft', 'pending_approval', 'approved', 'sent', 'partially_received'];
