import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Box, Button, Flex, Text } from "@chakra-ui/react";
import DocHeader from "./DocHeader";
import NoticeLine from "./NoticeLine";
import DocTabs from "./DocTabs";
import DocSidePanel, { MetaLines } from "./DocSidePanel";

/** The nearest scrolling ancestor (the app's page area) */
const scrollParentOf = (el) => {
  let node = el?.parentElement;
  while (node && node !== document.body) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return window;
};

const isModS = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S");

/**
 * Document page shell (UI standard §3): sticky head (title, one status pill, actions), at most one notice line,
 * tabs, a side panel on the right from lg, and Activity under the tabs on every tab.
 * Also: mod+S runs the primary action (even while typing); leaving the page while dirty (browser tab, sidebar,
 * back button, a link) asks first.
 *
 * Props: header props (see DocHeader) + notice ({ color, text, segments } or null), stepBar (node: the
 * clickable step bar under the head / notice, user decision 2026-10-16), tabs (see DocTabs),
 * meta (side panel lines, see DocSidePanel), activity (node), dirty.
 */
export default function DocPage({
  title,
  subtitle,
  indicator,
  primaryAction,
  secondaryAction,
  extraActions,
  actionsMenu,
  groups,
  menu,
  onPrint,
  busy,
  notice,
  stepBar,
  tabs,
  meta = [],
  activity,
  // Shown in the side panel under the meta lines (below lg: after them, above Activity), e.g. Connections
  sideBelow = null,
  dirty = false,
  children,
}) {
  const rootRef = useRef(null);
  const [scrolled, setScrolled] = useState(false);

  // Shadow under the sticky head once the page area has scrolled
  useEffect(() => {
    const scroller = scrollParentOf(rootRef.current);
    const onScroll = () => setScrolled((scroller === window ? window.scrollY : scroller.scrollTop) > 0);
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);

  // mod+S: the primary action (Save / Submit / Update / Amend)
  const primaryRef = useRef(primaryAction);
  primaryRef.current = primaryAction;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    const onKey = (e) => {
      if (!isModS(e)) return;
      // A dialog is open: leave its keyboard alone
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      e.preventDefault();
      const p = primaryRef.current;
      if (p && !p.isDisabled && !p.isLoading && !busyRef.current) p.onClick?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Closing / reloading the browser tab with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // Leaving the page inside the app (sidebar, back button, a link) with unsaved changes asks first (§3.11).
  // A change of the query string only (?step=, ?tab=) is not leaving the page.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const leaveRef = useRef(null);

  return (
    <Box ref={rootRef} bg="bg.page" minH="100%">
      <DocHeader
        title={title}
        subtitle={subtitle}
        indicator={indicator}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        extraActions={extraActions}
        actionsMenu={actionsMenu}
        groups={groups}
        menu={menu}
        onPrint={onPrint}
        busy={busy}
        scrolled={scrolled}
      />
      {notice && (
        <Box px={{ base: 2, md: 4 }} pt={3}>
          <NoticeLine notice={notice} />
        </Box>
      )}
      {stepBar && (
        <Box px={{ base: 2, md: 4 }} pt={notice ? 2 : 1}>
          {stepBar}
        </Box>
      )}
      <Flex align="stretch">
        <Box flex="1" minW={0}>
          {children}
          {tabs && <DocTabs tabs={tabs} />}
          {/* Below lg the side panel is hidden: its lines go above Activity */}
          {meta.some((l) => l && l.text) && (
            <Box display={{ base: "block", lg: "none" }} px={{ base: 2, md: 4 }} py={3} borderTop="1px solid" borderColor="border.default">
              <MetaLines lines={meta} />
            </Box>
          )}
          {sideBelow && (
            <Box display={{ base: "block", lg: "none" }} px={{ base: 2, md: 4 }} py={3} borderTop="1px solid" borderColor="border.default">
              {sideBelow}
            </Box>
          )}
          {activity}
        </Box>
        <DocSidePanel meta={meta} below={sideBelow} />
      </Flex>

      <AlertDialog isOpen={blocker.state === "blocked"} leastDestructiveRef={leaveRef} onClose={() => blocker.reset?.()} size="sm">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="md" fontWeight="medium">Discard changes?</AlertDialogHeader>
            <AlertDialogBody>
              <Text fontSize="sm">You have unsaved changes on this document. Leave this page and lose them?</Text>
            </AlertDialogBody>
            <AlertDialogFooter>
              <Button ref={leaveRef} size="sm" variant="secondary" onClick={() => blocker.reset?.()}>Keep editing</Button>
              <Button size="sm" colorScheme="red" ml={2} onClick={() => blocker.proceed?.()}>Discard</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </Box>
  );
}
