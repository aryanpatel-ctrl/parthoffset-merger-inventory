import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, HStack, Input, Select, Skeleton, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpPageHead, ErpSidebar } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const LINE = "border.default";
// The board's local times ('YYYY-MM-DDTHH:mm') read as plain clock times: every one the same way, whatever the browser's zone
const ms = (local) => Date.parse(`${local}:00Z`);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`);
const BAR = { open: "indicator.blue.fg", work_in_progress: "indicator.yellow.fg", completed: "indicator.green.fg" };

/**
 * Machine Planning (backend/docs/manufacturing-erp-flow.md F12; ERPNext: the Job Card calendar and Gantt, capacity
 * planning): each machine's days, its working time white and the rest shaded, its booked Operation Cards as bars (a bar
 * opens its card), its downtime in red, now as a line. The plant's holidays on the left
 */
export default function MachinePlanning() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayPlan = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [from, setFrom] = useState("");
  const [days, setDays] = useState(7);
  const [board, setBoard] = useState(null);
  const [failed, setFailed] = useState(false);
  const [holiday, setHoliday] = useState({ day: "", name: "" });
  const read = useCallback(() => {
    setFailed(false);
    apiClient.get(`/machine-planning?days=${days}${from ? `&from=${from}` : ""}`).then((res) => {
      setBoard(res.data);
      if (!from) setFrom(res.data.from);
    }).catch(() => setFailed(true));
  }, [from, days]);
  useEffect(() => { read(); }, [read]);

  const start = board?.from ? ms(`${board.from}T00:00`) : 0;
  const span = (board?.days ?? days) * 864e5;
  const pct = (local) => Math.min(100, Math.max(0, ((ms(local) - start) / span) * 100));
  const addHoliday = async () => {
    if (await act(() => apiClient.post("/machine-planning/holidays", holiday), "Holiday added", "Not added")) { setHoliday({ day: "", name: "" }); read(); }
  };
  const removeHoliday = async (h) => {
    if (await act(() => apiClient.post(`/machine-planning/holidays/${h._id ?? h.id}/remove`, {}), "Holiday removed", "Not removed")) read();
  };

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-planning">
      <Helmet><title>Machine Planning | Parthoffset</title></Helmet>
      <ErpPageHead title="Machine Planning" subtitle="Each machine's booked Operation Cards in its working time"
        more={[{ label: "Operation Cards", onClick: () => navigate("/admin/manufacturing/operation-cards") }, { label: "Reload", onClick: read }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="planning-sidebar" groups={[
          { label: "Holidays", items: (board?.holidays ?? []).map((h) => ({ key: h._id ?? h.id, label: `${h.day} · ${h.name}`, onClick: mayPlan ? () => removeHoliday(h) : undefined, testId: `holiday-${h.day}` })) },
          { label: "Related", items: [{ label: "Production Jobs", to: "/admin/manufacturing/jobs" }, { label: "Downtime Entries", to: "/admin/manufacturing/downtime" }] },
        ]} meta={mayPlan ? [{ key: "hint", text: "A holiday clicked is taken off" }] : []} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 4 }}>
            <Flex gap={4} wrap="wrap" align="end">
              <FormControl w="10rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>From</FormLabel><Input type="date" {...field} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /></FormControl>
              <FormControl w="8rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Days</FormLabel>
                <Select {...field} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Days">{[1, 3, 7, 14].map((d) => <option key={d} value={d}>{d}</option>)}</Select></FormControl>
              <HStack>
                <Button size="sm" variant="secondary" onClick={() => from && setFrom(addDays(from, -days))}>Earlier</Button>
                <Button size="sm" variant="secondary" onClick={() => from && setFrom(addDays(from, days))}>Later</Button>
              </HStack>
              {mayPlan && (
                <HStack ml={{ md: "auto" }} align="end">
                  <FormControl w="10rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Holiday</FormLabel><Input type="date" {...field} value={holiday.day} onChange={(e) => setHoliday((h) => ({ ...h, day: e.target.value }))} aria-label="Holiday day" /></FormControl>
                  <FormControl w="12rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Its name</FormLabel><Input {...field} value={holiday.name} onChange={(e) => setHoliday((h) => ({ ...h, name: e.target.value }))} aria-label="Holiday name" /></FormControl>
                  <Button size="sm" variant="secondary" onClick={addHoliday} isLoading={busy} isDisabled={!holiday.day || !holiday.name.trim()}>Add holiday</Button>
                </HStack>
              )}
            </Flex>
          </ErpCard>
          <ErpCard>
            {failed && <Text px={5} py={4} fontSize="sm" color="indicator.red.fg">Could not read the machines.</Text>}
            {!board && !failed && <Box px={5} py={4}><Skeleton h="120px" /></Box>}
            {board && (
              <Box overflowX="auto" data-testid="planning-board">
                <Box minW="760px">
                  {/* The days */}
                  <Flex borderBottom="1px solid" borderColor={LINE} pl="12rem">
                    {Array.from({ length: board.days }, (_, i) => addDays(board.from, i)).map((d) => (
                      <Text key={d} flex="1" fontSize="xs" color="fg.subtle" py={2} px={2} borderLeft="1px solid" borderColor={LINE}>{new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</Text>
                    ))}
                  </Flex>
                  {board.machines.length === 0 && <Text px={5} py={6} fontSize="sm" color="fg.subtle">No machine at the plant.</Text>}
                  {board.machines.map((m) => (
                    <Flex key={m._id ?? m.id} borderBottom="1px solid" borderColor={LINE} align="stretch" data-testid={`planning-row-${m.name}`}>
                      <Box w="12rem" flexShrink={0} px={3} py={2}>
                        <Text fontSize="sm" fontWeight="medium" color="fg.heading" noOfLines={1}>{m.name}</Text>
                        <Text fontSize="xs" color="fg.subtle">{m.bookedMinutes ? `${hm(m.bookedMinutes)} booked` : "nothing booked"}</Text>
                      </Box>
                      <Box position="relative" flex="1" h="44px" bg="bg.muted">
                        {board.windows.map((w) => <Box key={`${w.from}`} position="absolute" top={0} bottom={0} left={`${pct(w.from)}%`} w={`${pct(w.to) - pct(w.from)}%`} bg="bg.page" />)}
                        {m.downtime.map((d) => (
                          <Tooltip key={d._id ?? d.id} label={`${d.number}: ${d.reason}`}><Box position="absolute" bottom={0} h="6px" left={`${pct(d.from)}%`} w={`${Math.max(0.3, pct(d.to ?? board.now) - pct(d.from))}%`} bg="indicator.red.fg" /></Tooltip>
                        ))}
                        {m.bookings.map((b) => (
                          <Tooltip key={b._id ?? b.id} label={`${b.number} · ${b.jobNumber} · ${b.operation}: ${b.from.replace("T", " ")} – ${b.to.replace("T", " ")}`}>
                            <Box as="button" type="button" position="absolute" top="6px" h="24px" left={`${pct(b.from)}%`} w={`${Math.max(0.5, pct(b.to) - pct(b.from))}%`} borderRadius="sm" overflow="hidden"
                              bg={BAR[b.status] ?? "indicator.gray.fg"} color="white" fontSize="10px" px={1} textAlign="left" whiteSpace="nowrap" data-testid={`booking-${b.number}`}
                              onClick={() => navigate(`/admin/manufacturing/operation-cards/${b._id ?? b.id}`)}>{`${b.jobNumber} · ${b.operation}`}</Box>
                          </Tooltip>
                        ))}
                        {board.now >= `${board.from}T00:00` && pct(board.now) < 100 && <Box position="absolute" top={0} bottom={0} left={`${pct(board.now)}%`} w="2px" bg="indicator.orange.fg" />}
                      </Box>
                    </Flex>
                  ))}
                </Box>
                <Flex gap={4} px={4} py={2} fontSize="xs" color="fg.subtle" wrap="wrap">
                  <Text>{`${formatNumber(board.machines.reduce((t, m) => t + m.bookings.length, 0))} bookings`}</Text>
                  <Text>Blue: not started · yellow: running · green: completed · red line: downtime · shaded: not working time</Text>
                </Flex>
              </Box>
            )}
          </ErpCard>
        </Box>
      </Flex>
    </Box>
  );
}
