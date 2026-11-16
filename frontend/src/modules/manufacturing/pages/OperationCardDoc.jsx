import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ProgressBar, ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, ErpTimeline, IndicatorPill } from "../../../shared/erp";
import EntryDialog from "../components/EntryDialog";
import FieldsDialog from "../components/FieldsDialog";
import StartDialog from "../components/StartDialog";
import ProcessQcDialog from "../components/ProcessQcDialog";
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

/**
 * An Operation Card (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card form): one step of a job in
 * production. The page head: its number, status, Status ▾ (Reverse the latest entry), the primary New entry. On the left
 * its job and the step before it. The dashboard: what it may take now, its progress (good, waste, what is left). Tabs:
 * Details (the step as planned), Entries (its time rows: who, when, minutes, good, waste, final), Activity
 */
export default function OperationCardDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: card, error: failed, reload } = useFlowDoc(`/operation-cards/${id}`);
  const { busy, act } = useDocAction();
  const [entering, setEntering] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [asking, setAsking] = useState(null);
  const [completing, setCompleting] = useState(false);
  const seconds = useTimer(card?.time?.timer);

  if (failed) return <DocNotFound name="Operation Card" backTo="/admin/manufacturing/operation-cards" backLabel="Back to Operation Cards" error={failed} onRetry={reload} />;
  if (!card) return <DocLoading name="Operation Card" />;

  const mayEnter = hasPermission("jobcardgenerate_update");
  const t = card.totals;
  const live = card.rows.filter((r) => !r.reversed);
  const jobId = card.job._id ?? card.job.id;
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
    if (made) { setAsking(null); navigate(`/admin/manufacturing/operation-cards/${made.data._id}`); }
  };
  // F12: booked on its machine by hand, or the booking taken off
  const book = async (v) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/book`, { start: v.start }), "Booked", "Not booked")) setAsking(null);
  };
  const unbook = () => act(() => apiClient.post(`/operation-cards/${id}/unbook`, {}), "Booking taken off", "Not taken off");
  const receiveRework = async (v) => {
    const done = await act(() => apiClient.post(`/operation-cards/${id}/rework-receipt`, { quantity: Number(v.quantity || 0), final: !!v.final }), "Reworked pieces received", "Not received");
    if (done) { setAsking(null); navigate(`/admin/manufacturing/receipts/${done.data._id}`); }
  };
  // Start / Pause / Resume / Complete on its machine (ERPNext: the Job Card's Start Job, Pause Job, Resume Job, Complete Job)
  const timer = card.time?.timer ?? { running: false, runs: 0 };
  const liveCard = !["completed", "cancelled"].includes(card.status);
  const onMachine = mayEnter && jobRunning && liveCard && !!card.machineId && !card.outside;
  const paused = !timer.running && timer.runs > 0;
  const startIt = async (body) => {
    setAsking(null);
    await act(() => apiClient.post(`/operation-cards/${id}/start`, body), paused ? `${card.number} resumed` : `${card.number} started`, "Not started");
  };
  const pauseIt = () => act(() => apiClient.post(`/operation-cards/${id}/pause`, {}), `${card.number} paused`, "Not paused");
  const completeIt = async (entry) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/complete`, entry), `${card.number}: entry saved`, "Not saved")) setCompleting(false);
  };
  const primary = onMachine && timer.running ? { label: "Complete", onClick: () => setCompleting(true) }
    : onMachine ? { label: paused ? "Resume" : "Start", onClick: () => setAsking("start") }
      : mayEnter && jobRunning && liveCard ? { label: "New entry", onClick: () => setEntering(true) }
        : mayEnter && jobRunning && kind === "rework" && (toReceive > 0 || card.status === "completed") ? { label: "Receive reworked pieces", onClick: () => setAsking("receive") } : undefined;
  const secondary = [
    { label: "Pause", hidden: !onMachine || !timer.running, onClick: pauseIt },
    { label: "Complete", hidden: !onMachine || !paused, onClick: () => setCompleting(true) },
    { label: "New entry", hidden: !onMachine || timer.running, onClick: () => setEntering(true) },
  ];
  const headline = kind === "corrective" && card.status !== "cancelled" && card.status !== "completed" ? { color: "yellow", text: `Corrective card: reworks ${formatNumber(card.plannedIn)} ${card.unitIn} of ${card.corrects?.number ?? "a step"}${card.note ? ` (${card.note})` : ""}. It feeds no step.` }
    : kind === "rework" && card.status !== "cancelled" ? { color: "yellow", text: `Rework of ${formatNumber(card.reworkOf?.quantity ?? card.plannedIn)} pieces rejected on ${card.reworkOf?.checkNumber ?? "a QC check"}${card.note ? ` (${card.note})` : ""}: ${formatNumber(t.good)} reworked, ${formatNumber(card.reworkReceived ?? 0)} received again.` }
    : card.status === "cancelled" ? { color: "red", text: "Cancelled: its job went back to open." }
    : card.status === "completed" ? { color: "green", text: `Completed: ${formatNumber(t.good)} good, ${formatNumber(t.waste + t.notAccounted)} waste${card.time?.minutes ? ` in ${formatNumber(card.time.minutes)} minutes` : ""}. It takes no more.` }
    : timer.running && jobRunning ? { color: "orange", text: `Running on ${card.machineName}${timer.operator ? ` by ${timer.operator}` : ""} since ${when(timer.runningSince)}: Pause stops its timer, Complete enters what it gave.` }
    : paused && jobRunning ? { color: "blue", text: `On hold: paused at ${clock(seconds)}${timer.operator ? ` (${timer.operator})` : ""}. Resume goes on; Complete enters what it gave in that time.` }
      : card.job.status === "not_started" ? { color: "orange", text: `Its job ${card.job.number} is not started: send its material first (Start, on the job's page).` }
        : card.job.status === "stopped" ? { color: "red", text: `Its job ${card.job.number} is stopped: open it again first.` }
          : { color: t.available > 0 ? "blue" : "yellow", text: t.available > 0 ? `Ready for ${formatNumber(t.available)} more ${card.unitIn}: ${card.source.label.toLowerCase()} gave ${formatNumber(card.source.given)}, ${formatNumber(t.taken)} taken so far.` : `Waiting: ${card.source.label.toLowerCase()} gave ${formatNumber(card.source.given)}, all of it taken. Enter more once it gives more.` };

  const details = (
    <Box>
      <ErpSection title="Operation">
        <ErpFields columns={[
          [
            { label: "Operation", value: card.label },
            { label: "Job", value: card.job.number },
            { label: "Product (SOB)", value: card.sobNumber },
            { label: "Workstation", value: card.machineName || (card.outside ? "Outside" : "") },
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
          [{ label: "Takes from", value: card.source.label }, { label: "It gave", value: formatNumber(card.source.given) }],
          [{ label: "Taken so far", value: formatNumber(t.taken) }, { label: "May take now", value: formatNumber(t.available), testId: "opc-available" }],
        ]} />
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

  // Its downtime (F9): the machine stopped while it ran
  const stops = card.downtime ?? [];
  const downtime = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-downtime">
      <ErpGrid rows={stops} rowKey={(d) => d._id ?? d.id} onRowClick={(d) => navigate(`/admin/manufacturing/downtime/${d._id ?? d.id}`)} empty="No downtime entered against it." columns={[
        { key: "number", label: "Downtime Entry", render: (d) => <Text as="span" fontWeight="medium">{d.number}</Text> },
        { key: "machine", label: "Workstation", render: (d) => d.machineName },
        { key: "reason", label: "Stop reason", render: (d) => d.reason },
        { key: "from", label: "From", render: (d) => d.from.replace("T", " ") },
        { key: "to", label: "To", render: (d) => (d.to ? d.to.replace("T", " ") : "still down") },
        { key: "minutes", label: "Minutes", isNumeric: true, render: (d) => formatNumber(d.minutes) },
      ]} />
    </Box>
  );

  const activity = (
    <Box px={{ base: 3, md: 5 }} py={4}>
      <ErpTimeline testId="opc-activity" when={(at) => timeAgo(at)} items={[...card.rows].reverse().flatMap((r) => [
        ...(r.reversed ? [{ key: `rev-${r.rowNo}`, by: "", text: `reversed entry ${r.rowNo}`, at: r.reversed.at, detail: r.reversed.reason }] : []),
        { key: `row-${r.rowNo}`, by: r.by, text: `entered ${formatNumber(r.good)} good${r.waste + r.notAccounted ? `, ${formatNumber(r.waste + r.notAccounted)} waste` : ""}${r.final ? " (final)" : ""}`, at: r.at, detail: r.note || undefined },
      ])} />
    </Box>
  );

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${card.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={card.number}
        indicator={<span data-testid="opc-status"><IndicatorPill type="operationCard" doc={card} /></span>}
        subtitle={[card.label, card.job.number, card.machineName].filter(Boolean).join(" · ")}
        primary={primary}
        secondary={secondary}
        aside={(timer.running || paused) && <Text fontFamily="mono" fontSize="lg" fontWeight="semibold" color={timer.running ? "indicator.orange.fg" : "fg.subtle"} data-testid="opc-timer" px={2}>{clock(seconds)}</Text>}
        menus={[
          { label: "Status", items: [
            { label: "Reverse the latest entry…", danger: true, hidden: !mayEnter || live.length === 0 || card.status === "cancelled", onClick: () => setReversing(true) },
            { label: "Book on its machine…", hidden: !mayEnter || !card.machineId || ["completed", "cancelled"].includes(card.status), onClick: () => setAsking("book") },
            { label: "Take the booking off", hidden: !mayEnter || !card.plannedStart || ["completed", "cancelled"].includes(card.status), onClick: unbook },
          ] },
          { label: "Create", items: [
            { label: "In-process quality check", hidden: !mayEnter || card.status === "cancelled", onClick: () => setAsking("quality") },
            { label: "Downtime Entry", hidden: !mayEnter || card.status === "cancelled", onClick: () => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`) },
            { label: "Job Work Challan", hidden: !mayEnter || !jobRunning || !card.outside || ["completed", "cancelled"].includes(card.status), onClick: () => setAsking("challan") },
            { label: "Corrective Operation Card", hidden: !mayEnter || !jobRunning || kind !== "step" || card.status === "cancelled", onClick: () => setAsking("corrective") },
            { label: "Receipt of reworked pieces", hidden: !mayEnter || !jobRunning || kind !== "rework" || card.status === "cancelled", onClick: () => setAsking("receive") },
          ] },
        ]}
        more={[{ label: "Open the job", onClick: () => navigate(`/admin/manufacturing/jobs/${jobId}`) }, { label: "Its machine screen", hidden: !card.machineId, onClick: () => navigate(`/admin/manufacturing/machines/${card.machineId}`) }, { label: "Reload", onClick: reload }]}
        busy={busy}
      />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="opc-sidebar" groups={[
          { label: "Job", items: [{ label: card.job.number, sub: "Production Job", status: { type: "job", doc: card.job }, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Takes from", items: [card.source._id || card.source.id ? { label: card.source.label, sub: kind === "step" ? "The step before it" : "The step it reworks", to: `/admin/manufacturing/operation-cards/${card.source._id ?? card.source.id}` } : { label: card.source.label, sub: `${formatNumber(card.source.given)} ${card.unitIn}` }] },
          { label: "Workstation", items: card.machineId ? [{ label: card.machineName ?? "Its machine", sub: card.outside ? "At a job worker" : "Its machine screen", to: card.outside ? undefined : `/admin/manufacturing/machines/${card.machineId}` }] : [], empty: card.outside ? undefined : "No workstation" },
          { label: "Quality", count: (card.qualityChecks ?? []).length || undefined, items: (card.qualityChecks ?? []).map((q) => ({ key: q._id ?? q.id, label: q.number, sub: q.status === "cancelled" ? "Cancelled" : q.result === "rejected" ? "Rejected" : "Accepted", testId: `pqc-${q.number}`, to: `/admin/manufacturing/in-process-checks/${q._id ?? q.id}` })),
            empty: "No in-process check yet", action: mayEnter && card.status !== "cancelled" ? { label: "+ Check", onClick: () => setAsking("quality") } : undefined },
          { label: "Corrective cards", count: (card.correctives ?? []).length || undefined, items: (card.correctives ?? []).map((c) => ({ key: c._id ?? c.id, label: c.number, status: { type: "operationCard", doc: c }, to: `/admin/manufacturing/operation-cards/${c._id ?? c.id}` })) },
          { label: "Job work", count: (card.challans ?? []).length || undefined, items: (card.challans ?? []).map((c) => ({ key: c._id ?? c.id, label: c.number, sub: "Job Work Challan", status: { type: "jobWork", doc: c }, to: `/admin/manufacturing/job-work/${c._id ?? c.id}` })) },
          { label: "Downtime", count: stops.length || undefined, items: stops.map((d) => ({ key: d._id ?? d.id, label: d.number, sub: `${d.reason} · ${formatNumber(d.minutes)} min`, status: { type: "downtime", doc: d }, to: `/admin/manufacturing/downtime/${d._id ?? d.id}` })),
            action: mayEnter && card.status !== "cancelled" && card.machineId ? { label: "+ Downtime", to: `/admin/manufacturing/downtime/new?opcId=${id}` } : undefined, empty: card.machineId && !card.outside ? "None" : undefined },
        ]} meta={[{ key: "entries", text: `${live.length} ${live.length === 1 ? "entry" : "entries"}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="opc-dashboard">
            <Box mb={4}><ErpHeadline color={headline.color} testId="opc-headline">{headline.text}</ErpHeadline></Box>
            <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={6}>
              <ProgressBar label={`What it takes (${card.unitIn})`} unit={card.unitIn} total={t.taken + t.available} testId="opc-progress" parts={[
                { key: "good", label: "good", value: t.good, color: "green" },
                { key: "waste", label: "waste", value: t.waste + t.notAccounted, color: "red" },
              ]} />
              <ProgressBar label="Waste against its allowance" total={card.allowance} testId="opc-waste" parts={[
                { key: "waste", label: "waste", value: t.waste + t.notAccounted, color: t.overWaste ? "red" : "yellow" },
              ]} />
            </Grid>
          </ErpCard>
          <ErpCard>
            <DocTabs stickyTop="64px" tabs={[
              { key: "details", label: "Details", content: details },
              { key: "entries", label: `Entries${live.length ? ` (${live.length})` : ""}`, content: entries },
              { key: "downtime", label: `Downtime${stops.length ? ` (${stops.length})` : ""}`, content: downtime },
              { key: "activity", label: "Activity", content: activity },
            ]} />
          </ErpCard>
        </Box>
      </Flex>
      <FieldsDialog isOpen={asking === "corrective"} onClose={() => setAsking(null)} title={`Corrective Operation Card for ${card.number}`} testId="corrective-dialog" busy={busy} saveLabel="Make card"
        prompt={`Rework at this step (${card.label}): its time is in the job's cost. It takes only what it reworks and feeds no step.`}
        fields={[{ key: "quantity", label: `${card.unitOut} to rework`, type: "number", min: 1, required: true }, { key: "note", label: "Why", type: "textarea", required: true, placeholder: "e.g. ink set-off on 20 sheets" }]}
        check={(v) => (Number(v.quantity) > 0 ? (String(v.note ?? "").trim().length < 5 ? "Say why (5 characters or more)" : "") : "How many?")} onSave={corrective} />
      <ChallanDialog isOpen={asking === "challan"} onClose={() => setAsking(null)} opcId={id} busy={busy} onSave={async (body) => {
        const made = await act(() => apiClient.post(`/job-work/opc/${id}`, body), "Sent to the job worker", "Not sent");
        if (made) { setAsking(null); navigate(`/admin/manufacturing/job-work/${made.data._id}`); }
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
