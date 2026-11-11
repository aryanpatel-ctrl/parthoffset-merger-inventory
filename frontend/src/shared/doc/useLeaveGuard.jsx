/**
 * Leaving a page with unsaved edits asks first, and mod+S saves (owner 2026-11-10: one guard for document pages and
 * forms; it was written once inside DocPage and missing from every form).
 *
 *   const leaveDialog = useLeaveGuard(dirty, { passing: () => savingRef.current });
 *   useSaveKey(() => save(), { when: () => dirty && !busy });
 *
 * useLeaveGuard: closing or reloading the tab asks (the browser's own prompt); leaving inside the app (sidebar, Back, a
 * link) shows "Discard changes?". A change of the query string only (?tab=, ?step=) is not leaving. `passing()` true
 * lets a navigation through unasked: the save's own "go to the document" after it is saved.
 * useSaveKey: mod+S runs save() when `when()` is true, even while typing, and never while a dialog is open. It is
 * only ever a Save: a workflow step (Complete, Approve, Release, Send) is never run by a keystroke (owner 2026-11-09).
 */
import { useEffect, useRef } from "react";
import { useBlocker } from "react-router-dom";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Button, Text } from "@chakra-ui/react";

export const isModS = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S");

// A dialog showing: a closed Chakra popover stays in the page as a hidden role=dialog, and is not one
const shown = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : el.getClientRects().length > 0);
const dialogOpen = () => [...document.querySelectorAll("[role=dialog], [role=alertdialog]")].some(shown);

export function useLeaveGuard(dirty, { passing, text = "You have unsaved changes. Leave this page and lose them?" } = {}) {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const passingRef = useRef(passing);
  passingRef.current = passing;

  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirtyRef.current && !passingRef.current?.() && currentLocation.pathname !== nextLocation.pathname);
  const keepRef = useRef(null);

  return (
    <AlertDialog isOpen={blocker.state === "blocked"} leastDestructiveRef={keepRef} onClose={() => blocker.reset?.()} size="sm" isCentered>
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="md" fontWeight="medium">Discard changes?</AlertDialogHeader>
          <AlertDialogBody><Text fontSize="sm">{text}</Text></AlertDialogBody>
          <AlertDialogFooter gap={2}>
            <Button ref={keepRef} size="sm" variant="secondary" onClick={() => blocker.reset?.()}>Keep editing</Button>
            <Button size="sm" variant="danger" onClick={() => blocker.proceed?.()}>Discard</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}

export function useSaveKey(save, { when }) {
  const saveRef = useRef(save);
  saveRef.current = save;
  const whenRef = useRef(when);
  whenRef.current = when;
  useEffect(() => {
    const onKey = (e) => {
      if (!isModS(e) || dialogOpen()) return;
      e.preventDefault();
      if (whenRef.current?.()) saveRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
