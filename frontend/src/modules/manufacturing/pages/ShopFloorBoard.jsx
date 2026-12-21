import { keyframes } from "@emotion/react";
import { Badge, Box, Flex, Text } from "@chakra-ui/react";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

// The QC and transfer states shown on a card (the rest, as Not Required or Fully Transferred, stay off it), and their colour
const NEEDS_QC = { Pending: "purple", "Partially Approved": "purple", "On Hold": "orange", "Rework Required": "orange", Rejected: "red" };
const NEEDS_TRANSFER = { "Available for Transfer": "teal", "Partially Transferred": "teal", "In Transit": "blue" };

/**
 * A job's operations as a board (owner 2026-12-02: "process wise, in the sequence"): one column per process in the order
 * the job runs them (Cutting → Printing → … → Packing), each with its operation cards: the sheet's (one a pass: front,
 * back) or one a product, the products in the same order in every column. A card's colour is its state (grey waiting,
 * blue ready, orange in process, purple quality check, red rejected, green done) and it shows the sheet or its product,
 * its number, machine (or job worker) and operator, what it gave of what is planned, why it waits or what to do next, and
 * when it is planned; a running one pulses; it opens the operation card's page.
 *
 *   <ShopFloorBoard lane={job.lane} products={job.products} onOpen={(op) => …} />
 */
const STATES = {
  waiting: { label: "Waiting", color: "gray" },
  ready: { label: "Ready", color: "blue" },
  started: { label: "Started", color: "orange" },
  running: { label: "Running", color: "orange" },
  on_hold: { label: "Paused", color: "orange" },
  qc: { label: "Waiting for QC", color: "purple" },
  qc_rejected: { label: "QC rejected", color: "red" },
  done: { label: "Done", color: "green" },
};
const LEGEND = [["Waiting", "gray"], ["Ready", "blue"], ["In process", "orange"], ["Quality check", "purple"], ["Rejected", "red"], ["Done", "green"]];
const pulse = keyframes`0% { transform: scale(1); opacity: 1 } 70% { transform: scale(2.2); opacity: 0 } 100% { opacity: 0 }`;
// Ids come as 24 hex or as uuids: compared without dashes, by their first 24 characters
const key24 = (v) => String(v ?? "").replace(/-/g, "").slice(0, 24);
// "Printing (front)" → the process "Printing" and its pass "front"
const processOf = (label) => String(label ?? "").replace(/\s*\((front|back)\)\s*$/i, "");
const passOf = (label) => String(label ?? "").match(/\((front|back)\)\s*$/i)?.[1] ?? null;

/** The column's colour from its cards: rejected, QC, in process, ready, all done, else waiting */
const columnColor = (ops) => {
  const has = (...s) => ops.some((o) => s.includes(o.state));
  if (ops.length && ops.every((o) => o.state === "done")) return "green";
  if (has("qc_rejected")) return "red";
  if (has("qc")) return "purple";
  if (has("running", "started", "on_hold")) return "orange";
  if (has("ready")) return "blue";
  return "gray";
};

const shortOpc = (n) => String(n ?? "").replace(/^OPC-\d{4}-\d{2}-/, "OPC-");
const initials = (name) => String(name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/** A card as the Plant Floor's (owner 2026-12-02: one clean look): white, its state a thin bar on its left */
function OpCard({ op, title, sub, onOpen }) {
  const s = STATES[op.state] ?? { label: op.state, color: "gray" };
  const tone = s.color;
  const planned = Number(op.plannedOut) || 0;
  const gave = Number(op.given ?? op.good) || 0;
  const pct = planned > 0 ? Math.min(100, Math.round((gave / planned) * 100)) : 0;
  const running = op.state === "running";
  const warn = ["waiting", "on_hold", "qc_rejected"].includes(op.state);
  return (
    <Box
      role="button" tabIndex={0} w="100%" textAlign="left" onClick={() => onOpen(op)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(op); }}
      position="relative" bg="white" border="1px solid" borderColor="gray.200" borderRadius="lg" pl={3.5} pr={3} pt={2.5} pb={2}
      boxShadow="0 1px 2px rgba(15, 23, 42, 0.06)" overflow="hidden" cursor="pointer"
      transition="box-shadow .15s ease, transform .15s ease, border-color .15s ease"
      _hover={{ boxShadow: "0 6px 16px rgba(15, 23, 42, 0.10)", transform: "translateY(-1px)", borderColor: "gray.300" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "blue.400", outlineOffset: "1px" }}
      data-testid={`board-card-${op.number}`} data-state={op.state}
    >
      <Box position="absolute" left={0} top={0} bottom={0} w="3px" bg={`${tone}.400`} />
      <Text fontSize="13px" fontWeight="600" color="fg.heading" lineHeight="1.35" noOfLines={2} title={title}>{title}</Text>
      {sub && <Text fontSize="11px" color="gray.500" noOfLines={1} title={sub}>{sub}</Text>}
      <Flex mt={2} align="center" gap={2} wrap="wrap">
        <Flex as="span" align="center" gap={1.5} px={2} py="2px" borderRadius="full" bg={`${tone}.50`}>
          <Box as="span" position="relative" display="inline-block" w="6px" h="6px" flexShrink={0}>
            <Box as="span" position="absolute" inset={0} borderRadius="full" bg={`${tone}.500`} />
            {running && <Box as="span" position="absolute" inset={0} borderRadius="full" bg={`${tone}.500`} animation={`${pulse} 1.4s ease-out infinite`} />}
          </Box>
          <Text as="span" fontSize="11px" fontWeight="600" color={`${tone}.700`}>{s.label}</Text>
        </Flex>
        {op.outside && <Text as="span" fontSize="11px" color="purple.700" bg="purple.50" px={2} py="2px" borderRadius="full">Outside</Text>}
        {op.checkRequired && !["qc", "qc_rejected", "done"].includes(op.state) && <Text as="span" fontSize="11px" color="gray.600" bg="gray.100" px={2} py="2px" borderRadius="full">QC after</Text>}
        {/* The final flow (owner 2026-12-14): QC and transfer said only when someone has to act on them */}
        {NEEDS_QC[op.statuses?.qc] && <Text as="span" fontSize="11px" color={`${NEEDS_QC[op.statuses.qc]}.700`} bg={`${NEEDS_QC[op.statuses.qc]}.50`} px={2} py="2px" borderRadius="full" data-testid={`board-qc-${op.number}`}>{`QC ${op.statuses.qc}`}</Text>}
        {NEEDS_TRANSFER[op.statuses?.transfer] && <Text as="span" fontSize="11px" color={`${NEEDS_TRANSFER[op.statuses.transfer]}.700`} bg={`${NEEDS_TRANSFER[op.statuses.transfer]}.50`} px={2} py="2px" borderRadius="full" data-testid={`board-transfer-${op.number}`}>{op.statuses.transfer}</Text>}
        <Text ml="auto" fontSize="10px" color="gray.500" whiteSpace="nowrap" title={op.number}>{shortOpc(op.number)}</Text>
      </Flex>
      <Box mt={2.5}>
        <Flex justify="space-between" align="baseline" mb="4px" gap={1}>
          <Text fontSize="10px" color="gray.500" textTransform="uppercase" letterSpacing="0.04em">Gave</Text>
          <Text fontSize="11px" color="gray.600" whiteSpace="nowrap" noOfLines={1} sx={{ fontVariantNumeric: "tabular-nums" }}>
            <Text as="span" fontWeight="700" color="fg.heading">{formatNumber(gave)}</Text>{` / ${formatNumber(planned)} ${String(op.unitOut ?? "").toLowerCase()}`}
          </Text>
        </Flex>
        <Box h="4px" bg="gray.100" borderRadius="full" overflow="hidden"><Box h="100%" w={`${pct}%`} bg={`${tone}.400`} borderRadius="full" transition="width .3s ease" /></Box>
      </Box>
      {op.reason && (
        <Text mt={2} fontSize="11px" lineHeight="1.4" color={warn ? "orange.700" : "gray.600"} noOfLines={3} title={op.reason}>{op.reason}</Text>
      )}
      <Flex mt={2.5} pt={2} borderTop="1px solid" borderColor="gray.100" justify="space-between" align="center" gap={2} fontSize="11px" color="gray.500">
        <Text noOfLines={1} title={op.outside ? "At a job worker" : op.machineName || ""}>{op.outside ? "At a job worker" : op.machineName || "No machine chosen"}</Text>
        <Flex align="center" gap={2} flexShrink={0}>
          {op.plannedStart && op.state !== "done" && <Text whiteSpace="nowrap">{formatDate(op.plannedStart).replace(/ \d{4}$/, "")}</Text>}
          <Flex align="center" justify="center" boxSize="20px" borderRadius="full" fontSize="9px" fontWeight="700" title={op.operatorName ? `Operator: ${op.operatorName}` : "No operator yet"}
            bg={op.operatorName ? "blue.100" : "gray.100"} color={op.operatorName ? "blue.700" : "gray.400"}>
            {op.operatorName ? initials(op.operatorName) : "–"}
          </Flex>
        </Flex>
      </Flex>
    </Box>
  );
}

export default function ShopFloorBoard({ lane, products, onOpen }) {
  const ops = [...(lane ?? [])].filter((o) => o.state !== "cancelled").sort((a, b) => a.seq - b.seq);
  const cancelled = (lane ?? []).length - ops.length;
  const productIndex = (sobId) => {
    const i = (products ?? []).findIndex((p) => key24(p.sobId) === key24(sobId));
    return i < 0 ? 999 : i;
  };
  const productOf = (sobId) => (products ?? []).find((x) => key24(x.sobId) === key24(sobId)) ?? null;
  // One column per process, in the order the job first runs it
  const columns = [];
  for (const op of ops) {
    const name = processOf(op.label);
    let col = columns.find((c) => c.name === name);
    if (!col) { col = { name, ops: [] }; columns.push(col); }
    col.ops.push(op);
  }
  // The sheet's cards first (its passes in order), then each product's in the job's product order
  for (const c of columns) c.ops.sort((a, b) => (a.sobId ? 1 : 0) - (b.sobId ? 1 : 0) || productIndex(a.sobId) - productIndex(b.sobId) || a.seq - b.seq);
  const titleOf = (op) => (op.sobId ? productOf(op.sobId)?.productName ?? "A product" : passOf(op.label) ? `The sheet · ${passOf(op.label)}` : "The sheet");
  const subOf = (op) => (op.sobId ? productOf(op.sobId)?.sobNumber ?? null : null);

  return (
    <Box data-testid="shop-floor-board">
      <Flex gap={3} wrap="wrap" mb={3} align="center" data-testid="board-legend">
        {LEGEND.map(([label, color]) => (
          <Flex key={label} align="center" gap={1.5}>
            <Box w="10px" h="10px" borderRadius="3px" bg={`${color}.400`} />
            <Text fontSize="xs" color="fg.muted">{label}</Text>
          </Flex>
        ))}
      </Flex>
      <Flex gap={2.5} overflowX="auto" pb={2} align="flex-start">
        {columns.map((c, i) => {
          const done = c.ops.filter((o) => o.state === "done").length;
          const color = columnColor(c.ops);
          return (
            <Box key={c.name} flex="1 1 0" minW="10.5rem" maxW="17rem" bg="#F1F3F6" borderRadius="xl" overflow="hidden" data-testid={`board-col-${c.name}`}>
              <Box px={3} pt={2.5} pb={1.5}>
                <Flex align="center" justify="space-between" gap={2}>
                  <Flex align="center" gap={2} minW={0}>
                    <Box w="8px" h="8px" borderRadius="full" bg={`${color}.${color === "gray" ? 400 : 500}`} flexShrink={0} />
                    <Text fontSize="sm" fontWeight="700" color="fg.heading" noOfLines={1} title={c.name}>
                      <Text as="span" color="gray.500" fontWeight="600">{`${i + 1} · `}</Text>{c.name}
                    </Text>
                  </Flex>
                  {i < columns.length - 1 && <Text color="fg.subtle" fontSize="sm" aria-hidden>→</Text>}
                </Flex>
                <Text pl="16px" fontSize="11px" color={done === c.ops.length ? "green.600" : "gray.500"} fontWeight={done === c.ops.length ? "600" : "normal"}>
                  {`${done} of ${c.ops.length} done`}
                </Text>
              </Box>
              <Flex direction="column" gap={2} p={2}>
                {c.ops.map((op) => <OpCard key={op.id ?? op._id} op={op} title={titleOf(op)} sub={subOf(op)} onOpen={onOpen} />)}
              </Flex>
            </Box>
          );
        })}
      </Flex>
      {cancelled > 0 && <Text mt={1} fontSize="xs" color="fg.subtle">{`${cancelled} cancelled operation${cancelled === 1 ? "" : "s"} not shown (see the List)`}</Text>}
    </Box>
  );
}
