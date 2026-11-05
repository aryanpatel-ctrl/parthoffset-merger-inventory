/**
 * The job schedule (manufacturing M1d): the plant's machines in the order of the work, a week of their planned steps and
 * load against their hours, and beside them the pool of steps with no day, the late ones and the jobs that need attention.
 * Drag a step onto a day of its own machine, from the pool or from another day; its machine and order change on the job.
 * Over a machine's hours is shown, not refused: the planner knows the floor (SAP: planning board, capacity shown).
 */
import { Fragment, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, ButtonGroup, Flex, FormControl, FormLabel, HStack, IconButton, Link, Select, Skeleton, Switch, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import { FiChevronLeft, FiChevronRight, FiDownload, FiList, FiMoreHorizontal } from "react-icons/fi";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { getTodayForInput } from "../../../utils/dateHelpers";
import ReasonDialog from "../../inventory/components/ReasonDialog";
import DayInput from "../components/DayInput";
import PlantPicker, { usePlant } from "../components/PlantPicker";
import RunOrderDialog from "../components/RunOrderDialog";
import downloadFile from "../components/downloadFile";
import StatTiles from "../components/StatTiles";
import { jobPath, stepWords, timeShort, timeText } from "../components/floorWords";

const DAY_MS = 864e5;
const shiftDay = (day, by) => new Date(new Date(`${day}T00:00:00Z`).getTime() + by * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (day) => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const dayName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const dayNumber = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
const stepHint = (s) => [s.onHold ? "On hold" : null, s.sobNumber, `${formatNumber(s.plannedIn)} ${s.unitIn}`, timeText(s.totalMinutes ?? s.minutes), s.part ? `day ${s.part.at} of ${s.part.of}` : null, s.shift, s.deliveryDate ? `Delivery ${formatDate(s.deliveryDate)}` : null].filter(Boolean).join(" · ");
// Can this machine take this step? The server judges; this only lights the rows a step may go to
const canRun = (m, s) => m.active && m.operationKinds.includes(s.operation) && (!m.outside || s.mayRunOutside) && (s.colours === null || s.colours === undefined || m.maxColours === null || s.colours <= m.maxColours);

/** A step on the board: its job, what it is, how long; the job opens from its number */
const StepChip = ({ step, late, canPlan, onDragStart, onDragEnd, onDropBefore }) => (
  <Tooltip label={stepHint(step)} placement="top-start" openDelay={300}>
    <Box
      mb="4px" px="6px" py="3px" bg="bg.page" border="1px solid" borderColor="border.default" borderLeft="3px solid"
      borderLeftColor={step.onHold ? "indicator.yellow.fg" : late ? "indicator.red.fg" : "brand.500"} borderRadius="sm" fontSize="2xs" lineHeight="15px"
      opacity={step.onHold ? 0.7 : 1} cursor={canPlan && !(step.part?.at > 1) ? "grab" : "default"}
      draggable={canPlan && !(step.part?.at > 1)} onDragStart={() => onDragStart(step)} onDragEnd={onDragEnd} data-testid="schedule-step"
      onDrop={onDropBefore} onDragOver={(e) => { if (onDropBefore) e.preventDefault(); }}
    >
      <Flex justify="space-between" gap={1}>
        <Link as={RouterLink} to={jobPath(step.cardId, "steps")} flexShrink={0} fontWeight="semibold" color="fg.heading" whiteSpace="nowrap" onClick={(e) => e.stopPropagation()}>{step.job}</Link>
        {step.shift && <Text color="fg.subtle" minW={0} whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis">{step.shift}</Text>}
      </Flex>
      <Flex justify="space-between" gap={1}>
        <Text color="fg.muted" minW={0} whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis">{stepWords(step)}{step.part ? ` ${step.part.at}/${step.part.of}` : ""}</Text>
        <Text color="fg.subtle" whiteSpace="nowrap" flexShrink={0}>{timeShort(step.minutes)}</Text>
      </Flex>
    </Box>
  </Tooltip>
);

/** A step in the pool: planned here by its day and shift, or dragged onto its machine's row */
const PoolStep = ({ step, machine, shifts, canPlan, plan, onDragStart, onDragEnd }) => (
  <Box px={2} py="6px" borderBottom="1px solid" borderColor="border.default" draggable={canPlan} onDragStart={() => onDragStart(step)} onDragEnd={onDragEnd} cursor={canPlan ? "grab" : "default"} data-testid="pool-step">
    <Flex justify="space-between" gap={2} fontSize="xs">
      <Link as={RouterLink} to={jobPath(step.cardId, "steps")} fontWeight="semibold" color="fg.heading">{step.job}</Link>
      <Text color="fg.subtle" whiteSpace="nowrap">{timeText(step.minutes)}</Text>
    </Flex>
    <Text fontSize="xs" color="fg.muted" noOfLines={1}>{step.seq}. {stepWords(step)} on {machine ?? "-"}</Text>
    {step.sobNumber && <Text fontSize="2xs" color="fg.subtle">{step.sobNumber}</Text>}
    {step.plannedDay && !canPlan && <Text fontSize="2xs" color="indicator.red.fg">Was due {formatDate(step.plannedDay)}</Text>}
    {canPlan && (
      <HStack spacing={1} mt={1}>
        <DayInput label={`Day for ${step.job} step ${step.seq}`} min={getTodayForInput()} value={step.plannedDay} onCommit={(plannedDay) => plan(step, { plannedDay })} />
        <Select size="xs" flex="1" aria-label={`Shift for ${step.job} step ${step.seq}`} placeholder="Any shift" isDisabled={!step.plannedDay} value={step.plannedShiftId ?? ""} onChange={(e) => plan(step, { plannedShiftId: e.target.value || null })}>
          {shifts.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}
        </Select>
      </HStack>
    )}
  </Box>
);

export default function JobSchedule() {
  const navigate = useNavigate();
  const [monday, setMonday] = useState(() => mondayOf(getTodayForInput()));
  const [error, setError] = useState(null);
  const [dragged, setDragged] = useState(null);
  const [idle, setIdle] = useState(false);
  const [pool, setPool] = useState("unplanned");
  // A step dropped on another machine, waiting for its reason; a day's order being set
  const [moving, setMoving] = useState(null);
  const [ordering, setOrdering] = useState(null);
  const plantOf = usePlant();
  const { hasPermission } = usePermission();
  const canPlan = hasPermission("jobcardgenerate_update");
  const to = shiftDay(monday, 6);

  const query = useQuery({
    queryKey: ["job-schedule", monday, to, plantOf.plantId],
    queryFn: async () => (await apiClient.get(`/job-schedule?from=${monday}&to=${to}${plantOf.asked ? `&${plantOf.asked}` : ""}`))?.data ?? null,
    placeholderData: keepPreviousData,
    // The board stays current for whoever keeps it open; a step in the hand is not moved under the mouse
    refetchInterval: dragged ? false : 30000,
    refetchOnWindowFocus: dragged ? false : "always",
  });
  // Asked apart from the board, so the board stays quick
  const attention = useQuery({
    queryKey: ["job-schedule-attention", plantOf.plantId],
    queryFn: async () => (await apiClient.get(`/job-schedule/attention${plantOf.asked ? `?${plantOf.asked}` : ""}`))?.data ?? [],
    refetchInterval: 60000,
    refetchOnWindowFocus: "always",
    retry: 1,
  });
  const board = query.data;
  const flagged = attention.data ?? [];
  // What could not be read is shown as unknown, never as a nought
  const unknown = attention.isError && !attention.data;

  // One change at a time, each on the job's latest version: a planner's own quick changes never read as someone else's
  const running = useRef(Promise.resolve());
  const versions = useRef(new Map());
  const plan = (step, body) => {
    const send = async () => {
      setError(null);
      try {
        const version = Math.max(versions.current.get(step.cardId) ?? 0, step.version);
        const res = await apiClient.patch(`/job-card-generate/${step.cardId}/operations/${step._id}`, { ...body, __v: version });
        versions.current.set(step.cardId, res?.data?.__v ?? version);
      } catch (err) {
        setError(err?.message || "That could not be done");
      }
    };
    running.current = running.current.then(send);
    return running.current.then(async () => {
      await query.refetch();
      attention.refetch();
    });
  };
  // A step may go to any day from today on, of its machine or of one that can run it (that asks why)
  const canDrop = (m, day) => !!dragged && day >= (board?.today ?? "") && (dragged.machineId === m._id ? dragged.plannedDay !== day : canRun(m, dragged));
  const dropOn = (m, day) => {
    if (canDrop(m, day)) {
      if (dragged.machineId === m._id) plan(dragged, { plannedDay: day });
      else setMoving({ step: dragged, machine: m, day });
    }
    setDragged(null);
  };
  const moveMachine = async (reason) => {
    const { step, machine, day } = moving;
    const version = Math.max(versions.current.get(step.cardId) ?? 0, step.version);
    const res = await apiClient.patch(`/job-card-generate/${step.cardId}/operations/${step._id}`, { machineId: machine._id, plannedDay: day, reason, __v: version });
    versions.current.set(step.cardId, res?.data?.__v ?? version);
    setMoving(null);
    await query.refetch();
    attention.refetch();
  };
  const startsOn = (d) => d.steps.filter((s) => !(s.part?.at > 1));
  const saveOrder = async (machine, day, list) => {
    await apiClient.post("/job-schedule/run-order", { machineId: machine, day, order: list.map((s) => s._id), plantId: plantOf.plantId || undefined });
    setError(null);
    await query.refetch();
  };
  // Dropped on a step of the same day and machine: it runs before that one
  const dropBefore = (m, d, target) => (e) => {
    const s = dragged;
    if (!s || s.machineId !== m._id || s.plannedDay !== d.day || s._id === target._id) return;
    e.stopPropagation();
    const list = startsOn(d).filter((x) => x._id !== s._id);
    list.splice(list.findIndex((x) => x._id === target._id), 0, s);
    setDragged(null);
    saveOrder(m._id, d.day, list).catch((err) => setError(err?.message || "That could not be done"));
  };
  const toExcel = async () => {
    setError(null);
    try {
      await downloadFile(`/job-schedule/export?from=${monday}&to=${to}${plantOf.asked ? `&${plantOf.asked}` : ""}`, `job-schedule-${monday}.xlsx`);
    } catch (err) {
      setError(err?.message || "The file could not be made");
    }
  };

  const figures = useMemo(() => {
    const placed = (board?.machines ?? []).flatMap((m) => m.days.flatMap((d) => d.steps));
    return { steps: placed.length, minutes: placed.reduce((t, s) => t + s.minutes, 0), over: (board?.machines ?? []).filter((m) => m.days.some((d) => d.over)).length };
  }, [board]);
  const waiting = useMemo(() => new Set([...(board?.unscheduled ?? []), ...(board?.late ?? [])].map((s) => s.machineId)), [board]);
  const machines = (board?.machines ?? []).filter((m) => idle || waiting.has(m._id) || m.days.some((d) => d.steps.length));
  const hidden = (board?.machines?.length ?? 0) - machines.length;
  const names = new Map((board?.machines ?? []).map((m) => [m._id, m.name]));
  const noHours = (board?.machines ?? []).filter((m) => m.capacityMinutes === null && !m.outside && !m.plain).length;
  const notes = [
    ...(hidden > 0 && !idle ? [`${hidden} idle machine${hidden > 1 ? "s" : ""} hidden`] : []),
    ...(noHours ? [`${noHours} machine${noHours > 1 ? "s have" : " has"} no hours a day set: load can't be measured against them (set them on the Machine master)`] : []),
  ];
  const dayMinutes = (day) => (board?.machines ?? []).reduce((t, m) => t + (m.days.find((d) => d.day === day)?.minutes ?? 0), 0);

  const tiles = [
    { key: "steps", label: "Steps this week", value: figures.steps, plain: true },
    { key: "time", label: "Time planned", value: figures.minutes ? timeText(figures.minutes) : 0, plain: true },
    { key: "over", label: "Machines over hours", value: figures.over, tone: "alert", plain: true },
    { key: "unplanned", label: "Not planned", value: board?.unscheduled?.length ?? 0, tone: "warn" },
    { key: "late", label: "Late", value: board?.late?.length ?? 0, tone: "alert" },
    { key: "attention", label: "Need attention", value: unknown ? "-" : flagged.length, tone: "warn" },
  ];
  const poolTabs = [["unplanned", "Not planned", board?.unscheduled?.length ?? 0], ["late", "Late", board?.late?.length ?? 0], ["attention", "Attention", unknown ? "-" : flagged.length]];
  const dragProps = { canPlan, onDragStart: setDragged, onDragEnd: () => setDragged(null) };
  const poolSteps = pool === "late" ? board?.late ?? [] : board?.unscheduled ?? [];

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <HStack spacing={3}>
          <Text as="h1" fontSize="lg" fontWeight="semibold" color="fg.heading">Job schedule</Text>
          <ButtonGroup size="sm" variant="outline" isAttached>
            <IconButton aria-label="Previous week" icon={<FiChevronLeft />} onClick={() => setMonday(shiftDay(monday, -7))} />
            <Button onClick={() => setMonday(mondayOf(getTodayForInput()))} fontWeight="normal">This week</Button>
            <IconButton aria-label="Next week" icon={<FiChevronRight />} onClick={() => setMonday(shiftDay(monday, 7))} />
          </ButtonGroup>
          <Text fontSize="sm" color="fg.muted" whiteSpace="nowrap" data-testid="schedule-range">{dayNumber(monday)} – {formatDate(to)}</Text>
        </HStack>
        <HStack spacing={3}>
          {query.dataUpdatedAt > 0 && <Text fontSize="2xs" color="fg.subtle" whiteSpace="nowrap" data-testid="schedule-updated">Updated {new Date(query.dataUpdatedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</Text>}
          <PlantPicker plant={plantOf} />
          <FormControl display="flex" alignItems="center" w="auto">
            <FormLabel htmlFor="idle-machines" mb={0} mr={2} fontSize="xs" fontWeight="normal" color="fg.subtle">Idle machines</FormLabel>
            <Switch id="idle-machines" size="sm" isChecked={idle} onChange={(e) => setIdle(e.target.checked)} />
          </FormControl>
          <Tooltip label="Download as Excel"><IconButton size="sm" variant="outline" aria-label="Download as Excel" icon={<FiDownload />} onClick={toExcel} /></Tooltip>
          <Button size="sm" variant="outline" leftIcon={<FiList />} onClick={() => navigate("/admin/manufacturing/jobs")}>Jobs on floor</Button>
        </HStack>
      </Flex>

      <StatTiles tiles={tiles} columns={{ base: 2, sm: 3, lg: 6 }} active={pool} onSelect={(key) => key && setPool(key)} />

      {error && <Text fontSize="sm" color="indicator.red.fg" mb={2} data-testid="schedule-error">{error}</Text>}
      {query.isError && <Text fontSize="sm" color="indicator.red.fg" mb={2}>{query.error?.message || "The schedule could not be read"}</Text>}
      {query.isLoading && <Skeleton h="240px" borderRadius="md" />}

      {board && (
        <Flex gap={3} align="flex-start" direction={{ base: "column", xl: "row" }}>
          <Box flex="1" minW={0} w="100%" overflow="auto" maxH={{ base: "70vh", xl: "calc(100vh - 262px)" }} border="1px solid" borderColor="border.default" borderRadius="md">
            <Table size="sm" sx={{ tableLayout: "fixed" }} minW="820px" data-testid="schedule-board">
              <Thead>
                <Tr>
                  <Th w="128px" position="sticky" left={0} top={0} zIndex={3}>Machine</Th>
                  {board.days.map((day) => (
                    <Th key={day} py="4px" px="6px" position="sticky" top={0} zIndex={2} bg={day === board.today ? "notice.blue.bg" : undefined}>
                      <Text color="fg.default" fontWeight="semibold" whiteSpace="nowrap" lineHeight="16px">{dayName(day)} <Text as="span" fontWeight="normal" color="fg.subtle">{dayNumber(day)}</Text></Text>
                      <Text fontSize="2xs" fontWeight="normal" color="fg.subtle" textTransform="none" lineHeight="14px" minH="14px">{dayMinutes(day) > 0 ? timeText(dayMinutes(day)) : ""}</Text>
                    </Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {machines.map((m, i) => (
                  <Fragment key={m._id}>
                    {machines[i - 1]?.group !== m.group && (
                      <Tr><Td colSpan={8} py="3px" bg="bg.subtle" fontSize="2xs" fontWeight="semibold" color="fg.subtle" data-testid="schedule-group">{m.group}</Td></Tr>
                    )}
                    <Tr data-testid={`schedule-machine-${m.name}`}>
                      <Td position="sticky" left={0} zIndex={1} bg="bg.page" verticalAlign="top" borderRight="1px solid" borderRightColor="border.default">
                        <Text fontSize="xs" fontWeight="medium" color="fg.default" noOfLines={1} title={m.name}>{m.name}</Text>
                        <HStack spacing={1}>
                          {m.capacityMinutes !== null && <Text fontSize="2xs" color="fg.subtle">{timeText(m.capacityMinutes)} a day</Text>}
                          {!m.active && <Badge colorScheme="orange" fontSize="2xs">Not in use</Badge>}
                          {m.outside && <Badge fontSize="2xs">Outside</Badge>}
                        </HStack>
                      </Td>
                      {m.days.map((d) => {
                        const open = canDrop(m, d.day);
                        const starts = startsOn(d);
                        return (
                          <Td
                            key={d.day} px="4px" py="4px" verticalAlign="top" bg={open ? "notice.blue.bg" : d.day === board.today ? "bg.subtle" : undefined}
                            borderLeft="1px solid" borderLeftColor="border.default" data-testid={`schedule-cell-${m.name}-${d.day}`}
                            onDragOver={(e) => { if (open) e.preventDefault(); }} onDrop={() => dropOn(m, d.day)}
                          >
                            {d.steps.map((s) => (
                              <StepChip
                                key={`${s._id}-${d.day}`} step={s} late={s.plannedDay < board.today} {...dragProps}
                                onDropBefore={canPlan && dragged?.machineId === m._id && dragged.plannedDay === d.day && !(s.part?.at > 1) ? dropBefore(m, d, s) : undefined}
                              />
                            ))}
                            {canPlan && starts.length > 1 && (
                              <Box textAlign="right">
                                <Tooltip label="Set the run order"><IconButton size="xs" h="14px" minW="20px" variant="ghost" aria-label={`Run order ${m.name} ${d.day}`} icon={<FiMoreHorizontal />} onClick={() => setOrdering({ machineId: m._id, machine: m.name, day: d.day, steps: starts })} /></Tooltip>
                              </Box>
                            )}
                            {d.minutes > 0 && m.capacityMinutes !== null && (
                              <Box h="3px" mt="2px" bg="bg.muted" borderRadius="full" overflow="hidden" title={`${timeText(d.minutes)} of ${timeText(m.capacityMinutes)}`}>
                                <Box h="100%" w={`${Math.min(100, (d.minutes / m.capacityMinutes) * 100)}%`} bg={d.over ? "indicator.red.fg" : "brand.500"} />
                              </Box>
                            )}
                            {d.over && <Text fontSize="2xs" fontWeight="semibold" color="indicator.red.fg" whiteSpace="nowrap" data-testid="schedule-over">Over {timeShort(d.minutes - m.capacityMinutes)}</Text>}
                          </Td>
                        );
                      })}
                    </Tr>
                  </Fragment>
                ))}
                {!machines.length && <Tr><Td colSpan={8} py={6} textAlign="center" color="fg.subtle">No planned work this week. Turn on idle machines to see the whole plant.</Td></Tr>}
              </Tbody>
            </Table>
            {notes.length > 0 && <Text px={3} py={1} fontSize="2xs" color="fg.subtle" borderTop="1px solid" borderColor="border.default" data-testid="schedule-notes">{notes.join(" · ")}</Text>}
          </Box>

          <Box w={{ base: "100%", xl: "290px" }} flexShrink={0} border="1px solid" borderColor="border.default" borderRadius="md" data-testid="schedule-pool">
            <HStack spacing={0} borderBottom="1px solid" borderColor="border.default">
              {poolTabs.map(([key, label, n]) => (
                <Box key={key} as="button" type="button" flex="1" py="6px" fontSize="xs" aria-pressed={pool === key} onClick={() => setPool(key)}
                  color={pool === key ? "fg.heading" : "fg.subtle"} fontWeight={pool === key ? "semibold" : "normal"}
                  boxShadow={pool === key ? "inset 0 -2px 0 0 var(--chakra-colors-brand-500)" : undefined}>
                  {label} {n}
                </Box>
              ))}
            </HStack>
            <Box maxH={{ base: "60vh", xl: "calc(100vh - 296px)" }} overflowY="auto">
              {pool === "attention" ? (
                <Box data-testid="schedule-attention">
                  {flagged.map((j) => (
                    <Box key={j.cardId} px={2} py="6px" borderBottom="1px solid" borderColor="border.default">
                      <Link as={RouterLink} to={jobPath(j.cardId, "steps")} fontSize="xs" fontWeight="semibold" color="fg.heading">{j.job}</Link>
                      {j.warnings.map((w) => <Text key={w} fontSize="2xs" lineHeight="15px" color="indicator.orange.fg">{w}</Text>)}
                    </Box>
                  ))}
                  {unknown && (
                    <HStack p={3} spacing={2}>
                      <Text fontSize="xs" color="indicator.red.fg">This could not be read.</Text>
                      <Button size="xs" variant="outline" onClick={() => attention.refetch()}>Try again</Button>
                    </HStack>
                  )}
                  {!flagged.length && !unknown && <Text p={3} fontSize="xs" color="fg.subtle">No job needs attention.</Text>}
                </Box>
              ) : (
                <Box data-testid={pool === "late" ? "schedule-late" : "schedule-unplanned"}>
                  {poolSteps.map((s) => <PoolStep key={s._id} step={s} machine={names.get(s.machineId)} shifts={board.shifts} plan={plan} {...dragProps} />)}
                  {!poolSteps.length && <Text p={3} fontSize="xs" color="fg.subtle">{pool === "late" ? "No step is late." : "Every step has a day."}</Text>}
                </Box>
              )}
            </Box>
          </Box>
        </Flex>
      )}

      <RunOrderDialog cell={ordering} onClose={() => setOrdering(null)} onSave={async (list) => { await saveOrder(ordering.machineId, ordering.day, list); setOrdering(null); }} />
      <ReasonDialog
        isOpen={!!moving} title={`Move ${moving?.step?.label ?? "this step"} to ${moving?.machine?.name ?? ""}?`} confirmLabel="Move it" closeLabel="Keep it where it is" colorScheme="blue"
        placeholder="Why does the machine change?" prompt={moving ? `${moving.step.job} on ${formatDate(moving.day)}. Its time follows the new machine; its quantities stay.` : ""}
        onConfirm={moveMachine} onClose={() => setMoving(null)}
      />
    </Box>
  );
}
