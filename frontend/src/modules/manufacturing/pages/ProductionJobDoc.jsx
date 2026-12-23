import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, Grid, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { FLOW_STEPS, metaOf, useDocTrail } from "../../order/components/DocTrail";
import CloseJobDialog, { ClosureFigures } from "../components/CloseJobDialog";
import FieldsDialog from "../components/FieldsDialog";
import ReconciliationTab from "../components/ReconciliationTab";
import DocTabs from "../../../shared/doc/DocTabs";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { PriorityBadge, PriorityDialog } from "../components/PriorityParts";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";
import useInventoryEnums from "../../inventory/hooks/useInventoryEnums";

const STATE = { block: ["✕", "indicator.red.fg", 0], warn: ["!", "indicator.orange.fg", 1], ok: ["✓", "indicator.green.fg", 2] };
const ASKS = {
  submit: { title: "Send it as it stands?", placeholder: "Why it goes as it stands (e.g. the die comes before printing ends)", confirm: "Send for material issue", color: "blue" },
  withdraw: { title: "Take it back to open?", placeholder: "Why (e.g. press 1 is down this week)", confirm: "Back to open", color: "red", prompt: "Its Operation Cards are cancelled; it can be corrected and submitted again. Refused while material is out with it." },
  stop: { title: "Stop this job?", placeholder: "Why (e.g. client payment pending)", confirm: "Stop", color: "red", prompt: "No material goes to it and none of its steps is entered until it is opened again. What its MRs hold in the store is freed meanwhile, and held again when it is opened." },
  reopenClosed: { title: "Re-open this closed job?", placeholder: "Why (e.g. the client wants 2,000 more)", confirm: "Re-open", color: "blue", prompt: "Its MRs hold their stock again and its cancelled Operation Cards are open again. A job closed short comes back stopped: Re-open it from there." },
  unreserve: { title: "Unreserve its stock?", placeholder: "Why (e.g. another job needs the board first)", confirm: "Unreserve", color: "red", prompt: "Its MR lines give up the stock they hold now (each keeps only goods bought for it). Reserve Stock puts them back in the queue, behind the jobs holding now." },
  leftovers: { title: "Return its leftovers?", placeholder: "Why (e.g. job closed short, 40 sheets not needed)", confirm: "Return", color: "blue", prompt: "Everything still in its work in process goes back to the store on the issue slip it came on. While the job goes on its MR asks for it again; a completed or closed job's asks for nothing more." },
};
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

/** Minutes as ERPNext's Lead Time reads: "2 d 3 h 10 m" (none: "-") */
const leadWords = (minutes) => {
  if (minutes === null || minutes === undefined) return "-";
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [d ? `${d} d` : "", h ? `${h} h` : "", m || (!d && !h) ? `${m} m` : ""].filter(Boolean).join(" ");
};

/**
 * ERPNext's Work Order progress (W9): one bar of what it makes, split into Produced (pieces received), Process Loss
 * (what its last receipt found short) and Pending (the rest); then Actual Start, Actual End and Lead Time
 */
function WorkOrderProgress({ job }) {
  const toMake = Number(job.toMake ?? job.pieces ?? 0);
  const produced = Number(job.received ?? 0);
  const loss = Number(job.processLoss ?? 0);
  const pending = Math.max(0, toMake - produced - loss);
  const whole = Math.max(toMake, produced + loss, 1);
  const parts = [
    { key: "produced", label: "Produced", qty: produced, color: "indicator.green.fg" },
    { key: "loss", label: "Process Loss", qty: loss, color: "indicator.red.fg" },
    { key: "pending", label: "Pending", qty: pending, color: "gray.300" },
  ];
  return (
    <Box data-testid="job-progress">
      <Flex h="10px" borderRadius="full" overflow="hidden" bg="gray.100" role="img"
        aria-label={`Produced ${produced} of ${toMake}, process loss ${loss}, pending ${pending}`}>
        {parts.filter((p) => p.qty > 0).map((p) => <Box key={p.key} w={`${(p.qty / whole) * 100}%`} bg={p.color} data-testid={`job-progress-${p.key}`} />)}
      </Flex>
      <Flex gap={5} mt={2} wrap="wrap">
        {parts.map((p) => (
          <Flex key={p.key} align="center" gap={1.5}>
            <Box w="8px" h="8px" borderRadius="full" bg={p.color} />
            <Text fontSize="xs" color="fg.muted">{`${p.label}: ${formatNumber(p.qty)} of ${formatNumber(toMake)} Pcs`}</Text>
          </Flex>
        ))}
      </Flex>
      <Box mt={3}>
        <ErpFields columns={[
          [{ label: "Produced Qty", value: `${formatNumber(produced)} Pcs` }, { label: "Process Loss Qty", value: `${formatNumber(loss)} Pcs` }],
          [{ label: "Actual Start Date", value: job.actualStart ? formatDateTime(job.actualStart) : "-" }, { label: "Actual End Date", value: job.actualEnd ? formatDateTime(job.actualEnd) : "-" }],
          [{ label: "Lead Time", value: leadWords(job.leadMinutes) }],
        ]} />
      </Box>
    </Box>
  );
}

/**
 * A Job Card in production (backend/docs/manufacturing-erp-flow.md F2/F3; ERPNext: the Work Order form, owner 2026-11-13:
 * the global ERP's screens). The page head: the job, its status pill, Status ▾ (Stop, Back to open), Create ▾ (Material
 * Issue) and the one primary action (Submit to production, Start, Re-open). On the right its connections (its MRs,
 * Material Issues, Shop Floor, receipts, job work, downtime). The form: its dashboard (its stage bar, what stands, its progress), then the tabs in the order of the work (owner
 * 2026-11-17): Overview (the job, what it makes, its check), Material (required items, its work in process, its MRs and
 * issues), Operation Cards, Output & Quality (its receipts and checks), Cost and Activity
 */
export default function ProductionJobDoc() {
  const { id } = useParams();
  // View reads only; Edit shows the next-step button on top (owner 2026-11-17: as the Job Sheet list's View and Edit)
  const editing = useLocation().pathname.includes("/manufacturing/jobs/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError, showSuccess, showWarning } = useCustomToast();
  // With its receipt state (owner 2026-12-02): Send to Production Receipt once every process is complete, or its open draft
  const { doc: job, extra, error: failed, reload } = useFlowDoc(`/production-jobs/${id}`, { also: [`/production-jobs/${id}/receipt-state`] });
  const [priorityOpen, setPriorityOpen] = useState(false);
  const receiptState = extra?.[0] ?? null;
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [asking, setAsking] = useState(null);
  const [closing, setClosing] = useState(false);
  const [returnTo, setReturnTo] = useState("stock");
  // Where leftovers go back to: Master › Reasons' words, the ones offered; the chosen one, else the first
  const targets = useInventoryEnums().offered("issueReturnTargets");
  const backTo = targets.some((o) => o.value === returnTo) ? returnTo : targets[0]?.value || returnTo;
  const [reprinting, setReprinting] = useState(null);
  const [stopping, setStopping] = useState(null);
  // The step whose story is shown (none: where it stands now)
  const [viewedStep, setViewedStep] = useState(null);
  // Plan on machines: its From (ERPNext: the Work Order's Planned Start Date)
  const [planning, setPlanning] = useState(false);
  // A step reached or undone (sent, back to open): its story shows where it stands now
  useEffect(() => { setViewedStep(null); }, [job?.status]);

  if (failed) return <DocNotFound name="Job" backTo="/admin/manufacturing/jobs" backLabel="Back to Work Orders" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="job" />;

  // Nothing is left to change on a completed or closed job (its Re-open is a rare step, in Edit's Status ▾)
  // Closing and re-opening a closed job have their own right (owner 2026-11-22)
  const mayCloseJobs = hasPermission("productionJob_close");
  const mayEdit = (hasPermission("jobcardgenerate_update") || mayCloseJobs) && (!["completed", "closed"].includes(job.status) || (job.status === "closed" && !!job.reopenClosedAllowed && mayCloseJobs));
  const mayChange = editing && hasPermission("jobcardgenerate_update");
  const { status } = job;
  const check = job.check;
  const blocked = !!check && check.blocks.length > 0;
  // A warning is asked about once, on Send (its reason is kept); never shown as text on the page (owner 2026-12-04)
  const warns = !!check && check.warnings.length > 0;
  // Each action carries the version this page loaded (__v): one made on a copy someone else changed since is refused
  // with the Reload message, never applied over their change
  const post = (path, body, done, words, opts) => act(() => apiClient.post(`/production-jobs/${id}/${path}`, { ...(body ?? {}), __v: job.__v }), done, words, opts);
  // What the machines took and what they did not, with why (bug 1: the steps not booked were never told)
  const tellPlan = (out, title) => {
    const plan = out?.data?.plan;
    if (!plan) return;
    const booked = plan.booked?.length ?? 0;
    if (plan.skipped?.length) showWarning(`${title}: ${plan.skipped.length} ${plan.skipped.length === 1 ? "step" : "steps"} not booked`, plan.skipped.map((x) => `${x.number}: ${x.why}`).join(". "));
    else showSuccess(title, `${booked} ${booked === 1 ? "step" : "steps"} booked on their workstations`);
  };
  const submit = async (reason) => {
    const out = await post("submit", reason ? { reason } : {}, `${job.number} sent: its draft Material Issue waits on Issue Material`, "Not sent");
    tellPlan(out, `${job.number} planned`);
  };
  const plan = async (v) => {
    const out = await post("plan", { from: v.from ? String(v.from).replace("T", " ") : null }, null, "Not planned");
    if (out) { setPlanning(false); tellPlan(out, `${job.number} planned`); }
  };
  const answer = async (reason) => {
    const kind = asking;
    if (kind === "submit") tellPlan(await post("submit", { reason }, `${job.number} sent: its draft Material Issue waits on Issue Material`, "Not sent", { rethrow: true }), `${job.number} planned`);
    else if (kind === "withdraw") await post("withdraw", { reason }, `${job.number} is open again`, "Not taken back", { rethrow: true });
    else if (kind === "stop") await post("stop", { reason }, `${job.number} stopped`, "Not stopped", { rethrow: true });
    else if (kind === "reopenClosed") await post("reopen-closed", { reason }, `${job.number} re-opened`, "Not re-opened", { rethrow: true });
    else if (kind === "unreserve") await post("unreserve", { reason }, { title: "Stock unreserved", message: `${job.number}: its MR lines no longer hold stock` }, "Not unreserved", { rethrow: true });
    else if (kind === "leftovers") await post("return-leftovers", { reason, returnTo: backTo },"Leftovers returned", "Not returned", { rethrow: true });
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
  // A return posts stock: the store's right too (as a return on the Material Issue page)
  const mayReturn = mayChange && hasPermission("materialIssue_issue") && hasLeftovers && ["in_process", "completed", "closed"].includes(status);
  // ERPNext's Return Components (owner 2026-12-02): on a Completed or Closed Work Order, its button on the page itself
  const mayReturnDone = hasPermission("jobcardgenerate_update") && hasPermission("materialIssue_issue") && hasLeftovers && ["completed", "closed"].includes(status);
  // Owner 2026-12-02 (ERPNext: Finish makes a draft Manufacture entry): once every process is complete the Work Order shows
  // Send to Production Receipt, which makes the receipt as a draft (checked and Submitted on its page); nothing by itself
  const openDraft = receiptState?.openDraft ?? null;
  const mayReceive = hasPermission("jobcardgenerate_update") && status === "in_process" && (!!openDraft || !!receiptState?.productionFinished);
  const sendToReceipt = async () => {
    const made = await act(() => apiClient.post(`/production-jobs/${id}/receipt-draft`, { __v: job.__v }), { title: "Production Receipt", message: "A draft receipt is made: check its pieces, then Submit (nothing moves until then)" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/receipts/edit/${made.data._id ?? made.data.id}`);
  };
  const receiveButton = !mayReceive ? undefined : openDraft
    ? { label: `Open ${openDraft.number}`, onClick: () => navigate(`/admin/manufacturing/receipts/edit/${openDraft._id ?? openDraft.id}`) }
    : { label: "Send to Production Receipt", onClick: sendToReceipt, isLoading: busy };
  const mayReopenClosed = editing && mayCloseJobs && status === "closed" && !!job.reopenClosedAllowed;
  const mayClose = editing && mayCloseJobs && CLOSABLE.includes(status);
  // A completed job is closed after its closing check (owner 2026-12-14): its leftovers go back first, then Close job
  const closeDone = mayCloseJobs && status === "completed" && !hasLeftovers ? { label: "Close job", onClick: () => setClosing(true), isLoading: busy } : undefined;

  // On an open job its next step is always there (owner 2026-11-17); not ready, it says what is missing and shows the check
  const notReady = () => { setViewedStep(1); showError("Not ready to send", check.blocks.join(". ")); };
  const primary = mayChange && status === "open" ? { label: "Send for material issue", onClick: () => (blocked ? notReady() : warns ? setAsking("submit") : submit()), isLoading: busy }
    : mayChange && status === "stopped" ? { label: "Re-open", onClick: () => post("reopen", {}, `${job.number} opened again`, "Not opened"), isLoading: busy }
      : receiveButton ? receiveButton
        : mayReturnDone ? { label: "Return Components", onClick: () => setAsking("leftovers"), isLoading: busy }
          : closeDone;
  const statusMenu = mayChange ? [
    { label: "Stop…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("stop") },
    { label: "Back to open…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("withdraw") },
    { label: "Reprint…", hidden: status !== "in_process", onClick: openReprint },
    { label: "Plan on machines…", hidden: !["not_started", "in_process"].includes(status), onClick: () => setPlanning(true) },
    // ERPNext's Stock Reservation group (BUILD-PLAN Phase 4)
    { label: "Unreserve Stock…", danger: true, hidden: !(["not_started", "in_process", "stopped"].includes(status) && (job.stockReservation?.lines ?? []).some((l) => l.approved && !l.released && l.reserved > 0)), onClick: () => setAsking("unreserve") },
    { label: "Reserve Stock", hidden: !(job.stockReservation?.lines ?? []).some((l) => l.released), onClick: () => post("reserve", {}, { title: "Stock reserved", message: `${job.number}: its lines hold stock again, behind the jobs holding now` }, "Not reserved") },
    { label: "Close…", danger: true, hidden: !mayClose, onClick: () => setClosing(true) },
    // Material sent back while it still runs (rare; ERPNext only once it is completed or closed: decision 17)
    { label: "Return Components…", hidden: !(mayReturn && status === "in_process"), onClick: () => setAsking("leftovers") },
    { label: "Re-open…", hidden: !mayReopenClosed, onClick: () => setAsking("reopenClosed") },
  ] : [];
  const conn = job.connections ?? { mrs: [], issues: [], operationCards: 0 };
  const idOf = (x) => x._id ?? x.id;
  const productNames = [...new Set(job.products.map((p) => p.productName))].join(", ");
  // A cancelled Job Card never went to the floor: it stands at its first step, drawn cancelled
  const cancelled = status === "cancelled";
  const sent = status !== "open" && !cancelled;
  // Its Order, SOB and Job Sheet: the nearest of each kind above it in its flow
  const madeFrom = ["OR", "SOB", "JS"].flatMap((type) => {
    const up = (trail?.flow ?? []).filter((f) => f.depth < 0 && f.docType === type && f.status !== "cancelled");
    const nearest = Math.max(...up.map((f) => f.depth));
    const step = FLOW_STEPS.find((x) => x.type === type);
    return up.filter((f) => f.depth === nearest).map((f) => ({ key: f._id, label: f.label || f.number, sub: step.name, to: step.page(f._id) }));
  });
  const made = metaOf(trail, { by: null, at: null }).find((m) => m.key === "created") ?? metaOf(trail, { by: null, at: null })[0];

  // Its three steps (owner 2026-11-17): Open, Ready (its check passes), Sent for material issue (the last; a draft
  // Material Issue then waits on 2 Issue Material). What happens after is on the stage pages, not here: past its last
  // step (in process, stopped, completed, closed) every step is done and the status pill alone says where it is (ERP
  // deep dive 2026-12-22: a closed job read "Sent for material issue ← Current")
  const pastSteps = ["in_process", "stopped", "completed", "closed"].includes(status);
  const current = pastSteps ? 4 : sent ? 3 : blocked || cancelled ? 1 : 2;
  const steps = [
    cancelled ? { step: 1, label: "Cancelled", status: "rejected" } : { step: 1, label: "Open", status: "open" },
    { step: 2, label: "Ready", status: "ready" },
    { step: 3, label: "Sent for material issue", status: "sent" },
  ];
  const viewed = viewedStep ?? Math.min(current, 3);
  const issues = (conn.issues ?? []).filter((i) => i.status !== "cancelled");
  // Like inventory (owner 2026-12-14): where the job goes on is always one button on top. Sent for material issue: its
  // draft Material Issue; in production: the Shop Floor
  const draftIssue = issues.find((i) => i.status === "draft");
  const toFloor = { label: "Open on Shop Floor", onClick: () => navigate(`/admin/manufacturing/shop-floor/${id}`) };
  const nextStep = status === "not_started" ? (draftIssue ? { label: `Open ${draftIssue.number}`, onClick: () => navigate(`/admin/inventory/material-issue/edit/${idOf(draftIssue)}`) } : toFloor)
    : status === "in_process" ? toFloor : undefined;
  const stepInfo = {
    1: (
      <Box data-testid="step-info-open">
        <Text fontSize="sm" color="fg.muted">{made?.text ? `${made.text}${made.at ? ` · ${formatDate(made.at)}` : ""}` : "Made from its Job Card."}</Text>
        <Text fontSize="sm" color={blocked ? "indicator.orange.fg" : "fg.muted"} mt={1} mb={blocked ? 2 : 0}>{blocked ? "Not ready yet: what is missing is marked ✕ below." : "Its check passes."}</Text>
        {blocked && check?.items && <CheckList items={check.items} testId="submit-check" />}
      </Box>
    ),
    2: (
      <Box data-testid="step-info-ready">
        {!sent && check?.items && <CheckList items={check.items} testId="submit-check" />}
        {sent && (
          <>
            {job.submitted?.checks && <CheckList items={job.submitted.checks} testId="submitted-check" />}
          </>
        )}
      </Box>
    ),
    3: (
      <Box data-testid="step-info-sent">
        {!sent ? <Text fontSize="sm" color="fg.muted">Not sent yet. Send for material issue makes a draft Material Issue of its MR; it waits on Issue Material for the store.</Text> : (
          <>
            <Text fontSize="sm" color="fg.muted" mb={2}>{`Sent${job.submitted?.at ? ` ${formatDate(job.submitted.at)}` : ""}${job.submitted?.by ? ` by ${job.submitted.by}` : ""}.`}</Text>
            {issues.length === 0 ? <Text fontSize="sm" color="fg.subtle">No Material Issue: nothing was left to send from the store.</Text> : (
              <ErpGrid testId="job-issues" rows={issues} rowKey={idOf} onRowClick={(i) => navigate(`/admin/inventory/material-issue/${idOf(i)}`)} columns={[
                { key: "number", label: "Material Issue", render: (i) => <Text as="span" fontWeight="medium">{i.number}</Text> },
                { key: "status", label: "Status", render: (i) => <IndicatorPill type="issue" doc={{ issueStatus: i.status }} /> },
              ]} />
            )}
          </>
        )}
      </Box>
    ),
  };

  // A line only when it says what to do that the pill and the button on top do not (ERP deep dive 2026-12-22: each
  // fact once): sent, in production or cancelled, the pill and the next-step button say it all; why it closed is on
  // its Closure section
  const wipLeft = (job.wip ?? []).length > 0;
  const headline = status === "open"
    ? (blocked ? { color: "orange", text: `Not ready: ${check.blocks.join(". ")}` } : { color: "blue", text: "Ready: send it for material issue." })
    : status === "stopped" ? { color: "red", text: `Stopped${job.stopped?.reason ? `: ${job.stopped.reason}` : ""}. Re-open it to go on.` }
      : status === "closed" ? (wipLeft ? { color: "blue", text: "Material is left in its work in process: Return Components sends it back to the store." } : null)
        // Its pieces received for good (2026-11-26: it still said "goes on from 2 Issue Material" once done)
        : status === "completed" ? { color: "green", text: wipLeft ? "Return Components sends what is left in its work in process back to the store, then Close job." : "Close job once its FG QC is done and nothing is left open." }
        : null;

  const ask = asking ? ASKS[asking] : null;
  const opRows = job.operationRows ?? [];
  const unbooked = opRows.filter((o) => o.bookingNote && !["Completed", "Cancelled"].includes(o.status));
  const dt = (v) => (v ? formatDateTime(v) : "-");
  const qtyIn = (n, unit) => `${formatNumber(n)}${unit ? ` ${unit}` : ""}`;
  return (
    <Box bg="white" minH="100%">
      <Helmet><title>{`${job.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={job.number}
        indicator={<Flex gap={2} align="center"><span data-testid="job-status"><IndicatorPill type="job" doc={job} /></span><PriorityBadge priority={job.priority} size="xs" testId="job-priority-badge" /></Flex>}
        subtitle={[job.customers.join(", "), productNames].filter(Boolean).join(" · ")}
        primary={(editing ? primary : receiveButton ?? (mayReturnDone ? { label: "Return Components", onClick: () => setAsking("leftovers"), isLoading: busy } : closeDone)) ?? nextStep}
        secondary={!editing && mayEdit ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${id}`) }] : []}
        menus={editing ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="job-dashboard">
          {/* Its own steps; each opens what happened there (owner 2026-11-17: the bar is touchable) */}
          <Box data-testid="job-steps" data-step={current} data-viewed={viewed}>
            <StatusFlowStepper steps={steps} currentStep={current} currentStatus={status === "cancelled" ? "cancelled" : status}
              onStepClick={(st) => setViewedStep(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewedStep} />
          </Box>
          <Box mt={3} p={3} bg="bg.subtle" borderRadius="md" data-testid="step-info">
            <Text fontSize="xs" fontWeight="semibold" color="#4C585B" mb={2}>{steps[viewed - 1].label}</Text>
            {stepInfo[viewed]}
          </Box>
          {headline && <Box mt={4}><ErpHeadline color={headline.color} testId="job-headline">{headline.text}</ErpHeadline></Box>}
          {job.lateWarning && <Box mt={2}><ErpHeadline color="orange" testId="job-late">{job.lateWarning}</ErpHeadline></Box>}
          {unbooked.length > 0 && <Box mt={2}><ErpHeadline color="orange" testId="job-unbooked">{`${unbooked.length} ${unbooked.length === 1 ? "step" : "steps"} not booked: ${unbooked.map((o) => `${o.number} (${o.operation}): ${o.bookingNote}`).join("; ")}`}</ErpHeadline></Box>}
        </ErpCard>
        <ErpCard>
          {/* The Work Order 360° (owner 2026-12-20, plan.txt §17): its overview, its whole balance, everything that happened */}
          <DocTabs stickyTop="64px" tabs={[
            { key: "overview", label: "Overview", content: (
              <>
          <ErpSection title="Work Order details">
            <ErpFields columns={[
              // Its number, customer and product are in the head above (said once)
              [
                { label: "Press", value: job.press },
                { label: "Paper", value: job.paperName },
              ],
              [
                { label: "Pieces to make", value: `${formatNumber(job.pieces)} Pcs` },
                { label: "Good sheets", value: formatNumber(job.sheets) },
                { label: "Sheets from store", value: `${formatNumber(job.paperSheets)} (cut ${job.paperCut})` },
              ],
            ]} />
          </ErpSection>
          <ErpSection title="Time">
            <ErpFields columns={[
              [{ label: "Planned Start Date", value: dt(job.plannedStartDate) }, { label: "Planned End Date", value: dt(job.plannedEndDate) }],
              [
                { label: "Expected Delivery Date", value: job.expectedDeliveryDate ? formatDate(job.expectedDeliveryDate) : "-" },
                // Its priority on the floor (owner 2026-12-02): every machine's queue puts its cards by it
                { label: "Priority", value: (
                  <Box data-testid="job-priority">
                    <Flex align="center" gap={2} wrap="wrap">
                      <PriorityBadge priority={job.priority} showNormal size="xs" />
                      {hasPermission("jobcardgenerate_update") && !["completed", "closed", "cancelled"].includes(job.status) && (
                        <Button size="xs" variant="outline" onClick={() => setPriorityOpen(true)} data-testid="job-priority-change">Change priority</Button>
                      )}
                    </Flex>
                    {job.priorityReason && <Text mt={1} fontSize="xs" color="fg.subtle">{`${job.priorityReason}${job.prioritySetBy ? ` · ${job.prioritySetBy}` : ""}${job.prioritySetAt ? `, ${formatDateTime(job.prioritySetAt)}` : ""}`}</Text>}
                  </Box>
                ) },
              ],
            ]} />
          </ErpSection>
          <ErpSection title="Progress">
            <WorkOrderProgress job={job} />
          </ErpSection>
          <ErpSection title="Operations" hidden={!opRows.length}>
            <ErpGrid testId="job-operations" rows={opRows} rowKey={(o) => o.id} onRowClick={(o) => navigate(`/admin/manufacturing/operation-cards/${o.id}`)} columns={[
              { key: "operation", label: "Operation", render: (o) => <Text as="span" fontWeight="medium">{`${o.operation}${o.side ? ` (${o.side})` : ""}`}</Text> },
              { key: "workstation", label: "Workstation", render: (o) => o.workstation || o.workstationType || "-" },
              { key: "status", label: "Status" },
              // Each step counts in its own unit (sheets until die cutting, pieces after): the unit on every figure
              { key: "completedQty", label: "Completed Qty", isNumeric: true, render: (o) => qtyIn(o.completedQty, o.unit) },
              { key: "processLossQty", label: "Process Loss Qty", isNumeric: true, render: (o) => qtyIn(o.processLossQty, o.unit) },
              { key: "pendingQty", label: "Pending Qty", isNumeric: true, render: (o) => qtyIn(o.pendingQty, o.unit) },
              { key: "plannedStartTime", label: "Planned Start Time", render: (o) => (o.plannedStartTime ? formatDateTime(o.plannedStartTime)
                // A step done or cancelled needs no booking; one done outside is the job worker's
                : ["Completed", "Cancelled"].includes(o.status) ? "-" : o.workstation === "Job worker" || /outside|job work/i.test(o.bookingNote ?? "") ? "Job work"
                  : <Text as="span" fontSize="xs" color="indicator.orange.fg">{o.bookingNote || "Not booked"}</Text>) },
              { key: "plannedEndTime", label: "Planned End Time", render: (o) => dt(o.plannedEndTime) },
              { key: "timeInMins", label: "Time (mins)", isNumeric: true, render: (o) => formatNumber(o.timeInMins) },
              { key: "actualStartTime", label: "Actual Start Time", render: (o) => dt(o.actualStartTime) },
              { key: "actualEndTime", label: "Actual End Time", render: (o) => dt(o.actualEndTime) },
            ]} />
          </ErpSection>
          <ErpSection title="Stock Reservation" hidden={!job.stockReservation?.lines?.length}
            right={job.stockReservation?.status ? <IndicatorPill label={job.stockReservation.status} color={job.stockReservation.status === "Stock Reserved" ? "green" : "orange"} testId="job-reservation" /> : <Text fontSize="xs" color="fg.subtle">Nothing held</Text>}>
            <ErpGrid testId="job-reservation-lines" rows={(job.stockReservation?.lines ?? []).filter((l) => l.approved)} rowKey={(l) => l.lineId} columns={[
              { key: "itemName", label: "Item" }, { key: "mrNumber", label: "MR" },
              { key: "toIssue", label: "Still to Issue", isNumeric: true, render: (l) => `${formatNumber(l.toIssue)} ${l.uom}` },
              { key: "reserved", label: "Reserved Qty", isNumeric: true, render: (l) => formatNumber(l.reserved) },
              { key: "issued", label: "Delivered Qty", isNumeric: true, render: (l) => formatNumber(l.issued) },
              { key: "status", label: "Status", render: (l) => <IndicatorPill label={l.status} color={{ Reserved: "green", Delivered: "green", "Partially Delivered": "blue", "Partially Reserved": "orange", Unreserved: "red", "Not Reserved": "red" }[l.status] ?? "gray"} /> },
            ]} />
          </ErpSection>
          <ErpSection title="Required Items" hidden={!(job.requiredItems ?? []).length}>
            <ErpGrid testId="job-required-items" rows={job.requiredItems ?? []} rowKey={(r) => r.itemId} columns={[
              { key: "itemCode", label: "Item Code" }, { key: "itemName", label: "Item Name" },
              { key: "requiredQty", label: "Required Qty", isNumeric: true, render: (r) => `${formatNumber(r.requiredQty)} ${r.uom}` },
              { key: "transferredQty", label: "Transferred Qty", isNumeric: true, render: (r) => formatNumber(r.transferredQty) },
              { key: "consumedQty", label: "Consumed Qty", isNumeric: true, render: (r) => formatNumber(r.consumedQty) },
              { key: "returnedQty", label: "Returned Qty", isNumeric: true, render: (r) => formatNumber(r.returnedQty) },
              { key: "availableQtyAtSourceWarehouse", label: "Available Qty at Source Warehouse", isNumeric: true, render: (r) => `${formatNumber(r.availableQtyAtSourceWarehouse)} (${r.sourceWarehouse})` },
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
            right={job.closure && <Text fontSize="xs" color="fg.subtle" data-testid="job-closed-why">{`Closed ${formatDate(job.closure.at)}${job.closure.by ? ` by ${job.closure.by}` : ""}${job.closure.reason ? `: ${job.closure.reason}` : ""}`}</Text>}>
            <ClosureFigures figures={job.closure?.figures} testId="job-closure" />
          </ErpSection>
              </>
            ) },
            { key: "reconciliation", label: "Reconciliation", hidden: !sent, content: <ReconciliationTab jobId={id} /> },
            { key: "activity", label: "Activity", content: <DocTimeline docId={id} testId="job-activity" /> },
          ]} />
        </ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its MRs, Material Issues, floor, receipts, job work, downtime */}
        <ErpSidebar side="right" testId="job-connections" groups={[
          // Where it came from (ERP deep dive 2026-12-22: back and forward on every page, as ERPNext's Connections)
          { label: "Made from", empty: "-", items: madeFrom },
          { label: "MRs", empty: "None yet", items: (conn.mrs ?? []).map((m) => ({ key: idOf(m), label: m.number, sub: String(m.status ?? "").replace(/_/g, " "), to: `/admin/inventory/material-requisition/${idOf(m)}` })) },
          { label: "Material Issues", empty: "None yet", items: issues.map((i) => ({ key: idOf(i), label: i.number, sub: String(i.status ?? "").replace(/_/g, " "), to: `/admin/inventory/material-issue/${idOf(i)}` })) },
          { label: "Shop Floor", items: sent ? [{ key: "floor", label: `${conn.operationCards ?? 0} Operation Cards`, to: `/admin/manufacturing/shop-floor/${id}` }] : [], empty: "Not on the floor yet" },
          { label: "Receipts", items: (conn.receipts ?? []).map((r) => ({ key: idOf(r), label: r.number, sub: String(r.status ?? "").replace(/_/g, " "), to: `/admin/manufacturing/receipts/${idOf(r)}` })) },
          { label: "Job Work", items: (conn.challans ?? []).map((c) => ({ key: idOf(c), label: c.number, sub: String(c.status ?? "").replace(/_/g, " "), to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
          { label: "Downtime", items: (conn.downtime ?? []).map((d) => ({ key: idOf(d), label: d.number, sub: d.status === "running" ? "down now" : String(d.status ?? "").replace(/_/g, " "), to: `/admin/manufacturing/downtime/${idOf(d)}` })) },
        ]} />
      </Flex>
      <FieldsDialog isOpen={!!reprinting} onClose={() => setReprinting(null)} title={`Reprint on ${job.number}`} testId="reprint-dialog" busy={busy} saveLabel="Ask the reprint"
        prompt="Their paper and inks go on a supplementary MR for the store's review; its finished steps open again for their second pass, keeping what they counted."
        fields={[
          { key: "sheets", label: "Printing sheets to reprint", type: "number", min: 1, required: true },
          { key: "reasonId", label: "Why", type: "select", required: true, placeholder: reprinting?.reasons?.length ? "Choose" : "No reprint reasons set up", options: (reprinting?.reasons ?? []).map((r) => [r._id ?? r.id, r.label]) },
          { key: "note", label: "Note", type: "textarea" },
        ]}
        check={(v) => (Number(v.sheets) > 0 && Number.isInteger(Number(v.sheets)) ? "" : "Whole sheets, more than 0")} onSave={reprint} />
      <FieldsDialog isOpen={planning} onClose={() => setPlanning(false)} title={`Plan ${job.number} on machines`} testId="plan-dialog" busy={busy} saveLabel="Plan"
        prompt="Its steps not started are booked from this time on their workstations' working time, after the step before each (Time Between Operations apart). Steps that find no free time within the Capacity Planning days are named."
        initial={{ from: job.plannedStartLocal ?? "" }}
        fields={[{ key: "from", label: "From", type: "datetime-local", required: true }]}
        check={(v) => (v.from ? "" : "Give the date and time to plan from")} onSave={plan} />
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
              <Select size="sm" value={backTo} onChange={(e) => setReturnTo(e.target.value)} aria-label="Back to">
                {targets.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </FormControl>
          </Box>
        )}
      </ReasonDialog>
      <PriorityDialog job={{ id, number: job.number, priority: job.priority, status: job.status }} isOpen={priorityOpen} onClose={() => setPriorityOpen(false)} onDone={() => reload()} />
    </Box>
  );
}
