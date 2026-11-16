import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, HStack, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Skeleton, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { ErpCard, ErpPageHead, ErpSidebar } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const LINE = "border.default";
// The board's local times ('YYYY-MM-DDTHH:mm') read as plain clock times: every one the same way, whatever the browser's zone
const ms = (local) => Date.parse(`${local}:00Z`);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`);
/** A machine's working hours set (ERPNext: the Workstation's Working Hours table): rows of from–to; none, the plant's shifts */
function HoursDialog({ machine, onClose, onSave, busy }) {
  const [rows, setRows] = useState(machine.hours.length ? machine.hours.map((h) => ({ ...h })) : [{ startsAt: "08:00", endsAt: "16:00" }]);
  const set = (i, k, v) => setRows((r) => r.map((x, n) => (n === i ? { ...x, [k]: v } : x)));
  return (
    <Modal isOpen onClose={onClose} size="md">
      <ModalOverlay />
      <ModalContent data-testid="hours-dialog">
        <ModalHeader fontSize="md">{`${machine.name}: working hours`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Text fontSize="sm" color="fg.muted" mb={3}>Its steps are booked only in these hours, on the working days. A row ending before it starts runs past midnight. No rows: it works the plant&apos;s shifts.</Text>
          {rows.map((r, i) => (
            <HStack key={i} mb={2} data-testid={`hours-row-${i + 1}`}>
              <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>From</FormLabel><Input type="time" {...field} value={r.startsAt} onChange={(e) => set(i, "startsAt", e.target.value)} aria-label={`Row ${i + 1} from`} /></FormControl>
              <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>To</FormLabel><Input type="time" {...field} value={r.endsAt} onChange={(e) => set(i, "endsAt", e.target.value)} aria-label={`Row ${i + 1} to`} /></FormControl>
              <IconButton aria-label={`Remove row ${i + 1}`} icon={<span aria-hidden>×</span>} size="sm" variant="ghost" alignSelf="end" onClick={() => setRows((x) => x.filter((_, n) => n !== i))} />
            </HStack>
          ))}
          {rows.length < 6 && <Button size="xs" variant="ghost" onClick={() => setRows((x) => [...x, { startsAt: "", endsAt: "" }])}>+ Add row</Button>}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
          <Button size="sm" variant="primary" isLoading={busy} onClick={() => onSave(rows.filter((r) => r.startsAt || r.endsAt))}>{rows.length ? "Save hours" : "Use the plant's shifts"}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const BAR = { open: "indicator.red.fg", work_in_progress: "indicator.orange.fg", on_hold: "indicator.blue.fg", completed: "indicator.green.fg" };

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
  const [confirm, confirmDialog] = useConfirm();
  const [from, setFrom] = useState("");
  const [days, setDays] = useState(7);
  const [board, setBoard] = useState(null);
  const [failed, setFailed] = useState(false);
  const [holiday, setHoliday] = useState({ day: "", name: "" });
  const [hoursOf, setHoursOf] = useState(null);
  const read = useCallback(() => {
    setFailed(false);
    apiClient.get(`/machine-planning?days=${days}${from ? `&from=${from}` : ""}`).then((res) => {
      setBoard(res.data);
      if (!from) setFrom(res.data.from);
    }).catch((e) => setFailed(e || true));
  }, [from, days]);
  useEffect(() => { read(); }, [read]);

  const start = board?.from ? ms(`${board.from}T00:00`) : 0;
  const span = (board?.days ?? days) * 864e5;
  const pct = (local) => Math.min(100, Math.max(0, ((ms(local) - start) / span) * 100));
  const addHoliday = async () => {
    if (await act(() => apiClient.post("/machine-planning/holidays", holiday), "Holiday added", "Not added")) { setHoliday({ day: "", name: "" }); read(); }
  };
  const removeHoliday = async (h) => {
    if (!(await confirm({ title: `Remove the holiday on ${h.day}?`, text: `${h.name}: the machines work that day again, and planning may book it.`, action: "Remove", danger: true }))) return;
    if (await act(() => apiClient.post(`/machine-planning/holidays/${h._id ?? h.id}/remove`, {}), "Holiday removed", "Not removed")) read();
  };

  const saveHours = async (hours) => {
    const m = hoursOf;
    if (await act(() => apiClient.post(`/machine-planning/machines/${m._id ?? m.id}/hours`, { hours }), hours.length ? `${m.name}: hours saved` : `${m.name} works the plant's shifts`, "Not saved")) { setHoursOf(null); read(); }
  };
  const rules = board?.rules;
  const ruleItems = rules ? [
    { key: "gap", label: `${rules.gapMinutes} min between operations`, sub: "A job's next step is booked this long after the one it takes from" },
    { key: "ot", label: rules.overtime ? "Overtime allowed" : "No overtime", sub: rules.overtime ? "Booking ignores the working hours" : "Steps are booked only in working hours" },
    { key: "hol", label: rules.onHolidays ? "Holidays are worked" : "Holidays are off", sub: rules.onHolidays ? "Holidays and the days off are booked" : "No step is booked on a holiday or a day off" },
    { key: "days", label: `Plans ${rules.days} days ahead`, sub: "A step with no free time in them is not booked" },
  ] : [];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-planning">
      {confirmDialog}
      <Helmet><title>Machine Planning | Parthoffset</title></Helmet>
      <ErpPageHead title="Machine Planning" subtitle="Each machine's booked Operation Cards in its working time"
        more={[{ label: "Operation Cards", onClick: () => navigate("/admin/manufacturing/operation-cards") }, { label: "Reload", onClick: read }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="planning-sidebar" groups={[
          { label: "Holidays", items: (board?.holidays ?? []).map((h) => ({ key: h._id ?? h.id, label: `${h.day} · ${h.name}`, onClick: mayPlan ? () => removeHoliday(h) : undefined, testId: `holiday-${h.day}` })), empty: "No holiday yet: add one above the board" },
          { label: "Planning rules", items: ruleItems, action: hasPermission("inventorySettings_read") ? { label: "Settings", to: "/admin/system-settings" } : undefined },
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
            {failed && <LoadProblem what="the machines" error={failed === true ? null : failed} onRetry={read} px={5} py={4} />}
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
                      <Box w="12rem" flexShrink={0} px={3} py={1.5}>
                        <Text fontSize="sm" fontWeight="medium" color="fg.heading" noOfLines={1}>{m.name}</Text>
                        <Text fontSize="xs" color="fg.subtle">{m.bookedMinutes ? `${hm(m.bookedMinutes)} booked` : "nothing booked"}</Text>
                        <Flex align="center" gap={1}>
                          <Text fontSize="xs" color="fg.subtle" noOfLines={1} data-testid={`hours-${m.name}`}>{m.hours?.length ? m.hours.map((h) => `${h.startsAt}–${h.endsAt}`).join(", ") : "plant shifts"}</Text>
                          {mayPlan && <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setHoursOf(m)} aria-label={`Hours of ${m.name}`}>Hours</Text>}
                        </Flex>
                      </Box>
                      <Box position="relative" flex="1" h="56px" bg="bg.muted">
                        {(m.windows ?? board.windows).map((w) => <Box key={`${w.from}`} position="absolute" top={0} bottom={0} left={`${pct(w.from)}%`} w={`${pct(w.to) - pct(w.from)}%`} bg="bg.page" />)}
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
                  <Text>Red: open · orange: work in progress · blue: on hold · green: completed · red line under: downtime · shaded: not working time</Text>
                </Flex>
              </Box>
            )}
          </ErpCard>
        </Box>
      </Flex>
      {hoursOf && <HoursDialog machine={hoursOf} onClose={() => setHoursOf(null)} onSave={saveHours} busy={busy} />}
    </Box>
  );
}
