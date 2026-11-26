/**
 * Option lists and status vocabularies of the inventory module, from the server (GET /inventory/settings/enums):
 * item types, urgency levels, transport modes, payment terms, rejection reasons, adjustment reasons, return
 * dispositions, aging buckets and the statuses of every doctype, each as [{ value, label }].
 *
 * One source for what the server accepts: a screen never types these lists itself. Until the first answer
 * arrives the fixed lists in config/inventoryConstants.js stand in; what a master holds (reasons, units) is empty
 * until then (owner 2026-11-21: never a typed copy that the server may refuse).
 *
 *   const { enums, labelOf, options } = useInventoryEnums();
 *   labelOf("paymentTerms", po.paymentTerms)         -> "Net 30 days"
 *   labelOf("statuses.poLine", line.lineStatus)      -> "Partly received"
 *   options("itemTypes")                              -> [{ value, label }]
 */
import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { ITEM_TYPES, TRANSPORT_MODES, PAYMENT_TERMS, GST_RATES } from "../../../config/inventoryConstants";
import { setDefaultGst } from "../utils/gstEngine";
import { setItemTypeWords } from "../utils/materialRequisition";

const FALLBACK = {
  itemTypes: (ITEM_TYPES || []).map((t) => (typeof t === "string" ? { value: t, label: t } : t)),
  transportModes: TRANSPORT_MODES || [],
  paymentTerms: PAYMENT_TERMS || [],
  // Owner 2026-11-21: what a master holds is never typed here: empty until the server answers
  rejectionReasons: [],
  adjustmentReasons: [],
  agingBuckets: [],
  units: [],
  unitsByItemType: {},
  unitAliases: {},
  // GST % allowed on purchase documents (Inventory settings gst_rates); the server refuses any other rate
  gstRates: GST_RATES,
  statuses: {},
};

const getPath = (obj, path) => String(path).split(".").reduce((o, k) => (o ? o[k] : undefined), obj);

export const ENUMS_QUERY_KEY = ["inventory", "settings", "enums"];

export default function useInventoryEnums() {
  const query = useQuery({
    queryKey: ENUMS_QUERY_KEY,
    queryFn: async ({ signal }) => (await inventorySettingsService.getEnums({ signal }))?.data ?? null,
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    meta: { silent: true },
  });
  // GST rates come from the server as numbers ([0, 5, 18…]) and as { value, label } here: read both (2026-11-26: the
  // numbers made every GST option blank, so a PO line could only be 0% and a quote's 18% read "not allowed")
  const enums = useMemo(() => {
    const data = query.data || FALLBACK;
    const rates = Array.isArray(data.gstRates) ? data.gstRates.map((r) => (r !== null && typeof r === "object" ? r : { value: Number(r), label: `${Number(r)}%` })) : data.gstRates;
    return rates === data.gstRates ? data : { ...data, gstRates: rates };
  }, [query.data]);
  // The company's default GST % for a line with none (its setting): the calculator takes it at once
  if (query.data?.defaultGstPercent !== undefined) setDefaultGst(query.data.defaultGstPercent);
  // An item type's words for the helpers that are no component (the quote comparison's)
  if (query.data?.itemTypes) setItemTypeWords(query.data.itemTypes);
  const options = useCallback((path) => getPath(enums, path) || getPath(FALLBACK, path) || [], [enums]);
  const labelOf = useCallback((path, value) => {
    if (value === undefined || value === null || value === "") return "";
    const hit = (getPath(enums, path) || getPath(FALLBACK, path) || []).find((o) => o.value === value);
    return hit ? hit.label : String(value).replace(/_/g, " ");
  }, [enums]);
  // A unit as the stock keeps it ("kgs" -> "Kg"), with the aliases the server reads units by
  const unitOf = useCallback((value) => {
    const t = String(value || "").trim();
    return (enums.unitAliases || {})[t.toLowerCase()] || t;
  }, [enums]);
  // Unit options for an item type; the current value is kept in the list (normalised) so a select never shows blank
  const unitOptions = useCallback((itemType, current) => {
    const list = (enums.unitsByItemType || {})[itemType] || enums.units || FALLBACK.units;
    const now = unitOf(current);
    return now && !list.some((u) => u.value === now) ? [{ value: now, label: now }, ...list] : list;
  }, [enums, unitOf]);
  // GST % options; the current value is kept in the list so an older document never shows blank
  const gstOptions = useCallback((current) => {
    const list = enums.gstRates || FALLBACK.gstRates;
    const n = current === "" || current === null || current === undefined ? null : Number(current);
    return n !== null && Number.isFinite(n) && !list.some((r) => Number(r.value) === n) ? [...list, { value: n, label: `${n}% (not allowed)` }] : list;
  }, [enums]);
  return useMemo(() => ({ enums, options, labelOf, unitOf, unitOptions, gstOptions, isLoading: query.isLoading, fromServer: !!query.data }), [enums, options, labelOf, unitOf, unitOptions, gstOptions, query.isLoading, query.data]);
}
