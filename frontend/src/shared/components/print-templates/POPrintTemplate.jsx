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
import { mergedForSupplier } from "./poLines";
import { formatDateForDisplay } from "../../../utils/dateHelpers";
import useInventoryEnums from "../../../modules/inventory/hooks/useInventoryEnums";
import { inStockWords } from "../../doc/format";

/**
 * Purchase Order Print Template
 *
 * @param {Object} data - Purchase Order data
 */
const POPrintTemplate = ({ data }) => {
  // Payment term codes in the server's words (GET /inventory/settings/enums), as the PO form shows them
  const { labelOf } = useInventoryEnums();
  const lines = mergedForSupplier(data?.items);
  const formatCurrency = (value) => {
    if (!value && value !== 0) return "-";
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: 2,
    }).format(value);
  };

  return (
    <BasePrintTemplate
      title="PURCHASE ORDER"
      documentNo={data?.poNumber ? `${data.poNumber}${data.revision > 0 ? ` Rev ${data.revision}` : ""}` : "-"}
      date={formatDateForDisplay(data?.createdAt)}
      signatureLabels={["Prepared By", "Authorized Signatory", "For Vendor"]}
    >
      {/* Vendor Info */}
      <Box mb={4} p={3} border="1px solid" borderColor="gray.300" borderRadius="md">
        <Text fontSize="sm" fontWeight="bold" mb={2}>
          Vendor Details:
        </Text>
        <VStack align="start" spacing={1}>
          <Text fontSize="sm">
            <Text as="span" fontWeight="semibold">
              Name:
            </Text>{" "}
            {data?.supplier?.supplierName || data?.vendor?.name || "-"}
          </Text>
          <Text fontSize="sm">
            <Text as="span" fontWeight="semibold">
              Address:
            </Text>{" "}
            {data?.supplierAddress || data?.supplier?.officeAddress || data?.vendor?.address || "-"}
          </Text>
          <HStack spacing={8}>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                GST:
              </Text>{" "}
              {data?.supplierGstNo || data?.supplier?.gstNo || data?.vendor?.gstNumber || "-"}
            </Text>
            <Text fontSize="sm">
              <Text as="span" fontWeight="semibold">
                Contact:
              </Text>{" "}
              {data?.contactPerson || "-"} | {data?.contactPhone || "-"}
            </Text>
          </HStack>
        </VStack>
      </Box>

      {/* Delivery Info */}
      <HStack mb={4} spacing={8}>
        <Text fontSize="sm">
          <Text as="span" fontWeight="semibold">
            Expected Delivery:
          </Text>{" "}
          {formatDateForDisplay(data?.expectedDeliveryDate)}
        </Text>
        <Text fontSize="sm">
          <Text as="span" fontWeight="semibold">
            Payment Terms:
          </Text>{" "}
          {labelOf("paymentTerms", data?.paymentTerms) || "-"}
        </Text>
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
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              HSN
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Qty
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2}>
              Unit
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Rate
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              GST %
            </Th>
            <Th borderColor="gray.300" fontSize="xs" py={2} isNumeric>
              Amount
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {lines.map((item, idx) => (
            <Tr key={idx}>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {idx + 1}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                <Text fontWeight="medium">{item.itemName || "-"}</Text>
                {item.specification && (
                  <Text fontSize="xs" color="gray.500">
                    {item.specification}
                  </Text>
                )}
                {item.parts.length > 1 && (
                  <Text fontSize="xs" color="gray.500">
                    {`${item.parts.length} requirements: ${item.parts.map((q) => q.toLocaleString("en-IN")).join(" + ")}`}
                  </Text>
                )}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.hsnCode || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {item.quantity || 0}
                {inStockWords(item) && (
                  <Text fontSize="xs" color="gray.500">{inStockWords(item)}</Text>
                )}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1}>
                {item.unit || "-"}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {formatCurrency(item.rate)}
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {item.gstPercent ?? 0}%
              </Td>
              <Td borderColor="gray.300" fontSize="xs" py={1} isNumeric>
                {formatCurrency(item.amount)}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>

      {/* Totals */}
      <Box mt={4} textAlign="right" pr={2}>
        <HStack justify="flex-end" spacing={8} mb={1}>
          <Text fontSize="sm">Subtotal:</Text>
          <Text fontSize="sm" fontWeight="medium" minW="120px">
            {formatCurrency(data?.subtotal)}
          </Text>
        </HStack>
        {data?.discountAmount > 0 && (
          <HStack justify="flex-end" spacing={8} mb={1}>
            <Text fontSize="sm">
              Discount ({data?.discountPercent || 0}%):
            </Text>
            <Text fontSize="sm" minW="120px">
              -{formatCurrency(data?.discountAmount)}
            </Text>
          </HStack>
        )}
        {data?.cgstAmount > 0 && (
          <HStack justify="flex-end" spacing={8} mb={1}>
            <Text fontSize="sm">CGST:</Text>
            <Text fontSize="sm" minW="120px">
              {formatCurrency(data?.cgstAmount)}
            </Text>
          </HStack>
        )}
        {data?.sgstAmount > 0 && (
          <HStack justify="flex-end" spacing={8} mb={1}>
            <Text fontSize="sm">SGST:</Text>
            <Text fontSize="sm" minW="120px">
              {formatCurrency(data?.sgstAmount)}
            </Text>
          </HStack>
        )}
        {data?.igstAmount > 0 && (
          <HStack justify="flex-end" spacing={8} mb={1}>
            <Text fontSize="sm">IGST:</Text>
            <Text fontSize="sm" minW="120px">
              {formatCurrency(data?.igstAmount)}
            </Text>
          </HStack>
        )}
        {[["Freight", data?.freightCharges], ["Packing", data?.packingCharges], ["Other charges", data?.otherCharges]]
          .filter(([, value]) => value > 0)
          .map(([label, value]) => (
            <HStack key={label} justify="flex-end" spacing={8} mb={1}>
              <Text fontSize="sm">{label}:</Text>
              <Text fontSize="sm" minW="120px">
                {formatCurrency(value)}
              </Text>
            </HStack>
          ))}
        <HStack
          justify="flex-end"
          spacing={8}
          borderTop="1px solid"
          borderColor="gray.400"
          pt={2}
          mt={2}
        >
          <Text fontSize="md" fontWeight="bold">
            Grand Total:
          </Text>
          <Text fontSize="md" fontWeight="bold" minW="120px">
            {formatCurrency(data?.totalAmount)}
          </Text>
        </HStack>
      </Box>

      {/* Terms & Conditions */}
      {(data?.termsAndConditions || data?.specialInstructions) && (
        <Box mt={6} p={3} bg="gray.50" borderRadius="md">
          <Text fontWeight="bold" fontSize="sm" mb={2}>
            Terms & Conditions:
          </Text>
          {data?.termsAndConditions && (
            <Text fontSize="xs" mb={1}>
              {data.termsAndConditions}
            </Text>
          )}
          {data?.specialInstructions && (
            <Text fontSize="xs" color="gray.600">
              <Text as="span" fontWeight="semibold">
                Special Instructions:
              </Text>{" "}
              {data.specialInstructions}
            </Text>
          )}
        </Box>
      )}
    </BasePrintTemplate>
  );
};

export default POPrintTemplate;
