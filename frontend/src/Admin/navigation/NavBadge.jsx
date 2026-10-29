/**
 * A count next to a sidebar link (inventoryMenu.js `badge`): how many things wait on that page.
 *   lowStock  items whose projected stock is at or below their reorder level (GET /inventory/reorder/count;
 *             refreshed with the reorder levels, stock, MRs, RFQs and POs: api/query/invalidation.js)
 * Nothing is shown at 0 or while loading; a failed count shows nothing either (the page itself says more).
 */
import { Badge } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { qk } from "../../api/query/keys";
import { reorderService } from "../../api/services/inventoryModule.service";

const COUNTS = {
  lowStock: {
    queryKey: qk.inventory.reorder.extra("count"),
    queryFn: async ({ signal }) => (await reorderService.getCount({ signal }))?.data ?? null,
    pick: (data) => Number(data?.total) || 0,
    label: (n) => `${n} item${n === 1 ? "" : "s"} at or below the reorder level`,
  },
};

export default function NavBadge({ kind, iconOnly = false }) {
  const config = COUNTS[kind];
  const { data } = useQuery({
    queryKey: config?.queryKey || ["nav-badge", kind],
    queryFn: config?.queryFn || (async () => null),
    enabled: !!config,
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    meta: { silent: true },
  });
  const n = config ? config.pick(data) : 0;
  if (!n) return null;
  return (
    <Badge
      colorScheme="red"
      variant="solid"
      borderRadius="full"
      fontSize="10px"
      px={1.5}
      ml={iconOnly ? 0 : "auto"}
      mr={iconOnly ? 0 : 2}
      position={iconOnly ? "absolute" : undefined}
      top={iconOnly ? "2px" : undefined}
      right={iconOnly ? "6px" : undefined}
      aria-label={config.label(n)}
      title={config.label(n)}
      data-testid={`nav-badge-${kind}`}
    >
      {n > 99 ? "99+" : n}
    </Badge>
  );
}
