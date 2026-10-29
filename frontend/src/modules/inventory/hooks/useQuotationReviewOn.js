import { useQuery } from "@tanstack/react-query";
import { inventorySettingsService } from "../../../api/services/inventoryModule.service";

/**
 * Whether Quotation Review is on (setting quotation_review_required, from the approval rules any signed-in user may
 * read). On by default, also while loading: the RFQ's work then ends at "Sent for Quotation Review" (user decision
 * 2026-10-25). Off (small teams): the RFQ page selects the supplier and sends for PO itself.
 * @param {Object} [rfq] - an RFQ from the server carries its own reviewRequired, which wins
 * @returns {boolean}
 */
export default function useQuotationReviewOn(rfq = null) {
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  if (typeof rfq?.reviewRequired === "boolean") return rfq.reviewRequired;
  return approvalRules.data?.quotationReviewRequired !== false;
}
