/**
 * 404 (no such page) and 403 (no permission) screens inside the admin layout. They used to
 * redirect silently to /admin/profile, which looked like a random jump.
 */

import { Box, Button, Heading, HStack, Icon, Text, VStack } from "@chakra-ui/react";
import { Helmet } from "react-helmet";
import { useLocation, useNavigate } from "react-router-dom";
import { FiArrowLeft, FiHome, FiLock, FiMapPin } from "react-icons/fi";
import { useUser } from "../context/UserContext";

/** The user's home page: the dashboard when they can see it, else their profile */
const useHomePath = () => {
  const { isSuperAdmin, permissionSet } = useUser();
  return isSuperAdmin || permissionSet?.has?.("dashboard_read") ? "/admin/dashboard" : "/admin/profile";
};

function StatusPage({ code, icon, title, message, docTitle }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const home = useHomePath();
  const canGoBack = typeof window !== "undefined" && window.history.length > 1;

  return (
    <Box h="100%" display="flex" alignItems="center" justifyContent="center" p={6}>
      <Helmet>
        <title>{docTitle} | Parthoffset</title>
      </Helmet>
      <VStack
        spacing={4}
        textAlign="center"
        maxW="460px"
        w="100%"
        bg="white"
        border="1px solid"
        borderColor="gray.200"
        borderRadius="md"
        p={8}
      >
        <Box bg="#ECF4FF" borderRadius="full" p={4}>
          <Icon as={icon} boxSize={8} color="#275B9B" />
        </Box>
        <Text fontSize="sm" fontWeight="600" color="gray.400" letterSpacing="wider">
          {code}
        </Text>
        <Heading size="md" color="gray.700">
          {title}
        </Heading>
        <Text fontSize="sm" color="gray.500">
          {message}
        </Text>
        <Text fontSize="xs" color="gray.400" fontFamily="mono" wordBreak="break-all">
          {pathname}
        </Text>
        <HStack spacing={3} pt={2}>
          {canGoBack && (
            <Button size="sm" variant="outline" leftIcon={<FiArrowLeft />} onClick={() => navigate(-1)}>
              Back
            </Button>
          )}
          <Button size="sm" bg="#275B9B" color="white" _hover={{ bg: "#1E4780" }} leftIcon={<FiHome />} onClick={() => navigate(home)}>
            Home
          </Button>
        </HStack>
      </VStack>
    </Box>
  );
}

export function NotFoundPage() {
  return (
    <StatusPage
      code="404"
      icon={FiMapPin}
      title="Page not found"
      message="This page does not exist or has moved. Use the sidebar or search (Ctrl/Cmd + K) to find what you need."
      docTitle="Page not found"
    />
  );
}

export function ForbiddenPage() {
  return (
    <StatusPage
      code="403"
      icon={FiLock}
      title="You don't have access to this page"
      message="Your role does not include permission for this page. Ask an administrator if you need it."
      docTitle="No access"
    />
  );
}
