import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Box, Button, ButtonGroup, Checkbox, Flex, Grid, IconButton, Input, InputGroup, InputLeftElement, Select, Skeleton, Text, Tooltip } from "@chakra-ui/react";
import { RepeatIcon, SearchIcon } from "@chakra-ui/icons";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpPageHead, IndicatorPill } from "../../../shared/erp";
import { usePermission } from "../../../hooks/usePermission";
import PlantFloorBoard, { CardLegend } from "./PlantFloorBoard";
import { ReasonDialog } from "../../../shared/doc";
import { useCustomToast } from "../../../hooks/useCustomToast";

// ERPNext's Workstation statuses on its Plant Floor: set by hand (Problem, Maintenance, Setup) or from its cards
// (Production while one runs, Idle while one is paused, Off otherwise; Problem while it is down)
const STATE = { Problem: ["Problem", "red"], Maintenance: ["Maintenance", "yellow"], Setup: ["Setup", "purple"], Production: ["Production", "orange"], Idle: ["Idle", "blue"], Off: ["Off", "gray"] };
const ORDER = ["Problem", "Maintenance", "Setup", "Production", "Idle", "Off"];
const idOf = (x) => x._id ?? x.id;
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const span = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`);
// The board or the list (owner 2026-12-02: the board first), and machines with work only: kept in this browser
const VIEW_KEY = "plantFloor.view";
const WORK_KEY = "plantFloor.withWork";
const saved = (k, fallback) => { try { return window.localStorage.getItem(k) ?? fallback; } catch { return fallback; } };
const keep = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* not kept */ } };
// The card states counted in the legend: running, started and paused are in process
const GROUP = { running: "running", started: "running", on_hold: "running", ready: "ready", waiting: "waiting", qc: "qc", qc_rejected: "qc_rejected" };
const TILES = [["Problem", "Down", "red"], ["Production", "Production", "orange"], ["Idle", "Idle", "blue"], ["Setup", "Setup", "purple"], ["Maintenance", "Maintenance", "yellow"], ["Off", "Off", "gray"]];

/** A link inside a row: a card, a job or a stop */
function Go({ to, children, testId }) {
  const navigate = useNavigate();
  return <Text as="button" type="button" fontSize="sm" fontWeight="medium" color="fg.link" textAlign="left" onClick={() => navigate(to)} data-testid={testId}>{children}</Text>;
}

/**
 * Manufacturing › Shop Floor › Machine Screen (owner 2026-11-17: the shop floor on one screen, by machine): each machine
 * with what it does now (the card it runs, its job, who runs it and for how long; or why it is stopped and since when),
 * what waits on it next, and Open screen (the operator's Start, Pause, Resume and Complete; F13). What needs a person is
 * first: stopped machines, then running, on hold, idle. Filtered by state and machine type. Read again every 30 seconds
 */
export default function MachineScreens() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayRun = hasPermission("jobcardgenerate_update");
  const [state, setState] = useState("all");
  const [type, setType] = useState("");
  const [view, setView] = useState(() => (saved(VIEW_KEY, "board") === "list" ? "list" : "board"));
  const [withWork, setWithWork] = useState(() => saved(WORK_KEY, "1") === "1");
  const [search, setSearch] = useState("");
  const chooseView = (v) => { setView(v); keep(VIEW_KEY, v); };
  // A card dropped (owner 2026-12-02): asked why, then its machine's queue saved or the card moved; refused in the dialog
  const [arranging, setArranging] = useState(null);
  const { showSuccess } = useCustomToast();
  const arrange = async (reason) => {
    const a = arranging;
    const res = a.order
      ? await apiClient.post(`/machine-screen/${idOf(a.to)}/queue`, { order: a.order, moved: a.card.opcId, reason })
      : await apiClient.post(`/machine-screen/cards/${a.card.opcId}/move`, { machineId: idOf(a.to), before: a.before, reason });
    const note = res?.data?.note;
    showSuccess(a.order ? "Queue saved" : `Moved to ${a.to.name}`, note || (a.order ? `${a.card.number} is at its new place on ${a.to.name}` : `${a.card.number} (${a.card.jobNumber}) is on ${a.to.name} now, booked again with its job`));
    setArranging(null);
    list.refetch();
  };
  const chooseWithWork = (v) => { setWithWork(v); keep(WORK_KEY, v ? "1" : "0"); };
  const list = useQuery({ queryKey: ["shop-floor-machines"], queryFn: async () => (await apiClient.get("/machine-screen/floor"))?.data ?? { machines: [] }, refetchInterval: 30_000 });
  const machines = list.data?.machines ?? [];
  const counts = machines.reduce((t, m) => ({ ...t, [m.status]: (t[m.status] ?? 0) + 1 }), {});
  const types = [...new Set(machines.map((m) => m.type).filter(Boolean))].sort();
  const shown = machines.filter((m) => (state === "all" || m.status === state) && (!type || m.type === type))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const waitingAll = machines.reduce((t, m) => t + (m.waiting ?? 0), 0);
  const cardPage = (opcId) => `/admin/manufacturing/operation-cards/${opcId}`;
  // The board: the machines filtered as the list, each machine's cards narrowed by the search (job, customer, product,
  // operation card, process); with a search only the machines with a card it finds; with work only, those with a card,
  // running or down
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const boardMachines = useMemo(() => shown
    .map((m) => ({ ...m, cards: (m.cards ?? []).filter((c) => !words.length || words.every((w) => [c.jobNumber, c.customer, c.product, c.sobNumber, c.number, c.operation].filter(Boolean).join(" ").toLowerCase().includes(w))) }))
    .filter((m) => (words.length ? m.cards.length > 0 : !withWork || m.cards.length > 0 || m.running || m.down))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  , [shown, search, withWork]);
  const cardCounts = machines.flatMap((m) => m.cards ?? []).reduce((t, c) => { const g = GROUP[c.state] ?? "waiting"; return { ...t, [g]: (t[g] ?? 0) + 1 }; }, {});
  const hiddenFree = !words.length && withWork ? shown.length - boardMachines.length : 0;
  const openCard = (c) => navigate(`/admin/manufacturing/operation-cards/${mayRun && !["waiting", "done"].includes(c.state) ? "edit/" : ""}${c.opcId}`);
  const updated = list.dataUpdatedAt ? new Date(list.dataUpdatedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : null;

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-screens">
      <Helmet><title>Plant Floor | Parthoffset</title></Helmet>
      <ErpPageHead title="Plant Floor" subtitle={list.data ? `${ORDER.filter((k) => counts[k]).map((k) => `${counts[k]} ${STATE[k][0]}`).join(" · ")} · ${waitingAll} ${waitingAll === 1 ? "card waits" : "cards wait"}` : "Each machine: what it runs now and what is next"} />
      <ReasonDialog
        isOpen={!!arranging}
        title={arranging ? (arranging.order ? `Move ${arranging.card.number} in ${arranging.to.name}'s queue?` : `Move ${arranging.card.number} to ${arranging.to.name}?`) : ""}
        prompt={arranging ? (arranging.order
          ? `${arranging.card.jobNumber} · ${arranging.card.operation}: it goes to place ${arranging.order.indexOf(arranging.card.opcId) + 1} of ${arranging.order.length}. The operator takes the top card first.`
          : `${arranging.card.jobNumber} · ${arranging.card.operation} leaves ${arranging.from?.name ?? "its machine"}; its job's steps not started are booked again.`) : ""}
        placeholder="Why (for example: the client called, same plates on this press)"
        minLength={5}
        confirmLabel={arranging?.order ? "Save the queue" : "Move it"}
        onConfirm={arrange}
        onClose={() => setArranging(null)}
      />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {list.isError && !machines.length && <LoadProblem what="the machines" error={list.error} onRetry={list.refetch} />}
        {list.isLoading && <Skeleton h="200px" />}
        {list.data && machines.length === 0 && <Text color="fg.subtle">No machine at the plant: add machines under Setup › Machines.</Text>}
        {machines.length > 0 && (
          <>
            {/* The machines by status (each filters), then the cards on the floor */}
            <Grid templateColumns={{ base: "repeat(2, 1fr)", md: "repeat(4, 1fr)", xl: "repeat(7, 1fr)" }} gap={3} mb={4} data-testid="shop-floor-filters">
              {[["all", "All machines", "gray", machines.length], ...TILES.map(([k, l, c]) => [k, l, c, counts[k] ?? 0])].filter(([k, , , n]) => k === "all" || n > 0 || ["Problem", "Production", "Idle", "Off"].includes(k)).map(([k, l, c, n]) => (
                <Box key={k} as="button" type="button" onClick={() => setState(k)} aria-pressed={state === k} data-testid={`shop-floor-state-${k}`}
                  textAlign="left" bg="white" border="1px solid" borderColor={state === k ? `${c === "gray" ? "brand" : c}.400` : "border.default"} borderLeft="4px solid" borderLeftColor={`${c}.400`}
                  borderRadius="lg" px={3} py={2.5} boxShadow={state === k ? "md" : "xs"} transition="box-shadow .15s" _hover={{ boxShadow: "md" }}>
                  <Text fontSize="2xl" fontWeight="700" color="fg.heading" lineHeight="1">{n}</Text>
                  <Text mt={1} fontSize="xs" color="fg.subtle">{l}</Text>
                </Box>
              ))}
            </Grid>
            <Flex gap={3} mb={3} wrap="wrap" align="center" bg="white" border="1px solid" borderColor="border.default" borderRadius="lg" px={3} py={2}>
              {view === "board" && (
                <InputGroup size="sm" w={{ base: "100%", md: "20rem" }}>
                  <InputLeftElement pointerEvents="none"><SearchIcon color="gray.400" /></InputLeftElement>
                  <Input placeholder="Search a job, customer, product, card or process" value={search} onChange={(e) => setSearch(e.target.value)} borderRadius="md" data-testid="floor-search" />
                </InputGroup>
              )}
              {types.length > 1 && (
                <Select size="sm" w="12rem" value={type} onChange={(e) => setType(e.target.value)} aria-label="Workstation Type">
                  <option value="">Every Workstation Type</option>
                  {types.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              )}
              {view === "board" && <Checkbox size="sm" isChecked={withWork} onChange={(e) => chooseWithWork(e.target.checked)} data-testid="floor-with-work">Only machines with work</Checkbox>}
              <Flex ml={{ md: "auto" }} align="center" gap={2}>
                {updated && <Text fontSize="xs" color="fg.subtle" data-testid="floor-updated">{`Updated ${updated} · every 30 s`}</Text>}
                <Tooltip label="Read again now" hasArrow><IconButton size="xs" variant="ghost" aria-label="Read again" icon={<RepeatIcon />} isLoading={list.isFetching} onClick={() => list.refetch()} /></Tooltip>
                <ButtonGroup size="xs" isAttached variant="outline" data-testid="floor-view-switch">
                  <Button onClick={() => chooseView("board")} isActive={view === "board"} data-testid="floor-view-board">Board</Button>
                  <Button onClick={() => chooseView("list")} isActive={view === "list"} data-testid="floor-view-list">List</Button>
                </ButtonGroup>
              </Flex>
            </Flex>
            {view === "board" && (
              <Flex mb={3} justify="space-between" align="center" wrap="wrap" gap={2}>
                <CardLegend counts={cardCounts} />
                {hiddenFree > 0 && <Text fontSize="xs" color="fg.subtle">{`${hiddenFree} machine${hiddenFree === 1 ? "" : "s"} with nothing on ${hiddenFree === 1 ? "it" : "them"} not shown`}</Text>}
              </Flex>
            )}
          </>
        )}
        {view === "board" && machines.length > 0 && shown.length > 0 && (
          boardMachines.length
            ? <PlantFloorBoard machines={boardMachines} onOpenCard={openCard} onOpenMachine={(m) => navigate(`/admin/manufacturing/machines/${idOf(m)}`)} onArrange={mayRun ? setArranging : undefined} />
            : <Text color="fg.subtle" py={6} textAlign="center">{words.length ? `No card on these machines matches "${search}"` : "No machine has work now: untick Only machines with work to see them all"}</Text>
        )}
        {machines.length > 0 && shown.length === 0 && <Text color="fg.subtle">No machine is like that now.</Text>}
        {view === "list" && shown.map((m) => {
          const [label, color] = STATE[m.status] ?? STATE.Off;
          return (
            <ErpCard key={idOf(m)} mb={3} p={0} testId={`machine-${m.name}`}>
              <Grid templateColumns={{ base: "1fr", lg: "16rem 1fr 1fr auto" }} gap={4} p={4} borderLeft="4px solid" borderLeftColor={`indicator.${color}.fg`} borderRadius="md" alignItems="start">
                <Box minW={0}>
                  <Text fontSize="md" fontWeight="semibold" color="fg.heading" noOfLines={1}>{m.name}</Text>
                  <Text fontSize="xs" color="fg.subtle" mb={2}>{m.type || "Machine"}</Text>
                  <span data-testid="floor-machine-state"><IndicatorPill label={label} color={color} /></span>
                </Box>
                <Box minW={0} data-testid="machine-now">
                  <Text fontSize="xs" color="fg.subtle" mb={1}>Now</Text>
                  {m.down && (
                    <Box mb={m.running ? 2 : 0}>
                      <Go to={`/admin/manufacturing/downtime/${m.down._id ?? m.down.id}`}>{`${m.down.number} · ${m.down.reason}`}</Go>
                      <Text fontSize="xs" color="indicator.red.fg">{`Down for ${span(m.down.minutes ?? 0)}, since ${when(m.down.since)}`}</Text>
                    </Box>
                  )}
                  {m.running && (
                    <Box>
                      <Go to={cardPage(m.running.opcId)} testId="machine-running-card">{`${m.running.number} · ${m.running.operation}`}</Go>
                      <Text fontSize="xs" color="fg.muted">{`${m.running.jobNumber} · running ${span(m.running.minutes)}${m.running.operator ? ` · ${m.running.operator}` : ""}`}</Text>
                    </Box>
                  )}
                  {m.paused && !m.running && <Go to={cardPage(m.paused.opcId)}>{`${m.paused.number} on hold`}</Go>}
                  {!m.down && !m.running && !m.paused && <Text fontSize="sm" color="fg.subtle">Nothing running</Text>}
                </Box>
                <Box minW={0} data-testid="machine-queue">
                  <Text fontSize="xs" color="fg.subtle" mb={1}>{`Waiting on it (${m.waiting ?? 0})`}</Text>
                  {(m.queue ?? []).length === 0 && <Text fontSize="sm" color="fg.subtle">No card waits</Text>}
                  {(m.queue ?? []).map((c) => (
                    <Box key={c.opcId} mb={1.5}>
                      <Go to={cardPage(c.opcId)}>{`${c.number} · ${c.operation}`}</Go>
                      <Text fontSize="xs" color="fg.muted">{`${c.jobNumber}${c.status === "on_hold" ? " · on hold" : c.status === "work_in_progress" ? " · in progress" : ""}${c.from ? ` · booked ${when(c.from)}` : ""}`}</Text>
                    </Box>
                  ))}
                  {(m.waiting ?? 0) > (m.queue ?? []).length && <Text fontSize="xs" color="fg.subtle">{`and ${m.waiting - m.queue.length} more`}</Text>}
                </Box>
                <Button size="sm" variant="primary" onClick={() => navigate(`/admin/manufacturing/machines/${idOf(m)}`)}>Open screen</Button>
              </Grid>
            </ErpCard>
          );
        })}
      </Box>
    </Box>
  );
}
