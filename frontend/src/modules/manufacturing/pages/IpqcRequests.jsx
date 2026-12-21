import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Link, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TABS = {
  pending: { label: "Pending", color: "#DD6B20", statuses: ["pending"] },
  inspected: { label: "Inspected", color: "#1BC5BD", statuses: ["inspected"] },
  all: { label: "All", color: "#275B9B", statuses: ["pending", "inspected"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
// The card's own page (QC's people may not enter production: no edit page for them)
const opcLink = (r) => `/admin/manufacturing/operation-cards/${idOf(r.opc)}`;

/**
 * IPQC Requests (owner 2026-12-14, the final flow): each production entry's output waiting for its in-process check.
 * Raised by Complete on the Operation Card, never here; a pending one opens its card with the check on that request
 */
export default function IpqcRequests() {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("pending");
  return (
    <>
      <Helmet><title>IPQC Requests | Parthoffset</title></Helmet>
      <ListingLayout
        url="/process-quality-checks/requests"
        searchFields={["number"]}
        preFilters={{ ipqcStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          {
            name: "IPQC Request", value: "number", render: (r) => (
              <Link as={RouterLink} to={r.status === "pending" ? `${opcLink(r)}?qc=${idOf(r)}` : opcLink(r)} fontWeight="semibold" color="fg.link" data-testid={`ipqc-${r.number}`}>{r.number}</Link>
            ),
          },
          { name: "Date", value: "createdAt", sortValue: null, render: (r) => formatDate(r.createdAt) },
          { name: "Job", value: "job", sortValue: null, render: (r) => r.job?.number },
          { name: "Process", value: "opc", sortValue: null, render: (r) => `${r.opc?.number} · ${r.opc?.operation}${r.opc?.side ? ` (${r.opc.side})` : ""}` },
          { name: "Entry", value: "rowNo", sortValue: null, render: (r) => `#${r.rowNo}` },
          { name: "Quantity", value: "quantity", sortValue: null, render: (r) => `${formatNumber(r.quantity)} ${r.unit ?? ""}` },
          { name: "Check", value: "check", sortValue: null, render: (r) => (r.check ? <Link as={RouterLink} to={`/admin/manufacturing/in-process-checks/${idOf(r.check)}`} color="fg.link">{r.check.number}</Link> : <Text as="span" color="fg.subtle">-</Text>) },
          { name: "Request Status", value: "ipqcStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="ipqc-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        actionsShow={false}
        moduleName="ipqcRequests"
      />
    </>
  );
}
