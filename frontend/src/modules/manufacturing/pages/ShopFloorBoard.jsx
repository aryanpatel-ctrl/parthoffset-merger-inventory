import { keyframes } from "@emotion/react";
import { Badge, Box, Flex, Text } from "@chakra-ui/react";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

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
      as="button" type="button" w="100%" textAlign="left" onClick={() => onOpen(op)}
      bg={`${tone}.50`} border="1px solid" borderColor={`${tone}.200`} borderLeft="4px solid" borderLeftColor={`${tone}.400`}
      borderRadius="md" p={2.5} boxShadow="xs" transition="box-shadow .15s, transform .15s"
      _hover={{ boxShadow: "md", transform: "translateY(-1px)" }} _focusVisible={{ outline: "2px solid", outlineColor: `${tone}.400` }}
      data-testid={`board-card-${op.number}`} data-state={op.state}
    >
      <Text fontSize="xs" fontWeight="600" color="fg.heading" lineHeight="short" noOfLines={2} title={title} wordBreak="normal" overflowWrap="anywhere">{title}</Text>
      {sub && <Text fontSize="10px" color="fg.subtle" lineHeight="short" noOfLines={1} title={sub}>{sub}</Text>}
      <Flex mt={1.5} gap={1} wrap="wrap" align="center">
        <Badge colorScheme={tone} variant="solid" fontSize="10px" textTransform="none" display="inline-flex" alignItems="center" gap={1}>
          {running && (
            <Box as="span" position="relative" w="6px" h="6px">
              <Box as="span" position="absolute" inset={0} borderRadius="full" bg="white" />
              <Box as="span" position="absolute" inset={0} borderRadius="full" bg="white" animation={`${pulse} 1.4s ease-out infinite`} />
            </Box>
          )}
          {s.label}
        </Badge>
        {op.outside && <Badge colorScheme="purple" variant="outline" fontSize="10px" textTransform="none">Outside</Badge>}
        {op.checkRequired && !["qc", "qc_rejected", "done"].includes(op.state) && <Badge variant="outline" fontSize="10px" textTransform="none">QC after</Badge>}
        <Text ml="auto" fontSize="10px" color="fg.subtle" whiteSpace="nowrap" title={op.number}>{op.number.replace(/^OPC-\d{4}-\d{2}-/, "OPC-")}</Text>
      </Flex>
      <Box mt={1.5} fontSize="11px" color="fg.muted" lineHeight="short">
        <Text noOfLines={1} title={op.outside ? "At a job worker" : op.machineName || ""}>{op.outside ? "At a job worker" : op.machineName || "No machine chosen"}</Text>
        <Text noOfLines={1}>{op.operatorName ? `Operator ${op.operatorName}` : "No operator set"}</Text>
      </Box>
      <Box mt={1.5}>
        <Text fontSize="11px" mb="3px" color="fg.subtle" noOfLines={1} title={`Gave ${formatNumber(gave)} of ${formatNumber(planned)} ${op.unitOut ?? ""}`}>
          {"Gave "}<Text as="span" color="fg.heading" fontWeight="600">{`${formatNumber(gave)} / ${formatNumber(planned)}`}</Text>{` ${op.unitOut ?? ""}`}
        </Text>
        <Box h="4px" bg="white" borderRadius="full" overflow="hidden">
          <Box h="100%" w={`${pct}%`} bg={`${tone}.400`} borderRadius="full" />
        </Box>
      </Box>
      {op.reason && (
        <Text mt={1.5} fontSize="11px" lineHeight="short" color={warn ? "orange.700" : "fg.muted"} noOfLines={4} title={op.reason}>{op.reason}</Text>
      )}
      {op.plannedStart && op.state !== "done" && (
        <Text mt={1} fontSize="10px" color="fg.subtle">{`Planned ${formatDate(op.plannedStart)}${String(op.plannedStart).length > 10 ? ` ${String(op.plannedStart).slice(11, 16)}` : ""}`}</Text>
      )}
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
            <Box key={c.name} flex="1 1 0" minW="10rem" maxW="16rem" bg="bg.subtle" border="1px solid" borderColor="border.default" borderRadius="lg" overflow="hidden" data-testid={`board-col-${c.name}`}>
              <Box px={2.5} py={2} borderTop="3px solid" borderTopColor={`${color}.400`} bg="white" borderBottom="1px solid" borderBottomColor="border.default">
                <Flex align="center" justify="space-between" gap={2}>
                  <Text fontSize="sm" fontWeight="700" color="fg.heading" noOfLines={1} title={c.name}>
                    <Text as="span" color="fg.subtle" fontWeight="600">{`${i + 1} · `}</Text>{c.name}
                  </Text>
                  {i < columns.length - 1 && <Text color="fg.subtle" fontSize="sm" aria-hidden>→</Text>}
                </Flex>
                <Text fontSize="11px" color={done === c.ops.length ? "green.600" : "fg.subtle"} fontWeight={done === c.ops.length ? "600" : "normal"}>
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
