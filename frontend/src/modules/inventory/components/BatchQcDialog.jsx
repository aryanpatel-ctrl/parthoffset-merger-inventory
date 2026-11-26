import { useEffect, useState } from "react";
import {
  Alert, AlertIcon, Button, FormControl, FormLabel, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Radio, RadioGroup, Stack, Text, Textarea,
} from "@chakra-ui/react";
import { formatDate } from "../../../shared/doc";
import { companyTimeZone } from "../../../utils/companyTime";

const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: companyTimeZone() });

/**
 * A batch's Retest or Extend expiry by QC, from the item page's lot (the owner's list 2026-10-26: "Retest / Extend
 * expiry with a QC result"). Retest: pass gives a new expiry date (and puts back what a failed retest blocked), fail
 * blocks the batch. Extend: a later expiry date with its reason and the QC result. The server checks every rule
 * (dates, a blocked batch is only released by a retest that passes) and says why in its words.
 */
export default function BatchQcDialog({ lot, mode, isOpen, onClose, onConfirm, isLoading }) {
  const [result, setResult] = useState("pass");
  const [newExpiryDate, setNewExpiryDate] = useState("");
  const [inspectedOn, setInspectedOn] = useState(todayIst());
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setResult("pass"); setNewExpiryDate(""); setInspectedOn(todayIst()); setNotes(""); setReason(""); setError("");
  }, [isOpen, mode]);

  const retest = mode === "retest";
  const confirm = async () => {
    setError("");
    if ((!retest || result === "pass") && !newExpiryDate) return setError("Give the new expiry date");
    if (!retest && reason.trim().length < 5) return setError("Write why the expiry is extended (at least 5 characters)");
    if (!retest && !notes.trim()) return setError("Write the QC result the extension rests on");
    const body = retest
      ? { result, newExpiryDate: result === "pass" ? newExpiryDate : null, inspectedOn, notes: notes.trim() || null }
      : { newExpiryDate, reason: reason.trim(), qcResult: notes.trim(), inspectedOn };
    try {
      await onConfirm(body);
    } catch (e) {
      setError(e?.message || "Could not save");
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => !isLoading && onClose()} size="md" isCentered>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">{retest ? "Retest" : "Extend expiry"} · batch {lot?.batchNumber}</ModalHeader>
        <ModalCloseButton isDisabled={isLoading} />
        <ModalBody>
          <Text fontSize="sm" color="fg.muted" mb={3}>
            {lot?.location?.name ? `In ${lot.location.name}. ` : ""}Expires {lot?.expiryDate ? formatDate(lot.expiryDate) : "—"}.
            {!retest ? " The new date must be later than the one it has."
              : lot?.batchStatus === "blocked" ? " Blocked by a failed retest: a pass gives it a new expiry date and puts back in usable stock what that retest blocked."
                : " A pass gives it a new expiry date; a fail blocks the batch (its stock waits to be scrapped or retested)."}
          </Text>
          {retest && (
            <FormControl mb={3}>
              <FormLabel fontSize="sm">Result</FormLabel>
              <RadioGroup value={result} onChange={setResult}>
                <Stack direction="row" spacing={6}>
                  <Radio value="pass">Passed</Radio>
                  <Radio value="fail">Failed</Radio>
                </Stack>
              </RadioGroup>
            </FormControl>
          )}
          {(!retest || result === "pass") && (
            <FormControl mb={3} isRequired>
              <FormLabel fontSize="sm">New expiry date</FormLabel>
              <Input type="date" size="sm" aria-label="New expiry date" value={newExpiryDate} onChange={(e) => setNewExpiryDate(e.target.value)} />
            </FormControl>
          )}
          {!retest && (
            <FormControl mb={3} isRequired>
              <FormLabel fontSize="sm">Why it is extended</FormLabel>
              <Input size="sm" aria-label="Extension reason" placeholder="e.g. supplier confirmed a 6-month shelf life" value={reason} onChange={(e) => setReason(e.target.value)} />
            </FormControl>
          )}
          <FormControl mb={3}>
            <FormLabel fontSize="sm">QC date</FormLabel>
            <Input type="date" size="sm" aria-label="QC date" max={todayIst()} value={inspectedOn} onChange={(e) => setInspectedOn(e.target.value)} />
          </FormControl>
          <FormControl isRequired={!retest}>
            <FormLabel fontSize="sm">{retest ? "Notes" : "QC result"}</FormLabel>
            <Textarea size="sm" rows={2} aria-label={retest ? "Retest notes" : "QC result"} placeholder={retest ? "e.g. viscosity within limits" : "e.g. viscosity 18 s, within 16–20 s"} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </FormControl>
          {error && <Alert status="error" mt={3} fontSize="sm"><AlertIcon />{error}</Alert>}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={isLoading}>Back</Button>
          <Button size="sm" colorScheme="blue" onClick={confirm} isLoading={isLoading}>{retest ? "Save retest" : "Extend expiry"}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
