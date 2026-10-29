import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { formatDate, formatNumber, formatQty } from "../../../../shared/doc";
import { mrItemsAsAsked } from "../../utils/materialRequisition";
import { isCutAtDecision } from "./reviewFigures";

// The quantity the decision was taken on (saved with it), else the line as asked (substitutes folded back)
const askedOf = (line) => {
  const asked = line.review?.askedQty;
  return asked !== undefined && asked !== null ? Number(asked) : Number(line.quantity) || 0;
};

// One word per item decision (Review's own data only: no RFQ / PO progress; user decision 2026-10-23)
const decisionOf = (line) => {
  const r = line.review || {};
  if (r.decision === "approved") {
    const less = isCutAtDecision({ ...line, quantity: askedOf(line) });
    return { text: less ? "Approved for less" : "Approved", color: "indicator.green.fg" };
  }
  if (r.decision === "hold") return { text: "On hold", color: "indicator.orange.fg" };
  if (r.decision === "rejected") return r.rejectionAccepted
    ? { text: "Rejected · dropped by requester", color: "fg.muted" }
    : { text: "Rejected", color: "indicator.red.fg" };
  if (r.decision === "pending") return { text: r.sentBack ? "Sent back by buyer" : "Resubmitted · waiting", color: "indicator.orange.fg" };
  return { text: "Waiting for review", color: "fg.muted" };
};

const approvedQtyOf = (line) => {
  const r = line.review || {};
  if (r.decision !== "approved") return "—";
  const qty = r.approvedQty !== undefined && r.approvedQty !== null ? r.approvedQty : askedOf(line);
  return formatQty(qty, line.unit) || formatNumber(qty);
};

// Sent for RFQ from Review step 3 (approved items only)
const sentOf = (line) => {
  if (line.review?.decision !== "approved") return "—";
  if (line.rfqSentAt) return `Sent · ${formatDate(line.rfqSentAt)}`;
  return line.rfqSendPending ? "Not sent" : "Sent";
};

/**
 * The items of one MR under its row on the Review list (opened with ">"): what was asked, the decision on each item
 * and whether it was sent for RFQ. Columns: No · Item · Asked · Approved · Decision · Reason · Decided by · when · Sent for RFQ.
 * The items as asked and decided: a substitute accepted later on the buying side is folded back on its line (as the
 * MR list counts them); the decision's figures are the ones saved with it (point-in-time rule, 2026-10-24).
 * @param {Object} mr - list row (items with review, review.by populated)
 */
export default function ReviewItemsTable({ mr }) {
  const items = mrItemsAsAsked(mr?.items || []);
  if (!items.length) return <Text fontSize="sm" color="fg.muted">No items.</Text>;
  return (
    <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md" bg="white">
      <Table size="sm" aria-label={`Items of ${mr.requisitionNo || "the MR"}`}>
        <Thead bg="gray.50">
          <Tr>
            {["No", "Item", "Asked", "Approved", "Decision", "Reason", "Decided by · when", "Sent for RFQ"].map((h) => (
              <Th key={h} fontSize="xs" py={2} textTransform="none" isNumeric={h === "Asked" || h === "Approved"}>{h}</Th>
            ))}
          </Tr>
        </Thead>
        <Tbody>
          {items.map((line, i) => {
            const d = decisionOf(line);
            const r = line.review || {};
            const reason = r.reason || r.previousReason || "";
            const by = typeof r.by === "object" ? r.by?.name : "";
            return (
              <Tr key={line._id || i}>
                <Td fontSize="sm" py={2}>{i + 1}</Td>
                <Td fontSize="sm" py={2} fontWeight="medium">{line.itemName}</Td>
                <Td fontSize="sm" py={2} isNumeric whiteSpace="nowrap">{formatQty(askedOf(line), line.unit) || formatNumber(askedOf(line))}</Td>
                <Td fontSize="sm" py={2} isNumeric whiteSpace="nowrap">{approvedQtyOf(line)}</Td>
                <Td fontSize="sm" py={2} color={d.color} fontWeight="medium" whiteSpace="nowrap">{d.text}</Td>
                <Td fontSize="sm" py={2} color="fg.muted" maxW="260px" whiteSpace="normal">{reason || "—"}</Td>
                <Td fontSize="sm" py={2} whiteSpace="nowrap">{r.at ? `${by || "—"} · ${formatDate(r.at)}` : "—"}</Td>
                <Td fontSize="sm" py={2} whiteSpace="nowrap">{sentOf(line)}</Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </Box>
  );
}
