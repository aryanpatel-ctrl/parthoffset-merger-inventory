/**
 * Open awards of an awarded RFQ (#16 / #22): quantity released from a cancelled or short-closed PO (e.g. the part
 * a debit note closed), or an award whose quotation expired before Create PO. For each, the buyer sees the other
 * suppliers' quotations that can take it (cheapest first) and either re-awards it or releases it to a new RFQ.
 */
import { useEffect, useState } from "react";
import { Alert, AlertIcon, Badge, Box, Button, Flex, HStack, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { vendorRFQService } from "../../../api/services/inventoryModule.service";
import { getErrorMessage } from "../../../api/query";
import { formatMoney, isQuoteExpired, partyNameOf, validUntilText } from "../utils/quoteCompare.js";
import { formatNumber } from "../../../shared/doc/format.js";
import ReasonDialog from "./ReasonDialog";

const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : "");
/** A released award's PO that was closed short (not cancelled): its quantity will not come from that supplier */
const closedShortPo = (po) => !!po && typeof po === "object" && !!po.poStatus && po.poStatus !== "cancelled";
const qtyOf = (rfq, a, withName) => `${formatNumber(a.quantity)} ${rfq?.items?.[a.rfqItemIndex]?.unit || ""}${withName ? ` ${rfq?.items?.[a.rfqItemIndex]?.itemName || ""}` : ""}`.replace(/\s+/g, " ").trim();
const qtysOf = (rfq, awards) => awards.map((a) => qtyOf(rfq, a, (rfq?.items || []).length > 1)).join(" + ");

/** Open awards grouped by where they come from: a PO (released / replaced) or a quotation that was never ordered */
const groupsOf = (rfq) => {
  const groups = new Map();
  (rfq?.awards || []).forEach((a) => {
    if (a.purchaseOrder) return;
    const po = a.releasedFrom || a.replacesPurchaseOrder;
    const key = po ? `po:${idOf(po)}` : `quote:${idOf(a.quote)}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        source: po ? { purchaseOrderId: idOf(po) } : { fromQuoteId: idOf(a.quote) },
        title: po
          ? closedShortPo(a.releasedFrom)
            ? `${po.poNumber || "The purchase order"} was closed short`
            : `${a.releasedFrom ? "Released from" : "Re-awarded after"} ${po.poNumber || "a purchase order"}${a.releasedFrom && po.poStatus === "cancelled" ? " (cancelled)" : ""}`
          : `${a.quote?.quoteNumber || "Quotation"} (${partyNameOf(a) || "supplier"})${isQuoteExpired(a.quote?.validUntil) ? " · expired" : ""}`,
        reawarded: !a.releasedFrom && !!a.replacesPurchaseOrder,
        closedShort: closedShortPo(a.releasedFrom),
        expired: !po && isQuoteExpired(a.quote?.validUntil),
        awards: [],
      });
    }
    groups.get(key).awards.push(a);
  });
  return [...groups.values()];
};

/**
 * Why the open quantity is open, in words for a notice line: "PO-2026-0007 was closed short: 30 Pcs will not come",
 * "PO-2026-0008 was cancelled: 40 Pcs not ordered", "VQ-… expired before its PO: 100 Pcs not ordered"; null when none
 */
export const openAwardsText = (rfq) => {
  const parts = groupsOf(rfq).filter((g) => !g.reawarded).map((g) => {
    const po = g.awards[0]?.releasedFrom;
    const qtys = qtysOf(rfq, g.awards);
    if (g.closedShort) return `${po.poNumber || "Its purchase order"} was closed short: ${qtys} will not come`;
    if (po) return `${po.poNumber || "Its purchase order"} was cancelled: ${qtys} not ordered`;
    const quote = g.awards[0]?.quote;
    if (g.expired) return `${quote?.quoteNumber || "The quotation"} expired before its PO was made: ${qtys} not ordered`;
    return `${qtys} awarded to ${partyNameOf(g.awards[0]) || "a supplier"} not ordered yet`;
  });
  return parts.length ? parts.join("; ") : null;
};

/**
 * @param {Object} rfq - the RFQ with only the awards to decide on
 * @param {string} scope - where the panel is: "this RFQ" (the RFQ page, review off) or "this review" (Quotation Review)
 * @param {boolean} canAct - re-award / release buttons shown
 * @param {Function} onChanged - after a re-award / release
 * @param {{ fallbackOptions, reaward, dropAward }} actions - where the decision is sent (default: the RFQ's own endpoints; the
 *   Quotation Review page passes its CS endpoints: the reviewer decides there)
 */
export default function RfqFallbackPanel({ rfq, canAct = false, onChanged, actions = null, scope = "this RFQ" }) {
  const groups = groupsOf(rfq);
  const [options, setOptions] = useState({}); // key -> { loading, data, error }
  const [dialog, setDialog] = useState(null); // { type: 'reaward' | 'drop', group, option }

  useEffect(() => {
    groups.forEach((g) => {
      // Options for a re-award that already has its supplier are not needed (Create PO is next)
      if (g.reawarded || options[g.key]) return;
      setOptions((prev) => ({ ...prev, [g.key]: { loading: true } }));
      (actions?.fallbackOptions ? actions.fallbackOptions(g.source) : vendorRFQService.fallbackOptions(rfq._id, g.source))
        .then((res) => setOptions((prev) => ({ ...prev, [g.key]: { loading: false, data: res?.data?.data || res?.data } })))
        .catch((err) => setOptions((prev) => ({ ...prev, [g.key]: { loading: false, error: getErrorMessage(err, "Could not load the other quotations") } })));
    });
  }, [groups.map((g) => g.key).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!groups.length) return null;

  const confirm = async (reason) => {
    const reaward = actions?.reaward || ((body) => vendorRFQService.reaward(rfq._id, body));
    const dropAward = actions?.dropAward || ((body) => vendorRFQService.dropAward(rfq._id, body));
    if (dialog.type === "reaward") {
      await reaward({ ...dialog.group.source, quoteId: dialog.option.quoteId, reason });
    } else {
      await dropAward({ ...(dialog.group.source.purchaseOrderId ? { purchaseOrderId: dialog.group.source.purchaseOrderId } : { quoteId: dialog.group.source.fromQuoteId }), reason });
    }
    setDialog(null);
    setOptions({});
    onChanged?.();
  };

  const lineName = (a) => `${formatNumber(a.quantity)} ${rfq.items?.[a.rfqItemIndex]?.unit || ""} ${rfq.items?.[a.rfqItemIndex]?.itemName || ""}`.trim();

  return (
    <Box data-testid="rfq-fallback">
      <Text fontWeight="medium" fontSize="md" color="fg.default" mb={1}>Open quantity on {scope}</Text>
      <Text fontSize="xs" color="fg.subtle" mb={3}>
        Not ordered yet. Give it to another supplier who quoted on this RFQ (their quotation must still be valid), or release it so the MR can go to a new RFQ.
      </Text>
      {groups.map((g) => {
        const opt = options[g.key] || {};
        return (
          <Box key={g.key} borderWidth="1px" borderColor="border.default" borderRadius="md" p={3} mb={3}>
            <Flex justify="space-between" align="flex-start" gap={3} wrap="wrap">
              <Box>
                <HStack spacing={2}>
                  <Text fontSize="sm" fontWeight="medium">{g.title}</Text>
                  {g.expired && <Badge colorScheme="red">Expired</Badge>}
                  {g.reawarded && <Badge colorScheme="green">Re-awarded</Badge>}
                </HStack>
                {g.awards.map((a, i) => (
                  <Text key={i} fontSize="sm" color="fg.muted">{lineName(a)}{g.closedShort ? " will not come" : ""}{g.reawarded ? ` → ${partyNameOf(a) || "supplier"} at ${formatMoney(a.rate)}` : ""}</Text>
                ))}
              </Box>
              {canAct && !g.reawarded && (
                <Button size="xs" variant="secondary" onClick={() => setDialog({ type: "drop", group: g })}>Release to new RFQ</Button>
              )}
              {g.reawarded && <Text fontSize="xs" color="fg.subtle">Press Create purchase order to order it.</Text>}
            </Flex>
            {!g.reawarded && (
              <Box mt={3}>
                {opt.loading && <Spinner size="sm" />}
                {opt.error && <Alert status="error" fontSize="sm" py={2}><AlertIcon />{opt.error}</Alert>}
                {opt.data && !opt.data.options?.length && (
                  <Text fontSize="sm" color="fg.subtle">No other supplier quoted on this RFQ. Release the quantity to a new RFQ.</Text>
                )}
                {opt.data?.options?.length > 0 && (
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr><Th>Supplier</Th><Th isNumeric>Rate</Th><Th isNumeric>Total</Th><Th>Valid until</Th><Th></Th></Tr>
                    </Thead>
                    <Tbody>
                      {opt.data.options.map((o) => {
                        const problem = o.expired ? "Quotation expired" : !o.complete ? "Did not quote this item" : !o.enough ? "Quoted less than the open quantity" : "";
                        return (
                          <Tr key={o.quoteId}>
                            <Td>
                              <Text fontSize="sm">{o.supplier?.supplierName || "Supplier"}</Text>
                              <Text fontSize="xs" color="fg.subtle">{o.quoteNumber}</Text>
                            </Td>
                            <Td isNumeric>{o.lines?.map((l) => (l ? formatMoney(l.rate) : "—")).join(" / ")}</Td>
                            <Td isNumeric>{o.total != null ? formatMoney(o.total) : "—"}</Td>
                            <Td color={o.expired ? "red.600" : undefined}>{o.validUntil ? validUntilText(o.validUntil) : "—"}{o.expired ? " · expired" : ""}</Td>
                            <Td textAlign="right">
                              {canAct && (
                                problem
                                  ? <Text fontSize="xs" color="fg.subtle">{problem}</Text>
                                  : <Button size="xs" variant="primary" onClick={() => setDialog({ type: "reaward", group: g, option: o })}>Award to this supplier</Button>
                              )}
                            </Td>
                          </Tr>
                        );
                      })}
                    </Tbody>
                  </Table>
                )}
              </Box>
            )}
          </Box>
        );
      })}
      <ReasonDialog
        isOpen={!!dialog}
        title={dialog?.type === "reaward" ? `Award to ${dialog.option?.supplier?.supplierName || "this supplier"}?` : "Release this quantity to a new RFQ?"}
        prompt={dialog?.type === "reaward"
          ? `${dialog.option?.quoteNumber} takes the open quantity at its quoted rate. Create the PO next.`
          : "The quantity goes back to the MR as \"to RFQ\". Raise a new RFQ for it from the MR."}
        placeholder={dialog?.type === "reaward" ? "Why this supplier (e.g. runner-up, quotation valid)" : "Why (e.g. runner-up expired and will not extend)"}
        confirmLabel={dialog?.type === "reaward" ? "Award" : "Release"}
        colorScheme={dialog?.type === "reaward" ? "green" : "orange"}
        onConfirm={confirm}
        onClose={() => setDialog(null)}
      />
    </Box>
  );
}
