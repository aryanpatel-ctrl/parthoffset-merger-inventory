import { Box, Flex, Link, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";

/**
 * A document's key facts under its head (owner 2026-11-09, Fiori: a header shows a few facts for context, at most five
 * label-value pairs a group): each its label above its value; a fact with `link` opens that page, one with `color`
 * says something is wrong (a date passed). Facts that are false or empty are left out.
 *   facts: [{ label, value, link?, color? }]
 */
export default function FactsRow({ facts, testId }) {
  const shown = (facts || []).filter((f) => f && f.value !== undefined && f.value !== null && f.value !== "");
  if (!shown.length) return null;
  return (
    <Flex as="dl" gap={{ base: 4, md: 8 }} wrap="wrap" px={{ base: 2, md: 4 }} pt={3} pb={1} data-testid={testId}>
      {shown.map((f) => (
        <Box key={f.label}>
          <Text as="dt" fontSize="xs" color="fg.subtle">{f.label}</Text>
          <Text as="dd" fontSize="md" fontWeight="semibold" color={f.color || "fg.heading"}>
            {f.link ? <Link as={RouterLink} to={f.link} color="blue.600">{f.value}</Link> : f.value}
          </Text>
        </Box>
      ))}
    </Flex>
  );
}
