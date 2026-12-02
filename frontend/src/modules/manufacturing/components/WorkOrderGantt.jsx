import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Flex, Skeleton, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { formatDate, formatDateTime } from "../../../shared/doc/format.js";

const DAY = 86_400_000;
/** The colour of a bar by the job's status (ERPNext's Gantt colours its bars by status too) */
const COLOR = { open: "gray.400", not_started: "red.300", in_process: "orange.300", stopped: "red.500", completed: "green.400", closed: "gray.500" };
const LIVE = ["open", "not_started", "in_process", "stopped"];
const dayOf = (v) => new Date(`${String(v).slice(0, 10)}T00:00:00`);

/**
 * ERPNext's Work Order Gantt view: each open job a bar from its Planned Start Date to its Planned End Date, coloured by
 * its status, with a mark at its Expected Delivery Date (red when the bar ends after it). A job not planned on machines
 * yet is listed under the chart. A bar opens its job
 */
export default function WorkOrderGantt() {
  const navigate = useNavigate();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const load = () => apiClient.get("/production-jobs?page=1&limit=200")
    .then((res) => { const d = res?.data; setRows((Array.isArray(d) ? d : d?.data ?? d?.rows ?? []).filter((r) => LIVE.includes(r.status))); setError(null); })
    .catch((e) => setError(e));
  useEffect(() => { load(); }, []);

  const { planned, unplanned, from, days } = useMemo(() => {
    const list = rows ?? [];
    const withDates = list.filter((r) => r.plannedStartDate && r.plannedEndDate).sort((a, b) => String(a.plannedStartDate).localeCompare(String(b.plannedStartDate)));
    if (!withDates.length) return { planned: [], unplanned: list, from: null, days: 0 };
    const today = dayOf(new Date().toISOString());
    const starts = withDates.map((r) => dayOf(r.plannedStartDate).getTime());
    const ends = withDates.flatMap((r) => [dayOf(r.plannedEndDate).getTime(), ...(r.expectedDeliveryDate ? [dayOf(r.expectedDeliveryDate).getTime()] : [])]);
    const first = Math.min(today.getTime(), ...starts);
    const last = Math.max(today.getTime(), ...ends);
    return { planned: withDates, unplanned: list.filter((r) => !r.plannedStartDate || !r.plannedEndDate), from: first, days: Math.min(120, Math.round((last - first) / DAY) + 1) };
  }, [rows]);

  if (error) return <LoadProblem what="the Work Orders" error={error} onRetry={load} />;
  if (!rows) return <Skeleton h="240px" />;
  const pct = (t) => `${Math.max(0, Math.min(100, ((t - from) / (days * DAY)) * 100))}%`;
  const todayAt = from ? pct(dayOf(new Date().toISOString()).getTime()) : null;

  return (
    <Box bg="bg.page" border="1px solid" borderColor="border.default" borderRadius="md" p={{ base: 3, md: 4 }} data-testid="work-order-gantt">
      {!planned.length && <Text fontSize="sm" color="fg.subtle">No open Work Order has planned dates yet: plan it on machines from its page.</Text>}
      {planned.length > 0 && (
        <Box overflowX="auto">
          <Box minW="900px">
            {/* The days: a label every 7 days */}
            <Flex ml="14rem" position="relative" h="1.5rem" borderBottom="1px solid" borderColor="border.default">
              {Array.from({ length: days }, (_, i) => i).filter((i) => i % 7 === 0).map((i) => (
                <Text key={i} position="absolute" left={`${(i / days) * 100}%`} fontSize="xs" color="fg.subtle" whiteSpace="nowrap">{formatDate(new Date(from + i * DAY).toISOString())}</Text>
              ))}
            </Flex>
            {planned.map((r) => {
              const start = new Date(r.plannedStartDate).getTime();
              const end = Math.max(new Date(r.plannedEndDate).getTime(), start + DAY / 24);
              const late = r.expectedDeliveryDate && String(r.plannedEndDate).slice(0, 10) > String(r.expectedDeliveryDate).slice(0, 10);
              return (
                <Flex key={r._id} align="center" h="2rem" borderBottom="1px solid" borderColor="border.subtle" data-testid={`gantt-row-${r.number}`}>
                  <Box w="14rem" flexShrink={0} pr={2}>
                    <Text fontSize="sm" fontWeight="medium" noOfLines={1}>{r.number}</Text>
                  </Box>
                  <Box position="relative" flex="1" h="100%">
                    {todayAt && <Box position="absolute" left={todayAt} top={0} bottom={0} borderLeft="1px dashed" borderColor="indicator.blue.fg" />}
                    <Tooltip label={`${r.number} · ${(r.products ?? []).join(", ")} · ${formatDateTime(r.plannedStartDate)} to ${formatDateTime(r.plannedEndDate)}${r.expectedDeliveryDate ? ` · delivery ${formatDate(r.expectedDeliveryDate)}` : ""}`} hasArrow>
                      <Box as="button" position="absolute" top="0.4rem" h="1.2rem" left={pct(start)} w={`calc(${pct(end)} - ${pct(start)})`} minW="6px" bg={COLOR[r.status] ?? "gray.400"} borderRadius="sm"
                        border={late ? "2px solid" : undefined} borderColor={late ? "indicator.red.fg" : undefined} onClick={() => navigate(`/admin/manufacturing/jobs/${r._id}`)} aria-label={`Open ${r.number}`} />
                    </Tooltip>
                    {r.expectedDeliveryDate && <Box position="absolute" top="0.2rem" h="1.6rem" left={pct(dayOf(r.expectedDeliveryDate).getTime() + DAY)} borderLeft="2px solid" borderColor={late ? "indicator.red.fg" : "fg.muted"} title={`Expected Delivery Date ${formatDate(r.expectedDeliveryDate)}`} />}
                  </Box>
                </Flex>
              );
            })}
          </Box>
        </Box>
      )}
      <Flex gap={4} mt={3} wrap="wrap" fontSize="xs" color="fg.subtle">
        {Object.entries({ open: "Open", not_started: "Not started", in_process: "In process", stopped: "Stopped" }).map(([k, l]) => (
          <Flex key={k} align="center" gap={1}><Box w="10px" h="10px" bg={COLOR[k]} borderRadius="sm" />{l}</Flex>
        ))}
        <Text>Line: Expected Delivery Date (red: ends after it). Dashed: today.</Text>
      </Flex>
      {unplanned.length > 0 && (
        <Text fontSize="sm" color="fg.subtle" mt={3} data-testid="gantt-unplanned">{`Not planned on machines yet: ${unplanned.map((r) => r.number).join(", ")}`}</Text>
      )}
    </Box>
  );
}
