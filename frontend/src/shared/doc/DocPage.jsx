import { useEffect, useRef, useState } from "react";
import { Box, Flex } from "@chakra-ui/react";
import { useLeaveGuard, useSaveKey } from "./useLeaveGuard";
import DocHeader from "./DocHeader";
import NoticeLine from "./NoticeLine";
import DocTabs from "./DocTabs";
import ErpFormPage from "../erp/ErpFormPage";
import { TEXT_TONE } from "../erp/erpTokens";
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

/**
 * Document page shell (UI standard §3): sticky head (title, one status pill, actions), at most one notice line,
 * tabs, a side panel on the right from lg (owner 2026-11-16: a document's connections on the right, as the manufacturing
 * screens), and Activity under the tabs on every tab.
 * Also: mod+S saves (the primary action) while the page has unsaved edits (dirty), even while typing, and does nothing
 * else: a workflow step (Complete, Approve, Release, Send) is never run by a keystroke (owner 2026-11-09); leaving the
 * page while dirty (browser tab, sidebar, back button, a link) asks first.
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
  // look="erp": ERPNext's desk look (shared/erp/ErpFormPage.jsx), with its breadcrumbs, its steps as the tab strip
  // (steps: a node, in place of stepBar) and the document's title for the sidebar (docName)
  look = "default",
  breadcrumbs,
  steps,
  docName,
  // look="erp": false leaves out the right sidebar
  sidebar = true,
  // look="erp": the connected documents as ERPNext's form dashboard, on top of the form
  dashboard = null,
  // The owner's text colour (#4A5568) for this page's text, in place of the theme's #383838 (owner 2026-11-16: the MR page)
  textTone = false,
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

  // mod+S: the primary action while there are edits to save (Save / Update / Amend), never a workflow step
  useSaveKey(() => primaryAction?.onClick?.(), {
    when: () => dirty && !!primaryAction && !primaryAction.isDisabled && !primaryAction.isLoading && !busy,
  });
  // Leaving the page with unsaved changes asks first (§3.11)
  const leaveDialog = useLeaveGuard(dirty, { text: "You have unsaved changes on this document. Leave this page and lose them?" });

  if (look === "erp") {
    return (
      <Box ref={rootRef}>
        <ErpFormPage title={title} subtitle={subtitle} docName={docName} breadcrumbs={breadcrumbs} indicator={indicator} primaryAction={primaryAction}
          secondaryAction={secondaryAction} extraActions={extraActions} actionsMenu={actionsMenu} groups={groups} menu={menu} onPrint={onPrint} busy={busy}
          notice={notice} steps={steps ?? stepBar} tabs={tabs} meta={meta} sideBelow={sideBelow} activity={activity} sidebar={sidebar} dashboard={dashboard}>
          {children}
        </ErpFormPage>
        {leaveDialog}
      </Box>
    );
  }

  return (
    <Box ref={rootRef} bg="bg.page" minH="100%" sx={textTone ? TEXT_TONE : undefined}>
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

      {leaveDialog}
    </Box>
  );
}
