import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TABS = {
  in_transit: { label: "In Transit", color: "#DD6B20", statuses: ["in_transit"] },
  received: { label: "Received", color: "#1BC5BD", statuses: ["received"] },
  all: { label: "All", color: "#275B9B", statuses: ["in_transit", "received"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * WIP Transfers (owner 2026-12-14, the final flow): a step's QC-accepted output sent to the next step (In Transit) and
 * taken in there (Received). Made on the Operation Card (Transfer to next step), never here
 */
export default function WipTransfers() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("in_transit");
  return (
    <>
      <Helmet><title>WIP Transfers | Parthoffset</title></Helmet>
      <ListingLayout
        url="/wip-transfers"
        viewurl="/manufacturing/wip-transfers"
        updateurl="/manufacturing/wip-transfers/edit"
        searchFields={["number"]}
        preFilters={{ wtrStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "WIP Transfer", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`wtr-${r.number}`}>{r.number}</Text> },
          { name: "Date", value: "createdAt", sortValue: null, render: (r) => formatDate(r.createdAt) },
          { name: "Job", value: "job", sortValue: null, render: (r) => r.job?.number },
          { name: "From", value: "from", sortValue: null, render: (r) => (r.from ? `${r.from.number} · ${r.from.label}` : "-") },
          { name: "To", value: "to", sortValue: null, render: (r) => (r.to ? `${r.to.number} · ${r.to.label}` : "-") },
          { name: "Quantity", value: "quantity", sortValue: null, render: (r) => `${formatNumber(r.quantity)} ${r.unit ?? ""}` },
          { name: "Transfer Status", value: "wtrStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="wtr-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status !== "in_transit"}
        moduleName="wipTransfers"
      />
    </>
  );
}
