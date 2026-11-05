import { Box, SimpleGrid, Text } from "@chakra-ui/react";

/**
 * The band of figures at the head of a page. Each tile is one number and its name; a tile with a problem in it takes the
 * problem's colour, the rest stay quiet, and a nought steps back so what is there stands out. A tile that filters is a button.
 * @param {Array<{key, label, value, tone?: "alert"|"warn", plain?: true (shows a figure, filters nothing), testId?}>} tiles
 */
export default function StatTiles({ tiles, active, onSelect, columns }) {
  return (
    <SimpleGrid
      columns={columns ?? { base: 2, sm: 4, lg: tiles.length }} gap="1px" bg="border.default"
      border="1px solid" borderColor="border.default" borderRadius="md" overflow="hidden" mb={3}
    >
      {tiles.map((t) => {
        const on = active === t.key;
        const button = onSelect && !t.plain;
        const nought = t.value === 0;
        const problem = t.tone && !nought && t.value !== "…";
        return (
          <Box
            key={t.key} as={button ? "button" : "div"} type={button ? "button" : undefined} aria-pressed={button ? on : undefined}
            onClick={button ? () => onSelect(on ? "" : t.key) : undefined} data-testid={t.testId ?? `tile-${t.key}`}
            textAlign="left" px={3} py={2} bg={on ? "bg.subtle" : "bg.page"} cursor={button ? "pointer" : "default"}
            boxShadow={on ? "inset 0 -2px 0 0 var(--chakra-colors-brand-500)" : undefined}
            _hover={button ? { bg: "bg.subtle" } : undefined}
            _focusVisible={{ outline: "2px solid", outlineColor: "brand.500", outlineOffset: "-2px" }}
          >
            <Text fontSize="xl" lineHeight="26px" fontWeight="semibold" sx={{ fontVariantNumeric: "tabular-nums" }}
              color={problem ? (t.tone === "alert" ? "indicator.red.fg" : "indicator.orange.fg") : nought ? "fg.placeholder" : "fg.heading"}>
              {t.value}
            </Text>
            <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis">{t.label}</Text>
          </Box>
        );
      })}
    </SimpleGrid>
  );
}
