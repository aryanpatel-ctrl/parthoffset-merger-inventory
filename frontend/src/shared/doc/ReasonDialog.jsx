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
import { getErrorMessage } from "../../api/query";

/**
 * The one confirm dialog with a reason (owner 2026-11-09: one component for the pattern): cancel a document, put a job
 * on hold, reopen a Job Sheet… It keeps its own busy state while the action runs, so it can't be
 * confirmed twice or closed half way; it says how long the reason must be; the server's refusal shows in it.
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
 * @param {boolean} hideReason - only the extra inputs, no text asked
 * @param {string} size - the dialog's width (md; a wider one for a table of figures)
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
  hideReason = false,
  size = "md",
}) {
  const cancelRef = useRef();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = isLoading || sending;

  // Fresh, empty reason every time the dialog opens
  useEffect(() => {
    if (isOpen) {
      setReason("");
      setError("");
      setSending(false);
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
    if (busy) return;
    setSending(true);
    try {
      await onConfirm(trimmed);
    } catch (err) {
      // The server's reason, shown in the dialog (getErrorMessage reads a validation refusal's first field too)
      setError(getErrorMessage(err, "Not done"));
    } finally {
      setSending(false);
    }
  };

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <AlertDialog isOpen leastDestructiveRef={cancelRef} onClose={close} isCentered size={size}>
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="sm" fontWeight="600" py={2} px={3}>
            {title}
          </AlertDialogHeader>
          <AlertDialogBody py={2} px={3}>
            {prompt && (typeof prompt === "string" ? <Text fontSize="xs" mb={2}>{prompt}</Text> : prompt)}
            {children}
            <FormControl isInvalid={!!error} isRequired={minLength > 0}>
              {!hideReason && <Textarea
                size="sm"
                rows={3}
                autoFocus
                maxLength={500}
                placeholder={placeholder}
                aria-label="Reason"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (error) setError("");
                }}
              />}
              {!error && minLength > 0 && <Text mt={1} fontSize="xs" color="fg.subtle">{`At least ${minLength} characters`}</Text>}
              <FormErrorMessage fontSize="12px" lineHeight="short">{error}</FormErrorMessage>
            </FormControl>
          </AlertDialogBody>
          <AlertDialogFooter py={2} px={3}>
            <Button ref={cancelRef} onClick={close} size="sm" variant="secondary" isDisabled={busy}>
              {closeLabel}
            </Button>
            <Button colorScheme={colorScheme} onClick={handleConfirm} ml={2} size="sm" isLoading={busy}>
              {confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
