import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { openPdf } from "../../../shared/doc/openPdf";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useDocTrail } from "../../order/components/DocTrail";
import { DocSteps, useEditing } from "../components/JobSheetParts";

const RESULT = { pass: ["Pass", "green"], fail: ["Fail", "red"], na: ["Not applicable", "gray"] };
/** A plain link to another page */
const Go = ({ to, children }) => <Link as={RouterLink} to={to} color="fg.link">{children}</Link>;

/**
 * An in-process quality check (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In Process, against a
 * Job Card): its card, its check list's readings and their results, accepted or rejected; cancelled with a reason. View
 * (its plain address) reads only, with Edit while it counts; Edit (owner 2026-11-17: as the Work Order) has its one rare
 * step in Status ▾ (Cancel). Its own status bar: Recorded → Accepted or Rejected (rejected drawn red), or Recorded →
 * Cancelled
 */
export default function ProcessQcDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: q, error: failed, reload } = useFlowDoc(`/process-quality-checks/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  if (failed) return <DocNotFound name="In-process Quality Check" backTo="/admin/manufacturing/operation-cards" backLabel="Back to Operation Cards" error={failed} onRetry={reload} />;
  if (!q) return <DocLoading name="In-process Quality Check" />;
  const opcId = q.opc._id ?? q.opc.id;
  const jobId = q.job._id ?? q.job.id;
  const failedRows = (q.checks ?? []).filter((c) => c.result === "fail");
  // Counts only (owner 2026-12-14): no readings taken, just how many passed and failed
  const counted = !(q.checks ?? []).length;
  const countWords = q.accepted === null || q.accepted === undefined ? (q.result === "rejected" ? "Failed." : "Passed.") : `${formatNumber(q.accepted)} ${q.unit ?? ""} passed, ${formatNumber(q.rejected)} ${q.unit ?? ""} failed${Number(q.onHold) > 0 ? `, ${formatNumber(q.onHold)} ${q.unit ?? ""} on hold` : ""}.`;
  const cancelled = q.status === "cancelled";
  // Its own right (owner 2026-11-22: apart from entering production)
  const mayUpdate = hasPermission("processQc_decide") && !cancelled;
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/process-quality-checks/${id}/cancel`, { reason }), `${q.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const resultWords = q.result === "rejected" ? "Rejected" : "Accepted";
  // Its cancelling, from its history: who, when, why
  const cancelledHow = [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c.field === "status" && c.to === "cancelled")) ?? null;
  const recorded = `Recorded by ${q.inspector || "System"}${q.at ? ` · ${formatDate(q.at)}` : ""} on ${q.opc.number}${q.checkListName ? `, against ${q.checkListName}` : ""}.`;
  const print = { label: "Print", onClick: () => act(() => openPdf(`/process-quality-checks/${id}/pdf`, `${q.number}.pdf`), null, "Not printed") };

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${q.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={q.number} subtitle={`${q.opc.number} · ${q.job.number} · ${formatDate(q.inspectionDate)}`}
        indicator={<span data-testid="pqc-status"><IndicatorPill label={cancelled ? "Cancelled" : resultWords} color={cancelled ? "gray" : q.result === "rejected" ? "red" : "green"} /></span>}
        menus={editing && mayUpdate ? [{ label: "Status", items: [{ label: "Cancel…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        secondary={[print, { label: "Edit", hidden: editing || !mayUpdate, onClick: () => navigate(`/admin/manufacturing/in-process-checks/edit/${id}`) }]} busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }}>
          {/* Its own status bar (owner 2026-11-17): Recorded, then its result (rejected drawn red), or Cancelled */}
          <Box mb={4}>
            <DocSteps testId="pqc-steps" current={2} stopped={cancelled || q.result === "rejected"}
              steps={[{ step: 1, label: "Recorded", status: "submitted" }, cancelled ? { step: 2, label: "Cancelled", status: "cancelled" } : { step: 2, label: resultWords, status: q.result === "rejected" ? "rejected" : "accepted" }]} info={{
                1: <Text fontSize="sm" color="fg.muted">{recorded}</Text>,
                2: <Text fontSize="sm" color="fg.muted">{cancelled
                  ? `Cancelled${cancelledHow?.by ? ` by ${cancelledHow.by}` : ""}${cancelledHow?.at ? ` · ${formatDate(cancelledHow.at)}` : ""}${cancelledHow?.reason ? `: ${cancelledHow.reason}` : "."} It no longer counts on its card.`
                  : counted ? countWords : q.result === "rejected" ? `${failedRows.length} of ${(q.checks ?? []).length} readings out of what it asks: ${failedRows.map((c) => c.parameter).join(", ")}.` : `All ${(q.checks ?? []).length} readings within what it asks.`}</Text>,
              }} />
          </Box>
          <ErpHeadline color={cancelled ? "gray" : q.result === "rejected" ? "red" : "green"} testId="pqc-headline">
            {cancelled ? "Cancelled." : counted ? `${countWords}${q.note ? ` ${q.note}` : ""}` : q.result === "rejected" ? `Rejected: ${failedRows.map((c) => c.parameter).join(", ")} out of what it asks.${q.note ? ` ${q.note}` : ""}` : "Accepted: every reading within what it asks."}
          </ErpHeadline>
        </ErpCard>
        <ErpCard>
          <ErpSection title="Check details">
            <ErpFields columns={[
              [
                { label: "Operation Card", value: <Go to={`/admin/manufacturing/operation-cards/${opcId}`}>{q.opc.number}</Go> },
                { label: "Job", value: <Go to={`/admin/manufacturing/jobs/${jobId}`}>{q.job.number}</Go> },
                { label: "Check list", value: q.checkListName ? <Go to="/admin/manufacturing/qc-check-lists">{q.checkListName}</Go> : null },
              ],
              [
                { label: "Inspection date", value: formatDate(q.inspectionDate) },
                { label: "Checked by", value: q.inspector || "System" },
                { label: "Sample size", value: counted || q.sampleSize === null || q.sampleSize === undefined ? null : formatNumber(q.sampleSize) },
                // QC by quantity (owner 2026-12-13): what it accepted (went on) and rejected (to a Rejection Note)
                ...(q.accepted === null || q.accepted === undefined ? [] : [
                  { label: counted ? "Pass" : "Accepted", value: <span data-testid="pqc-accepted">{`${formatNumber(q.accepted)} ${q.unit ?? ""}`}</span> },
                  { label: counted ? "Fail" : "Rejected", value: <span data-testid="pqc-rejected">{`${formatNumber(q.rejected)} ${q.unit ?? ""}`}</span> },
                ]),
                { label: "Note", value: q.note },
              ],
            ]} />
          </ErpSection>
          <ErpSection title="Readings" hidden={counted}>
            <ErpGrid testId="pqc-readings" rows={q.checks ?? []} rowKey={(c) => c.parameter} columns={[
              { key: "parameter", label: "Parameter" },
              { key: "reading", label: "Reading", render: (c) => (c.numeric ? (c.readings ?? []).map((x) => formatNumber(x)).join(", ") : c.value || (c.manual ? "By hand" : "")) },
              { key: "result", label: "Result", render: (c) => <IndicatorPill label={RESULT[c.result]?.[0]} color={RESULT[c.result]?.[1]} /> },
              { key: "note", label: "Note", render: (c) => c.note || "" },
            ]} />
          </ErpSection>
        </ErpCard>
        <ErpCard mt={4}><DocTimeline docId={id} testId="pqc-activity" /></ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its card, its job, its check list */}
        <ErpSidebar side="right" testId="pqc-connections" groups={[
          { label: "Operation Card", items: [{ key: opcId, label: q.opc.number, to: `/admin/manufacturing/operation-cards/${opcId}` }] },
          { label: "Work Order", items: [{ key: jobId, label: q.job.number, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Check list", items: q.checkListName ? [{ key: "list", label: q.checkListName, to: "/admin/manufacturing/qc-check-lists" }] : [] },
          ...(q.rejectionNote ? [{ label: "Rejection Note", items: [{ key: "rjn", label: q.rejectionNote.number, to: `/admin/manufacturing/rejection-note/${q.rejectionNote._id ?? q.rejectionNote.id}` }] }] : []),
        ]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${q.number}?`} prompt="The check no longer counts on its card."
        placeholder="Why (e.g. read on the wrong sheet)" confirmLabel="Cancel check" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
