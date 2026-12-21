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
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useDocTrail } from "../../order/components/DocTrail";
import FieldsDialog from "../components/FieldsDialog";
import FgHoldDialog from "../components/FgHoldDialog";
import { DocSteps, useEditing } from "../components/JobSheetParts";

const RESULT = { pass: ["Pass", "green"], fail: ["Fail", "red"], na: ["Not applicable", "gray"] };

/** A plain link to another document's page */
const DocLink = ({ to, children, testId }) => <Link as={RouterLink} to={to} color="fg.link" data-testid={testId}>{children}</Link>;
/** Its move to cancelled in its history: who, when, why */
const cancelledIn = (trail) => [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c?.field === "status" && c?.to === "cancelled"));

/**
 * An FG Quality Check (backend/docs/manufacturing-erp-flow.md F6; ERPNext: the Quality Inspection form): its checks and
 * its decision, each product's lot accepted to usable stock or rejected to quarantine. Owner 2026-11-17, as the Work
 * Order page: View (its plain address) reads only, with Edit while it can still change; Edit shows Status ▾ (Cancel) and
 * Create ▾ (a rework card of its rejected pieces, F11). Print QC report is a plain button. Its own steps: Decided
 * (a cancelled one: Cancelled in red). Only its own details: its receipt and its job as plain links, its lots, its readings
 */
export default function FgQualityCheckDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: fqc, error: failed, reload } = useFlowDoc(`/fg-quality-checks/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  const [reworking, setReworking] = useState(false);
  const [holding, setHolding] = useState(false);
  if (failed) return <DocNotFound name="FG Quality Check" backTo="/admin/manufacturing/quality" backLabel="Back to FG Quality Checks" error={failed} onRetry={reload} />;
  if (!fqc) return <DocLoading name="FG Quality Check" />;
  const t = fqc.totals;
  // Counts only (owner 2026-12-14): no readings taken, just how many passed and failed
  const counted = fqc.lines.every((l) => !(l.checks ?? []).length);
  const jobId = fqc.job._id ?? fqc.job.id;
  const receiptId = fqc.receipt._id ?? fqc.receipt.id;
  const cancelled = fqc.status === "cancelled";
  const mayUpdate = hasPermission("jobcardgenerate_update");
  // The check is cancelled with its own right (owner 2026-11-22); its rework card is production's
  const mayInspect = hasPermission("fgQc_decide");
  // Nothing changes on a cancelled check, nor on a closed job's (its figures are frozen)
  const mayEdit = (mayUpdate || mayInspect) && !cancelled && fqc.job.status !== "closed";
  const mayChange = editing && mayUpdate;
  // F11: rejected pieces reworked (a rework card on the job); the rework bucket (owner 2026-12-20) first
  const rejectedLines = (fqc.lines ?? []).filter((l) => l.rejected + (l.rework ?? 0) > 0);
  const jobOpen = !["closed", "cancelled"].includes(fqc.job.status);
  const mayRework = mayChange && !cancelled && rejectedLines.length > 0 && jobOpen;
  // Four buckets (owner 2026-12-20): the rework not started yet is Start rework; pieces on hold wait for Decide hold
  const reworkLine = (fqc.lines ?? []).find((l) => (l.rework ?? 0) - (l.reworkStarted ?? 0) > 0) ?? null;
  const reworkLeft = reworkLine ? reworkLine.rework - (reworkLine.reworkStarted ?? 0) : 0;
  const holdOpen = !cancelled && jobOpen && (t.onHold ?? 0) > 0;
  const decideHold = async (body) => {
    if (await act(() => apiClient.post(`/fg-quality-checks/${id}/decide-hold`, body), { title: "Hold decided", message: `${fqc.number}: its pieces on hold are accepted, rejected or sent to rework` }, "Not decided")) setHolding(false);
  };
  const rework = async (v) => {
    const made = await act(() => apiClient.post(`/fg-quality-checks/${id}/rework`, { lineNo: Number(v.lineNo), quantity: Number(v.quantity), note: v.note }), "Rework card made", "Not made");
    if (made) { setReworking(false); navigate(`/admin/manufacturing/operation-cards/${made.data._id}`); }
  };
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/fg-quality-checks/${id}/cancel`, { reason }), `${fqc.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const print = { label: "Print QC report", onClick: () => act(() => openPdf(`/fg-quality-checks/${id}/pdf`, `${fqc.number}.pdf`), null, "Not printed") };
  const menus = editing ? [
    { label: "Status", items: [{ label: "Cancel…", danger: true, hidden: !editing || !mayInspect || cancelled, onClick: () => setCancelling(true) }] },
    { label: "Create", items: [{ label: "Rework card…", hidden: !mayRework, onClick: () => setReworking(true) }] },
  ] : [];

  const gone = cancelled ? cancelledIn(trail) : null;
  // Its steps (owner 2026-11-17: the work's, not what may go wrong): the pieces received, then the decision; a cancelled
  // check ends at Cancelled (red) instead of Decided
  const steps = [{ step: 1, label: "Received", status: "received" }, { step: 2, label: cancelled ? "Cancelled" : "Decided", status: cancelled ? "cancelled" : "decided" }];
  const current = 2;
  const info = {
    1: (
      <Box data-testid="fqc-step-received">
        <Text fontSize="sm" color="fg.muted">{`${formatNumber(t.quantity)} pieces received on ${fqc.receipt.number} for ${fqc.job.number}, waiting for their check.`}</Text>
      </Box>
    ),
    2: cancelled ? (
      <Box data-testid="fqc-step-cancelled">
        <Text fontSize="sm" color="fg.muted">{`Cancelled${gone?.at ? ` ${formatDate(gone.at)}` : ""}${gone?.by ? ` by ${gone.by}` : ""}: its pieces wait for their QC again.`}</Text>
        {gone?.reason && <Text fontSize="sm" color="fg.muted" mt={1}>{`Why: ${gone.reason}`}</Text>}
      </Box>
    ) : (
      <Box data-testid="fqc-step-decided">
        <Text fontSize="sm" color="fg.muted">{`Inspected ${formatDate(fqc.inspectionDate)}${fqc.inspector ? ` by ${fqc.inspector}` : ""}${counted ? "" : `, a sample of ${fqc.sampleSize ?? "—"}`}: ${formatNumber(t.accepted)} accepted to usable stock${t.rejected ? `, ${formatNumber(t.rejected)} rejected to quarantine` : ""}${t.rework ? `, ${formatNumber(t.rework)} to rework` : ""}${t.onHold ? `, ${formatNumber(t.onHold)} on hold` : ""}.`}</Text>
      </Box>
    ),
  };
  const reworks = fqc.reworks ?? [];

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${fqc.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={fqc.number} indicator={<span data-testid="fqc-status"><IndicatorPill type="fgQualityCheck" doc={fqc} /></span>}
        subtitle={`${fqc.receipt.number} · ${fqc.job.number} · ${formatDate(fqc.inspectionDate)}`}
        secondary={[print, ...(!editing && mayEdit ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/quality/edit/${id}`) }] : [])]}
        // Like inventory (owner 2026-12-14): checked, the job goes on at its Work Order (Close job there)
        primary={holdOpen && mayInspect ? { label: "Decide hold", onClick: () => setHolding(true) }
          : !cancelled && jobOpen && reworkLine && mayUpdate ? { label: "Start rework", onClick: () => setReworking(true) }
          : !cancelled && jobOpen ? { label: "Open Work Order", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${jobId}`) } : undefined}
        menus={menus} busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }}>
          <DocSteps steps={steps} current={current} info={info} testId="fqc-steps" stopped={cancelled} />
          <Box mt={4}><ErpHeadline color={cancelled ? "red" : t.onHold ? "orange" : t.rejected || t.rework ? "yellow" : "green"} testId="fqc-headline">
            {cancelled ? "Cancelled: its pieces wait for their QC again." : `${formatNumber(t.accepted)} accepted (usable, ready to dispatch)${t.rejected ? `, ${formatNumber(t.rejected)} rejected to quarantine` : ""}${t.rework ? `, ${formatNumber(t.rework)} to rework${reworkLeft ? ` (${formatNumber(reworkLeft)} not started: Start rework)` : ""}` : ""}${t.onHold ? `, ${formatNumber(t.onHold)} on hold: Decide hold` : ""}.`}
          </ErpHeadline></Box>
        </ErpCard>
        <ErpCard testId="fqc-details">
          <ErpSection title="FG Quality Check details">
            <ErpFields columns={[
              [
                { label: "Production Receipt", value: <DocLink to={`/admin/manufacturing/receipts/${receiptId}`} testId="fqc-receipt">{fqc.receipt.number}</DocLink> },
                { label: "Job Card", value: <DocLink to={`/admin/manufacturing/jobs/${jobId}`} testId="fqc-job">{fqc.job.number}</DocLink> },
                { label: "Inspected on", value: formatDate(fqc.inspectionDate) },
                { label: "Inspector", value: fqc.inspector },
              ],
              [
                { label: "Inspected", value: formatNumber(t.quantity), testId: "fqc-inspected" },
                { label: "Accepted", value: formatNumber(t.accepted), testId: "fqc-accepted" },
                { label: "Rejected", value: formatNumber(t.rejected), testId: "fqc-rejected" },
                { label: "Rework", value: formatNumber(t.rework ?? 0), testId: "fqc-rework" },
                { label: "On hold", value: formatNumber(t.onHold ?? 0), testId: "fqc-on-hold" },
                ...(counted ? [] : [{ label: "Sample", value: fqc.sampleSize ?? "—", testId: "fqc-sample" }]),
              ],
            ]} />
          </ErpSection>
          <ErpSection title="Each product's lot">
            <ErpGrid testId="fqc-lines" rows={fqc.lines} rowKey={(l) => l.lineNo} columns={[
              { key: "itemName", label: "Finished goods" }, { key: "orderNumber", label: "Order" }, { key: "batch", label: "Batch" },
              { key: "quantity", label: "Inspected", isNumeric: true, render: (l) => formatNumber(l.quantity) },
              { key: "accepted", label: "Accepted", isNumeric: true, render: (l) => formatNumber(l.accepted) },
              { key: "rejected", label: "Rejected", isNumeric: true, render: (l) => formatNumber(l.rejected) },
              { key: "rework", label: "Rework", isNumeric: true, render: (l) => formatNumber(l.rework ?? 0) },
              { key: "onHold", label: "On hold", isNumeric: true, render: (l) => (l.held ? (l.onHold ? formatNumber(l.onHold) : `${formatNumber(l.held)} decided`) : "0") },
              { key: "reason", label: "Reject reason", render: (l) => l.rejectReason || "" },
              { key: "holdReason", label: "Why on hold", render: (l) => l.holdReason || "" },
            ]} />
            {fqc.note && <Text fontSize="sm" color="fg.muted" mt={3}>{fqc.note}</Text>}
          </ErpSection>
          <ErpSection title="Rework cards" hidden={!reworks.length}>
            <ErpGrid testId="fqc-reworks" rows={reworks} rowKey={(r) => r._id ?? r.id} columns={[
              { key: "number", label: "Rework card", render: (r) => <DocLink to={`/admin/manufacturing/operation-cards/${r._id ?? r.id}`}>{r.number}</DocLink> },
              { key: "quantity", label: "Pieces reworked", isNumeric: true, render: (r) => formatNumber(r.quantity) },
              { key: "status", label: "Status", render: (r) => <IndicatorPill type="operationCard" doc={r} /> },
            ]} />
          </ErpSection>
          <Box data-testid="fqc-checks" hidden={counted}>
            {fqc.lines.map((l) => (
              <ErpSection key={l.lineNo} title={`Checks: ${l.itemName} · ${l.checkListName ? `check list ${l.checkListName}` : "the default carton checks"}`}>
                <ErpGrid testId={`fqc-checks-${l.lineNo}`} rows={l.checks ?? []} rowKey={(c) => c.parameter} empty="No checks recorded" columns={[
                  { key: "parameter", label: "Parameter", render: (c) => <><Text fontSize="sm">{c.parameter}</Text>{c.spec && c.spec !== "Judged by hand" && <Text fontSize="xs" color="fg.subtle">{c.spec}</Text>}</> },
                  { key: "reading", label: "Reading", render: (c) => (c.numeric ? (c.readings ?? []).map((x) => formatNumber(x)).join(", ") : c.value || (c.manual ? "By hand" : "")) },
                  { key: "result", label: "Result", render: (c) => <IndicatorPill label={RESULT[c.result]?.[0]} color={RESULT[c.result]?.[1]} /> },
                  { key: "note", label: "Note", render: (c) => c.note || "" },
                ]} />
              </ErpSection>
            ))}
          </Box>
        </ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its receipt, its job, its rework cards */}
        <ErpSidebar side="right" testId="fqc-connections" groups={[
          { label: "Production Receipt", items: [{ key: receiptId, label: fqc.receipt.number, to: `/admin/manufacturing/receipts/${receiptId}` }] },
          { label: "Work Order", items: [{ key: jobId, label: fqc.job.number, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Rework cards", items: reworks.map((r) => ({ key: r._id ?? r.id, label: r.number, sub: `${formatNumber(r.quantity)} pieces`, status: { type: "operationCard", doc: r }, to: `/admin/manufacturing/operation-cards/${r._id ?? r.id}` })) },
        ]} />
      </Flex>
      <FieldsDialog isOpen={reworking} onClose={() => setReworking(false)} title={`Rework the rejected pieces of ${fqc.number}`} testId="rework-dialog" busy={busy} saveLabel="Make rework card"
        prompt="They come out of quarantine into the job's work in process, on a rework card; reworked, they come in again and wait for their QC."
        initial={{ lineNo: String((reworkLine ?? rejectedLines[0])?.lineNo ?? ""), quantity: String(reworkLine ? reworkLeft : rejectedLines[0]?.rejected ?? "") }}
        fields={[
          { key: "lineNo", label: "Product", type: "select", required: true, options: rejectedLines.map((l) => [String(l.lineNo), `${l.itemName} · ${[l.rework ? `${formatNumber(l.rework)} to rework` : "", l.rejected ? `${formatNumber(l.rejected)} rejected` : ""].filter(Boolean).join(", ")}`]) },
          { key: "quantity", label: "Pieces to rework", type: "number", min: 1, required: true },
          { key: "note", label: "What is done to them", type: "textarea", required: true, placeholder: "e.g. flatten and re-glue" },
        ]}
        check={(v) => (String(v.note ?? "").trim().length < 5 ? "Say what is done to them (5 characters or more)" : "")} onSave={rework} />
      {holding && <FgHoldDialog fqc={fqc} onClose={() => setHolding(false)} onSave={decideHold} busy={busy} />}
      <ReasonDialog isOpen={cancelling} title={`Cancel ${fqc.number}?`} prompt="Its pieces go back to quality stock, waiting for their QC. Refused once the accepted stock was dispatched."
        placeholder="Why (e.g. wrong lot inspected)" confirmLabel="Cancel check" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
