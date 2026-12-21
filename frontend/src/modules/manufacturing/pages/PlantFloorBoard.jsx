import { useState } from "react";
import { keyframes } from "@emotion/react";
import { Box, Flex, Text, Tooltip } from "@chakra-ui/react";
import { FiAlertCircle, FiCalendar, FiClock, FiFlag, FiInfo, FiMapPin, FiSlash, FiUser } from "react-icons/fi";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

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
// One palette (owner 2026-12-04: "the colour theme, nothing random"): the app's status colours (indicator.*, the same as
// every status pill), each colour one meaning: green runs, orange started or paused, blue ready, grey waits, purple QC,
// red a problem
const CARD_STATES = {
  running: { label: "Running", tone: "green" },
  started: { label: "Started", tone: "orange" },
  on_hold: { label: "Paused", tone: "orange" },
  qc_rejected: { label: "QC rejected", tone: "red" },
  qc: { label: "Waiting for QC", tone: "purple" },
  ready: { label: "Ready", tone: "blue" },
  waiting: { label: "Waiting", tone: "gray" },
  done: { label: "Done", tone: "green" },
};
const MACHINE_STATES = {
  Problem: { label: "Down", tone: "red" },
  Production: { label: "Production", tone: "green" },
  Idle: { label: "Idle", tone: "orange" },
  Setup: { label: "Setup", tone: "purple" },
  Maintenance: { label: "Maintenance", tone: "yellow" },
  Off: { label: "Off", tone: "gray" },
};
const PRIORITY_MARK = { urgent: { label: "Urgent", tone: "red" }, high: { label: "High", tone: "yellow" }, low: { label: "Low", tone: "gray" } };
const fg = (tone) => `indicator.${tone}.fg`;
const bgOf = (tone) => `indicator.${tone}.bg`;
const pulse = keyframes`0% { transform: scale(1); opacity: .9 } 70% { transform: scale(2.6); opacity: 0 } 100% { opacity: 0 }`;
const idOf = (x) => x?._id ?? x?.id;
const span = (minutes) => (minutes == null ? "" : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`);
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const shortOpc = (n) => String(n ?? "").replace(/^OPC-\d{4}-\d{2}-/, "OPC-");
const initials = (name) => String(name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

function Dot({ tone, live, size = "7px" }) {
  return (
    <Box as="span" position="relative" display="inline-block" w={size} h={size} flexShrink={0}>
      <Box as="span" position="absolute" inset={0} borderRadius="full" bg={fg(tone)} />
      {live && <Box as="span" position="absolute" inset={0} borderRadius="full" bg={fg(tone)} animation={`${pulse} 1.6s ease-out infinite`} />}
    </Box>
  );
}

/** A status pill as everywhere in the app: a dot and a word on its light colour */
function Pill({ tone, live, children, testId, ...rest }) {
  return (
    <Flex as="span" display="inline-flex" align="center" gap={1.5} px={2} h="20px" borderRadius="full" bg={bgOf(tone)} color={fg(tone)} flexShrink={0} data-testid={testId} {...rest}>
      <Dot tone={tone} live={live} size="6px" />
      <Text as="span" fontSize="11px" fontWeight="600" whiteSpace="nowrap">{children}</Text>
    </Flex>
  );
}

/**
 * A card (owner 2026-12-04: clean, the eye finds what matters): the job and its priority; the product and customer; one
 * status pill (running: for how long) and its step; what it made of what is planned; why it waits, only when it waits;
 * the delivery date and who runs it. The running card is lifted with a green outline; nothing else is coloured
 */
function Card({ card, onOpen, drag }) {
  const s = CARD_STATES[card.state] ?? CARD_STATES.waiting;
  const running = card.state === "running";
  const canDrag = !!drag && !running;
  const planned = Number(card.plannedOut) || 0;
  const gave = Number(card.given) || 0;
  const pct = planned > 0 ? Math.min(100, Math.round((gave / planned) * 100)) : 0;
  const mark = PRIORITY_MARK[card.priority];
  // Why it waits: not for a running card, not "Paused: Resume goes on" (the pill says it)
  const reason = !running && card.state !== "on_hold" ? card.reason : null;
  const problem = card.state === "qc_rejected";
  const left = running && card.leftRunning;
  const unit = String(card.unitOut ?? "").toLowerCase();
  return (
    <Box
      role="button" tabIndex={0} w="100%" textAlign="left" onClick={() => onOpen(card)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(card); }}
      bg="white" border="1px solid" borderColor={running ? "rgba(22, 121, 76, 0.45)" : "gray.200"} borderRadius="lg" px={3} pt={2.5} pb={2.5}
      boxShadow={running ? "0 0 0 3px rgba(22, 121, 76, 0.08), 0 1px 2px rgba(0,0,0,0.05)" : "0 1px 2px rgba(0,0,0,0.05)"}
      transition="box-shadow .15s ease, transform .15s ease, border-color .15s ease, opacity .15s ease"
      _hover={{ boxShadow: "0 4px 12px rgba(0,0,0,0.08)", transform: "translateY(-1px)", borderColor: running ? "rgba(22, 121, 76, 0.6)" : "gray.300" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "brand.500", outlineOffset: "1px" }}
      cursor={canDrag ? "grab" : "pointer"} opacity={drag?.draggingId === card.opcId ? 0.35 : 1}
      draggable={canDrag} onDragStart={canDrag ? (e) => drag.start(e, card) : undefined} onDragEnd={canDrag ? drag.end : undefined}
      data-testid={`floor-card-${card.number}`} data-state={card.state} data-priority={card.priority ?? "normal"}
    >
      {/* The job, its priority (only when not normal), the card's number */}
      <Flex justify="space-between" align="center" gap={2}>
        <Flex align="center" gap={2} minW={0}>
          <Text fontSize="13px" fontWeight="600" color="fg.heading" noOfLines={1} title={card.jobNumber}>{card.jobNumber}</Text>
          {mark && (
            <Flex as="span" align="center" gap={1} color={fg(mark.tone)} flexShrink={0} data-testid="floor-card-priority">
              <Box as={FiFlag} boxSize="11px" />
              <Text as="span" fontSize="11px" fontWeight="600">{mark.label}</Text>
            </Flex>
          )}
        </Flex>
        <Text fontSize="11px" color="fg.placeholder" whiteSpace="nowrap" title={card.number} sx={{ fontVariantNumeric: "tabular-nums" }}>{shortOpc(card.number)}</Text>
      </Flex>
      <Text mt={1} fontSize="13px" fontWeight="500" color="fg.default" lineHeight="1.4" noOfLines={2} title={card.product || ""}>{card.product || "-"}</Text>
      <Text fontSize="12px" color="fg.subtle" noOfLines={1} title={[card.customer, card.sobNumber].filter(Boolean).join(" · ")}>{card.customer || " "}</Text>

      {/* Its status (running: for how long; red when left running past a shift) and its step */}
      <Flex mt={2.5} align="center" justify="space-between" gap={2}>
        {left ? (
          <Tooltip label="Running longer than a shift: it was most likely left running. Open it and Pause or Complete it." hasArrow>
            <Pill tone="red" live testId="floor-left-running">{`Running ${span(card.runningMinutes)}`}</Pill>
          </Tooltip>
        ) : (
          <Pill tone={s.tone} live={running}>{running ? `Running ${span(card.runningMinutes)}` : s.label}</Pill>
        )}
        <Text fontSize="11px" color="fg.subtle" noOfLines={1} textAlign="right" title={card.forSheet ? "On the whole sheet" : "On this product's pieces"}>
          {card.seq ? `Step ${card.seq} · ${card.operation}` : card.operation}
        </Text>
      </Flex>

      {/* What it made of what is planned */}
      {planned > 0 && (
        <Box mt={2.5}>
          <Box h="4px" bg="gray.100" borderRadius="full" overflow="hidden">
            <Box h="100%" w={`${pct}%`} bg={fg(s.tone === "gray" ? "blue" : s.tone)} borderRadius="full" transition="width .3s ease" />
          </Box>
          <Text mt={1} fontSize="11px" color="fg.subtle" sx={{ fontVariantNumeric: "tabular-nums" }}>
            <Text as="span" fontWeight="600" color="fg.default">{formatNumber(gave)}</Text>{` of ${formatNumber(planned)} ${unit} made`}
          </Text>
        </Box>
      )}

      {/* Why it waits, only when it waits */}
      {reason && (
        <Flex mt={2} gap={1.5} align="flex-start" color={problem ? fg("red") : "fg.subtle"}>
          <Box as={problem ? FiAlertCircle : FiInfo} mt="2px" boxSize="12px" flexShrink={0} />
          <Text fontSize="11px" lineHeight="1.4" noOfLines={2} title={reason}>{reason}</Text>
        </Flex>
      )}

      {/* The delivery date, the planner's place, when it starts and who runs it */}
      <Flex mt={2.5} pt={2} borderTop="1px solid" borderColor="gray.100" justify="space-between" align="center" gap={2} color="fg.subtle">
        <Flex align="center" gap={3} minW={0}>
          {card.due && (
            <Tooltip label={card.late ? "Late: its Planned End Date is after this delivery date" : "Its orders' delivery date"} hasArrow>
              <Flex align="center" gap={1} color={card.late ? fg("red") : undefined} fontWeight={card.late ? "600" : "normal"}>
                <Box as={FiCalendar} boxSize="11px" />
                <Text fontSize="11px" whiteSpace="nowrap">{`${card.late ? "Late · " : "Due "}${formatDate(card.due).replace(/ \d{4}$/, "")}`}</Text>
              </Flex>
            </Tooltip>
          )}
          {!running && (
            <Tooltip label={card.from ? `Booked to start ${when(card.from)}` : "Not booked on the machine yet"} hasArrow>
              <Flex align="center" gap={1} minW={0}>
                <Box as={FiClock} boxSize="11px" flexShrink={0} />
                <Text fontSize="11px" whiteSpace="nowrap" noOfLines={1}>{card.from ? when(card.from) : "Not booked"}</Text>
              </Flex>
            </Tooltip>
          )}
          {running && card.runningSince && <Text fontSize="11px" whiteSpace="nowrap">{`Since ${when(card.runningSince)}`}</Text>}
          {card.movedNote && (
            <Tooltip label={`Placed by the planner${card.movedAt ? ` (${when(card.movedAt)})` : ""}: ${card.movedNote}`} hasArrow>
              <Flex align="center" aria-label="Placed by the planner"><Box as={FiMapPin} boxSize="11px" /></Flex>
            </Tooltip>
          )}
        </Flex>
        <Tooltip label={card.operator ? `Operator: ${card.operator}` : "No operator yet"} hasArrow>
          <Flex align="center" justify="center" boxSize="22px" borderRadius="full" fontSize="9px" fontWeight="600" flexShrink={0}
            bg={card.operator ? "brand.50" : "gray.100"} color={card.operator ? "brand.600" : "gray.400"}>
            {card.operator ? initials(card.operator) : <Box as={FiUser} boxSize="11px" />}
          </Flex>
        </Tooltip>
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

/**
 * A machine's column (owner 2026-12-04: clean): a thin bar of its status colour on top; its name and how many cards;
 * its status pill, its type and how many are ready; its cards in the queue's order on a quiet grey ground
 */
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
  const line = (i) => (over && !blocked && drag.target.index === i ? <Box h="3px" bg="brand.500" borderRadius="full" my="-1px" boxShadow="0 0 0 3px rgba(39, 91, 155, 0.2)" data-testid="floor-drop-line" /> : null);
  const ready = cards.filter((c) => c.state === "ready").length;
  const live = m.status === "Production" || m.status === "Problem";
  return (
    <Box flex="0 0 18rem" w="18rem" bg={over && !blocked ? "brand.50" : "gray.100"} borderRadius="xl" display="flex" flexDirection="column" maxH="calc(100vh - 13rem)" minH="10rem" overflow="hidden"
      border="1px solid" borderColor={blocked ? (over ? fg("red") : "gray.200") : over ? "brand.300" : "gray.200"} transition="background .15s ease, border-color .15s ease, opacity .15s ease"
      opacity={blocked ? 0.55 : 1} data-blocked={blocked ? "true" : undefined}
      onDragOver={(e) => { if (drag?.draggingId) { e.preventDefault(); if (!over) drag.over(mid, cards.length); } }} onDrop={(e) => { e.preventDefault(); drag?.drop(m); }}
      data-testid={`floor-col-${m.name}`}>
      <Box h="3px" bg={fg(st.tone)} opacity={st.tone === "gray" ? 0.35 : 1} flexShrink={0} />
      <Box px={3} pt={2.5} pb={2.5} bg="white" borderBottom="1px solid" borderColor="gray.200">
        <Flex justify="space-between" align="center" gap={2}>
          <Text fontSize="14px" fontWeight="600" color="fg.heading" noOfLines={1} title={m.name}>{m.name}</Text>
          <Text fontSize="11px" fontWeight="600" color="fg.subtle" bg="gray.100" px={2} h="20px" lineHeight="20px" borderRadius="full" flexShrink={0} sx={{ fontVariantNumeric: "tabular-nums" }}
            title={`${cards.length} card${cards.length === 1 ? "" : "s"} on it`}>{cards.length}</Text>
        </Flex>
        <Flex mt={1.5} align="center" gap={2} minW={0}>
          <Pill tone={st.tone} live={live} testId="floor-machine-state">{st.label}</Pill>
          <Text fontSize="11px" color="fg.subtle" noOfLines={1} title={m.type || "Machine"}>{m.type || "Machine"}</Text>
          {ready > 0 && <Text ml="auto" fontSize="11px" fontWeight="600" color={fg("blue")} whiteSpace="nowrap" flexShrink={0}>{`${ready} ready`}</Text>}
        </Flex>
      </Box>
      {blocked && (
        <Flex mx={2} mt={2} px={2.5} py={2} bg={bgOf("red")} borderRadius="md" gap={2} align="flex-start" data-testid="floor-col-blocked">
          <Box as={FiSlash} mt="1px" boxSize="13px" color={fg("red")} flexShrink={0} />
          <Text fontSize="12px" fontWeight="500" color={fg("red")} lineHeight="1.35">{`Can't take it: ${blocked}`}</Text>
        </Flex>
      )}
      {/* No "Down: …" or "Running · …" strip (owner 2026-12-03): the header says the machine's state, its card says it runs */}
      <Flex direction="column" gap={2} p={2} overflowY="auto" flex="1" sx={{ scrollbarWidth: "thin" }}>
        {cards.map((c, i) => (
          <Box key={c.opcId} onDragOver={(e) => at(e, i)}>
            {line(i)}
            <Card card={c} onOpen={onOpenCard} drag={drag} />
          </Box>
        ))}
        {line(cards.length)}
        {!cards.length && (
          <Flex direction="column" align="center" justify="center" py={8} gap={1} color="fg.placeholder" border="1px dashed" borderColor="gray.300" borderRadius="lg">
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

/** The card states' legend, each with its count: the same pills as on the cards */
const LEGEND = [["running", "Running"], ["on_hold", "Started or paused"], ["ready", "Ready"], ["waiting", "Waiting"], ["qc", "Waiting for QC"], ["qc_rejected", "QC rejected"]];
export function CardLegend({ counts }) {
  return (
    <Flex gap={2} wrap="wrap" align="center" data-testid="floor-legend">
      {LEGEND.map(([k, label]) => (
        <Pill key={k} tone={CARD_STATES[k].tone} opacity={counts?.[k] ? 1 : 0.6}>
          {label}<Text as="span" ml={1.5} fontWeight="700">{counts?.[k] ?? 0}</Text>
        </Pill>
      ))}
    </Flex>
  );
}
