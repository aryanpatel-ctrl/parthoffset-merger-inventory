import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Text, Tooltip } from "@chakra-ui/react";
import { FiClipboard } from "react-icons/fi";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import QualityCheckDialog from "../components/QualityCheckDialog";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TO_INSPECT = { receiptStatus: { $in: ["to_inspect"] } };
/** ERPNext's Quality Inspection words: Accepted, Rejected (ours also Partly Accepted: a check of several products' lots) */
const RESULT = {
  accepted: { label: "Accepted", color: "#1BC5BD", statuses: [] },
  rejected: { label: "Rejected", color: "#E53E3E", statuses: [] },
  partly: { label: "Partly Accepted", color: "#FFA800", statuses: [] },
  on_hold: { label: "On Hold", color: "#DD6B20", statuses: [] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: [] },
};
const resultOf = (r) => (r.status === "cancelled" ? "cancelled" : r.onHold ? "on_hold" : !(r.rejected || r.rework) ? "accepted" : !r.accepted ? "rejected" : "partly");

/**
 * 5 FG Quality Checks (backend/docs/manufacturing-erp-flow.md F6; ERPNext: the Quality Inspection list). Owner 2026-12-02:
 * one list as every other: the search box, one tab per status, the table. Its first tab, To Inspect, is the Production
 * Receipts whose pieces wait for their check, each with Inspect (as on the receipt: Quality Check); then the checks made,
 * each Accepted, Rejected or Partly Accepted (View; Edit: its Cancel, greyed out once cancelled or its job closed)
 */
export default function FgQualityChecks() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  // Inspecting is its own right (owner 2026-11-22)
  const mayChange = hasPermission("fgQc_decide");
  const TABS = {
    to_inspect: { label: "To Inspect", color: "#DD6B20", statuses: [] },
    all: { label: "All", color: "#275B9B", statuses: ["decided", "cancelled"] },
    decided: { label: "Submitted", color: "#0073e9", statuses: ["decided"] },
    cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
  };
  const { busy, act } = useDocAction();
  const [inspecting, setInspecting] = useState(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  const decide = async (body) => {
    const done = await act(() => apiClient.post(`/fg-quality-checks/receipt/${inspecting}`, body), { title: "Quality Check saved", message: "Accepted pieces are usable; rejected and rework are in quarantine; on hold wait for Decide hold" }, "Not saved");
    if (done) { setInspecting(null); navigate(`/admin/manufacturing/quality/${done.data?._id ?? done._id}`); }
  };
  const tabs = <StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="qc-tabs" />;
  const common = { searchFields: ["number"], query, setQuery, filters, setFilters, status: "all", extraButtons: tabs, createPermission: false, deletePermission: false, viewPermission: true };

  return (
    <>
      <Helmet><title>FG Quality Checks | Parthoffset</title></Helmet>
      {tab === "to_inspect" ? (
        <ListingLayout key="to_inspect" {...common}
          url="/production-jobs/receipts"
          viewurl="/manufacturing/receipts"
          preFilters={TO_INSPECT}
          columns={[
            { name: "Production Receipt", value: "number", render: (r) => <Text as="span" data-testid={`qc-waiting-${r.number}`}>{r.number}</Text> },
            { name: "Work Order", value: "jobNumber", render: (r) => r.jobNumber || "-" },
            { name: "Received", value: "receiptDate", render: (r) => (r.receiptDate ? formatDate(r.receiptDate) : "-") },
            { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
            { name: "Final / Rework", value: "kind", sortValue: null, render: (r) => [r.final ? "Final" : null, r.rework ? "Rework" : null].filter(Boolean).join(" · ") || "-" },
          ]}
          updatePermission={false}
          renderExtraActions={mayChange ? (r) => (
            <Tooltip label="Inspect" placement="top">
              <span>
                <CustomIconButton designType={1} size="xs" icon={<FiClipboard color="#0073e9" />} aria-label="Inspect" onClick={() => setInspecting(r._id)} data-testid={`qc-inspect-${r.number}`} />
              </span>
            </Tooltip>
          ) : null}
          actionsWidth={mayChange ? "140px" : null}
          moduleName="fgQualityToInspect"
        />
      ) : (
        <ListingLayout key="checks" {...common}
          url="/fg-quality-checks"
          viewurl="/manufacturing/quality"
          updateurl="/manufacturing/quality/edit"
          preFilters={{ checkStatus: { $in: TABS[tab].statuses } }}
          columns={[
            { name: "Check No", value: "number", render: (r) => <Text as="span" data-testid={`qc-row-${r.number}`}>{r.number}</Text> },
            { name: "Production Receipt", value: "receiptNumber", render: (r) => r.receiptNumber || "-" },
            { name: "Work Order", value: "jobNumber", render: (r) => r.jobNumber || "-" },
            { name: "Inspection Date", value: "inspectionDate", render: (r) => (r.inspectionDate ? formatDate(r.inspectionDate) : "-") },
            { name: "Accepted", value: "accepted", sortValue: null, render: (r) => formatNumber(r.accepted) },
            { name: "Rejected", value: "rejected", sortValue: null, render: (r) => (r.rejected ? formatNumber(r.rejected) : "-") },
            { name: "Rework", value: "rework", sortValue: null, render: (r) => (r.rework ? formatNumber(r.rework) : "-") },
            { name: "On Hold", value: "onHold", sortValue: null, render: (r) => (r.onHold ? formatNumber(r.onHold) : "-") },
            { name: "Check Status", value: "checkStatus", sortValue: "status", render: (r) => <StatusBadge tabs={RESULT} status={resultOf(r)} /> },
          ]}
          updatePermission={mayChange}
          disableEditCondition={(r) => r.status === "cancelled" || r.jobStatus === "closed"}
          moduleName="fgQualityChecks"
        />
      )}
      <QualityCheckDialog isOpen={!!inspecting} onClose={() => setInspecting(null)} receiptId={inspecting} onSave={decide} busy={busy} />
    </>
  );
}
