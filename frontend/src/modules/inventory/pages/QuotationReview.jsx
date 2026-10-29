/**
 * Quotation Review list (Comparative Statements): the RFQs whose quotes a buyer sent for review. One button per
 * status after the search bar with its count (GET /quotation-review/counts), as on the other inventory lists; with
 * none chosen the list shows every review. A row opens the review's page, where the reviewer selects a supplier.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { INVENTORY_LISTS, csViewOf } from "../listConfigs";
import { qk, useStatsQuery } from "../../../api/query";
import { quotationReviewService } from "../../../api/services/inventoryModule.service";
import { StatusIndicator, formatDateTime } from "../../../shared/doc";
import { formatMoney } from "../utils/quoteCompare.js";
import { poLabelOf } from "../utils/docLifecycle";
import { CS_VIEWS } from "../utils/quotationReview.js";

const LIST = INVENTORY_LISTS.quotationReview;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName : u) || "";
const joinOr = (list, dash = "—") => (list.length ? list.join(", ") : dash);

export default function QuotationReview() {
  const navigate = useNavigate();
  const [selectedRows, setSelectedRows] = useState([]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);

  // The chosen status lives in the URL (?view=pending_review), so Back / reload keeps it
  const [listParams, setListParams] = useListSearchParams();
  const activeView = csViewOf(listParams);
  const changeView = (view) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    // The chosen button again: back to every review
    next.set("view", view === activeView ? "all" : view);
    next.delete("page");
    setListParams(next, { replace: true });
  };

  const { data: counts } = useStatsQuery(qk.inventory.quotationReview, quotationReviewService.getCounts, { key: LIST.stats.key });

  const columns = [
    {
      name: "CS no.",
      value: "csNumber",
      render: (row) => (
        <Text
          as="button"
          type="button"
          fontWeight="medium"
          color="fg.default"
          textDecoration="underline"
          textDecorationColor="border.strong"
          _hover={{ textDecorationColor: "currentColor" }}
          onClick={() => navigate(`/admin${LIST.path}/${row._id}`)}
        >
          {row.csNumber || "-"}
        </Text>
      ),
    },
    { name: "RFQ", value: ["vendorRFQ", "rfqNumber"], render: (row) => row.vendorRFQ?.rfqNumber || "—" },
    { name: "MR(s)", render: (row) => joinOr((row.materialRequisitions || []).map((m) => m?.requisitionNo).filter(Boolean)) },
    { name: "Sent by", render: (row) => nameOf(row.sentBy) || "—" },
    { name: "Sent on", value: "sentAt", render: (row) => (row.sentAt ? formatDateTime(row.sentAt) : "—") },
    { name: "Suppliers", value: "suppliersCount", render: (row) => (row.suppliersCount ?? "—") },
    { name: "Lowest total", value: "lowestTotal", render: (row) => (row.lowestTotal != null ? formatMoney(row.lowestTotal) : "—") },
    { name: "Selected supplier(s)", render: (row) => joinOr((row.selectedSuppliers || []).map((s) => (typeof s === "string" ? s : s?.supplierName || s?.name)).filter(Boolean)) },
    { name: "PO(s)", render: (row) => joinOr((row.purchaseOrders || []).map((p) => poLabelOf(p))) },
    {
      name: "Status",
      value: "status",
      render: (row) => (
        <HStack spacing={1}>
          <StatusIndicator docType="quotationReview" doc={row} />
          {row.version > 1 && <Text fontSize="xs" color="fg.subtle">v {row.version}</Text>}
        </HStack>
      ),
    },
  ];

  return (
    <Box display="flex" flexDirection="column" h="100%">
      <Box flex="1" minH={0}>
        <ListingLayout
          key={activeView || "all"}
          columns={columns}
          url={LIST.url(listParams)}
          extraButtons={(
            <HStack spacing={1.5} flexWrap="wrap" rowGap={1.5} minW={0} role="group" aria-label="Quotation review status">
              {CS_VIEWS.map((view) => (
                <Button
                  key={view.key}
                  size="xs"
                  colorScheme="blue"
                  variant={activeView === view.key ? "solid" : "outline"}
                  aria-pressed={activeView === view.key}
                  onClick={() => changeView(view.key)}
                >
                  {view.label}
                  {counts ? ` (${counts[view.key] || 0})` : ""}
                </Button>
              ))}
            </HStack>
          )}
          viewurl={LIST.path}
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          query={query}
          searchFields={LIST.searchFields}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={false}
          updatePermission={false}
          deletePermission={false}
          viewPermission={true}
          showStatus={false}
          compactActions={true}
          queryKey={LIST.queryKey}
          invalidateOnChange="quotationReview"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>
    </Box>
  );
}
