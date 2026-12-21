import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "submitted"] },
  draft: { label: "Draft", color: "#DD6B20", statuses: ["draft"] },
  submitted: { label: "Submitted", color: "#1BC5BD", statuses: ["submitted"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

const decided = (r) => [r.rework ? `${formatNumber(r.rework)} rework` : "", r.scrap ? `${formatNumber(r.scrap)} scrap` : "", r.waste ? `${formatNumber(r.waste)} waste` : ""].filter(Boolean).join(" · ") || "-";

/**
 * Rejection Notes (owner 2026-12-04: QC judges, a note decides): what was done with job work QC rejected. Made from the
 * Quality check's rejected pieces (Job Work QC, the order, the Operation Card), never here
 */
export default function RejectionNotes() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Rejection Notes | Parthoffset</title></Helmet>
      <ListingLayout
        url="/rejection-note"
        viewurl="/manufacturing/rejection-note"
        updateurl="/manufacturing/rejection-note/edit"
        searchFields={["number"]}
        preFilters={{ rjnStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Rejection Note", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`rjn-${r.number}`}>{r.number}</Text> },
          { name: "Date", value: "createdAt", sortValue: null, render: (r) => formatDate(r.createdAt) },
          { name: "Job Worker", value: "supplierName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.supplierName ?? "In house"}</Text> },
          { name: "Job", value: "jobNumber", sortValue: null, render: (r) => r.jobNumber },
          { name: "Process", value: "operation", sortValue: null, render: (r) => `${r.opcNumber} · ${r.operation}` },
          { name: "Rejected", value: "rejected", sortValue: null, render: (r) => `${formatNumber(r.rejected)} ${r.unit ?? ""}` },
          { name: "Decision", value: "decision", sortValue: null, render: (r) => decided(r) },
          { name: "Status", value: "rjnStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="rjn-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status !== "draft"}
        moduleName="rejectionNotes"
      />
    </>
  );
}
