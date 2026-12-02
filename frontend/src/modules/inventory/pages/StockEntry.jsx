import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";

/** ERPNext's Stock Entry statuses, with the approval our factory adds between Draft and Submitted */
export const STOCK_ENTRY_STATUS = {
  draft: { label: "Draft", color: "#E53E3E" },
  pending_approval: { label: "Pending Approval", color: "#DD6B20" },
  approved: { label: "Approved", color: "#3182CE" },
  rejected: { label: "Rejected", color: "#718096" },
  submitted: { label: "Submitted", color: "#38A169" },
  cancelled: { label: "Cancelled", color: "#4A5568" },
};
const TABS = {
  all: { label: "All", color: "#275B9B" },
  ...STOCK_ENTRY_STATUS,
};
const money = (v) => (v === null || v === undefined ? "-" : Number(v).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }));

/**
 * Stock Entry list (ERPNext: Stock Entry): Material Receipt, Material Issue and Repack entries, newest posting date
 * first, with a tab per status. A row opens its page; New opens an empty one. Rights: stockEntry_read, stockEntry_create
 */
export default function StockEntry() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Stock Entry | Parthoffset</title></Helmet>
      <ListingLayout
        key={tab}
        url={`/inventory/stock-entries?docStatus=${tab}`}
        searchFields={["number"]}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "ID", value: "number", render: (r) => <Text as="span" fontWeight="semibold">{r.number}</Text> },
          { name: "Stock Entry Type", value: "stockEntryTypeName", render: (r) => r.stockEntryTypeName },
          { name: "Purpose", value: "purposeLabel", render: (r) => r.purposeLabel },
          { name: "Posting Date", value: "postingDate", render: (r) => formatDate(r.postingDate) },
          { name: "Plant", value: "plantName", render: (r) => r.plantName },
          { name: "Items", value: "items", render: (r) => r.items },
          { name: "Total Outgoing Value", value: "totalOutgoingValue", render: (r) => money(r.totalOutgoingValue) },
          { name: "Total Incoming Value", value: "totalIncomingValue", render: (r) => money(r.totalIncomingValue) },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={STOCK_ENTRY_STATUS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="stock-entry-tabs" />}
        createPermission={hasPermission("stockEntry_create")}
        createurl="/inventory/stock-entry/new"
        updatePermission={false}
        deletePermission={false}
        viewPermission
        viewurl="/inventory/stock-entry"
        showStatus={false}
        compactActions
        moduleName="stock-entry"
      />
    </>
  );
}
