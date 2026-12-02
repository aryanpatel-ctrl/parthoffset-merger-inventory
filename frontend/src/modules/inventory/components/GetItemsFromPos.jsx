import { useState } from "react";
import {
  Badge, Button, Checkbox, HStack, Menu, MenuButton, MenuItem, MenuList, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import { FiChevronDown } from "react-icons/fi";

/**
 * ERPNext's "Get Items From ▸ Purchase Order" on a receipt (report 2026-12-01 item 18: one GRN or gate entry for
 * several POs of a supplier and plant): the supplier's other open POs in a list, several ticked at once; their lines
 * come onto the receipt below the first PO's. The POs taken are shown as tags (× takes one off while it can be edited).
 *   choices   open POs of the same supplier and plant, not on the receipt yet: [{ _id, poNumber, expectedDeliveryDate? }]
 *   chosen    [{ _id, poNumber }] the other POs on it
 *   onGet(ids) / onRemove(id)
 */
export default function GetItemsFromPos({ choices = [], chosen = [], onGet, onRemove, isDisabled = false, testId = "get-items-from" }) {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState([]);
  const toggle = (id) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  const close = () => { setOpen(false); setTicked([]); };
  return (
    <>
      <HStack spacing={2} wrap="wrap" data-testid={testId}>
        {!isDisabled && (
          <Menu>
            <MenuButton as={Button} size="xs" variant="outline" rightIcon={<FiChevronDown />} isDisabled={!choices.length} title={choices.length ? "" : "No other open PO of this supplier"}>
              Get Items From
            </MenuButton>
            <MenuList fontSize="sm" minW="160px">
              <MenuItem onClick={() => setOpen(true)}>Purchase Order</MenuItem>
            </MenuList>
          </Menu>
        )}
        {chosen.map((p) => (
          <Badge key={p._id} colorScheme="blue" textTransform="none" fontWeight="normal">
            {p.poNumber || "PO"}
            {!isDisabled && onRemove && <Text as="button" type="button" ml={1} aria-label={`Take ${p.poNumber || "this PO"} off`} onClick={() => onRemove(p._id)}>×</Text>}
          </Badge>
        ))}
      </HStack>
      <Modal isOpen={open} onClose={close} size="lg">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Get Items From Purchase Order</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Text fontSize="xs" color="fg.subtle" mb={2}>Open POs of the same supplier and plant. Their lines still to receive are added.</Text>
            <Table size="sm">
              <Thead><Tr><Th w="1%" /><Th>Purchase Order</Th><Th>Required By</Th></Tr></Thead>
              <Tbody>
                {choices.map((p) => (
                  <Tr key={p._id} cursor="pointer" onClick={() => toggle(String(p._id))}>
                    <Td><Checkbox isChecked={ticked.includes(String(p._id))} onChange={() => toggle(String(p._id))} aria-label={`Choose ${p.poNumber}`} /></Td>
                    <Td>{p.poNumber}</Td>
                    <Td>{p.expectedDeliveryDate ? new Date(p.expectedDeliveryDate).toLocaleDateString("en-IN") : ""}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={2} onClick={close}>Cancel</Button>
            <Button size="sm" variant="primary" isDisabled={!ticked.length} onClick={() => { onGet(ticked); close(); }}>Get Items</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
