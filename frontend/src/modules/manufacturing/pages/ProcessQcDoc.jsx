import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { openPdf } from "../../../shared/doc/openPdf";
import { formatDate, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { ErpCard, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const RESULT = { pass: ["Pass", "green"], fail: ["Fail", "red"], na: ["Not applicable", "gray"] };

/**
 * An in-process quality check (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In Process, against a
 * Job Card): its card, its check list's readings and their results, accepted or rejected; cancelled with a reason
 */
export default function ProcessQcDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: q, error: failed, reload } = useFlowDoc(`/process-quality-checks/${id}`);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  if (failed) return <DocNotFound name="In-process Quality Check" backTo="/admin/manufacturing/operation-cards" backLabel="Back to Operation Cards" error={failed} onRetry={reload} />;
  if (!q) return <DocLoading name="In-process Quality Check" />;
  const opcId = q.opc._id ?? q.opc.id;
  const jobId = q.job._id ?? q.job.id;
  const failedRows = (q.checks ?? []).filter((c) => c.result === "fail");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/process-quality-checks/${id}/cancel`, { reason }), `${q.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${q.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={q.number} subtitle={`${q.opc.number} · ${q.job.number} · ${formatDate(q.inspectionDate)}`}
        indicator={<span data-testid="pqc-status"><IndicatorPill label={q.status === "cancelled" ? "Cancelled" : q.result === "rejected" ? "Rejected" : "Accepted"} color={q.status === "cancelled" ? "gray" : q.result === "rejected" ? "red" : "green"} /></span>}
        menus={[{ label: "Status", items: [{ label: "Cancel…", danger: true, hidden: !hasPermission("jobcardgenerate_update") || q.status === "cancelled", onClick: () => setCancelling(true) }] }]}
        more={[{ label: "Print", onClick: () => act(() => openPdf(`/process-quality-checks/${id}/pdf`, `${q.number}.pdf`), null, "Not printed") }, { label: "Open the Operation Card", onClick: () => navigate(`/admin/manufacturing/operation-cards/${opcId}`) }]} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="pqc-sidebar" groups={[
          { label: "Checked", items: [{ label: q.opc.number, sub: "Operation Card", to: `/admin/manufacturing/operation-cards/${opcId}` }] },
          { label: "Job", items: [{ label: q.job.number, sub: "Production Job", to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Check list", items: [{ label: q.checkListName ?? "—", to: "/admin/manufacturing/qc-check-lists" }] },
        ]} meta={[{ key: "by", text: `Checked by ${q.inspector || "System"}${q.at ? ` · ${timeAgo(q.at)}` : ""}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <Box mb={4}><ErpHeadline color={q.status === "cancelled" ? "gray" : q.result === "rejected" ? "red" : "green"} testId="pqc-headline">
              {q.status === "cancelled" ? "Cancelled." : q.result === "rejected" ? `Rejected: ${failedRows.map((c) => c.parameter).join(", ")} out of what it asks.${q.note ? ` ${q.note}` : ""}` : "Accepted: every reading within what it asks."}
            </ErpHeadline></Box>
            <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(3, 1fr)" }} gap={6}>
              {[["Parameters", (q.checks ?? []).length], ["Failed", failedRows.length], ["Sample", q.sampleSize]].map(([l, v]) => (
                <Box key={l}><Text fontSize="xs" color="fg.subtle">{l}</Text><Text fontSize="xl" fontWeight="semibold">{formatNumber(v)}</Text></Box>
              ))}
            </Grid>
          </ErpCard>
          <ErpCard>
            <ErpSection title="Readings">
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
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${q.number}?`} prompt="The check no longer counts on its card."
        placeholder="Why (e.g. read on the wrong sheet)" confirmLabel="Cancel check" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
