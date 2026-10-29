 import {
  Alert,
  AlertIcon,
  AlertDescription,
  Button,
  HStack,
  Text,
  Box,
  useBreakpointValue,
} from "@chakra-ui/react";
import { MdAdminPanelSettings } from "react-icons/md";
import { useUser } from "../context/UserContext";
import { useNavigate } from "react-router-dom";

/**
 * ImpersonationBanner
 *
 * Shown at the top of the layout whenever a Super Admin is impersonating
 * another user.  Renders nothing when not impersonating.
 */
export default function ImpersonationBanner() {
  const { isImpersonating, impersonationMeta, user, exitImpersonation } =
    useUser();
  const navigate = useNavigate();

  if (!isImpersonating) return null;

  const adminName = impersonationMeta?.adminUser?.name || "Admin";
  const targetName = user?.name || "Unknown";

  return (
    <Box
      w="100%"
      bg="#1BC5BD"
      color="white"
      px={4}
      py={2}
      zIndex={9999}
      position="sticky"
      top={0}
    >
      <HStack justifyContent="space-between" flexWrap="wrap" gap={2}>
        <HStack spacing={2}>
          <MdAdminPanelSettings size={20} />
          <Text fontSize="sm" fontWeight="medium">
            You are logged in as{" "}
            <Text as="span" fontWeight="bold">
              {targetName}
            </Text>
          </Text>
        </HStack>

        <Button
          size="xs"
          bg="white"
          color="#1BC5BD"
          fontWeight="bold"
          _hover={{ bg: "teal.100" }}
          leftIcon={<MdAdminPanelSettings />}
          onClick={() => exitImpersonation(navigate)}
        >
          Return to Admin
        </Button>
      </HStack>
    </Box>
  );
}
