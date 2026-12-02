import { useState } from "react";
import { Helmet } from "react-helmet";
import { useLocation } from "react-router-dom";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";

/** One tab per status (the tabs a Packing Slip needs, no status dropdown) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "submitted"] },
  draft: { label: "Draft", color: "#E53E3E", statuses: ["draft"] },
  submitted: { label: "Submitted", color: "#3182CE", statuses: ["submitted"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Packing Slips (ERPNext: Packing Slip, owner 2026-12-02): the packages each dispatch goes in. The search box, one tab
 * per status, the table, and each row's Actions: View and Edit (a draft's packages, quantities and weights, then
 * Submit). No Create here: a slip is made from a dispatch (Dispatch › a challan's Packing Slip…), as ERPNext's Delivery
 * Note › Create › Packing Slip
 */
export default function PackingSlips() {
  const { hasPermission } = usePermission();
  // Opened from a challan whose lines are all packed: its slips (the challan searched)
  const location = useLocation();
  const [query, setQuery] = useState(location.state?.search || "");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Packing Slips | Parthoffset</title></Helmet>
      <ListingLayout
        url="/packing-slip"
        viewurl="/dispatch/packing-slip"
        updateurl="/dispatch/packing-slip/edit"
        searchFields={["number"]}
        preFilters={{ slipStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Packing Slip", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`pac-${r.number}`}>{r.number}</Text> },
          { name: "Dispatch", value: "dispatchNo", sortValue: null, render: (r) => r.dispatchNo || "-" },
          { name: "Challan No", value: "challanNo", sortValue: null, render: (r) => r.challanNo || "-" },
          { name: "Customer", value: "clientName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.clientName || "-"}</Text> },
          { name: "Package No.", value: "fromCaseNo", sortValue: null, render: (r) => (r.toCaseNo > r.fromCaseNo ? `${r.fromCaseNo} to ${r.toCaseNo}` : String(r.fromCaseNo)) },
          { name: "Qty", value: "totalQty", sortValue: null, render: (r) => formatNumber(r.totalQty ?? 0) },
          { name: "Net Weight (Kg)", value: "netWeightPkg", sortValue: null, render: (r) => formatNumber(r.netWeightPkg ?? 0) },
          { name: "Gross Weight (Kg)", value: "grossWeightPkg", sortValue: null, render: (r) => formatNumber(r.grossWeightPkg ?? 0) },
          { name: "Slip Status", value: "slipStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="pac-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("dispatch_create")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status !== "draft"}
        moduleName="packingSlips"
      />
    </>
  );
}
