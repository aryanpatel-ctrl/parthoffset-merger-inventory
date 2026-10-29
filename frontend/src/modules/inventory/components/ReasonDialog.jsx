import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Button,
  FormControl,
  FormErrorMessage,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { getErrorMessage } from "../../../api/query";

/**
 * Confirm dialog with a required reason (cancel a posted GRN / issued MI / posted adjustment, a purchase
 * return...). Same look as ReviewDecisionDialog.
 *
 * @param {boolean} isOpen
 * @param {string} title - e.g. "Cancel GRN-2026-0004?"
 * @param {string|ReactNode} prompt - what happens when confirmed
 * @param {string} placeholder
 * @param {string} confirmLabel - e.g. "Cancel GRN"
 * @param {string} closeLabel - e.g. "Keep GRN"
 * @param {string} colorScheme
 * @param {number} minLength - minimum reason length (0: reason optional)
 * @param {ReactNode} children - extra inputs shown above the reason (e.g. kept / scrapped)
 * @param {Function} validate - () => error message | "" for the extra inputs
 * @param {Function} onConfirm - async (reason) => void; throw to show the error in the dialog
 * @param {Function} onClose
 * @param {boolean} isLoading
 */
export default function ReasonDialog({
  isOpen,
  title,
  prompt,
  placeholder = "Reason",
  confirmLabel = "Confirm",
  closeLabel = "Back",
  colorScheme = "red",
  minLength = 5,
  children = null,
  validate = null,
  onConfirm,
  onClose,
  isLoading = false,
}) {
  const cancelRef = useRef();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  // Fresh, empty reason every time the dialog opens
  useEffect(() => {
    if (isOpen) {
      setReason("");
      setError("");
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    const trimmed = reason.trim();
    if (minLength > 0 && trimmed.length < minLength) {
      setError(trimmed ? `Reason must be at least ${minLength} characters` : "A reason is required");
      return;
    }
    const extraError = validate?.();
    if (extraError) {
      setError(extraError);
      return;
    }
    try {
      await onConfirm(trimmed);
    } catch (err) {
      // Validation failures carry the real reason in data.errors (message is just "Validation failed")
      setError(err?.data?.errors?.[0]?.message || err?.data?.errors?.[0] || getErrorMessage(err, "Action failed"));
    }
  };

  const close = () => {
    if (!isLoading) onClose();
  };

  return (
    <AlertDialog isOpen leastDestructiveRef={cancelRef} onClose={close} isCentered size="md">
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="sm" fontWeight="600" py={2} px={3}>
            {title}
          </AlertDialogHeader>
          <AlertDialogBody py={2} px={3}>
            {prompt && (typeof prompt === "string" ? <Text fontSize="xs" mb={2}>{prompt}</Text> : prompt)}
            {children}
            <FormControl isInvalid={!!error} isRequired={minLength > 0}>
              <Textarea
                size="sm"
                rows={3}
                autoFocus
                maxLength={500}
                placeholder={placeholder}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (error) setError("");
                }}
              />
              <FormErrorMessage fontSize="12px" lineHeight="short">{error}</FormErrorMessage>
            </FormControl>
          </AlertDialogBody>
          <AlertDialogFooter py={2} px={3}>
            <Button ref={cancelRef} onClick={close} size="xs" variant="outline" isDisabled={isLoading}>
              {closeLabel}
            </Button>
            <Button colorScheme={colorScheme} onClick={handleConfirm} ml={2} size="xs" isLoading={isLoading}>
              {confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
