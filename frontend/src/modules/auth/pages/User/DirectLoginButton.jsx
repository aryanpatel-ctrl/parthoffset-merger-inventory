import { useState } from "react";
import {
  Tooltip,
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  Button,
  Text,
  useDisclosure,
} from "@chakra-ui/react";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { MdSwitchAccount } from "react-icons/md";
import { useRef } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import { authService } from "../../../../api/services";
import { useNavigate } from "react-router-dom";
import CustomIconButton from "../../../../shared/components/forms/CustomIconButton";

/**
 * DirectLoginButton — shown in the User table Actions column.
 *
 * Visibility rules (the server decides who may impersonate; here the button is hidden for rows that cannot be signed in as):
 *  • Hidden for a deactivated user (status 0, or 2 in older data)
 *  • Hidden for yourself and for a Super Admin
 */
export default function DirectLoginButton({ targetUser }) {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const cancelRef = useRef();
  const { showError } = useCustomToast();
  const navigate = useNavigate();
  const { startImpersonation, user: currentUser } = useUser();
  const [isLoading, setIsLoading] = useState(false);

  // Hide for deactivated users
  if ([0, 2].includes(Number(targetUser?.status))) return null;

  // Hide if trying to impersonate yourself
  if (String(targetUser?._id) === String(currentUser?._id)) return null;

  // Hide if target user is a Super Admin
  // The server marks the system's Super Admin role (owner 2026-11-21: never its name)
  const targetIsSuperAdmin = !!targetUser?.isSuperAdmin || !!targetUser?.roles?.some((role) => typeof role === "object" && role?.isSuperAdmin);
  if (targetIsSuperAdmin) return null;

  const handleImpersonate = async () => {
    setIsLoading(true);
    try {
      const response = await authService.impersonate(targetUser._id);

      // Note: Backend returns token/user at root level, not inside 'data'
      if (response?.status && response?.token) {
        const { token, user: impersonatedUser, impersonatedBy } = response;

        // Switch session
        startImpersonation(token, impersonatedUser, impersonatedBy);

        // Redirect to dashboard as the impersonated user
        setTimeout(() => {
          window.location.href = "/admin/dashboard";
        }, 500);
      }
    } catch (err) {
      showError("Impersonation failed", err?.message || "Something went wrong.");
    } finally {
      setIsLoading(false);
      onClose();
    }
  };

  return (
    <>
      <Tooltip
        label="Login as this user"
        closeOnClick
        shouldWrapChildren
        isFocusable={false}
        closeOnPointerDown
      >
        <CustomIconButton
          designType={3}
          icon={<MdSwitchAccount color="#1BC5BD" />}
          onClick={onOpen}
          aria-label="Direct Login"
          size="xs"
          isLoading={isLoading}
        />
      </Tooltip>

      {/* Confirmation dialog */}
      <AlertDialog
        isOpen={isOpen}
        leastDestructiveRef={cancelRef}
        onClose={onClose}
        isCentered
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              Direct Login
            </AlertDialogHeader>

            <AlertDialogBody>
              <Text>
                You are about to login as{" "}
                <Text as="span" fontWeight="bold" color="#1BC5BD">
                  {targetUser?.name}
                </Text>{" "}
                ({targetUser?.userName}).
              </Text>
              <Text mt={2} fontSize="sm" color="gray.500">
                You can return to your admin session at any time using the
                banner at the top of the screen.
              </Text>
            </AlertDialogBody>

            <AlertDialogFooter gap={3}>
              <Button ref={cancelRef} onClick={onClose} variant="outline" size="sm">
                Cancel
              </Button>
              <Button
                colorScheme="teal"
                onClick={handleImpersonate}
                isLoading={isLoading}
                loadingText="Switching..."
                size="sm"
              >
                Continue
              </Button>

            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
}
