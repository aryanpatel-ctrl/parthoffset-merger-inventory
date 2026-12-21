import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Box, Button, ButtonGroup, Checkbox, Flex, Grid, IconButton, Input, InputGroup, InputLeftElement, Select, Skeleton, Text, Tooltip } from "@chakra-ui/react";
import { RepeatIcon, SearchIcon } from "@chakra-ui/icons";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, IndicatorPill } from "../../../shared/erp";
import { usePermission } from "../../../hooks/usePermission";
import PlantFloorBoard, { CardLegend } from "./PlantFloorBoard";
import { ReasonDialog } from "../../../shared/doc";
import { useCustomToast } from "../../../hooks/useCustomToast";

// ERPNext's Workstation statuses on its Plant Floor: set by hand (Problem, Maintenance, Setup) or from its cards
// (Production while one runs, Idle while one is paused, Off otherwise; Problem while it is down)
const STATE = { Problem: ["Problem", "red"], Maintenance: ["Maintenance", "yellow"], Setup: ["Setup", "purple"], Production: ["Production", "green"], Idle: ["Idle", "orange"], Off: ["Off", "gray"] };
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
const GROUP = { running: "running", started: "on_hold", on_hold: "on_hold", ready: "ready", waiting: "waiting", qc: "qc", qc_rejected: "qc_rejected" };
const TILES = [["Problem", "Down", "red"], ["Production", "Production", "green"], ["Idle", "Idle", "orange"], ["Setup", "Setup", "purple"], ["Maintenance", "Maintenance", "yellow"], ["Off", "Off", "gray"]];

/** A link inside a row: a card, a job or a stop */
function Go({ to, children, testId }) {
  const navigate = useNavigate();
  return <Text as="button" type="button" fontSize="sm" fontWeight="medium" color="fg.link" textAlign="left" onClick={() => navigate(to)} data-testid={testId}>{children}</Text>;
}

/**
 * Manufacturing › Shop Floor › Machine Screen (owner 2026-11-17: the shop floor on one screen, by machine): each machine
 * with what it does now (the card it runs, its job, who runs it and for how long; or why it is stopped and since when),
 * what waits on it next (a card's console starts, pauses and completes it; owner 2026-12-02: no machine screen of its own). What needs a person is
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
  // A card dropped (owner 2026-12-02): asked why, then its machine's queue saved or the card moved. Owner 2026-12-03: a
  // move the rules refuse is said in a toast before anything is asked; one the server refuses after the reason too
  const [arranging, setArranging] = useState(null);
  const { showSuccess, showError } = useCustomToast();
  const refuse = (why) => showError("Not moved", why);
  const arrange = async (reason) => {
    const a = arranging;
    try {
      const res = a.order
        ? await apiClient.post(`/machine-screen/${idOf(a.to)}/queue`, { order: a.order, moved: a.card.opcId, reason })
        : await apiClient.post(`/machine-screen/cards/${a.card.opcId}/move`, { machineId: idOf(a.to), before: a.before, reason });
      const note = res?.data?.note;
      showSuccess(a.order ? "Queue saved" : `Moved to ${a.to.name}`, note || (a.order ? `${a.card.number} is at its new place on ${a.to.name}` : `${a.card.number} (${a.card.jobNumber}) is on ${a.to.name} now, booked again with its job`));
    } catch (e) {
      refuse(getErrorMessage(e, "Please try again"));
    } finally {
      setArranging(null);
      list.refetch();
    }
  };
  const chooseWithWork = (v) => { setWithWork(v); keep(WORK_KEY, v ? "1" : "0"); };
  const list = useQuery({ queryKey: ["shop-floor-machines"], queryFn: async () => (await apiClient.get("/machine-screen/floor"))?.data ?? { machines: [] }, refetchInterval: 30_000 });
  const machines = list.data?.machines ?? [];
  const counts = machines.reduce((t, m) => ({ ...t, [m.status]: (t[m.status] ?? 0) + 1 }), {});
  const types = [...new Set(machines.map((m) => m.type).filter(Boolean))].sort();
  const shown = machines.filter((m) => (state === "all" || m.status === state) && (!type || m.type === type))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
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
  const updated = list.dataUpdatedAt ? new Date(list.dataUpdatedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false }) : null;

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-screens">
      <Helmet><title>Plant Floor | Parthoffset</title></Helmet>
      {/* No page head (owner 2026-12-02): the top bar names the page; the counts are in the status filter and the legend */}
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
            <Flex gap={2.5} mb={3} wrap={{ base: "wrap", xl: "nowrap" }} align="center" bg="white" border="1px solid" borderColor="gray.200" borderRadius="xl" px={3} py={2} boxShadow="0 1px 2px rgba(15, 23, 42, 0.04)">
              {view === "board" && (
                <InputGroup size="sm" flex="1 1 16rem" minW="12rem" maxW="26rem">
                  <InputLeftElement pointerEvents="none"><SearchIcon color="gray.400" /></InputLeftElement>
                  <Input placeholder="Search job, customer, product, card…" value={search} onChange={(e) => setSearch(e.target.value)} borderRadius="lg" data-testid="floor-search" />
                </InputGroup>
              )}
              {/* The machines by status, with how many (owner 2026-12-02: no tiles, the board takes the room) */}
              <Select size="sm" w="10.5rem" flexShrink={0} borderRadius="lg" value={state} onChange={(e) => setState(e.target.value)} aria-label="Machine status" data-testid="floor-status-filter">
                <option value="all">{`All machines (${machines.length})`}</option>
                {TILES.filter(([k]) => counts[k] || ["Problem", "Production", "Idle", "Off"].includes(k)).map(([k, l]) => <option key={k} value={k}>{`${l} (${counts[k] ?? 0})`}</option>)}
              </Select>
              {types.length > 1 && (
                <Select size="sm" w="11rem" flexShrink={0} borderRadius="lg" value={type} onChange={(e) => setType(e.target.value)} aria-label="Workstation Type">
                  <option value="">All workstation types</option>
                  {types.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              )}
              {view === "board" && <Checkbox size="sm" flexShrink={0} whiteSpace="nowrap" isChecked={withWork} onChange={(e) => chooseWithWork(e.target.checked)} data-testid="floor-with-work">With work only</Checkbox>}
              <Flex ml="auto" align="center" gap={1.5} flexShrink={0}>
                {updated && <Tooltip label="Read again by itself every 30 seconds" hasArrow><Text fontSize="xs" color="gray.500" whiteSpace="nowrap" data-testid="floor-updated">{`Updated ${updated}`}</Text></Tooltip>}
                <Tooltip label="Read again now" hasArrow><IconButton size="xs" variant="ghost" aria-label="Read again" icon={<RepeatIcon />} isLoading={list.isFetching} onClick={() => list.refetch()} /></Tooltip>
                <ButtonGroup size="xs" isAttached variant="outline" data-testid="floor-view-switch">
                  <Button onClick={() => chooseView("board")} isActive={view === "board"} data-testid="floor-view-board">Board</Button>
                  <Button onClick={() => chooseView("list")} isActive={view === "list"} data-testid="floor-view-list">List</Button>
                </ButtonGroup>
              </Flex>
            </Flex>
            {view === "board" && (
              <Flex mb={3} px={1} justify="space-between" align="center" wrap="wrap" gap={2}>
                <CardLegend counts={cardCounts} />
                {hiddenFree > 0 && <Text fontSize="xs" color="fg.subtle">{`${hiddenFree} machine${hiddenFree === 1 ? "" : "s"} with nothing on ${hiddenFree === 1 ? "it" : "them"} not shown`}</Text>}
              </Flex>
            )}
          </>
        )}
        {view === "board" && machines.length > 0 && shown.length > 0 && (
          boardMachines.length
            ? <PlantFloorBoard machines={boardMachines} onOpenCard={openCard} onArrange={mayRun ? setArranging : undefined} onRefuse={refuse} />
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
              </Grid>
            </ErpCard>
          );
        })}
      </Box>
    </Box>
  );
}
