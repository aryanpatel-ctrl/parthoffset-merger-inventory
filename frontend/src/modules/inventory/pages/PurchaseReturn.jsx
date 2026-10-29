import { useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, supplierNameOf } from "../listConfigs";
import { StatusIndicator } from "../../../shared/doc";
import { docUrlOf } from "../utils/docLifecycle";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";

const serverUrl = import.meta.env.VITE_SERVER_URL;
// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.purchaseReturn;
const inr = (v) => `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const rejectedQty = (items) => {
  const units = {};
  (items || []).forEach((i) => { units[i.unit] = (units[i.unit] || 0) + (Number(i.returnQty) || 0); });
  return Object.entries(units).map(([u, q]) => `${q.toLocaleString("en-IN")} ${u}`).join(", ") || "-";
};

/**
 * Purchase returns: created automatically when a GRN with rejected quantity is completed.
 * Rows open the return's own page (/admin/inventory/purchase-return/:id), where the actions live (no separate Edit).
 */
export default function PurchaseReturn() {
  // Old links opened a popup with ?viewId=<id>: the return now has its own page
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");
  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("purchaseReturn", { onChange: () => setSelectedRows([]) });
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);

  const columns = [
    { name: "Return", value: "returnNumber", render: (row) => <Text fontSize="xs" fontWeight="600">{row.returnNumber || "-"}</Text> },
    { name: "Supplier", value: ["supplier", "supplierName"], render: (row) => supplierNameOf(row) || "-" },
    { name: "GRN", value: ["grn", "grnNumber"], render: (row) => row.grn?.grnNumber || "-" },
    { name: "PO", value: ["purchaseOrder", "poNumber"], render: (row) => row.purchaseOrder?.poNumber || "-" },
    { name: "Rejected", render: (row) => <Text fontSize="xs" color="red.600">{rejectedQty(row.items)}</Text> },
    { name: "Value", value: "totalAmount", render: (row) => <Text fontSize="xs" fontWeight="medium">{inr(row.totalAmount)}</Text> },
    {
      name: "Decision",
      render: (row) => {
        const d = row.decision;
        if (d?.type === "replacement") return <Text fontSize="xs">Replace by {formatDate(d.promisedDate)}</Text>;
        if (d?.type === "debit_note") return <Text fontSize="xs">Debit note</Text>;
        return <Text fontSize="xs" color="gray.400">-</Text>;
      },
    },
    { name: "Date", value: "returnDate", render: (row) => formatDate(row.returnDate || row.createdAt) },
    {
      name: "Status",
      value: "returnStatus",
      // The one status pill: label and colour from the status registry (same words as the document page)
      render: (row) => <StatusIndicator docType="purchaseReturn" doc={row} />,
    },
  ];

  if (viewId) return <Navigate to={docUrlOf("purchaseReturn", viewId)} replace />;

  return (
    <ListingLayout
      key={statusView.activeView || "all"}
      columns={columns}
      url={statusView.url}
      preFilters={statusView.preFilters}
      extraButtons={<StatusViewButtons {...statusView} />}
      // Rows open the return's own page (the actions live in its head)
      viewurl="/inventory/purchase-return"
      deleteurl={`${serverUrl}/inventory/purchase-return`}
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
      invalidateOnChange="purchaseReturn"
      moduleName={LIST.moduleName}
      urlState
    />
  );
}
