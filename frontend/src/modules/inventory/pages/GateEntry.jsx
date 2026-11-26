/**
 * Gate Entries (#29): deliveries recorded at the gate, before the GRN. Unordered ones (#34) are sent back or
 * linked to a PO first.
 */
import { useState } from "react";
import { Badge, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, supplierNameOf } from "../listConfigs";
import { usePermission } from "../../../hooks/usePermission";
import { GateEntryForm } from "../../../Admin/utils/lazyLoad.jsx";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";

const LIST = INVENTORY_LISTS.gateEntry;
export const GATE_STATUS = { open: ["blue", "At the gate"], received: ["green", "Received (GRN)"], returned: ["orange", "Sent back"], cancelled: ["gray", "Cancelled"] };

export default function GateEntry() {
  const { hasPermission } = usePermission();
  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("gateEntry", { onChange: () => setSelectedRows([]) });
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({});
  const columns = [
    { name: "Gate Entry", value: "gateEntryNumber", render: (row) => row.gateEntryNumber },
    { name: "In at", value: "gateInAt", render: (row) => (row.gateInAt ? new Date(row.gateInAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—") },
    { name: "Supplier", render: (row) => supplierNameOf(row) || "—" },
    { name: "PO", render: (row) => (row.unordered ? <Badge colorScheme="red" fontSize="xs">Unordered</Badge> : (
      <>{row.purchaseOrder?.poNumber || "—"}{row.stranded && <Badge ml={1} colorScheme="orange" fontSize="xs" title={row.stranded} data-testid="gate-stranded-row">Nothing left on PO</Badge>}</>
    )) },
    { name: "Vehicle / Challan", render: (row) => <Text fontSize="sm">{row.vehicleNumber || "—"} · {row.challanNumber || "—"}</Text> },
    { name: "GRN", render: (row) => row.grn?.grnNumber || "—" },
    { name: "Status", value: "entryStatus", render: (row) => { const [c, l] = GATE_STATUS[row.entryStatus] || ["gray", row.entryStatus]; return <Badge colorScheme={c} fontSize="xs">{l}</Badge>; } },
  ];
  return (
    <ListingLayout
      key={statusView.activeView || "all"}
      columns={columns}
      url={statusView.url}
      preFilters={statusView.preFilters}
      extraButtons={<StatusViewButtons {...statusView} />}
      updateurl="/inventory/gate-entry/edit"
      createurl="/inventory/gate-entry/create"
      selectedRows={selectedRows}
      setSelectedRows={setSelectedRows}
      query={query}
      searchFields={LIST.searchFields}
      setQuery={setQuery}
      filters={filters}
      setFilters={setFilters}
      createPermission={hasPermission("grn_create")}
      updatePermission={hasPermission("grn_update")}
      deletePermission={false}
      viewPermission={true}
      ViewComponent={GateEntryForm}
      showStatus={false}
      compactActions={true}
      disableEditCondition={(row) => row.entryStatus !== "open"}
      queryKey={LIST.queryKey}
      invalidateOnChange="gateEntry"
      moduleName={LIST.moduleName}
      urlState
    />
  );
}
