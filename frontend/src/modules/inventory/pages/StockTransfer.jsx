/**
 * Stock Transfers (#58): putaway from the receiving bin, bin-to-bin transfer, release from quarantine, scrap, our
 * blanks sent to a tooling vendor.
 */
import { useState } from "react";
import { Badge, Text } from "@chakra-ui/react";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS } from "../listConfigs";
import { usePermission } from "../../../hooks/usePermission";
import { StockTransferForm } from "../../../Admin/utils/lazyLoad.jsx";
import { StatusIndicator } from "../../../shared/doc";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";
import useInventoryEnums from "../hooks/useInventoryEnums";

const LIST = INVENTORY_LISTS.stockTransfer;
// Each purpose's colour; its words come from the server (inventory enums), never typed here
const PURPOSE_COLOR = { putaway: "blue", transfer: "gray", release_from_quarantine: "green", scrap: "red", send_to_vendor: "purple" };

export default function StockTransfer() {
  const { hasPermission } = usePermission();
  const { labelOf } = useInventoryEnums();
  const pill = (key) => <Badge colorScheme={PURPOSE_COLOR[key] || "gray"} fontSize="xs">{labelOf("transferPurposes", key)}</Badge>;
  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("stockTransfer", { onChange: () => setSelectedRows([]) });
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({});

  const columns = [
    { name: "Transfer No.", value: "transferNumber", render: (row) => row.transferNumber || "-" },
    { name: "Purpose", value: "purpose", render: (row) => pill(row.purpose) },
    { name: "From", render: (row) => <Text fontSize="sm">{row.fromLocationName || row.fromLocation?.fullName || "—"}</Text> },
    { name: "To", render: (row) => <Text fontSize="sm">{row.toLocationName || row.toLocation?.fullName || row.toVendor?.supplierName || (row.purpose === "scrap" ? "Scrap" : "—")}</Text> },
    { name: "Items", render: (row) => <>{row.items?.length || 0} {(row.items?.length || 0) === 1 ? "line" : "lines"}</> },
    { name: "Date", value: "transferDate", render: (row) => formatDate(row.transferDate) },
    { name: "Status", value: "transferStatus", render: (row) => <StatusIndicator docType="stockTransfer" doc={row} /> },
  ];

  return (
    <ListingLayout
      key={statusView.activeView || "all"}
      columns={columns}
      url={statusView.url}
      preFilters={statusView.preFilters}
      extraButtons={<StatusViewButtons {...statusView} />}
      updateurl="/inventory/stock-transfer/edit"
      createurl="/inventory/stock-transfer/create"
      deleteurl="/inventory/stock-transfers"
      deleteMessage="Delete this draft stock transfer?"
      selectedRows={selectedRows}
      setSelectedRows={setSelectedRows}
      query={query}
      searchFields={LIST.searchFields}
      setQuery={setQuery}
      filters={filters}
      setFilters={setFilters}
      createPermission={hasPermission("stockTransfer_create")}
      updatePermission={hasPermission("stockTransfer_update")}
      deletePermission={hasPermission("stockTransfer_delete")}
      viewPermission={true}
      ViewComponent={StockTransferForm}
      showStatus={false}
      compactActions={true}
      disableEditCondition={(row) => row.transferStatus !== "draft"}
      disableDeleteCondition={(row) => row.transferStatus !== "draft"}
      queryKey={LIST.queryKey}
      invalidateOnChange="stockTransfer"
      moduleName={LIST.moduleName}
      urlState
    />
  );
}
