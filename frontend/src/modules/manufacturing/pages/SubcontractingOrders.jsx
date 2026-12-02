import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

/** One tab per status, ERPNext's words and colours (subcontracting_order_list.js) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "open", "partial_material_transferred", "material_transferred", "partially_received", "completed", "closed"] },
  draft: { label: "Draft", color: "#E53E3E", statuses: ["draft"] },
  open: { label: "Open", color: "#DD6B20", statuses: ["open"] },
  transferred: { label: "Material Transferred", color: "#3182CE", statuses: ["partial_material_transferred", "material_transferred"] },
  partially_received: { label: "Partially Received", color: "#D69E2E", statuses: ["partially_received"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed", "closed"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};
const WORDS = { partial_material_transferred: "Partial Material Transferred", material_transferred: "Material Transferred", partially_received: "Partially Received" };

/**
 * Subcontracting Orders (ERPNext's, owner 2026-12-02, no BOM): each outside step's order to its job worker, the service
 * at its rate. The search box, one tab per status, the table; View and Edit. Made from the outside step's Operation Card
 * (Create Subcontracting Order), as ERPNext's from the Job Card
 */
export default function SubcontractingOrders() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Subcontracting Orders | Parthoffset</title></Helmet>
      <ListingLayout
        url="/subcontracting-order"
        viewurl="/manufacturing/subcontracting-order"
        updateurl="/manufacturing/subcontracting-order/edit"
        searchFields={["number"]}
        preFilters={{ scoStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Subcontracting Order", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`sco-${r.number}`}>{r.number}</Text> },
          { name: "Job Worker", value: "supplierName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.supplierName}</Text> },
          { name: "Work Order", value: "jobNumber", sortValue: null, render: (r) => r.jobNumber },
          { name: "Service", value: "service", sortValue: null, render: (r) => r.service },
          { name: "Qty", value: "qty", sortValue: null, render: (r) => `${formatNumber(r.qty)} ${r.uom}` },
          { name: "Amount", value: "amount", sortValue: null, render: (r) => formatMoney(r.amount) },
          { name: "Required By", value: "scheduleDate", sortValue: null, render: (r) => formatDate(r.scheduleDate) },
          { name: "% Received", value: "perReceived", sortValue: null, render: (r) => `${formatNumber(r.perReceived)}%` },
          { name: "Order Status", value: "scoStatus", sortValue: null, render: (r) => <StatusBadge tabs={{ ...TABS, [r.status]: { label: WORDS[r.status] ?? r.statusLabel, color: TABS[r.status]?.color ?? "#3182CE" } }} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="sco-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled"}
        moduleName="subcontractingOrders"
      />
    </>
  );
}
