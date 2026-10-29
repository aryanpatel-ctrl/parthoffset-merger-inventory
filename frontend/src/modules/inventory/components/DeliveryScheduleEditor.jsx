/**
 * Delivery schedule of one PO line (#26): when each part is due. The parts may not add up to more than the line
 * quantity; the server checks the same. Used from the PO form's items table.
 */
import { useEffect, useState } from "react";
import { Box, Button, HStack, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { formatDateForInput } from "../../../utils/dateHelpers";
import { formatNumber } from "../../../shared/doc/format.js";

// The local (India) day, not the UTC date (a day off between midnight and 5:30)
const toInput = (d) => (d ? formatDateForInput(d) : "");
// Sums of decimals without float noise (0.1 + 0.2 is 0.3, not 0.30000000000000004)
const round6 = (v) => Math.round(v * 1e6) / 1e6;

export default function DeliveryScheduleEditor({ isOpen, onClose, itemName, quantity, unit, value = [], onSave, readOnly = false }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (isOpen) setRows((value || []).map((r) => ({ date: toInput(r.date), quantity: r.quantity ?? "", remarks: r.remarks || "" })));
  }, [isOpen, value]);

  const total = round6(rows.reduce((t, r) => t + (parseFloat(r.quantity) || 0), 0));
  const qty = Number(quantity) || 0;
  const unscheduled = Math.max(0, round6(qty - total));
  const over = qty > 0 && total > qty + 1e-9;
  const incomplete = rows.some((r) => !r.date || !(parseFloat(r.quantity) > 0));
  const update = (i, field, v) => setRows((prev) => prev.map((r, k) => (k === i ? { ...r, [field]: v } : r)));

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" isCentered>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md" py={3}>Delivery schedule · {itemName}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Text fontSize="xs" color="fg.subtle" mb={2}>
            Line quantity {formatNumber(qty)} {unit}. Scheduled {formatNumber(total)} {unit}{qty ? ` · ${formatNumber(unscheduled)} unscheduled` : ""}.
          </Text>
          <Table size="sm" variant="simple">
            <Thead><Tr><Th>Due date</Th><Th isNumeric>Quantity</Th><Th>Remarks</Th>{!readOnly && <Th />}</Tr></Thead>
            <Tbody>
              {rows.length === 0 && (
                <Tr><Td colSpan={4}><Text fontSize="sm" color="fg.subtle">No schedule: the whole line is due on the PO's expected delivery date.</Text></Td></Tr>
              )}
              {rows.map((r, i) => (
                <Tr key={i}>
                  <Td><Input size="sm" type="date" value={r.date} isReadOnly={readOnly} onChange={(e) => update(i, "date", e.target.value)} /></Td>
                  <Td isNumeric><Input size="sm" type="number" min="0" step="any" textAlign="right" value={r.quantity} isReadOnly={readOnly} onChange={(e) => update(i, "quantity", e.target.value)} /></Td>
                  <Td><Input size="sm" value={r.remarks} isReadOnly={readOnly} onChange={(e) => update(i, "remarks", e.target.value)} placeholder="e.g. first lot for job 1023" /></Td>
                  {!readOnly && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Remove" onClick={() => setRows((prev) => prev.filter((_, k) => k !== i))} /></Td>}
                </Tr>
              ))}
            </Tbody>
          </Table>
          {!readOnly && (
            <Box mt={2}>
              <Button size="xs" variant="secondary" leftIcon={<FiPlus />} onClick={() => setRows((prev) => [...prev, { date: "", quantity: unscheduled > 0 ? unscheduled : "", remarks: "" }])}>Add a date</Button>
            </Box>
          )}
          {over && <Text fontSize="xs" color="red.600" mt={2}>The schedule adds up to {formatNumber(total)}, more than the line quantity {formatNumber(qty)}.</Text>}
        </ModalBody>
        <ModalFooter py={2}>
          <HStack>
            <Button size="sm" variant="outline" onClick={onClose}>{readOnly ? "Close" : "Cancel"}</Button>
            {!readOnly && (
              <Button size="sm" colorScheme="blue" isDisabled={over || incomplete} onClick={() => { onSave(rows.map((r) => ({ date: r.date, quantity: parseFloat(r.quantity) || 0, remarks: r.remarks || undefined }))); onClose(); }}>
                Save schedule
              </Button>
            )}
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
