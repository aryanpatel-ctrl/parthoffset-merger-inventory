import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** One tab per status (owner 2026-11-17: the tabs a Job Work Challan needs, no status dropdown), in the order of the work */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "sent", "partly_received", "received"] },
  // Owner 2026-11-26: a challan is a draft until its Submit sends it
  draft: { label: "Draft", color: "#718096", statuses: ["draft"] },
  sent: { label: "At job worker", color: "#3182CE", statuses: ["sent"] },
  partly_received: { label: "Partly received", color: "#805AD5", statuses: ["partly_received"] },
  received: { label: "Received", color: "#1BC5BD", statuses: ["received"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Job Work Challans (backend/docs/manufacturing-erp-flow.md section 5; owner 2026-11-17: as Work Orders, the Job Sheet
 * Preparation list): what went to job workers for an outside step and what came back, overdue first (section 143's year).
 * The search box, one tab per status, the table, and each row's Actions: View (the challan, read only) and Edit (the
 * challan with its next step on top: Record inward). Edit is greyed out once it is cancelled. No Create here: a challan is
 * made from an outside step's Operation Card (Create ▾ Job Work Challan). Its value is the GST taxable value (ITC-04)
 */
export default function JobWorkChallans() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Job Work Challans | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}/job-work`}
        viewurl="/manufacturing/job-work"
        updateurl="/manufacturing/job-work/edit"
        searchFields={["number"]}
        preFilters={{ challanStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Challan No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`jwc-${r.number}`}>{r.number}</Text> },
          { name: "Job Card No", value: "jobNumber", render: (r) => r.jobNumber || "-" },
          { name: "Step", value: "operation", sortValue: null, render: (r) => r.operation || "-" },
          { name: "Job Worker", value: "supplierName", render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.supplierName || "-"}</Text> },
          { name: "Date", value: "challanDate", render: (r) => (r.challanDate ? formatDate(r.challanDate) : "-") },
          { name: "Due Back", value: "dueBack", render: (r) => <Text as="span" whiteSpace="nowrap" color={r.overdue ? "indicator.red.fg" : undefined}>{`${r.dueBack ? formatDate(r.dueBack) : "-"}${r.overdue ? " (overdue)" : ""}`}</Text> },
          { name: "Still There", value: "outstanding", render: (r) => formatNumber(r.outstanding ?? 0) },
          // The goods' taxable value on the challan (GST ITC-04), kept on purpose (owner 2026-11-17)
          { name: "Value", value: "value", render: (r) => formatMoney(r.value ?? 0) },
          { name: "Challan Status", value: "challanStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="jwc-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled"}
        moduleName="jobWorkChallans"
      />
    </>
  );
}
