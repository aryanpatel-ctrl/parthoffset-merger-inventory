import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import BasePrintTemplate from "./BasePrintTemplate";
import { formatDateForDisplay } from "../../../utils/dateHelpers";
import { vendorStockLabel } from "../../vendorStock";

const cell = { borderColor: "gray.300", fontSize: "xs", py: 2 };

/**
 * The delivery challan of our blanks sent to a tooling vendor (owner 2026-12-26): a Stock Transfer of purpose Send to
 * vendor. Not a sale: the goods stay ours, kept at the vendor
 * @param {Object} data - the stock transfer
 */
const VendorChallanPrintTemplate = ({ data }) => {
  const to = data?.toVendor || {};
  return (
    <BasePrintTemplate
      title={data?.transferStatus === "draft" ? "DELIVERY CHALLAN (DRAFT)" : data?.transferStatus === "cancelled" ? "DELIVERY CHALLAN (CANCELLED)" : "DELIVERY CHALLAN"}
      documentNo={data?.transferNumber || "Draft"}
      date={formatDateForDisplay(data?.transferDate)}
      signatureLabels={["Prepared By", "Store Incharge", "Received By"]}
    >
      <Box mb={4} p={3} border="1px solid" borderColor="gray.300" borderRadius="md" fontSize="sm">
        <Text fontWeight="bold" mb={1}>Sent to</Text>
        <Text fontWeight="semibold">{to.supplierName || "-"}</Text>
        {to.address && <Text whiteSpace="pre-line">{to.address}</Text>}
        {(to.city || to.pincode) && <Text>{[to.city, to.pincode].filter(Boolean).join(" ")}</Text>}
        {to.gstNo && <Text>GSTIN: {to.gstNo}</Text>}
        {to.phoneNo && <Text>Ph: {to.phoneNo}</Text>}
      </Box>
      <Text fontSize="sm" mb={2}>{vendorStockLabel(data?.vendorStockKind)}, our stock kept at your place for our jobs. Not for sale.</Text>
      <Table size="sm" variant="simple" border="1px solid" borderColor="gray.300">
        <Thead bg="gray.100"><Tr><Th {...cell}>#</Th><Th {...cell}>Item</Th><Th {...cell}>Batch</Th><Th {...cell} isNumeric>Quantity</Th><Th {...cell}>Unit</Th></Tr></Thead>
        <Tbody>
          {(data?.items || []).map((l, i) => (
            <Tr key={l._id || i}><Td {...cell}>{i + 1}</Td><Td {...cell}>{l.itemName}</Td><Td {...cell}>{l.batchNumber || "-"}</Td><Td {...cell} isNumeric>{Number(l.quantity || 0).toLocaleString("en-IN")}</Td><Td {...cell}>{l.unit}</Td></Tr>
          ))}
        </Tbody>
      </Table>
      {data?.reason && <Text fontSize="sm" mt={3}>Remarks: {data.reason}</Text>}
    </BasePrintTemplate>
  );
};

export default VendorChallanPrintTemplate;
