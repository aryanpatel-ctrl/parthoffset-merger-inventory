import { useEffect, useState } from "react";
import {
  Button,
  FormControl,
  FormErrorMessage,
  FormLabel,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  NumberDecrementStepper,
  NumberIncrementStepper,
  NumberInput,
  NumberInputField,
  NumberInputStepper,
  VStack,
} from "@chakra-ui/react";

const MAX_PLATES = 9;

/**
 * Move to Process for the Coating Plate (the old team's Drip Off / UV Matte popup): each coating on the sheet whose
 * master says it needs its own plate, and how many plates it takes (1-9, 1 to start). One button sends them all.
 * `coatings`: [{ _id, name }]; onConfirm([{ id, plates }])
 */
export default function CoatingPlatesModal({ isOpen, onClose, coatings = [], onConfirm, isLoading }) {
  const [plates, setPlates] = useState({});
  useEffect(() => {
    if (isOpen) setPlates(Object.fromEntries(coatings.map((c) => [c._id, "1"])));
  }, [isOpen, coatings]);

  const wrong = (v) => {
    const n = Number(v);
    return !String(v ?? "").trim() || !Number.isInteger(n) || n < 1 || n > MAX_PLATES;
  };
  const anyWrong = coatings.some((c) => wrong(plates[c._id]));

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="sm">
      <ModalOverlay />
      <ModalContent data-testid="coating-plates-modal">
        <ModalHeader fontSize="md">Coating Plate</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <VStack align="stretch" spacing={3}>
            {coatings.map((c) => (
              <FormControl key={c._id} isInvalid={wrong(plates[c._id])}>
                <FormLabel fontSize="sm" mb={1}>No. of plates for {c.name}</FormLabel>
                <NumberInput
                  size="sm"
                  min={1}
                  max={MAX_PLATES}
                  value={plates[c._id] ?? ""}
                  onChange={(v) => setPlates((p) => ({ ...p, [c._id]: v }))}
                  data-testid={`coating-plates-${c.name}`}
                >
                  <NumberInputField />
                  <NumberInputStepper>
                    <NumberIncrementStepper />
                    <NumberDecrementStepper />
                  </NumberInputStepper>
                </NumberInput>
                <FormErrorMessage>Please enter a number between 1 and {MAX_PLATES}.</FormErrorMessage>
              </FormControl>
            ))}
          </VStack>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            size="sm"
            colorScheme="green"
            isDisabled={anyWrong}
            isLoading={isLoading}
            onClick={() => onConfirm(coatings.map((c) => ({ id: c._id, plates: Number(plates[c._id]) })))}
            data-testid="coating-plates-send"
          >
            Move to Process
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
