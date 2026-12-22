import { Box, Text } from "@chakra-ui/react";
import { useErpLook } from "./docLook";
import { ERP } from "../erp/erpTokens";

/**
 * A section of a document (UI standard §3.4): 16px vertical padding and a 1px line under it (none under the
 * last one); no card, background or shadow. An untitled section has no head. hidden: not rendered (P5:
 * a section with nothing to show in read mode is left out).
 */
export default function FieldSection({ label, hidden = false, children, px = { base: 2, md: 4 }, ...rest }) {
  const erp = useErpLook();
  if (hidden) return null;
  if (erp) {
    // A form section as the SOB form's: its head bold #4C585B, the fields 36px in from the page's edge, a line under it
    return (
      <Box px={{ base: 2, md: "36px" }} pt="15px" pb="24px" borderBottom="1px solid" borderColor={ERP.border} sx={{ "&:last-of-type": { borderBottom: "none" } }} {...rest}>
        {label && <Text as="h2" fontSize="14px" fontWeight={600} color={ERP.label} lineHeight="21px" mb="12px" mt="3px">{label}</Text>}
        {children}
      </Box>
    );
  }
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
        <Text as="h2" fontSize="14px" fontWeight={600} color="#4C585B" mb={3}>
          {label}
        </Text>
      )}
      {children}
    </Box>
  );
}
