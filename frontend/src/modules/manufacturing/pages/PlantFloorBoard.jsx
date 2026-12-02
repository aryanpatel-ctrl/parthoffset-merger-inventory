import { useState } from "react";
import { keyframes } from "@emotion/react";
import { Badge, Box, Button, Flex, Text, Tooltip } from "@chakra-ui/react";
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
 *   <PlantFloorBoard machines={shown} onOpenCard={(card) => …} onOpenMachine={(machine) => …} />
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

function Dot({ color, live }) {
  return (
    <Box as="span" position="relative" display="inline-block" w="7px" h="7px" flexShrink={0}>
      <Box as="span" position="absolute" inset={0} borderRadius="full" bg={color} />
      {live && <Box as="span" position="absolute" inset={0} borderRadius="full" bg={color} animation={`${pulse} 1.4s ease-out infinite`} />}
    </Box>
  );
}

function Card({ card, onOpen, drag }) {
  const s = CARD_STATES[card.state] ?? CARD_STATES.waiting;
  const canDrag = !!drag && card.state !== "running";
  const tone = s.color;
  const planned = Number(card.plannedOut) || 0;
  const gave = Number(card.given) || 0;
  const pct = planned > 0 ? Math.min(100, Math.round((gave / planned) * 100)) : 0;
  const warn = ["waiting", "on_hold", "qc_rejected"].includes(card.state);
  return (
    <Box
      role="button" tabIndex={0} w="100%" textAlign="left" onClick={() => onOpen(card)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(card); }}
      bg={`${tone}.50`} border="1px solid" borderColor={card.priority === "urgent" ? "red.300" : `${tone}.200`} borderLeft="4px solid" borderLeftColor={`${tone}.400`}
      borderRadius="md" p={2.5} boxShadow="xs" transition="box-shadow .15s, transform .15s, opacity .15s"
      _hover={{ boxShadow: "md", transform: "translateY(-1px)" }} _focusVisible={{ outline: "2px solid", outlineColor: `${tone}.400` }}
      cursor={canDrag ? "grab" : "pointer"} opacity={drag?.draggingId === card.opcId ? 0.4 : 1}
      draggable={canDrag} onDragStart={canDrag ? (e) => drag.start(e, card) : undefined} onDragEnd={canDrag ? drag.end : undefined}
      data-testid={`floor-card-${card.number}`} data-state={card.state} data-priority={card.priority ?? "normal"}
    >
      <Flex justify="space-between" align="center" gap={2}>
        <Text fontSize="sm" fontWeight="700" color="fg.heading" noOfLines={1} title={card.jobNumber}>{card.jobNumber}</Text>
        <Flex align="center" gap={1} flexShrink={0}>
          <PriorityBadge priority={card.priority ?? "normal"} />
          <Text fontSize="10px" color="fg.subtle" whiteSpace="nowrap" title={card.number}>{shortOpc(card.number)}</Text>
        </Flex>
      </Flex>
      {card.customer && <Text fontSize="11px" color="fg.subtle" noOfLines={1} title={card.customer}>{card.customer}</Text>}
      <Text mt={1} fontSize="xs" fontWeight="600" color="fg.default" lineHeight="short" noOfLines={2} title={card.product || ""}>
        {card.product || "-"}
      </Text>
      {card.sobNumber && !card.forSheet && <Text fontSize="10px" color="fg.subtle">{card.sobNumber}</Text>}
      <Flex mt={1.5} gap={1} wrap="wrap" align="center">
        <Badge colorScheme={tone} variant="solid" fontSize="10px" textTransform="none" display="inline-flex" alignItems="center" gap={1}>
          {card.state === "running" && <Dot color="white" live />}
          {s.label}
        </Badge>
        <Badge variant="outline" colorScheme="gray" fontSize="10px" textTransform="none" title={card.forSheet ? "On the whole sheet" : "On this product's pieces"}>
          {card.seq ? `${card.seq} · ${card.operation}` : card.operation}
        </Badge>
      </Flex>
      {planned > 0 && (
        <Box mt={1.5}>
          <Text fontSize="11px" mb="3px" color="fg.subtle" noOfLines={1}>
            {"Gave "}<Text as="span" color="fg.heading" fontWeight="600">{`${formatNumber(gave)} / ${formatNumber(planned)}`}</Text>{` ${card.unitOut ?? ""}`}
          </Text>
          <Box h="4px" bg="white" borderRadius="full" overflow="hidden"><Box h="100%" w={`${pct}%`} bg={`${tone}.400`} borderRadius="full" /></Box>
        </Box>
      )}
      {card.reason && <Text mt={1.5} fontSize="11px" lineHeight="short" color={warn ? "orange.700" : "fg.muted"} noOfLines={3} title={card.reason}>{card.reason}</Text>}
      {(card.due || card.movedNote) && (
        <Flex mt={1.5} gap={1} wrap="wrap" align="center">
          {card.due && (
            <Badge variant={card.late ? "solid" : "subtle"} colorScheme={card.late ? "red" : "gray"} fontSize="10px" textTransform="none" title={card.late ? "Its Planned End Date is after this delivery date" : "Its orders' delivery date"}>
              {`${card.late ? "Late · due" : "Due"} ${formatDate(card.due)}`}
            </Badge>
          )}
          {card.movedNote && (
            <Tooltip label={`Placed by the planner${card.movedAt ? ` (${when(card.movedAt)})` : ""}: ${card.movedNote}`} hasArrow>
              <Badge variant="outline" colorScheme="purple" fontSize="10px" textTransform="none">📌 Placed</Badge>
            </Tooltip>
          )}
        </Flex>
      )}
      <Flex mt={1.5} justify="space-between" gap={2} fontSize="10px" color="fg.subtle">
        <Text noOfLines={1}>{card.operator ? card.operator : "No operator"}</Text>
        <Text whiteSpace="nowrap">{card.runningMinutes != null ? `running ${span(card.runningMinutes)}` : card.from ? `booked ${when(card.from)}` : "not booked"}</Text>
      </Flex>
    </Box>
  );
}

function MachineColumn({ m, onOpenCard, onOpenMachine, drag }) {
  const st = MACHINE_STATES[m.status] ?? MACHINE_STATES.Off;
  // The queue's own order, as the server keeps it (running, priority, the planner's place, started, delivery date)
  const cards = m.cards ?? [];
  const mid = String(m._id ?? m.id);
  const over = drag?.target?.machineId === mid;
  const at = (e, i) => {
    if (!drag?.draggingId) return;
    e.preventDefault();
    // The card under the pointer decides the place (the column's own handler is for its empty space only)
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    drag.over(mid, e.clientY > r.top + r.height / 2 ? i + 1 : i);
  };
  const line = (i) => (over && drag.target.index === i ? <Box h="3px" bg="blue.500" borderRadius="full" my="-1px" data-testid="floor-drop-line" /> : null);
  const ready = cards.filter((c) => c.state === "ready").length;
  return (
    <Box flex="0 0 16rem" w="16rem" bg={over ? "blue.50" : "bg.subtle"} border="1px solid" borderColor={over ? "blue.300" : "border.default"} borderRadius="lg" overflow="hidden" display="flex" flexDirection="column" maxH="calc(100vh - 17rem)" minH="12rem"
      onDragOver={(e) => { if (drag?.draggingId) { e.preventDefault(); if (!over) drag.over(mid, cards.length); } }} onDrop={(e) => { e.preventDefault(); drag?.drop(m); }}
      data-testid={`floor-col-${m.name}`}>
      <Box bg="white" borderTop="4px solid" borderTopColor={`${st.color}.400`} borderBottom="1px solid" borderBottomColor="border.default" px={3} py={2.5}>
        <Flex justify="space-between" align="flex-start" gap={2}>
          <Box minW={0}>
            <Text fontSize="sm" fontWeight="700" color="fg.heading" noOfLines={1} title={m.name}>{m.name}</Text>
            <Text fontSize="11px" color="fg.subtle" noOfLines={1}>{m.type || "Machine"}</Text>
          </Box>
          <Badge colorScheme={st.color} variant="subtle" fontSize="10px" textTransform="none" display="inline-flex" alignItems="center" gap={1} flexShrink={0} data-testid="floor-machine-state">
            <Dot color={`${st.color}.500`} live={m.status === "Production" || m.status === "Problem"} />{st.label}
          </Badge>
        </Flex>
        {m.down && (
          <Box mt={2} px={2} py={1.5} bg="red.50" border="1px solid" borderColor="red.200" borderRadius="md">
            <Text fontSize="11px" fontWeight="600" color="red.700" noOfLines={1} title={m.down.reason}>{`Down: ${m.down.reason}`}</Text>
            <Text fontSize="10px" color="red.600">{`${span(m.down.minutes)}, since ${when(m.down.since)}`}</Text>
          </Box>
        )}
        {m.running && (
          <Box as="button" type="button" w="100%" textAlign="left" mt={2} px={2} py={1.5} bg="orange.50" border="1px solid" borderColor="orange.200" borderRadius="md"
            _hover={{ bg: "orange.100" }} onClick={() => onOpenCard({ opcId: m.running.opcId, state: "running" })} title={`Open ${m.running.number}`}
            data-testid="machine-running-card" data-opc={m.running.number}>
            <Flex align="center" gap={1.5}><Dot color="orange.500" live /><Text fontSize="11px" fontWeight="600" color="orange.800" noOfLines={1}>{`Running ${shortOpc(m.running.number)} · ${m.running.operation}`}</Text></Flex>
            <Text fontSize="10px" color="orange.700" noOfLines={1}>{`${m.running.jobNumber} · ${span(m.running.minutes)}${m.running.operator ? ` · ${m.running.operator}` : ""}`}</Text>
          </Box>
        )}
        <Flex mt={2} justify="space-between" align="center">
          <Text fontSize="11px" color="fg.subtle">
            {cards.length ? `${cards.length} card${cards.length === 1 ? "" : "s"}${ready ? ` · ${ready} ready` : ""}` : "No card on it"}
          </Text>
          <Button size="xs" variant="outline" onClick={() => onOpenMachine(m)} data-testid="floor-open-screen">Open screen</Button>
        </Flex>
      </Box>
      <Flex direction="column" gap={2} p={2} overflowY="auto" flex="1">
        {cards.map((c, i) => (
          <Box key={c.opcId} onDragOver={(e) => at(e, i)}>
            {line(i)}
            <Card card={c} onOpen={onOpenCard} drag={drag} />
          </Box>
        ))}
        {line(cards.length)}
        {!cards.length && <Text fontSize="xs" color="fg.subtle" textAlign="center" py={6}>{drag?.draggingId ? "Drop here to put it on this machine" : "Free: nothing waits on it"}</Text>}
      </Flex>
    </Box>
  );
}

/**
 * `onArrange` (the planner may move cards: owner 2026-12-02): called on a drop with { card, from, to, order, before }:
 * the same machine, its queue's new order (card ids); another machine, the card it goes before (none: last)
 */
export default function PlantFloorBoard({ machines, onOpenCard, onOpenMachine, onArrange }) {
  const [dragging, setDragging] = useState(null);
  const [target, setTarget] = useState(null);
  const machineOf = (card) => machines.find((x) => (x.cards ?? []).some((c) => c.opcId === card.opcId));
  const drag = onArrange ? {
    draggingId: dragging?.opcId ?? null,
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
      if (from && idOf(from) === idOf(to)) {
        const was = ids.indexOf(card.opcId);
        const order = ids.filter((x) => x !== card.opcId);
        order.splice(index > was ? index - 1 : index, 0, card.opcId);
        if (order.join() !== ids.join()) onArrange({ card, from, to, order });
      } else {
        onArrange({ card, from, to, before: ids[index] ?? null });
      }
    },
  } : null;
  return (
    <Flex gap={3} overflowX="auto" pb={3} align="stretch" data-testid="plant-floor-board">
      {machines.map((m) => <MachineColumn key={idOf(m)} m={m} onOpenCard={onOpenCard} onOpenMachine={onOpenMachine} drag={drag} />)}
    </Flex>
  );
}

/** The card states' legend, each with its count */
export function CardLegend({ counts }) {
  return (
    <Flex gap={3} wrap="wrap" align="center" data-testid="floor-legend">
      {["running", "ready", "waiting", "qc", "qc_rejected"].map((k) => {
        const s = CARD_STATES[k];
        const label = k === "running" ? "In process" : s.label;
        return (
          <Tooltip key={k} label={k === "running" ? "Running, started or paused" : null} hasArrow isDisabled={k !== "running"}>
            <Flex align="center" gap={1.5}>
              <Box w="10px" h="10px" borderRadius="3px" bg={`${s.color}.400`} />
              <Text fontSize="xs" color="fg.muted">{`${label} ${counts?.[k] ?? 0}`}</Text>
            </Flex>
          </Tooltip>
        );
      })}
    </Flex>
  );
}
