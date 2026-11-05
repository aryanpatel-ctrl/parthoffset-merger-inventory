/**
 * The job schedule (manufacturing M1d): each machine's steps by day for a week, its load against its hours, the steps of
 * released jobs with no day yet, and the ones whose day went by. A step planned here is the Job Card's own step: drag it to
 * another day on its machine, or open the job to change its machine or order. Over a machine's hours is shown, not
 * refused: the planner knows the floor.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Flex, HStack, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import DayInput from "../components/DayInput";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateForDisplay as formatDate, getTodayForInput } from "../../../utils/dateHelpers";

const DAY_MS = 864e5;
const shiftDay = (day, by) => new Date(new Date(`${day}T00:00:00Z`).getTime() + by * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (day) => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const weekday = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const time = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}` : `${minutes} min`);
const stepWords = (s) => `${s.label}${s.side ? ` (${s.side})` : ""}${s.sobNumber ? ` ${s.sobNumber}` : ""}`;
// Who may change the job opens it to change, anyone else to read
const JobName = ({ step, canPlan }) => <Link to={`/admin/job-card-generate/${canPlan ? "update" : "view"}/${step.cardId}`} style={{ textDecoration: "underline" }}>{step.job}</Link>;

function StepList({ title, steps, shifts, plan, canPlan, testId }) {
  if (!steps.length) return null;
  return (
    <Box mt={4} data-testid={testId}>
      <Text fontSize="sm" fontWeight="semibold" mb={1}>{title}</Text>
      <Table size="sm">
        <Thead><Tr><Th px={2}>Job</Th><Th px={2}>Step</Th><Th px={2} isNumeric>Quantity</Th><Th px={2} isNumeric>Time</Th><Th px={2}>Day</Th><Th px={2}>Shift</Th></Tr></Thead>
        <Tbody>
          {steps.map((s) => (
            <Tr key={s._id}>
              <Td px={2} fontSize="xs"><JobName step={s} canPlan={canPlan} /></Td>
              <Td px={2} fontSize="xs">{s.seq}. {stepWords(s)}</Td>
              <Td px={2} fontSize="xs" isNumeric>{s.plannedIn.toLocaleString("en-IN")} {s.unitIn}</Td>
              <Td px={2} fontSize="xs" isNumeric>{time(s.minutes)}</Td>
              <Td px={2} fontSize="xs">
                {canPlan ? (
                  <DayInput label={`Day for ${s.job} step ${s.seq}`} min={getTodayForInput()} value={s.plannedDay} onCommit={(plannedDay) => plan(s, { plannedDay })} />
                ) : s.plannedDay ?? "-"}
              </Td>
              <Td px={2} fontSize="xs">
                {canPlan ? (
                  <Select size="xs" w="110px" aria-label={`Shift for ${s.job} step ${s.seq}`} placeholder="Any" isDisabled={!s.plannedDay} value={s.plannedShiftId ?? ""} onChange={(e) => plan(s, { plannedShiftId: e.target.value || null })}>
                    {shifts.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}
                  </Select>
                ) : s.shift ?? "-"}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}

export default function JobSchedule() {
  const [monday, setMonday] = useState(() => mondayOf(getTodayForInput()));
  const [error, setError] = useState(null);
  const [dragged, setDragged] = useState(null);
  const { hasPermission } = usePermission();
  const canPlan = hasPermission("jobcardgenerate_update");
  const from = monday;
  const to = shiftDay(monday, 6);

  const query = useQuery({
    queryKey: ["job-schedule", from, to],
    queryFn: async () => (await apiClient.get(`/job-schedule?from=${from}&to=${to}`))?.data ?? null,
    keepPreviousData: true,
  });
  const board = query.data;
  // Asked apart from the board, so the board stays quick
  const attention = useQuery({
    queryKey: ["job-schedule-attention"],
    queryFn: async () => (await apiClient.get("/job-schedule/attention"))?.data ?? [],
  });

  const plan = async (step, body) => {
    setError(null);
    try {
      await apiClient.patch(`/job-card-generate/${step.cardId}/operations/${step._id}`, { ...body, __v: step.version });
    } catch (err) {
      setError(err?.message || "That could not be done");
    }
    await query.refetch();
    attention.refetch();
  };
  const dropOn = (machineId, day) => {
    if (dragged && dragged.machineId === machineId && dragged.plannedDay !== day) plan(dragged, { plannedDay: day });
    setDragged(null);
  };

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <Box>
          <Text fontSize="lg" fontWeight="semibold">Job schedule</Text>
          <Text fontSize="xs" color="fg.subtle">Each machine's planned steps by day. Drag a step to another day; open the job to change its machine or order.</Text>
        </Box>
        <HStack spacing={2}>
          <Button size="xs" variant="outline" onClick={() => setMonday(shiftDay(monday, -7))}>Previous week</Button>
          <Button size="xs" variant="ghost" onClick={() => setMonday(mondayOf(getTodayForInput()))}>This week</Button>
          <Button size="xs" variant="outline" onClick={() => setMonday(shiftDay(monday, 7))}>Next week</Button>
        </HStack>
      </Flex>

      {error && <Text fontSize="xs" color="red.600" mb={2} data-testid="schedule-error">{error}</Text>}
      {query.isError && <Text fontSize="xs" color="red.600" mb={2}>{query.error?.message || "The schedule could not be read"}</Text>}
      {query.isLoading && <Text fontSize="xs" color="fg.subtle">Reading the schedule…</Text>}

      {(attention.data ?? []).length > 0 && (
        <Box mb={3} p={2} border="1px solid #F6AD55" borderRadius="md" data-testid="schedule-attention">
          <Text fontSize="sm" fontWeight="semibold" mb={1}>Jobs that need attention</Text>
          {attention.data.map((j) => (
            <Box key={j._id ?? j.cardId} mb={1}>
              <JobName step={j} canPlan={canPlan} />
              {j.warnings.map((w) => <Text key={w} fontSize="xs" color="orange.700">{w}</Text>)}
            </Box>
          ))}
        </Box>
      )}

      {board && (
        <>
          <Box overflowX="auto">
            <Table size="sm" data-testid="schedule-board">
              <Thead>
                <Tr>
                  <Th px={2} minW="140px">Machine</Th>
                  {board.days.map((day) => (
                    <Th key={day} px={2} minW="140px" textTransform="none" bg={day === board.today ? "blue.50" : undefined}>{weekday(day)} {formatDate(day)}</Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {board.machines.map((m) => (
                  <Tr key={m._id} data-testid={`schedule-machine-${m.name}`}>
                    <Td px={2} fontSize="xs" verticalAlign="top">
                      <Text fontWeight="500">{m.name}</Text>
                      {m.outside && <Badge fontSize="9px">Outside</Badge>}
                      {!m.active && <Badge fontSize="9px" colorScheme="orange">Not in use</Badge>}
                      {m.capacityMinutes !== null && <Text fontSize="10px" color="fg.subtle">{time(m.capacityMinutes)} a day</Text>}
                    </Td>
                    {m.days.map((d) => (
                      <Td
                        key={d.day} px={2} verticalAlign="top" bg={d.day === board.today ? "blue.50" : undefined} data-testid={`schedule-cell-${m.name}-${d.day}`}
                        onDragOver={(e) => { if (dragged?.machineId === m._id) e.preventDefault(); }} onDrop={() => dropOn(m._id, d.day)}
                      >
                        {d.steps.map((s) => (
                          <Box
                            key={s._id} mb={1} p={1} borderRadius="sm" border="1px solid #CBD5E0" fontSize="10px" cursor={canPlan ? "grab" : undefined}
                            draggable={canPlan} onDragStart={() => setDragged(s)} onDragEnd={() => setDragged(null)} data-testid="schedule-step"
                          >
                            <JobName step={s} canPlan={canPlan} />
                            <Text>{stepWords(s)}{s.shift ? `, ${s.shift}` : ""}</Text>
                            <Text color="fg.subtle">{time(s.minutes)}</Text>
                          </Box>
                        ))}
                        {d.minutes > 0 && (
                          <Text fontSize="10px" fontWeight="600" color={d.over ? "red.600" : "fg.subtle"} data-testid={d.over ? "schedule-over" : undefined}>
                            {d.over ? `Over by ${time(d.minutes - m.capacityMinutes)}` : `${time(d.minutes)} in all`}
                          </Text>
                        )}
                      </Td>
                    ))}
                  </Tr>
                ))}
                {!board.machines.length && <Tr><Td colSpan={8} fontSize="xs" color="fg.subtle">No machines are set up at this plant.</Td></Tr>}
              </Tbody>
            </Table>
          </Box>
          <StepList title="Their day has gone by" steps={board.late} shifts={board.shifts} plan={plan} canPlan={canPlan} testId="schedule-late" />
          <StepList title="Not planned yet" steps={board.unscheduled} shifts={board.shifts} plan={plan} canPlan={canPlan} testId="schedule-unplanned" />
        </>
      )}
    </Box>
  );
}
