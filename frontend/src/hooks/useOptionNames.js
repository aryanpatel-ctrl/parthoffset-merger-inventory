import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import apiClient from "../api/client";

/** A master list's rows ({ data: { data: [...], pagination } }, or a plain list) */
const rowsOf = (res) => (Array.isArray(res?.data) ? res.data : Array.isArray(res?.data?.data) ? res.data.data : []);

/**
 * A Process Options kind's active names (owner 2026-11-21: box styles, NVZ areas … from Master › Process Options, never
 * a list typed in a screen), with the one(s) a document already has kept in the list (made inactive since or not):
 *
 *   const boxStyles = useOptionNames("/box-style", product.boxStyle);   -> ["Auto Lock Bottom", "Crash Lock Bottom", …]
 */
export default function useOptionNames(path, keep = []) {
  const query = useQuery({
    queryKey: ["process-option-names", path],
    queryFn: async ({ signal }) => rowsOf(await apiClient.get(`${path}?status=all&limit=500`, { signal })),
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  const kept = (Array.isArray(keep) ? keep : [keep]).filter(Boolean);
  const keptKey = kept.join("\u0001");
  return useMemo(() => {
    const active = (query.data || []).filter((o) => o?.name && Number(o.status ?? 1) === 1).map((o) => o.name);
    const extra = keptKey ? keptKey.split("\u0001").filter((k) => !active.some((a) => a.toLowerCase() === k.toLowerCase())) : [];
    return [...active, ...extra];
  }, [query.data, keptKey]);
}
