import { Box, Flex, Text } from "@chakra-ui/react";
import { progressOf, progressWords } from "./progress.js";

/**
 * A quantity shown as one bar of parts (UI standard: progress), as ERPNext's Work Order shows produced, in process and
 * lost. Colours are the status colours (indicator tokens), so green means done everywhere. The words under the bar say
 * the same figures; the bar alone never carries the meaning.
 *
 *   <ProgressBar total={1000} unit="Pcs" parts={[
 *     { key: "received", label: "received", value: 800, color: "green" },
 *     { key: "process", label: "in process", value: 150, color: "yellow" },
 *     { key: "lost", label: "lost", value: 50, color: "red" },
 *   ]} />
 *
 * label: a heading above the bar ("Production"); hideWords: the bar only (a list cell with its own figures beside it)
 */
export default function ProgressBar({ total, parts = [], unit = "", label, hideWords = false, testId = "progress" }) {
  const progress = progressOf({ total, parts });
  const words = progressWords(progress, { unit });
  return (
    <Box w="100%" data-testid={testId}>
      {label && <Text fontSize="xs" color="fg.muted" mb={1}>{label}</Text>}
      <Flex
        h="8px"
        w="100%"
        borderRadius="full"
        overflow="hidden"
        bg="bg.subtle"
        border="1px solid"
        borderColor="border.default"
        role="img"
        aria-label={label ? `${label}: ${words}` : words}
      >
        {progress.parts.map((p) => (
          <Box key={p.key} w={`${p.pct}%`} bg={`indicator.${p.color || "gray"}.fg`} data-part={p.key} title={`${p.value} ${p.label ?? p.key}`} />
        ))}
      </Flex>
      {!hideWords && <Text fontSize="xs" color={progress.over > 0 ? "indicator.orange.fg" : "fg.subtle"} mt={1} data-testid={`${testId}-words`}>{words}</Text>}
    </Box>
  );
}
