import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { openPdf } from "../../../shared/doc/openPdf";
import { formatDate, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import DocTimeline from "../../../shared/doc/DocTimeline";
import FieldsDialog from "../components/FieldsDialog";

const RESULT = { pass: ["Pass", "green"], fail: ["Fail", "red"], na: ["Not applicable", "gray"] };

/**
 * An FG Quality Check (backend/docs/manufacturing-erp-flow.md F6; ERPNext: the Quality Inspection form): its checks and
 * its decision, each product's lot accepted to usable stock or rejected to quarantine. Status ▾: Cancel
 */
export default function FgQualityCheckDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: fqc, error: failed, reload } = useFlowDoc(`/fg-quality-checks/${id}`);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  const [reworking, setReworking] = useState(false);
  if (failed) return <DocNotFound name="FG Quality Check" backTo="/admin/manufacturing/quality" backLabel="Back to FG Quality Checks" error={failed} onRetry={reload} />;
  if (!fqc) return <DocLoading name="FG Quality Check" />;
  const t = fqc.totals;
  const jobId = fqc.job._id ?? fqc.job.id;
  const receiptId = fqc.receipt._id ?? fqc.receipt.id;
  // F11: rejected pieces reworked (a rework card on the job)
  const rejectedLines = (fqc.lines ?? []).filter((l) => l.rejected > 0);
  const mayRework = hasPermission("jobcardgenerate_update") && fqc.status === "decided" && rejectedLines.length > 0 && !["closed", "cancelled"].includes(fqc.job.status);
  const rework = async (v) => {
    const made = await act(() => apiClient.post(`/fg-quality-checks/${id}/rework`, { lineNo: Number(v.lineNo), quantity: Number(v.quantity), note: v.note }), "Rework card made", "Not made");
    if (made) { setReworking(false); navigate(`/admin/manufacturing/operation-cards/${made.data._id}`); }
  };
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/fg-quality-checks/${id}/cancel`, { reason }), `${fqc.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${fqc.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={fqc.number} indicator={<span data-testid="fqc-status"><IndicatorPill type="fgQualityCheck" doc={fqc} /></span>}
        subtitle={`${fqc.receipt.number} · ${fqc.job.number} · ${formatDate(fqc.inspectionDate)}`}
        primary={mayRework ? { label: "Rework rejected", onClick: () => setReworking(true) } : undefined}
        menus={[{ label: "Status", items: [{ label: "Cancel…", danger: true, hidden: !hasPermission("jobcardgenerate_update") || fqc.status !== "decided", onClick: () => setCancelling(true) }] }]}
        more={[{ label: "Print QC report", onClick: () => act(() => openPdf(`/fg-quality-checks/${id}/pdf`, `${fqc.number}.pdf`), null, "Not printed") }, { label: "Open the receipt", onClick: () => navigate(`/admin/manufacturing/receipts/${receiptId}`) }, { label: "Open the job", onClick: () => navigate(`/admin/manufacturing/jobs/${jobId}`) }]} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="fqc-sidebar" groups={[
          { label: "Inspected", items: [{ label: fqc.receipt.number, sub: "Production Receipt", to: `/admin/manufacturing/receipts/${receiptId}` }] },
          { label: "Job", items: [{ label: fqc.job.number, sub: "Production Job", status: { type: "job", doc: fqc.job }, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Rework", count: (fqc.reworks ?? []).length || undefined, items: (fqc.reworks ?? []).map((r) => ({ key: r._id ?? r.id, label: r.number, sub: `${formatNumber(r.quantity)} pieces reworked`, status: { type: "operationCard", doc: r }, to: `/admin/manufacturing/operation-cards/${r._id ?? r.id}` })),
            empty: rejectedLines.length ? "Its rejected pieces are in quarantine" : undefined, action: mayRework ? { label: "+ Rework", onClick: () => setReworking(true) } : undefined },
        ]} meta={[{ key: "by", text: `Inspected by ${fqc.inspector || "System"}${fqc.at ? ` · ${timeAgo(fqc.at)}` : ""}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <Box mb={4}><ErpHeadline color={fqc.status === "cancelled" ? "red" : t.rejected ? "yellow" : "green"}>
              {fqc.status === "cancelled" ? "Cancelled: its pieces wait for their QC again." : `${formatNumber(t.accepted)} accepted (usable, ready to dispatch)${t.rejected ? `, ${formatNumber(t.rejected)} rejected to quarantine` : ""}.`}
            </ErpHeadline></Box>
            <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={6}>
              {[["Inspected", t.quantity], ["Accepted", t.accepted], ["Rejected", t.rejected], ["Sample", fqc.sampleSize ?? "—"]].map(([l, v]) => (
                <Box key={l} data-testid={`fqc-${String(l).toLowerCase()}`}><Text fontSize="xs" color="fg.subtle">{l}</Text><Text fontSize="xl" fontWeight="semibold">{typeof v === "number" ? formatNumber(v) : v}</Text></Box>
              ))}
            </Grid>
          </ErpCard>
          <ErpCard>
            <DocTabs stickyTop="64px" tabs={[
              { key: "decision", label: "Decision", content: (
                <ErpSection title="Each product's lot">
                  <ErpGrid testId="fqc-lines" rows={fqc.lines} rowKey={(l) => l.lineNo} columns={[
                    { key: "itemName", label: "Finished goods" }, { key: "orderNumber", label: "Order" }, { key: "batch", label: "Batch" },
                    { key: "quantity", label: "Inspected", isNumeric: true, render: (l) => formatNumber(l.quantity) },
                    { key: "accepted", label: "Accepted", isNumeric: true, render: (l) => formatNumber(l.accepted) },
                    { key: "rejected", label: "Rejected", isNumeric: true, render: (l) => formatNumber(l.rejected) },
                    { key: "reason", label: "Reject reason", render: (l) => l.rejectReason || "" },
                  ]} />
                  {fqc.note && <Text fontSize="sm" color="fg.muted" mt={3}>{fqc.note}</Text>}
                </ErpSection>
              ) },
              { key: "checks", label: "Checks", content: (
                <Box data-testid="fqc-checks">
                  {fqc.lines.map((l) => (
                    <ErpSection key={l.lineNo} title={`${l.itemName} · ${l.checkListName ? `check list ${l.checkListName}` : "the default carton checks"}`}>
                      <ErpGrid testId={`fqc-checks-${l.lineNo}`} rows={l.checks ?? []} rowKey={(c) => c.parameter} empty="No checks recorded" columns={[
                        { key: "parameter", label: "Parameter", render: (c) => <><Text fontSize="sm">{c.parameter}</Text>{c.spec && c.spec !== "Judged by hand" && <Text fontSize="xs" color="fg.subtle">{c.spec}</Text>}</> },
                        { key: "reading", label: "Reading", render: (c) => (c.numeric ? (c.readings ?? []).map((x) => formatNumber(x)).join(", ") : c.value || (c.manual ? "By hand" : "")) },
                        { key: "result", label: "Result", render: (c) => <IndicatorPill label={RESULT[c.result]?.[0]} color={RESULT[c.result]?.[1]} /> },
                        { key: "note", label: "Note", render: (c) => c.note || "" },
                      ]} />
                    </ErpSection>
                  ))}
                </Box>
              ) },
            ]} />
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="fqc-activity" /></ErpCard>
        </Box>
      </Flex>
      <FieldsDialog isOpen={reworking} onClose={() => setReworking(false)} title={`Rework the rejected pieces of ${fqc.number}`} testId="rework-dialog" busy={busy} saveLabel="Make rework card"
        prompt="They come out of quarantine into the job's work in process, on a rework card; reworked, they come in again and wait for their QC."
        initial={{ lineNo: String(rejectedLines[0]?.lineNo ?? ""), quantity: String(rejectedLines[0]?.rejected ?? "") }}
        fields={[
          { key: "lineNo", label: "Product", type: "select", required: true, options: rejectedLines.map((l) => [String(l.lineNo), `${l.itemName} · ${formatNumber(l.rejected)} rejected`]) },
          { key: "quantity", label: "Pieces to rework", type: "number", min: 1, required: true },
          { key: "note", label: "What is done to them", type: "textarea", required: true, placeholder: "e.g. flatten and re-glue" },
        ]}
        check={(v) => (String(v.note ?? "").trim().length < 5 ? "Say what is done to them (5 characters or more)" : "")} onSave={rework} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${fqc.number}?`} prompt="Its pieces go back to quality stock, waiting for their QC. Refused once the accepted stock was dispatched."
        placeholder="Why (e.g. wrong lot inspected)" confirmLabel="Cancel check" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
