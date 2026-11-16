import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, FormControl, FormErrorMessage, FormLabel, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text } from "@chakra-ui/react";
import { setSignInAgain } from "../client";
import { authService } from "../services/auth.service";
import { STORAGE_KEYS } from "../../config/constants";
import { getErrorMessage } from "./queryClient";

/** Where the browser is, when it says (sign-in may need it: the backend decides per user, as the sign-in page) */
const geoCoords = () => new Promise((resolve) => {
  if (typeof navigator === "undefined" || !navigator.geolocation) { resolve(null); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => resolve({ latitude: pos.coords?.latitude, longitude: pos.coords?.longitude, accuracy: pos.coords?.accuracy }),
    () => resolve(null),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
  );
});

const signedInAs = () => {
  try {
    const u = JSON.parse(localStorage.getItem(STORAGE_KEYS.USER_DATA) || "null");
    return u?.userName || u?.user_name || "";
  } catch {
    return "";
  }
};

/**
 * The session ended while a page was open (Frappe: handle_session_expired opens a login dialog over the page): sign in
 * again here, as the same person, and carry on; what is typed on the page stays (nothing is left or reloaded). Signed in
 * as someone else, the page is read again for them. A sign-in that needs more (a new password) goes to the sign-in page
 */
export default function SignInAgainDialog() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [userName, setUserName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSignInAgain(true);
    const onExpired = () => {
      setUserName(signedInAs());
      setPassword("");
      setError("");
      setOpen(true);
    };
    window.addEventListener("auth:expired", onExpired);
    return () => { setSignInAgain(false); window.removeEventListener("auth:expired", onExpired); };
  }, []);

  const toSignInPage = () => {
    localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER_DATA);
    window.location.href = "/admin/sign-in";
  };
  const signIn = async () => {
    if (!userName.trim() || !password) { setError("Enter your user name and password"); return; }
    const was = signedInAs();
    setBusy(true);
    setError("");
    try {
      const coords = await geoCoords();
      const res = await authService.login({ userName: userName.trim(), password, ...(coords ?? {}) });
      if (res?.requirePasswordChange || !res?.status) { toSignInPage(); return; }
      setOpen(false);
      if (was && was.toLowerCase() !== userName.trim().toLowerCase()) { window.location.reload(); return; }
      // The same person: the page's reads are fresh again, what is typed stays
      queryClient.invalidateQueries();
    } catch (err) {
      setError(getErrorMessage(err, "Not signed in"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={() => {}} closeOnOverlayClick={false} closeOnEsc={false} isCentered size="sm">
      <ModalOverlay />
      <ModalContent data-testid="sign-in-again">
        <ModalHeader fontSize="md">Signed out</ModalHeader>
        <ModalBody>
          <Text fontSize="sm" color="fg.muted" mb={4}>Your session ended. Sign in again to carry on: what you typed on this page is kept.</Text>
          <FormControl mb={3}>
            <FormLabel fontSize="xs" color="fg.subtle" mb={1}>User name</FormLabel>
            <Input size="sm" value={userName} onChange={(e) => setUserName(e.target.value)} autoComplete="username" aria-label="User name" />
          </FormControl>
          <FormControl isInvalid={!!error}>
            <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Password</FormLabel>
            <Input size="sm" type="password" value={password} autoFocus onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && signIn()} autoComplete="current-password" aria-label="Password" />
            <FormErrorMessage fontSize="xs">{error}</FormErrorMessage>
          </FormControl>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={toSignInPage}>Go to the sign-in page</Button>
          <Button size="sm" variant="primary" onClick={signIn} isLoading={busy}>Sign in</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
