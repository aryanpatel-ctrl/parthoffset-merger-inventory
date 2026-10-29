import { useState, useEffect, useMemo } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  HStack,
  Text,
  Badge,
  Box,
  Spinner,
  Center,
} from "@chakra-ui/react";
import apiClient from "../../../../../api/client";
import Pagination from "../../../../../Admin/components/Pagination";

export default function ProductRateGsmHistoryModal({
  isOpen,
  onClose,
  productId,
  productCode,
  productName,
  historyType = "all",
}) {
  const [allHistory, setAllHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  // Reset page to 1 whenever modal opens, product changes, or historyType switches
  useEffect(() => {
    if (isOpen) {
      setPage(1);
    }
  }, [isOpen, productId, historyType]);

  useEffect(() => {
    if (!isOpen || !productId) return;

    let isMounted = true;
    const fetchHistory = async () => {
      try {
        setLoading(true);
        setError(null);
        setPage(1);
        const res = await apiClient.get(
          `/product/rate-gsm-history?productId=${productId}&includeOrders=true&limit=all`
        );
        if (!isMounted) return;

        // Safely extract items from response
        const paginationObj =
          res?.data && typeof res.data === "object" && !Array.isArray(res.data)
            ? res.data
            : res?.data?.data && typeof res.data.data === "object" && !Array.isArray(res.data.data)
            ? res.data.data
            : typeof res === "object" && !Array.isArray(res)
            ? res
            : {};

        const items =
          Array.isArray(paginationObj?.data)
            ? paginationObj.data
            : Array.isArray(res?.data)
            ? res.data
            : Array.isArray(res)
            ? res
            : [];

        setAllHistory(items);
      } catch (err) {
        if (isMounted) {
          setError(err?.message || "Failed to load product history");
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    fetchHistory();

    return () => {
      isMounted = false;
    };
  }, [isOpen, productId]);

  // Filter history based on historyType ('gsm', 'rate', or 'all')
  const filteredHistory = useMemo(() => {
    if (!allHistory || allHistory.length === 0) return [];
    if (historyType === "gsm") {
      return allHistory.filter((h) => {
        const hasGsmChange = h.gsmChanged === true || Boolean(h.gsmReason);
        const hasGsmTransition =
          h.oldGsm !== null &&
          h.oldGsm !== undefined &&
          h.oldGsm !== "" &&
          h.newGsm !== null &&
          h.newGsm !== undefined &&
          h.newGsm !== "" &&
          String(h.oldGsm) !== String(h.newGsm);
        const hasGsmVal =
          (h.newGsm !== null && h.newGsm !== undefined && h.newGsm !== "" && h.newGsm !== "-") ||
          (h.gsm !== null && h.gsm !== undefined && h.gsm !== "" && !isNaN(Number(h.gsm)) && Number(h.gsm) > 0);
        return hasGsmChange || hasGsmTransition || hasGsmVal;
      });
    }
    if (historyType === "rate") {
      return allHistory.filter((h) => {
        const hasRateChange = h.rateChanged === true || Boolean(h.rateReason);
        const hasRateTransition =
          h.oldRate !== null &&
          h.oldRate !== undefined &&
          h.oldRate !== "" &&
          h.newRate !== null &&
          h.newRate !== undefined &&
          h.newRate !== "" &&
          Number(h.oldRate) !== Number(h.newRate);
        const hasRateVal =
          (h.newRate !== null && h.newRate !== undefined && h.newRate !== "" && h.newRate !== "-") ||
          (h.rate !== null && h.rate !== undefined && h.rate !== "" && !isNaN(Number(h.rate)) && Number(h.rate) > 0);
        return hasRateChange || hasRateTransition || hasRateVal;
      });
    }
    return allHistory;
  }, [allHistory, historyType]);

  const totalDocs = filteredHistory.length;
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit));

  // Reset page to 1 if page exceeds totalPages (e.g. after changing limit or filtering)
  useEffect(() => {
    if (page > totalPages) {
      setPage(1);
    }
  }, [totalPages, page]);

  const displayedHistory = useMemo(() => {
    const startIndex = (page - 1) * limit;
    return filteredHistory.slice(startIndex, startIndex + limit);
  }, [filteredHistory, page, limit]);

  const formatDateTime = (dateStr) => {
    if (!dateStr) return "-";
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return "-";
      const day = String(d.getDate()).padStart(2, "0");
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const year = d.getFullYear();
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, "0");
      const ampm = hours >= 12 ? "PM" : "AM";
      hours = hours % 12;
      hours = hours ? hours : 12;
      const formattedHours = String(hours).padStart(2, "0");
      return `${day}/${month}/${year}, ${formattedHours}:${minutes} ${ampm}`;
    } catch (err) {
      return "-";
    }
  };

  const handleClose = () => {
    setPage(1);
    if (onClose) onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="5xl"
      isCentered
      scrollBehavior="inside"
      trapFocus={false}
      blockScrollOnMount={false}
    >
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
      <ModalContent borderRadius="xl" boxShadow="2xl" maxH="85vh" overflow="hidden">
        <ModalHeader borderBottom="1px solid #E2E8F0" py={3} px={5} bg="#F8FAFC">
          <HStack justify="space-between" pr={6} wrap="wrap">
            <HStack spacing={2}>
              <Text fontSize="md" fontWeight="bold" color="#275B9B">
                {historyType === "rate" ? "Rate History" : historyType === "gsm" ? "GSM History" : "Rate & GSM History"}
              </Text>
              {(productCode || productName) && (
                <Badge colorScheme="blue" fontSize="11px" px={2} py={0.5} borderRadius="md">
                  {productCode ? `${productCode} - ` : ""}{productName || "Product"}
                </Badge>
              )}
            </HStack>
          </HStack>
        </ModalHeader>
        <ModalCloseButton top={3} onClick={handleClose} />

        <ModalBody p={4} overflowY="auto">
          {loading ? (
            <Center py={10}>
              <HStack spacing={3}>
                <Spinner size="md" color="#275B9B" thickness="3px" />
                <Text fontSize="sm" color="gray.600">
                  Loading Rate & GSM History...
                </Text>
              </HStack>
            </Center>
          ) : error ? (
            <Box p={4} bg="red.50" color="red.600" borderRadius="md" textAlign="center" fontSize="sm">
              {error}
            </Box>
          ) : filteredHistory.length === 0 ? (
            <Box py={8} textAlign="center" color="gray.500" fontStyle="italic" fontSize="sm">
              {historyType === "rate"
                ? "No rate change history recorded for this product."
                : historyType === "gsm"
                ? "No GSM change history recorded for this product."
                : "No rate or GSM change history recorded for this product."}
            </Box>
          ) : (
            <Box border="1px solid #E2E8F0" borderRadius="md" overflow="hidden">
              <Table size="sm" variant="simple" bg="white">
                <Thead bg="#EDF2F7">
                  <Tr>
                    <Th fontSize="11px" py={2} color="gray.700" whiteSpace="nowrap">
                      Date & Time
                    </Th>
                    <Th fontSize="11px" py={2} color="gray.700" whiteSpace="nowrap">
                      Quantity
                    </Th>
                    <Th fontSize="11px" py={2} color="gray.700" whiteSpace="nowrap">
                      Rate
                    </Th>
                    <Th fontSize="11px" py={2} color="gray.700" whiteSpace="nowrap">
                      GSM
                    </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {displayedHistory.map((h, idx) => {
                    const hasOldRate =
                      h.oldRate !== null &&
                      h.oldRate !== undefined &&
                      h.oldRate !== "" &&
                      !isNaN(Number(h.oldRate));
                    const hasNewRate =
                      h.newRate !== null &&
                      h.newRate !== undefined &&
                      h.newRate !== "" &&
                      !isNaN(Number(h.newRate));
                    const oldRateStr = hasOldRate ? Number(h.oldRate).toFixed(2) : null;
                    const newRateStr = hasNewRate ? Number(h.newRate).toFixed(2) : "-";

                    const hasOldGsm =
                      h.oldGsm !== null && h.oldGsm !== undefined && h.oldGsm !== "";
                    const hasNewGsm =
                      h.newGsm !== null && h.newGsm !== undefined && h.newGsm !== "";
                    const oldGsmStr = hasOldGsm ? h.oldGsm : null;
                    const newGsmStr = hasNewGsm ? h.newGsm : "-";

                    const hasOldQty =
                      h.oldQuantity !== null &&
                      h.oldQuantity !== undefined &&
                      h.oldQuantity !== "" &&
                      !isNaN(Number(h.oldQuantity));
                    const hasNewQty =
                      h.quantity !== null &&
                      h.quantity !== undefined &&
                      h.quantity !== "" &&
                      !isNaN(Number(h.quantity));
                    const oldQtyStr = hasOldQty ? Number(h.oldQuantity).toLocaleString() : null;
                    const newQtyStr = hasNewQty ? Number(h.quantity).toLocaleString() : "-";

                    const qtyDisplay =
                      h.quantity !== null && h.quantity !== undefined && h.quantity !== ""
                        ? Number(h.quantity).toLocaleString()
                        : "-";

                    return (
                      <Tr
                        key={h._id ? `${h._id}-${idx}` : idx}
                        _hover={{ bg: "#F8FAFC" }}
                        bg={idx % 2 === 0 ? "white" : "#FAFAFA"}
                      >
                        <Td fontSize="12px" py={2} whiteSpace="nowrap">
                          {formatDateTime(h.createdAt)}
                        </Td>
                        <Td fontSize="12px" py={2} fontWeight="600" color="gray.800" whiteSpace="nowrap">
                          {hasOldQty && hasNewQty && Number(h.oldQuantity) !== Number(h.quantity) ? (
                            <HStack spacing={1}>
                              <Text as="span" color="gray.400" textDecoration="line-through" fontSize="11px">
                                {oldQtyStr}
                              </Text>
                              <Text as="span" color="blue.500" fontSize="11px">
                                ➔
                              </Text>
                              <Text as="span" color="blue.700" fontWeight="bold" fontSize="12px">
                                {newQtyStr}
                              </Text>
                            </HStack>
                          ) : (
                            qtyDisplay
                          )}
                        </Td>
                        <Td fontSize="12px" py={2} whiteSpace="nowrap">
                          {hasOldRate && hasNewRate && Number(h.oldRate) !== Number(h.newRate) ? (
                            <HStack spacing={1}>
                              <Text as="span" color="gray.400" textDecoration="line-through" fontSize="11px">
                                {oldRateStr}
                              </Text>
                              <Text as="span" color="blue.500" fontSize="11px">
                                ➔
                              </Text>
                              <Text as="span" color="green.600" fontWeight="bold" fontSize="12px">
                                {newRateStr}
                              </Text>
                            </HStack>
                          ) : (
                            <Text as="span" fontWeight="500">
                              {newRateStr}
                            </Text>
                          )}
                        </Td>
                        <Td fontSize="12px" py={2} whiteSpace="nowrap">
                          {hasOldGsm && hasNewGsm && String(h.oldGsm) !== String(h.newGsm) ? (
                            <HStack spacing={1}>
                              <Text as="span" color="gray.400" textDecoration="line-through" fontSize="11px">
                                {oldGsmStr}
                              </Text>
                              <Text as="span" color="blue.500" fontSize="11px">
                                ➔
                              </Text>
                              <Text as="span" color="purple.600" fontWeight="bold" fontSize="12px">
                                {newGsmStr}
                              </Text>
                            </HStack>
                          ) : (
                            <Text as="span" fontWeight="500">
                              {newGsmStr}
                            </Text>
                          )}
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
            </Box>
          )}

        </ModalBody>

        <ModalFooter borderTop="1px solid #E2E8F0" py={2} px={4} bg="#F8FAFC" display="flex" alignItems="center">
          <Box flex="1">
            {!loading && filteredHistory.length > 0 && (
              <Pagination
                page={page}
                setPage={setPage}
                lastPage={totalPages}
                totalDocs={totalDocs}
                limit={limit}
                setLimit={(newLimit) => {
                  setLimit(Number(newLimit));
                  setPage(1);
                }}
              />
            )}
          </Box>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
