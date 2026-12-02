import { useQuery } from "@tanstack/react-query";
import apiClient from "../../../../api/client";

export const PAYMENT_TERMS_TEMPLATES_KEY = ["payment-terms-templates", "options"];
export const PAYMENT_TERMS_KEY = ["payment-terms", "options"];

/**
 * The active Payment Terms Templates for the forms' boxes (anyone signed in):
 *   const { options } = usePaymentTermsTemplates();   -> [{ _id, code, templateName, scheduleWords, words }]
 * A supplier, an RFQ and a PO keep the code; a client keeps the id
 */
export default function usePaymentTermsTemplates() {
  const query = useQuery({
    queryKey: PAYMENT_TERMS_TEMPLATES_KEY,
    queryFn: async () => {
      const res = await apiClient.get("/inventory/payment-terms-templates/options");
      return Array.isArray(res?.data) ? res.data : [];
    },
    staleTime: 5 * 60 * 1000,
    meta: { silent: true },
  });
  return { options: query.data || [], isLoading: query.isLoading };
}

/** The active Payment Terms (for a template's rows) and ERPNext's Due Date Based On words */
export function usePaymentTermOptions() {
  const query = useQuery({
    queryKey: PAYMENT_TERMS_KEY,
    queryFn: async () => (await apiClient.get("/inventory/payment-terms/options"))?.data || { terms: [], dueDateBasedOn: [] },
    staleTime: 60 * 1000,
    meta: { silent: true },
  });
  return { terms: query.data?.terms || [], dueDateBasedOn: query.data?.dueDateBasedOn || [], isLoading: query.isLoading };
}
