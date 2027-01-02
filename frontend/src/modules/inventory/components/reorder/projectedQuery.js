/**
 * Projected stock helpers (no components): the rows of a breakdown, the debounced query of one item and the query
 * parameters of an MR line. The components are in ProjectedStock.jsx.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { qk } from "../../../../api/query";
import { reorderService } from "../../../../api/services/inventoryModule.service";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");

/** A document's name in a breakdown: an approved MR's shortfall is "MR-0012 (approved, to buy)" */
export const docLabel = (d) => (d?.kind === "to_buy" ? `${d.number} (approved, to buy)` : d?.number || "");

/** The rows of a breakdown: [label, value, documents, note] */
export const breakdownRows = (p) => [
  ["On hand (usable)", p.onHand, [], "quarantine, scrap, at a supplier, in transit and expired lots left out"],
  ["Held for MRs", p.heldForMrs, p.docs?.held, "part of on hand; counted again under wanted"],
  ["Free now", p.freeNow, [], "on hand − held"],
  ["On order (POs)", p.onOrder, p.docs?.onOrder, "still to arrive, drafts included"],
  ...(p.late > 0 ? [["Late POs", p.late, p.docs?.late, "past their delivery date: not counted as coming"]] : []),
  ["In RFQ", p.inRfq, p.docs?.inRfq, "asked, not on a PO yet"],
  ["Requested (MRs to buy)", p.requested, p.docs?.requested, "advance MRs and approved MRs' shortfall still to buy, not in an RFQ / PO yet"],
  ["Wanted by approved MRs", p.wantedByApproved, p.docs?.wanted, "still to issue"],
  ["Waiting approval", p.waitingApproval, p.docs?.waiting, "shown only, not subtracted"],
];

/** The value after `delay` ms without a change (a quantity typed digit by digit asks once) */
const useDebounced = (value, delay = 400) => {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return out;
};

/** The projected-stock query of one item (params: { itemType, item | itemName, unit, excludeMrId }), debounced */
export const useProjectedStock = (params, { enabled = true } = {}) => {
  const key = JSON.stringify(params || {});
  const debounced = useDebounced(key);
  const ready = enabled && !!params && key === debounced;
  const parsed = JSON.parse(debounced);
  return useQuery({
    queryKey: qk.inventory.reorder.extra("projected", parsed),
    queryFn: async ({ signal }) => (await reorderService.getProjected(parsed, { signal }))?.data ?? null,
    enabled: ready && !!parsed.itemType && !!(parsed.item || parsed.itemName),
    staleTime: 30 * 1000,
    meta: { silent: true },
    retry: false,
  });
};

/** The query parameters of an MR line (its master, else its name) */
export const projectedParamsOf = (line, excludeMrId) => {
  if (!line?.itemType) return null;
  const ref = idOf(line.item);
  const name = String(line.itemName || line.paperType || "").trim();
  if (!OBJECT_ID.test(ref) && !name) return null;
  return {
    itemType: line.itemType,
    ...(OBJECT_ID.test(ref) ? { item: ref } : { itemName: name }),
    ...(line.unit ? { unit: line.unit } : {}),
    ...(excludeMrId ? { excludeMrId: String(excludeMrId) } : {}),
  };
};

