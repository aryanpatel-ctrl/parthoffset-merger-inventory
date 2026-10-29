import { useEffect, useState } from "react";
import {
  Button,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Text,
} from "@chakra-ui/react";
import { emailOf } from "./sendChannels";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * "Email PO again" (user request 2026-10-24): the same email to the supplier, with the CC shown and changeable (it
 * starts with last time's CC). Same CC rules as the send popup: emails only, at most 10, never the supplier's own.
 * @param {Function} onConfirm - (cc: string[]) => Promise
 */
export default function EmailPoAgainDialog({ isOpen, onClose, po, onConfirm, sending }) {
  const supplier = po?.supplier || {};
  const email = po?.emailTo || emailOf(supplier);
  const [ccText, setCcText] = useState("");
  useEffect(() => {
    if (isOpen) setCcText((po?.emailCc || []).join(", "));
  }, [isOpen, po?.emailCc]);

  const ccList = [...new Set(ccText.split(/[\s,;]+/).map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const ccBad = ccList.filter((a) => !EMAIL.test(a));
  const ccError = ccBad.length ? `Not a valid email: ${ccBad.join(", ")}` : ccList.length > 10 ? "At most 10 addresses" : "";
  const cc = ccList.filter((a) => a !== String(email || "").toLowerCase());

  return (
    <Modal isOpen={isOpen} onClose={() => !sending && onClose()} isCentered size="md">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Email {po?.poNumber || "the PO"} again</ModalHeader>
        <ModalCloseButton isDisabled={sending} />
        <ModalBody>
          <FormControl mb={3}>
            <FormLabel fontSize="xs" mb={1}>To (the supplier)</FormLabel>
            <Text fontSize="sm" data-testid="po-email-again-to">{email || "No email address in the supplier master"}</Text>
          </FormControl>
          <FormControl isInvalid={!!ccError}>
            <FormLabel fontSize="xs" mb={1}>CC (optional)</FormLabel>
            <Input size="sm" value={ccText} onChange={(e) => setCcText(e.target.value)} placeholder="e.g. accounts@supplier.com" aria-label="CC" />
            {ccError ? <FormErrorMessage>{ccError}</FormErrorMessage> : (
              <FormHelperText fontSize="xs">Last time&apos;s CC is filled in; change or clear it. Separate addresses with commas.</FormHelperText>
            )}
          </FormControl>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={sending}>Keep</Button>
          <Button size="sm" colorScheme="blue" onClick={() => onConfirm(cc)} isLoading={sending} isDisabled={!email || !!ccError}>Send email</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
