import { useQuery } from "@tanstack/react-query";
import apiClient from "../api/client";

/**
 * The forms' starting values and limits, from the factory's settings (GET /inventory/settings/order-form; owner
 * 2026-11-22: the forms typed them): null until loaded, so a form fills a field only once they are here.
 *
 *   maxDaysBack, poMonthsBack, defaultDaysToDeliver   the order form
 *   dispatchOrdersFrom, overDeliveryPct              the dispatch form
 *   paymentTerms, quoteValidityDays                  a new RFQ / PO
 *   leadDays                                         a supplier's days when nothing says (MR required date, quote delivery)
 *   maxOverOrder                                     the Job Sheet form: pieces a row may plan above its pending
 *   timeZone                                         the company's zone
 *   paperNeedsType                                   the paper form: Paper Type required (new and edited)
 */
export const useFormDefaults = () => {
  const { data } = useQuery({
    queryKey: ["order-form-settings"],
    queryFn: async ({ signal }) => (await apiClient.get("/inventory/settings/order-form", { signal }))?.data ?? null,
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  return data ?? null;
};
