import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Box,
  Flex,
  Spinner,
  Table,
  TableContainer,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
} from "@chakra-ui/react";
import { FiAlertTriangle, FiCheckCircle, FiDatabase, FiRefreshCw } from "react-icons/fi";
import { qk, getErrorMessage } from "../../../api/query";
import { inventoryStockService } from "../../../api/services/inventoryModule.service";
import { formatDateTimeForDisplay } from "../../../utils/dateHelpers";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { KPIGrid } from "../components";

const qty = (v) => (Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/**
 * Stock Reconcile: every stock row's stored quantity against its stock ledger (GET /inventory/stock/reconcile).
 * Nothing is changed by the check. A balance changes only with its postings, so a row that differs is never set by
 * hand here: it is reported.
 */
export default function StockReconcile() {
  // Under the stock key: a stock change (GRN post, issue, adjustment) makes it stale
  const reconcileQuery = useQuery({
    queryKey: qk.inventory.stock.extra("reconcile"),
    queryFn: async ({ signal }) => (await inventoryStockService.reconcile({ signal }))?.data ?? null,
    refetchOnWindowFocus: false,
  });
  const result = reconcileQuery.data;
  const rows = result?.mismatches || [];
  // MR lines whose issued quantity differs from what the stock ledger issued on them
  const issueRows = result?.issueMismatches || [];

  const kpis = result
    ? [
        { key: "rows", label: "Stock Rows Checked", colorScheme: "blue", icon: FiDatabase, value: result.stockRows || 0 },
        { key: "matched", label: "Match the Ledger", colorScheme: "green", icon: FiCheckCircle, value: result.matched || 0 },
        { key: "mismatches", label: "Differ from Ledger", colorScheme: "red", icon: FiAlertTriangle, value: rows.length },
      ]
    : [];

  return (
    <Box display="flex" flexDirection="column" h="100%">

      {/* KPI Cards */}
      <Box flexShrink={0} mb={2}>
        <KPIGrid kpis={kpis} loading={reconcileQuery.isLoading} />
      </Box>

      <Box bg="white" border="1px solid" borderColor="gray.200" borderRadius="lg" boxShadow="sm" flex="1" minH={0} display="flex" flexDirection="column">
        {/* Header: what this is + check again */}
        <Flex px={4} py={3} borderBottom="1px solid" borderColor="gray.100" justify="space-between" align={{ base: "stretch", md: "center" }} direction={{ base: "column", md: "row" }} gap={2}>
          <Box minW={0}>
            <Text fontSize="sm" fontWeight="700" color="gray.800">Stock rows that differ from the stock ledger</Text>
            <Text fontSize="xs" color="gray.500">
              Stored quantity on each stock row compared with the sum of its ledger entries. The check changes nothing;
              a row listed here should never happen: report it to the system administrator.
              {result?.checkedAt ? ` Checked ${formatDateTimeForDisplay(result.checkedAt)}.` : ""}
            </Text>
          </Box>
          <CustomButton
            designType={3}
            onClick={() => reconcileQuery.refetch()}
            isLoading={reconcileQuery.isFetching}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            <FiRefreshCw style={{ marginRight: "4px" }} /> Check again
          </CustomButton>
        </Flex>

        <TableContainer flex="1" overflowY="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50" position="sticky" top={0} zIndex={1}>
              <Tr>
                <Th fontSize="xs">#</Th>
                <Th fontSize="xs">Item</Th>
                <Th fontSize="xs">Location</Th>
                <Th fontSize="xs">Batch</Th>
                <Th fontSize="xs" isNumeric>Stored Qty</Th>
                <Th fontSize="xs" isNumeric>Ledger Qty</Th>
                <Th fontSize="xs" isNumeric>Difference</Th>
              </Tr>
            </Thead>
            <Tbody>
              {reconcileQuery.isLoading ? (
                <Tr>
                  <Td colSpan={7} textAlign="center" py={8}><Spinner color="teal.400" /></Td>
                </Tr>
              ) : reconcileQuery.isError ? (
                <Tr>
                  <Td colSpan={7} textAlign="center" py={8} fontSize="sm" color="red.500">
                    {getErrorMessage(reconcileQuery.error, "Could not run the check")}
                  </Td>
                </Tr>
              ) : rows.length === 0 ? (
                <Tr>
                  <Td colSpan={7} textAlign="center" py={8} fontSize="sm" color="green.600">
                    Every stock row matches the stock ledger.
                  </Td>
                </Tr>
              ) : (
                rows.map((row, index) => (
                  <Tr key={row.stockId}>
                    <Td fontSize="xs">{index + 1}</Td>
                    <Td>
                      <Text fontSize="xs" fontWeight="600">{row.itemName || "-"}</Text>
                      <Text fontSize="0.65rem" color="gray.500">
                        {[row.itemType, row.itemCode].filter(Boolean).join(" · ")}
                      </Text>
                    </Td>
                    <Td fontSize="xs">{row.locationName || "-"}</Td>
                    <Td fontSize="xs">{row.batchNumber || "-"}</Td>
                    <Td fontSize="xs" isNumeric>{qty(row.storedQty)} {row.unit}</Td>
                    <Td fontSize="xs" isNumeric>{qty(row.ledgerQty)} {row.unit}</Td>
                    <Td isNumeric>
                      <Badge colorScheme={row.difference > 0 ? "orange" : "red"} fontSize="xs" textTransform="none">
                        {row.difference > 0 ? "+" : ""}{qty(row.difference)}
                      </Badge>
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </TableContainer>

        {issueRows.length > 0 && (
          <Box borderTop="1px solid" borderColor="gray.200">
            <Box px={4} py={3}>
              <Text fontSize="sm" fontWeight="700" color="gray.800">MR lines whose issued quantity differs from the stock ledger</Text>
              <Text fontSize="xs" color="gray.500">
                The quantity an MR line shows as issued compared with what the stock ledger issued and took back on it.
                This should never happen: report it to the system administrator.
              </Text>
            </Box>
            <TableContainer maxH="40vh" overflowY="auto">
              <Table size="sm" variant="simple">
                <Thead bg="gray.50" position="sticky" top={0} zIndex={1}>
                  <Tr>
                    <Th fontSize="xs">MR</Th>
                    <Th fontSize="xs">Line</Th>
                    <Th fontSize="xs">Item</Th>
                    <Th fontSize="xs" isNumeric>Issued on the MR</Th>
                    <Th fontSize="xs" isNumeric>Issued in the Ledger</Th>
                    <Th fontSize="xs" isNumeric>Difference</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {issueRows.map((row) => (
                    <Tr key={`${row.mrId}-${row.lineNo}`}>
                      <Td fontSize="xs" fontWeight="600">{row.mrNumber || "-"}</Td>
                      <Td fontSize="xs">{row.lineNo}</Td>
                      <Td fontSize="xs">{row.itemName || "-"}</Td>
                      <Td fontSize="xs" isNumeric>{qty(row.issuedQty)} {row.unit}</Td>
                      <Td fontSize="xs" isNumeric>{qty(row.ledgerQty)} {row.unit}</Td>
                      <Td isNumeric>
                        <Badge colorScheme={row.difference > 0 ? "orange" : "red"} fontSize="xs" textTransform="none">
                          {row.difference > 0 ? "+" : ""}{qty(row.difference)}
                        </Badge>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </TableContainer>
          </Box>
        )}
      </Box>
    </Box>
  );
}
