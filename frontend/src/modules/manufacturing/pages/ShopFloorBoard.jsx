import { keyframes } from "@emotion/react";
import { Badge, Box, Flex, Text, Tooltip } from "@chakra-ui/react";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

/**
 * A job's operations as a board (owner 2026-12-02: "like a kanban, each state its colour"): one column per state, each
 * operation a card in the job's step order. A card shows its step, operation and number, the sheet or its product, its
 * machine (or job worker) and operator, what it gave of what is planned, why it waits or what to do next, and when it is
 * planned; it opens the operation card's page.
 *
 *   <ShopFloorBoard lane={job.lane} products={job.products} onOpen={(op) => …} />
 */
const COLUMNS = [
  { key: "waiting", label: "Waiting", color: "gray", hint: "Can't start yet", states: ["waiting"] },
  { key: "ready", label: "Ready", color: "blue", hint: "Can start now", states: ["ready"] },
  { key: "in_process", label: "In process", color: "orange", hint: "Started, running or paused", states: ["started", "running", "on_hold"] },
  { key: "qc", label: "Quality check", color: "purple", hint: "Its in-process check", states: ["qc", "qc_rejected"] },
  { key: "done", label: "Completed", color: "green", hint: "Finished", states: ["done"] },
];
const STATE_WORDS = { waiting: "Waiting", ready: "Ready", started: "Started", running: "Running", on_hold: "Paused", qc: "Waiting for QC", qc_rejected: "QC rejected", done: "Done" };
const pulse = keyframes`0% { transform: scale(1); opacity: 1 } 70% { transform: scale(2.2); opacity: 0 } 100% { opacity: 0 }`;
// Ids come as 24 hex or as uuids: compared without dashes, by their first 24 characters
const key24 = (v) => String(v ?? "").replace(/-/g, "").slice(0, 24);

const productOf = (op, products) => {
  if (!op.sobId) return "The sheet";
  const p = (products ?? []).find((x) => key24(x.sobId) === key24(op.sobId));
  return p ? `${p.productName} (${p.sobNumber})` : "A product";
};

function OpCard({ op, color, products, onOpen }) {
  const planned = Number(op.plannedOut) || 0;
  const gave = Number(op.given ?? op.good) || 0;
  const pct = planned > 0 ? Math.min(100, Math.round((gave / planned) * 100)) : 0;
  const rejected = op.state === "qc_rejected";
  const tone = rejected ? "red" : color;
  const running = op.state === "running";
  const paused = op.state === "on_hold";
  return (
    <Box
      as="button" type="button" w="100%" textAlign="left" onClick={() => onOpen(op)}
      bg="white" border="1px solid" borderColor="border.default" borderTop="3px solid" borderTopColor={`${tone}.400`}
      borderRadius="md" p={3} boxShadow="sm" transition="box-shadow .15s, transform .15s"
      _hover={{ boxShadow: "md", transform: "translateY(-1px)" }} _focusVisible={{ outline: "2px solid", outlineColor: `${tone}.400` }}
      data-testid={`board-card-${op.number}`} data-state={op.state}
    >
      <Text fontSize="sm" fontWeight="600" color="fg.heading" lineHeight="short" noOfLines={2} title={op.label}>
        <Text as="span" color="fg.subtle" fontWeight="500">{`${op.seq} · `}</Text>{op.label}
      </Text>
      <Text mt="2px" fontSize="xs" color="fg.muted" lineHeight="short" noOfLines={2} title={productOf(op, products)}>{productOf(op, products)}</Text>

      <Flex mt={2} gap={1} wrap="wrap" align="center">
        <Badge colorScheme={tone} variant="subtle" fontSize="10px" textTransform="none" display="inline-flex" alignItems="center" gap={1}>
          {running && (
            <Box as="span" position="relative" w="6px" h="6px">
              <Box as="span" position="absolute" inset={0} borderRadius="full" bg={`${tone}.500`} />
              <Box as="span" position="absolute" inset={0} borderRadius="full" bg={`${tone}.500`} animation={`${pulse} 1.4s ease-out infinite`} />
            </Box>
          )}
          {STATE_WORDS[op.state] ?? op.state}
        </Badge>
        {op.outside && <Badge colorScheme="purple" variant="outline" fontSize="10px" textTransform="none">Outside</Badge>}
        {op.checkRequired && op.state !== "qc" && op.state !== "qc_rejected" && <Badge variant="outline" fontSize="10px" textTransform="none">QC after</Badge>}
        <Text ml="auto" fontSize="10px" color="fg.subtle" whiteSpace="nowrap">{op.number}</Text>
      </Flex>

      <Box mt={2} fontSize="xs" color="fg.muted">
        <Text noOfLines={1} title={op.outside ? "At a job worker" : op.machineName || "No machine yet"}>
          <Text as="span" color="fg.subtle">Machine </Text>{op.outside ? "At a job worker" : op.machineName || "Not chosen"}
        </Text>
        <Text noOfLines={1}><Text as="span" color="fg.subtle">Operator </Text>{op.operatorName || "Not set"}</Text>
      </Box>

      <Box mt={2}>
        <Flex justify="space-between" fontSize="xs" mb={1} gap={1}>
          <Text color="fg.subtle">Gave</Text>
          <Text color="fg.heading" fontWeight="600" textAlign="right">{`${formatNumber(gave)} / ${formatNumber(planned)} ${op.unitOut ?? ""}`.trim()}</Text>
        </Flex>
        <Box h="5px" bg="bg.subtle" borderRadius="full" overflow="hidden">
          <Box h="100%" w={`${pct}%`} bg={`${tone}.400`} borderRadius="full" />
        </Box>
      </Box>

      {op.reason && (
        <Text mt={2} fontSize="xs" color={op.state === "waiting" || rejected || paused ? `${tone === "gray" ? "orange" : tone}.600` : "fg.muted"} noOfLines={4} title={op.reason}>
          {op.reason}
        </Text>
      )}
      {op.plannedStart && op.state !== "done" && (
        <Text mt={2} fontSize="10px" color="fg.subtle">{`Planned ${formatDate(op.plannedStart)}${String(op.plannedStart).length > 10 ? ` ${String(op.plannedStart).slice(11, 16)}` : ""}`}</Text>
      )}
    </Box>
  );
}

export default function ShopFloorBoard({ lane, products, onOpen }) {
  const ops = [...(lane ?? [])].filter((o) => o.state !== "cancelled").sort((a, b) => a.seq - b.seq);
  const cancelled = (lane ?? []).filter((o) => o.state === "cancelled").length;
  return (
    <Box data-testid="shop-floor-board">
      <Flex gap={3} overflowX="auto" pb={2} align="flex-start">
        {COLUMNS.map((c) => {
          const mine = ops.filter((o) => c.states.includes(o.state));
          return (
            <Box key={c.key} flex="1 1 0" minW="10.5rem" bg={`${c.color}.50`} borderRadius="lg" p={2} data-testid={`board-col-${c.key}`}>
              <Flex align="center" justify="space-between" px={1} pb={2}>
                <Tooltip label={c.hint} hasArrow placement="top">
                  <Flex align="center" gap={2}>
                    <Box w="8px" h="8px" borderRadius="full" bg={`${c.color}.400`} />
                    <Text fontSize="xs" fontWeight="700" textTransform="uppercase" letterSpacing="wide" color="fg.heading">{c.label}</Text>
                  </Flex>
                </Tooltip>
                <Badge colorScheme={c.color} variant="solid" borderRadius="full" fontSize="10px" px={2}>{mine.length}</Badge>
              </Flex>
              <Flex direction="column" gap={2}>
                {mine.map((op) => <OpCard key={op.id ?? op._id} op={op} color={c.color} products={products} onOpen={onOpen} />)}
                {!mine.length && <Text fontSize="xs" color="fg.subtle" textAlign="center" py={4}>None</Text>}
              </Flex>
            </Box>
          );
        })}
      </Flex>
      {cancelled > 0 && <Text mt={1} fontSize="xs" color="fg.subtle">{`${cancelled} cancelled operation${cancelled === 1 ? "" : "s"} not shown (see the List)`}</Text>}
    </Box>
  );
}
