import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "submitted", "settled"] },
  draft: { label: "Draft", color: "#DD6B20", statuses: ["draft"] },
  submitted: { label: "Submitted", color: "#3182CE", statuses: ["submitted"] },
  settled: { label: "Settled", color: "#1BC5BD", statuses: ["settled"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Loss Claims (owner 2026-12-13, the workflow PDF's vendor balance): what a job worker lost (a Subcontracting Receipt's
 * Short), claimed and settled as recovered, replaced or waived. Made from the receipt, never here
 */
export default function LossClaims() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Loss Claims | Parthoffset</title></Helmet>
      <ListingLayout
        url="/loss-claim"
        viewurl="/manufacturing/loss-claim"
        updateurl="/manufacturing/loss-claim/edit"
        searchFields={["number"]}
        preFilters={{ lclStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Loss Claim", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`lcl-${r.number}`}>{r.number}</Text> },
          { name: "Date", value: "createdAt", sortValue: null, render: (r) => formatDate(r.createdAt) },
          { name: "Job Worker", value: "supplierName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.supplierName}</Text> },
          { name: "Job", value: "jobNumber", sortValue: null, render: (r) => r.jobNumber },
          { name: "Receipt", value: "receiptNumber", sortValue: null, render: (r) => r.receiptNumber },
          { name: "Lost", value: "quantity", sortValue: null, render: (r) => `${formatNumber(r.quantity)} ${r.unit ?? ""}` },
          { name: "How it ended", value: "outcome", sortValue: null, render: (r) => r.outcomeLabel ?? "-" },
          { name: "Status", value: "lclStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="lcl-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => !["draft", "submitted"].includes(r.status)}
        moduleName="lossClaims"
      />
    </>
  );
}
