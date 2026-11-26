import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, HStack, Link, Text } from "@chakra-ui/react";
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
import PauseDialog from "../components/PauseDialog";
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

  if (failed) return <DocNotFound name="Operation Card" backTo="/admin/manufacturing/shop-floor" backLabel="Back to Shop Floor" error={failed} onRetry={reload} />;
  if (!card) return <DocLoading name="Operation Card" />;

  const mayEnter = hasPermission("jobcardgenerate_update");
  const mayChange = editing && mayEnter;
  // A cancelled card is done with; a completed one may still have its last entry reversed or be checked
  const mayEdit = mayEnter && card.status !== "cancelled";
  const t = card.totals;
  const live = card.rows.filter((r) => !r.reversed);
  const jobId = idOf(card.job);
  const jobRunning = card.job.status === "in_process";
  // Its in-process quality check (owner 2026-11-21; ERPNext: Quality Inspection Required): once it gave something, what it
  // gave waits for an accepted check; the check opens by itself after an entry while it is not accepted
  const qc = card.check ?? { required: false, state: "none", holds: false, source: null };
  // The check is made by who holds its right (owner 2026-11-22: apart from entering production)
  const qcOpen = (qc.state === "pending" || qc.state === "rejected") && hasPermission("processQc_decide");
  const checkNext = (done) => { if (done?.data?.check?.required && done.data.check.state !== "accepted" && hasPermission("processQc_decide")) setAsking("quality"); };
  const save = async (entry) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/entries`, entry), `${card.number}: entry saved`, "Entry not saved");
    if (done) { setEntering(false); checkNext(done); }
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
  const paused = !timer.running && timer.runs > 0;
  const startIt = async (body) => {
    setAsking(null);
    await act(() => apiClient.post(`/operation-cards/${id}/start`, body), paused ? `${card.number} resumed` : `${card.number} started`, "Not started");
  };
  // Pause asks why (owner 2026-11-21): a machine reason records a downtime, ended by Resume
  const pauseIt = async (body) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/pause`, body), body.reasonId ? `${card.number} paused: ${card.machineName ?? "its machine"} is down` : `${card.number} paused`, "Not paused")) setAsking(null);
  };
  const completeIt = async (entry) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/complete`, entry), `${card.number}: entry saved`, "Not saved");
    if (done) { setCompleting(false); checkNext(done); }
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
  // A step on a machine (owner 2026-11-21): its console below holds Start, Pause, Resume, Complete and its downtime; once
  // it runs on the machine (running or paused) the console's buttons are its next step, else New entry types it at the desk
  const consoled = !!card.machineId && !card.outside && card.status !== "cancelled";
  // An outside step (owner 2026-11-26): its next step is its job work: QC what came back, Submit its draft, Send to job
  // worker what the step before gave, else open what is out; a desk entry stays in Status ▾ for the odd case
  const work = card.jobWork ?? [];
  const qcWaiting = work.find((c) => c.waitingQc > 0);
  const draftOut = work.find((c) => c.status === "draft");
  const awayNow = work.find((c) => ["sent", "partly_received"].includes(c.status));
  const openChallan = (c) => navigate(`/admin/manufacturing/job-work/edit/${idOf(c)}`);
  const outsideNext = card.outside && liveCard && jobRunning ? (
    qcWaiting ? { label: `QC what came back (${qcWaiting.number})`, onClick: () => openChallan(qcWaiting) }
      : draftOut ? { label: `Submit draft ${draftOut.number}`, onClick: () => openChallan(draftOut) }
        : t.available > 0 ? { label: "Send to job worker", onClick: () => setAsking("challan") }
          : awayNow ? { label: `Open ${awayNow.number}`, onClick: () => openChallan(awayNow) } : null) : null;
  const primary = !mayChange ? undefined
    : outsideNext ? outsideNext
    : consoled && liveCard && (timer.running || paused) ? undefined
      // A step off the machines waiting for its check: the check is its next step
      : !consoled && qcOpen ? { label: "Quality check", onClick: () => setAsking("quality") }
        : liveCard ? { label: "New entry", onClick: () => (jobRunning ? setEntering(true) : notReady()) }
          : receiveNext ? { label: "Receive reworked pieces", onClick: () => (jobRunning ? setAsking("receive") : notReady(receiveWhy)) } : undefined;
  const secondary = editing ? [] : [{ label: "Edit", hidden: !mayEdit, onClick: () => navigate(`/admin/manufacturing/operation-cards/edit/${id}`) }];
  const statusMenu = [
    // An outside step's desk entry, for the odd case outside its job work (owner 2026-11-26)
    { label: "New entry at the desk…", hidden: !card.outside || !liveCard || !outsideNext, onClick: () => (jobRunning ? setEntering(true) : notReady()) },
    { label: "Reverse the latest entry…", danger: true, hidden: live.length === 0 || card.status === "cancelled", onClick: () => setReversing(true) },
    { label: "Book on its machine…", hidden: !card.machineId || !liveCard, onClick: () => setAsking("book") },
    { label: "Take the booking off", hidden: !card.plannedStart || !liveCard, onClick: unbook },
  ];
  const createMenu = [
    { label: "In-process quality check", hidden: card.status === "cancelled" || !hasPermission("processQc_decide"), onClick: () => setAsking("quality") },
    { label: "Downtime Entry", hidden: card.status === "cancelled" || consoled, onClick: () => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`) },
    { label: "Send to job worker (draft challan)", hidden: !jobRunning || !card.outside || !liveCard, onClick: () => setAsking("challan") },
    { label: "Corrective Operation Card", hidden: !jobRunning || kind !== "step" || card.status === "cancelled", onClick: () => setAsking("corrective") },
    // Not twice: when receiving is the next step it is the button on top
    { label: "Receipt of reworked pieces", hidden: !jobRunning || kind !== "rework" || card.status === "cancelled" || receiveNext, onClick: () => setAsking("receive") },
  ];
  const headline = kind === "corrective" && card.status !== "cancelled" && card.status !== "completed" ? { color: "yellow", text: `Corrective card: reworks ${formatNumber(card.plannedIn)} ${card.unitIn} of ${card.corrects?.number ?? "a step"}${card.note ? ` (${card.note})` : ""}. It feeds no step.` }
    : kind === "rework" && card.status !== "cancelled" ? { color: "yellow", text: `Rework of ${formatNumber(card.reworkOf?.quantity ?? card.plannedIn)} pieces rejected on ${card.reworkOf?.checkNumber ?? "a QC check"}${card.note ? ` (${card.note})` : ""}: ${formatNumber(t.good)} reworked, ${formatNumber(card.reworkReceived ?? 0)} received again.` }
    : card.status === "cancelled" ? { color: "red", text: "Cancelled: its job went back to open." }
    // Owner 2026-11-21: what it gave waits for its in-process quality check (Warn: the next step goes on, warned)
    : !timer.running && qc.state === "pending" ? { color: "yellow", text: `Waiting for its quality check: what it gave (${formatNumber(t.good)} ${card.unitOut}) ${qc.holds ? "passes to the next step once the check is accepted" : "goes on to the next step, with a warning until it is checked"}.` }
    : !timer.running && qc.state === "rejected" ? { color: "red", text: `Its quality check was rejected: rework it (Corrective card), then check it again. ${qc.holds ? "The next step waits for an accepted check." : "The next step goes on, with a warning."}` }
    : card.status === "completed" ? { color: "green", text: `Completed: ${formatNumber(t.good)} good, ${formatNumber(t.waste + t.notAccounted)} waste${card.time?.minutes ? ` in ${formatNumber(card.time.minutes)} minutes` : ""}. It takes no more.` }
    : timer.running && jobRunning ? { color: "orange", text: `Running on ${card.machineName}${timer.operator ? ` by ${timer.operator}` : ""} since ${when(timer.runningSince)}: Pause stops its timer, Complete enters what it gave.` }
    : paused && jobRunning ? { color: "blue", text: `On hold: paused at ${clock(seconds)}${timer.operator ? ` (${timer.operator})` : ""}. Resume goes on; Complete enters what it gave in that time.` }
      : card.job.status !== "in_process" ? { color: card.job.status === "stopped" ? "red" : "orange", text: jobWhy }
      // Owner 2026-11-19: a step not started yet starts on its own material and tools
      : qc.source?.holds && t.available <= 0 ? { color: "orange", text: qc.source.state === "rejected" ? `Waiting: ${qc.source.label}'s quality check was rejected; it goes on once a new check is accepted.` : `Waiting for the quality check of ${qc.source.label}: what it gave comes here once the check is accepted.` }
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

  // The machine console (owner 2026-11-21): the machine, who runs it, its state and timer; the buttons its state allows
  // (Start; Pause, Complete while running; Resume, Complete while paused), Report downtime, a desk entry; its downtime
  const downNow = stops.find((d) => d.status === "running");
  const consoleState = downNow ? ["Machine down", "red"] : timer.running ? ["Running", "orange"] : paused ? ["Paused", "red"]
    : qc.state === "pending" ? ["Waiting for QC", "yellow"] : qc.state === "rejected" ? ["QC rejected", "red"]
      : card.status === "completed" ? ["Completed", "green"]
        : !jobRunning || (card.readiness && !card.readiness.ready) || (qc.source?.holds && t.available <= 0) ? ["Waiting", "gray"] : ["Ready to start", "blue"];
  const startWhy = !jobRunning ? jobWhy
    : qc.source?.holds && t.available <= 0 ? `Can't start yet: ${qc.source.state === "rejected" ? `${qc.source.label}'s quality check was rejected` : `it waits for the quality check of ${qc.source.label}`}.`
      : card.readiness && !card.readiness.ready ? `Can't start yet. Waiting for: ${card.readiness.waiting.join("; ")}.` : "";
  const machineConsole = consoled && (
    <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="opc-console">
      <Flex justify="space-between" align={{ base: "stretch", md: "center" }} direction={{ base: "column", md: "row" }} gap={3}>
        <Box>
          <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase">Machine console</Text>
          <HStack mt={1} spacing={3} wrap="wrap">
            <Text fontSize="lg" fontWeight="semibold" color="fg.heading">{card.machineName ?? "Its machine"}</Text>
            <span data-testid="opc-console-state"><IndicatorPill label={consoleState[0]} color={consoleState[1]} /></span>
          </HStack>
          <Text fontSize="sm" color="fg.muted" mt={1}>{`Operator: ${timer.operator || card.plannedOperatorName || "chosen at Start"} · ${formatNumber(t.good)} good of ${formatNumber(card.plannedOut)} ${card.unitOut}${t.available > 0 && liveCard ? ` · ${formatNumber(t.available)} ${card.unitIn} may be taken now` : ""}`}</Text>
        </Box>
        <Text fontFamily="mono" fontSize="3xl" fontWeight="semibold" color={timer.running ? "indicator.orange.fg" : "fg.subtle"} data-testid="opc-console-timer">{clock(seconds)}</Text>
      </Flex>
      {downNow && <Box mt={3}><ErpHeadline color="red" testId="opc-console-down">{`Down since ${when(downNow.fromAt ?? downNow.from)}: ${downNow.reason}${downNow.note ? ` (${downNow.note})` : ""}, ${downNow.number}. ${downNow.opcId === id ? "Resume ends it." : "End it on its page once the machine runs again."}`}</ErpHeadline></Box>}
      {qc.required && (
        <Text mt={3} fontSize="sm" color={qc.state === "rejected" ? "indicator.red.fg" : qc.state === "pending" ? "indicator.orange.fg" : "fg.muted"} data-testid="opc-console-qc">
          {qc.state === "accepted" ? "In-process check: accepted. What it gives goes on to the next step."
            : qc.state === "rejected" ? "In-process check: rejected. Rework it with a Corrective card, then press Quality check again."
              : qc.state === "pending" ? "In-process check: required. Press Quality check: the next step starts once it is accepted."
                : "In-process check required: it is asked after its first entry."}
        </Text>
      )}
      {mayChange && (liveCard || qcOpen) && (
        <HStack mt={4} spacing={2} wrap="wrap" data-testid="opc-console-buttons">
          {qcOpen && <Button size="sm" colorScheme="orange" onClick={() => setAsking("quality")} isDisabled={busy}>Quality check</Button>}
          {qc.state === "rejected" && kind === "step" && jobRunning && <Button size="sm" variant="outline" onClick={() => setAsking("corrective")} isDisabled={busy}>Corrective card</Button>}
          {liveCard && !timer.running && !paused && <Button size="sm" colorScheme="blue" onClick={() => (startWhy ? notReady(startWhy) : setAsking("start"))} isDisabled={busy}>Start</Button>}
          {timer.running && <Button size="sm" variant="outline" onClick={() => setAsking("pause")} isDisabled={busy}>Pause</Button>}
          {paused && <Button size="sm" colorScheme="blue" onClick={() => (jobRunning ? setAsking("start") : notReady())} isDisabled={busy}>Resume</Button>}
          {(timer.running || paused) && <Button size="sm" colorScheme="green" onClick={() => setCompleting(true)} isDisabled={busy}>Complete</Button>}
          {liveCard && <Button size="sm" variant="outline" colorScheme="red" onClick={() => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`)}>Report downtime</Button>}
        </HStack>
      )}
      {stops.length > 0 && (
        <Box mt={4}>
          <Text fontSize="sm" fontWeight="semibold" color="fg.heading" mb={2}>Its downtime</Text>
          <ErpGrid testId="opc-console-downtime" rows={stops} rowKey={idOf} onRowClick={(d) => navigate(`/admin/manufacturing/downtime/${idOf(d)}`)} columns={[
            { key: "number", label: "Entry", render: (d) => <Text as="span" fontWeight="medium">{d.number}</Text> },
            { key: "reason", label: "Why", render: (d) => `${d.reason}${d.note ? ` (${d.note})` : ""}` },
            { key: "from", label: "From", render: (d) => when(d.fromAt ?? d.from) },
            { key: "to", label: "To", render: (d) => (d.toAt ? when(d.toAt) : "Still down") },
            { key: "minutes", label: "Minutes", isNumeric: true, render: (d) => formatNumber(d.minutes) },
          ]} />
        </Box>
      )}
    </ErpCard>
  );

  const details = (
    <Box>
      <ErpSection title="Operation">
        <ErpFields columns={[
          [
            { label: "Operation", value: card.label },
            { label: "Job", value: <Go to={`/admin/manufacturing/shop-floor/${jobId}`}>{card.job.number}</Go> },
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
        {machineConsole}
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
        const madeChallan = await act(() => apiClient.post(`/job-work/opc/${id}`, body), "Draft challan made: Submit sends it", "Not made");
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
      {completing && <EntryDialog isOpen onClose={() => setCompleting(false)} card={card} onSave={completeIt} busy={busy} title={`Complete: ${card.number} · ${card.label}`} fromTimer />}
      {asking === "quality" && <ProcessQcDialog cardId={id} onClose={() => setAsking(null)} busy={busy} onSave={async (body) => {
        if (await act(() => apiClient.post(`/process-quality-checks/opc/${id}`, body), "Quality check saved", "Not saved")) setAsking(null);
      }} />}
      {asking === "pause" && <PauseDialog card={card} onClose={() => setAsking(null)} onPause={pauseIt} busy={busy} />}
      {asking === "start" && <StartDialog card={card} resume={paused} operatorId={timer.operatorId ?? ""} onClose={() => setAsking(null)} onStart={startIt} busy={busy} />}
      <ReasonDialog isOpen={reversing} title="Reverse the latest entry?" prompt="Its good and waste come off the step, and any floor stock it used goes back. Refused once the next step took what it gave."
        placeholder="Why (e.g. wrong count typed)" confirmLabel="Reverse" colorScheme="red" closeLabel="Not now" onConfirm={reverse} onClose={() => setReversing(false)} />
    </Box>
  );
}
