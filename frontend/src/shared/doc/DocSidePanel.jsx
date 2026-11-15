import { useEffect, useState } from "react";
import { Box, Text, Tooltip, VStack } from "@chakra-ui/react";
import { formatDateTime, timeAgo } from "./format.js";

/**
 * Who did what, when: "Created by Ravi · 3 days ago" (12px subtle), absolute time in the tooltip, an optional
 * comment under the line (e.g. the approval comment). Used by DocSidePanel and, below lg, above Activity.
 * @param {Array<{key, text, at?, comment?}>} lines
 */
export function MetaLines({ lines = [] }) {
  const [now, setNow] = useState(Date.now());
  // Keep "x minutes ago" current while the page stays open
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const shown = lines.filter((l) => l && l.text);
  if (!shown.length) return null;
  return (
    <VStack align="stretch" spacing={2}>
      {shown.map((l) => (
        <Box key={l.key || l.text} fontSize="xs" color="fg.subtle" lineHeight="short">
          <Text as="span">{l.text}</Text>
          {l.at && (
            <Tooltip label={formatDateTime(l.at)} openDelay={300}>
              <Text as="span"> · {timeAgo(l.at, { now })}</Text>
            </Tooltip>
          )}
          {l.comment && (
            <Text mt={1} px={2} py={1} border="1px solid" borderColor="border.default" borderRadius="md" color="fg.muted" whiteSpace="pre-wrap" wordBreak="break-word">
              {l.comment}
            </Text>
          )}
        </Box>
      ))}
    </VStack>
  );
}

/**
 * Side panel of a document page (UI standard §3.8), on the left from lg (240px, 1px right border; owner 2026-11-15).
 * Only sections with backend support are rendered; today that is the meta lines (created / submitted /
 * approved / ... by whom and when). Below lg DocPage shows the same lines above Activity instead.
 */
export default function DocSidePanel({ meta = [], children, below = null }) {
  const hasMeta = meta.some((l) => l && l.text);
  if (!hasMeta && !children && !below) return null;
  return (
    <Box
      as="aside"
      display={{ base: "none", lg: "block" }}
      w="240px"
      flexShrink={0}
      borderRight="1px solid"
      borderColor="border.default"
      px={4}
      py={4}
      data-print-hide="true"
    >
      {children}
      {hasMeta && <MetaLines lines={meta} />}
      {/* below: e.g. a document's Connections, under its history lines */}
      {below && <Box mt={hasMeta ? 5 : 0}>{below}</Box>}
    </Box>
  );
}
