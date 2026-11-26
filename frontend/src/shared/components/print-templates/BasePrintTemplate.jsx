import useCompanyProfile from "../../../hooks/useCompanyProfile";
import {
  Box,
  VStack,
  HStack,
  Heading,
  Text,
  Divider,
  Image,
} from "@chakra-ui/react";

/**
 * BasePrintTemplate Component
 * Common layout for all print documents with company header and signatures
 *
 * @param {string} title - Document title (e.g., "PURCHASE ORDER")
 * @param {string} documentNo - Document number
 * @param {string} date - Document date (formatted)
 * @param {React.ReactNode} children - Document content
 * @param {boolean} showSignatures - Whether to show signature section
 * @param {Array} signatureLabels - Custom signature labels (default: Prepared By, Approved By, Received By)
 */
const BasePrintTemplate = ({
  title,
  documentNo,
  date,
  children,
  showSignatures = true,
  signatureLabels = ["Prepared By", "Approved By", "Received By"],
}) => {
  // Owner 2026-11-21: our company from its master and letterhead (never a placeholder typed here)
  const company = useCompanyProfile();
  const contact = [company?.gstin ? `GST: ${company.gstin}` : "", company?.phone ? `Ph: ${company.phone}` : "", company?.email ? `Email: ${company.email}` : ""].filter(Boolean).join(" | ");
  return (
    <Box className="print-template" p={8} bg="white" minH="100%">
      {/* Company Header */}
      <VStack spacing={1} mb={6} textAlign="center">
        <Image
          src={company?.logoUrl || "/logo.png"}
          h="60px"
          alt={company?.name || "Company Logo"}
          fallback={
            <Box
              h="60px"
              w="60px"
              bg="gray.200"
              borderRadius="md"
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <Text fontSize="xs" color="gray.500">
                Logo
              </Text>
            </Box>
          }
        />
        <Heading size="md" color="gray.800">
          {company?.legalName || company?.name || ""}
        </Heading>
        {company?.address && (
          <Text fontSize="sm" color="gray.600">
            {company.address}
          </Text>
        )}
        {contact && (
          <Text fontSize="sm" color="gray.600">
            {contact}
          </Text>
        )}
      </VStack>

      <Divider borderColor="gray.400" borderWidth={1} />

      {/* Document Title */}
      <Heading
        size="md"
        textAlign="center"
        my={4}
        textTransform="uppercase"
        letterSpacing="wide"
      >
        {title}
      </Heading>

      {/* Document Info */}
      <HStack justify="space-between" mb={4} px={2}>
        <Text fontSize="sm">
          <Text as="span" fontWeight="bold">
            Document No:
          </Text>{" "}
          {documentNo}
        </Text>
        <Text fontSize="sm">
          <Text as="span" fontWeight="bold">
            Date:
          </Text>{" "}
          {date}
        </Text>
      </HStack>

      <Divider borderColor="gray.300" mb={4} />

      {/* Content */}
      <Box minH="400px">{children}</Box>

      {/* Signatures */}
      {showSignatures && (
        <HStack justify="space-between" mt={16} pt={8} px={4}>
          {signatureLabels.map((label, idx) => (
            <VStack key={idx} spacing={2}>
              <Box w="150px" h="40px" borderBottom="1px solid black" />
              <Text fontSize="sm" color="gray.600">
                {label}
              </Text>
            </VStack>
          ))}
        </HStack>
      )}

      {/* Footer */}
      <Text fontSize="xs" mt={8} textAlign="center" color="gray.500">
        This is a computer-generated document. No signature required.
      </Text>
    </Box>
  );
};

export default BasePrintTemplate;
