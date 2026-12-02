import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import apiClient from "../../../api/client";

/**
 * The item master's own masters' active rows, for the item forms' boxes and the lists' filters (report 2026-12-01):
 *   (a paper's quality, mill and size values: ItemTemplates/useAttributeValues, Master › Item Attribute)
 *   useItemMasterOptions("hsn")               -> [{ hsnCode, description, gstRate }]   Master › GST HSN Code
 *   useItemMasterOptions("group", "paper")     -> [{ _id, itemGroupName, itemType, label, isGroup, hsnCode }]   Master › Item Group
 *   useItemMasterOptions("taxTemplates")       -> [{ _id, title, gstRate, gstTreatment }]   Master › Item Tax Template
 *   useItemMasterOptions("priceLists", "buying") -> [{ _id, priceListName, currency, selling, buying }]   Master › Price List
 * Read by anyone who picks items. `reload()` reads them again (after a quick add)
 */
export const ITEM_MASTER_PATHS = {
  hsn: "/inventory/hsn-codes/options",
  group: "/inventory/item-groups/options",
  // Master › Item Tax Template: [{ _id, title, gstRate, gstTreatment }]
  taxTemplates: "/inventory/item-tax-templates/options",
  // Master › Price List (the second argument: "selling" or "buying"): [{ _id, priceListName, currency, selling, buying }]
  priceLists: "/inventory/price-lists/options",
};

export const ITEM_MASTER_KEY = ["item-masters"];

export default function useItemMasterOptions(kind, itemType) {
  const queryClient = useQueryClient();
  const url = `${ITEM_MASTER_PATHS[kind]}${kind === "group" && itemType ? `?itemType=${encodeURIComponent(itemType)}` : ""}${kind === "priceLists" && itemType ? `?kind=${encodeURIComponent(itemType)}` : ""}`;
  const query = useQuery({
    queryKey: [...ITEM_MASTER_KEY, kind, itemType || ""],
    queryFn: async () => {
      const res = await apiClient.get(url);
      return Array.isArray(res?.data) ? res.data : [];
    },
    staleTime: 5 * 60 * 1000,
    meta: { silent: true },
    enabled: !!ITEM_MASTER_PATHS[kind],
  });
  const reload = useCallback(() => queryClient.invalidateQueries({ queryKey: [...ITEM_MASTER_KEY, kind] }), [queryClient, kind]);
  return { options: query.data || [], isLoading: query.isLoading, reload };
}
