import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Box,
  Flex,
  HStack,
  Spinner,
  Table,
  TableContainer,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tooltip,
  Tr,
} from "@chakra-ui/react";
import { FiAlertTriangle, FiCheckCircle, FiDatabase, FiRefreshCw, FiTool } from "react-icons/fi";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { inventoryStockService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { formatDateTimeForDisplay } from "../../../utils/dateHelpers";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { KPIGrid, ReasonDialog } from "../components";

const qty = (v) => (Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/**
 * Stock Reconcile: every stock row's stored quantity against its stock ledger (GET /inventory/stock/reconcile).
 * Nothing is changed by the check; "Rebuild" sets one row's quantity to what its ledger says.
 */
export default function StockReconcile() {
  const { hasPermission } = usePermission();
  const { showSuccess } = useCustomToast();
  const canRebuild = hasPermission("inventoryStock_adjust");
  const [rebuildTarget, setRebuildTarget] = useState(null);

  // Under the stock key: a stock change (GRN post, issue, adjustment, rebuild) makes it stale
  const reconcileQuery = useQuery({
    queryKey: qk.inventory.stock.extra("reconcile"),
    queryFn: async ({ signal }) => (await inventoryStockService.reconcile({ signal }))?.data ?? null,
    refetchOnWindowFocus: false,
  });
  const result = reconcileQuery.data;
  const rows = result?.mismatches || [];

  const { run: rebuild, isPending: rebuilding } = useDocMutation(inventoryStockService.rebuild, { invalidate: "stock" });

  const handleRebuild = async () => {
    const response = await rebuild(rebuildTarget.stockId);
    showSuccess("Stock rebuilt", response?.message || `${rebuildTarget.itemName} now matches the stock ledger`);
    setRebuildTarget(null);
  };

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
              Stored quantity on each stock row compared with the sum of its ledger entries. The check changes nothing.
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
                <Th fontSize="xs" isNumeric>Ledger Rows</Th>
                <Th fontSize="xs">Actions</Th>
              </Tr>
            </Thead>
            <Tbody>
              {reconcileQuery.isLoading ? (
                <Tr>
                  <Td colSpan={9} textAlign="center" py={8}><Spinner color="teal.400" /></Td>
                </Tr>
              ) : reconcileQuery.isError ? (
                <Tr>
                  <Td colSpan={9} textAlign="center" py={8} fontSize="sm" color="red.500">
                    {getErrorMessage(reconcileQuery.error, "Could not run the check")}
                  </Td>
                </Tr>
              ) : rows.length === 0 ? (
                <Tr>
                  <Td colSpan={9} textAlign="center" py={8} fontSize="sm" color="green.600">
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
                    <Td fontSize="xs" isNumeric>
                      {row.ledgerRows ?? 0}
                      {row.hasOpening ? <Text as="span" color="gray.500"> (opening)</Text> : null}
                    </Td>
                    <Td>
                      <HStack spacing={1}>
                        {canRebuild && (
                          <Tooltip label="Rebuild: set the stored quantity to the ledger quantity" placement="top">
                            <span>
                              <CustomIconButton
                                designType={1}
                                icon={<FiTool color="#DD6B20" />}
                                onClick={() => setRebuildTarget(row)}
                                size="xs"
                                aria-label="Rebuild from ledger"
                              />
                            </span>
                          </Tooltip>
                        )}
                      </HStack>
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </TableContainer>
      </Box>

      {/* Rebuild confirmation (no reason is stored: the ledger is the record) */}
      <ReasonDialog
        isOpen={!!rebuildTarget}
        title={`Rebuild ${rebuildTarget?.itemName || "stock row"} from the ledger?`}
        prompt={rebuildTarget
          ? `The stored quantity ${qty(rebuildTarget.storedQty)} ${rebuildTarget.unit || ""} becomes ${qty(rebuildTarget.ledgerQty)} ${rebuildTarget.unit || ""}, the total of its stock ledger entries. Use this only after checking why they differ.`
          : ""}
        placeholder="Note (optional, not saved)"
        minLength={0}
        confirmLabel="Rebuild"
        closeLabel="Back"
        colorScheme="orange"
        onConfirm={handleRebuild}
        onClose={() => setRebuildTarget(null)}
        isLoading={rebuilding}
      />
    </Box>
  );
}
