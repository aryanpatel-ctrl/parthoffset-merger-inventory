/**
 * Our blanks kept at tooling vendors (owner 2026-12-26): the kinds, and the vendors they are sent to. Read by Process
 * Approval › Stock at vendors, the Stock Transfer's "Send to vendor" and the PO's "Deliver to"
 */
import { useQuery } from "@tanstack/react-query";
import apiClient from "../api/client";

/** [kind, process, what our stock of it at the vendor is] */
export const VENDOR_STOCK_KINDS = [
  ["printing_plate", "Printing Plate", "Blank printing plates"],
  ["coating_plate", "Coating Plate", "Blank coating plates"],
  ["die_drawing", "Die Drawing", "Die boards"],
  ["foils", "Foils", "Foil block blanks"],
  ["emboss", "Emboss", "Emboss block blanks"],
];
export const vendorStockLabel = (kind) => VENDOR_STOCK_KINDS.find(([k]) => k === kind)?.[2] || "";

/** The tooling vendors: [{ _id, name }], with the one already on the document kept (it may be inactive since) */
export const useToolVendors = (current, enabled = true) => {
  const { data } = useQuery({
    queryKey: ["dropdown", "/vendor-stock", "vendors"],
    queryFn: async ({ signal }) => { const res = await apiClient.get("/vendor-stock", { signal }); return (res?.data?.data ?? res?.data)?.vendors ?? []; },
    enabled, staleTime: 60 * 1000,
  });
  const list = (data || []).map((v) => ({ _id: String(v._id ?? v.id), name: v.name }));
  const now = current && typeof current === "object" ? { _id: String(current._id), name: current.supplierName } : null;
  return now && !list.some((v) => v._id === now._id) ? [now, ...list] : list;
};
