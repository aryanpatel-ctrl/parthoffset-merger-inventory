import { Tag } from "@chakra-ui/react";

const WORDS = { new: "New Job", repeat: "Repeat Job" };

/** New Job / Repeat Job, as the old Job Card's list marked them: `type` the order's code, or `word` already in words */
export default function JobTypeBadge({ type, word }) {
  const says = word || WORDS[type];
  if (!says) return "-";
  return <Tag size="sm" variant="solid" bg={says.startsWith("New") ? "#275B9B" : "#8950FC"} color="white" whiteSpace="nowrap" minH="1rem" fontSize="0.65rem">{says}</Tag>;
}
