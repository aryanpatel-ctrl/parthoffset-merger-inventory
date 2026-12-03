import { useState } from "react";
import { keyframes } from "@emotion/react";
import { Box, Flex, Text, Tooltip } from "@chakra-ui/react";
import { FiAlertCircle, FiCalendar, FiClock, FiInfo, FiMapPin, FiSlash, FiUser } from "react-icons/fi";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { PriorityBadge } from "../components/PriorityParts";

/**
 * The Plant Floor as a board (owner 2026-12-02: "a kanban by machine, very arranged, clean and interactive"): one column
 * per machine (down ones first, then running, paused, set up, in maintenance, off), its header saying its status, what
 * runs on it and for how long or why it is down, and opening its screen; under it each live operation card put on it,
 * the running one first, then those in process, waiting for QC, ready and waiting. A card's colour is its state (as the
 * job's Shop Floor board) and it shows the job, customer, product, the process, what it gave of what is planned, why it
 * waits, who runs it and when it is booked; it opens the operation card.
 *
 *   <PlantFloorBoard machines={shown} onOpenCard={(card) => …} onArrange={(move) => …} />
 */
const CARD_STATES = {
  running: { label: "Running", color: "orange", rank: 0 },
  started: { label: "Started", color: "orange", rank: 1 },
  on_hold: { label: "Paused", color: "orange", rank: 2 },
  qc_rejected: { label: "QC rejected", color: "red", rank: 3 },
  qc: { label: "Waiting for QC", color: "purple", rank: 4 },
  ready: { label: "Ready", color: "blue", rank: 5 },
  waiting: { label: "Waiting", color: "gray", rank: 6 },
  done: { label: "Done", color: "green", rank: 7 },
};
const MACHINE_STATES = {
  Problem: { label: "Down", color: "red" },
  Production: { label: "Production", color: "orange" },
  Idle: { label: "Idle", color: "blue" },
  Setup: { label: "Setup", color: "purple" },
  Maintenance: { label: "Maintenance", color: "yellow" },
  Off: { label: "Off", color: "gray" },
};
const pulse = keyframes`0% { transform: scale(1); opacity: 1 } 70% { transform: scale(2.4); opacity: 0 } 100% { opacity: 0 }`;
const idOf = (x) => x?._id ?? x?.id;
const span = (minutes) => (minutes == null ? "" : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`);
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const shortOpc = (n) => String(n ?? "").replace(/^OPC-\d{4}-\d{2}-/, "OPC-");

function Dot({ color, live, size = "8px" }) {
  return (
    <Box as="span" position="relative" display="inline-block" w={size} h={size} flexShrink={0}>
      <Box as="span" position="absolute" inset={0} borderRadius="full" bg={color} />
      {live && <Box as="span" position="absolute" inset={0} borderRadius="full" bg={color} animation={`${pulse} 1.4s ease-out infinite`} />}
    </Box>
  );
}

const initials = (name) => String(name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/** A card: white, its state a thin bar on its left; the job, product and customer; its state and step; what it gave; why it waits; due, operator and time */
function Card({ card, onOpen, drag }) {
  const s = CARD_STATES[card.state] ?? CARD_STATES.waiting;
  const canDrag = !!drag && card.state !== "running";
  const tone = s.color;
  const planned = Number(card.plannedOut) || 0;
  const gave = Number(card.given) || 0;
  const pct = planned > 0 ? Math.min(100, Math.round((gave / planned) * 100)) : 0;
  const warn = ["waiting", "on_hold", "qc_rejected"].includes(card.state);
  const time = card.runningMinutes != null ? `Running ${span(card.runningMinutes)}` : card.from ? when(card.from) : "Not booked";
  return (
    <Box
      role="button" tabIndex={0} w="100%" textAlign="left" onClick={() => onOpen(card)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(card); }}
      position="relative" bg="white" border="1px solid" borderColor={card.priority === "urgent" ? "red.200" : "gray.200"} borderRadius="lg"
      pl={3.5} pr={3} pt={2.5} pb={2} boxShadow="0 1px 2px rgba(15, 23, 42, 0.06)" overflow="hidden"
      transition="box-shadow .15s ease, transform .15s ease, border-color .15s ease, opacity .15s ease"
      _hover={{ boxShadow: "0 6px 16px rgba(15, 23, 42, 0.10)", transform: "translateY(-1px)", borderColor: "gray.300" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "blue.400", outlineOffset: "1px" }}
      cursor={canDrag ? "grab" : "pointer"} opacity={drag?.draggingId === card.opcId ? 0.35 : 1}
      draggable={canDrag} onDragStart={canDrag ? (e) => drag.start(e, card) : undefined} onDragEnd={canDrag ? drag.end : undefined}
      data-testid={`floor-card-${card.number}`} data-state={card.state} data-priority={card.priority ?? "normal"}
    >
      {/* Its state: a bar down its left side */}
      <Box position="absolute" left={0} top={0} bottom={0} w="3px" bg={`${tone}.400`} />
      <Flex justify="space-between" align="center" gap={2}>
        <Flex align="center" gap={1.5} minW={0}>
          <Text fontSize="13px" fontWeight="700" color="fg.heading" noOfLines={1} title={card.jobNumber} letterSpacing="-0.01em">{card.jobNumber}</Text>
          <PriorityBadge priority={card.priority ?? "normal"} />
        </Flex>
        <Text fontSize="10px" color="gray.500" whiteSpace="nowrap" title={card.number} sx={{ fontVariantNumeric: "tabular-nums" }}>{shortOpc(card.number)}</Text>
      </Flex>
      <Text mt={1} fontSize="13px" fontWeight="500" color="fg.default" lineHeight="1.35" noOfLines={2} title={card.product || ""}>{card.product || "-"}</Text>
      <Text mt="1px" fontSize="11px" color="gray.500" noOfLines={1} title={[card.customer, card.sobNumber].filter(Boolean).join(" · ")}>
        {[card.customer, !card.forSheet ? card.sobNumber : null].filter(Boolean).join(" · ") || " "}
      </Text>

      <Flex mt={2} align="center" gap={2} wrap="wrap">
        <Flex as="span" align="center" gap={1.5} px={2} py="2px" borderRadius="full" bg={`${tone}.50`}>
          <Dot color={`${tone}.500`} live={card.state === "running"} size="6px" />
          <Text as="span" fontSize="11px" fontWeight="600" color={`${tone}.700`}>{s.label}</Text>
        </Flex>
        <Text as="span" fontSize="11px" color="gray.600" bg="gray.100" px={2} py="2px" borderRadius="full" noOfLines={1} title={card.forSheet ? "On the whole sheet" : "On this product's pieces"}>
          {card.seq ? `${card.seq} · ${card.operation}` : card.operation}
        </Text>
        {/* Owner 2026-12-03: running longer than a shift: most likely left running (pause or complete it with its real time) */}
        {card.leftRunning && (
          <Tooltip label="Its timer is running longer than a shift: it was most likely left running. Pause or Complete it with its real time." hasArrow>
            <Text as="span" fontSize="11px" fontWeight="700" color="white" bg="red.500" px={2} py="2px" borderRadius="full" data-testid="floor-left-running">Left running?</Text>
          </Tooltip>
        )}
      </Flex>

      {planned > 0 && (
        <Box mt={2.5}>
          <Flex justify="space-between" align="baseline" mb="4px" gap={1}>
            <Text fontSize="10px" color="gray.500" textTransform="uppercase" letterSpacing="0.04em">Gave</Text>
            <Text fontSize="11px" color="gray.600" whiteSpace="nowrap" noOfLines={1} sx={{ fontVariantNumeric: "tabular-nums" }}>
              <Text as="span" fontWeight="700" color="fg.heading">{formatNumber(gave)}</Text>{` / ${formatNumber(planned)} ${String(card.unitOut ?? "").toLowerCase()}`}
            </Text>
          </Flex>
          <Box h="4px" bg="gray.100" borderRadius="full" overflow="hidden"><Box h="100%" w={`${pct}%`} bg={`${tone}.400`} borderRadius="full" transition="width .3s ease" /></Box>
        </Box>
      )}

      {card.reason && (
        <Flex mt={2} gap={1.5} align="flex-start">
          <Box as={warn ? FiAlertCircle : FiInfo} mt="2px" boxSize="12px" color={warn ? "orange.500" : "gray.400"} flexShrink={0} />
          <Text fontSize="11px" lineHeight="1.4" color={warn ? "orange.700" : "gray.600"} noOfLines={2} title={card.reason}>{card.reason}</Text>
        </Flex>
      )}

      <Flex mt={2.5} pt={2} borderTop="1px solid" borderColor="gray.100" justify="space-between" align="center" gap={2}>
        <Flex align="center" gap={2} minW={0}>
          {card.due && (
            <Tooltip label={card.late ? `Late: its Planned End Date is after this delivery date` : "Its orders' delivery date"} hasArrow>
              <Flex align="center" gap={1} color={card.late ? "red.600" : "gray.500"} fontWeight={card.late ? "600" : "normal"}>
                <Box as={FiCalendar} boxSize="11px" />
                <Text fontSize="11px" whiteSpace="nowrap">{`${card.late ? "Late · " : ""}${formatDate(card.due).replace(/ \d{4}$/, "")}`}</Text>
              </Flex>
            </Tooltip>
          )}
          {card.movedNote && (
            <Tooltip label={`Placed by the planner${card.movedAt ? ` (${when(card.movedAt)})` : ""}: ${card.movedNote}`} hasArrow>
              <Flex align="center" color="purple.500" aria-label="Placed by the planner"><Box as={FiMapPin} boxSize="11px" /></Flex>
            </Tooltip>
          )}
        </Flex>
        <Flex align="center" gap={2} flexShrink={0}>
          <Tooltip label={card.runningMinutes != null ? `Running for ${span(card.runningMinutes)}` : card.from ? `Booked to start ${when(card.from)}` : "Not booked on the machine yet"} hasArrow>
            <Flex align="center" gap={1} color={card.runningMinutes != null ? "orange.600" : "gray.500"}>
              <Box as={FiClock} boxSize="11px" />
              <Text fontSize="11px" whiteSpace="nowrap">{time}</Text>
            </Flex>
          </Tooltip>
          <Tooltip label={card.operator ? `Operator: ${card.operator}` : "No operator yet"} hasArrow>
            <Flex align="center" justify="center" boxSize="20px" borderRadius="full" fontSize="9px" fontWeight="700"
              bg={card.operator ? "blue.100" : "gray.100"} color={card.operator ? "blue.700" : "gray.400"}>
              {card.operator ? initials(card.operator) : <Box as={FiUser} boxSize="11px" />}
            </Flex>
          </Tooltip>
        </Flex>
      </Flex>
    </Box>
  );
}

const PRIORITY_WEIGHT = { urgent: 0, high: 1, normal: 2, low: 3 };
const PRIORITY_WORD = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
const weight = (p) => PRIORITY_WEIGHT[p ?? "normal"] ?? 2;
const named = (c) => `${c.number} (${c.jobNumber}, ${c.operation})`;

/**
 * Why a card can't go to a machine (owner 2026-12-03: said before anything is asked): running or started on its own
 * machine, a machine that does not do its process, or of another plant. None: it may go. The server checks again
 */
const whyNotMachine = (card, from, to) => {
  if (!card || !to || (from && String(from._id ?? from.id) === String(to._id ?? to.id))) return null;
  if (card.running || card.state === "running") return `${card.number} runs on ${from?.name ?? "its machine"} now: it can't move`;
  if (card.status && card.status !== "open") return `${card.number} has started on ${from?.name ?? "its machine"}: it is finished there`;
  if (card.operationCode && Array.isArray(to.operationKinds) && !to.operationKinds.includes(card.operationCode)) return `${to.name} does not do ${card.operation}`;
  if (card.plantId && to.plantId && card.plantId !== to.plantId) return `${to.name} is at another plant`;
  return null;
};

/** Why a machine's new queue order is refused (the server's rules): the running card first, priority, a job's steps in order */
const whyNotOrder = (cards, order, movedId) => {
  const byId = new Map(cards.map((c) => [c.opcId, c]));
  const list = order.map((id) => byId.get(id)).filter(Boolean);
  const running = list.find((c) => c.running || c.state === "running");
  if (running && list[0].opcId !== running.opcId) return `${named(running)} runs on the machine now: a card goes after it`;
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      if (a.running || b.running) continue;
      if (weight(a.priority) > weight(b.priority)) {
        const moved = movedId === b.opcId ? b : a;
        return `${named(a)} is ${PRIORITY_WORD[a.priority ?? "normal"]}: it can't go before ${named(b)}, which is ${PRIORITY_WORD[b.priority ?? "normal"]}. ${moved === a ? `Raise ${a.jobNumber}'s priority to put it among them` : "Change a job's priority first"}`;
      }
      if (a.jobId && a.jobId === b.jobId && a.seq > b.seq) return `${named(a)} can't go before ${named(b)}: it is a later step of the same job`;
    }
  }
  return null;
};

/** A machine's column: its name, status dot and count; what runs or why it is down; its cards in the queue's order */
function MachineColumn({ m, onOpenCard, drag }) {
  const st = MACHINE_STATES[m.status] ?? MACHINE_STATES.Off;
  // The queue's own order, as the server keeps it (running, priority, the planner's place, started, delivery date)
  const cards = m.cards ?? [];
  const mid = String(m._id ?? m.id);
  const over = drag?.target?.machineId === mid;
  // While a card is dragged: this machine can't take it (said on the column; a drop here is refused in a toast)
  const blocked = drag?.draggingId ? whyNotMachine(drag.card, drag.fromOf(drag.card), m) : null;
  const at = (e, i) => {
    if (!drag?.draggingId) return;
    e.preventDefault();
    // The card under the pointer decides the place (the column's own handler is for its empty space only)
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    drag.over(mid, e.clientY > r.top + r.height / 2 ? i + 1 : i);
  };
  const line = (i) => (over && !blocked && drag.target.index === i ? <Box h="3px" bg="blue.500" borderRadius="full" my="-1px" boxShadow="0 0 0 3px rgba(66,153,225,0.25)" data-testid="floor-drop-line" /> : null);
  const ready = cards.filter((c) => c.state === "ready").length;
  const live = m.status === "Production" || m.status === "Problem";
  return (
    <Box flex="0 0 17.5rem" w="17.5rem" bg={blocked ? "gray.100" : over ? "#DCE8FA" : "#EFF4FC"} borderRadius="xl" p={2} display="flex" flexDirection="column" maxH="calc(100vh - 13rem)" minH="10rem"
      border="2px dashed" borderColor={blocked ? (over ? "red.300" : "transparent") : over ? "blue.300" : "transparent"} transition="background .15s ease, border-color .15s ease, opacity .15s ease"
      opacity={blocked ? 0.6 : 1} data-blocked={blocked ? "true" : undefined}
      onDragOver={(e) => { if (drag?.draggingId) { e.preventDefault(); if (!over) drag.over(mid, cards.length); } }} onDrop={(e) => { e.preventDefault(); drag?.drop(m); }}
      data-testid={`floor-col-${m.name}`}>
      <Box px={1.5} pt={1} pb={2}>
        <Flex justify="space-between" align="center" gap={2}>
          <Flex align="center" gap={2} minW={0}>
            <Dot color={`${st.color}.${st.color === "gray" ? 400 : 500}`} live={live} />
            <Text fontSize="sm" fontWeight="700" color="fg.heading" noOfLines={1} title={m.name}>{m.name}</Text>
          </Flex>
          <Text fontSize="11px" fontWeight="700" color="gray.600" bg="white" border="1px solid" borderColor="gray.200" px={2} borderRadius="full" sx={{ fontVariantNumeric: "tabular-nums" }}
            title={`${cards.length} card${cards.length === 1 ? "" : "s"}${ready ? `, ${ready} ready` : ""}`}>{cards.length}</Text>
        </Flex>
        <Text mt="2px" pl="16px" fontSize="11px" color="gray.500" noOfLines={1}>
          {m.type || "Machine"}{" · "}<Text as="span" color={`${st.color}.${st.color === "gray" ? 500 : 600}`} fontWeight="600" data-testid="floor-machine-state">{st.label}</Text>
          {ready ? ` · ${ready} ready` : ""}
        </Text>
      </Box>
      {blocked && (
        <Flex mx={0.5} mb={2} px={2.5} py={2} bg="white" borderRadius="lg" border="1px solid" borderColor="red.200" gap={2} align="flex-start" data-testid="floor-col-blocked">
          <Box as={FiSlash} mt="1px" boxSize="13px" color="red.500" flexShrink={0} />
          <Text fontSize="12px" fontWeight="600" color="red.700" lineHeight="1.35">{`Can't take it: ${blocked}`}</Text>
        </Flex>
      )}
      {m.down && (
        <Flex mx={0.5} mb={2} px={2.5} py={2} bg="white" borderRadius="lg" border="1px solid" borderColor="red.200" gap={2} align="flex-start">
          <Box as={FiAlertCircle} mt="1px" boxSize="13px" color="red.500" flexShrink={0} />
          <Box minW={0}>
            <Text fontSize="12px" fontWeight="600" color="red.700" noOfLines={1} title={m.down.reason}>{`Down: ${m.down.reason}`}</Text>
            <Text fontSize="11px" color="red.600">{`${span(m.down.minutes)}, since ${when(m.down.since)}`}</Text>
          </Box>
        </Flex>
      )}
      {m.running && (
        <Box as="button" type="button" mx={0.5} mb={2} w="auto" textAlign="left" px={2.5} py={2} bg="white" borderRadius="lg" border="1px solid" borderColor="orange.200"
          _hover={{ borderColor: "orange.300", boxShadow: "0 4px 12px rgba(237, 137, 54, 0.15)" }} transition="all .15s ease"
          onClick={() => onOpenCard({ opcId: m.running.opcId, state: "running" })} title={`Open ${m.running.number}`}
          data-testid="machine-running-card" data-opc={m.running.number}>
          <Flex align="center" gap={2}>
            <Dot color="orange.500" live />
            <Text fontSize="12px" fontWeight="600" color="orange.800" noOfLines={1}>{`Running · ${m.running.operation}`}</Text>
          </Flex>
          <Text mt="1px" pl="16px" fontSize="11px" color={m.running.leftRunning ? "red.600" : "gray.600"} fontWeight={m.running.leftRunning ? "600" : "normal"} noOfLines={1}>
            {`${m.running.jobNumber} · ${span(m.running.minutes)}${m.running.leftRunning ? " · left running?" : ""}${m.running.operator ? ` · ${m.running.operator}` : ""}`}
          </Text>
        </Box>
      )}
      <Flex direction="column" gap={2} px={0.5} pb={0.5} overflowY="auto" flex="1" sx={{ scrollbarWidth: "thin" }}>
        {cards.map((c, i) => (
          <Box key={c.opcId} onDragOver={(e) => at(e, i)}>
            {line(i)}
            <Card card={c} onOpen={onOpenCard} drag={drag} />
          </Box>
        ))}
        {line(cards.length)}
        {!cards.length && (
          <Flex direction="column" align="center" justify="center" py={8} gap={1} color="gray.400" border="1px dashed" borderColor="gray.300" borderRadius="lg">
            <Text fontSize="xs">{drag?.draggingId ? (blocked ? "Not this machine" : "Drop here to put it on this machine") : "Free: nothing waits on it"}</Text>
          </Flex>
        )}
      </Flex>
    </Box>
  );
}

/**
 * `onArrange` (the planner may move cards: owner 2026-12-02): called on a drop with { card, from, to, order, before }:
 * the same machine, its queue's new order (card ids); another machine, the card it goes before (none: last)
 */
export default function PlantFloorBoard({ machines, onOpenCard, onArrange, onRefuse }) {
  const [dragging, setDragging] = useState(null);
  const [target, setTarget] = useState(null);
  const machineOf = (card) => machines.find((x) => (x.cards ?? []).some((c) => c.opcId === card.opcId));
  const drag = onArrange ? {
    draggingId: dragging?.opcId ?? null,
    card: dragging,
    fromOf: (card) => machineOf(card),
    target,
    start: (e, card) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", card.opcId); setDragging(card); },
    end: () => { setDragging(null); setTarget(null); },
    over: (machineId, index) => setTarget((t) => (t && t.machineId === machineId && t.index === index ? t : { machineId, index })),
    drop: (to) => {
      const card = dragging;
      const index = target?.index;
      setDragging(null);
      setTarget(null);
      if (!card || index == null) return;
      const from = machineOf(card);
      const ids = (to.cards ?? []).map((c) => c.opcId);
      // Refused before anything is asked (owner 2026-12-03): said in a toast, the reason dialog never opens
      if (from && idOf(from) === idOf(to)) {
        const was = ids.indexOf(card.opcId);
        const order = ids.filter((x) => x !== card.opcId);
        order.splice(index > was ? index - 1 : index, 0, card.opcId);
        if (order.join() === ids.join()) return;
        const why = whyNotOrder(to.cards ?? [], order, card.opcId);
        if (why) { onRefuse?.(why); return; }
        onArrange({ card, from, to, order });
      } else {
        const why = whyNotMachine(card, from, to);
        if (why) { onRefuse?.(why); return; }
        onArrange({ card, from, to, before: ids[index] ?? null });
      }
    },
  } : null;
  return (
    <Flex gap={3} overflowX="auto" pb={3} align="flex-start" data-testid="plant-floor-board" sx={{ scrollbarWidth: "thin" }}>
      {machines.map((m) => <MachineColumn key={idOf(m)} m={m} onOpenCard={onOpenCard} drag={drag} />)}
    </Flex>
  );
}

/** The card states' legend, each with its count */
export function CardLegend({ counts }) {
  return (
    <Flex gap={4} wrap="wrap" align="center" data-testid="floor-legend">
      {["running", "ready", "waiting", "qc", "qc_rejected"].map((k) => {
        const s = CARD_STATES[k];
        const label = k === "running" ? "In process" : s.label;
        return (
          <Tooltip key={k} label={k === "running" ? "Running, started or paused" : null} hasArrow isDisabled={k !== "running"}>
            <Flex align="center" gap={1.5}>
              <Box w="8px" h="8px" borderRadius="full" bg={`${s.color}.400`} />
              <Text fontSize="xs" color="gray.600">{label} <Text as="span" fontWeight="700" color="fg.heading">{counts?.[k] ?? 0}</Text></Text>
            </Flex>
          </Tooltip>
        );
      })}
    </Flex>
  );
}
