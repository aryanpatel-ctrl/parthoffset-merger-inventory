/**
 * A supplier's PO page (owner decision 2026-10-28: we do not take the supplier's approval of a PO, the page shows the
 * order only): public, no sign-in, no admin menu; the link in the PO email / WhatsApp, or copied by the buyer
 * (/public/purchase-order/<company>/<token>), is the key. Our company, the PO's number, date and "please supply by", its
 * items, totals, payment terms and transport, and its PDF. Found missing 2026-11-28 (the hard run): the link led to no
 * page, though the server's /api/public/purchase-order/… was there.
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Alert, AlertIcon, Box, Button, Divider, Flex, Heading, HStack, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr, VStack } from "@chakra-ui/react";
import logo from "../../assets/logo.svg";
import { PUBLIC_SERVER_ORIGIN as API } from "../../config/constants";
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");

export default function SupplierPoPage() {
  const { company, token } = useParams();
  const base = `${API}/api/public/purchase-order/${encodeURIComponent(company)}/${encodeURIComponent(token)}`;
  const [page, setPage] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetch(base)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json?.status === false) throw new Error(json?.message || `The server answered ${res.status}`);
        if (live) setPage(json.data);
      })
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [base]);

  if (error) return <Shell><Alert status="error" borderRadius="md" data-testid="po-link-error"><AlertIcon />{error}</Alert></Shell>;
  if (!page) return <Shell><Flex justify="center" py={20}><Spinner /></Flex></Shell>;

  const { po } = page;
  const charges = [["Freight", po.freightCharges], ["Packing", po.packingCharges], ["Other charges", po.otherCharges]].filter(([, v]) => Number(v) > 0);
  const gst = Number(po.igstAmount) > 0 ? [["IGST", po.igstAmount]] : [["CGST", po.cgstAmount], ["SGST", po.sgstAmount]].filter(([, v]) => Number(v) > 0);

  return (
    <Shell company={page.company}>
      <Box bg="white" borderWidth="1px" borderColor="gray.200" borderRadius="lg" p={{ base: 4, md: 6 }} data-testid="supplier-po-page">
        <Flex justify="space-between" align="flex-start" gap={4} wrap="wrap">
          <Box>
            <Text fontSize="sm" color="gray.500">Purchase order to</Text>
            <Heading size="md" color="gray.800">{page.supplier?.name}</Heading>
            {page.supplier?.gstin && <Text fontSize="xs" color="gray.500">GSTIN {page.supplier.gstin}</Text>}
          </Box>
          <VStack align={{ base: "flex-start", md: "flex-end" }} spacing={0.5}>
            <Heading size="sm" color="gray.800">Purchase Order {po.number}</Heading>
            <HStack><Text fontSize="sm" color="gray.500">Date</Text><Text fontWeight="600">{day(po.sentAt)}</Text></HStack>
            <HStack><Text fontSize="sm" color="gray.500">Payment terms</Text><Text fontWeight="600">{po.paymentTerms || "-"}</Text></HStack>
            {po.modeOfTransport && <HStack><Text fontSize="sm" color="gray.500">Transport</Text><Text fontWeight="600">{po.modeOfTransport}</Text></HStack>}
          </VStack>
        </Flex>

        {po.status === "cancelled" ? (
          <Alert status="error" mt={4} borderRadius="md"><AlertIcon />This order is cancelled: please do not supply it.</Alert>
        ) : po.onHold ? (
          <Alert status="warning" mt={4} borderRadius="md"><AlertIcon />This order is on hold: please wait before supplying it. The buyer will tell you when it goes on.</Alert>
        ) : (
          <Alert status="info" mt={4} borderRadius="md"><AlertIcon />Please supply as per this order by {day(po.deliveryDate)}. Quote our PO number {po.number} on your invoice and delivery challan.</Alert>
        )}

        <Divider my={5} />
        <Box overflowX="auto" borderWidth="1px" borderColor="gray.200" borderRadius="md">
          <Table size="sm">
            <Thead bg="blue.50">
              <Tr><Th>#</Th><Th>Item</Th><Th isNumeric>Quantity</Th><Th>Unit</Th><Th isNumeric>Rate</Th><Th isNumeric>GST %</Th><Th isNumeric>Taxable</Th></Tr>
            </Thead>
            <Tbody>
              {po.lines.map((l) => (
                <Tr key={l.lineNo}>
                  <Td>{l.lineNo}</Td>
                  <Td minW="200px" fontWeight="600">{l.itemName}</Td>
                  <Td isNumeric>{qty(l.quantity)}</Td>
                  <Td>{l.uom}</Td>
                  <Td isNumeric>{money(l.rate)}</Td>
                  <Td isNumeric>{qty(l.gstPercent)}%</Td>
                  <Td isNumeric>{money(l.taxableAmount)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>

        <Flex justify="flex-end" mt={4}>
          <VStack align="stretch" spacing={1} minW={{ base: "100%", md: "300px" }}>
            <Flex justify="space-between"><Text color="gray.600">Taxable value</Text><Text>{money(po.taxableAmount)}</Text></Flex>
            {gst.map(([k, v]) => <Flex key={k} justify="space-between"><Text color="gray.600">{k}</Text><Text>{money(v)}</Text></Flex>)}
            {charges.map(([k, v]) => <Flex key={k} justify="space-between"><Text color="gray.600">{k}</Text><Text>{money(v)}</Text></Flex>)}
            <Divider />
            <Flex justify="space-between" fontWeight="700"><Text>Total</Text><Text data-testid="po-total">{money(po.totalAmount)}</Text></Flex>
          </VStack>
        </Flex>

        <Flex mt={6} justify="flex-end">
          <Button as="a" href={`${base}/pdf`} target="_blank" rel="noopener noreferrer" colorScheme="blue" size="sm">Download PDF</Button>
        </Flex>
      </Box>
    </Shell>
  );
}

function Shell({ company, children }) {
  return (
    <Box minH="100vh" bg="#F4F6F9" py={{ base: 4, md: 10 }} px={4}>
      <Box maxW="1000px" mx="auto">
        <Flex align="center" justify="space-between" mb={4} gap={3} wrap="wrap">
          <HStack spacing={3}>
            <img src={logo} alt="" style={{ height: 34 }} />
            <Box>
              <Heading size="sm" color="#275B9B">{company?.legalName || company?.name || ""}</Heading>
              {company?.gstin && <Text fontSize="xs" color="gray.500">GSTIN {company.gstin}</Text>}
            </Box>
          </HStack>
          <Text fontSize="sm" color="gray.500">Purchase order</Text>
        </Flex>
        {children}
      </Box>
    </Box>
  );
}
