import { useQuery } from "@tanstack/react-query";
import apiClient from "../../../../api/client";
import { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";

/**
 * The values of a paper's built-in Item Attribute (Master › Item Attribute: field quality, mill or size), for the paper
 * and template forms' boxes: [{ _id, attributeValue, abbr }]. Read by anyone who picks items
 */
export default function useAttributeValues(field) {
  const query = useQuery({
    queryKey: [...ITEM_MASTER_KEY, "attribute-values", field],
    queryFn: async () => {
      const res = await apiClient.get(`/inventory/item-attributes/options?field=${encodeURIComponent(field)}`);
      return Array.isArray(res?.data) ? res.data : [];
    },
    staleTime: 5 * 60 * 1000,
    meta: { silent: true },
  });
  return query.data || [];
}
