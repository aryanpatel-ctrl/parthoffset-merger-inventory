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

// Minimum comment lengths match the backend validators (approveSchema / rejectSchema)
const DECISIONS = {
  approve: {
    title: "Approve Material Requisition",
    prompt: "Why is this MR approved? (saved in the review history)",
    placeholder: "e.g. Required for the job, stock checked",
    button: "Approve",
    colorScheme: "green",
    minLength: 3,
  },
  reject: {
    title: "Reject Material Requisition",
    prompt: "Why is this MR rejected? The requester sees this and can revise and resubmit.",
    placeholder: "e.g. Wrong paper GSM, please correct the item",
    button: "Reject",
    colorScheme: "red",
    minLength: 10,
  },
  // A Job Card's MR (its demand), reviewed whole before its stock is held (owner 2026-11-11)
  demand_approve: {
    title: "Approve the Job Card's MR",
    prompt: "Its stock is held for the job from now. A comment is optional.",
    placeholder: "e.g. Quantities and paper checked",
    button: "Approve",
    colorScheme: "green",
    minLength: 0,
  },
  demand_send_back: {
    title: "Send back the Job Card's MR",
    prompt: "Say what to correct on the Job Card. Nothing is held for it; once the Job Card is changed it waits for review again.",
    placeholder: "e.g. Extra sheets too few for the die-cut",
    button: "Send back",
    colorScheme: "red",
    minLength: 3,
  },
  // Per-line review: approve / hold / reject per item (the summary lists what was decided)
  // No comment box (user decision 2026-10-23): the dialog confirms the summary; each item keeps its own reason
  lines: {
    title: "Submit decisions",
    prompt: "Check the decisions and submit. Each item's decision and reason are saved.",
    button: "Submit",
    colorScheme: "blue",
    minLength: 0,
    noComment: true,
  },
  // Approved MR: its held items decided again
  release: {
    title: "Decide held items",
    prompt: "Check the decisions and save. Each item keeps its own reason.",
    button: "Save",
    colorScheme: "blue",
    minLength: 0,
    noComment: true,
  },
};

/**
 * Approve / Reject dialog with a required comment (Inventory > Review).
 * @param {"approve"|"reject"|null} decision - Which dialog to show; null keeps it closed
 * @param {Function} onConfirm - Called with the trimmed comment; may throw to show the error inline
 */
export default function ReviewDecisionDialog({ decision, requisitionNo, isLoading, onConfirm, onClose, summary = "" }) {
  const cancelRef = useRef();
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const config = DECISIONS[decision];

  // Fresh, empty comment every time the dialog opens
  useEffect(() => {
    setComment("");
    setError("");
  }, [decision]);

  if (!config) return null;

  const handleConfirm = async () => {
    const trimmed = comment.trim();
    if (trimmed.length < config.minLength) {
      setError(
        trimmed
          ? `Comment must be at least ${config.minLength} characters`
          : "A comment is required"
      );
      return;
    }
    try {
      await onConfirm(trimmed);
    } catch (err) {
      // Validation failures carry the real reason in data.errors (message is just "Validation failed")
      setError(err?.data?.errors?.[0] || err?.message || "Action failed");
    }
  };

  return (
    <AlertDialog isOpen leastDestructiveRef={cancelRef} onClose={onClose} isCentered size="md">
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="sm" fontWeight="600" py={2} px={3}>
            {config.title}
            {requisitionNo ? ` · ${requisitionNo}` : ""}
          </AlertDialogHeader>
          <AlertDialogBody py={2} px={3}>
            {summary && <Text fontSize="sm" fontWeight="medium" mb={2} data-testid="decision-summary">{summary}</Text>}
            <Text fontSize="xs" mb={2}>{config.prompt}</Text>
            {config.noComment ? (
              error ? <Text fontSize="12px" color="red.500" role="alert">{error}</Text> : null
            ) : (
            <FormControl isInvalid={!!error} isRequired={config.minLength > 0}>
              <Textarea
                size="sm"
                rows={3}
                autoFocus
                placeholder={config.placeholder}
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  if (error) setError("");
                }}
              />
              <FormErrorMessage fontSize="12px" lineHeight="short">{error}</FormErrorMessage>
            </FormControl>
            )}
          </AlertDialogBody>
          <AlertDialogFooter py={2} px={3}>
            <Button ref={cancelRef} onClick={onClose} size="xs" variant="outline" isDisabled={isLoading}>
              Cancel
            </Button>
            <Button colorScheme={config.colorScheme} onClick={handleConfirm} ml={2} size="xs" isLoading={isLoading}>
              {config.button}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
