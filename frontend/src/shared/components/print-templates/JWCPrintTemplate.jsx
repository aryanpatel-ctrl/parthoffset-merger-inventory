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
  Badge,
} from "@chakra-ui/react";
import BasePrintTemplate from "./BasePrintTemplate";
import { formatDateForDisplay } from "../../../utils/dateHelpers";

/**
 * Job Work Challan Print Template
 *
 * @param {Object} data - Job Work Challan data
 */
const JWCPrintTemplate = ({ data }) => {
  const isOutward = data?.challanType === "outward";

  return (
    <BasePrintTemplate
      title={`JOB WORK CHALLAN - ${isOutward ? "OUTWARD" : "INWARD"}`}
      documentNo={data?.challanNumber || "-"}
      date={formatDateForDisplay(data?.challanDate)}
      signatureLabels={
        isOutward
          ? ["Issued By", "Transporter", "Vendor"]
          : ["Received From", "Checked By", "Store Incharge"]
      }
    >
      {/* Challan Info */}
      <HStack mb={4} spacing={8} align="start">
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Vendor Details:
          </Text>
          <VStack align="start" spacing={1}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Vendor:
              </Text>{" "}
              {data?.vendor?.name || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                GST:
              </Text>{" "}
              {data?.vendor?.gstNumber || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Address:
              </Text>{" "}
              {data?.vendor?.address || "-"}
            </Text>
          </VStack>
        </Box>
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Challan Details:
          </Text>
          <VStack align="start" spacing={1}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Job Type:
              </Text>{" "}
              {data?.jobType || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                {isOutward ? "Expected Return:" : "Original Challan:"}
              </Text>{" "}
              {isOutward
                ? formatDateForDisplay(data?.expectedReturnDate)
                : data?.originalChallanNo || "-"}
            </Text>
            <HStack>
              <Text fontSize="sm" fontWeight="semibold">
                Status:
              </Text>
              <Badge
                colorScheme={
                  data?.challanStatus === "completed"
                    ? "green"
                    : data?.challanStatus === "cancelled"
                    ? "red"
                    : "blue"
                }
                fontSize="xs"
              >
                {data?.challanStatus || "draft"}
              </Badge>
            </HStack>
          </VStack>
        </Box>
      </HStack>

      {/* Transport Info */}
      {data?.vehicleNumber && (
        <Box mb={4} p={2} bg="gray.50" borderRadius="md">
          <HStack spacing={8}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Vehicle:
              </Text>{" "}
              {data?.vehicleNumber || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Driver:
              </Text>{" "}
              {data?.driverName || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                LR No:
              </Text>{" "}
              {data?.lrNumber || "-"}
            </Text>
          </HStack>
        </Box>
      )}

      {/* Items Table */}
      <Table size="sm" variant="simple" border="1px solid" borderColor="gray.300">
        <Thead bg="gray.100">
          <Tr>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              #
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Item Description
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Specification
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              {isOutward ? "Sent Qty" : "Received Qty"}
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Unit
            </Th>
            {!isOutward && (
              <>
                <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
                  Accepted
                </Th>
                <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
                  Rejected
                </Th>
              </>
            )}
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
                {isOutward ? item.sentQty || item.quantity : item.receivedQty || item.quantity || 0}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.unit || "-"}
              </Td>
              {!isOutward && (
                <>
                  <Td
                    borderColor="gray.300"
                    fontSize="xs"
                    py={1}
                    isNumeric
                    color="green.600"
                    fontWeight="medium"
                  >
                    {item.acceptedQty || 0}
                  </Td>
                  <Td
                    borderColor="gray.300"
                    fontSize="xs"
                    py={1}
                    isNumeric
                    color={item.rejectedQty > 0 ? "red.600" : "gray.600"}
                  >
                    {item.rejectedQty || 0}
                  </Td>
                </>
              )}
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

      {/* Legal Note for GST */}
      <Box mt={6} p={2} border="1px dashed" borderColor="gray.400" borderRadius="md">
        <Text fontSize="xs" color="gray.600" textAlign="center">
          This is a Job Work Challan under GST Rule 45. Goods are sent/received for job work purpose only.
          {isOutward && " Expected return within 1 year from the date of issue."}
        </Text>
      </Box>
    </BasePrintTemplate>
  );
};

export default JWCPrintTemplate;
