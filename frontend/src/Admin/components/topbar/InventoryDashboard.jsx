import { useState, useEffect } from "react";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Box,
  Grid,
  Flex,
  Text,
  Button,
  VStack,
  HStack,
  Spinner,
  Badge,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  useColorModeValue,
  Icon,
  Alert,
  AlertIcon,
  Progress,
} from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import {
  FiPackage,
  FiAlertTriangle,
  FiClipboard,
  FiShoppingCart,
  FiTruck,
  FiCheckCircle,
  FiClock,
  FiSettings,
} from "react-icons/fi";
import { inventoryDashboardService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";

// Approvers decide on MRs from Inventory > Review, on its "Pending review" tab (others see the MR list)
const REVIEW_URL = "/admin/inventory/review?tab=pending";
// The PO list keeps its column filters in the URL (?f=, ListingLayout urlState): open it on "Pending approval"
const PO_PENDING_URL = `/admin/inventory/purchase-order?${new URLSearchParams({
  f: JSON.stringify([{ columnName: "poStatus", searchType: "eq", searchValue: "pending_approval" }]),
})}`;
// The stock adjustment list has no status filter in its URL (its API reads adjustmentStatus, not ?f=): plain list
const ADJUSTMENT_URL = "/admin/inventory/stock-adjustment";

// Format currency
const formatCurrency = (value) => {
  if (value >= 10000000) return `₹${(value / 10000000).toFixed(2)}Cr`;
  if (value >= 100000) return `₹${(value / 100000).toFixed(2)}L`;
  if (value >= 1000) return `₹${(value / 1000).toFixed(1)}K`;
  return `₹${value?.toFixed(2) || 0}`;
};

// Format number
const formatNumber = (value) => {
  if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  return value?.toString() || "0";
};

// KPI Card Component - Compact Version
const KPICard = ({ icon, label, value, subLabel, color, onClick }) => {
  const cardBg = useColorModeValue("white", "gray.800");
  const iconBg = useColorModeValue(`${color}.50`, `${color}.900`);

  return (
    <Box
      bg={cardBg}
      borderRadius="md"
      p={3}
      boxShadow="sm"
      cursor={onClick ? "pointer" : "default"}
      onClick={onClick}
      transition="all 0.2s"
      _hover={onClick ? { boxShadow: "md", transform: "translateY(-1px)" } : {}}
      borderLeft="3px solid"
      borderLeftColor={`${color}.500`}
    >
      <Flex justify="space-between" align="flex-start">
        <Box>
          <Text fontSize="xs" color="gray.500" fontWeight="medium">
            {label}
          </Text>
          <Text fontSize="lg" fontWeight="bold" color={`${color}.600`} mt={0.5}>
            {value}
          </Text>
          {subLabel && (
            <Text fontSize="0.65rem" color="gray.400" mt={0.5}>
              {subLabel}
            </Text>
          )}
        </Box>
        <Box p={2} bg={iconBg} borderRadius="md">
          <Icon as={icon} boxSize={4} color={`${color}.500`} />
        </Box>
      </Flex>
    </Box>
  );
};

// Section Header Component - Compact Version
const SectionHeader = ({ title, actionLabel, onAction }) => (
  <Flex justify="space-between" align="center" mb={2} pb={1} borderBottom="1px solid" borderBottomColor="gray.200">
    <Text fontSize="sm" fontWeight="semibold" color="blue.800">
      {title}
    </Text>
    {actionLabel && (
      <Button size="xs" colorScheme="blue" variant="ghost" onClick={onAction} fontSize="xs">
        {actionLabel}
      </Button>
    )}
  </Flex>
);

export default function InventoryDashboard() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  // Review is the approvers' page (route permission materialRequisition_approve)
  const mrApprovalsUrl = hasPermission("materialRequisition_approve") ? REVIEW_URL : "/admin/inventory/material-requisition";
  // Low stock is the MR page's Low stock list (owner 2026-11-11), bought by an MR for stock; who may not read stock sees the count
  const openLowStock = hasPermission("inventoryStock_read") ? () => navigate("/admin/inventory/material-requisition?view=low") : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [dashboardData, setDashboardData] = useState(null);

  const cardBg = useColorModeValue("white", "gray.800");

  // Fetch dashboard data
  useEffect(() => {
    fetchDashboardData();
  }, []);

  const fetchDashboardData = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await inventoryDashboardService.getAll();
      if (response?.status) {
        setDashboardData(response.data?.data || response.data);
      } else {
        setError("Failed to load dashboard data");
      }
    } catch (err) {
      console.error("Dashboard error:", err);
      setError(err.message || "Failed to load dashboard data");
    } finally {
      setLoading(false);
    }
  };

  // Loading state
  if (loading) {
    return (
      <Flex justify="center" align="center" minH="400px">
        <VStack spacing={4}>
          <Spinner size="xl" color="blue.500" thickness="4px" />
          <Text color="gray.500">Loading dashboard...</Text>
        </VStack>
      </Flex>
    );
  }

  // Error state
  if (error) {
    return (
      <Box p={6}>
        <Alert status="error" borderRadius="md">
          <AlertIcon />
          {error}
          <Button ml={4} size="sm" onClick={fetchDashboardData}>
            Retry
          </Button>
        </Alert>
      </Box>
    );
  }

  const {
    stockSummary = {},
    pendingApprovals = {},
    recentTransactions = [],
    lowStockCount = {},
    stockByCategory = [],
    todayActivity = {},
    grnsPendingQC = {},
  } = dashboardData || {};

  return (
    <>

      <Box p={3} bg="#f5f7fa" minH="100vh">
        {/* KPI Cards */}
        <Grid templateColumns={{ base: "1fr", sm: "repeat(2, 1fr)", md: "repeat(3, 1fr)", lg: "repeat(5, 1fr)" }} gap={2} mb={4}>
          <KPICard
            icon={FiPackage}
            label="Stock value (now)"
            value={formatCurrency(stockSummary.totalValue || 0)}
            // Distinct items (one item can sit in several bins / batches: totalItems counts those rows)
            subLabel={`${formatNumber(stockSummary.uniqueProducts || 0)} items in stock`}
            color="blue"
            onClick={() => navigate("/admin/manufacturing/tracking")}
          />
          <KPICard
            icon={FiAlertTriangle}
            label="Below Reorder Level"
            value={lowStockCount.total || 0}
            subLabel={`${lowStockCount.critical || 0} critical items`}
            color={lowStockCount.critical > 0 ? "red" : "orange"}
            // Items whose projected stock is at or below their reorder level: Material Planning proposes what to buy
            onClick={openLowStock}
          />
          <KPICard
            icon={FiClock}
            label="Pending Approvals"
            value={pendingApprovals.total || 0}
            subLabel={`${pendingApprovals.materialRequisitions || 0} extra requests, ${pendingApprovals.purchaseRequisitions || 0} requisitions`}
            color="orange"
            onClick={() => navigate(mrApprovalsUrl)}
          />
          <KPICard
            icon={FiSettings}
            label="GRNs Pending QC"
            value={grnsPendingQC.total || 0}
            subLabel={`${grnsPendingQC.draft || 0} draft GRNs`}
            color={grnsPendingQC.total > 0 ? "purple" : "gray"}
            onClick={() => navigate("/admin/inventory/grn")}
          />
          <KPICard
            icon={FiCheckCircle}
            label="Today's Activity"
            value={todayActivity.totalTransactions || 0}
            subLabel={`${todayActivity.grnsCreated || 0} GRNs, ${todayActivity.issuesCreated || 0} Issues`}
            color="green"
          />
        </Grid>

        {/* Main Content Grid */}
        <Grid templateColumns={{ base: "1fr", lg: "2fr 1fr" }} gap={3}>
          {/* Left Column */}
          <VStack spacing={3} align="stretch">
            {/* Recent Transactions */}
            <Box bg={cardBg} borderRadius="md" p={3} boxShadow="sm">
              <SectionHeader
                title="Recent Transactions"
                actionLabel="View All"
                onAction={() => navigate("/admin/manufacturing/tracking")}
              />
              {recentTransactions.length > 0 ? (
                <Table size="sm" variant="simple">
                  <Thead bg="gray.50">
                    <Tr>
                      <Th fontSize="xs" py={1}>Transaction ID</Th>
                      <Th fontSize="xs" py={1}>Type</Th>
                      <Th fontSize="xs" py={1}>Item</Th>
                      <Th fontSize="xs" py={1} isNumeric>Qty</Th>
                      <Th fontSize="xs" py={1}>Date</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {recentTransactions.slice(0, 5).map((tx, index) => (
                      <Tr key={index}>
                        <Td fontWeight="medium" color="blue.600" fontSize="xs" py={1}>
                          {tx.transactionId || "-"}
                        </Td>
                        <Td py={1}>
                          <Badge
                            colorScheme={tx.quantity > 0 ? "green" : "red"}
                            fontSize="0.65rem"
                          >
                            {tx.type || tx.transactionType}
                          </Badge>
                        </Td>
                        <Td fontSize="xs" py={1}>{tx.itemName || "-"}</Td>
                        <Td isNumeric py={1}>
                          <Text fontSize="xs" color={tx.quantity > 0 ? "green.500" : "red.500"}>
                            {tx.quantity > 0 ? "+" : ""}
                            {tx.quantity} {tx.unit}
                          </Text>
                        </Td>
                        <Td color="gray.500" fontSize="xs" py={1}>
                          {tx.transactionDate
                            ? formatDate(tx.transactionDate)
                            : "-"}
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              ) : (
                <Text color="gray.500" textAlign="center" py={2} fontSize="xs">
                  No recent transactions
                </Text>
              )}
            </Box>

            {/* Stock by Category */}
            <Box bg={cardBg} borderRadius="md" p={3} boxShadow="sm">
              <SectionHeader title="Stock Distribution by Category" />
              {stockByCategory.length > 0 ? (
                <VStack spacing={2} align="stretch">
                  {stockByCategory.map((cat, index) => (
                    <Box key={index}>
                      <Flex justify="space-between" mb={0.5}>
                        <Text fontSize="xs" fontWeight="medium">
                          {cat.category || "Unknown"}
                        </Text>
                        <Text fontSize="xs" color="gray.500">
                          {formatCurrency(cat.value)} ({cat.percentage}%)
                        </Text>
                      </Flex>
                      <Progress
                        value={cat.percentage}
                        size="xs"
                        colorScheme={
                          index === 0
                            ? "blue"
                            : index === 1
                            ? "green"
                            : index === 2
                            ? "purple"
                            : "orange"
                        }
                        borderRadius="full"
                      />
                    </Box>
                  ))}
                </VStack>
              ) : (
                <Text color="gray.500" textAlign="center" py={2} fontSize="xs">
                  No stock data available
                </Text>
              )}
            </Box>
          </VStack>

          {/* Right Column */}
          <VStack spacing={3} align="stretch">
            {/* Pending Approvals Detail */}
            <Box bg={cardBg} borderRadius="md" p={3} boxShadow="sm">
              <SectionHeader
                title="Pending Approvals"
              />
              <VStack spacing={2} align="stretch">
                <Flex
                  justify="space-between"
                  align="center"
                  p={2}
                  bg="orange.50"
                  borderRadius="md"
                  cursor="pointer"
                  onClick={() => navigate(mrApprovalsUrl)}
                  _hover={{ bg: "orange.100" }}
                >
                  <HStack>
                    <Icon as={FiClipboard} color="orange.500" boxSize={3} />
                    <Text fontWeight="medium" fontSize="xs">Material Requisitions (MR)</Text>
                  </HStack>
                  <Badge colorScheme="orange" fontSize="xs" px={2}>
                    {pendingApprovals.materialRequisitions || 0}
                  </Badge>
                </Flex>

                {/* Purchase Requisitions (made on Material Planning) wait for their one approval on Inventory › Review */}
                <Flex
                  justify="space-between"
                  align="center"
                  p={2}
                  bg="orange.50"
                  borderRadius="md"
                  cursor="pointer"
                  onClick={() => navigate(mrApprovalsUrl)}
                  _hover={{ bg: "orange.100" }}
                  data-testid="pending-prqs"
                >
                  <HStack>
                    <Icon as={FiClipboard} color="orange.500" boxSize={3} />
                    <Text fontWeight="medium" fontSize="xs">Purchase Requisitions</Text>
                  </HStack>
                  <Badge colorScheme="orange" fontSize="xs" px={2}>
                    {pendingApprovals.purchaseRequisitions || 0}
                  </Badge>
                </Flex>

                <Flex
                  justify="space-between"
                  align="center"
                  p={2}
                  bg="blue.50"
                  borderRadius="md"
                  cursor="pointer"
                  onClick={() => navigate(PO_PENDING_URL)}
                  _hover={{ bg: "blue.100" }}
                >
                  <HStack>
                    <Icon as={FiShoppingCart} color="blue.500" boxSize={3} />
                    <Text fontWeight="medium" fontSize="xs">Purchase Orders</Text>
                  </HStack>
                  <Badge colorScheme="blue" fontSize="xs" px={2}>
                    {pendingApprovals.purchaseOrders || 0}
                  </Badge>
                </Flex>

                <Flex
                  justify="space-between"
                  align="center"
                  p={2}
                  bg="purple.50"
                  borderRadius="md"
                  cursor="pointer"
                  onClick={() => navigate(ADJUSTMENT_URL)}
                  _hover={{ bg: "purple.100" }}
                >
                  <HStack>
                    <Icon as={FiCheckCircle} color="purple.500" boxSize={3} />
                    <Text fontWeight="medium" fontSize="xs">Stock Adjustments</Text>
                  </HStack>
                  <Badge colorScheme="purple" fontSize="xs" px={2}>
                    {pendingApprovals.stockAdjustments || 0}
                  </Badge>
                </Flex>
              </VStack>
            </Box>

            {/* Below reorder level */}
            <Box bg={cardBg} borderRadius="md" p={3} boxShadow="sm">
              <SectionHeader
                title="Below Reorder Level"
                actionLabel={openLowStock ? "View All" : undefined}
                onAction={openLowStock}
              />
              <VStack spacing={2} align="stretch">
                {lowStockCount.critical > 0 && (
                  <Alert status="error" borderRadius="md" py={1} px={2}>
                    <AlertIcon boxSize={3} />
                    <Box flex="1">
                      <Text fontWeight="bold" fontSize="xs">
                        Critical ({lowStockCount.critical})
                      </Text>
                      <Text fontSize="0.65rem">Immediate action required</Text>
                    </Box>
                  </Alert>
                )}
                {lowStockCount.high > 0 && (
                  <Alert status="warning" borderRadius="md" py={1} px={2}>
                    <AlertIcon boxSize={3} />
                    <Box flex="1">
                      <Text fontWeight="bold" fontSize="xs">
                        High Priority ({lowStockCount.high})
                      </Text>
                      <Text fontSize="0.65rem">Order soon</Text>
                    </Box>
                  </Alert>
                )}
                {lowStockCount.medium > 0 && (
                  <Alert status="info" borderRadius="md" py={1} px={2}>
                    <AlertIcon boxSize={3} />
                    <Box flex="1">
                      <Text fontWeight="bold" fontSize="xs">
                        Medium Priority ({lowStockCount.medium})
                      </Text>
                      <Text fontSize="0.65rem">Monitor closely</Text>
                    </Box>
                  </Alert>
                )}
                {lowStockCount.total === 0 && (
                  <Alert status="success" borderRadius="md" py={1} px={2}>
                    <AlertIcon boxSize={3} />
                    <Text fontSize="xs">No item is at or below its reorder level</Text>
                  </Alert>
                )}
              </VStack>
            </Box>

            {/* Quick Actions */}
            <Box bg={cardBg} borderRadius="md" p={3} boxShadow="sm">
              <SectionHeader title="Quick Actions" />
              <Grid templateColumns="repeat(2, 1fr)" gap={2}>
                <Button
                  size="xs"
                  leftIcon={<FiClipboard size={10} />}
                  colorScheme="blue"
                  variant="outline"
                  onClick={() => navigate("/admin/inventory/material-requisition/new")}
                  fontSize="xs"
                >
                  Create MR
                </Button>
                <Button
                  size="xs"
                  leftIcon={<FiShoppingCart size={10} />}
                  colorScheme="green"
                  variant="outline"
                  onClick={() => navigate("/admin/inventory/purchase-order/create")}
                  fontSize="xs"
                >
                  New PO
                </Button>
                <Button
                  size="xs"
                  leftIcon={<FiTruck size={10} />}
                  colorScheme="purple"
                  variant="outline"
                  onClick={() => navigate("/admin/inventory/grn/create")}
                  fontSize="xs"
                >
                  New GRN
                </Button>
                <Button
                  size="xs"
                  leftIcon={<FiPackage size={10} />}
                  colorScheme="orange"
                  variant="outline"
                  onClick={() => navigate("/admin/manufacturing/material-issue/create")}
                  fontSize="xs"
                >
                  Issue
                </Button>
              </Grid>
            </Box>
          </VStack>
        </Grid>
      </Box>
    </>
  );
}
