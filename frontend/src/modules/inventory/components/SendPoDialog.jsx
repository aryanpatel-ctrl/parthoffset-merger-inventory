import { useEffect, useState } from "react";
import {
  Alert,
  AlertIcon,
  Box,
  Button,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  HStack,
  Input,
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
 * Asks how an approved PO goes to the supplier:
 *  - email and/or WhatsApp: PDF attached + a link where the supplier confirms the order and delivery date
 *  - manual: the buyer sends it (print / PDF / link) and records the confirmation
 *
 * @param {Object} po - list row or PO ({ poNumber, supplier: { supplierName, email, whatsappNumber, ... } })
 * @param {Function} onConfirm - called with ("both" | "email" | "whatsapp" | "manual", { cc }); cc: extra addresses
 *   copied on the PO email (the supplier's email is the To; user request 2026-10-23)
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SendPoDialog({ isOpen, onClose, po, onConfirm, sending }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sendVia, setSendVia] = useState("email");
  const [ccText, setCcText] = useState("");
  const supplier = po?.supplier || {};
  const email = emailOf(supplier);
  // The CC of the last send is offered again (a resend / a revision goes to the same people)
  useEffect(() => {
    if (isOpen) setCcText((po?.emailCc || []).join(", "));
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    vendorRFQService
      .getEmailStatus()
      .then((res) => {
        // For a single supplier "email" only works when it has an address
        const data = res?.data ? { ...res.data, canEmail: res.data.canEmail && !!email } : null;
        setStatus(data);
        setSendVia(defaultChannel(data, [supplier]));
      })
      .catch(() => {
        setStatus(null);
        setSendVia("manual");
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, email]);

  const wa = whatsappReadiness(supplier, status);
  const usesWhatsApp = sendVia === "whatsapp" || sendVia === "both";
  // For one supplier, WhatsApp must really work (the server refuses otherwise)
  const usesEmail = sendVia === "email" || sendVia === "both";
  // CC: addresses separated by commas, semicolons or spaces; each must be an email, at most 10, not the supplier's own
  const ccList = [...new Set(ccText.split(/[\s,;]+/).map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const ccBad = ccList.filter((a) => !EMAIL.test(a));
  const ccError = !usesEmail ? "" : ccBad.length ? `Not a valid email: ${ccBad.join(", ")}` : ccList.length > 10 ? "At most 10 addresses" : "";
  const cc = ccList.filter((a) => a !== String(email || "").toLowerCase());
  const blocked = (usesWhatsApp && !wa.ok) || (usesEmail && !status?.canEmail) || !!ccError;
  const label = { both: "Send email + WhatsApp", email: "Send email", whatsapp: "Send on WhatsApp", manual: "Mark as sent" }[sendVia];

  return (
    <Modal isOpen={isOpen} onClose={() => !sending && onClose()} isCentered size="lg" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Send {po?.poNumber || "the PO"} to {supplier.supplierName || "the supplier"}</ModalHeader>
        <ModalCloseButton isDisabled={sending} />
        <ModalBody>
          {loading ? (
            <HStack py={4} justify="center"><Spinner size="sm" /><Text fontSize="sm">Checking email and WhatsApp settings…</Text></HStack>
          ) : (
            <>
              {po?.poStatus === "draft" && !po?.poNumber && (
                <Text fontSize="sm" color="fg.muted" mb={3}>The draft gets its PO number now and goes to the supplier.</Text>
              )}
              {po?.poStatus === "draft" && !!po?.poNumber && (
                <Text fontSize="sm" color="fg.muted" mb={3}>{`The revision keeps its number ${po.poNumber}${po.revision ? ` (Rev ${po.revision})` : ""} and goes to the supplier.`}</Text>
              )}
              <SendChannelOptions value={sendVia} onChange={setSendVia} status={status} recipients={[supplier]} what="PO" />
              {!email && sendVia !== "manual" && (
                <Text fontSize="xs" color="orange.600" mt={2}>{supplier.supplierName || "This supplier"} has no email address in the supplier master.</Text>
              )}
              {usesEmail && status?.canEmail && (
                <Box mt={4} border="1px solid" borderColor="gray.200" borderRadius="md" px={3} py={3}>
                  <Text fontSize="sm" fontWeight="semibold" mb={2}>Email</Text>
                  <FormControl mb={3}>
                    <FormLabel fontSize="xs" mb={1}>To (the supplier)</FormLabel>
                    <Text fontSize="sm" data-testid="po-email-to">{email}</Text>
                  </FormControl>
                  <FormControl isInvalid={!!ccError}>
                    <FormLabel fontSize="xs" mb={1}>CC (optional)</FormLabel>
                    <Input
                      size="sm"
                      value={ccText}
                      onChange={(e) => setCcText(e.target.value)}
                      placeholder="e.g. accounts@supplier.com, store@ourcompany.com"
                      aria-label="CC"
                    />
                    {ccError ? <FormErrorMessage>{ccError}</FormErrorMessage> : (
                      <FormHelperText fontSize="xs">Other people who should get a copy (another person at the supplier, our accounts or store). Separate them with commas.</FormHelperText>
                    )}
                  </FormControl>
                </Box>
              )}
              {usesWhatsApp && !wa.ok && (
                <Text fontSize="xs" color="orange.600" mt={2}>WhatsApp: {wa.reason}. Add the number and the supplier's agreement in Master → Supplier.</Text>
              )}
              {sendVia !== "manual" && !blocked && (
                <Alert status="info" variant="subtle" fontSize="xs" mt={3} borderRadius="md">
                  <AlertIcon boxSize={4} />
                  After sending, the PO cannot be edited. Use Revise PO if something must change.
                </Alert>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={sending}>Cancel</Button>
          <Button size="sm" colorScheme="blue" onClick={() => onConfirm(sendVia, { cc: usesEmail ? cc : [] })} isLoading={sending} isDisabled={loading || blocked}>
            {label}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
