/**
 * Ask the user to confirm, from anywhere in a page's code (owner 2026-11-09: one confirm dialog for every page, as
 * Fiori's message box: the question, the action word and Cancel; the safe choice is the default).
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (await confirm({ title: "Take it again?", text: "OR-1 already has this product on PO 77.", action: "Take it again" })) …
 *   return <>{…}{confirmDialog}</>;
 */
import { useCallback, useRef, useState } from "react";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Button, Text } from "@chakra-ui/react";

export function useConfirm() {
  const [asked, setAsked] = useState(null);
  const answer = useRef(null);
  const cancelRef = useRef(null);
  const confirm = useCallback((question) => new Promise((resolve) => {
    answer.current = resolve;
    setAsked(question);
  }), []);
  const close = (yes) => {
    answer.current?.(yes);
    answer.current = null;
    setAsked(null);
  };
  const dialog = (
    <AlertDialog isOpen={!!asked} leastDestructiveRef={cancelRef} onClose={() => close(false)} isCentered size="md">
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="md">{asked?.title}</AlertDialogHeader>
          <AlertDialogBody><Text fontSize="sm">{asked?.text}</Text></AlertDialogBody>
          <AlertDialogFooter gap={2}>
            <Button ref={cancelRef} size="sm" variant="secondary" onClick={() => close(false)}>{asked?.cancel || "Cancel"}</Button>
            <Button size="sm" variant={asked?.danger ? "danger" : "primary"} onClick={() => close(true)}>{asked?.action || "Confirm"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
  return [confirm, dialog];
}
