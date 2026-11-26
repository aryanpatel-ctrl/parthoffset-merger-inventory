import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ProgressBar } from "../../../shared/doc";
import { ErpCard, ErpHeadline, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import EntryDialog from "../components/EntryDialog";
import LoadProblem from "../../../shared/doc/LoadProblem";
import StartDialog from "../components/StartDialog";
import PauseDialog from "../components/PauseDialog";

/** HH:MM:SS of minutes (ERPNext: the workstation's job timer) */
const clock = (minutes) => [Math.floor(minutes / 60), Math.floor(minutes % 60), Math.floor((minutes * 60) % 60)].map((n) => String(n).padStart(2, "0")).join(":");
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/** The running card's time: what its runs measured, and the run now up to this second */
function useElapsed(timer) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!timer?.running) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timer?.running]);
  if (!timer) return 0;
  // The server's minutes include the run now up to when it read; the browser adds what passed since
  return timer.minutes + (timer.running ? Math.max(0, (now - timer.readAt) / 60000) : 0);
}

/**
 * A machine's screen (backend/docs/manufacturing-erp-flow.md F13; ERPNext: the Workstation dashboard and the Job Card's
 * Start / Pause / Complete), for an operator terminal: the card running on it with its timer (Pause, Complete), its queue
 * (Start; Resume for one paused), and whether it is down. Complete opens the card's entry with the minutes measured
 */
export default function MachineScreen() {
  const { id } = useParams();
  const { hasPermission } = usePermission();
  const mayRun = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [completing, setCompleting] = useState(null);
  const [starting, setStarting] = useState(null);
  const [pausing, setPausing] = useState(null);
  const read = useCallback(() => {
    apiClient.get(`/machine-screen/${id}`).then((res) => {
      const readAt = Date.now();
      const d = res.data;
      const mark = (c) => (c ? { ...c, timer: { ...c.timer, readAt } } : c);
      setData({ ...d, running: mark(d.running), queue: d.queue.map(mark) });
      setFailed(false);
    }).catch((e) => setFailed(e || true));
  }, [id]);
  useEffect(() => {
    read();
    const t = setInterval(read, 30_000);
    return () => clearInterval(t);
  }, [read]);
  const elapsed = useElapsed(data?.running?.timer);

  const go = async (cardId, path, done, body = {}) => { if (await act(() => apiClient.post(`/operation-cards/${cardId}/${path}`, body), done, "Not done")) read(); };
  // Start asks who runs it (ERPNext: Start Job asks the employee), a resume offers the one before
  const startIt = async (body) => {
    const c = starting;
    setStarting(null);
    await go(c._id ?? c.id, "start", c.timer.runs > 0 ? "Resumed" : "Started", body);
  };
  const openComplete = async (c) => {
    const card = await act(() => apiClient.get(`/operation-cards/${c._id ?? c.id}`));
    if (card) setCompleting({ card: card.data, minutes: Math.round(c.timer.minutes + (c.timer.running ? (Date.now() - c.timer.readAt) / 60000 : 0)) });
  };
  const complete = async (entry) => {
    const c = completing.card;
    if (await act(() => apiClient.post(`/operation-cards/${c._id ?? c.id}/complete`, entry), `${c.number}: entry saved`, "Not saved")) { setCompleting(null); read(); }
  };

  if (failed && !data) return <LoadProblem what="the machine" error={failed === true ? null : failed} onRetry={read} p={6} />;
  if (!data) return <Box p={6}><Skeleton h="200px" /></Box>;
  const r = data.running;
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-screen">
      <Helmet><title>{`${data.machine.name} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={data.machine.name} subtitle="The machine screen: start a card, pause it, complete it with what it gave"
        indicator={<span data-testid="machine-state"><IndicatorPill label={data.down ? "Down" : r ? "Running" : "Idle"} color={data.down ? "red" : r ? "green" : "gray"} /></span>} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
      {/* Its links only (owner 2026-11-17): what it does now is the page itself; a downtime is made on Downtime Entries */}
      <ErpSidebar side="right" testId="machine-sidebar" groups={[
        { label: "Downtime", items: data.down ? [{ label: data.down.number, sub: `Since ${when(data.down.from)}`, to: `/admin/manufacturing/downtime/${data.down._id ?? data.down.id}` }] : [], empty: "Not down" },
        { label: "Related", items: [{ label: "All machines", to: "/admin/manufacturing/machines" }, { label: "Machine Planning", to: "/admin/manufacturing/planning" }, { label: "Downtime Entries", to: "/admin/manufacturing/downtime" }] },
      ]} />
      <Box flex="1" minW={0} w="100%" display="grid" gap={4}>
        {data.down && <ErpHeadline color="red" testId="machine-down">{`Down since ${when(data.down.from)}: ${data.down.reason} (${data.down.number}). End its downtime to start a card.`}</ErpHeadline>}
        <ErpCard p={{ base: 4, md: 6 }} testId="machine-running">
          {!r ? <Text fontSize="lg" color="fg.subtle">Nothing running. Start a card below.</Text> : (
            <Flex gap={6} align="center" wrap="wrap">
              <Box flex="1" minW="14rem">
                <Text fontSize="sm" color="fg.subtle">Running</Text>
                <Text fontSize="2xl" fontWeight="semibold" color="fg.heading">{`${r.number} · ${r.operation}`}</Text>
                <Text fontSize="md" color="fg.muted">{`${r.jobNumber} · ${formatNumber(r.good)} good of ${formatNumber(r.plannedIn)} ${r.unitIn}`}</Text>
                <Box mt={3} maxW="28rem"><ProgressBar label="Done" unit={r.unitIn} total={r.plannedIn} testId="machine-progress" parts={[{ key: "good", label: "good", value: r.good, color: "green" }]} /></Box>
              </Box>
              <Text fontSize="5xl" fontWeight="semibold" fontFamily="mono" color="indicator.green.fg" data-testid="machine-timer">{clock(elapsed)}</Text>
              {mayRun && (
                <Flex gap={3}>
                  <Button size="lg" variant="secondary" onClick={() => setPausing(r)} isLoading={busy}>Pause</Button>
                  <Button size="lg" variant="primary" onClick={() => openComplete(r)} isLoading={busy}>Complete</Button>
                </Flex>
              )}
            </Flex>
          )}
        </ErpCard>
        <ErpCard testId="machine-queue">
          <Text px={5} pt={4} pb={2} fontSize="sm" fontWeight="semibold" color="fg.heading">Its cards</Text>
          {data.queue.length === 0 && <Text px={5} pb={5} fontSize="sm" color="fg.subtle">No card waits for this machine.</Text>}
          {data.queue.map((c) => {
            const paused = c.timer.runs > 0;
            const ready = c.jobStatus === "in_process";
            return (
              <Grid key={c._id ?? c.id} templateColumns={{ base: "1fr", md: "1fr 12rem 10rem" }} gap={3} px={5} py={3} borderTop="1px solid" borderColor="border.default" alignItems="center" data-testid={`queue-${c.number}`}>
                <Box>
                  <Text fontSize="md" fontWeight="medium" color="fg.heading">{`${c.number} · ${c.operation}${c.kind !== "step" ? ` (${c.kind})` : ""}`}</Text>
                  <Text fontSize="sm" color="fg.muted">{`${c.jobNumber} · ${formatNumber(c.good)} good of ${formatNumber(c.plannedIn)} ${c.unitIn} · may take ${formatNumber(c.available)}`}</Text>
                </Box>
                <Text fontSize="sm" color="fg.subtle">{c.plannedStart ? `Booked ${when(c.plannedStart)}` : "Not booked"}{paused ? ` · paused at ${clock(c.timer.minutes)}` : ""}</Text>
                {mayRun && (
                  <Flex gap={2} justify="flex-end">
                    {paused && <Button size="md" variant="secondary" onClick={() => openComplete(c)} isLoading={busy}>Complete</Button>}
                    <Button size="md" variant="primary" onClick={() => setStarting(c)} isLoading={busy} isDisabled={!!r || !!data.down || !ready}
                      title={!ready ? `${c.jobNumber} is ${String(c.jobStatus).replace(/_/g, " ")}` : undefined}>{paused ? "Resume" : "Start"}</Button>
                  </Flex>
                )}
              </Grid>
            );
          })}
        </ErpCard>
      </Box>
      </Flex>
      {/* Pause asks why (owner 2026-11-21): a machine reason records the downtime, Resume ends it */}
      {pausing && <PauseDialog card={{ ...pausing, machineName: data.machine.name, plantId: data.machine.plantId }} onClose={() => setPausing(null)} busy={busy}
        onPause={async (body) => { const c = pausing; setPausing(null); await go(c._id ?? c.id, "pause", body.reasonId ? `Paused: ${data.machine.name} is down` : "Paused", body); }} />}
      {starting && <StartDialog card={{ ...starting, machineName: data.machine.name }} resume={starting.timer.runs > 0} operatorId={starting.timer.operatorId ?? ""} onClose={() => setStarting(null)} onStart={startIt} busy={busy} />}
      {completing && (
        <EntryDialog isOpen onClose={() => setCompleting(null)} card={completing.card} onSave={complete} busy={busy}
          title={`Complete: ${completing.card.number} · ${completing.card.label}`} fromTimer />
      )}
    </Box>
  );
}
