/**
 * Quotation Review list (Comparative Statements): the RFQs whose quotes a buyer sent for review. One button per
 * status after the search bar with its count (GET /quotation-review/counts), as on the other inventory lists; with
 * none chosen the list shows every review. A row opens the review's page, where the reviewer selects a supplier.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Button, HStack, Text, Tooltip } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { FiXCircle } from "react-icons/fi";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import ReasonDialog from "../../../shared/doc/ReasonDialog";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { INVENTORY_LISTS, csViewOf } from "../listConfigs";
import { qk, useStatsQuery, invalidateRelated, getErrorMessage } from "../../../api/query";
import { quotationReviewService } from "../../../api/services/inventoryModule.service";
import { StatusIndicator, formatDateTime } from "../../../shared/doc";
import { formatMoney } from "../utils/quoteCompare.js";
import { poLabelOf } from "../utils/docLifecycle";
import { CS_VIEWS } from "../utils/quotationReview.js";

const LIST = INVENTORY_LISTS.quotationReview;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName : u) || "";
const joinOr = (list, dash = "—") => (list.length ? list.join(", ") : dash);
// A review that can still be cancelled (no PO made from it yet)
const CANCELLABLE = ["pending_review", "selected", "returned"];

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

  // Cancel… from the Actions column (owner 2026-11-16: not a button on the review's page); the server refuses what
  // this user may not cancel (no right, their own review) and says why
  const { hasPermission } = usePermission();
  const mayCancel = hasPermission("quotationReview_approve");
  const queryClient = useQueryClient();
  const { showSuccess } = useCustomToast();
  const [cancelling, setCancelling] = useState(null);
  const cancelReview = async (reason) => {
    try {
      await quotationReviewService.cancel(cancelling._id, { reason });
    } catch (error) {
      throw new Error(getErrorMessage(error, "Could not cancel the review"));
    }
    showSuccess("Cancelled", `${cancelling.csNumber} was cancelled`);
    setCancelling(null);
    invalidateRelated(queryClient, "quotationReview");
  };
  const renderExtraActions = (row) => (mayCancel && CANCELLABLE.includes(row.status) ? (
    <Tooltip label="Cancel review" placement="top">
      <span>
        <CustomIconButton designType={1} size="xs" icon={<FiXCircle color="#cc2929" />} aria-label={`Cancel ${row.csNumber || "review"}`} onClick={() => setCancelling(row)} />
      </span>
    </Tooltip>
  ) : null);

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
          renderExtraActions={renderExtraActions}
          queryKey={LIST.queryKey}
          invalidateOnChange="quotationReview"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>
      {cancelling && (
        <ReasonDialog
          isOpen
          title={`Cancel ${cancelling.csNumber || "this review"}?`}
          prompt="The review ends here and nothing is selected. The RFQ opens again for the buyer. The reason is kept in the activity."
          placeholder="Why (e.g. the requirement was dropped)"
          confirmLabel="Cancel review"
          closeLabel="Keep"
          colorScheme="red"
          minLength={5}
          onConfirm={cancelReview}
          onClose={() => setCancelling(null)}
        />
      )}
    </Box>
  );
}
