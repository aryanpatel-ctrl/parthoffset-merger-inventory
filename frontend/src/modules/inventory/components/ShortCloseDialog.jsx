import { useEffect, useMemo, useState } from "react";
import {
  Box,
  Button,
  FormControl,
  FormErrorMessage,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Table,
  Tbody,
  Td,
  Text,
  Textarea,
  Th,
  Thead,
  Tr,
} from "@chakra-ui/react";
import { getErrorMessage } from "../../../api/query";

import { openQtyOf } from "../utils/poCalc";

const num = (v) => Number(v) || 0;

/**
 * Short close a partially received PO: the supplier will not deliver the rest of some lines.
 * Lists every line with an open quantity; the quantity to close starts at the full open quantity.
 *
 * @param {Object} po - the purchase order (items with _id, quantity, receivedQty, shortClosedQty)
 * @param {Function} onConfirm - async ({ lines: [{ poItemId, qty }], reason }); throw to show the error
 */
export default function ShortCloseDialog({ isOpen, po, onClose, onConfirm, isLoading = false }) {
  const openLines = useMemo(
    () => (po?.items || []).filter((line) => line._id && openQtyOf(line) > 0),
    [po]
  );
  const [qtys, setQtys] = useState({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    const initial = {};
    openLines.forEach((line) => {
      initial[line._id] = String(openQtyOf(line));
    });
    setQtys(initial);
    setReason("");
    setError("");
  }, [isOpen, openLines]);

  const close = () => {
    if (!isLoading) onClose();
  };

  const handleConfirm = async () => {
    const lines = [];
    for (const line of openLines) {
      const raw = qtys[line._id];
      if (raw === "" || raw === undefined) continue;
      const qty = Number(raw);
      if (!Number.isFinite(qty) || qty < 0) {
        setError(`${line.itemName}: enter a quantity of 0 or more`);
        return;
      }
      if (qty > openQtyOf(line)) {
        setError(`${line.itemName}: at most ${openQtyOf(line)} ${line.unit || ""} is still open`.trim());
        return;
      }
      if (qty > 0) lines.push({ poItemId: line._id, qty });
    }
    if (!lines.length) {
      setError("Enter a quantity to close on at least one line");
      return;
    }
    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      setError("Please give a reason (at least 5 characters)");
      return;
    }
    try {
      await onConfirm({ lines, reason: trimmed });
    } catch (err) {
      setError(err?.data?.errors?.[0]?.message || err?.data?.errors?.[0] || getErrorMessage(err, "Could not short close the PO"));
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={close} size="3xl" isCentered scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Short close {po?.poNumber}</ModalHeader>
        <ModalCloseButton isDisabled={isLoading} />
        <ModalBody>
          <Text fontSize="sm" color="gray.600" mb={3}>
            The supplier will not deliver the rest of these lines. The quantity closed is no longer expected on a GRN,
            and the PO is complete once every line is received or closed.
          </Text>
          {openLines.length === 0 ? (
            <Text fontSize="sm" color="gray.500">Nothing is open on this PO.</Text>
          ) : (
            <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
              <Table size="sm">
                <Thead bg="gray.50">
                  <Tr>
                    <Th fontSize="xs">Item</Th>
                    <Th fontSize="xs" isNumeric>Ordered</Th>
                    <Th fontSize="xs" isNumeric>Received</Th>
                    <Th fontSize="xs" isNumeric>Closed</Th>
                    <Th fontSize="xs" isNumeric>Open</Th>
                    <Th fontSize="xs">Close qty</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {openLines.map((line) => (
                    <Tr key={line._id}>
                      <Td fontSize="xs">{line.itemName}</Td>
                      <Td fontSize="xs" isNumeric>{num(line.quantity)} {line.unit}</Td>
                      <Td fontSize="xs" isNumeric>{num(line.receivedQty)}</Td>
                      <Td fontSize="xs" isNumeric>{num(line.shortClosedQty)}</Td>
                      <Td fontSize="xs" isNumeric fontWeight="600">{openQtyOf(line)}</Td>
                      <Td>
                        <Input
                          size="xs"
                          type="number"
                          min={0}
                          max={openQtyOf(line)}
                          w="90px"
                          value={qtys[line._id] ?? ""}
                          onChange={(e) => {
                            const value = e.target.value;
                            setQtys((prev) => ({ ...prev, [line._id]: value }));
                            setError("");
                          }}
                        />
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          )}
          <FormControl isInvalid={!!error} isRequired mt={3}>
            <Textarea
              size="sm"
              rows={2}
              maxLength={500}
              placeholder="Reason (e.g. supplier discontinued the item)"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setError("");
              }}
            />
            <FormErrorMessage fontSize="12px">{error}</FormErrorMessage>
          </FormControl>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="xs" variant="outline" onClick={close} isDisabled={isLoading}>Back</Button>
          <Button size="xs" colorScheme="orange" onClick={handleConfirm} isLoading={isLoading} isDisabled={!openLines.length}>
            Short close
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
