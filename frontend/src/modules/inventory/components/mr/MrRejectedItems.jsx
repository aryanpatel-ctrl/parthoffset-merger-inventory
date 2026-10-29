import { memo } from "react";
import { Box, Button, ButtonGroup, HStack, Input, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { formatDate, formatNumber, formatQty } from "../../../../shared/doc";
import { rejectedChoiceError } from "../../utils/mrLineDecision";

const CHOICES = [
  { key: "resubmit", label: "Resubmit", colorScheme: "blue" },
  { key: "accept", label: "Accept rejection", colorScheme: "red" },
];

/** One rejected line: its decision buttons (the chosen one clicked again is unselected) and the quantity to resubmit */
const ChoiceCell = memo(function ChoiceCell({ line, value = {}, onChoice }) {
  const lineId = String(line._id);
  const name = line.itemName;
  const choose = (key) => onChoice(lineId, value.action === key ? {} : { action: key, quantity: key === "resubmit" ? String(line.quantity) : undefined });
  const problem = value.action === "resubmit" ? rejectedChoiceError(value) : "";
  return (
    <Box minW="250px">
      <ButtonGroup size="xs" isAttached variant="outline">
        {CHOICES.map((c) => (
          <Button
            key={c.key}
            aria-label={`${c.label} ${name}`}
            aria-pressed={value.action === c.key}
            variant={value.action === c.key ? "solid" : "outline"}
            colorScheme={value.action === c.key ? c.colorScheme : "gray"}
            onClick={() => choose(c.key)}
          >
            {c.label}
          </Button>
        ))}
      </ButtonGroup>
      {value.action === "resubmit" && (
        <HStack spacing={2} mt={1}>
          <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">Quantity</Text>
          <Input
            size="xs"
            type="number"
            w="90px"
            min={0}
            step="any"
            aria-label={`Quantity ${name}`}
            isInvalid={!!problem}
            value={value.quantity ?? ""}
            onChange={(e) => onChoice(lineId, { ...value, quantity: e.target.value })}
          />
          <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">{line.unit}</Text>
        </HStack>
      )}
      {problem && <Text fontSize="xs" color="indicator.red.fg" role="alert">{problem}</Text>}
    </Box>
  );
});

// A line's rejection history (rejectionLog); lines decided before the log existed: from the review fields
const trailOf = (line) => {
  if ((line.rejectionLog || []).length) return line.rejectionLog;
  const r = line.review || {};
  if (r.decision === "rejected") return [{ event: "rejected", at: r.at, reason: r.reason }];
  if (r.decision === "pending") return [{ event: "rejected", reason: r.previousReason }, { event: "resubmitted", at: r.resubmittedAt, quantityTo: line.quantity }];
  return [];
};

/** Where a rejected line stands now (one word for the Status column) */
const statusOf = (line) => {
  const r = line.review || {};
  const resubmitted = trailOf(line).some((e) => e.event === "resubmitted");
  if (r.decision === "rejected" && r.rejectionAccepted) return { text: "Rejection accepted", color: "fg.muted" };
  if (r.decision === "rejected") return { text: resubmitted ? "Rejected again: your choice" : "Waiting for your choice", color: "indicator.red.fg" };
  if (r.decision === "pending") return { text: "Resubmitted · waiting for approver", color: "indicator.orange.fg" };
  if (r.decision === "hold") return { text: "On hold after resubmit", color: "indicator.orange.fg" };
  if (r.decision === "approved") return { text: "Approved after resubmit", color: "indicator.green.fg" };
  return { text: "—", color: "fg.subtle" };
};

/** "Rejected 23 Oct (colour dropped) → Resubmitted 1 → 0.5 Kg, 23 Oct → Approved 23 Oct" */
const EVENT = { rejected: "Rejected", resubmitted: "Resubmitted", accepted: "Rejection accepted", approved: "Approved", hold: "On hold", sent_back: "Sent back by buyer" };
const historyOf = (line) => trailOf(line).map((e) => {
  const when = e.at ? ` ${formatDate(e.at)}` : "";
  const who = e.by?.name ? ` by ${e.by.name}` : "";
  if (e.event === "resubmitted") {
    const qty = e.quantityFrom !== undefined && e.quantityFrom !== null && e.quantityTo !== e.quantityFrom
      ? ` ${formatNumber(e.quantityFrom)} → ${formatNumber(e.quantityTo)} ${line.unit || ""}`.trimEnd() : e.quantityTo !== undefined ? ` ${formatNumber(e.quantityTo)} ${line.unit || ""}`.trimEnd() : "";
    return `Resubmitted${qty}${when}${who}`;
  }
  const extra = e.reason ? ` (${e.reason})` : e.approvedQty !== undefined && e.approvedQty !== null ? ` ${formatNumber(e.approvedQty)} ${line.unit || ""}`.trimEnd() : "";
  return `${EVENT[e.event] || e.event}${when}${who}${extra}`;
});

/**
 * The MR page's third step "Rejected items" (SAP item-wise release; user decision 2026-10-23): every item the approver
 * rejected, kept for traceability with where it stands and its history. In edit mode the items still waiting for the
 * requester get Resubmit (with its quantity, back to Inventory › Review) or Accept rejection (dropped, never bought).
 * @param {Array} lines - the lines that were ever rejected
 * @param {boolean} editing - show the choices (on the lines still waiting for the requester)
 * @param {Object} choices - { [lineId]: { action: "resubmit" | "accept", quantity } }
 * @param {Function} onChoice - (lineId, value) => void (stable)
 */
export default function MrRejectedItems({ lines = [], editing = false, choices = {}, onChoice }) {
  const open = (line) => line.review?.decision === "rejected" && !line.review?.rejectionAccepted;
  const showChoice = editing && lines.some(open);
  return (
    <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
      <Table size="sm" aria-label="Rejected items">
        <Thead bg="gray.50">
          <Tr>
            <Th fontSize="xs" py={2}>#</Th>
            <Th fontSize="xs" py={2}>Item</Th>
            <Th fontSize="xs" py={2} isNumeric>Qty</Th>
            <Th fontSize="xs" py={2}>Status</Th>
            <Th fontSize="xs" py={2}>History</Th>
            {showChoice && <Th fontSize="xs" py={2}>Your choice</Th>}
          </Tr>
        </Thead>
        <Tbody>
          {lines.map((line, i) => {
            const st = statusOf(line);
            return (
              <Tr key={line._id}>
                <Td fontSize="sm" py={2}>{i + 1}</Td>
                <Td fontSize="sm" py={2} fontWeight="medium">{line.itemName}</Td>
                <Td fontSize="sm" py={2} isNumeric whiteSpace="nowrap">{formatQty(line.quantity, line.unit) || formatNumber(line.quantity)}</Td>
                <Td fontSize="sm" py={2} color={st.color} fontWeight="medium" whiteSpace="nowrap">{st.text}</Td>
                <Td fontSize="xs" py={2} color="fg.muted">
                  {historyOf(line).map((h, k) => <Text key={k}>{k > 0 ? "→ " : ""}{h}</Text>)}
                </Td>
                {showChoice && (
                  <Td py={2}>
                    {open(line) ? <ChoiceCell line={line} value={choices[String(line._id)]} onChoice={onChoice} /> : null}
                  </Td>
                )}
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </Box>
  );
}
