/**
 * Option lists and status vocabularies of the inventory module, from the server (GET /inventory/settings/enums):
 * item types, urgency levels, transport modes, payment terms, rejection reasons, adjustment reasons, the return lists
 * (decisions, dispositions, return targets, QC results, issue / return / debit note types: Master › Reasons' words,
 * each with `active`), aging buckets and the statuses of every doctype, each as [{ value, label }].
 *
 * One source for what the server accepts: a screen never types these lists itself. Until the first answer
 * arrives only the item types of config/inventoryConstants.js stand in; what a master or the server holds (reasons,
 * payment terms, modes of transport, units, GST slabs) is empty until then (owner 2026-11-21: never a typed copy that
 * the server may refuse).
 *
 *   const { enums, labelOf, options } = useInventoryEnums();
 *   labelOf("paymentTerms", po.paymentTerms)         -> "Net 30 days"
 *   labelOf("statuses.poLine", line.lineStatus)      -> "Partly received"
 *   options("itemTypes")                              -> [{ value, label }]
 */
import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { ITEM_TYPES } from "../../../config/inventoryConstants";
import { setDefaultGst } from "../utils/gstEngine";
import { setItemTypeWords } from "../utils/materialRequisition";
import { registryOf } from "../../../shared/doc/statusRegistry";

const FALLBACK = {
  itemTypes: (ITEM_TYPES || []).map((t) => (typeof t === "string" ? { value: t, label: t } : t)),
  // Owner 2026-11-21: what a master holds is never typed here: empty until the server answers
  transportModes: [],
  paymentTerms: [],
  rejectionReasons: [],
  adjustmentReasons: [],
  agingBuckets: [],
  units: [],
  unitsByItemType: {},
  unitAliases: {},
  // GST % allowed on purchase documents: the server's slabs ({ value, label }); it refuses any other rate
  gstRates: [],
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
  const enums = query.data || FALLBACK;
  // The company's default GST % for a line with none (its setting): the calculator takes it at once
  if (query.data?.defaultGstPercent !== undefined) setDefaultGst(query.data.defaultGstPercent);
  // An item type's words for the helpers that are no component (the quote comparison's)
  if (query.data?.itemTypes) setItemTypeWords(query.data.itemTypes);
  const options = useCallback((path) => getPath(enums, path) || getPath(FALLBACK, path) || [], [enums]);
  // What a form offers: the list without the ones turned off in Master › Reasons (a document still shows their words)
  const offered = useCallback((path) => options(path).filter((o) => o.active !== false), [options]);
  const labelOf = useCallback((path, value) => {
    if (value === undefined || value === null || value === "") return "";
    // A document status reads as its pill does: the status registry's words win over the server's list
    const docType = /^statuses\.(.+)$/.exec(String(path))?.[1];
    const state = docType ? registryOf(docType)?.states?.[value] : null;
    if (state) return state.label;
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
  // GST % options; the current value is kept in the list so an older document never shows blank (called not allowed
  // only once the server's slabs are in)
  const loaded = !!query.data;
  const gstOptions = useCallback((current) => {
    const list = enums.gstRates || FALLBACK.gstRates;
    const n = current === "" || current === null || current === undefined ? null : Number(current);
    return n !== null && Number.isFinite(n) && !list.some((r) => Number(r.value) === n) ? [...list, { value: n, label: loaded ? `${n}% (not allowed)` : `${n}%` }] : list;
  }, [enums, loaded]);
  return useMemo(() => ({ enums, options, offered, labelOf, unitOf, unitOptions, gstOptions, isLoading: query.isLoading, fromServer: !!query.data }), [enums, options, offered, labelOf, unitOf, unitOptions, gstOptions, query.isLoading, query.data]);
}
