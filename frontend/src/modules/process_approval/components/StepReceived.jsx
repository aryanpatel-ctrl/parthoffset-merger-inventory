/**
 * A process step's Received (owner 2026-11-05): the plate, block or die coming in is marked here, sent through the app or
 * ordered by phone, which is what Release waits for; a wrong click is taken back with a reason.
 */
import { useState } from "react";
import { Button, HStack, Input, Text} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import apiClient from "../../../api/client";

const WAITING = ["Not Sent", "Sent to Vendor", "Viewed", "Vendor Response Received"];

export default function StepReceived({ path, id, plateStatus, words, vendor, onChange, isReadOnly }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  if (!id || isReadOnly) return null;

  const call = async (action, body) => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/${path}/${id}/${action}`, body);
      onChange(res?.data?.data || res?.data);
      setUndoing(false);
      setReason("");
    } catch (error) {
      toast({ title: "Not done", description: error?.message, status: "error", duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  if (WAITING.includes(plateStatus)) {
    return (
      <HStack mb={2} data-testid="step-received">
        <Text fontSize="xs" color="fg.subtle">Has the {words} come in?</Text>
        <Button size="xs" colorScheme="blue" isLoading={busy} onClick={() => call("mark-received", { vendorName: vendor?._id || vendor || undefined })}>Mark Received</Button>
      </HStack>
    );
  }
  if (plateStatus !== "Done") return null;
  return (
    <HStack mb={2} data-testid="step-received">
      <Text fontSize="xs" color="fg.subtle">Received: {words}.</Text>
      {undoing ? (
        <>
          <Input size="xs" maxW="260px" placeholder="Why take it back?" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why take it back" />
          {reason.trim().length > 0 && reason.trim().length < 5 && <Text fontSize="xs" color="red.500">At least 5 characters.</Text>}
          <Button size="xs" isLoading={busy} isDisabled={reason.trim().length < 5} onClick={() => call("undo-received", { reason })}>Take Back</Button>
        </>
      ) : (
        <Button size="xs" variant="ghost" onClick={() => setUndoing(true)}>Undo</Button>
      )}
    </HStack>
  );
}
