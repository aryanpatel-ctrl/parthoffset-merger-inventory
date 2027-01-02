import { useEffect, useState } from "react";
import {
  Alert, AlertIcon, Box, Button, FormControl, FormErrorMessage, FormLabel, Input, Modal, ModalBody, ModalCloseButton,
  ModalContent, ModalFooter, ModalHeader, ModalOverlay, Table, Tbody, Td, Text, Textarea, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import { formatNumber } from "../../../shared/doc";

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const qty = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * Material review of goods rejected at QC (the manager): per line, how much is kept (use as is, with a deviation
 * note), sent to retest (back to Quality Check; only before the return is sent) or scrapped. What is left is
 * returned to the supplier. The server applies the same rules; this dialog shows them before saving.
 * @param {{ pr, isOpen, onClose, onConfirm(payload), isLoading, canRetest }} props
 */
export default function RejectedReviewDialog({ pr, isOpen, onClose, onConfirm, isLoading, canRetest }) {
  const lines = (pr?.items || []).map((l) => ({ ...l, open: round2((l.returnQty || 0) - (l.replacedQty || 0)) })).filter((l) => l.open > 0);
  const [values, setValues] = useState({});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { if (isOpen) { setValues({}); setNote(""); setError(""); } }, [isOpen]);

  const set = (id, field, v) => setValues((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), [field]: v } }));
  const partOf = (l) => values[String(l._id)] || {};
  const decided = (l) => qty(partOf(l).keep) + qty(partOf(l).retest) + qty(partOf(l).scrap);
  const over = lines.filter((l) => decided(l) > l.open + 1e-9);
  const any = lines.some((l) => decided(l) > 0);

  const confirm = async () => {
    if (over.length) return setError(`${over[0].itemName}: more than the ${formatNumber(over[0].open)} ${over[0].unit} still to decide.`);
    if (!any) return setError("Enter a quantity to keep, re-test or scrap on at least one line.");
    if (note.trim().length < 5) return setError("Write the review note: why (at least 5 characters).");
    setError("");
    try {
      await onConfirm({
        note: note.trim(),
        lines: lines.filter((l) => decided(l) > 0).map((l) => ({ lineId: String(l._id), keep: qty(partOf(l).keep), retest: qty(partOf(l).retest), scrap: qty(partOf(l).scrap), ...(qty(partOf(l).keep) > 0 && qty(partOf(l).discount) > 0 ? { discount: qty(partOf(l).discount) } : {}) })),
      });
    } catch (e) {
      setError(e?.message || "Could not save the review");
    }
  };

  // Return all: nothing kept, re-tested or scrapped; everything goes back to the supplier (the note says why)
  const returnAll = async () => {
    if (any) return setError("Return all keeps nothing: clear the quantities first, or save the review instead.");
    if (note.trim().length < 5) return setError("Write the review note: why everything goes back (at least 5 characters).");
    setError("");
    try {
      await onConfirm({ note: note.trim(), returnAll: true });
    } catch (e) {
      setError(e?.message || "Could not save the review");
    }
  };

  const input = (l, field, label, isDisabled = false) => (
    <Input
      size="sm" type="number" min={0} w="90px" textAlign="right" aria-label={`${label} ${l.itemName}`}
      isDisabled={isDisabled} value={partOf(l)[field] ?? ""} onChange={(e) => set(String(l._id), field, e.target.value)}
    />
  );

  return (
    <Modal isOpen={isOpen} onClose={() => !isLoading && onClose()} size="4xl" isCentered>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Review rejected goods · {pr?.returnNumber}</ModalHeader>
        <ModalCloseButton isDisabled={isLoading} />
        <ModalBody>
          <Text fontSize="sm" color="fg.muted" mb={3}>
            Decide what happens to the goods QC rejected. <b>Keep (use as is)</b>: they leave quarantine into stock and count
            as received. <b>Retest</b>: back to Quality Check{canRetest ? "" : " (only before the return is sent)"}. <b>Scrap</b>: written
            off; the PO stops waiting for them. What is left is returned to the supplier.
          </Text>
          <Box overflowX="auto">
            <Table size="sm">
              <Thead>
                <Tr>
                  <Th>Item</Th>
                  <Th isNumeric>Open</Th>
                  <Th isNumeric>Keep (use as is)</Th>
                  <Th isNumeric>Supplier discount ₹</Th>
                  <Th isNumeric>Retest</Th>
                  <Th isNumeric>Scrap</Th>
                  <Th isNumeric>Still to return</Th>
                </Tr>
              </Thead>
              <Tbody>
                {lines.map((l) => {
                  const left = round2(l.open - decided(l));
                  return (
                    <Tr key={String(l._id)}>
                      <Td><Text fontSize="sm">{l.itemName}</Text><Text fontSize="xs" color="fg.subtle">{l.unit}</Text></Td>
                      <Td isNumeric>{formatNumber(l.open)}</Td>
                      <Td isNumeric>{input(l, "keep", "Keep")}</Td>
                      <Td isNumeric>
                        <Tooltip label="Before GST, for what is kept. A debit note is made for it." hasArrow><Box>{input(l, "discount", "Supplier discount", !(qty(partOf(l).keep) > 0))}</Box></Tooltip>
                      </Td>
                      <Td isNumeric>{input(l, "retest", "Retest", !canRetest)}</Td>
                      <Td isNumeric>{input(l, "scrap", "Scrap")}</Td>
                      <Td isNumeric><Text as="span" color={left < 0 ? "red.500" : "fg.default"} fontWeight="medium">{formatNumber(left)}</Text></Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          </Box>
          <FormControl mt={4} isRequired isInvalid={!!error && note.trim().length < 5}>
            <FormLabel fontSize="sm">Review note (deviation / reason)</FormLabel>
            <Textarea size="sm" rows={2} aria-label="Review note" placeholder="e.g. Thickness 2% under spec, accepted by production for job JC-1001" value={note} onChange={(e) => setNote(e.target.value)} />
            <FormErrorMessage fontSize="xs">Write the review note (at least 5 characters)</FormErrorMessage>
          </FormControl>
          {error && <Alert status="error" mt={3} fontSize="sm"><AlertIcon />{error}</Alert>}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={isLoading}>Back</Button>
          <Button size="sm" variant="outline" onClick={returnAll} isLoading={isLoading} isDisabled={any}>Return all</Button>
          <Button size="sm" colorScheme="blue" onClick={confirm} isLoading={isLoading}>Save review</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
