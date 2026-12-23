import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, HStack, Link, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import EntryDialog from "../components/EntryDialog";
import { EndDowntimeDialog, OutwardDialog } from "../components/OutwardParts";
import FieldsDialog from "../components/FieldsDialog";
import StartDialog from "../components/StartDialog";
import RawMaterialTab from "../components/RawMaterialTab";
import PauseDialog from "../components/PauseDialog";
import ProcessQcDialog from "../components/ProcessQcDialog";
import FirstPieceDialog from "../components/FirstPieceDialog";
import TransferDialog from "../components/TransferDialog";
import ProcessStatuses from "../components/ProcessStatuses";
import JobWorkQc from "../components/JobWorkQc";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { ChallanDialog } from "../components/JobWorkDialogs";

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
/** One of the card's four figures: its label small, its value large, a line under it */
const Figure = ({ label, value, sub, tone, testId, children }) => (
  <Box p={3} borderRadius="lg" bg="gray.50" border="1px solid" borderColor="gray.100" data-testid={testId}>
    <Text fontSize="11px" color="#4C585B" noOfLines={1}>{label}</Text>
    <Text mt={1} fontSize="xl" fontWeight="700" lineHeight="1.2" color={tone ?? "fg.heading"} sx={{ fontVariantNumeric: "tabular-nums" }}>{value}</Text>
    {sub && <Text mt="2px" fontSize="11px" color="gray.500" noOfLines={2}>{sub}</Text>}
    {children}
  </Box>
);
const Go = ({ to, children }) => <Link as={RouterLink} to={to} color="fg.link">{children}</Link>;
/** Plain links, one after another */
const Links = ({ items }) => (items.length ? <Flex wrap="wrap" columnGap={3} rowGap={1}>{items.map((i) => <Go key={i.key} to={i.to}>{i.label}</Go>)}</Flex> : null);
/** Its own steps (owner 2026-11-17): Open, In progress (on hold drawn red), Completed; a cancelled card Open, Cancelled */

/**
 * An Operation Card (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card form): one step of a job in
 * production. View (its plain address) reads only, with Edit while it can still change; Edit (owner 2026-11-17: as the
 * Work Order) has its one next step on top (New entry; Complete or Resume on its machine), Status ▾ (its machine's
 * other timer step, reverse the latest entry, its booking) and Create ▾ (what is made from it). The body: its own status bar, each step's story under it, its
 * headline; tabs Details (the step as planned, its job and source, what was made from it), Entries, Activity
 */
export default function OperationCardDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  // Its Subcontracting Orders read with it (owner 2026-12-02: an outside step's next step is on its order)
  const { doc: card, extra, error: failed, reload } = useFlowDoc(`/operation-cards/${id}`, { also: [`/subcontracting-order/of-step/${id}`, `/wip-transfers/opc/${id}`] });
  const orders = extra?.[0] ?? [];
  // The final flow (owner 2026-12-14): this step's WIP Transfers, in and out
  const moves = extra?.[1] ?? [];
  // Opened from the IPQC Requests list (?qc=<request>): its QC dialog opens on that request
  const [params, setParams] = useSearchParams();
  const qcRequest = params.get("qc");
  const { busy, act } = useDocAction();
  const [confirm, confirmDialog] = useConfirm();
  const [entering, setEntering] = useState(false);
  const [reversing, setReversing] = useState(false);
  // Correct the latest entry (owner 2026-12-13): why, then the corrected entry; saved together
  const [correcting, setCorrecting] = useState(null);
  const [asking, setAsking] = useState(() => (params.get("qc") ? "quality" : null));
  const [qcOf, setQcOf] = useState(null);
  // Quality Hold (owner 2026-12-14): the check whose held pieces are being decided
  const [deciding, setDeciding] = useState(null);
  // A kept tool picked on the card before Choose (owner 2026-12-04)
  const [toolPick, setToolPick] = useState({});
  // ERPNext's Corrective Job Card dialog: the Corrective Operations and For Operations it offers
  const [correctiveOptions, setCorrectiveOptions] = useState(null);
  useEffect(() => {
    if (asking !== "corrective") return undefined;
    let live = true;
    apiClient.get(`/operation-cards/${id}/corrective-options`).then((res) => live && setCorrectiveOptions(res.data)).catch(() => live && setCorrectiveOptions(null));
    return () => { live = false; };
  }, [asking, id]);
  const [completing, setCompleting] = useState(false);
  // Complete with nothing more to take (owner 2026-12-03): the step before is complete and all it gave is taken, but no
  // entry was Fully complete
  const [finishing, setFinishing] = useState(false);
  // Machine broken down (owner 2026-12-03): Complete first, then on to its Downtime Entry
  const [breakdown, setBreakdown] = useState(false);
  const seconds = useTimer(card?.time?.timer);

  if (failed) return <DocNotFound name="Operation Card" backTo="/admin/manufacturing/shop-floor" backLabel="Back to Shop Floor" error={failed} onRetry={reload} />;
  if (!card) return <DocLoading name="Operation Card" />;

  const mayEnter = hasPermission("jobcardgenerate_update");
  // No View / Edit split (owner 2026-12-03): the card opens ready to work for whoever may enter production
  const mayChange = mayEnter;
  const t = card.totals;
  const live = card.rows.filter((r) => !r.reversed);
  const jobId = idOf(card.job);
  const jobRunning = card.job.status === "in_process";
  // Its in-process quality check (owner 2026-11-21; ERPNext: Quality Inspection Required): once it gave something, what it
  // gave waits for an accepted check; the check opens by itself after an entry while it is not accepted
  const qc = card.check ?? { required: false, state: "none", holds: false, source: null };
  // The check is made by who holds its right (owner 2026-11-22: apart from entering production)
  const byQty = qc.by === "quantity";
  // QC by quantity (owner 2026-12-13): rejected pieces wait for a Rejection Note, not for another check
  const qcOpen = (qc.state === "pending" || (qc.state === "rejected" && !byQty)) && hasPermission("processQc_decide");
  // Quality Hold (owner 2026-12-14): its oldest check whose held pieces no later check decided yet
  const openHold = byQty ? (card.qualityChecks ?? []).filter((q) => q.holdOpen).at(-1) ?? null : null;
  const rejectedCheck = byQty && qc.rejectedWaiting > 0 ? (card.qualityChecks ?? []).find((q) => q.status !== "cancelled" && Number(q.rejected) > 0 && q.noteStatus !== "submitted") ?? null : null;
  // Rework straight from QC (owner 2026-12-15): a check's rework bucket not started yet: Start rework makes its rework card
  const reworkCheck = byQty && (qc.reworkWaiting ?? 0) > 0 ? (card.qualityChecks ?? []).find((q) => q.status !== "cancelled" && Number(q.rework) > 0 && !q.reworkStarted) ?? null : null;
  // All the step before gave is taken and it is complete: nothing more comes; the step only waits to be closed
  // An Outward step too (owner 2026-12-03, OPC-2026-27-0040), once nothing is at its job worker or waiting for its QC
  const nothingOut = (card.jobWork ?? []).every((c) => !["draft", "sent", "partly_received"].includes(c.status) && !(Number(c.waitingQc) > 0));
  // Or it took all it was planned to take (owner 2026-12-04, OPC-2026-27-0122: a first step, on the paper issued)
  const plannedTaken = Number(card.plannedIn) > 0 && t.taken >= Number(card.plannedIn) - 0.001;
  const sourceComplete = !!(card.source?._id ?? card.source?.id) && !!card.source?.complete;
  const toFinish = !["completed", "cancelled"].includes(card.status) && (card.kind ?? "step") === "step" && (!card.outside || nothingOut) && (sourceComplete || plannedTaken)
    && t.available <= 0 && t.taken > 0 && !(card.time?.timer?.running) && !((card.time?.timer?.runs ?? 0) > 0) && qc.state !== "pending" && qc.state !== "rejected";
  // What the step before gave for this step (a product's share of a sheet-level step: owner 2026-12-03), not its whole
  const gaveForIt = formatNumber(t.taken + Math.max(0, t.available));
  const shareWords = (card.source?.given ?? 0) > t.taken + Math.max(0, t.available) + 0.001 ? ` for this product (${gaveForIt} of its ${formatNumber(card.source.given)})` : ` (${gaveForIt})`;
  const checkNext = (done) => { if (done?.data?.check?.required && done.data.check.state !== "accepted" && hasPermission("processQc_decide")) setAsking("quality"); };
  const save = async (entry) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/entries`, entry), { title: "Entry saved", message: `${card.number}: what it gave and wasted is on the card` }, "Entry not saved");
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
    const made = await act(() => apiClient.post(`/operation-cards/${id}/corrective`, { quantity: Number(v.quantity), note: v.note, operation: v.operation || null, forOperation: v.forOperation || null, reworksWaste: v.reworks === "waste" }), { title: "Corrective card made", message: `It reworks ${v.quantity} ${card.unitOut} of ${card.number}` }, "Not made");
    if (made) { setAsking(null); navigate(`/admin/manufacturing/operation-cards/edit/${made.data._id}`); }
  };
  // F12: booked on its machine by hand, or the booking taken off
  const book = async (v) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/book`, { start: v.start }), { title: "Booked", message: `${card.number} is booked on ${card.machineName ?? "its machine"}` }, "Not booked")) setAsking(null);
  };
  const unbook = async () => {
    if (!(await confirm({ title: `Take ${card.number} off its machine?`, text: "Its booked time is freed on the planning board; it is booked again when planned.", action: "Take it off" }))) return;
    await act(() => apiClient.post(`/operation-cards/${id}/unbook`, {}), { title: "Booking taken off", message: `${card.number} is no longer booked on its machine` }, "Not taken off");
  };
  const receiveRework = async (v) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/rework-receipt`, { quantity: Number(v.quantity || 0), final: !!v.final }), { title: "Reworked pieces received", message: `${v.quantity || 0} pieces of ${card.number} are back in the finished goods store` }, "Not received");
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
  // Pause is a short stop only (owner 2026-12-03); a breakdown is Complete, then its Downtime Entry
  const pauseIt = async (body) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/pause`, body), `${card.number} paused`, "Not paused")) setAsking(null);
  };
  const completeIt = async (entry) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/complete`, entry), { title: "Entry saved", message: `${card.number}: its run on the machine is entered` }, "Not saved");
    if (done) {
      setCompleting(false);
      if (breakdown) { setBreakdown(false); navigate(`/admin/manufacturing/downtime/new?opcId=${id}`); return; }
      checkNext(done);
    }
  };
  // Its job not in process: New entry is still there (owner 2026-11-17), and says why it cannot be entered now
  const jobWhy = card.job.status === "not_started" ? `Its job ${card.job.number} is not started: its material is not issued yet (Issue Material).`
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
  // Owner 2026-12-02 (ERPNext's subcontracting): the step's live Subcontracting Order carries its next step (Transfer
  // Material, Submit the challan, Create Subcontracting Receipt); without one, Create Subcontracting Order
  const liveOrder = (orders ?? []).find((o) => !["cancelled", "closed", "completed"].includes(o.status));
  const openOrder = (o) => navigate(`/admin/manufacturing/subcontracting-order/edit/${idOf(o)}`);
  // Rejected at QC, waiting for a decision (owner 2026-12-04): its Rejection Note, made by a button, decides them
  const held = (card.heldRejections ?? [])[0] ?? null;
  const createNote = async (h) => {
    const made = await act(() => apiClient.post(`/rejection-note/from-inward/${idOf(h.challanId)}/${h.inwardNo}`, {}), { title: "Rejection Note", message: "A draft is made: decide rework, scrap or waste, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/rejection-note/edit/${made.data._id}`);
  };
  const startRework = async (q) => {
    const made = await act(() => apiClient.post(`/rejection-note/from-check/${idOf(q)}/rework`, {}), { title: "Rework started", message: `${formatNumber(q.rework)} ${card.unitIn} of ${q.number} go to a rework card: its Complete is checked again` }, "Rework not started");
    if (made?.data?._id) navigate(`/admin/manufacturing/operation-cards/edit/${made.data._id}`);
  };
  // First-piece QC (owner 2026-12-20, plan.txt rule 6): its process asks QC to pass a first piece before the run gives
  // good output; the operator asks, QC decides (setup waste may be entered before)
  const fp = card.firstPiece ?? { required: false };
  const fpLive = fp.required && liveCard && jobRunning;
  const fpAsk = fpLive && mayChange && (fp.status === "none" || fp.status === "failed");
  const fpDecide = fpLive && fp.status === "requested" && hasPermission("processQc_decide");
  const requestFirstPiece = () => act(() => apiClient.post(`/process-quality-checks/opc/${id}/first-piece/request`, {}), { title: "First piece QC requested", message: `${card.number}: QC is told to check its first piece` }, "Not requested");
  const noteOfCheck = async (q) => {
    if (q.noteId) { navigate(`/admin/manufacturing/rejection-note/edit/${idOf(q.noteId)}`); return; }
    const made = await act(() => apiClient.post(`/rejection-note/from-check/${idOf(q)}`, {}), { title: "Rejection Note", message: "A draft is made: decide rework, scrap or waste, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/rejection-note/edit/${made.data._id}`);
  };
  const outsideNext = card.outside && liveCard && jobRunning ? (
    qcWaiting ? { label: `Quality check (${qcWaiting.number})`, onClick: () => setQcOf(idOf(qcWaiting)) }
      : held ? (held.noteId ? { label: `Open ${held.noteNumber}`, onClick: () => navigate(`/admin/manufacturing/rejection-note/edit/${idOf(held.noteId)}`) }
        : { label: "Create Rejection Note", onClick: () => createNote(held), isLoading: busy })
      : liveOrder ? { label: `Open ${liveOrder.number}`, onClick: () => openOrder(liveOrder) }
        : draftOut ? { label: `Submit draft ${draftOut.number}`, onClick: () => openChallan(draftOut) }
          : awayNow ? { label: `Open ${awayNow.number}`, onClick: () => openChallan(awayNow) }
            // Owner 2026-12-02: once the step before is fully complete
            : card.source?.complete ? { label: "Send for Subcontracting Order", onClick: () => setAsking("order") } : null) : null;
  // Owner 2026-12-03: an Outward step's Complete once its material is at the job worker (what came back, the regular form)
  const atJobWorker = (card.jobWork ?? []).reduce((n, c) => n + Number(c.atJobWorker || 0), 0);
  const sentAt = (card.jobWork ?? []).filter((c) => Number(c.atJobWorker) > 0 && c.sentAt).map((c) => c.sentAt).sort()[0] ?? null;
  // The one button on top (owner 2026-12-03: only what is needed): an Outward step's Complete or its next document; a
  // step on a machine has its own buttons below (Start, then Pause and Complete); one off the machines its entry
  // QC's people without the right to enter production (owner 2026-12-15, QC Inspector): their check is the button
  const primary = !mayChange ? (fpDecide ? { label: "First piece QC", onClick: () => setAsking("first-piece") } : qcOpen ? { label: "Quality check", onClick: () => setAsking("quality") }
    : openHold && hasPermission("processQc_decide") ? { label: "Decide hold", onClick: () => setDeciding(openHold) } : undefined)
    : card.outside ? (qcWaiting || held ? outsideNext
      : toFinish ? { label: "Complete", onClick: () => (jobRunning ? setFinishing(true) : notReady()) } : outsideNext ?? undefined)
    : consoled ? undefined
      : incoming.length && mayChange && jobRunning && !liveCard ? flowNext
      : fpDecide ? { label: "First piece QC", onClick: () => setAsking("first-piece") }
      : fpAsk ? { label: "Request first piece QC", onClick: requestFirstPiece, isLoading: busy }
      : qcOpen ? { label: "Quality check", onClick: () => setAsking("quality") }
        : openHold && hasPermission("processQc_decide") ? { label: "Decide hold", onClick: () => setDeciding(openHold) }
        : reworkCheck && jobRunning ? { label: "Start rework", onClick: () => startRework(reworkCheck), isLoading: busy }
        : rejectedCheck && jobRunning ? { label: rejectedCheck.noteId ? `Open ${rejectedCheck.noteNumber}` : "Create Rejection Note", onClick: () => noteOfCheck(rejectedCheck), isLoading: busy }
        : toFinish ? { label: "Complete", onClick: () => (jobRunning ? setFinishing(true) : notReady()) }
          : liveCard ? { label: "New entry", onClick: () => (jobRunning ? setEntering(true) : notReady()) }
            : receiveNext ? { label: "Receive reworked pieces", onClick: () => (jobRunning ? setAsking("receive") : notReady(receiveWhy)) } : flowNext ?? undefined;
  // The final flow (owner 2026-12-14): what came to this step in transit is received here; accepted output is sent on
  const incoming = moves.filter((m) => m.status === "in_transit" && idOf(m.to) === idOf(card));
  const mayTransfer = mayChange && jobRunning && ["Available for Transfer", "Partially Transferred"].includes(card.statuses?.transfer);
  const flowNext = !mayChange || !jobRunning ? null
    : incoming.length ? { label: `Receive ${incoming[0].number}`, onClick: () => receive(incoming[0]), isLoading: busy }
      : mayTransfer && !liveCard ? { label: "Transfer to next step", onClick: () => setAsking("transfer") } : null;
  const receive = async (m) => act(() => apiClient.post(`/wip-transfers/${idOf(m)}/receive`, {}), { title: "Received", message: `${m.number}: ${formatNumber(m.quantity)} ${m.unit} from ${m.from?.label ?? "the step before"} may be worked here` }, "Not received");
  // An outside step's Complete (owner 2026-12-04): shown once its work went out, disabled until everything is back,
  // checked and decided; why on hover
  const completeBlocked = card.outside && liveCard && jobRunning && !toFinish && (card.completeBlockers ?? []).length > 0 && work.some((c) => c.status !== "cancelled");
  const secondary = completeBlocked ? [{ label: "Complete", isDisabled: true, hint: card.completeBlockers.join(" · "), testId: "opc-complete-blocked" }] : [];
  const statusMenu = [
    // An outside step's desk entry, for the odd case outside its job work (owner 2026-11-26)
    // A desk entry (work done without the timer): in Status, never a button beside Start / Pause / Complete (owner 2026-12-03)
    { label: "New entry at the desk…", hidden: !liveCard || (card.outside ? !outsideNext : !consoled), onClick: () => (jobRunning ? setEntering(true) : notReady()) },
    { label: "Correct the latest entry…", hidden: live.length === 0 || card.status === "cancelled" || !jobRunning, onClick: () => setCorrecting({ asking: true }) },
    { label: "Reverse the latest entry…", danger: true, hidden: live.length === 0 || card.status === "cancelled", onClick: () => setReversing(true) },
    { label: "Book on its machine…", hidden: !card.machineId || !liveCard, onClick: () => setAsking("book") },
    { label: "Take the booking off", hidden: !card.plannedStart || !liveCard, onClick: unbook },
  ];
  const createMenu = [
    { label: "In-process quality check", hidden: card.status === "cancelled" || !hasPermission("processQc_decide"), onClick: () => setAsking("quality") },
    { label: "WIP Transfer to the next step", hidden: !mayTransfer || primary?.label === "Transfer to next step", onClick: () => setAsking("transfer") },
    { label: "Downtime Entry", hidden: card.status === "cancelled" || consoled, onClick: () => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`) },
    { label: "Subcontracting Order", hidden: !jobRunning || !card.outside || !liveCard || !card.source?.complete || outsideNext?.label === "Send for Subcontracting Order", onClick: () => setAsking("order") },
    { label: "Corrective Operation Card", hidden: !jobRunning || kind !== "step" || card.status === "cancelled", onClick: () => setAsking("corrective") },
    // Not twice: when receiving is the next step it is the button on top
    { label: "Receipt of reworked pieces", hidden: !jobRunning || kind !== "rework" || card.status === "cancelled" || receiveNext, onClick: () => setAsking("receive") },
  ];
  const headline = kind === "corrective" && card.status !== "cancelled" && card.status !== "completed" ? { color: "yellow", text: `Corrective card: reworks ${formatNumber(card.plannedIn)} ${card.unitIn} of ${card.corrects?.number ?? "a step"}${card.forOperation ? ` for ${card.forOperation.label}` : ""}${card.note ? ` (${card.note})` : ""}. ${card.reworksWaste ? "What it makes good goes on to the next step." : "It feeds no step."}` }
    : kind === "rework" && card.status !== "cancelled" ? { color: "yellow", text: `Rework of ${formatNumber(card.reworkOf?.quantity ?? card.plannedIn)} pieces rejected on ${card.reworkOf?.checkNumber ?? "a QC check"}${card.note ? ` (${card.note})` : ""}: ${formatNumber(t.good)} reworked, ${formatNumber(card.reworkReceived ?? 0)} received again.` }
    : card.status === "cancelled" ? { color: "red", text: "Cancelled: its job went back to open." }
    // Owner 2026-11-21: what it gave waits for its in-process quality check (Warn: the next step goes on, warned)
    : !timer.running && byQty && qc.state === "pending" ? { color: "yellow", text: `Waiting for its quality check: ${formatNumber(qc.toInspect)} ${card.unitIn} to inspect. ${formatNumber(qc.accepted)} accepted so far ${qc.accepted > 0 ? "went" : "go"} on to the next step${qc.holds ? "" : "; the rest goes on too, with a warning until it is checked"}.` }
    : !timer.running && byQty && qc.state === "on_hold" ? { color: "orange", text: `${formatNumber(qc.onHold)} ${card.unitIn} on quality hold${openHold?.holdReason ? ` (${openHold.holdReason})` : ""}: they go nowhere until Decide hold accepts or rejects them.` }
    : !timer.running && byQty && qc.state === "rejected" ? { color: "red", text: [(qc.reworkWaiting ?? 0) > 0 ? `${formatNumber(qc.reworkWaiting)} ${card.unitIn} for rework: Start rework makes their rework card.` : null, qc.rejectedWaiting - (qc.reworkWaiting ?? 0) > 0 ? `${formatNumber(qc.rejectedWaiting - (qc.reworkWaiting ?? 0))} ${card.unitIn} rejected at its quality check wait for a Rejection Note's decision: scrap or waste.` : null].filter(Boolean).join(" ") }
    : !timer.running && qc.state === "pending" ? { color: "yellow", text: `Waiting for its quality check: what it gave (${formatNumber(t.given ?? t.good)} ${card.unitOut}) ${qc.holds ? "passes to the next step once the check is accepted" : "goes on to the next step, with a warning until it is checked"}.` }
    : !timer.running && qc.state === "rejected" ? { color: "red", text: `Its quality check was rejected: rework it (Corrective card), then check it again. ${qc.holds ? "The next step waits for an accepted check." : "The next step goes on, with a warning."}` }
    // Completed: nothing waits; its state, Gave, Waste and Time say it (ERP deep dive 2026-12-22: the headline gave the
    // good before its QC, a second figure next to Gave)
    : card.status === "completed" ? null
    : timer.running && jobRunning ? { color: "orange", text: `Running on ${card.machineName}${timer.operator ? ` by ${timer.operator}` : ""} since ${when(timer.runningSince)}${timer.runSize ? `, a run of ${formatNumber(timer.runSize)} ${String(card.unitIn ?? "").toLowerCase()}` : ""}: Pause stops its timer, Complete enters what it gave.` }
    : paused && jobRunning ? { color: "blue", text: `On hold: paused at ${clock(seconds)}${timer.operator ? ` (${timer.operator})` : ""}. Resume goes on; Complete enters what it gave in that time.` }
      : card.job.status !== "in_process" ? { color: card.job.status === "stopped" ? "red" : "orange", text: jobWhy }
      // The final flow (owner 2026-12-14): accepted output of the step before on its way here, taken in by Receive
      : incoming.length && t.available <= 0 ? { color: "blue", text: `${incoming.map((m) => m.number).join(", ")}: ${formatNumber(incoming.reduce((x, m) => x + Number(m.quantity), 0))} ${incoming[0].unit} on the way from ${card.source.label}. Receive takes them in here.` }
      // Owner 2026-11-19: a step not started yet starts on its own material and tools
      : qc.source?.holds && t.available <= 0 ? { color: "orange", text: qc.source.state === "rejected" ? `Waiting: Quality Inspection of ${qc.source.label} is rejected; it goes on once a new check is accepted.` : `Waiting for the quality check of ${qc.source.label}: what it gave comes here once the check is accepted.` }
      : card.readiness && !card.readiness.ready ? { color: "orange", text: `Can't start yet. Waiting for: ${card.readiness.waiting.join("; ")}.` }
        : { color: t.available > 0 ? "blue" : "yellow", text: t.available > 0 ? `Ready for ${formatNumber(t.available)} more ${card.unitIn}: ${card.source.label.toLowerCase()} gave ${formatNumber(card.source.given)}, ${formatNumber(t.taken)} taken so far.`
          // Owner 2026-12-02: the step before is finished and all it gave is taken: nothing more comes, finish this one
          : toFinish && !sourceComplete ? `Everything it was planned to take (${formatNumber(card.plannedIn)} ${String(card.unitIn ?? "").toLowerCase()}) is taken: press Complete to close this step.`
          : toFinish ? `Everything ${card.source.label.toLowerCase()} gave${shareWords} is ${card.outside ? "received back from the job worker" : "taken"}, and ${card.source.label.toLowerCase()} is complete: press Complete to close this step${card.outside && liveOrder ? ` (its ${liveOrder.number} is closed with it)` : ""}.`
            : `Waiting: everything ${card.source.label.toLowerCase()} gave${shareWords} is taken. More comes here once it gives more.` };

  const sourceId = card.source._id ?? card.source.id;
  const wasted = t.waste + t.notAccounted;

  // What was made from it, as plain links (its checks, corrective cards, job work, downtime)
  const stops = card.downtime ?? [];
  const qcWord = (q) => (q.status === "cancelled" ? "Cancelled" : q.accepted !== null && q.accepted !== undefined ? `${formatNumber(q.accepted)} accepted, ${formatNumber(q.rejected)} rejected` : q.result === "rejected" ? "Rejected" : "Accepted");
  const madeFrom = [
    { label: "In-process checks", testId: "opc-sidebar-quality", items: (card.qualityChecks ?? []).map((q) => ({ key: idOf(q), label: `${q.number} (${qcWord(q)})`, to: `/admin/manufacturing/in-process-checks/${idOf(q)}` })) },
    { label: "Corrective cards", testId: "opc-correctives", items: (card.correctives ?? []).map((c) => ({ key: idOf(c), label: `${c.number} (${words(c.status)})`, to: `/admin/manufacturing/operation-cards/${idOf(c)}` })) },
    { label: "Subcontracting Orders", testId: "opc-orders", items: (orders ?? []).map((o) => ({ key: idOf(o), label: `${o.number} (${o.statusLabel})`, to: `/admin/manufacturing/subcontracting-order/${idOf(o)}` })) },
    { label: "Send to Subcontractor", testId: "opc-challans", items: (card.challans ?? []).map((c) => ({ key: idOf(c), label: `${c.number} (${words(c.status)})`, to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
    { label: "Downtime", testId: "opc-downtime", items: stops.map((d) => ({ key: idOf(d), label: `${d.number} (${d.reason}, ${formatNumber(d.minutes)} min)`, to: `/admin/manufacturing/downtime/${idOf(d)}` })) },
  ].filter((g) => g.items.length);

  // The machine console (owner 2026-11-21): the machine, who runs it, its state and timer; the buttons its state allows
  // (Start; Pause, Complete while running; Resume, Complete while paused), Report downtime, a desk entry; its downtime
  // Its machine down now (owner 2026-12-03: a breakdown is the machine's Downtime Entry, whoever entered it)
  const downNow = card.machineDown ?? stops.find((d) => d.status === "running");
  const consoleState = downNow ? ["Machine down", "red"] : timer.running ? ["Running", "orange"] : paused ? ["On hold", "blue"]
    : qc.state === "pending" ? ["Waiting for QC", "yellow"] : qc.state === "rejected" ? ["QC rejected", "red"]
      : card.status === "completed" ? ["Completed", "green"]
        : toFinish ? ["In process", "orange"]
        : !jobRunning || (card.readiness && !card.readiness.ready) || t.available <= 0 ? ["Waiting", "gray"] : ["Ready to start", "blue"];
  const startWhy = !jobRunning ? jobWhy
    : qc.source?.holds && t.available <= 0 ? `Can't start yet: Quality Inspection of ${qc.source.state === "rejected" ? `${qc.source.label} is rejected` : `it quality Inspection of ${qc.source.label} is not submitted`}.`
      : card.readiness && !card.readiness.ready ? `Can't start yet. Waiting for: ${card.readiness.waiting.join("; ")}.`
        : t.available <= 0 ? `Nothing to run now: everything ${card.source.label.toLowerCase()} gave${shareWords} is taken.` : "";
  const planned = Number(card.plannedOut) || 0;
  const gaveOut = Number(t.given ?? t.good) || 0;
  // The real share (gave more than planned: over 100%); the bar stops at full
  const donePct = planned > 0 ? Math.round((gaveOut / planned) * 100) : 0;
  const plannedMinutes = card.setupMinutes || card.runMinutes ? Math.round((card.setupMinutes ?? 0) + (card.runMinutes ?? 0)) : null;
  const who = timer.operator || card.plannedOperatorName;
  const booked = card.plannedStart ? `Booked ${when(card.plannedStart)} – ${when(card.plannedEnd)}` : "Not booked on its machine";
  // The one overview (owner 2026-12-02: no step bar, nothing said twice): its machine, state and timer; who runs it and
  // when it is booked; what to do next, once; the buttons its state allows; its four figures
  const overview = (
    <ErpCard mb={4} p={0} testId={consoled ? "opc-console" : "opc-overview"}>
      <Box px={{ base: 3, md: 5 }} pt={{ base: 3, md: 4 }} pb={3}>
        <Flex justify="space-between" align={{ base: "flex-start", md: "center" }} direction={{ base: "column", md: "row" }} gap={3}>
          <Box minW={0}>
            <HStack spacing={2.5} wrap="wrap">
              <Text fontSize="lg" fontWeight="700" color="fg.heading" noOfLines={1}>
                {consoled ? card.machineName ?? "Its machine" : card.outside ? `Outward: ${card.supplierName ?? card.machineName ?? "its job worker"}` : card.label}
              </Text>
              <span data-testid="opc-console-state"><IndicatorPill label={consoleState[0]} color={consoleState[1]} /></span>
            </HStack>
            <Text mt={1} fontSize="sm" color="fg.muted">
              {who ? `Operator: ${who} · ` : consoled && liveCard ? "Operator chosen at Start · " : ""}<Text as="span" data-testid="opc-booked">{booked}</Text>
            </Text>
          </Box>
          {consoled && liveCard && (
            <Box textAlign={{ md: "right" }}>
              <Box data-testid="opc-timer">
                <Text fontFamily="mono" fontSize="3xl" fontWeight="700" lineHeight="1" color={timer.running ? "orange.500" : "gray.400"} data-testid="opc-console-timer" sx={{ fontVariantNumeric: "tabular-nums" }}>{clock(seconds)}</Text>
              </Box>
              <Text mt={1} fontSize="11px" color="gray.500">{timer.running ? "running" : paused ? "paused" : (card.time?.minutes ?? 0) > 0 ? "stopped" : "not started"}</Text>
            </Box>
          )}
        </Flex>
        {headline && <Box mt={3}><ErpHeadline color={headline.color} testId="opc-headline">{headline.text}</ErpHeadline></Box>}
        {/* A kept tool still to choose (owner 2026-12-04: the plan is locked once in production; chosen here) */}
        {liveCard && mayChange && (card.toolChoices ?? []).filter((c) => !c.chosen).map((c) => (
          <HStack key={c.need} mt={2} spacing={2} p={2} borderRadius="md" bg="indicator.orange.bg" data-testid={`opc-tool-${c.need}`}>
            <Text fontSize="sm" color="indicator.orange.fg" fontWeight="600" flexShrink={0}>{`${c.label}:`}</Text>
            {c.options.length ? (
              <>
                <Select size="sm" maxW="18rem" bg="white" placeholder="Choose" value={toolPick[c.need] ?? ""} onChange={(e) => setToolPick((p) => ({ ...p, [c.need]: e.target.value }))} aria-label={c.label}>
                  {c.options.map((o) => <option key={idOf(o)} value={idOf(o)}>{`${o.code} · ${o.name}`}</option>)}
                </Select>
                <Button size="sm" colorScheme="orange" isDisabled={!toolPick[c.need] || busy} onClick={() => act(() => apiClient.post(`/operation-cards/${id}/tool`, { toolId: toolPick[c.need] }), { title: `${c.label} chosen`, message: `${card.number} can start once the rest is ready` }, "Not chosen")} data-testid={`opc-tool-save-${c.need}`}>Choose</Button>
              </>
            ) : (
              <Text fontSize="sm" color="indicator.orange.fg">None in the Tool master: add one under Master › Tools, then choose it here</Text>
            )}
          </HStack>
        ))}
        {downNow && <Box mt={2}><ErpHeadline color="red" testId="opc-console-down">{`${card.machineName ?? "The machine"} is down since ${when(downNow.fromAt ?? downNow.from)}: ${downNow.reason}${downNow.note ? ` (${downNow.note})` : ""}, ${downNow.number}. Stop downtime once it is ready, then Start the rest; or send the rest for subcontracting.`}</ErpHeadline></Box>}
        {qc.required && (
          <Text mt={2} fontSize="sm" color={qc.state === "rejected" ? "indicator.red.fg" : qc.state === "pending" ? "indicator.orange.fg" : "fg.muted"} data-testid="opc-console-qc">
            {qc.state === "accepted" ? "In-process check: accepted. What it gives goes on to the next step."
              : qc.state === "rejected" ? "In-process check: rejected. Rework it with a Corrective card, then press Quality check again."
                : qc.state === "pending" ? "In-process check: required. Press Quality check: the next step starts once it is accepted."
                  : "In-process check required: it is asked after its first entry."}
          </Text>
        )}
        {fpLive && (
          <Text mt={2} fontSize="sm" color={fp.status === "passed" ? "fg.muted" : fp.status === "failed" ? "indicator.red.fg" : "indicator.orange.fg"} data-testid="opc-first-piece">
            {fp.status === "passed" ? "First piece: passed by QC. The run goes on."
              : fp.status === "requested" ? "First piece: waiting for QC. Setup waste may be entered meanwhile."
                : fp.status === "failed" ? "First piece: failed QC. Set it right, then Request first piece QC again."
                  : "First piece: QC passes it before the run's good output is entered."}
          </Text>
        )}
        {card.statuses && <Box mt={2}><ProcessStatuses statuses={card.statuses} testId="opc-statuses" /></Box>}
        {consoled && mayChange && (liveCard || fpDecide || qcOpen || incoming.length > 0 || mayTransfer || (openHold && hasPermission("processQc_decide")) || ((rejectedCheck || reworkCheck) && jobRunning)) && (
          <HStack mt={3} spacing={2} wrap="wrap" data-testid="opc-console-buttons">
            {incoming.length > 0 && jobRunning && <Button size="sm" colorScheme="teal" onClick={() => receive(incoming[0])} isLoading={busy} data-testid="opc-receive">{`Receive ${incoming[0].number}`}</Button>}
            {fpDecide && <Button size="sm" colorScheme="orange" onClick={() => setAsking("first-piece")} isDisabled={busy} data-testid="opc-first-piece-decide">First piece QC</Button>}
            {fpAsk && <Button size="sm" colorScheme="orange" variant={timer.running || paused ? "solid" : "outline"} onClick={requestFirstPiece} isLoading={busy} data-testid="opc-first-piece-request">Request first piece QC</Button>}
            {qcOpen && <Button size="sm" colorScheme="orange" onClick={() => setAsking("quality")} isDisabled={busy}>Quality check</Button>}
            {mayTransfer && <Button size="sm" colorScheme="teal" variant="outline" onClick={() => setAsking("transfer")} isDisabled={busy} data-testid="opc-transfer">Transfer to next step</Button>}
            {/* A step on a machine has its buttons here, not on top (2026-12-14 walk): the hold to decide, the rejected's note */}
            {!qcOpen && openHold && hasPermission("processQc_decide") && <Button size="sm" colorScheme="orange" onClick={() => setDeciding(openHold)} isDisabled={busy} data-testid="opc-decide-hold">Decide hold</Button>}
            {!qcOpen && reworkCheck && jobRunning && <Button size="sm" colorScheme="orange" onClick={() => startRework(reworkCheck)} isLoading={busy} data-testid="opc-start-rework">Start rework</Button>}
            {!qcOpen && !openHold && rejectedCheck && jobRunning && <Button size="sm" colorScheme="orange" onClick={() => noteOfCheck(rejectedCheck)} isLoading={busy} data-testid="opc-rejection-note">{rejectedCheck.noteId ? `Open ${rejectedCheck.noteNumber}` : "Create Rejection Note"}</Button>}
            {qc.state === "rejected" && kind === "step" && jobRunning && <Button size="sm" variant="outline" onClick={() => setAsking("corrective")} isDisabled={busy}>Corrective card</Button>}
            {/* Nothing to take now (all the step before gave is taken): no Start; the message says what to do */}
            {liveCard && !downNow && !timer.running && !paused && t.available > 0 && <Button size="sm" colorScheme="blue" onClick={() => (startWhy ? notReady(startWhy) : setAsking("start"))} isDisabled={busy}>Start</Button>}
            {timer.running && <Button size="sm" variant="outline" onClick={() => setAsking("pause")} isDisabled={busy}>Pause</Button>}
            {paused && !downNow && <Button size="sm" colorScheme="blue" onClick={() => (jobRunning ? setAsking("start") : notReady())} isDisabled={busy}>Resume</Button>}
            {(timer.running || paused) && <Button size="sm" colorScheme="green" onClick={() => setCompleting(true)} isDisabled={busy}>Complete</Button>}
            {/* All it gets taken, the step before complete: Complete closes it (the same form) */}
            {!timer.running && !paused && toFinish && <Button size="sm" colorScheme="green" onClick={() => (jobRunning ? setFinishing(true) : notReady())} isDisabled={busy} data-testid="opc-complete-rest">Complete</Button>}
            {/* The machine down (owner 2026-12-03): ready again, Stop downtime; a long repair, the rest goes to a job worker */}
            {liveCard && downNow && <Button size="sm" colorScheme="green" variant="outline" onClick={() => setAsking("end-down")} isDisabled={busy} data-testid="opc-end-downtime">Stop downtime</Button>}
            {liveCard && downNow && kind === "step" && jobRunning && !timer.running && <Button size="sm" colorScheme="orange" onClick={() => setAsking("outward")} isDisabled={busy} data-testid="opc-send-outward">Send for subcontracting</Button>}
          </HStack>
        )}
      </Box>
      <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={3} px={{ base: 3, md: 5 }} pb={{ base: 3, md: 5 }} data-testid="opc-figures">
        <Figure label={`Gave (${String(card.unitOut ?? "").toLowerCase()})`} value={formatNumber(gaveOut)} sub={`of ${formatNumber(planned)} planned · ${donePct}%`}>
          <Box mt={2} h="5px" bg="gray.200" borderRadius="full" overflow="hidden"><Box h="100%" w={`${Math.min(100, donePct)}%`} bg={card.status === "completed" ? "green.400" : "blue.400"} borderRadius="full" /></Box>
        </Figure>
        <Figure label="Waste" value={formatNumber(wasted)} sub={`${formatNumber(card.allowance)} allowed`} tone={t.overWaste ? "red.600" : undefined} />
        <Figure label={`May take now (${String(card.unitIn ?? "").toLowerCase()})`} value={liveCard ? formatNumber(t.available) : "-"} testId="opc-available"
          sub={card.transfer?.received !== null && card.transfer?.received !== undefined && card.source?.id
            ? `${formatNumber(card.transfer.received)} received from ${card.source.label}, ${formatNumber(t.taken)} taken`
            : `${card.source.label}: gave ${formatNumber(card.source.given)}, ${formatNumber(t.taken)} taken`} />
        <Figure label="Time" value={(() => { const m = Math.round(card.time?.minutes ?? 0); return m >= 60 ? `${formatNumber(Math.floor(m / 60))} h ${m % 60} min` : `${m} min`; })()} testId="opc-total-time"
          sub={[plannedMinutes ? `${formatNumber(plannedMinutes)} min planned` : null, card.time?.startedAt ? `from ${when(card.time.startedAt)}` : null].filter(Boolean).join(" · ") || "Not started"} />
      </Grid>
      {/* No Timeline here (owner 2026-12-04): its starts and pauses are in the Entries tab, the entries are not said twice */}
      {stops.length > 0 && (
        <Box px={{ base: 3, md: 5 }} pb={5}>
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

  const slots = card.scheduledTimeLogs ?? [];
  const details = (
    <Box>
      {/* The final flow (owner 2026-12-14): what came in and went on, each a WIP Transfer */}
      <ErpSection title="WIP Transfers" testId="opc-transfers" hidden={!moves.length}>
        <ErpGrid rows={moves} rowKey={idOf} onRowClick={(m) => navigate(`/admin/manufacturing/wip-transfers/${idOf(m)}`)} columns={[
          { key: "number", label: "Transfer", render: (m) => <Text as="span" fontWeight="medium">{m.number}</Text> },
          { key: "way", label: "", render: (m) => (idOf(m.to) === id ? `In from ${m.from?.label ?? "-"}` : `Out to ${m.to?.label ?? "-"}`) },
          { key: "quantity", label: "Quantity", isNumeric: true, render: (m) => `${formatNumber(m.quantity)} ${m.unit}` },
          { key: "status", label: "Status", render: (m) => m.statusLabel },
          { key: "createdAt", label: "Sent", render: (m) => when(m.createdAt) },
        ]} />
      </ErpSection>
      {/* What the top does not say (owner 2026-12-02: nothing twice): the plan's figures */}
      <ErpSection title="Plan">
        <ErpFields columns={[
          [
            { label: "Product (SOB)", value: card.sobNumber || "The whole sheet" },
            { label: `For quantity (${card.unitIn})`, value: formatNumber(card.plannedIn) },
            { label: `Gives (${card.unitOut})`, value: formatNumber(card.plannedOut) },
          ],
          [
            { label: "Waste allowed", value: formatNumber(card.allowance) },
            { label: "Planned minutes", value: plannedMinutes ? formatNumber(plannedMinutes) : "-" },
            { label: card.time?.completedAt ? "Completed" : "Started", value: card.time?.completedAt ? when(card.time.completedAt) : card.time?.startedAt ? when(card.time.startedAt) : "Not started" },
          ],
        ]} />
      </ErpSection>
      {/* ERPNext's Job Card › Scheduled Time: only when it adds to the line at the top (its booking split over working
          slots, or why it is not booked) */}
      <ErpSection title="Scheduled Time" testId="opc-scheduled" hidden={!(slots.length > 1 || (!card.plannedStart && card.bookingNote))}>
        {!card.plannedStart && card.bookingNote && <Text fontSize="sm" color="indicator.orange.fg" data-testid="opc-booking-note">{`Not booked: ${card.bookingNote}`}</Text>}
        {slots.length > 1 && (
          <Box>
            <ErpGrid testId="opc-scheduled-logs" rows={slots} rowKey={(r, i) => `${r.fromTime}-${i}`} columns={[
              { key: "fromTime", label: "From Time", render: (r) => when(r.fromTime) },
              { key: "toTime", label: "To Time", render: (r) => when(r.toTime) },
              { key: "timeInMins", label: "Time (In Mins)", isNumeric: true, render: (r) => formatNumber(r.timeInMins) },
            ]} />
          </Box>
        )}
      </ErpSection>
      {/* ERPNext's Job Card › Sub Operations: each one's status, time and quantity from its entries; the last one's is the step's good */}
      <ErpSection title="Sub Operations" hidden={!(card.subOperations ?? []).length} testId="opc-sub-operations">
        <ErpGrid testId="opc-sub-operation-rows" rows={card.subOperations ?? []} rowKey={(r) => r.subOperation} columns={[
          { key: "label", label: "Operation", render: (r) => r.label },
          { key: "status", label: "Status", render: (r) => <Text as="span" color={r.status === "Complete" ? "indicator.green.fg" : "fg.muted"}>{r.status}</Text> },
          { key: "timeInMins", label: "Operation Time (min)", isNumeric: true, render: (r) => formatNumber(r.timeInMins) },
          { key: "completedTime", label: "Completed Time (min)", isNumeric: true, render: (r) => formatNumber(r.completedTime) },
          { key: "completedQty", label: "Completed Qty", isNumeric: true, render: (r) => formatNumber(r.completedQty) },
        ]} />
      </ErpSection>
    </Box>
  );

  // One list (owner 2026-12-04: "mix both"): its entries and its starts and pauses on the machine, in time order. What an
  // entry already says (its Complete, a desk entry, a shift change) is not listed twice
  const hhmm = (d) => new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const machineLog = (card.machineEvents ?? []).filter((e) => ["started", "paused", "resumed", "handover", "down", "up", "material", "stopped"].includes(e.kind));
  const whatOf = (r) => (r.final ? "Completed fully" : r.good + r.waste + r.notAccounted > 0 ? "Completed partly" : "Ran on the machine");
  const history = [
    ...card.rows.map((r) => ({ type: "entry", r, at: new Date(r.fromTime ?? r.at).getTime(), tie: 1 })),
    ...machineLog.map((e, i) => ({ type: "event", e, i, at: new Date(e.at).getTime(), tie: 0 })),
  ].sort((a, b) => a.at - b.at || a.tie - b.tie);
  const struck = (x, content) => <Text as="span" textDecoration={x.type === "entry" && x.r.reversed ? "line-through" : undefined}>{content}</Text>;
  const entries = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-entries">
      <ErpGrid rows={history} rowKey={(x) => (x.type === "entry" ? `entry-${x.r.rowNo}` : `event-${x.i}`)} rowTestId={(x) => (x.type === "entry" ? `entry-${x.r.rowNo}` : `opc-event-${x.e.kind}`)}
        empty="Nothing yet: Start it on its machine, or New entry at the desk" columns={[
        { key: "when", label: "When", render: (x) => struck(x, x.type === "event" ? when(x.e.at) : x.r.fromTime ? `${when(x.r.fromTime)} → ${hhmm(x.r.toTime)}` : when(x.r.at)) },
        { key: "what", label: "What", render: (x) => (x.type === "event"
          ? <Text as="span" color={x.e.kind === "down" ? "indicator.red.fg" : "fg.subtle"}>{x.e.text}</Text>
          : (
            <Box>
              {struck(x, <Text as="span" fontWeight="medium">{`${whatOf(x.r)}${x.r.subOperationLabel ? ` · ${x.r.subOperationLabel} (${formatNumber(x.r.completedQty ?? 0)})` : ""}`}</Text>)}
              {/* Its waste by reason and the floor stock it used, in its own row */}
              {(x.r.waste_lines.some((w) => w.reason) || x.r.materials.length > 0 || x.r.overWasteReason) && (
                <Text fontSize="xs" color="fg.subtle">{[...x.r.waste_lines.filter((w) => w.reason).map((w) => `${formatNumber(w.quantity)} ${w.reason}`), ...(x.r.overWasteReason ? [`waste over the allowance: ${x.r.overWasteReason}`] : []), ...x.r.materials.map((m) => `${formatNumber(m.quantity)} ${String(m.uom ?? "").toLowerCase()} ${m.itemName}`)].join(" · ")}</Text>
              )}
            </Box>
          )) },
        // A start or pause says all it can too (owner 2026-12-04): its shift, workstation, operator, the minutes it ran, who pressed it
        // A batch number per run (owner 2026-12-14): its card and row, written on the pallet tag; the trace links it on
        { key: "batch", label: "Run batch", render: (x) => (x.type === "entry" ? struck(x, `${card.number}/${x.r.rowNo}`) : "") },
        { key: "shift", label: "Shift", render: (x) => (x.type === "entry" ? x.r.shiftName : x.e.shiftName) || "" },
        { key: "machine", label: "Workstation", render: (x) => (x.type === "entry" ? x.r.machineName : x.e.machineName) || "" },
        { key: "operator", label: "Operator", render: (x) => (x.type === "entry" ? x.r.operatorName : x.e.operatorName) || "" },
        { key: "minutes", label: "Minutes", isNumeric: true, render: (x) => (x.type === "entry" ? minutesOf(x.r) : x.e.minutes != null ? (x.e.minutes > 0 && x.e.minutes < 1 ? "<1" : formatNumber(Math.round(x.e.minutes))) : "") },
        { key: "good", label: "Good", isNumeric: true, render: (x) => (x.type === "entry" ? formatNumber(x.r.good) : "") },
        { key: "waste", label: "Waste", isNumeric: true, render: (x) => (x.type === "entry" ? formatNumber(x.r.waste + x.r.notAccounted) : "") },
        { key: "by", label: "By", render: (x) => (x.type !== "entry" ? x.e.by || ""
          : x.r.reversed ? <Text as="span" color="indicator.red.fg">{`${x.r.correctedByRowNo ? `Corrected by entry ${x.r.correctedByRowNo}` : "Reversed"}${x.r.reversed.by ? ` (${x.r.reversed.by})` : ""}: ${x.r.reversed.reason}`}</Text>
            : x.r.correctsRowNo ? `${x.r.by || ""} · corrects entry ${x.r.correctsRowNo}` : x.r.by || "") },
      ]} />
    </Box>
  );

  const activity = <DocTimeline docId={id} testId="opc-activity" />;

  return (
    <Box bg="white" minH="100%">
      {confirmDialog}
      <Helmet><title>{`${card.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={card.number}
        indicator={<span data-testid="opc-status"><IndicatorPill type="operationCard" doc={card} /></span>}
        subtitle={[card.label, card.job.number, card.sobNumber].filter(Boolean).join(" · ")}
        primary={primary}
        secondary={secondary}
        menus={mayChange ? [{ label: "Status", items: statusMenu }, { label: "Create", items: createMenu }] : []}
        busy={busy}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        {overview}
        <ErpCard>
          <DocTabs stickyTop="64px" tabs={[
            { key: "details", label: "Details", content: details },
            { key: "entries", label: `Entries${live.length ? ` (${live.length})` : ""}`, content: entries },
            { key: "activity", label: "Activity", content: activity },
            // The job's raw material (owner 2026-12-04): issued, used, wasted, asked extra, returned
            { key: "raw-material", label: "Raw material", content: <RawMaterialTab opcId={id} mayChange={mayChange} mayReturn={hasPermission("materialIssue_issue")} /> },
          ]} />
        </ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its job, its workstation, its source, what was made from it */}
        <ErpSidebar side="right" testId="opc-connections" groups={[
          { label: "Work Order", items: [{ key: "job", label: card.job.number, to: `/admin/manufacturing/jobs/${jobId}` }, { key: "floor", label: "Its operations", sub: "Shop Floor", to: `/admin/manufacturing/shop-floor/${jobId}` }] },
          // Its machine on the Plant Floor board (owner 2026-12-02: no machine screen of its own)
          { label: "Workstation", items: card.machineId && !card.outside ? [{ key: "machine", label: card.machineName ?? "Its machine", sub: "Plant Floor", to: "/admin/manufacturing/machines" }] : [] },
          { label: "Takes from", items: sourceId ? [{ key: sourceId, label: card.source.label, to: `/admin/manufacturing/operation-cards/${sourceId}` }] : [] },
          ...madeFrom.map((g) => ({ label: g.label, items: g.items })),
        ]} />
      </Flex>
      <FieldsDialog isOpen={asking === "corrective"} onClose={() => setAsking(null)} title={`Corrective Operation Card for ${card.number}`} testId="corrective-dialog" busy={busy} saveLabel="Make card" initial={{ operation: card.operation, forOperation: card.operation, reworks: (card.totals?.waste ?? 0) > 0 ? "waste" : "good" }}
        prompt={`Rework at this step (${card.label}): it takes only what it reworks.`}
        fields={[
          // ERPNext's Corrective Job Card: a Corrective Operation (the step's own process, or one ticked on the Process Master) and For Operation
          ...(correctiveOptions?.operations?.length > 1 ? [{ key: "operation", label: "Corrective Operation", type: "select", options: correctiveOptions.operations.map((o) => [o.code, o.label]) }] : []),
          ...(correctiveOptions?.forOperations?.length > 1 ? [{ key: "forOperation", label: "For Operation", type: "select", options: correctiveOptions.forOperations.map((o) => [o.code, o.label]) }] : []),
          // Owner 2026-12-12: rework of the step's waste goes on to the next step; of pieces already good, feeds no step
          { key: "reworks", label: "What it reworks", type: "select", options: [["waste", "Its waste: the good goes on to the next step"], ["good", "Pieces already counted good: feeds no step"]] },
          { key: "quantity", label: `${card.unitOut} to rework`, type: "number", min: 1, required: true }, { key: "note", label: "Why", type: "textarea", required: true, placeholder: "e.g. ink set-off on 20 sheets" },
        ]}
        check={(v) => (Number(v.quantity) > 0 ? (String(v.note ?? "").trim().length < 5 ? "Say why (5 characters or more)" : "") : "How many?")} onSave={corrective} />
      {(asking === "order" || asking === "outward") && <OutwardDialog card={card} onClose={() => setAsking(null)} busy={busy} onSubmit={async (body) => {
        const made = await act(() => apiClient.post(`/subcontracting-order/outward/${id}`, body), { title: "Subcontracting Order", message: "A draft order is made: check it and Submit" }, "Not made");
        if (made?.data) { setAsking(null); navigate(`/admin/manufacturing/subcontracting-order/edit/${idOf(made.data)}`); }
      }} />}
      {asking === "end-down" && downNow && <EndDowntimeDialog down={downNow} machineName={card.machineName} busy={busy} onClose={() => setAsking(null)}
        onEnd={async (to) => { if (await act(() => apiClient.post(`/downtime-entries/${idOf(downNow)}/end`, { to }), { title: "Downtime stopped", message: `${card.machineName ?? "The machine"} runs again: Start the rest` }, "Not ended")) setAsking(null); }} />}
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
      <ReasonDialog isOpen={!!correcting?.asking} title="Correct the latest entry?" prompt="The latest entry is reversed and the corrected one saved in its place, together; both stay on the card, linked."
        placeholder="Why (e.g. typed 40, the count was 45)" confirmLabel="Next: the corrected entry" closeLabel="Not now" onConfirm={(reason) => setCorrecting({ reason })} onClose={() => setCorrecting(null)} />
      {correcting?.reason && <EntryDialog isOpen onClose={() => setCorrecting(null)} card={card} busy={busy} title={`Correct the latest entry: ${card.number}`} hideTime
        onSave={async (entry) => {
          if (await act(() => apiClient.post(`/operation-cards/${id}/correct`, { ...entry, reason: correcting.reason }), { title: "Entry corrected", message: `${card.number}: the latest entry is reversed and the corrected one saved` }, "Not corrected")) setCorrecting(null);
        }} />}
      {asking === "outward-complete" && (
        <EntryDialog isOpen onClose={() => setAsking(null)} busy={busy} title={`Complete: ${card.number} · ${card.label}`}
          card={{ ...card, totals: { ...card.totals, available: atJobWorker }, source: { ...card.source, label: `Sent to ${card.supplierName ?? "the job worker"}`, given: atJobWorker } }}
          outward={{ supplierName: card.supplierName, sentAt }}
          onSave={async (entry) => {
            const waste = (entry.waste ?? []).reduce((n, w) => n + Number(w.quantity || 0), 0);
            const done = await act(() => apiClient.post(`/job-work/opc/${id}/complete`, { good: entry.good, waste, final: !!entry.final }),
              { title: "Entry saved", message: `${card.number}: what came back from ${card.supplierName ?? "the job worker"} is entered` }, "Not saved");
            if (done) {
              setAsking(null);
              // Its Subcontracting Order, read again: all of it back, it is Completed by itself; still open with less back than
              // ordered, the rest is not coming (the step is fully complete): closed
              if (entry.final) {
                const fresh = await apiClient.get(`/subcontracting-order/of-step/${id}`).then((r) => r?.data ?? []).catch(() => []);
                const open = (fresh ?? []).find((o) => !["cancelled", "closed", "completed", "draft"].includes(o.status));
                if (open) {
                  await act(() => apiClient.post(`/subcontracting-order/${idOf(open)}/close`, { reason: `${card.number} is complete: the rest is not coming` }),
                    { title: "Order closed", message: `${open.number}: the rest is not coming` }, "Order not closed").catch(() => null);
                }
              }
            }
          }} />
      )}
      {finishing && <EntryDialog isOpen onClose={() => setFinishing(false)} card={card} busy={busy} title={`Complete: ${card.number} · ${card.label}`} initial={{ completion: "full", good: "0" }} hideTime
        onSave={async (entry) => {
          const done = await act(() => apiClient.post(`/operation-cards/${id}/entries`, entry), { title: "Step finished", message: `${card.number} is complete: it takes no more` }, "Not finished");
          if (done) {
            setFinishing(false);
            // Its Subcontracting Order, read again: still open with less back than ordered, the rest is not coming: closed
            if (card.outside) {
              const fresh = await apiClient.get(`/subcontracting-order/of-step/${id}`).then((r) => r?.data ?? []).catch(() => []);
              const open = (fresh ?? []).find((o) => !["cancelled", "closed", "completed", "draft"].includes(o.status));
              if (open) {
                await act(() => apiClient.post(`/subcontracting-order/${idOf(open)}/close`, { reason: `${card.number} is complete: ${formatNumber(t.good)} ${card.unitIn} received, the rest is not coming` }),
                  { title: "Order closed", message: `${open.number}: the rest is not coming` }, "Order not closed").catch(() => null);
              }
            }
          }
        }} />}
      {completing && <EntryDialog isOpen onClose={() => { setCompleting(false); setBreakdown(false); }} card={card} onSave={completeIt} busy={busy} title={`Complete: ${card.number} · ${card.label}`} fromTimer />}
      <JobWorkQc challanId={qcOf} onClose={() => setQcOf(null)} onDone={reload} />
      <FieldsDialog isOpen={!!deciding} onClose={() => setDeciding(null)} title={`Decide the hold of ${deciding?.number ?? ""}`} testId="decide-hold-dialog" busy={busy} saveLabel="Save decision"
        prompt={deciding ? `${formatNumber(deciding.onHold)} ${card.unitIn} on hold: ${deciding.holdReason}. Accepted go on to the next step; rejected wait for a Rejection Note.` : ""}
        initial={{ accepted: deciding?.onHold ?? 0, rejected: 0, note: "" }}
        check={(v) => (deciding && Math.round((Number(v.accepted || 0) + Number(v.rejected || 0) - Number(deciding.onHold)) * 1000) !== 0 ? `Accepted and rejected make the ${formatNumber(deciding.onHold)} ${card.unitIn} on hold, all at once` : "")}
        fields={[
          { key: "accepted", label: `Accepted (${card.unitIn})`, type: "number", min: 0, required: true },
          { key: "rejected", label: `Rejected (${card.unitIn})`, type: "number", min: 0, required: true },
          { key: "note", label: "What the second look found", type: "textarea", required: true, placeholder: "e.g. client approved the shade on the OK sheet" },
        ]}
        onSave={async (v) => {
          if (await act(() => apiClient.post(`/process-quality-checks/${idOf(deciding)}/decide-hold`, { accepted: Number(v.accepted || 0), rejected: Number(v.rejected || 0), note: v.note }), { title: "Hold decided", message: `${deciding.number}: ${formatNumber(v.accepted || 0)} accepted, ${formatNumber(v.rejected || 0)} rejected` }, "Not decided")) setDeciding(null);
        }} />
      {asking === "quality" && <ProcessQcDialog cardId={id} requestId={qcRequest} onClose={() => { setAsking(null); if (qcRequest) setParams({}, { replace: true }); }} busy={busy} onSave={async (body) => {
        if (await act(() => apiClient.post(`/process-quality-checks/opc/${id}`, body), { title: "Quality check saved", message: `${card.number}'s in-process check is recorded` }, "Not saved")) { setAsking(null); if (qcRequest) setParams({}, { replace: true }); }
      }} />}
      {asking === "first-piece" && <FirstPieceDialog cardId={id} onClose={() => setAsking(null)} busy={busy} onSave={async (body) => {
        const done = await act(() => apiClient.post(`/process-quality-checks/opc/${id}/first-piece/decide`, body), { title: "First piece checked", message: `${card.number}: its first piece is recorded` }, "Not saved");
        if (done) setAsking(null);
      }} />}
      {asking === "transfer" && <TransferDialog cardId={id} onClose={() => setAsking(null)} busy={busy} onSave={async (body) => {
        const done = await act(() => apiClient.post(`/wip-transfers/opc/${id}`, body), { title: "Transferred", message: `${formatNumber(body.quantity)} ${card.unitOut} in transit: the next step receives them` }, "Not transferred");
        if (done) setAsking(null);
      }} />}
      {asking === "pause" && <PauseDialog card={card} onClose={() => setAsking(null)} onPause={pauseIt} busy={busy}
        onBreakdown={() => { setAsking(null); setBreakdown(true); setCompleting(true); }} />}
      {asking === "start" && <StartDialog card={card} resume={paused} operatorId={timer.operatorId ?? ""} onClose={() => setAsking(null)} onStart={startIt} busy={busy} />}
      <ReasonDialog isOpen={reversing} title="Reverse the latest entry?" prompt="Its good and waste come off the step, and any floor stock it used goes back. Refused once the next step took what it gave."
        placeholder="Why (e.g. wrong count typed)" confirmLabel="Reverse" colorScheme="red" closeLabel="Not now" onConfirm={reverse} onClose={() => setReversing(false)} />
    </Box>
  );
}
