import { Box, Text } from "@chakra-ui/react";

/**
 * A section of a document (UI standard §3.4): 16px vertical padding and a 1px line under it (none under the
 * last one); no card, background or shadow. An untitled section has no head. hidden: not rendered (P5:
 * a section with nothing to show in read mode is left out).
 */
export default function FieldSection({ label, hidden = false, children, px = { base: 2, md: 4 }, ...rest }) {
  if (hidden) return null;
  return (
    <Box
      py={4}
      px={px}
      borderBottom="1px solid"
      borderColor="border.default"
      sx={{ "&:last-of-type": { borderBottom: "none" } }}
      {...rest}
    >
      {label && (
        <Text as="h2" fontSize="md" fontWeight="medium" color="fg.default" mb={2}>
          {label}
        </Text>
      )}
      {children}
    </Box>
  );
}
