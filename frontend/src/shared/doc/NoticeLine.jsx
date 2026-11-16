import { Box, Link } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";

/**
 * The one notice line under a document's head (UI standard §3.2): one sentence telling the reader what the
 * status pill does not (the next step or the blocking reason). No icon, no title, no buttons; links allowed.
 *
 *   <NoticeLine notice={mrNotice(mr, plan)} />            { color, text, segments? } from the doctype's pure function
 *   <NoticeLine color="blue">Some sentence.</NoticeLine>
 */
export default function NoticeLine({ notice, color, children, testId }) {
  const c = notice?.color || color;
  const content = children ?? (notice?.segments
    ? notice.segments.map((s, i) => (typeof s === "string"
      ? <span key={i}>{s}</span>
      : <Link key={i} as={RouterLink} to={s.to} textDecoration="underline" _hover={{ opacity: 0.8 }}>{s.label}</Link>))
    : notice?.text);
  if (!c || !content) return null;
  return (
    <Box
      role="status"
      px="10px"
      py={2}
      fontSize="sm"
      lineHeight="short"
      bg={`notice.${c}.bg`}
      color={`notice.${c}.fg`}
      border="1px solid"
      borderColor={`notice.${c}.bg`}
      borderRadius="md"
      data-notice={c}
      data-testid={testId}
    >
      {content}
    </Box>
  );
}
