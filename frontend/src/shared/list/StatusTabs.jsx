/**
 * A list's status tabs in the ArtWork / Job Sheet Preparation look (owner 2026-11-18: "in the inventory also"): one
 * framed strip, the chosen tab white in its status's colour, the others grey; each with its count. Buttons with
 * aria-pressed inside a named group, their text "Label (n)", so a test or a screen reader finds them by name.
 *
 *   <StatusTabs label="MR status" active={activeView} onChange={changeView}
 *     tabs={MR_VIEWS.map((v) => ({ key: v.key, label: v.label, count: stats?.[v.count] }))} />
 */
import { Box, HStack, Text } from "@chakra-ui/react";

/** A status's colour from its words, as the ArtWork list's tabs: waiting orange, approved green, done teal, refused red */
const COLOURS = [
  [/cancel|reject|return|debit|overdue|fail|short/i, "#E53E3E"],
  [/draft|open|new/i, "#275B9B"],
  [/submit|pending|waiting|approval|to (accept|buy|send|review|issue|receive)|hold|partial/i, "#DD6B20"],
  [/approved|accepted|sent|ordered|ready|passed/i, "#38A169"],
  [/fulfil|complete|received|issued|posted|done|settled|transferred/i, "#1BC5BD"],
  [/closed/i, "#4A5568"],
];
const tabColourOf = (key, label) => {
  const words = `${key || ""} ${label || ""}`;
  return (COLOURS.find(([re]) => re.test(words)) || [null, "#275B9B"])[1];
};

export default function StatusTabs({ tabs, active, onChange, label, testId }) {
  return (
    <HStack
      spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B"
      flexWrap="wrap" minW={0} role="group" aria-label={label} data-testid={testId}
    >
      {tabs.map((t) => {
        const on = active === t.key;
        const colour = t.color || tabColourOf(t.key, t.label);
        const hasCount = t.count !== undefined && t.count !== null;
        return (
          <Box
            key={t.key} as="button" type="button" aria-pressed={on} onClick={() => onChange(t.key)} data-testid={t.testId}
            h="22px" px={2.5} fontSize="11px" fontWeight="700" borderRadius="sm" whiteSpace="nowrap"
            bg={on ? "white" : "transparent"} boxShadow={on ? "xs" : "none"} color={on ? colour : "gray.600"}
            _hover={{ bg: on ? "white" : "gray.100" }}
          >
            {t.label}
            {hasCount && <Text as="span" fontSize="10px" fontWeight="600" opacity={0.75}>{` (${t.count})`}</Text>}
          </Box>
        );
      })}
    </HStack>
  );
}
