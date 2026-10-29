import { useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { Text, Progress, Box } from "@chakra-ui/react";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, supplierNameOf } from "../listConfigs";
import { docUrlOf, isDraftDoc } from "../utils/docLifecycle";
import { StatusIndicator } from "../../../shared/doc";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";

const serverUrl = import.meta.env.VITE_SERVER_URL;
// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.debitNote;

// Recovery Progress
const RecoveryProgress = ({ settled, total }) => {
  const percent = total > 0 ? Math.round((settled / total) * 100) : 0;
  const colorScheme = percent === 100 ? "green" : percent > 0 ? "orange" : "gray";

  return (
    <Box w="80px">
      <Progress value={percent} size="sm" colorScheme={colorScheme} borderRadius="md" />
      <Text fontSize="xs" textAlign="center" mt={1}>
        {percent}%
      </Text>
    </Box>
  );
};

export default function DebitNote() {
  const { hasPermission } = usePermission();
  // Old links opened a popup with ?viewId=<id>: the debit note now has its own page
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");

  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("debitNote", { onChange: () => setSelectedRows([]) });
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Column definitions
  const columns = [
    {
      name: "Debit Note #",
      value: "debitNoteNumber",
      render: (row) => row.debitNoteNumber || "-",
    },
    {
      name: "Purchase Return",
      value: ["purchaseReturn", "returnNumber"],
      render: (row) => row.purchaseReturn?.returnNumber || "-",
    },
    {
      name: "Supplier",
      value: ["supplier", "supplierName"],
      render: (row) => supplierNameOf(row) || "-",
    },
    {
      name: "Date",
      value: "debitNoteDate",
      render: (row) => formatDate(row.debitNoteDate),
    },
    {
      name: "Total Amount",
      value: "totalAmount",
      render: (row) => (
        <Text fontSize="xs" fontWeight="medium">
          ₹{(row.totalAmount || 0).toLocaleString()}
        </Text>
      ),
    },
    {
      name: "Settled",
      value: "settledAmount",
      render: (row) => (
        <Text fontSize="xs" color="green.500">
          ₹{(row.settledAmount || 0).toLocaleString()}
        </Text>
      ),
    },
    {
      name: "Recovery",
      render: (row) => (
        <RecoveryProgress settled={row.settledAmount || 0} total={row.totalAmount || 0} />
      ),
    },
    {
      name: "Status",
      value: "debitNoteStatus",
      // The one status pill: label and colour from the status registry (same words as the document page)
      render: (row) => <StatusIndicator docType="debitNote" doc={row} />,
    },
  ];

  if (viewId) return <Navigate to={docUrlOf("debitNote", viewId)} replace />;

  return (
    <>
      <ListingLayout
        key={statusView.activeView || "all"}
        columns={columns}
        url={statusView.url}
        preFilters={statusView.preFilters}
        extraButtons={<StatusViewButtons {...statusView} />}
        deleteurl={`${serverUrl}/inventory/debit-note`}
        deleteMessage="Are you sure you want to delete this Debit Note?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        query={query}
        searchFields={LIST.searchFields}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        // Debit notes are raised from a purchase return (supplier's decision), never by hand
        createPermission={false}
        // No Edit icon: the remarks are edited on the debit note page ("Edit remarks…")
        updatePermission={false}
        deletePermission={hasPermission("debitNote_update")}
        viewPermission={true}
        // Rows open the document page (/admin/inventory/debit-note/:id)
        viewurl="/inventory/debit-note"
        showStatus={false}
        compactActions={true}
        // Drafts only, and never one raised from a purchase return (the backend refuses it: cancel instead)
        disableDeleteCondition={(row) => !isDraftDoc(row, "debitNote") || row.debitNoteStatus !== "draft" || !!row.purchaseReturn}
        queryKey={LIST.queryKey}
        invalidateOnChange="debitNote"
        moduleName={LIST.moduleName}
        urlState
      />
    </>
  );
}
