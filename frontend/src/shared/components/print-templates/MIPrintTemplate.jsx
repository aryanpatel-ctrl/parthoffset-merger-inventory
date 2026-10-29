import {
  Box,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Text,
  VStack,
  HStack,
} from "@chakra-ui/react";
import BasePrintTemplate from "./BasePrintTemplate";
import { formatDateForDisplay } from "../../../utils/dateHelpers";

/**
 * Material Issue Print Template
 *
 * @param {Object} data - Material Issue data
 */
const MIPrintTemplate = ({ data }) => {
  return (
    <BasePrintTemplate
      title="MATERIAL ISSUE SLIP"
      documentNo={data?.issueNumber || "-"}
      date={formatDateForDisplay(data?.issueDate)}
      signatureLabels={["Issued By", "Received By", "Store Incharge"]}
    >
      {/* Issue Info */}
      <HStack mb={4} spacing={8} align="start">
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Issue Details:
          </Text>
          <VStack align="start" spacing={1}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Issued To:
              </Text>{" "}
              {data?.issuedTo?.name || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Department:
              </Text>{" "}
              {data?.department?.name || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Purpose:
              </Text>{" "}
              {data?.purpose || "-"}
            </Text>
          </VStack>
        </Box>
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Reference:
          </Text>
          <VStack align="start" spacing={1}>
            {data?.materialRequisition && (
              <Text fontSize="sm">
                <Text as="span" fontWeight="semibold">
                  MR No:
                </Text>{" "}
                {data?.materialRequisition?.requisitionNo || "-"}
              </Text>
            )}
            {data?.jobCard && (
              <Text fontSize="sm">
                <Text as="span" fontWeight="semibold">
                  Job Card:
                </Text>{" "}
                {data?.jobCard?.jobCardNo || "-"}
              </Text>
            )}
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Status:
              </Text>{" "}
              {data?.issueStatus || "draft"}
            </Text>
          </VStack>
        </Box>
      </HStack>

      {/* Items Table */}
      <Table size="sm" variant="simple" border="1px solid" borderColor="gray.300">
        <Thead bg="gray.100">
          <Tr>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              #
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Item Type
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Item Name
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Specification
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Quantity
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Unit
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Location
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Remarks
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {data?.items?.map((item, idx) => (
            <Tr key={idx}>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {idx + 1}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} textTransform="capitalize">
                {item.itemType || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                <Text fontWeight="medium">{item.itemName || "-"}</Text>
                {item.itemCode && (
                  <Text fontSize="xs" color="gray.500">
                    Code: {item.itemCode}
                  </Text>
                )}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.specification || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric fontWeight="medium">
                {item.quantity || 0}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.unit || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.storageLocation?.name || item.locationName || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.remarks || "-"}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>

      {/* Summary */}
      <HStack mt={4} justify="space-between" align="start">
        <Box flex={1}>
          <Text fontSize="sm" fontWeight="medium">
            Total Items: {data?.items?.length || 0}
          </Text>
        </Box>
      </HStack>

      {/* Remarks */}
      {data?.remarks && (
        <Box mt={4} p={3} bg="gray.50" borderRadius="md">
          <Text fontWeight="bold" fontSize="sm" mb={1}>
            Remarks:
          </Text>
          <Text fontSize="xs">{data.remarks}</Text>
        </Box>
      )}
    </BasePrintTemplate>
  );
};

export default MIPrintTemplate;
