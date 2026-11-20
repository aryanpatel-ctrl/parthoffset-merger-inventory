import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, IndicatorPill } from "../../../shared/erp";
import { metaOf, useDocTrail } from "../../order/components/DocTrail";
import EntryDialog from "../components/EntryDialog";
import FieldsDialog from "../components/FieldsDialog";
import StartDialog from "../components/StartDialog";
import ProcessQcDialog from "../components/ProcessQcDialog";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { ChallanDialog } from "../components/JobWorkDialogs";
import { DocSteps, useEditing } from "../components/JobSheetParts";

/** A date and time, short: 16 Nov, 08:00 */
const when = (at) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
/** HH:MM:SS of seconds (ERPNext: the Job Card's timer) */
const clock = (sec) => [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), Math.floor(sec % 60)].map((n) => String(n).padStart(2, "0")).join(":");
/** The timer's seconds now: what its runs measured when read, and the run going on since */
function useTimer(timer) {
  const [now, setNow] = useState(Date.now());
  const [readAt, setReadAt] = useState(Date.now());
  useEffect(() => { setReadAt(Date.now()); }, [timer]);
  useEffect(() => {
    if (!timer?.running) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timer?.running]);
  if (!timer) return 0;
  return (timer.seconds ?? timer.minutes * 60) + (timer.running ? Math.max(0, (now - readAt) / 1000) : 0);
}
const minutesOf = (r) => (r.makeReadyMinutes || r.runningMinutes ? formatNumber((r.makeReadyMinutes ?? 0) + (r.runningMinutes ?? 0)) : "");
const idOf = (x) => x._id ?? x.id;
const words = (s) => String(s ?? "").replace(/_/g, " ");
/** A plain link to another document's page */
const Go = ({ to, children }) => <Link as={RouterLink} to={to} color="fg.link">{children}</Link>;
/** Plain links, one after another */
const Links = ({ items }) => (items.length ? <Flex wrap="wrap" columnGap={3} rowGap={1}>{items.map((i) => <Go key={i.key} to={i.to}>{i.label}</Go>)}</Flex> : null);
/** Its own steps (owner 2026-11-17): Open, In progress (on hold drawn red), Completed; a cancelled card Open, Cancelled */
const STEP_OF = { open: 1, work_in_progress: 2, on_hold: 2, completed: 3, cancelled: 2 };

/**
 * An Operation Card (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card form): one step of a job in
 * production. View (its plain address) reads only, with Edit while it can still change; Edit (owner 2026-11-17: as the
 * Work Order) has its one next step on top (New entry; Complete or Resume on its machine), Status ▾ (its machine's
 * other timer step, reverse the latest entry, its booking) and Create ▾ (what is made from it). The body: its own status bar, each step's story under it, its
 * headline; tabs Details (the step as planned, its job and source, what was made from it), Entries, Activity
 */
export default function OperationCardDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const { doc: card, error: failed, reload } = useFlowDoc(`/operation-cards/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [confirm, confirmDialog] = useConfirm();
  const [entering, setEntering] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [asking, setAsking] = useState(null);
  const [completing, setCompleting] = useState(false);
  const seconds = useTimer(card?.time?.timer);

  if (failed) return <DocNotFound name="Operation Card" backTo="/admin/manufacturing/operation-cards" backLabel="Back to Operation Cards" error={failed} onRetry={reload} />;
  if (!card) return <DocLoading name="Operation Card" />;

  const mayEnter = hasPermission("jobcardgenerate_update");
  const mayChange = editing && mayEnter;
  // A cancelled card is done with; a completed one may still have its last entry reversed or be checked
  const mayEdit = mayEnter && card.status !== "cancelled";
  const t = card.totals;
  const live = card.rows.filter((r) => !r.reversed);
  const jobId = idOf(card.job);
  const jobRunning = card.job.status === "in_process";
  const save = async (entry) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/entries`, entry), `${card.number}: entry saved`, "Entry not saved")) setEntering(false);
  };
  const reverse = async (reason) => {
    await act(() => apiClient.post(`/operation-cards/${id}/reverse`, { reason }), `${card.number}: its latest entry is reversed`, "Not reversed", { rethrow: true });
    setReversing(false);
  };
  // F11: a corrective card (rework at a step) or a rework of rejected finished goods
  const kind = card.kind ?? "step";
  const toReceive = kind === "rework" ? Math.max(0, t.good - (card.reworkReceived ?? 0)) : 0;
  const corrective = async (v) => {
    const made = await act(() => apiClient.post(`/operation-cards/${id}/corrective`, { quantity: Number(v.quantity), note: v.note }), "Corrective card made", "Not made");
    if (made) { setAsking(null); navigate(`/admin/manufacturing/operation-cards/edit/${made.data._id}`); }
  };
  // F12: booked on its machine by hand, or the booking taken off
  const book = async (v) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/book`, { start: v.start }), "Booked", "Not booked")) setAsking(null);
  };
  const unbook = async () => {
    if (!(await confirm({ title: `Take ${card.number} off its machine?`, text: "Its booked time is freed on the planning board; it is booked again when planned.", action: "Take it off" }))) return;
    await act(() => apiClient.post(`/operation-cards/${id}/unbook`, {}), "Booking taken off", "Not taken off");
  };
  const receiveRework = async (v) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/rework-receipt`, { quantity: Number(v.quantity || 0), final: !!v.final }), "Reworked pieces received", "Not received");
    if (done) { setAsking(null); navigate(`/admin/manufacturing/receipts/${done.data._id}`); }
  };
  // Start / Pause / Resume / Complete on its machine (ERPNext: the Job Card's Start Job, Pause Job, Resume Job, Complete Job)
  const timer = card.time?.timer ?? { running: false, runs: 0 };
  const liveCard = !["completed", "cancelled"].includes(card.status);
  const onMachine = mayChange && jobRunning && liveCard && !!card.machineId && !card.outside;
  const paused = !timer.running && timer.runs > 0;
  const startIt = async (body) => {
    setAsking(null);
    await act(() => apiClient.post(`/operation-cards/${id}/start`, body), paused ? `${card.number} resumed` : `${card.number} started`, "Not started");
  };
  const pauseIt = () => act(() => apiClient.post(`/operation-cards/${id}/pause`, {}), `${card.number} paused`, "Not paused");
  const completeIt = async (entry) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/complete`, entry), `${card.number}: entry saved`, "Not saved")) setCompleting(false);
  };
  // Its job not in process: New entry is still there (owner 2026-11-17), and says why it cannot be entered now
  const jobWhy = card.job.status === "not_started" ? `Its job ${card.job.number} is not started: its material is not issued yet (2 Issue Material).`
    : card.job.status === "stopped" ? `Its job ${card.job.number} is stopped: open it again first.`
      : `Its job ${card.job.number} is ${words(card.job.status)}: its steps are entered while it is in process.`;
  const notReady = (why = jobWhy) => showError("Not now", why);
  // A finished rework card's next step: its reworked pieces come in (while its job is in process; else it says why)
  const receiveNext = mayChange && kind === "rework" && !liveCard && card.status !== "cancelled" && (toReceive > 0 || card.status === "completed");
  const receiveWhy = `Its job ${card.job.number} is ${words(card.job.status)}: reworked pieces come in while it is in process.`;
  // The one next step on top (owner 2026-11-17); its machine's other timer step is in Status ▾
  const primary = !mayChange ? undefined
    : onMachine && timer.running ? { label: "Complete", onClick: () => setCompleting(true) }
      : onMachine && paused ? { label: "Resume", onClick: () => setAsking("start") }
        : liveCard ? { label: "New entry", onClick: () => (jobRunning ? setEntering(true) : notReady()) }
          : receiveNext ? { label: "Receive reworked pieces", onClick: () => (jobRunning ? setAsking("receive") : notReady(receiveWhy)) } : undefined;
  const secondary = editing ? [] : [{ label: "Edit", hidden: !mayEdit, onClick: () => navigate(`/admin/manufacturing/operation-cards/edit/${id}`) }];
  const statusMenu = [
    { label: "Pause", hidden: !onMachine || !timer.running, onClick: pauseIt },
    { label: "Complete", hidden: !onMachine || !paused, onClick: () => setCompleting(true) },
    { label: "Start on its machine", hidden: !onMachine || timer.running || paused, onClick: () => setAsking("start") },
    { label: "Reverse the latest entry…", danger: true, hidden: live.length === 0 || card.status === "cancelled", onClick: () => setReversing(true) },
    { label: "Book on its machine…", hidden: !card.machineId || !liveCard, onClick: () => setAsking("book") },
    { label: "Take the booking off", hidden: !card.plannedStart || !liveCard, onClick: unbook },
  ];
  const createMenu = [
    { label: "In-process quality check", hidden: card.status === "cancelled", onClick: () => setAsking("quality") },
    { label: "Downtime Entry", hidden: card.status === "cancelled", onClick: () => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`) },
    { label: "Job Work Challan", hidden: !jobRunning || !card.outside || !liveCard, onClick: () => setAsking("challan") },
    { label: "Corrective Operation Card", hidden: !jobRunning || kind !== "step" || card.status === "cancelled", onClick: () => setAsking("corrective") },
    // Not twice: when receiving is the next step it is the button on top
    { label: "Receipt of reworked pieces", hidden: !jobRunning || kind !== "rework" || card.status === "cancelled" || receiveNext, onClick: () => setAsking("receive") },
  ];
  const headline = kind === "corrective" && card.status !== "cancelled" && card.status !== "completed" ? { color: "yellow", text: `Corrective card: reworks ${formatNumber(card.plannedIn)} ${card.unitIn} of ${card.corrects?.number ?? "a step"}${card.note ? ` (${card.note})` : ""}. It feeds no step.` }
    : kind === "rework" && card.status !== "cancelled" ? { color: "yellow", text: `Rework of ${formatNumber(card.reworkOf?.quantity ?? card.plannedIn)} pieces rejected on ${card.reworkOf?.checkNumber ?? "a QC check"}${card.note ? ` (${card.note})` : ""}: ${formatNumber(t.good)} reworked, ${formatNumber(card.reworkReceived ?? 0)} received again.` }
    : card.status === "cancelled" ? { color: "red", text: "Cancelled: its job went back to open." }
    : card.status === "completed" ? { color: "green", text: `Completed: ${formatNumber(t.good)} good, ${formatNumber(t.waste + t.notAccounted)} waste${card.time?.minutes ? ` in ${formatNumber(card.time.minutes)} minutes` : ""}. It takes no more.` }
    : timer.running && jobRunning ? { color: "orange", text: `Running on ${card.machineName}${timer.operator ? ` by ${timer.operator}` : ""} since ${when(timer.runningSince)}: Pause stops its timer, Complete enters what it gave.` }
    : paused && jobRunning ? { color: "blue", text: `On hold: paused at ${clock(seconds)}${timer.operator ? ` (${timer.operator})` : ""}. Resume goes on; Complete enters what it gave in that time.` }
      : card.job.status !== "in_process" ? { color: card.job.status === "stopped" ? "red" : "orange", text: jobWhy }
      // Owner 2026-11-19: a step not started yet starts on its own material and tools
      : card.readiness && !card.readiness.ready ? { color: "orange", text: `Can't start yet. Waiting for: ${card.readiness.waiting.join("; ")}.` }
        : { color: t.available > 0 ? "blue" : "yellow", text: t.available > 0 ? `Ready for ${formatNumber(t.available)} more ${card.unitIn}: ${card.source.label.toLowerCase()} gave ${formatNumber(card.source.given)}, ${formatNumber(t.taken)} taken so far.` : `Waiting: ${card.source.label.toLowerCase()} gave ${formatNumber(card.source.given)}, all of it taken. Enter more once it gives more.` };

  // Its own steps and each one's story (owner 2026-11-17)
  const current = STEP_OF[card.status] ?? 1;
  const cancelled = card.status === "cancelled";
  const steps = cancelled ? [{ step: 1, label: "Open", status: "open" }, { step: 2, label: "Cancelled", status: "cancelled" }] : [
    { step: 1, label: "Open", status: "open" },
    { step: 2, label: card.status === "on_hold" ? "On hold" : "In progress", status: card.status === "on_hold" ? "on_hold" : "work_in_progress" },
    { step: 3, label: "Completed", status: "completed" },
  ];
  const made = metaOf(trail, { by: null, at: null })[0];
  // Its cancelling, from its history: who, when, why
  const cancelledHow = cancelled ? [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c.field === "status" && c.to === "cancelled")) ?? null : null;
  const sourceId = card.source._id ?? card.source.id;
  const finalRow = [...live].reverse().find((r) => r.final);
  const wasted = t.waste + t.notAccounted;
  const stepInfo = {
    1: (
      <Box data-testid="opc-step-open" fontSize="sm" color="fg.muted">
        <Text>Made from its job <Go to={`/admin/manufacturing/jobs/${jobId}`}>{card.job.number}</Go>{made?.at ? `, ${made.text.replace(/^Made/, "made")} · ${formatDate(made.at)}` : ""}.</Text>
        <Text mt={1}>{`For ${formatNumber(card.plannedIn)} ${card.unitIn}, ${formatNumber(card.allowance)} waste allowed. ${card.source.label} gave ${formatNumber(card.source.given)}; ${formatNumber(t.taken)} taken, ${formatNumber(t.available)} it may take now.`}</Text>
      </Box>
    ),
    2: cancelled ? (
      <Box data-testid="opc-step-cancelled" fontSize="sm" color="fg.muted">
        <Text>{`Cancelled${cancelledHow?.by ? ` by ${cancelledHow.by}` : ""}${cancelledHow?.at ? ` · ${formatDate(cancelledHow.at)}` : ""}${cancelledHow?.reason ? `: ${cancelledHow.reason}` : "."} It takes no entry.`}</Text>
      </Box>
    ) : (
      <Box data-testid="opc-step-progress" fontSize="sm" color="fg.muted">
        <Text>{live.length ? `${live.length} ${live.length === 1 ? "entry" : "entries"} so far: ${formatNumber(t.good)} good, ${formatNumber(wasted)} waste${card.time?.minutes ? `, ${formatNumber(card.time.minutes)} minutes` : ""}.` : "No entry yet."}</Text>
        {t.overWaste && <Text mt={1} color="indicator.red.fg">{`Over its waste allowance of ${formatNumber(card.allowance)}.`}</Text>}
        {card.status === "on_hold" && <Text mt={1}>{`On hold: its run on the machine is paused at ${clock(seconds)}.`}</Text>}
      </Box>
    ),
    3: (
      <Box data-testid="opc-step-completed" fontSize="sm" color="fg.muted">
        <Text>{`Completed${card.time?.completedAt ? ` ${when(card.time.completedAt)}` : ""}${finalRow?.by ? ` by ${finalRow.by}` : ""}${finalRow ? ` (its final entry, ${finalRow.rowNo})` : ""}: ${formatNumber(t.good)} good, ${formatNumber(wasted)} waste.`}</Text>
      </Box>
    ),
  };

  // What was made from it, as plain links (its checks, corrective cards, job work, downtime)
  const stops = card.downtime ?? [];
  const qcWord = (q) => (q.status === "cancelled" ? "Cancelled" : q.result === "rejected" ? "Rejected" : "Accepted");
  const madeFrom = [
    { label: "In-process checks", testId: "opc-sidebar-quality", items: (card.qualityChecks ?? []).map((q) => ({ key: idOf(q), label: `${q.number} (${qcWord(q)})`, to: `/admin/manufacturing/in-process-checks/${idOf(q)}` })) },
    { label: "Corrective cards", testId: "opc-correctives", items: (card.correctives ?? []).map((c) => ({ key: idOf(c), label: `${c.number} (${words(c.status)})`, to: `/admin/manufacturing/operation-cards/${idOf(c)}` })) },
    { label: "Job Work Challans", testId: "opc-challans", items: (card.challans ?? []).map((c) => ({ key: idOf(c), label: `${c.number} (${words(c.status)})`, to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
    { label: "Downtime", testId: "opc-downtime", items: stops.map((d) => ({ key: idOf(d), label: `${d.number} (${d.reason}, ${formatNumber(d.minutes)} min)`, to: `/admin/manufacturing/downtime/${idOf(d)}` })) },
  ].filter((g) => g.items.length);

  const details = (
    <Box>
      <ErpSection title="Operation">
        <ErpFields columns={[
          [
            { label: "Operation", value: card.label },
            { label: "Job", value: <Go to={`/admin/manufacturing/jobs/${jobId}`}>{card.job.number}</Go> },
            { label: "Product (SOB)", value: card.sobNumber },
            { label: "Workstation", value: card.machineId && !card.outside ? <Go to={`/admin/manufacturing/machines/${card.machineId}`}>{card.machineName ?? "Its machine"}</Go> : card.machineName || (card.outside ? "Outside" : "") },
            { label: "Booked", value: card.plannedStart ? `${when(card.plannedStart)} – ${when(card.plannedEnd)}` : "Not booked", testId: "opc-booked" },
            { label: "Actual start", value: card.time?.startedAt ? when(card.time.startedAt) : "Not started" },
            { label: "Actual end", value: card.time?.completedAt ? when(card.time.completedAt) : "" },
          ],
          [
            { label: `For quantity (${card.unitIn})`, value: formatNumber(card.plannedIn) },
            { label: "Waste allowed", value: formatNumber(card.allowance) },
            { label: `Gives (${card.unitOut})`, value: formatNumber(card.plannedOut) },
            { label: "Planned minutes", value: card.setupMinutes || card.runMinutes ? formatNumber(Math.round((card.setupMinutes ?? 0) + (card.runMinutes ?? 0))) : "" },
            { label: "Total time (minutes)", value: formatNumber(card.time?.minutes ?? 0), testId: "opc-total-time" },
          ],
        ]} />
      </ErpSection>
      <ErpSection title="Its source">
        <ErpFields columns={[
          [{ label: "Takes from", value: sourceId ? <Go to={`/admin/manufacturing/operation-cards/${sourceId}`}>{card.source.label}</Go> : card.source.label }, { label: "It gave", value: formatNumber(card.source.given) }],
          [{ label: "Taken so far", value: formatNumber(t.taken) }, { label: "May take now", value: formatNumber(t.available), testId: "opc-available" }],
        ]} />
      </ErpSection>
      <ErpSection title="Made from it" hidden={!madeFrom.length} testId="opc-made">
        <ErpFields columns={[madeFrom.map((g) => ({ label: g.label, value: <Links items={g.items} />, testId: g.testId }))]} />
      </ErpSection>
    </Box>
  );

  const entries = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-entries">
      <ErpGrid rows={card.rows} rowKey={(r) => r.rowNo} rowTestId={(r) => `entry-${r.rowNo}`} empty="No entry yet: New entry types what the step did in a shift." columns={[
        { key: "date", label: "Date", render: (r) => <Text as="span" textDecoration={r.reversed ? "line-through" : undefined}>{formatDate(r.entryDate)}</Text> },
        { key: "shift", label: "Shift", render: (r) => r.shiftName || "" },
        { key: "machine", label: "Workstation", render: (r) => r.machineName || "" },
        { key: "operator", label: "Operator", render: (r) => r.operatorName || "" },
        { key: "minutes", label: "Minutes", isNumeric: true, render: minutesOf },
        { key: "good", label: "Good", isNumeric: true, render: (r) => formatNumber(r.good) },
        { key: "waste", label: "Waste", isNumeric: true, render: (r) => formatNumber(r.waste + r.notAccounted) },
        { key: "final", label: "Final", render: (r) => (r.final ? "Yes" : "") },
        { key: "by", label: "By", render: (r) => (r.reversed ? <Text as="span" color="indicator.red.fg">{`Reversed: ${r.reversed.reason}`}</Text> : r.by || "") },
      ]} />
      {live.some((r) => r.waste_lines.length || r.materials.length) && (
        <Box mt={4} fontSize="sm" color="fg.muted">
          {live.filter((r) => r.waste_lines.length || r.materials.length).map((r) => (
            <Text key={r.rowNo}>{`Entry ${r.rowNo}: ${[...r.waste_lines.map((w) => `${formatNumber(w.quantity)} ${w.reason} (${w.phase === "make_ready" ? "make-ready" : "running"})`), ...r.materials.map((m) => `${formatNumber(m.quantity)} ${m.uom} ${m.itemName} used`)].join(", ")}`}</Text>
          ))}
        </Box>
      )}
    </Box>
  );

  const activity = <DocTimeline docId={id} testId="opc-activity" />;

  return (
    <Box bg="bg.subtle" minH="100%">
      {confirmDialog}
      <Helmet><title>{`${card.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={card.number}
        indicator={<span data-testid="opc-status"><IndicatorPill type="operationCard" doc={card} /></span>}
        subtitle={[card.label, card.job.number, card.machineName].filter(Boolean).join(" · ")}
        primary={primary}
        secondary={secondary}
        aside={(timer.running || paused) && <Text fontFamily="mono" fontSize="lg" fontWeight="semibold" color={timer.running ? "indicator.orange.fg" : "fg.subtle"} data-testid="opc-timer" px={2}>{clock(seconds)}</Text>}
        menus={mayChange ? [{ label: "Status", items: statusMenu }, { label: "Create", items: createMenu }] : []}
        busy={busy}
      />
      <Box px={{ base: 3, md: 5 }} py={4} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="opc-dashboard">
          {/* Its own status bar (owner 2026-11-17): Open → In progress → Completed, on hold drawn red (a cancelled card: Open →
              Cancelled); a step reached opens its story */}
          <DocSteps steps={steps} current={current} info={stepInfo} testId="opc-steps" stopped={card.status === "on_hold" || cancelled} />
          <Box mt={4}><ErpHeadline color={headline.color} testId="opc-headline">{headline.text}</ErpHeadline></Box>
        </ErpCard>
        <ErpCard>
          <DocTabs stickyTop="64px" tabs={[
            { key: "details", label: "Details", content: details },
            { key: "entries", label: `Entries${live.length ? ` (${live.length})` : ""}`, content: entries },
            { key: "activity", label: "Activity", content: activity },
          ]} />
        </ErpCard>
      </Box>
      <FieldsDialog isOpen={asking === "corrective"} onClose={() => setAsking(null)} title={`Corrective Operation Card for ${card.number}`} testId="corrective-dialog" busy={busy} saveLabel="Make card"
        prompt={`Rework at this step (${card.label}): it takes only what it reworks and feeds no step.`}
        fields={[{ key: "quantity", label: `${card.unitOut} to rework`, type: "number", min: 1, required: true }, { key: "note", label: "Why", type: "textarea", required: true, placeholder: "e.g. ink set-off on 20 sheets" }]}
        check={(v) => (Number(v.quantity) > 0 ? (String(v.note ?? "").trim().length < 5 ? "Say why (5 characters or more)" : "") : "How many?")} onSave={corrective} />
      <ChallanDialog isOpen={asking === "challan"} onClose={() => setAsking(null)} opcId={id} busy={busy} onSave={async (body) => {
        const madeChallan = await act(() => apiClient.post(`/job-work/opc/${id}`, body), "Sent to the job worker", "Not sent");
        if (madeChallan) { setAsking(null); navigate(`/admin/manufacturing/job-work/edit/${madeChallan.data._id}`); }
      }} />
      <FieldsDialog isOpen={asking === "book"} onClose={() => setAsking(null)} title={`Book ${card.number} on ${card.machineName ?? "its machine"}`} testId="book-dialog" busy={busy} saveLabel="Book"
        prompt="It takes its planned minutes of the machine's working time from then (its shifts, working days and holidays); never over another card's booking."
        fields={[{ key: "start", label: "Start", type: "text", required: true, placeholder: "YYYY-MM-DDTHH:mm", hint: "The plant's local time, e.g. 2026-11-23T08:00" }]}
        check={(v) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v.start ?? "")) ? "" : "A date and time like 2026-11-23T08:00")} onSave={book} />
      <FieldsDialog isOpen={asking === "receive"} onClose={() => setAsking(null)} title={`Receive reworked pieces: ${card.number}`} testId="rework-receive-dialog" busy={busy} saveLabel="Receive"
        prompt={`${formatNumber(toReceive)} reworked pieces may come in again, waiting for their QC. The last receipt sends what was not reworked back to quarantine.`}
        initial={{ quantity: String(toReceive) }}
        fields={[{ key: "quantity", label: "Pieces", type: "number", min: 0 }, { key: "final", label: "The last: what was not reworked goes back to quarantine", type: "checkbox" }]}
        check={(v) => (Number(v.quantity || 0) > toReceive ? `At most ${toReceive}` : !Number(v.quantity) && !v.final ? "How many come in?" : "")} onSave={receiveRework} />
      <EntryDialog isOpen={entering} onClose={() => setEntering(false)} card={card} onSave={save} busy={busy} />
      {completing && <EntryDialog isOpen onClose={() => setCompleting(false)} card={card} onSave={completeIt} busy={busy} title={`Complete: ${card.number} · ${card.label}`} initial={{ runningMinutes: String(Math.round(seconds / 60)) }} />}
      {asking === "quality" && <ProcessQcDialog cardId={id} onClose={() => setAsking(null)} busy={busy} onSave={async (body) => {
        if (await act(() => apiClient.post(`/process-quality-checks/opc/${id}`, body), "Quality check saved", "Not saved")) setAsking(null);
      }} />}
      {asking === "start" && <StartDialog card={card} resume={paused} operatorId={timer.operatorId ?? ""} onClose={() => setAsking(null)} onStart={startIt} busy={busy} />}
      <ReasonDialog isOpen={reversing} title="Reverse the latest entry?" prompt="Its good and waste come off the step, and any floor stock it used goes back. Refused once the next step took what it gave."
        placeholder="Why (e.g. wrong count typed)" confirmLabel="Reverse" colorScheme="red" closeLabel="Not now" onConfirm={reverse} onClose={() => setReversing(false)} />
    </Box>
  );
}
