/**
 * "Document was modified after you opened it" (#63). api/client.js raises `doc:version-conflict` when the server
 * answers 409 VERSION_CONFLICT; this dialog offers Reload only (no overwrite), as ERPNext does.
 */
import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Button, Text } from "@chakra-ui/react";

export default function VersionConflictDialog() {
  const [message, setMessage] = useState(null);
  const cancelRef = useRef();

  useEffect(() => {
    const onConflict = (e) => setMessage(e.detail?.message || "This document was changed by someone else after you opened it.");
    window.addEventListener("doc:version-conflict", onConflict);
    return () => window.removeEventListener("doc:version-conflict", onConflict);
  }, []);

  return (
    <AlertDialog isOpen={!!message} leastDestructiveRef={cancelRef} onClose={() => setMessage(null)} isCentered>
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="md" py={3}>Changed by someone else</AlertDialogHeader>
          <AlertDialogBody>
            <Text fontSize="sm">{message}</Text>
            <Text fontSize="sm" color="fg.subtle" mt={2}>Your edits were not saved. Reload to see the latest version, then make your change again.</Text>
          </AlertDialogBody>
          <AlertDialogFooter py={2}>
            <Button ref={cancelRef} size="sm" variant="outline" onClick={() => setMessage(null)}>Close</Button>
            <Button size="sm" colorScheme="blue" ml={2} onClick={() => window.location.reload()}>Reload</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
