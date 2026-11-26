import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import apiClient from "../api/client";

/**
 * A kind's reasons from Master › Reasons (owner 2026-11-21: "all the thing from the master", never a list typed in a
 * screen): GET /inventory/reasons?kind=X&pick=1 → its active reasons, each { code, label, needsNote, needsPerson,
 * appliesTo }; a company that has none of its own yet gets the starting list. Empty while it loads.
 *
 *   const { reasons, options, find } = useReasons("rate_change");
 *   options                     -> [{ value: "Price Hike", label: "Price Hike", ... }]  (value: the words, as documents keep them)
 *   useReasons("record_cancel", { document: "purchaseOrder" })  -> only those for a PO; "default" ones when it has none
 *   find("Other")?.needsNote    -> true
 */
export default function useReasons(kind, { document, valueBy = "label" } = {}) {
  const query = useQuery({
    queryKey: ["reasons", "pick", kind],
    queryFn: async ({ signal }) => (await apiClient.get(`/inventory/reasons?kind=${encodeURIComponent(kind)}&pick=1`, { signal }))?.data ?? [],
    enabled: !!kind,
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  return useMemo(() => {
    const all = Array.isArray(query.data) ? query.data : [];
    // A document's own reasons (appliesTo names it), with those for every document; none of its own: the "default" ones
    const forDocument = (doc) => {
      if (!doc) return all;
      const own = all.filter((r) => r.appliesTo?.includes(doc));
      const everyOne = all.filter((r) => !r.appliesTo?.length);
      return own.length ? [...own, ...everyOne] : [...all.filter((r) => r.appliesTo?.includes("default")), ...everyOne];
    };
    // A reason that needs a note ("Other") last, as every form listed it (a stable sort: the master's order otherwise)
    const reasons = forDocument(document).map((r, i) => ({ r, i })).sort((a, b) => Number(!!a.r.needsNote) - Number(!!b.r.needsNote) || a.i - b.i).map(({ r }) => r);
    const options = reasons.map((r) => ({ ...r, value: valueBy === "code" ? r.code : r.label }));
    const key = (v) => String(v ?? "").trim().toLowerCase();
    const find = (value) => reasons.find((r) => key(r.label) === key(value) || key(r.code) === key(value)) || null;
    return { reasons, options, find, isLoading: query.isLoading };
  }, [query.data, query.isLoading, document, valueBy]);
}
