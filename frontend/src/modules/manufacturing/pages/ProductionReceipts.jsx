import { useState } from "react";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

const DRAFT = { receiptStatus: { $in: ["draft"] } };
/** The drafts waiting to be submitted (the Draft tab's count) */
const useDraftCount = () => useQuery({
  queryKey: ["receipts-draft-count"],
  queryFn: async () => (await apiClient.get(`/production-jobs/receipts?page=1&limit=1&filter=${encodeURIComponent(JSON.stringify({ $and: [DRAFT] }))}`))?.data?.pagination?.total ?? 0,
});

/**
 * 5 Production Receipts (ERPNext: the Manufacture Stock Entries). Owner 2026-12-02: once every process of a Work Order is
 * complete, its page's Send to Production Receipt makes the receipt as a Draft (nothing by itself): nothing moves until it
 * is opened, checked and Submitted (ERPNext: Finish makes a draft entry, Submit posts it). One list as every other: the search box, one tab per
 * status (Draft first in All), the table; View and Edit (a draft: its pieces and Submit; a submitted one: its Quality
 * Check and Cancel, greyed out once cancelled or inspected)
 */
export default function ProductionReceipts() {
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("jobcardgenerate_update");
  const drafts = useDraftCount();
  const TABS = {
    all: { label: "All", color: "#275B9B", statuses: ["draft", "posted", "cancelled"] },
    draft: { label: `Draft (${drafts.data ?? 0})`, color: "#E53E3E", statuses: ["draft"] },
    posted: { label: "Submitted", color: "#3182CE", statuses: ["posted"] },
    cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
  };
  const BADGE = { ...TABS, draft: { label: "Draft", color: "#E53E3E", statuses: [] } };
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Production Receipts | Parthoffset</title></Helmet>
      <ListingLayout
        url="/production-jobs/receipts"
        viewurl="/manufacturing/receipts"
        updateurl="/manufacturing/receipts/edit"
        searchFields={["number"]}
        preFilters={{ receiptStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Receipt No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`receipt-${r.number}`}>{r.number}</Text> },
          { name: "Work Order", value: "jobNumber", render: (r) => r.jobNumber || "-" },
          { name: "Received", value: "receiptDate", render: (r) => (r.receiptDate ? formatDate(r.receiptDate) : "-") },
          { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
          { name: "Process Loss", value: "processLoss", sortValue: null, render: (r) => (r.processLoss ? formatNumber(r.processLoss) : "-") },
          { name: "Final / Rework", value: "kind", sortValue: null, render: (r) => [r.final ? "Final" : null, r.rework ? "Rework" : null].filter(Boolean).join(" · ") || "-" },
          { name: "Receipt Status", value: "receiptStatus", sortValue: "status", render: (r) => <StatusBadge tabs={BADGE} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="receipts-tabs" />}
        createPermission={false}
        updatePermission={mayChange}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled" || !!r.inspected}
        moduleName="productionReceipts"
      />
    </>
  );
}
