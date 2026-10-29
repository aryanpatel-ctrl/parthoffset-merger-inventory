import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { Box, Tab, TabList, TabPanel, TabPanels, Tabs } from "@chakra-ui/react";

/**
 * Document tabs (UI standard §3.3): Details first, Connections last; empty (hidden) tabs are not rendered and
 * with a single tab there is no tab bar at all. The active tab lives in the URL (?tab=connections) so reload
 * and Back keep it. The tab bar sticks under the 48px page head.
 *
 * @param {Array<{key, label, content, hidden?}>} tabs
 */
export default function DocTabs({ tabs, stickyTop = "48px" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const shown = (tabs || []).filter((t) => t && !t.hidden);
  const requested = searchParams.get("tab");
  const index = Math.max(0, shown.findIndex((t) => t.key === requested));

  const select = useCallback((i) => {
    const key = shown[i]?.key;
    const next = new URLSearchParams(window.location.search);
    if (!key || i === 0) next.delete("tab");
    else next.set("tab", key);
    setSearchParams(next, { replace: true });
  }, [shown, setSearchParams]);

  if (shown.length === 0) return null;
  if (shown.length === 1) return <Box>{shown[0].content}</Box>;

  return (
    <Tabs index={index} onChange={select} isLazy lazyBehavior="keepMounted" variant="line">
      <TabList
        position="sticky"
        top={stickyTop}
        zIndex={5}
        bg="bg.page"
        px={{ base: 2, md: 4 }}
        overflowX="auto"
        overflowY="hidden"
        data-print-hide="true"
      >
        {shown.map((t) => (
          <Tab key={t.key} whiteSpace="nowrap">{t.label}</Tab>
        ))}
      </TabList>
      <TabPanels>
        {shown.map((t) => (
          <TabPanel key={t.key} p={0}>{t.content}</TabPanel>
        ))}
      </TabPanels>
    </Tabs>
  );
}
