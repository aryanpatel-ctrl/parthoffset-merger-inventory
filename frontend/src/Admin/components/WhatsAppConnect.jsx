import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge, Box, Flex, HStack, IconButton, Image, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay,
  Spinner, Text, Tooltip, VStack, useDisclosure,
} from "@chakra-ui/react";
import { FaWhatsapp } from "react-icons/fa";
import { whatsappWebService } from "../../api/services/whatsappWeb.service";
import { usePermission } from "../../hooks/usePermission";
import { useCustomToast } from "../../hooks/useCustomToast";
import { useConfirm } from "../../shared/doc/useConfirm";
import { CustomButton } from "../../shared/components/forms";

/**
 * The WhatsApp icon of the top bar (WhatsApp Web linked by QR code, run by the backend). Shown only when the server is
 * set to it (WHATSAPP_TRANSPORT=web) and to a user who may change settings. The popup: connect (the QR to scan), then
 * the linked account and disconnect (asks first; logs out). The groups are chosen on the Supplier and Vendor forms.
 */
const answer = (res) => res?.data ?? null;

export default function WhatsAppConnect() {
  const { hasPermission } = usePermission();
  const allowed = hasPermission("inventorySettings_update");
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { showSuccess, showError } = useCustomToast();
  const [confirm, confirmDialog] = useConfirm();
  const [status, setStatus] = useState(null);
  const [problem, setProblem] = useState("");
  // What a click (Connect) was refused with: stays until the next click or until the connection moves on (the status check does not clear it)
  const [actionProblem, setActionProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const next = answer(await whatsappWebService.status());
      if (!alive.current) return;
      setStatus(next);
      setProblem("");
    } catch (error) {
      if (!alive.current) return;
      setProblem(error?.message || "Could not read the WhatsApp status");
    }
  }, []);

  // The icon needs to know once whether it is on; the popup then follows the connection while it is open
  useEffect(() => { if (allowed) load(); }, [allowed, load]);
  useEffect(() => {
    if (!isOpen) return undefined;
    load();
    const timer = setInterval(load, status?.state === "ready" ? 8000 : 2000);
    return () => clearInterval(timer);
  }, [isOpen, status?.state, load]);

  const connect = async () => {
    setBusy(true);
    setActionProblem("");
    try {
      setStatus(answer(await whatsappWebService.connect()));
    } catch (error) {
      setActionProblem(error?.message || "Could not start WhatsApp");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    const yes = await confirm({
      title: "Disconnect WhatsApp?",
      text: "WhatsApp is logged out of this number: messages stop going out until someone scans the code again. The linked device is also removed from the phone.",
      action: "Disconnect",
      danger: true,
    });
    if (!yes) return;
    setBusy(true);
    try {
      setStatus(answer(await whatsappWebService.disconnect()));
      showSuccess("Disconnected", "WhatsApp is logged out of this number");
    } catch (error) {
      showError("Not disconnected", error?.message || "Could not disconnect WhatsApp");
    } finally {
      setBusy(false);
    }
  };

  // The connection moved on (starting, code, connected): an old refusal no longer applies
  useEffect(() => { if (["starting", "qr", "ready"].includes(status?.state)) setActionProblem(""); }, [status?.state]);

  // Nothing for a user who may not use it, or while the server is not set to WhatsApp Web
  if (!allowed || !status?.enabled) return null;

  const state = status.state;
  const connected = state === "ready";

  return (
    <>
      <Box position="relative" display="inline-block">
        <Tooltip label={connected ? "WhatsApp: connected" : "WhatsApp: not connected"} hasArrow>
          <IconButton
            aria-label="WhatsApp"
            icon={<FaWhatsapp />}
            size="sm"
            variant="outline"
            colorScheme="gray"
            borderColor="#4C585B"
            bg="white"
            borderRadius="full"
            color={connected ? "green.500" : "gray.600"}
            onClick={onOpen}
          />
        </Tooltip>
        <Badge
          position="absolute" top="-2px" right="-2px" boxSize="10px" p={0} borderRadius="full" border="1px solid white"
          bg={connected ? "green.400" : "red.400"} aria-hidden="true"
        />
      </Box>

      <Modal isOpen={isOpen} onClose={onClose} isCentered size="md" scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">WhatsApp</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={5}>
            {(actionProblem || problem) && <Text fontSize="sm" color="red.600" mb={3} data-testid="wa-problem">{actionProblem || problem}</Text>}

            {(state === "idle" || state === "failed") && (
              <VStack align="stretch" spacing={3}>
                <Text fontSize="sm">WhatsApp is not connected. Connect it, then scan the code with the phone whose WhatsApp should send the messages (WhatsApp → Linked devices → Link a device).</Text>
                {status.error && <Text fontSize="sm" color="red.600">{status.error}</Text>}
                <Flex><CustomButton onClick={connect} isLoading={busy}>Connect</CustomButton></Flex>
              </VStack>
            )}

            {state === "starting" && (
              <HStack spacing={3} py={4} justify="center"><Spinner size="sm" /><Text fontSize="sm">Starting WhatsApp… this takes a few seconds</Text></HStack>
            )}

            {state === "qr" && (
              <VStack spacing={3} py={1}>
                {status.qrImage
                  ? <Image src={status.qrImage} alt="WhatsApp QR code" boxSize="280px" data-testid="wa-qr" />
                  : <Spinner size="sm" />}
                <Text fontSize="sm" textAlign="center">On the phone: WhatsApp → Linked devices → Link a device, then scan this code.</Text>
                <Text fontSize="xs" color="gray.500" textAlign="center">The code changes every few seconds; this page keeps it up to date.</Text>
              </VStack>
            )}

            {connected && (
              <VStack align="stretch" spacing={4}>
                <Text fontSize="sm" data-testid="wa-account">
                  Connected as <b>{status.account?.name || "WhatsApp"}</b>{status.account?.number ? ` (+${status.account.number})` : ""}
                </Text>
                <Flex justify="flex-end">
                  <CustomButton designType={3} onClick={disconnect} isLoading={busy} style={{ color: "#C53030", borderColor: "#FEB2B2" }}>Disconnect</CustomButton>
                </Flex>
              </VStack>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
      {confirmDialog}
    </>
  );
}
