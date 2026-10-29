import { Box, VStack, HStack, Text, Divider, Badge } from "@chakra-ui/react";
import { FiPercent } from "react-icons/fi";

/**
 * POSummaryBox - Purchase Order totals summary component
 * Displays subtotal, discount, GST breakdown, and grand total
 *
 * @param {Object} props
 * @param {number} props.subtotal - Sum of all line items before discount
 * @param {number} props.discountAmount - Total discount amount
 * @param {number} props.discountPercent - Overall discount percentage (optional)
 * @param {number} props.taxableAmount - Amount after discount (subtotal - discount)
 * @param {number} props.cgstAmount - CGST amount (for intra-state)
 * @param {number} props.sgstAmount - SGST amount (for intra-state)
 * @param {number} props.igstAmount - IGST amount (for inter-state)
 * @param {number} props.totalGstAmount - Total GST amount
 * @param {number} props.otherCharges - Freight, packing, etc.
 * @param {number} props.roundOff - Round off amount
 * @param {number} props.grandTotal - Final total amount
 * @param {boolean} props.isInterState - Whether transaction is inter-state (IGST) or intra-state (CGST+SGST)
 * @param {boolean} props.showGstBreakdown - Whether to show CGST/SGST/IGST breakdown
 */
export default function POSummaryBox({
  subtotal = 0,
  discountAmount = 0,
  discountPercent = 0,
  taxableAmount = 0,
  cgstAmount = 0,
  sgstAmount = 0,
  igstAmount = 0,
  totalGstAmount = 0,
  otherCharges = 0,
  roundOff = 0,
  grandTotal = 0,
  isInterState = false,
  showGstBreakdown = true,
}) {
  // Calculate taxable amount if not provided
  const calculatedTaxable = taxableAmount || (subtotal - discountAmount);

  // Calculate grand total if not provided
  const calculatedGrandTotal = grandTotal || (calculatedTaxable + totalGstAmount + otherCharges + roundOff);

  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  };

  return (
    <Box
      bg="gray.50"
      border="1px solid"
      borderColor="gray.200"
      borderRadius="md"
      p={4}
      w={{ base: "100%", md: "320px" }}
      boxShadow="sm"
    >
      <VStack spacing={2} align="stretch">
        {/* Subtotal */}
        <HStack justify="space-between">
          <Text fontSize="sm" color="gray.600">Subtotal</Text>
          <Text fontSize="sm" fontWeight="medium">{formatCurrency(subtotal)}</Text>
        </HStack>

        {/* Discount */}
        {(discountAmount > 0 || discountPercent > 0) && (
          <HStack justify="space-between">
            <HStack spacing={1}>
              <Text fontSize="sm" color="gray.600">Discount</Text>
              {discountPercent > 0 && (
                <Badge colorScheme="green" fontSize="xs" variant="subtle">
                  {discountPercent.toFixed(1)}%
                </Badge>
              )}
            </HStack>
            <Text fontSize="sm" fontWeight="medium" color="green.600">
              -{formatCurrency(discountAmount)}
            </Text>
          </HStack>
        )}

        {/* Taxable Amount */}
        <HStack justify="space-between">
          <Text fontSize="sm" color="gray.600">Taxable Amount</Text>
          <Text fontSize="sm" fontWeight="medium">{formatCurrency(calculatedTaxable)}</Text>
        </HStack>

        <Divider borderColor="gray.300" />

        {/* GST Breakdown */}
        {showGstBreakdown && (
          <>
            {isInterState ? (
              // Inter-state: Show IGST
              <HStack justify="space-between">
                <HStack spacing={1}>
                  <FiPercent size={12} color="gray" />
                  <Text fontSize="sm" color="gray.600">IGST</Text>
                </HStack>
                <Text fontSize="sm" fontWeight="medium">{formatCurrency(igstAmount || totalGstAmount)}</Text>
              </HStack>
            ) : (
              // Intra-state: Show CGST + SGST
              <>
                <HStack justify="space-between">
                  <HStack spacing={1}>
                    <FiPercent size={12} color="gray" />
                    <Text fontSize="sm" color="gray.600">CGST</Text>
                  </HStack>
                  <Text fontSize="sm" fontWeight="medium">{formatCurrency(cgstAmount)}</Text>
                </HStack>
                <HStack justify="space-between">
                  <HStack spacing={1}>
                    <FiPercent size={12} color="gray" />
                    <Text fontSize="sm" color="gray.600">SGST</Text>
                  </HStack>
                  <Text fontSize="sm" fontWeight="medium">{formatCurrency(sgstAmount)}</Text>
                </HStack>
              </>
            )}

            {/* Total GST */}
            <HStack justify="space-between" bg="blue.50" mx={-2} px={2} py={1} borderRadius="sm">
              <Text fontSize="sm" color="blue.700" fontWeight="medium">Total GST</Text>
              <Text fontSize="sm" color="blue.700" fontWeight="semibold">{formatCurrency(totalGstAmount)}</Text>
            </HStack>
          </>
        )}

        {/* Other Charges */}
        {otherCharges !== 0 && (
          <HStack justify="space-between">
            <Text fontSize="sm" color="gray.600">Other Charges</Text>
            <Text fontSize="sm" fontWeight="medium">
              {otherCharges >= 0 ? formatCurrency(otherCharges) : `-${formatCurrency(Math.abs(otherCharges))}`}
            </Text>
          </HStack>
        )}

        {/* Round Off */}
        {roundOff !== 0 && (
          <HStack justify="space-between">
            <Text fontSize="sm" color="gray.600">Round Off</Text>
            <Text fontSize="sm" fontWeight="medium" color={roundOff >= 0 ? "gray.600" : "red.500"}>
              {roundOff >= 0 ? `+${formatCurrency(roundOff)}` : formatCurrency(roundOff)}
            </Text>
          </HStack>
        )}

        <Divider borderColor="gray.400" borderWidth="1px" />

        {/* Grand Total */}
        <HStack justify="space-between" py={1}>
          <Text fontSize="md" fontWeight="bold" color="gray.800">Grand Total</Text>
          <Text fontSize="lg" fontWeight="bold" color="blue.600">
            {formatCurrency(calculatedGrandTotal)}
          </Text>
        </HStack>

        {/* Amount in Words (optional - can be added) */}
        {calculatedGrandTotal > 0 && (
          <Text fontSize="xs" color="gray.500" fontStyle="italic" textAlign="right">
            {amountInWords(calculatedGrandTotal)}
          </Text>
        )}
      </VStack>
    </Box>
  );
}

/**
 * "Six Hundred Twenty Nine Rupees and Seventy Two Paise Only": the paise are written, never rounded away
 * (same wording as the PO PDF)
 */
function amountInWords(amount) {
  const totalPaise = Math.round((Number(amount) || 0) * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  if (!rupees && !paise) return "Zero Rupees Only";
  const parts = [];
  if (rupees) parts.push(`${numberToWords(rupees)} Rupees`);
  if (paise) parts.push(`${numberToWords(paise)} Paise`);
  return `${parts.join(" and ")} Only`;
}

/**
 * Convert number to words (Indian numbering system)
 */
function numberToWords(num) {
  if (num === 0) return "Zero";

  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const numToWords = (n) => {
    if (n < 20) return ones[n];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
    if (n < 1000) return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + numToWords(n % 100) : "");
    if (n < 100000) return numToWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + numToWords(n % 1000) : "");
    if (n < 10000000) return numToWords(Math.floor(n / 100000)) + " Lakh" + (n % 100000 ? " " + numToWords(n % 100000) : "");
    return numToWords(Math.floor(n / 10000000)) + " Crore" + (n % 10000000 ? " " + numToWords(n % 10000000) : "");
  };

  return numToWords(num);
}
