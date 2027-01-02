import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Box, Flex, HStack, Input, Skeleton, Tag, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { formatDate } from "../../../shared/doc/format.js";

const idOf = (x) => x?._id ?? x?.id;
const ms = (v) => new Date(v).getTime();
const addDay = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hourOf = (t) => new Date(t).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
const NAME_W = "190px";
const COLOURS = { card: "#275B9B", setup: "#8FB1D9", done: "#0BB783", doneSetup: "#8FDCC4", maintenance: "#FFA800", free: "#F3F6F9" };

/**
 * The day by machine (Architecture Flow V3.1, scheduling: the machine-wise board): every in-house machine on one time
 * line from the first shift's start to the last one's end, with the cards placed on it (their setup lighter than their
 * run), its planned maintenance, and whether it is down now. What is done by hand and what is at job workers that day
 * sit under it. Read only: a card opens its work order's board, where it is placed and moved
 */
export default function MachineDay() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const date = params.get("date") || "";
  const load = useCallback(() => {
    setError("");
    apiClient.get(`/work-order/schedule-board${date ? `?date=${date}` : ""}`).then((res) => setBoard(res.data)).catch((e) => setError(getErrorMessage(e, "The board could not be loaded")));
  }, [date]);
  useEffect(() => { load(); }, [load]);
  const go = (day) => setParams(day ? { date: day } : {});

  const span = board?.span;
  const [from, to] = span ? [ms(span.from), ms(span.to)] : [0, 1];
  const pct = useCallback((t) => `${Math.min(100, Math.max(0, ((ms(t) - from) / (to - from)) * 100))}%`, [from, to]);
  const width = useCallback((a, b) => `${Math.max(0.6, ((Math.min(ms(b), to) - Math.max(ms(a), from)) / (to - from)) * 100)}%`, [from, to]);
  const hours = useMemo(() => {
    if (!span) return [];
    const out = [];
    const first = new Date(from); first.setMinutes(0, 0, 0);
    for (let t = first.getTime(); t <= to; t += 3_600_000) if (t >= from) out.push(t);
    return out;
  }, [span, from, to]);
  const nowAt = span && ms(span.now) > from && ms(span.now) < to ? pct(span.now) : null;
  const busy = (m) => m.slots.filter((s) => !s.done).reduce((a, s) => a + (s.minutes || 0), 0);
  const left = (m) => m.slots.filter((s) => !s.done).length;
  const total = span ? Math.round((to - from) / 60000) : 0;
  // Under the machines: only what is still to do; how many are done is said in the heading
  const byHand = (board?.byHand || []).filter((s) => !s.done);
  const outside = (board?.outside || []).filter((s) => !s.done);
  const doneWords = (list) => { const d = list.filter((s) => s.done).length; return d ? ` (${d} more done)` : ""; };
  const open = (s) => navigate(`/admin/manufacturing/shop-floor/${s.woId}`);
  const style = { height: "1.5rem", fontSize: "0.75rem" };

  return (
    <Box data-testid="machine-day" bg="white" borderRadius="md" p={3}>
      <Helmet><title>Machines by day | Parthoffset</title></Helmet>
      <Flex align="center" gap={2} mb={3} wrap="wrap">
        <CustomButton designType={3} style={style} onClick={() => navigate("/admin/manufacturing/shop-floor")}>Back to jobs</CustomButton>
        <CustomButton designType={3} style={style} onClick={() => go(addDay(board?.date || date, -1))} data-testid="machine-day-prev">Previous day</CustomButton>
        <Input type="date" size="sm" w="auto" fontSize="0.8rem" value={board?.date || date} onChange={(e) => go(e.target.value)} aria-label="Day" />
        <CustomButton designType={3} style={style} onClick={() => go(addDay(board?.date || date, 1))} data-testid="machine-day-next">Next day</CustomButton>
        <CustomButton designType={3} style={style} onClick={() => go("")}>Today</CustomButton>
        <Box flex="1" />
        <HStack spacing={3} fontSize="0.7rem" color="gray.600">
          <HStack spacing={1}><Box w="10px" h="10px" bg={COLOURS.setup} borderRadius="2px" /><Text>Setup</Text></HStack>
          <HStack spacing={1}><Box w="10px" h="10px" bg={COLOURS.card} borderRadius="2px" /><Text>Run</Text></HStack>
          <HStack spacing={1}><Box w="10px" h="10px" bg={COLOURS.done} borderRadius="2px" /><Text>Done</Text></HStack>
          <HStack spacing={1}><Box w="10px" h="10px" bg={COLOURS.maintenance} borderRadius="2px" /><Text>Planned maintenance</Text></HStack>
          <HStack spacing={1}><Box w="2px" h="12px" bg="red.500" /><Text>Now</Text></HStack>
        </HStack>
      </Flex>
      {error && <Text fontSize="sm" color="red.500">{error}</Text>}
      {!board && !error && <Skeleton h="240px" />}
      {board && !span && <Text fontSize="sm">No shift is set for the plant: add its shifts in Master › Shifts and the day shows here.</Text>}
      {board && span && (
        <Box overflowX="auto">
          <Box minW="900px">
            {/* The hours, with each shift's name over its own time */}
            <Flex>
              <Box w={NAME_W} flexShrink={0} />
              <Box position="relative" flex="1" h="18px">
                {board.shifts.map((sh) => (
                  <Box key={idOf(sh)} position="absolute" left={pct(sh.from)} w={width(sh.from, sh.to)} fontSize="0.7rem" fontWeight="bold" color="gray.600" borderLeft="1px solid" borderColor="gray.400" pl={1} whiteSpace="nowrap" overflow="hidden">{sh.name}</Box>
                ))}
              </Box>
            </Flex>
            <Flex borderBottom="1px solid" borderColor="gray.200">
              <Box w={NAME_W} flexShrink={0} fontSize="0.7rem" fontWeight="bold" color="gray.600">Machine</Box>
              <Box position="relative" flex="1" h="18px">
                {hours.map((t) => <Text key={t} position="absolute" left={pct(t)} fontSize="0.65rem" color="gray.500" transform="translateX(-50%)">{hourOf(t)}</Text>)}
              </Box>
            </Flex>
            {board.machines.map((m) => (
              <Flex key={idOf(m)} align="center" borderBottom="1px solid" borderColor="gray.100" py="3px" data-testid={`machine-day-row-${m.name}`}>
                <Box w={NAME_W} flexShrink={0} pr={2}>
                  <Text fontSize="0.8rem" fontWeight="semibold" noOfLines={1} title={m.name}>{m.name}</Text>
                  <HStack spacing={1}>
                    {m.down ? <Tag size="sm" colorScheme="red" fontSize="0.65rem" title={m.down}>Down</Tag>
                      : <Text fontSize="0.65rem" color="gray.500">{[busy(m) ? `${left(m)} to run · ${Math.round((busy(m) / total) * 100)}% of the day` : "Free", m.slots.length - left(m) ? `${m.slots.length - left(m)} done` : ""].filter(Boolean).join(" · ")}</Text>}
                  </HStack>
                </Box>
                <Box position="relative" flex="1" h="34px" bg={m.down ? "red.50" : COLOURS.free} borderRadius="3px">
                  {hours.map((t) => <Box key={t} position="absolute" left={pct(t)} top={0} bottom={0} borderLeft="1px dashed" borderColor="gray.200" />)}
                  {m.maintenance.map((k) => (
                    <Tooltip key={`${k.from}`} label={`Planned maintenance ${k.time}: ${k.work}`}>
                      <Box position="absolute" left={pct(k.from)} w={width(k.from, k.to)} top="3px" bottom="3px" bg={COLOURS.maintenance} borderRadius="3px" color="white" fontSize="0.65rem" px={1} overflow="hidden" whiteSpace="nowrap" lineHeight="28px">{k.work}</Box>
                    </Tooltip>
                  ))}
                  {m.slots.map((s) => (
                    <Tooltip key={idOf(s)} label={`${s.done ? "Done: " : ""}${s.woNumber} · ${s.seq} ${s.label} · ${s.time} (${s.minutes} min${s.runMinutes !== null && s.runMinutes !== undefined ? `: ${s.setupMinutes} setup + ${s.runMinutes} run` : ""})`}>
                      <Flex position="absolute" left={pct(s.startsAt)} w={width(s.startsAt, s.endsAt)} top={s.done ? "auto" : "3px"} h={s.done ? "5px" : undefined} bottom={s.done ? "0" : "8px"} borderRadius="3px" borderRight={s.done ? "1px solid white" : undefined} overflow="hidden" cursor="pointer" onClick={() => open(s)} data-testid={`machine-day-card-${s.woNumber}-${s.seq}`}>
                        {!s.done && s.setupMinutes > 0 && s.minutes > 0 && <Box w={`${(s.setupMinutes / s.minutes) * 100}%`} bg={s.done ? COLOURS.doneSetup : COLOURS.setup} />}
                        <Box flex="1" bg={s.done ? COLOURS.done : COLOURS.card} color="white" fontSize="0.65rem" px={1} whiteSpace="nowrap" overflow="hidden" lineHeight="23px">{s.done ? "" : `${s.woNumber} · ${s.label}`}</Box>
                      </Flex>
                    </Tooltip>
                  ))}
                  {nowAt && <Box position="absolute" left={nowAt} top="-2px" bottom="-2px" w="2px" bg="red.500" />}
                </Box>
              </Flex>
            ))}
            {!board.machines.length && <Text fontSize="sm" py={3}>No in-house machine is active (Master › Machines).</Text>}
          </Box>
        </Box>
      )}
      {board && (byHand.length > 0 || outside.length > 0) && (
        <Flex gap={6} mt={4} wrap="wrap" fontSize="0.8rem">
          {byHand.length > 0 && (
            <Box data-testid="machine-day-by-hand">
              <Text fontWeight="bold" mb={1}>By hand that day{doneWords(board.byHand)}</Text>
              {byHand.map((s) => <Text key={idOf(s)} color="blue.600" cursor="pointer" onClick={() => open(s)}>{s.woNumber} · {s.seq} {s.label} · {s.shiftName}</Text>)}
            </Box>
          )}
          {outside.length > 0 && (
            <Box data-testid="machine-day-outside">
              <Text fontWeight="bold" mb={1}>At job workers that day{doneWords(board.outside)}</Text>
              {outside.map((s) => <Text key={idOf(s)} color="blue.600" cursor="pointer" onClick={() => open(s)}>{s.woNumber} · {s.seq} {s.label} · {s.machineName || "Job worker"} · back {formatDate(s.returnDate)}</Text>)}
            </Box>
          )}
        </Flex>
      )}
    </Box>
  );
}
