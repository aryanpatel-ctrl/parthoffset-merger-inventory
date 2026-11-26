import {
  Box,
  Grid,
  GridItem,
  useBreakpointValue,
  Text,
  useDisclosure,
  IconButton,
  Flex,
} from "@chakra-ui/react";
import { BiMenu } from "react-icons/bi";
import Navbar from "../components/topbar/Navbar";
import Breadcumb from "../components/topbar/Breadcumb";
import RegistryPageTitle from "../navigation/RegistryPageTitle";
import AdminRoutes from "../Admin.Routes";
import { useIconOnly } from "../context/IconOnlyContext";
import { Suspense, memo, useCallback, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import ImpersonationBanner from "../components/ImpersonationBanner";
import { PageLoader } from "../utils/lazyLoad.jsx";
import ErrorBoundary from "../../components/feedback/ErrorBoundary";
import { NavProgress } from "../navigation/NavigationPending";
import { useScrollMemory } from "../navigation/scrollMemory";
import useCompanyProfile from "../../hooks/useCompanyProfile";

/**
 * The page area. Navigations are transitions (React Router), so while the next page's code loads
 * the current page stays on screen (with the top progress bar) — the Suspense spinner only shows
 * on the very first load. A page that crashes shows an error with Retry inside the layout (the
 * sidebar keeps working), and the error clears when another page is opened.
 */
function PageArea() {
  const { pathname, search } = useLocation();
  const navigationType = useNavigationType();
  const scrollRef = useRef(null);

  // One scroll box for every page: Back returns to where you were, a new page starts at the top,
  // and a list updating its own URL (replace) keeps the position
  const decide = useCallback(
    (_key, prevKey) => {
      if (prevKey === null) return "keep"; // first load: the browser's own position
      if (navigationType === "POP") return "restore";
      if (navigationType === "REPLACE") return "keep";
      return "top";
    },
    [navigationType]
  );
  useScrollMemory(scrollRef, `${pathname}${search}`, { onKeyChange: decide });

  return (
    <Box ref={scrollRef} flex="1" overflowY="auto">
      <ErrorBoundary resetKey={pathname}>
        {/* One boundary for every lazy page: spinner fills the content area only */}
        <Suspense fallback={<PageLoader />}>
          <AdminRoutes />
        </Suspense>
      </ErrorBoundary>
    </Box>
  );
}

// No props from above: a navigation re-renders only what reads the location (page area,
// breadcrumb, sidebar items), not the whole shell
export const MasterLayout = memo(function MasterLayout() {
  // The company's profile once at start: its time zone is every screen's "today" (utils/companyTime; owner 2026-11-22)
  useCompanyProfile();
  const columnWidth = useBreakpointValue({ base: "50px", md: "200px" });
  // The mobile drawer copy of the sidebar is only mounted below md (desktop uses the grid sidebar)
  const isBelowMd = useBreakpointValue({ base: true, md: false }, { ssr: false });
  const { iconOnly } = useIconOnly();
  const { isOpen, onOpen, onClose } = useDisclosure();

  const sidebarWidth = iconOnly ? "50px" : columnWidth;

  return (
    <Box bg="#ECF4FF" w="100vw" h="100vh" overflow="hidden" _print={{ h: "auto", w: "auto", overflow: "visible", bg: "white" }}>
      <NavProgress />
      <ImpersonationBanner />
      <Grid
        h="100%"
        _print={{ h: "auto", display: "block" }}
        gap={0}
        templateAreas={{
          base: `"topbar" "main"`,
          md: `"sidebar topbar" "sidebar main"`,
        }}
        templateColumns={{
          base: "1fr",
          md: `${sidebarWidth} 1fr`,
        }}
        templateRows={{
          base: "50px 1fr",
          md: "50px 1fr",
        }}
      >
        {/* Sidebar for md+ */}
        <GridItem
          area="sidebar"
          bg="white"
          position="relative"
          zIndex={10}
          display={{ base: "none", md: "block" }}
           data-print-hide="true"
        >
          <Navbar isOpen={isOpen} onClose={onClose} />
        </GridItem>

        {/* Topbar */}
        <GridItem area="topbar" data-print-hide="true">
          <Flex
            h="50px"
            mx={2}
            my={1}
            alignItems="center"
            bg="white"
            borderRadius={"md"}
            justifyContent="space-between"
          >
            {/* Hamburger icon for mobile */}
            <IconButton
              aria-label="Open menu"
              icon={<BiMenu />}
              size="md"
              fontSize="24px"
              onClick={onOpen}
              display={{ base: "inline-flex", md: "none" }}
              variant="ghost"
            />

            {/* Breadcrumb - Desktop only */}
            <Box flex="1" ps={{ base: 0, md: 2 }}>
              <Breadcumb />
            </Box>
            {/* Browser-tab title of Inventory pages (same source as the breadcrumb) */}
            <RegistryPageTitle />
          </Flex>
        </GridItem>

        {/* Main Content */}
        <GridItem
          area="main"
          p={2}
          overflow="hidden"
          _print={{ display: "block", p: 0, m: 0, overflow: "visible" }}
        >
          <Box
            bg="white"
            borderRadius="md"
            p={2}
            h="100%"
            display="flex"
            flexDirection="column"
          >
            <PageArea />
            <Box data-print-hide="true" mt={0} textAlign="center" fontSize="sm" color="#B5B5C3">
              {new Date().getFullYear()}©{" "}
              <Text as="span" fontWeight="bold" color="#7E8299">
                Parthoffset
              </Text>
            </Box>
          </Box>
        </GridItem>
      </Grid>

      {/* Drawer injected through Navbar in mobile (not mounted on desktop) */}
      {isBelowMd && (
        <Box data-print-hide="true">
          <Navbar
            isOpen={isOpen}
            onClose={onClose}
            isMobile
          />
        </Box>
      )}
    </Box>
  );
});

export default MasterLayout;
