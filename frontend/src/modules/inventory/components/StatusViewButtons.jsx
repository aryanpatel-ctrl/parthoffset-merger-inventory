/**
 * Status buttons of an inventory list (GRN, Quality Check, gate entry, purchase return, debit note, material issue,
 * stock transfer, stock adjustment), the same look and behaviour as the MR / RFQ / PO / Quotation Review lists: one
 * button per status right after the search bar with its count, the chosen one solid; clicking it again shows all.
 * The views are STATUS_VIEWS in ../listConfigs; the choice lives in the URL (?view=), so Back / reload keeps it.
 *
 *   const sv = useStatusView("grn", { onChange: () => setSelectedRows([]) });   // ../hooks/useStatusView
 *   <ListingLayout key={sv.activeView || "all"} url={sv.url} preFilters={sv.preFilters}
 *     extraButtons={<StatusViewButtons {...sv} />} … />
 */
import { Button, HStack } from "@chakra-ui/react";
import { statusViewCount } from "../listConfigs";

export default function StatusViewButtons({ views, label, activeView, changeView, counts }) {
  return (
    <HStack spacing={1.5} flexWrap="wrap" rowGap={1.5} minW={0} role="group" aria-label={label}>
      {views.map((view) => {
        const count = statusViewCount(view, counts);
        return (
          <Button
            key={view.key}
            size="xs"
            colorScheme="blue"
            variant={activeView === view.key ? "solid" : "outline"}
            aria-pressed={activeView === view.key}
            onClick={() => changeView(view.key)}
          >
            {view.label}
            {count !== undefined ? ` (${count})` : ""}
          </Button>
        );
      })}
    </HStack>
  );
}
