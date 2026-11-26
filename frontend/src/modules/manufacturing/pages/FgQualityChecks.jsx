import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Box, Button, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead } from "../../../shared/erp";
import QualityCheckDialog from "../components/QualityCheckDialog";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** One tab per status (owner 2026-11-17: the tabs an FG Quality Check needs, no status dropdown), each in its colour */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["decided", "cancelled"] },
  decided: { label: "Decided", color: "#1BC5BD", statuses: ["decided"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * 4 FG Quality Checks (backend/docs/manufacturing-erp-flow.md F6; ERPNext: the Quality Inspection list). Owner 2026-11-17,
 * as Production Receipts: on top, the receipts whose pieces wait for their check, each with its one button, Inspect (the
 * step's next action); under it, the checks made as Work Orders' list (the Job Sheet Preparation list): the search box,
 * one tab per status, the table, each row's Actions: View (the check, read only) and Edit (its Cancel); Edit is greyed
 * out once it is cancelled or its job closed (as its page)
 */
export default function FgQualityChecks() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  // Inspecting is its own right (owner 2026-11-22)
  const mayChange = hasPermission("fgQc_decide");
  // The receipts waiting (the list's own page of checks is the layout's: one is enough here)
  const waitingList = useQuery({ queryKey: ["fg-quality-waiting"], queryFn: async () => (await apiClient.get("/fg-quality-checks?limit=1"))?.data ?? null });
  const waiting = waitingList.data?.waiting ?? [];
  const { busy, act } = useDocAction();
  const [inspecting, setInspecting] = useState(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  const decide = async (body) => {
    const done = await act(() => apiClient.post(`/fg-quality-checks/receipt/${inspecting}`, body), "Decision saved", "Not saved");
    if (done) { setInspecting(null); waitingList.refetch(); navigate(`/admin/manufacturing/quality/${done.data?._id ?? done._id}`); }
  };
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="fg-quality-list">
      <Helmet><title>FG Quality Checks | Parthoffset</title></Helmet>
      <ErpPageHead title="FG Quality Checks" subtitle="Finished pieces waiting for their check, and the checks made" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        <ErpCard p={4} mb={4}>
          <Text fontSize="sm" fontWeight="semibold" mb={2}>{`To inspect (${waiting.length})`}</Text>
          <ErpGrid testId="qc-waiting" rows={waiting} rowKey={(r) => r._id ?? r.id} rowTestId={(r) => `qc-waiting-${r.number}`} empty="Nothing waiting: every receipt is inspected" columns={[
            { key: "number", label: "Production Receipt", render: (r) => <Text as="span" fontWeight="medium">{r.number}</Text> },
            { key: "jobNumber", label: "Job" }, { key: "receiptDate", label: "Received", render: (r) => formatDate(r.receiptDate) },
            { key: "pieces", label: "Pieces", isNumeric: true, render: (r) => formatNumber(r.pieces) },
            { key: "act", label: "", render: (r) => mayChange && <Button size="xs" variant="primary" onClick={() => setInspecting(r._id)} data-testid={`qc-inspect-${r.number}`}>Inspect</Button> },
          ]} />
        </ErpCard>
      </Box>
      <Box data-testid="qc-checked">
        <ListingLayout
          url={`${serverUrl}/fg-quality-checks`}
          viewurl="/manufacturing/quality"
          updateurl="/manufacturing/quality/edit"
          searchFields={["number"]}
          preFilters={{ checkStatus: { $in: TABS[tab].statuses } }}
          query={query}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          status="all"
          columns={[
            { name: "Check No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`qc-row-${r.number}`}>{r.number}</Text> },
            { name: "Receipt No", value: "receiptNumber", render: (r) => r.receiptNumber || "-" },
            { name: "Job Card No", value: "jobNumber", render: (r) => r.jobNumber || "-" },
            { name: "Inspected", value: "inspectionDate", render: (r) => (r.inspectionDate ? formatDate(r.inspectionDate) : "-") },
            { name: "Accepted", value: "accepted", sortValue: null, render: (r) => formatNumber(r.accepted) },
            { name: "Rejected", value: "rejected", sortValue: null, render: (r) => (r.rejected ? formatNumber(r.rejected) : "-") },
            { name: "Check Status", value: "checkStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
          ]}
          extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="qc-tabs" />}
          createPermission={false}
          updatePermission={mayChange}
          deletePermission={false}
          viewPermission
          disableEditCondition={(r) => r.status === "cancelled" || r.jobStatus === "closed"}
          moduleName="fgQualityChecks"
        />
      </Box>
      <QualityCheckDialog isOpen={!!inspecting} onClose={() => setInspecting(null)} receiptId={inspecting} onSave={decide} busy={busy} />
    </Box>
  );
}
