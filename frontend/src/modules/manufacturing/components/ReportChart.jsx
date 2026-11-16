import { Box, Flex, Text } from "@chakra-ui/react";
import { formatNumber } from "../../../shared/doc/format.js";

/**
 * A report's chart (ERPNext's query reports carry one): horizontal bars, each its label, its value and its share of the
 * largest; a bar may have parts (stacked, e.g. accepted and rejected). The page's own colour tokens, light or dark.
 * `bars`: [{ label, value, color? } | { label, parts: [{ label, value, color }] }]
 */
export default function ReportChart({ title, bars, unit = "", testId }) {
  const total = (b) => (b.parts ? b.parts.reduce((t, p) => t + p.value, 0) : b.value);
  const max = Math.max(1, ...bars.map(total));
  const legend = [...new Map(bars.flatMap((b) => b.parts ?? []).map((p) => [p.label, p.color])).entries()];
  if (!bars.length) return null;
  return (
    <Box data-testid={testId} mb={5}>
      <Flex justify="space-between" align="baseline" mb={2} gap={3} wrap="wrap">
        <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{title}</Text>
        {legend.length > 0 && (
          <Flex gap={3} fontSize="xs" color="fg.subtle">
            {legend.map(([l, c]) => <Flex key={l} align="center" gap={1}><Box w="10px" h="10px" borderRadius="2px" bg={`indicator.${c}.fg`} />{l}</Flex>)}
          </Flex>
        )}
      </Flex>
      <Box display="grid" gap={1.5}>
        {bars.map((b) => (
          <Flex key={b.label} align="center" gap={3} fontSize="xs">
            <Text w={{ base: "7rem", md: "11rem" }} flexShrink={0} color="fg.muted" noOfLines={1} title={b.label}>{b.label}</Text>
            <Flex flex="1" h="14px" bg="bg.muted" borderRadius="sm" overflow="hidden">
              {(b.parts ?? [{ label: b.label, value: b.value, color: b.color ?? "blue" }]).map((p) => (
                <Box key={p.label} h="100%" w={`${(p.value / max) * 100}%`} bg={`indicator.${p.color}.fg`} title={`${p.label}: ${formatNumber(p.value)}${unit}`} />
              ))}
            </Flex>
            <Text w="5.5rem" flexShrink={0} textAlign="right" color="fg.heading">{`${formatNumber(Math.round(total(b) * 100) / 100)}${unit}`}</Text>
          </Flex>
        ))}
      </Box>
    </Box>
  );
}
