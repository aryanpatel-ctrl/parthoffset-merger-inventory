import { useEffect, useState } from "react";
import {
  Alert,
  AlertIcon,
  Box,
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Spinner,
  Text,
} from "@chakra-ui/react";
import { vendorRFQService } from "../../../api/services/inventoryModule.service";
import SendChannelOptions from "./SendChannelOptions";
import { defaultChannel, emailOf, whatsappReadiness } from "./sendChannels";

/**
 * Asks how the RFQ goes out before sending it: email and/or WhatsApp (each supplier gets a private
 * quotation link), or "I will send it myself" (links shared from Supplier Responses).
 *
 * @param {Array} suppliers - supplier records chosen for the RFQ ({ _id, supplierName, email, whatsappNumber, ... })
 * @param {Function} onConfirm - called with "both" | "email" | "whatsapp" | "manual"
 */
export default function SendRfqDialog({ isOpen, onClose, suppliers = [], onConfirm, sending }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sendVia, setSendVia] = useState("email");

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    vendorRFQService
      .getEmailStatus()
      .then((res) => {
        setStatus(res?.data || null);
        setSendVia(defaultChannel(res?.data, suppliers));
      })
      .catch(() => {
        setStatus(null);
        setSendVia("manual");
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const usesEmail = sendVia === "email" || sendVia === "both";
  const usesWhatsApp = sendVia === "whatsapp" || sendVia === "both";
  // Nobody reachable on the chosen channels (email is the fallback for WhatsApp)
  const unreachable = suppliers.filter((s) => !emailOf(s) && !(usesWhatsApp && whatsappReadiness(s, status).ok));
  const reachable = suppliers.length - unreachable.length;
  const label = { both: "Send email + WhatsApp", email: `Send email${suppliers.length === 1 ? "" : "s"}`, whatsapp: "Send on WhatsApp", manual: "Mark as sent" }[sendVia];

  return (
    <Modal isOpen={isOpen} onClose={() => !sending && onClose()} isCentered size="lg" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Send RFQ to {suppliers.length} supplier{suppliers.length === 1 ? "" : "s"}</ModalHeader>
        <ModalCloseButton isDisabled={sending} />
        <ModalBody>
          {loading ? (
            <HStack py={4} justify="center"><Spinner size="sm" /><Text fontSize="sm">Checking email and WhatsApp settings…</Text></HStack>
          ) : (
            <>
              <SendChannelOptions value={sendVia} onChange={setSendVia} status={status} recipients={suppliers} what="RFQ" />
              {sendVia !== "manual" && unreachable.length > 0 && (
                <Alert status="warning" fontSize="xs" mt={3} borderRadius="md" alignItems="flex-start">
                  <AlertIcon boxSize={4} mt={0.5} />
                  <Box>
                    {unreachable.length === 1 ? "1 supplier can't" : `${unreachable.length} suppliers can't`} be reached {usesEmail && usesWhatsApp ? "by email or WhatsApp" : usesWhatsApp ? "on WhatsApp or by email" : "by email"}:{" "}
                    <b>{unreachable.map((s) => s.supplierName).join(", ")}</b>. Share their links from Supplier Responses after sending.
                  </Box>
                </Alert>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={sending}>Cancel</Button>
          <Button
            size="sm"
            colorScheme="blue"
            onClick={() => onConfirm(sendVia)}
            isLoading={sending}
            isDisabled={loading || (sendVia !== "manual" && reachable === 0)}
          >
            {label}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
