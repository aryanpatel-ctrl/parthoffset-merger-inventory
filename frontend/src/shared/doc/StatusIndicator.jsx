import { Box } from "@chakra-ui/react";
import { useErpLook } from "./docLook";
import { getIndicator } from "./statusRegistry.js";

/**
 * The one status pill of a document (UI standard §3.1 / §4.3). Label and colour come only from the
 * status registry (getIndicator), or from `indicator` when the caller already has one.
 *
 *   <StatusIndicator docType="mr" doc={mr} dirty={dirty} size="md" />   document head (dot + label at every width; on a
 *                                                                        phone a long label is cut with "…", title = whole)
 *   <StatusIndicator docType="mr" doc={row} />                          list cell (no dot)
 * maxW: a list whose labels are longer than the compact list pill (e.g. the MR list's "Submitted for approval")
 */
export default function StatusIndicator({ docType, doc, dirty = false, isNew = false, indicator, size = "sm", dot, onClick, maxW }) {
  const erp = useErpLook();
  const ind = indicator || getIndicator(docType, doc, { dirty, isNew });
  if (!ind) return null;
  const head = size === "md";
  // ERPNext's head pill: no dot, 13px, 4.5px 8px, a little apart from the title
  const showDot = dot ?? (head && !erp);
  const c = ind.color || "gray";
  return (
    <Box
      as={onClick ? "button" : "span"}
      type={onClick ? "button" : undefined}
      onClick={onClick}
      display="inline-flex"
      alignItems="center"
      gap="6px"
      h="20px"
      px={erp ? "8px" : 2}
      ml={erp && head ? "4px" : undefined}
      // The header pill shows its whole label ("Replacement expected") where there is room; on a phone it may
      // shrink and cut the label with "…" (title carries the whole of it). List pills stay compact
      maxW={maxW ?? (head ? "none" : "150px")}
      minW={head ? { base: "48px", md: "auto" } : undefined}
      borderRadius="full"
      bg={`indicator.${c}.bg`}
      color={`indicator.${c}.fg`}
      fontSize={erp ? "13px" : "xs"}
      fontWeight="normal"
      lineHeight="20px"
      whiteSpace="nowrap"
      flexShrink={head ? { base: 1, md: 0 } : 0}
      overflow="hidden"
      cursor={onClick ? "pointer" : undefined}
      title={ind.label}
      data-indicator={ind.key || c}
    >
      {showDot && <Box as="span" w="6px" h="6px" borderRadius="full" bg="currentColor" flexShrink={0} role="img" aria-label={ind.label} title={ind.label} />}
      {/* The label is shown at every width (a phone included); a long one ends in "…" */}
      <Box as="span" overflow="hidden" textOverflow="ellipsis" minW={0} aria-hidden={showDot ? true : undefined}>
        {ind.label}
      </Box>
    </Box>
  );
}
