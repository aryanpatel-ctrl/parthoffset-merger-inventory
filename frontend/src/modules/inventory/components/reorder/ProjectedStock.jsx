/**
 * Projected stock of an item (backend services/projectedStock.service.js, user decision 2026-10-26), as the screens
 * show it:
 *   projected = on hand + on order + in RFQ + requested (what MRs still buy: advance MRs, approved MRs' shortfall)
 *               − wanted by approved MRs
 * MRs waiting for approval are shown, not subtracted. Every figure is in the item's stock unit and comes with the
 * documents behind it ({ number, qty }).
 *
 *   <ProjectedBreakdown p={breakdown} unit="Sheets" />   the figures with their documents (tooltips, item page)
 *   <ProjectedHint line={mrLine} excludeMrId={mrId} />    "Free 4 · Coming 7.6 · Projected 11.6 Ream" under a quantity
 */
import { Box, HStack, Text, Tooltip, VStack } from "@chakra-ui/react";
import { formatNumber, formatQty } from "../../../../shared/doc";
import { breakdownRows, docLabel, projectedParamsOf, useProjectedStock } from "./projectedQuery";

const docsText = (docs = []) => docs.map((d) => `${docLabel(d)} (${formatNumber(d.qty)})`).join(", ");

/**
 * The figures with their documents. frozen: saved with a review decision (numbers only, "at review")
 */
export function ProjectedBreakdown({ p, unit = "", frozen = false, title = "Projected stock" }) {
  if (!p) return null;
  const q = (v) => formatQty(v || 0, unit) || `0 ${unit}`.trim();
  return (
    <VStack align="stretch" spacing={0.5} fontSize="xs" minW="240px" data-testid="projected-breakdown">
      <Text fontWeight="semibold">{title}{frozen ? " (at review)" : ""}</Text>
      {breakdownRows(p).map(([label, value, docs]) => (
        <Box key={label}>
          <HStack justify="space-between" spacing={4}>
            <Text>{label}</Text>
            <Text sx={{ fontVariantNumeric: "tabular-nums" }}>{q(value)}</Text>
          </HStack>
          {!frozen && docs?.length > 0 && <Text opacity={0.8} pl={2}>{docsText(docs)}</Text>}
        </Box>
      ))}
      <HStack justify="space-between" spacing={4} borderTop="1px solid" borderColor="whiteAlpha.500" pt={0.5} mt={0.5}>
        <Text fontWeight="semibold">Projected</Text>
        <Text fontWeight="semibold" sx={{ fontVariantNumeric: "tabular-nums" }}>{q(p.projected)}</Text>
      </HStack>
      <Text opacity={0.8}>on hand + on order + in RFQ + requested − wanted</Text>
    </VStack>
  );
}

/** One figure with its documents on hover (Low stock columns) */
export function FigureWithDocs({ value, docs = [], unit = "", note = "", color, fontWeight }) {
  const text = <Text as="span" color={color} fontWeight={fontWeight} sx={{ fontVariantNumeric: "tabular-nums" }}>{formatNumber(value || 0) || "0"}</Text>;
  if (!docs?.length && !note) return text;
  return (
    <Tooltip
      hasArrow
      placement="top"
      label={(
        <Box fontSize="xs">
          {note && <Text mb={docs?.length ? 1 : 0}>{note}</Text>}
          {(docs || []).map((d) => <Text key={d._id}>{docLabel(d)}: {formatQty(d.qty, unit)}</Text>)}
        </Box>
      )}
    >
      <Box as="span" borderBottom="1px dotted" borderColor="currentColor" cursor="help">{text}</Box>
    </Tooltip>
  );
}

/**
 * Under an MR line's quantity: "Free X · Coming Y · Projected Z <unit>" (Coming = on order + in RFQ + requested), in
 * the line's unit when it converts; the breakdown with its documents on hover. Nothing until the item is chosen.
 */
export function ProjectedHint({ line, excludeMrId, ...rest }) {
  const params = projectedParamsOf(line, excludeMrId);
  const query = useProjectedStock(params, { enabled: !!params });
  const data = query.data;
  if (!params || !data?.line) return null;
  const l = data.line;
  const low = data.rule ? data.rule.isLow : l.projected <= 0;
  return (
    <Tooltip hasArrow placement="bottom-start" label={<ProjectedBreakdown p={data} unit={data.unit} />}>
      <Text
        fontSize="2xs"
        color={low ? "indicator.red.fg" : "fg.subtle"}
        whiteSpace="nowrap"
        cursor="help"
        data-testid="projected-hint"
        {...rest}
      >
        Free {formatNumber(l.freeNow) || "0"} · Coming {formatNumber(l.coming) || "0"}{l.late > 0 ? ` · Late ${formatNumber(l.late)}` : ""} · Projected {formatNumber(l.projected) || "0"} {l.unit}
      </Text>
    </Tooltip>
  );
}
