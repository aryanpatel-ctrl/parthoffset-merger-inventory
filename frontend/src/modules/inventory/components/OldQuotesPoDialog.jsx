/**
 * Re-order after a debit note, "Create PO" without a new RFQ: the old RFQ's quotes from the other suppliers (the
 * debit-note supplier is never offered), compared for what the re-order needs. Choosing one creates a draft PO at
 * that quote's rates (POST /inventory/purchase-order/from-old-quote); the old RFQ is not edited. An expired quote
 * cannot be chosen: fresh prices come from Create RFQ.
 * Data: GET /inventory/material-requisition/:id/shortfall-sourcing.
 */
import { useState } from "react";
import {
  Badge, Box, Button, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Radio, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { materialRequisitionService, purchaseOrderService } from "../../../api/services/inventoryModule.service";
import { formatDate, formatMoney, formatRate, formatNumber } from "../../../shared/doc";

export default function OldQuotesPoDialog({ mrId, isOpen, onClose, onCreated, onCreateRfq }) {
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["inventory", "mr", "detail", String(mrId || "none"), "shortfall-sourcing"],
    queryFn: async ({ signal }) => {
      const res = await materialRequisitionService.shortfallSourcing(mrId, { signal });
      return res?.data?.data || res?.data || null;
    },
    enabled: isOpen && !!mrId,
  });
  const sourcing = query.data;
  const options = sourcing?.options || [];
  const usable = (o) => !o.expired && o.complete && o.enough;

  const create = async () => {
    if (!picked) return;
    setBusy(true);
    setError("");
    try {
      const res = await purchaseOrderService.fromOldQuote({ materialRequisition: String(mrId), quoteId: picked });
      const po = res?.data?.data || res?.data;
      onCreated?.(po);
    } catch (e) {
      setError(e?.response?.data?.message || e?.message || "The PO could not be created");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">
          Create PO from the earlier quotes
          {sourcing?.rfq && (
            <Text fontSize="sm" fontWeight="normal" color="gray.600" mt={1}>
              {sourcing.kind === "order_increase" ? (
                // Order increase: every supplier of the main MR's RFQ, at its quoted rate for the new quantity
                <>Quotes on {sourcing.rfq.rfqNumber}{sourcing.parentMr ? ` (${sourcing.parentMr.requisitionNo})` : ""}: every supplier, at its quoted rate for the extra quantity{sourcing.orderIncrease ? ` · order ${Number(sourcing.orderIncrease.from).toLocaleString("en-IN")} → ${Number(sourcing.orderIncrease.to).toLocaleString("en-IN")} (${sourcing.orderIncrease.sobNo})` : ""}</>
              ) : (
                <>
                  Quotes on {sourcing.rfq.rfqNumber} from other suppliers
                  {sourcing.debitNoteNumber ? ` · debit note ${sourcing.debitNoteNumber}` : ""}
                  {sourcing.failedPo ? ` on ${sourcing.failedPo.poNumber} (${sourcing.failedPo.supplierName || "that supplier"} is not offered)` : ""}
                </>
              )}
            </Text>
          )}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {query.isLoading && <Spinner size="sm" />}
          {!query.isLoading && !options.length && (
            <Text fontSize="sm" color="gray.600">
              {sourcing?.rfq
                ? `${sourcing.rfq.rfqNumber} has no ${sourcing.kind === "order_increase" ? "usable quote" : "quote from another supplier"}.`
                : `There is no earlier RFQ for this ${sourcing?.kind === "order_increase" ? "order increase" : "re-order"}.`} Use Create RFQ to ask suppliers.
            </Text>
          )}
          {options.length > 0 && (
            <Box overflowX="auto">
              <Table size="sm">
                <Thead>
                  <Tr>
                    <Th w="32px" />
                    <Th>Supplier</Th>
                    <Th>Quote</Th>
                    <Th>Items (needed · rate · GST · days)</Th>
                    <Th isNumeric>Total</Th>
                    <Th>Valid until</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {options.map((o) => (
                    <Tr key={o.quoteId} opacity={usable(o) ? 1 : 0.55} cursor={usable(o) ? "pointer" : "not-allowed"} onClick={() => usable(o) && setPicked(String(o.quoteId))}>
                      <Td><Radio isChecked={picked === String(o.quoteId)} isDisabled={!usable(o)} onChange={() => setPicked(String(o.quoteId))} inputProps={{ "aria-label": `Choose ${o.quoteNumber}` }} /></Td>
                      <Td fontWeight="medium">{o.supplier?.supplierName || "-"}</Td>
                      <Td>{o.quoteNumber}</Td>
                      <Td>
                        {o.lines.map((l, i) => (l ? (
                          <Text key={i} fontSize="xs">
                            {l.itemName}: {formatNumber(l.need)} {l.unit} · {formatRate(l.rate)} · {l.gstPercent}% · {l.deliveryDays ?? "-"} d
                            {!l.enough && <Text as="span" color="red.500"> (quoted only {formatNumber(l.free)})</Text>}
                          </Text>
                        ) : <Text key={i} fontSize="xs" color="red.500">not quoted</Text>))}
                      </Td>
                      <Td isNumeric>{o.total != null ? formatMoney(o.total) : "-"}</Td>
                      <Td>
                        {formatDate(o.validUntil)}
                        {o.expired && <Badge ml={1} colorScheme="red" fontSize="0.6rem">Expired</Badge>}
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
              <Text fontSize="xs" color="gray.500" mt={2}>
                The PO is created as a draft at the chosen quote&apos;s rates, for the {sourcing?.kind === "order_increase" ? "extra" : "re-order"} quantity. Expired or incomplete quotes cannot be chosen; ask again with Create RFQ.
              </Text>
            </Box>
          )}
          {error && <Text fontSize="sm" color="red.600" mt={3}>{error}</Text>}
        </ModalBody>
        <ModalFooter gap={2}>
          {onCreateRfq && <Button size="sm" variant="secondary" onClick={onCreateRfq}>Create RFQ instead</Button>}
          <Button size="sm" variant="primary" onClick={create} isLoading={busy} isDisabled={!picked}>Create PO</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
