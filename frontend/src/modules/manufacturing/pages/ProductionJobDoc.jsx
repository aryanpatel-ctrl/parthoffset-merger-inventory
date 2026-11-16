import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ProgressBar, ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, ErpTimeline, IndicatorPill } from "../../../shared/erp";
import { FLOW_STEPS, historyWords, metaOf, useDocTrail } from "../../order/components/DocTrail";
import JobMaterials from "../../process_approval/components/JobMaterials";
import CloseJobDialog, { ClosureFigures } from "../components/CloseJobDialog";
import FinishDialog from "../components/FinishDialog";
import JobCostSheet from "../components/JobCostSheet";
import FieldsDialog from "../components/FieldsDialog";

/** One figure of the dashboard: its label small, its value large */
function Figure({ label, value, tone, testId }) {
  return (
    <Box data-testid={testId}>
      <Text fontSize="xs" color="fg.subtle">{label}</Text>
      <Text fontSize="lg" fontWeight="semibold" color={tone ?? "fg.heading"}>{value}</Text>
    </Box>
  );
}

const STATE = { block: ["✕", "indicator.red.fg", 0], warn: ["!", "indicator.orange.fg", 1], ok: ["✓", "indicator.green.fg", 2] };
const ASKS = {
  submit: { title: "Submit it as it stands?", placeholder: "Why it goes as it stands (e.g. the die comes before printing ends)", confirm: "Submit to production", color: "blue" },
  withdraw: { title: "Take it back to open?", placeholder: "Why (e.g. press 1 is down this week)", confirm: "Back to open", color: "red", prompt: "Its Operation Cards are cancelled; it can be corrected and submitted again. Refused while material is out with it." },
  stop: { title: "Stop this job?", placeholder: "Why (e.g. client payment pending)", confirm: "Stop", color: "red", prompt: "No material goes to it and none of its steps is entered until it is opened again. What its MRs hold in the store is freed meanwhile, and held again when it is opened." },
  reopenClosed: { title: "Re-open this closed job?", placeholder: "Why (e.g. the client wants 2,000 more)", confirm: "Re-open", color: "blue", prompt: "Its MRs hold their stock again and its cancelled Operation Cards are open again. A job closed short comes back stopped: Re-open it from there." },
  leftovers: { title: "Return its leftovers?", placeholder: "Why (e.g. job closed short, 40 sheets not needed)", confirm: "Return", color: "blue", prompt: "Everything still in its work in process goes back to the store on the issue slip it came on. While the job goes on its MR asks for it again; a completed or closed job's asks for nothing more." },
};
/** A booking's time, short (F12) */
const shortWhen = (at) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
/** The statuses a job closes from (ERPNext: Close) */
// Close ends a job short (ERPNext: Close); a completed job is done and needs none
const CLOSABLE = ["not_started", "in_process", "stopped"];

/** The check, what stops it first, then what warns, then what passed; each line with its state */
function CheckList({ items, testId }) {
  const sorted = [...items].sort((a, b) => STATE[a.state][2] - STATE[b.state][2]);
  return (
    <Box data-testid={testId}>
      {sorted.map((i) => (
        <Grid key={i.key} templateColumns={{ base: "20px 1fr", md: "20px 14rem 1fr" }} columnGap={3} py={1.5} borderBottom="1px solid" borderColor="border.default" _last={{ borderBottom: "none" }}
          data-state={i.state} data-testid={`check-${i.key}`} alignItems="baseline">
          <Text as="span" fontWeight="semibold" color={STATE[i.state][1]} aria-label={i.state}>{STATE[i.state][0]}</Text>
          <Text as="span" fontSize="sm" fontWeight="medium" color="fg.heading">{i.label}</Text>
          <Text as="span" fontSize="sm" color="fg.muted" gridColumn={{ base: "2", md: "auto" }}>{i.detail}</Text>
        </Grid>
      ))}
    </Box>
  );
}

/**
 * A Job Card in production (backend/docs/manufacturing-erp-flow.md F2/F3; ERPNext: the Work Order form, owner 2026-11-13:
 * the global ERP's screens). The page head: the job, its status pill, Status ▾ (Stop, Back to open), Create ▾ (Material
 * Issue) and the one primary action (Submit to production, Start, Re-open). On the left its connections and where it came
 * from. The form: its dashboard (what stands, its progress, its linked documents), then Details (the job, what it makes,
 * its work in process, its check), Operations (its Operation Cards), Required Items (its material) and Activity
 */
export default function ProductionJobDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: job, error: failed, reload } = useFlowDoc(`/production-jobs/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [asking, setAsking] = useState(null);
  const [finishing, setFinishing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [returnTo, setReturnTo] = useState("stock");
  const [reprinting, setReprinting] = useState(null);
  const [stopping, setStopping] = useState(null);

  if (failed) return <DocNotFound name="Job" backTo="/admin/manufacturing/jobs" backLabel="Back to Production Jobs" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="job" />;

  const mayChange = hasPermission("jobcardgenerate_update");
  const { status } = job;
  const check = job.check;
  const blocked = !!check && check.blocks.length > 0;
  const warns = !!check && check.warnings.length > 0;
  const post = (path, body, done, words, opts) => act(() => apiClient.post(`/production-jobs/${id}/${path}`, body ?? {}), done, words, opts);
  const submit = (reason) => post("submit", reason ? { reason } : {}, `${job.number} submitted to production`, "Not submitted");
  const answer = async (reason) => {
    const kind = asking;
    if (kind === "submit") await post("submit", { reason }, `${job.number} submitted to production`, "Not submitted", { rethrow: true });
    else if (kind === "withdraw") await post("withdraw", { reason }, `${job.number} is open again`, "Not taken back", { rethrow: true });
    else if (kind === "stop") await post("stop", { reason }, `${job.number} stopped`, "Not stopped", { rethrow: true });
    else if (kind === "reopenClosed") await post("reopen-closed", { reason }, `${job.number} re-opened`, "Not re-opened", { rethrow: true });
    else if (kind === "leftovers") await post("return-leftovers", { reason, returnTo }, "Leftovers returned", "Not returned", { rethrow: true });
    setAsking(null);
  };
  // F11: a reprint (its reasons read when asked), a product stopped or resumed
  const openReprint = async () => {
    const form = await act(() => apiClient.get(`/production-jobs/${id}/reprint-form`));
    if (form) setReprinting(form.data ?? { reasons: [] });
  };
  const reprint = async (v) => {
    if (await post("reprint", { sheets: Number(v.sheets), reasonId: v.reasonId, note: v.note || null }, "Reprint asked: its MR waits for the store's review", "Not asked")) setReprinting(null);
  };
  const stopOrResume = async (reason) => {
    const p = stopping;
    await post(`products/${p.sobId?._id ?? p.sobId}/${p.stopped ? "resume" : "stop"}`, { reason }, p.stopped ? `${p.productName} resumed` : `${p.productName} stopped`, p.stopped ? "Not resumed" : "Not stopped", { rethrow: true });
    setStopping(null);
  };
  const close = async (reason) => {
    // CloseJobDialog stays open on a refusal (shown as a toast); closed once done
    if (await post("close", { reason }, `${job.number} closed`, "Not closed")) setClosing(false);
  };
  const hasLeftovers = (job.wip ?? []).length > 0;
  // Return Components (ERPNext): while it is in process, and after it is completed or closed; never while stopped
  const mayReturn = mayChange && hasLeftovers && ["in_process", "completed", "closed"].includes(status);
  const mayReopenClosed = mayChange && status === "closed" && !!job.reopenClosedAllowed;
  const mayClose = mayChange && CLOSABLE.includes(status);

  // Start (ERPNext: the Work Order's Start): the store's Material Issue of the job's MR, into its work in process
  const mayIssue = hasPermission("materialIssue_create") && !!job.mainMrId && ["not_started", "in_process"].includes(status);
  const start = () => navigate(`/admin/inventory/material-issue/new?mrId=${job.mainMrId}`);
  // Finish (ERPNext: the Work Order's Finish): once its steps gave something, its pieces received
  const stepsDone = job.steps?.byStatus ?? {};
  const mayFinish = mayChange && status === "in_process" && ((stepsDone.work_in_progress ?? 0) + (stepsDone.completed ?? 0)) > 0;
  const finish = async (body) => {
    if (await act(() => apiClient.post(`/production-jobs/${id}/finish`, body), "Pieces received", "Not received")) setFinishing(false);
  };
  const primary = mayChange && status === "open" && !blocked ? { label: "Submit to production", onClick: () => (warns ? setAsking("submit") : submit()), isLoading: busy }
    : mayChange && status === "stopped" ? { label: "Re-open", onClick: () => post("reopen", {}, `${job.number} opened again`, "Not opened"), isLoading: busy }
      : mayFinish ? { label: "Finish", onClick: () => setFinishing(true) }
        : mayIssue ? { label: status === "not_started" ? "Start" : "Send more material", onClick: start }
          : mayReturn && ["completed", "closed"].includes(status) ? { label: "Return leftovers", onClick: () => setAsking("leftovers") }
            : mayReopenClosed ? { label: "Re-open", onClick: () => setAsking("reopenClosed") }
              : undefined;
  const statusMenu = mayChange ? [
    { label: "Stop…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("stop") },
    { label: "Back to open…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("withdraw") },
    { label: "Reprint…", hidden: status !== "in_process", onClick: openReprint },
    { label: "Plan on machines", hidden: !["not_started", "in_process"].includes(status), onClick: () => post("plan", {}, "Its steps are booked on their machines", "Not booked") },
    { label: "Close…", danger: true, hidden: !mayClose, onClick: () => setClosing(true) },
    { label: "Re-open…", hidden: !mayReopenClosed || !hasLeftovers, onClick: () => setAsking("reopenClosed") },
  ] : [];
  const createMenu = [
    { label: "Pick List", hidden: !["not_started", "in_process"].includes(status) || !job.mainMrId, onClick: () => navigate(`/admin/manufacturing/jobs/${id}/pick-list`) },
    { label: "Material Issue", hidden: !mayIssue, onClick: start }, { label: "Production Receipt", hidden: !mayFinish, onClick: () => setFinishing(true) },
    { label: "Return of leftovers", hidden: !mayReturn, onClick: () => setAsking("leftovers") },
  ];

  // What its last receipt found short, and leftovers still in its work in process once it is done
  const lossWords = job.processLoss > 0 ? ` (${formatNumber(job.processLoss)} short: its process loss)` : "";
  const leftoverWords = hasLeftovers ? " Its work in process still holds leftovers: Return leftovers sends them back to the store." : "";
  // Pieces received and not inspected yet (a category that skips QC has none)
  const waitingQc = Math.max(0, (job.received ?? 0) - (job.qc?.accepted ?? 0) - (job.qc?.rejected ?? 0));
  const headline = status === "open"
    ? (blocked ? { color: "orange", text: `Not ready to submit: ${check.blocks.join(". ")}` } : { color: "blue", text: warns ? "Ready to submit, with a warning: see its check below." : "Ready to submit to production." })
    : status === "stopped" ? { color: "red", text: `Stopped${job.stopped?.reason ? `: ${job.stopped.reason}` : ""}. Re-open it to go on.` }
      : status === "not_started" ? { color: "blue", text: "Submitted to production. Next: Start sends its material from the store to the job." }
        : status === "in_process" ? { color: "yellow", text: `In production: ${formatNumber(job.received ?? 0)} of ${formatNumber(job.pieces)} pieces received. Enter each step on its Operation Card; Finish receives the pieces.` }
          : status === "completed" ? (waitingQc > 0
            ? { color: "orange", text: `Completed: ${formatNumber(job.received ?? 0)} pieces received${lossWords}, ${formatNumber(waitingQc)} waiting for their QC. Inspect them (FG Quality Checks).${leftoverWords}` }
            : { color: "green", text: `Completed: ${formatNumber(job.received ?? 0)} pieces received${lossWords}, ${formatNumber(job.qc?.accepted ?? 0)} accepted${job.qc?.rejected ? `, ${formatNumber(job.qc.rejected)} rejected` : ""}. They are dispatched from the order's finished goods.${leftoverWords}` })
            : status === "closed" ? { color: "blue", text: `Closed${job.closure?.reason ? `: ${job.closure.reason}` : ""}. Its figures are frozen as they stood.${leftoverWords}${job.reopenClosedAllowed ? " Re-open it to change anything." : ""}` } : null;

  const byStatus = job.steps?.byStatus ?? {};
  const conn = job.connections ?? { mrs: [], issues: [], operationCards: 0 };
  const live = (xs) => (xs ?? []).filter((x) => x.status !== "cancelled");
  const idOf = (x) => x._id ?? x.id;
  // Where it came from in the order flow (the job itself left out), each opening its page
  const flow = (trail?.flow || []).filter((d) => d.depth !== 0 && FLOW_STEPS.some((s) => s.type === d.docType))
    // Each once (the flow reaches an order by more than one path), in the flow's order
    .filter((d, i, all) => all.findIndex((x) => (x._id ?? x.id) === (d._id ?? d.id)) === i)
    .sort((a, b) => FLOW_STEPS.findIndex((s) => s.type === a.docType) - FLOW_STEPS.findIndex((s) => s.type === b.docType));
  const stepOf = (type) => FLOW_STEPS.find((s) => s.type === type);
  const checks = status === "open" ? check?.items : job.submitted?.checks;
  const productNames = [...new Set(job.products.map((p) => p.productName))].join(", ");

  const dashboard = (
    <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="job-dashboard">
      {headline && <Box mb={4}><ErpHeadline color={headline.color} testId="job-headline">{headline.text}</ErpHeadline></Box>}
      <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={6} mb={4}>
        <ProgressBar label="Pieces" unit="Pcs" total={job.pieces} testId="job-progress" parts={[
          { key: "received", label: "received", value: job.received ?? 0, color: "green" },
          { key: "lost", label: "process loss", value: job.processLoss ?? 0, color: "red" },
        ]} />
        <ProgressBar label="Operation Cards" total={job.steps.total} testId="steps-progress" parts={[
          { key: "completed", label: "completed", value: byStatus.completed ?? 0, color: "green" },
          { key: "running", label: "in progress", value: byStatus.work_in_progress ?? 0, color: "orange" },
          { key: "held", label: "on hold", value: byStatus.on_hold ?? 0, color: "yellow" },
        ]} />
      </Grid>
      <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(5, 1fr)" }} gap={6} pt={4} borderTop="1px solid" borderColor="border.default" data-testid="job-figures">
        <Figure label="To make" value={`${formatNumber(job.pieces)} Pcs`} />
        <Figure label="Received" value={formatNumber(job.received ?? 0)} />
        <Figure label="Process loss" value={formatNumber(job.processLoss ?? 0)} tone={job.processLoss ? "indicator.red.fg" : undefined} testId="job-loss" />
        <Figure label="Accepted by QC" value={formatNumber(job.qc?.accepted ?? 0)} />
        <Figure label="Rejected by QC" value={formatNumber(job.qc?.rejected ?? 0)} tone={job.qc?.rejected ? "indicator.red.fg" : undefined} />
      </Grid>
    </ErpCard>
  );

  const details = (
    <Box>
      <ErpSection title="Job">
        <ErpFields columns={[
          [
            { label: "Job Card", value: job.number },
            { label: "Customer", value: job.customers.join(", ") },
            { label: "Product", value: productNames },
            { label: "Press", value: job.press },
          ],
          [
            { label: "Pieces to make", value: `${formatNumber(job.pieces)} Pcs` },
            { label: "Good sheets", value: formatNumber(job.sheets) },
            { label: "Sheets from store", value: `${formatNumber(job.paperSheets)} (cut ${job.paperCut})` },
            { label: "Paper", value: job.paperName },
            { label: "Actual start", value: job.actualStart ? shortWhen(job.actualStart) : "Not started", testId: "job-actual-start" },
            { label: "Actual end", value: job.actualEnd ? shortWhen(job.actualEnd) : "" },
            { label: "Lead time", value: job.leadMinutes ? (job.leadMinutes >= 1440 ? `${formatNumber(Math.round(job.leadMinutes / 144) / 10)} days` : `${formatNumber(Math.round(job.leadMinutes / 6) / 10)} hours`) : "" },
          ],
        ]} />
      </ErpSection>
      <ErpSection title="What it makes">
        <ErpGrid testId="job-products" rows={job.products} rowKey={(p, i) => `${p.sobNumber}-${i}`} columns={[
          { key: "sobNumber", label: "SOB" }, { key: "orderNumber", label: "Order" }, { key: "productName", label: "Product" },
          { key: "ups", label: "UPS", isNumeric: true }, { key: "pieces", label: "Pieces", isNumeric: true, render: (p) => formatNumber(p.pieces) },
          { key: "stopped", label: "", render: (p) => (
            <Flex gap={2} align="center" justify="flex-end">
              {p.stopped && <Text as="span" fontSize="xs" color="indicator.red.fg">{`Stopped: ${p.stopped.reason}`}</Text>}
              {mayChange && job.products.length > 1 && ["not_started", "in_process", "stopped"].includes(status) && (
                <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setStopping(p)} data-testid={`product-${p.stopped ? "resume" : "stop"}-${p.sobNumber}`}>{p.stopped ? "Resume" : "Stop…"}</Text>
              )}
            </Flex>
          ) },
        ]} />
      </ErpSection>
      <ErpSection title="Reprints" hidden={!job.reprints?.length}>
        <ErpGrid testId="job-reprints" rows={job.reprints ?? []} rowKey={(r) => r._id ?? r.id} columns={[
          { key: "at", label: "Asked", render: (r) => formatDate(r.at) }, { key: "sheets", label: "Sheets", isNumeric: true, render: (r) => formatNumber(r.sheets) },
          { key: "reason", label: "Reason", render: (r) => `${r.reason}${r.note ? ` (${r.note})` : ""}` },
          { key: "mr", label: "Its MR", render: (r) => (r.mrNumber ? `${r.mrNumber} · ${String(r.mrStatus ?? "").replace(/_/g, " ")}` : "") },
        ]} />
      </ErpSection>
      <ErpSection title="Frozen at close" hidden={!job.closure}
        right={job.closure && <Text fontSize="xs" color="fg.subtle">{`Closed ${formatDate(job.closure.at)}${job.closure.by ? ` by ${job.closure.by}` : ""}`}</Text>}>
        <ClosureFigures figures={job.closure?.figures} testId="job-closure" />
      </ErpSection>
      <ErpSection title="In its work in process" hidden={!job.wip?.length}>
        <ErpGrid testId="job-wip" rows={job.wip ?? []} rowKey={(w, i) => `${w.itemName}-${w.batch}-${i}`} columns={[
          { key: "itemName", label: "Material" }, { key: "batch", label: "Batch", render: (w) => w.batch || "—" },
          { key: "quantity", label: "Quantity", isNumeric: true, render: (w) => `${formatNumber(w.quantity)} ${w.uom}` },
        ]} />
      </ErpSection>
      <ErpSection title={status === "open" ? "Ready to submit?" : "Check at submit"} collapsible defaultOpen
        right={job.submitted && <Text fontSize="xs" color="fg.subtle">{`Submitted ${formatDate(job.submitted.at)}${job.submitted.by ? ` by ${job.submitted.by}` : ""}`}</Text>}>
        {job.submitted?.warningReason && status !== "open" && <Text fontSize="sm" color="fg.muted" mb={2}>{`Warning accepted: ${job.submitted.warningReason}`}</Text>}
        {checks && <CheckList items={checks} testId={status === "open" ? "submit-check" : "submitted-check"} />}
      </ErpSection>
    </Box>
  );

  const operations = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="operation-cards">
      {job.operations.length === 0 ? <Text fontSize="sm" color="fg.subtle">Its Operation Cards are made when it is submitted to production, one for each step of its routing.</Text> : (
        <ErpGrid rows={job.operations} rowTestId={(o) => `opc-${o.seq}`} onRowClick={(o) => navigate(`/admin/manufacturing/operation-cards/${o._id ?? o.id}`)} columns={[
          { key: "number", label: "Operation Card", render: (o) => <Text as="span" fontWeight="medium">{o.number}</Text> },
          { key: "label", label: "Operation", render: (o) => [o.label, o.side, o.sobNumber, o.kind === "corrective" ? "corrective" : o.kind === "rework" ? "rework" : null].filter(Boolean).join(" · ") },
          { key: "machine", label: "Workstation", render: (o) => o.machineName || (o.outside ? "Outside" : "—") },
          { key: "in", label: "For quantity", isNumeric: true, render: (o) => `${formatNumber(o.plannedIn)} ${o.unitIn}` },
          { key: "allowance", label: "Waste allowed", isNumeric: true, render: (o) => formatNumber(o.allowance) },
          { key: "out", label: "Gives", isNumeric: true, render: (o) => `${formatNumber(o.plannedOut)} ${o.unitOut}` },
          { key: "minutes", label: "Minutes", isNumeric: true, render: (o) => (o.setupMinutes || o.runMinutes ? formatNumber(Math.round((o.setupMinutes ?? 0) + (o.runMinutes ?? 0))) : "") },
          { key: "booked", label: "Booked", render: (o) => (o.plannedStart ? <Text as="span" fontSize="xs" whiteSpace="nowrap">{`${shortWhen(o.plannedStart)} – ${shortWhen(o.plannedEnd)}`}</Text> : <Text as="span" fontSize="xs" color="fg.subtle">—</Text>) },
          { key: "status", label: "Status", render: (o) => <IndicatorPill type="operationCard" doc={o} /> },
        ]} />
      )}
    </Box>
  );

  const activity = (
    <Box px={{ base: 3, md: 5 }} py={4}>
      <ErpTimeline testId="job-activity" when={(at) => timeAgo(at)}
        items={[...(trail?.history || [])].reverse().map((h, i) => ({ key: `${h.at}-${i}`, by: h.by, text: historyWords(h).replace(/^(\w)/, (c) => c.toLowerCase()), at: h.at, detail: h.reason || undefined }))} />
    </Box>
  );

  const ask = asking ? ASKS[asking] : null;
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${job.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={job.number}
        indicator={<span data-testid="job-status"><IndicatorPill type="job" doc={job} /></span>}
        subtitle={[job.customers.join(", "), productNames].filter(Boolean).join(" · ")}
        primary={primary}
        menus={[{ label: "Status", items: statusMenu }, { label: "Create", items: createMenu }]}
        more={[{ label: "Open Job Card", onClick: () => navigate(`/admin/job-card-generate/view/${id}`) }, { label: "Reload", onClick: reload }]}
        busy={busy}
      />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="job-sidebar"
          groups={[
            { label: "Material", count: conn.mrs.length + conn.issues.length, empty: "No MR yet",
              action: mayIssue ? { label: "+ Issue", onClick: start } : undefined,
              items: [
                ...conn.mrs.map((m) => ({ key: idOf(m), label: m.number, sub: "Material Requisition", status: { type: "mr", doc: { mrStatus: m.status } }, to: `/admin/inventory/material-requisition/${idOf(m)}` })),
                ...conn.issues.map((i) => ({ key: idOf(i), label: i.number, sub: "Material Issue", status: { type: "issue", doc: { issueStatus: i.status } }, to: `/admin/inventory/material-issue/${idOf(i)}` })),
              ] },
            { label: "Production", count: conn.operationCards + live(conn.receipts).length, empty: "Its Operation Cards come with Submit to production",
              action: mayFinish ? { label: "+ Receipt", onClick: () => setFinishing(true) } : undefined,
              items: [
                ...(conn.operationCards ? [{ key: "opc", label: "Operation Cards", count: conn.operationCards, to: `/admin/manufacturing/operation-cards?q=${encodeURIComponent(job.number)}` }] : []),
                ...(conn.receipts ?? []).map((r) => ({ key: idOf(r), label: r.number, sub: `Production Receipt · ${formatNumber(r.pieces)} pcs`, status: { type: "productionReceipt", doc: r }, to: `/admin/manufacturing/receipts/${idOf(r)}` })),
              ] },
            { label: "Quality", count: live(job.qc?.checks).length, empty: "Nothing inspected yet",
              items: (job.qc?.checks ?? []).map((c) => ({ key: idOf(c), label: c.number, sub: `${formatNumber(c.accepted)} accepted · ${formatNumber(c.rejected)} rejected`, status: { type: "fgQualityCheck", doc: c }, to: `/admin/manufacturing/quality/${idOf(c)}` })) },
            { label: "Job work", count: (conn.challans ?? []).length || undefined,
              items: (conn.challans ?? []).map((c) => ({ key: idOf(c), label: c.number, sub: "Job Work Challan", status: { type: "jobWork", doc: c }, to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
            { label: "Downtime", count: (conn.downtime ?? []).length || undefined,
              items: (conn.downtime ?? []).map((d) => ({ key: idOf(d), label: d.number, status: { type: "downtime", doc: d }, to: `/admin/manufacturing/downtime/${idOf(d)}` })) },
            { label: "Came from", items: [
              ...flow.map((d) => ({ key: idOf(d), label: `${d.label || d.number || ""}`, sub: stepOf(d.docType)?.name ?? d.docType, to: stepOf(d.docType)?.page ? stepOf(d.docType).page(idOf(d)) : undefined })),
              { key: "jc", label: job.number, sub: "Job Card (its plan)", to: `/admin/job-card-generate/view/${id}` },
            ] },
          ]}
          meta={metaOf(trail, { by: null, at: null }).map((m) => ({ key: m.key, text: `${m.text}${m.at ? ` · ${timeAgo(m.at)}` : ""}` }))}
        />
        <Box flex="1" minW={0} w="100%">
          {dashboard}
          <ErpCard>
            <DocTabs stickyTop="64px" tabs={[
              { key: "details", label: "Details", content: details },
              { key: "operations", label: `Operation Cards${job.operations.length ? ` (${job.operations.length})` : ""}`, content: operations },
              { key: "material", label: "Required Items", content: <Box px={{ base: 3, md: 5 }} py={4}><JobMaterials jobCardId={id} /></Box> },
              { key: "cost", label: "Cost", content: <JobCostSheet jobId={id} jobStatus={status} /> },
              { key: "activity", label: "Activity", content: activity },
            ]} />
          </ErpCard>
        </Box>
      </Flex>
      <FinishDialog isOpen={finishing} onClose={() => setFinishing(false)} job={job} onSave={finish} busy={busy} />
      <FieldsDialog isOpen={!!reprinting} onClose={() => setReprinting(null)} title={`Reprint on ${job.number}`} testId="reprint-dialog" busy={busy} saveLabel="Ask the reprint"
        prompt="Their paper and inks go on a supplementary MR for the store's review; its finished steps open again for their second pass, keeping what they counted."
        fields={[
          { key: "sheets", label: "Printing sheets to reprint", type: "number", min: 1, required: true },
          { key: "reasonId", label: "Why", type: "select", required: true, placeholder: reprinting?.reasons?.length ? "Choose" : "No reprint reasons set up", options: (reprinting?.reasons ?? []).map((r) => [r._id ?? r.id, r.label]) },
          { key: "note", label: "Note", type: "textarea" },
        ]}
        check={(v) => (Number(v.sheets) > 0 && Number.isInteger(Number(v.sheets)) ? "" : "Whole sheets, more than 0")} onSave={reprint} />
      <ReasonDialog isOpen={!!stopping} title={stopping?.stopped ? `Resume ${stopping?.productName}?` : `Stop ${stopping?.productName} on ${job.number}?`}
        prompt={stopping?.stopped ? "Its cancelled steps are open again and its pieces asked again." : "Its own untouched steps are cancelled and its pieces are asked no more; the sheet steps go on for the others."}
        placeholder={stopping?.stopped ? "Why (e.g. the client wants it after all)" : "Why (e.g. the client cancelled its order)"} confirmLabel={stopping?.stopped ? "Resume" : "Stop product"} colorScheme={stopping?.stopped ? "blue" : "red"} closeLabel="Not now" onConfirm={stopOrResume} onClose={() => setStopping(null)} />
      <CloseJobDialog isOpen={closing} onClose={() => setClosing(false)} job={job} onSave={close} busy={busy} />
      <ReasonDialog
        isOpen={!!ask} title={ask?.title ?? ""} prompt={asking === "submit" ? check?.warnings.join(". ") : ask?.prompt} colorScheme={ask?.color}
        placeholder={ask?.placeholder} confirmLabel={ask?.confirm} closeLabel="Not now" onConfirm={answer} onClose={() => setAsking(null)}
      >
        {asking === "leftovers" && (
          <Box mb={3} data-testid="leftovers-form">
            {(job.wip ?? []).map((w) => <Text key={`${w.itemName}-${w.batch}`} fontSize="xs" color="fg.muted">{`${formatNumber(w.quantity)} ${w.uom} ${w.itemName}${w.batch ? ` (${w.batch})` : ""}`}</Text>)}
            <FormControl mt={2}>
              <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Back to</FormLabel>
              <Select size="sm" value={returnTo} onChange={(e) => setReturnTo(e.target.value)} aria-label="Back to">
                <option value="stock">The store it came from (usable)</option>
                <option value="quarantine">Quarantine (blocked: damaged)</option>
              </Select>
            </FormControl>
          </Box>
        )}
      </ReasonDialog>
    </Box>
  );
}
