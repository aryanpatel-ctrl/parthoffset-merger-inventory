import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Text } from "@chakra-ui/react";

import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, supplierNameOf } from "../listConfigs";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { StatusIndicator, plural } from "../../../shared/doc";

// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.qualityCheck;
const QC_BASE = "/admin/inventory/quality-check";

/**
 * Quality Check: every GRN the store sent for inspection, in one place. A row opens the GRN's QC page
 * (/inventory/quality-check/:id), where the inspector enters accepted / rejected per line, and the GRN is then
 * posted to stock. The GRN page itself only records the receipt (draft) and sends it here.
 */
export default function QualityCheck() {
  const navigate = useNavigate();
  const [selectedRows, setSelectedRows] = useState([]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  // Status buttons after the search bar (?view=; a bare URL opens Pending QC, the chosen one again shows all)
  const statusView = useStatusView("qualityCheck", { onChange: () => setSelectedRows([]) });

  const columns = [
    {
      name: "GRN number",
      value: "grnNumber",
      render: (row) => (
        <Text
          as="button"
          type="button"
          fontWeight="normal"
          color="fg.default"
          textDecoration="underline"
          textDecorationColor="border.strong"
          _hover={{ textDecorationColor: "currentColor" }}
          onClick={() => navigate(`${QC_BASE}/${row._id}`)}
        >
          {row.grnNumber || "-"}
        </Text>
      ),
    },
    { name: "Supplier", value: ["supplier", "supplierName"], render: (row) => supplierNameOf(row) || "-" },
    { name: "PO", value: ["purchaseOrder", "poNumber"], render: (row) => row.purchaseOrder?.poNumber || "-" },
    { name: "Received on", value: "receiptDate", render: (row) => formatDate(row.receiptDate) },
    { name: "Items", render: (row) => plural(row.items?.length || 0, "item") },
    // A receipt marked "no QC needed" is skipped here instead of inspected
    { name: "Inspection", render: (row) => (row.qualityCheckRequired === false ? "Not required" : "Required") },
    { name: "Status", value: "grnStatus", render: (row) => <StatusIndicator docType="grn" doc={row} /> },
  ];

  return (
    <Box display="flex" flexDirection="column" h="100%">
      <Box flex="1" minH={0}>
        <ListingLayout
          key={statusView.activeView || "all"}
          columns={columns}
          url={statusView.url}
          preFilters={statusView.preFilters}
          extraButtons={<StatusViewButtons {...statusView} />}
          // Rows open the GRN's QC page
          viewurl="/inventory/quality-check"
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
          invalidateOnChange="grn"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>
    </Box>
  );
}
