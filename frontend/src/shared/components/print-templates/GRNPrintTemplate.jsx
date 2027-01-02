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
import { acceptedSheets, isPaperLine } from "../../../modules/inventory/pallets/sheets";

/** Paper as it was counted, in sheets, whatever unit it was bought in (owner 2027-01-01) */
const inCountedUnit = (l) => (!isPaperLine(l) || !Number.isFinite(Number(l.countedSheets)) ? l : {
  ...l, unit: l.stockUom, orderedQty: l.orderedStockQty ?? l.orderedQty, receivedQty: l.countedSheets, acceptedQty: l.acceptedStockQty === null ? 0 : acceptedSheets(l), rejectedQty: l.rejectedStockQty ?? 0,
});

/**
 * Goods Receipt Note Print Template
 *
 * @param {Object} data - GRN data
 */
const GRNPrintTemplate = ({ data }) => {
  const formatCurrency = (value) => {
    if (!value && value !== 0) return "-";
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: 2,
    }).format(value);
  };

  const getQCStatusColor = (status) => {
    switch (status) {
      case "passed":
        return "green";
      case "failed":
        return "red";
      case "partial":
        return "orange";
      default:
        return "gray";
    }
  };

  return (
    <BasePrintTemplate
      title="GOODS RECEIPT NOTE"
      documentNo={data?.grnNumber || "-"}
      date={formatDateForDisplay(data?.receiptDate)}
      signatureLabels={["Received By", "QC Checked By", "Store Incharge"]}
    >
      {/* Vendor & PO Info */}
      <HStack mb={4} spacing={8} align="start">
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Vendor Details:
          </Text>
          <VStack align="start" spacing={1}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Name:
              </Text>{" "}
              {data?.vendor?.name || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                PO Reference:
              </Text>{" "}
              {data?.purchaseOrder?.poNumber || "-"}
            </Text>
          </VStack>
        </Box>
        <Box flex={1} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
          <Text fontSize="sm" fontWeight="bold" mb={2}>
            Receipt Details:
          </Text>
          <VStack align="start" spacing={1}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Challan No:
              </Text>{" "}
              {data?.challanNumber || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Invoice No:
              </Text>{" "}
              {data?.supplierInvoiceNo || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Vehicle:
              </Text>{" "}
              {data?.vehicleNumber || "-"}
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
              Item Description
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Ordered
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Received
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Accepted
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Rejected
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Unit
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              QC
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Amount
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {(data?.items || []).map(inCountedUnit).map((item, idx) => (
            <Tr key={idx}>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {idx + 1}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                <Text fontWeight="medium">{item.itemName || "-"}</Text>
                {item.batchNumber && (
                  <Text fontSize="xs" color="gray.500">
                    Batch: {item.batchNumber}
                  </Text>
                )}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {item.orderedQty || 0}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {item.receivedQty || 0}
              </Td>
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
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.unit || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                <Badge
                  colorScheme={getQCStatusColor(item.qcStatus)}
                  fontSize="xs"
                >
                  {item.qcStatus || "pending"}
                </Badge>
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {formatCurrency(item.amount)}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>

      {/* Summary */}
      <HStack mt={4} justify="space-between" align="start">
        <Box flex={1}>
          {data?.qualityCheckNotes && (
            <Box p={3} bg="gray.50" borderRadius="md">
              <Text fontWeight="bold" fontSize="sm" mb={1}>
                QC Notes:
              </Text>
              <Text fontSize="xs">{data.qualityCheckNotes}</Text>
            </Box>
          )}
        </Box>
        <Box textAlign="right" pr={2}>
          <HStack justify="flex-end" spacing={8} mb={1}>
            <Text fontSize="sm">Subtotal:</Text>
            <Text fontSize="sm" fontWeight="medium" minW="120px">
              {formatCurrency(data?.subtotal)}
            </Text>
          </HStack>
          {data?.totalGstAmount > 0 && (
            <HStack justify="flex-end" spacing={8} mb={1}>
              <Text fontSize="sm">GST:</Text>
              <Text fontSize="sm" minW="120px">
                {formatCurrency(data?.totalGstAmount)}
              </Text>
            </HStack>
          )}
          <HStack
            justify="flex-end"
            spacing={8}
            borderTop="1px solid"
            borderColor="gray.400"
            pt={2}
            mt={2}
          >
            <Text fontSize="md" fontWeight="bold">
              Total:
            </Text>
            <Text fontSize="md" fontWeight="bold" minW="120px">
              {formatCurrency(data?.totalAmount)}
            </Text>
          </HStack>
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

export default GRNPrintTemplate;
