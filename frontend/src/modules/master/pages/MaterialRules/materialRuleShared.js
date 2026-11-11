import { useCallback } from "react";
import apiClient from "../../../../api/client";
import { useRemoteSearch } from "../../../../hooks/useRemoteSearch";

export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export const shown = (v) => (v === null || v === undefined ? "" : String(v));
export const itemLabel = (i) => `${i.name}${i.code ? ` (${i.code})` : ""}`;
export const refusal = (err, words) => err.response?.data?.message || err.message || words;

/**
 * The searchable item list of Material Rules. Its `options?search=` route answers the items beside its other lists, which
 * useRemoteSearch can't read, so here it only keeps the matches and a saved rule's own item
 */
export const useItemPicker = (path) => {
  const { found, remember } = useRemoteSearch(`${path}/options`);
  const searchItems = useCallback(async (term) => {
    try {
      const res = await apiClient.get(`${path}/options?search=${encodeURIComponent(term)}`);
      remember(res.data.items);
      return res.data.items.map((i) => String(i._id));
    } catch {
      return undefined; // a failed search just shows no matches
    }
  }, [path, remember]);
  return { foundItems: found, searchItems, rememberItems: remember };
};
