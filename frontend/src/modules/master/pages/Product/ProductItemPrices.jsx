import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Badge, Box, HStack, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { CustomButton } from "../../../../shared/components/forms";
import { usePermission } from "../../../../hooks/usePermission";
import { formatDateForDisplay } from "../../../../utils/dateHelpers";

const main = { height: "1.5rem", fontSize: "0.75rem" };
const STATE = { current: ["green", "Current"], future: ["blue", "Not yet in force"], ended: ["gray", "Ended"] };
const rateWords = (v) => `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 4 })}`;

/**
 * The product's Item Price connection (ERPNext: the item dashboard's Item Price), in the old Product page's look: its
 * prices on the selling price lists (for a customer or anyone, from a date to a date or open), read from Master › Item
 * Price. A Customer PO line with no rate takes the customer's own price, else the list's, valid on the PO date; none: the
 * product's rate. They are added and changed on the Item Price page (itemPrice_* rights)
 */
export default function ProductItemPrices({ productId }) {
  const { hasPermission } = usePermission();
  const mayRead = hasPermission("itemPrice_read");
  const [rows, setRows] = useState(null);
  useEffect(() => {
    if (!productId || !mayRead) return undefined;
    let live = true;
    apiClient.get(`/inventory/item-prices?product=${encodeURIComponent(productId)}`)
      .then((res) => { if (live) setRows(Array.isArray(res?.data) ? res.data : []); })
      .catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [productId, mayRead]);
  if (!productId || !mayRead) return null;
  return (
    <Box w="100%" mt={4} border="1px solid" borderColor="gray.200" borderRadius="md" p={3} data-testid="product-item-prices">
      <HStack justify="space-between" mb={2}>
        <Box>
          <Text fontSize="sm" fontWeight="600">Item Price</Text>
          <Text fontSize="xs" color="gray.500">A Customer PO line with no rate takes the customer's own price, else the price list's, valid on the PO date; none: the product's rate.</Text>
        </Box>
        <HStack spacing={2}>
          <RouterLink to={`/item-prices?product=${encodeURIComponent(productId)}`}><CustomButton variant="outline" style={main}>Open Item Prices</CustomButton></RouterLink>
          {hasPermission("itemPrice_create") && <RouterLink to={`/item-prices?product=${encodeURIComponent(productId)}`}><CustomButton style={main}>Add Item Price</CustomButton></RouterLink>}
        </HStack>
      </HStack>
      <Table size="sm">
        <Thead>
          <Tr>{["Price List", "Customer", "Rate / piece", "Valid From", "Valid Upto", "State"].map((h) => <Th key={h} fontSize="11px">{h}</Th>)}</Tr>
        </Thead>
        <Tbody>
          {(rows || []).map((r) => (
            <Tr key={r._id}>
              <Td fontSize="12px">{r.priceListName}</Td>
              <Td fontSize="12px">{r.customerName || "Anyone"}</Td>
              <Td fontSize="12px">{rateWords(r.priceListRate)}</Td>
              <Td fontSize="12px">{formatDateForDisplay(r.validFrom)}</Td>
              <Td fontSize="12px">{r.validUpto ? formatDateForDisplay(r.validUpto) : "Open"}</Td>
              <Td><Badge colorScheme={STATE[r.state]?.[0] || "gray"} fontSize="10px">{STATE[r.state]?.[1] || r.state}</Badge></Td>
            </Tr>
          ))}
          {rows && rows.length === 0 && <Tr><Td colSpan={6} fontSize="12px" color="gray.500">No item price yet: Customer PO lines take the product's rate</Td></Tr>}
        </Tbody>
      </Table>
    </Box>
  );
}
