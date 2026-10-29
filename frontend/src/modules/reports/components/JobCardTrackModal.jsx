//JobCardTrackModal.jsx//

import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  Box,
  Flex,
  Heading,
  Text,
  Badge,
  HStack,
  VStack,
  Spinner,
  Select,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Button,
  SimpleGrid,
  Link,
  Icon,
  Tooltip,
  Collapse,
  Progress,
} from "@chakra-ui/react";
import {
  FiTrendingUp,
  FiCheckCircle,
  FiClock,
  FiEye,
  FiSend,
  FiAlertCircle,
  FiAlertTriangle,
  FiXCircle,
  FiExternalLink,
  FiLayers,
  FiUser,
  FiFileText,
  FiPackage,
  FiChevronDown,
  FiChevronUp,
  FiCheck,
  FiSearch,
  FiX,
} from "react-icons/fi";
import apiClient from "../../../api/client";

// Clean date/time formatter
const formatDisplayDateTime = (dateStr) => {
  if (!dateStr || dateStr === "-") return "-";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
};

const formatShortDateTime = (dateStr) => {
  if (!dateStr || dateStr === "-") return "";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return (
    d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) +
    " " +
    d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })
  );
};

// Status badge styling helper with clean solid colors
const getPlateStatusBadge = (status) => {
  const norm = String(status || "").toLowerCase().trim();
  if (norm === "approved") {
    return { bg: "#E8FFF3", color: "#1BC5BD", label: "Approved" };
  }
  if (norm === "complete" || norm === "completed" || norm === "done") {
    return { bg: "#E8FFF3", color: "#1BC5BD", label: "Complete" };
  }
  if (norm === "draft" || norm === "draft_child") {
    return { bg: "#E0F2FE", color: "#0284C7", label: "Draft" };
  }
  if (norm.includes("viewed") || norm.includes("downloaded") || norm === "seen") {
    return { bg: "#F3E8FF", color: "#8B5CF6", label: "Seen by Vendor" };
  }
  if (norm.includes("sent to vendor") || /^sent\s+\d+$/i.test(norm)) {
    return { bg: "#ECF4FF", color: "#275B9B", label: status || "Sent to Vendor" };
  }
  if (norm.includes("vendor response")) {
    return { bg: "#FFF4DE", color: "#FFA800", label: "Vendor Replied" };
  }
  if (norm.includes("correction")) {
    return { bg: "#FFF4DE", color: "#FFA800", label: "Need Corrections" };
  }
  if (norm.includes("reject")) {
    return { bg: "#FFE2E5", color: "#F64E60", label: "Rejected" };
  }
  if (norm.includes("ready")) {
    return { bg: "#FFF4DE", color: "#D97706", label: "Ready to Send" };
  }
  if (norm.includes("not sent")) {
    return { bg: "#F1F5F9", color: "#64748B", label: "Not Sent for Process Yet" };
  }
  if (norm.includes("in-house") || norm.includes("direct process")) {
    return { bg: "#E0F2FE", color: "#0369A1", label: status || "In-House Process" };
  }
  if (norm === "pending") {
    return { bg: "#FFF4DE", color: "#D97706", label: "Pending" };
  }
  return { bg: "#F1F5F9", color: "#64748B", label: status || "Pending" };
};

// Helper to parse dates safely
const parseTime = (dateStr) => {
  if (!dateStr || dateStr === "-") return null;
  const d = new Date(dateStr);
  const t = d.getTime();
  return isNaN(t) ? null : t;
};

// Clean duration formatter
const formatDuration = (startMs, endMs) => {
  if (!startMs || !endMs || endMs < startMs) return "";
  const diffMs = endMs - startMs;
  const totalMins = Math.floor(diffMs / (1000 * 60));
  if (totalMins < 60) return `${Math.max(1, totalMins)}m`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
};

// Calculate Gantt stage data with clean single solid colors
const calculateGanttStage = (proc) => {
  if (!proc) return { percent: 0, currentStage: 0, color: "#94A3B8" };

  const norm = String(proc.plateStatus || "").toLowerCase();
  if (
    norm.includes("approved") ||
    norm.includes("complete") ||
    norm.includes("completed") ||
    norm.includes("done") ||
    Boolean(proc.approvalDate)
  ) {
    return { percent: 100, currentStage: 3, color: "#10B981" };
  }
  if (
    norm.includes("sent to vendor") ||
    /^sent\s+\d+$/i.test(norm) ||
    norm.includes("draft") ||
    Boolean(proc.sentDate) ||
    (proc.isInHouse && proc.step >= 2)
  ) {
    return { percent: 66, currentStage: 2, color: "#2563EB" };
  }
  if (proc.startDate || proc.isMovedToProcess || norm.includes("ready") || proc.step >= 1) {
    return { percent: 33, currentStage: 1, color: "#F59E0B" };
  }
  return { percent: 0, currentStage: 0, color: "#94A3B8" };
};

export default function JobCardTrackModal({ isOpen, onClose, product }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(product || null);
  const [expandedRow, setExpandedRow] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const searchContainerRef = useRef(null);
  const searchInputRef = useRef(null);

  const handleProductClick = (prod) => {
    const updated = {
      ...selectedProduct,
      id: data?.jobSheetId || selectedProduct?.id,
      jobSheetNo: data?.jobSheetNo || selectedProduct?.jobSheetNo,
      jobCardNo: data?.jobCardNo || selectedProduct?.jobCardNo,
      hasJobCard: data?.hasJobCard,
      productName: prod.productName,
      sobNo: prod.sobNo,
      client: prod.clientName || data?.clientName || selectedProduct?.client,
      clientName: prod.clientName || data?.clientName || selectedProduct?.client,
      poNo: prod.poNo,
    };
    setSelectedProduct(updated);
    fetchTrackingData(updated);
  };

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target)
      ) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery("");
      setIsDropdownOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isDropdownOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    } else {
      setSearchQuery("");
    }
  }, [isDropdownOpen]);

  useEffect(() => {
    if (product) {
      setSelectedProduct(product);
    }
  }, [product]);

  const allAvailableProducts = useMemo(() => {
    return data?.availableJobCards || [];
  }, [data?.availableJobCards]);

  const filteredProducts = useMemo(() => {
    if (!searchQuery || !searchQuery.trim()) {
      return allAvailableProducts;
    }
    const q = searchQuery.toLowerCase().trim();
    return allAvailableProducts.filter((p) => {
      const jsNo = String(p.jobSheetNo || "").toLowerCase();
      const jcNo = String(p.jobCardNo || "").toLowerCase();
      const sob = String(p.sobNo || "").toLowerCase();
      const prod = String(p.productName || "").toLowerCase();
      const client = String(p.clientName || "").toLowerCase();
      const inAllProds =
        Array.isArray(p.allProductNames) &&
        p.allProductNames.some((name) => String(name).toLowerCase().includes(q));
      const inAllSobs =
        Array.isArray(p.allSobNos) &&
        p.allSobNos.some((s) => String(s).toLowerCase().includes(q));
      return (
        jsNo.includes(q) ||
        jcNo.includes(q) ||
        sob.includes(q) ||
        prod.includes(q) ||
        client.includes(q) ||
        inAllProds ||
        inAllSobs
      );
    });
  }, [allAvailableProducts, searchQuery]);

  const currentSelectedLabel = useMemo(() => {
    const item =
      selectedProduct ||
      allAvailableProducts.find((p) => String(p.id) === String(data?.jobSheetId));
    if (!item) return "";
    const prefix =
      item.hasJobCard && item.jobCardNo
        ? `JC: ${item.jobCardNo}`
        : `JS: ${item.jobSheetNo || item.sobNo || "-"}`;
    return `${prefix} · ${item.productName || "Product"}`;
  }, [selectedProduct, allAvailableProducts, data?.jobSheetId]);

  const fetchTrackingData = async (overrideProd) => {
    if (!isOpen) return;
    const target = overrideProd || selectedProduct || product || {};
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (target.id) params.append("id", target.id);
      if (target.jobSheetNo && target.jobSheetNo !== "-") params.append("jobSheetNo", target.jobSheetNo);
      if (target.jobCardNo && target.jobCardNo !== "-") params.append("jobCardNo", target.jobCardNo);
      if (target.sobNo && target.sobNo !== "-") params.append("sobNo", target.sobNo);
      if (target.designer && target.designer !== "-") params.append("designer", target.designer);
      if (target.client && target.client !== "-") params.append("client", target.client);

      const res = await apiClient.get(`/report-product-progress/job-card-track?${params.toString()}`);
      const trackData = res?.data?.processes ? res.data : (res?.data?.data || res?.data || res);
      if (trackData && typeof trackData === "object") {
        setData(trackData);
        if (trackData.success) {
          const activeItem = trackData.availableJobCards?.find(
            (p) => String(p.id) === String(trackData.jobSheetId)
          );
          if (activeItem) {
            setSelectedProduct({
              ...activeItem,
              productName: target.productName || trackData.productName || activeItem.productName,
              sobNo: target.sobNo || trackData.sobNo || activeItem.sobNo,
              clientName: target.client || target.clientName || trackData.clientName || activeItem.clientName,
            });
          }
        } else if (trackData.availableJobCards?.length > 0) {
          const firstAvailable = trackData.availableJobCards[0];
          setSelectedProduct(firstAvailable);
          fetchTrackingData(firstAvailable);
        }
      }
    } catch (err) {
      console.error("Error fetching Job Card Process Track:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchTrackingData(selectedProduct || product);
    } else {
      setData(null);
      setExpandedRow(null);
    }
  }, [isOpen]);

  const processes = data?.processes || [];

  // Summary Metrics calculation
  const metrics = useMemo(() => {
    const total = processes.length;
    const required = processes.filter((p) => p.isRequired);
    const completed = required.filter((p) => {
      const norm = String(p.plateStatus || "").toLowerCase();
      return (
        norm.includes("approved") ||
        norm.includes("complete") ||
        norm.includes("completed") ||
        norm.includes("done") ||
        (p.isInHouse && p.step >= 3)
      );
    });
    const inProgress = required.filter((p) => {
      const norm = String(p.plateStatus || "").toLowerCase();
      const isDone =
        norm.includes("approved") ||
        norm.includes("complete") ||
        norm.includes("completed") ||
        norm.includes("done") ||
        (p.isInHouse && p.step >= 3);
      const isNotStarted = !p.isMovedToProcess && (p.step === 0 || !p.step) && norm.includes("not sent");
      return !isDone && !isNotStarted;
    });

    const completionRate = required.length > 0 ? Math.round((completed.length / required.length) * 100) : 0;

    return {
      total,
      requiredCount: required.length,
      completedCount: completed.length,
      inProgressCount: inProgress.length,
      completionRate,
    };
  }, [processes]);

  // Dynamic Date-Scale Timeline Bounds and Axis Calculation
  const timelineData = useMemo(() => {
    const timestamps = [];
    processes.forEach((proc) => {
      const s = parseTime(proc.startDate);
      const sent = parseTime(proc.sentDate);
      const a = parseTime(proc.approvalDate);
      if (s) timestamps.push(s);
      if (sent) timestamps.push(sent);
      if (a) timestamps.push(a);
    });

    const now = Date.now();
    // Default fallback window around today if no timestamps exist yet
    let minT = timestamps.length > 0 ? Math.min(...timestamps) : now - 24 * 3600 * 1000;
    let maxT = timestamps.length > 0 ? Math.max(...timestamps, now) : now + 2 * 24 * 3600 * 1000;

    // Ensure a minimum 48-hour window so daily ticks and bars are nicely spaced
    const minSpan = 48 * 3600 * 1000;
    if (maxT - minT < minSpan) {
      maxT = minT + minSpan;
    }

    // Snap to 00:00:00 of start date and 23:59:59 of end date for clean calendar days
    const startDateObj = new Date(minT);
    startDateObj.setHours(0, 0, 0, 0);
    const snapMin = startDateObj.getTime();

    const endDateObj = new Date(maxT);
    endDateObj.setHours(23, 59, 59, 999);
    const snapMax = endDateObj.getTime();

    const totalSpan = Math.max(snapMax - snapMin, 1);

    // Generate date ticks
    const ticks = [];
    const dayMs = 24 * 3600 * 1000;
    const totalDays = Math.max(1, Math.round(totalSpan / dayMs));
    const step = totalDays <= 7 ? 1 : totalDays <= 14 ? 2 : Math.ceil(totalDays / 7);

    for (let t = snapMin; t <= snapMax; t += step * dayMs) {
      const d = new Date(t);
      const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const weekday = d.toLocaleDateString("en-US", { weekday: "short" });
      const leftPct = Math.min(100, Math.max(0, ((t - snapMin) / totalSpan) * 100));
      ticks.push({ time: t, label, weekday, leftPct });
    }

    // "Today / Now" reference position
    const showNow = now >= snapMin && now <= snapMax;
    const nowPct = showNow ? ((now - snapMin) / totalSpan) * 100 : null;

    return {
      snapMin,
      snapMax,
      totalSpan,
      ticks,
      showNow,
      nowPct,
    };
  }, [processes]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="5xl" isCentered scrollBehavior="inside">
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
      <ModalContent borderRadius="10px" overflow="hidden" boxShadow="2xl" maxW={{ base: "96vw", lg: "960px" }} maxH="82vh">
        {/* Fixed Header */}
        <ModalHeader bg="#FAFCFF" borderBottom="1px solid #E2E8F0" py={2.5} px={3.5}>
          <VStack align="stretch" spacing={1.5}>
            {/* Row 1: Title, Job Card Badge, and Fixed Dropdown Selector */}
            <Flex justify="space-between" align="center" pr={7}>
              <HStack spacing={2} align="center">
                <Flex
                  w="28px"
                  h="28px"
                  borderRadius="6px"
                  bg="#ECF4FF"
                  color="#275B9B"
                  align="center"
                  justify="center"
                  flexShrink={0}
                >
                  <FiTrendingUp size={14} />
                </Flex>
                <HStack spacing={1.5} align="center">
                  <Heading fontSize="13.5px" fontWeight="700" color="#1E293B">
                    Job Card Process Track
                  </Heading>
                  {data?.hasJobCard && data?.jobCardNo ? (
                    <Badge bg="#ECF4FF" color="#275B9B" fontSize="10px" px={1.5} py="1px" borderRadius="sm" fontWeight="700">
                      JC: {data.jobCardNo}
                    </Badge>
                  ) : (
                    <Badge bg="#EFF6FF" color="#2563EB" fontSize="10px" px={1.5} py="1px" borderRadius="sm" fontWeight="700">
                      JS: {data?.jobSheetNo || selectedProduct?.jobSheetNo || "-"}
                    </Badge>
                  )}
                </HStack>
              </HStack>

              {/* Searchable Dropdown Selector (Option 1) */}
              {allAvailableProducts.length > 0 && (
                <Box
                  ref={searchContainerRef}
                  position="relative"
                  minW={{ base: "100%", sm: "240px" }}
                  maxW={{ base: "100%", sm: "320px" }}
                  flex={{ base: "1", sm: "none" }}
                >
                  {/* Clean Select Button Trigger */}
                  <Flex
                    as="button"
                    type="button"
                    align="center"
                    justify="space-between"
                    h="26px"
                    px={2}
                    bg="white"
                    border="1px solid"
                    borderColor={isDropdownOpen ? "#275B9B" : "#CBD5E1"}
                    borderRadius="md"
                    cursor="pointer"
                    transition="all 0.15s ease"
                    _hover={{ borderColor: "#94A3B8", bg: "#F8FAFC" }}
                    onClick={() => setIsDropdownOpen((prev) => !prev)}
                    w="100%"
                    textAlign="left"
                    boxShadow={isDropdownOpen ? "0 0 0 1px #275B9B" : "none"}
                  >
                    <HStack spacing={1.5} flex="1" isTruncated mr={1.5}>
                      <Badge
                        fontSize="8.5px"
                        fontWeight="700"
                        bg={selectedProduct?.hasJobCard ? "#ECF4FF" : "#EFF6FF"}
                        color={selectedProduct?.hasJobCard ? "#275B9B" : "#2563EB"}
                        px={1}
                        py="0.5px"
                        borderRadius="sm"
                        flexShrink={0}
                      >
                        {selectedProduct?.hasJobCard && selectedProduct?.jobCardNo
                          ? `JC: ${selectedProduct.jobCardNo}`
                          : `JS: ${selectedProduct?.jobSheetNo || data?.jobSheetNo || "-"}`}
                      </Badge>
                      <Text fontSize="10px" fontWeight="600" color="#1E293B" isTruncated>
                        {selectedProduct?.productName || data?.productName || "Select Product"}
                      </Text>
                      {(data?.products?.length || selectedProduct?.totalProductsOnSheet || 0) > 1 && (
                        <Badge
                          fontSize="8px"
                          colorScheme="purple"
                          variant="subtle"
                          px={1}
                          py="0.5px"
                          borderRadius="sm"
                          flexShrink={0}
                        >
                          +{(data?.products?.length || selectedProduct?.totalProductsOnSheet) - 1} more
                        </Badge>
                      )}
                    </HStack>
                    <Icon
                      as={isDropdownOpen ? FiChevronUp : FiChevronDown}
                      boxSize="11px"
                      color="#64748B"
                      flexShrink={0}
                    />
                  </Flex>

                  {/* Dropdown Popup with Dedicated Search Bar */}
                  {isDropdownOpen && (
                    <Box
                      position="absolute"
                      top="29px"
                      right={0}
                      w={{ base: "280px", sm: "340px" }}
                      bg="white"
                      borderRadius="md"
                      border="1px solid #CBD5E1"
                      boxShadow="0 10px 25px -5px rgba(0, 0, 0, 0.15), 0 8px 10px -6px rgba(0, 0, 0, 0.1)"
                      zIndex={1500}
                      overflow="hidden"
                    >
                      {/* Top Dedicated Search Input */}
                      <Box p={1.5} bg="#F8FAFC" borderBottom="1px solid #E2E8F0">
                        <InputGroup size="xs">
                          <InputLeftElement pointerEvents="none" h="26px" pl={1}>
                            <Icon as={FiSearch} color="#64748B" boxSize="11px" />
                          </InputLeftElement>
                          <Input
                            ref={searchInputRef}
                            h="26px"
                            pl="26px"
                            pr={searchQuery ? "26px" : "8px"}
                            fontSize="10.5px"
                            fontWeight="500"
                            color="#1E293B"
                            bg="white"
                            borderColor="#CBD5E1"
                            borderRadius="md"
                            placeholder="Search Job Sheet, Card, or Product..."
                            _placeholder={{ color: "#94A3B8", fontWeight: "400" }}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                if (filteredProducts.length > 0) {
                                  const chosen = filteredProducts[0];
                                  setSelectedProduct(chosen);
                                  fetchTrackingData(chosen);
                                  setIsDropdownOpen(false);
                                } else if (searchQuery.trim()) {
                                  setIsDropdownOpen(false);
                                  fetchTrackingData({
                                    jobSheetNo: searchQuery.trim(),
                                    jobCardNo: searchQuery.trim(),
                                    sobNo: searchQuery.trim(),
                                  });
                                }
                              } else if (e.key === "Escape") {
                                setIsDropdownOpen(false);
                              }
                            }}
                            _focus={{
                              borderColor: "#275B9B",
                              boxShadow: "0 0 0 1px #275B9B",
                            }}
                          />
                          {searchQuery && (
                            <InputRightElement h="26px" pr={1}>
                              <Box
                                as="button"
                                type="button"
                                p={0.5}
                                borderRadius="sm"
                                color="#94A3B8"
                                _hover={{ color: "#475569" }}
                                onClick={() => setSearchQuery("")}
                              >
                                <Icon as={FiX} boxSize="10px" />
                              </Box>
                            </InputRightElement>
                          )}
                        </InputGroup>
                      </Box>

                      {/* Scrollable Results List */}
                      <Box maxH="240px" overflowY="auto" py={1}>
                        {filteredProducts.length === 0 ? (
                          <Box p={3} textAlign="center">
                            <Text fontSize="10.5px" color="#64748B" mb={1.5}>
                              No matching jobs found in list.
                            </Text>
                            {searchQuery.trim() && (
                              <Button
                                size="xs"
                                fontSize="9.5px"
                                h="22px"
                                colorScheme="blue"
                                variant="outline"
                                onClick={() => {
                                  setIsDropdownOpen(false);
                                  fetchTrackingData({
                                    jobSheetNo: searchQuery.trim(),
                                    jobCardNo: searchQuery.trim(),
                                    sobNo: searchQuery.trim(),
                                  });
                                }}
                              >
                                Search "{searchQuery.trim()}" in DB
                              </Button>
                            )}
                          </Box>
                        ) : (
                          filteredProducts.map((p, idx) => {
                            const isSelected =
                              String(selectedProduct?.id) === String(p.id) ||
                              String(data?.jobSheetId) === String(p.id);
                            const prefix =
                              p.hasJobCard && p.jobCardNo
                                ? `JC: ${p.jobCardNo}`
                                : `JS: ${p.jobSheetNo || p.sobNo || "-"}`;

                            return (
                              <Box
                                key={p.uniqueKey || `${p.id}_${p.sobNo || idx}`}
                                px={2.5}
                                py={1.5}
                                cursor="pointer"
                                bg={isSelected ? "#ECF4FF" : "transparent"}
                                _hover={{ bg: isSelected ? "#DBEAFE" : "#F8FAFC" }}
                                borderBottom="1px solid #F1F5F9"
                                transition="background 0.1s"
                                onClick={() => {
                                  setSelectedProduct(p);
                                  fetchTrackingData(p);
                                  setIsDropdownOpen(false);
                                }}
                              >
                                <Flex justify="space-between" align="center" mb="2px">
                                  <HStack spacing={1.5} flex="1" isTruncated mr={1}>
                                    <Badge
                                      fontSize="8.5px"
                                      fontWeight="700"
                                      bg={p.hasJobCard ? "#ECF4FF" : "#EFF6FF"}
                                      color={p.hasJobCard ? "#275B9B" : "#2563EB"}
                                      px={1}
                                      py="0.5px"
                                      borderRadius="sm"
                                      flexShrink={0}
                                    >
                                      {prefix}
                                    </Badge>
                                    <Text
                                      fontSize="10px"
                                      fontWeight="600"
                                      color="#1E293B"
                                      isTruncated
                                    >
                                      {p.productName || "Product"}
                                    </Text>
                                    {p.totalProductsOnSheet > 1 && (
                                      <Badge
                                        fontSize="8px"
                                        colorScheme="purple"
                                        variant="subtle"
                                        px={1}
                                        py="0.5px"
                                        borderRadius="sm"
                                        flexShrink={0}
                                      >
                                        +{p.totalProductsOnSheet - 1} more
                                      </Badge>
                                    )}
                                  </HStack>
                                  {isSelected && (
                                    <Icon as={FiCheck} color="#2563EB" boxSize="11px" flexShrink={0} />
                                  )}
                                </Flex>
                                <Flex justify="space-between" align="center" fontSize="9px" color="#64748B">
                                  <Text isTruncated maxW="170px">
                                    Client: {p.clientName || "-"}
                                  </Text>
                                  <Text color="#94A3B8" flexShrink={0}>
                                    SOB: {p.sobNo || "-"}
                                  </Text>
                                </Flex>
                              </Box>
                            );
                          })
                        )}
                      </Box>
                    </Box>
                  )}
                </Box>
              )}
            </Flex>

            {/* Row 2: Metadata Badges (Job Sheet, Client, Product / Products list) */}
            <Flex align="center" wrap="wrap" gap={1.5} pl={{ base: 0, sm: "36px" }}>
              <HStack spacing={1} bg="#EFF6FF" border="1px solid #DBEAFE" px={2} py="1px" borderRadius="sm">
                <Icon as={FiLayers} size={10} color="#2563EB" />
                <Text fontSize="10px" color="#1D4ED8" fontWeight="600">
                  Job Sheet:
                </Text>
                <Text fontSize="10px" fontWeight="700" color="#1E40AF">
                  {data?.jobSheetNo || selectedProduct?.jobSheetNo || product?.jobSheetNo || "-"}
                </Text>
              </HStack>

              <HStack spacing={1} bg="#F0FDF4" border="1px solid #DCFCE7" px={2} py="1px" borderRadius="sm">
                <Icon as={FiUser} size={10} color="#16A34A" />
                <Text fontSize="10px" color="#15803D" fontWeight="600">
                  Client:
                </Text>
                <Text fontSize="10px" fontWeight="700" color="#14532D">
                  {data?.clientName || selectedProduct?.client || selectedProduct?.clientName || product?.client || "-"}
                </Text>
              </HStack>

              <HStack spacing={1} bg="#EEF2FF" border="1px solid #E0E7FF" px={2} py="1px" borderRadius="sm">
                <Icon as={FiFileText} size={10} color="#6366F1" />
                <Text fontSize="10px" color="#4F46E5" fontWeight="600">
                  SOB:
                </Text>
                <Text fontSize="10px" fontWeight="700" color="#3730A3">
                  {data?.sobNo || selectedProduct?.sobNo || product?.sobNo || "-"}
                </Text>
              </HStack>
            </Flex>

            {/* Row 3: Products on this Job Sheet (Clickable Pills to view Product Detail Report) */}
            {data?.products && data.products.length > 0 && (
              <Flex
                align="center"
                wrap="wrap"
                gap={1.5}
                pl={{ base: 0, sm: "36px" }}
                pt={1}
                borderTop="1px dashed #E2E8F0"
              >
                <HStack spacing={1} flexShrink={0} mr={0.5}>
                  <Icon as={FiPackage} boxSize="11px" color="#475569" />
                  <Text fontSize="10px" fontWeight="700" color="#334155" whiteSpace="nowrap">
                    Products ({data.products.length}):
                  </Text>
                </HStack>
                {data.products.map((p, pIdx) => {
                  const activeSob = data?.sobNo || selectedProduct?.sobNo;
                  const activeName = data?.productName || selectedProduct?.productName;
                  const isCurrent =
                    activeSob && activeSob !== "-"
                      ? String(p.sobNo || "").trim().toLowerCase() === String(activeSob).trim().toLowerCase()
                      : String(p.productName || "").trim().toLowerCase() === String(activeName || "").trim().toLowerCase();

                  return (
                    <Tooltip
                      key={p.id || p.productId || `${p.sobNo}_${pIdx}`}
                      label={`Click to track Gantt process for "${p.productName}" (${p.sobNo || "-"})`}
                      fontSize="10px"
                      placement="top"
                      hasArrow
                    >
                      <HStack
                        as="button"
                        type="button"
                        spacing={1.5}
                        bg={isCurrent ? "#EFF6FF" : "#FFFFFF"}
                        border="1px solid"
                        borderColor={isCurrent ? "#2563EB" : "#CBD5E1"}
                        borderRadius="md"
                        px={2}
                        py="2px"
                        cursor="pointer"
                        transition="all 0.15s ease"
                        _hover={{
                          bg: isCurrent ? "#DBEAFE" : "#F8FAFC",
                          borderColor: isCurrent ? "#1D4ED8" : "#94A3B8",
                          boxShadow: "0 1px 4px rgba(37,99,235,0.15)",
                          transform: "translateY(-1px)",
                        }}
                        onClick={() => handleProductClick(p)}
                      >
                        {isCurrent && (
                          <Icon as={FiCheck} boxSize="10px" color="#2563EB" flexShrink={0} />
                        )}
                        <Text
                          fontSize="10.5px"
                          fontWeight={isCurrent ? "700" : "500"}
                          color={isCurrent ? "#1E40AF" : "#1E293B"}
                          maxW={{ base: "140px", md: "240px" }}
                          isTruncated
                        >
                          {p.productName}
                        </Text>
                        {p.sobNo && p.sobNo !== "-" && (
                          <Badge
                            fontSize="8px"
                            fontWeight="600"
                            bg={isCurrent ? "#DBEAFE" : "#F1F5F9"}
                            color={isCurrent ? "#1E40AF" : "#475569"}
                            px={1}
                            py="0.5px"
                            borderRadius="sm"
                          >
                            {p.sobNo}
                          </Badge>
                        )}
                      </HStack>
                    </Tooltip>
                  );
                })}
              </Flex>
            )}
          </VStack>
        </ModalHeader>
        <ModalCloseButton top={2.5} right={3} size="sm" />

        {/* Modal Body */}
        <ModalBody p={3} bg="#F8FAFC">
          {loading ? (
            <Flex justify="center" align="center" minH="240px" direction="column" gap={2}>
              <Spinner size="md" color="#275B9B" thickness="2.5px" />
              <Text fontSize="11.5px" color="#64748B" fontWeight="500">
                Loading job card process tracking...
              </Text>
            </Flex>
          ) : !data?.success && processes.length === 0 ? (
            <Flex justify="center" align="center" minH="200px" direction="column" gap={1.5} p={4} textAlign="center" bg="white" borderRadius="8px" border="1px solid #E2E8F0">
              <Icon as={FiAlertCircle} size={28} color="#94A3B8" />
              <Text fontSize="12.5px" fontWeight="600" color="#334155">
                {data?.message || "No process approval records found for this Job Sheet."}
              </Text>
              <Text fontSize="11px" color="#64748B" maxW="400px">
                Process approval tracking becomes active once Job Sheet preparations are sent to Die Drawing, Printing Plate, Coating Plate, Foils, or Emboss.
              </Text>
            </Flex>
          ) : (
            <VStack spacing={2.5} align="stretch">
              {/* Executive Summary Metric Bar */}
              <Flex
                bg="white"
                py={2}
                px={3}
                borderRadius="8px"
                border="1px solid #E2E8F0"
                boxShadow="xs"
                justify="space-between"
                align="center"
                wrap="wrap"
                gap={2.5}
              >
                <HStack spacing={4} wrap="wrap">
                  <Box>
                    <Text fontSize="9.5px" color="#64748B" fontWeight="600" textTransform="uppercase">
                      Overall Progress
                    </Text>
                    <HStack spacing={1.5} mt={0.5} align="center">
                      <Heading fontSize="14px" fontWeight="800" color="#1E293B">
                        {metrics.completionRate}%
                      </Heading>
                      <Badge
                        fontSize="9px"
                        colorScheme={metrics.completionRate === 100 ? "green" : metrics.completionRate > 0 ? "blue" : "gray"}
                        px={1}
                        py="0.5px"
                        borderRadius="sm"
                      >
                        {metrics.completedCount} / {metrics.requiredCount} Required Done
                      </Badge>
                    </HStack>
                  </Box>

                  <Box h="22px" w="1px" bg="#E2E8F0" display={{ base: "none", sm: "block" }} />

                  <Box>
                    <Text fontSize="9.5px" color="#64748B" fontWeight="600" textTransform="uppercase">
                      In Progress
                    </Text>
                    <Text fontSize="12px" fontWeight="700" color="#2563EB" mt={0.5}>
                      {metrics.inProgressCount} Process{metrics.inProgressCount !== 1 ? "es" : ""}
                    </Text>
                  </Box>

                  <Box h="22px" w="1px" bg="#E2E8F0" display={{ base: "none", sm: "block" }} />

                  <Box>
                    <Text fontSize="9.5px" color="#64748B" fontWeight="600" textTransform="uppercase">
                      Completed
                    </Text>
                    <Text fontSize="12px" fontWeight="700" color="#10B981" mt={0.5}>
                      {metrics.completedCount} Process{metrics.completedCount !== 1 ? "es" : ""}
                    </Text>
                  </Box>
                </HStack>

                {/* Progress bar visual */}
                <Box minW={{ base: "100%", md: "170px" }} flex={{ base: "1", md: "initial" }}>
                  <Flex justify="space-between" mb={0.5}>
                    <Text fontSize="9px" color="#64748B" fontWeight="600">
                      Overall Completion
                    </Text>
                    <Text fontSize="9px" color="#1E293B" fontWeight="700">
                      {metrics.completionRate}%
                    </Text>
                  </Flex>
                  <Progress
                    value={metrics.completionRate}
                    size="xs"
                    borderRadius="full"
                    colorScheme={metrics.completionRate === 100 ? "green" : "blue"}
                    bg="#E2E8F0"
                  />
                </Box>
              </Flex>

              {/* Gantt Chart Board */}
              <Box
                bg="white"
                borderRadius="8px"
                border="1px solid #E2E8F0"
                boxShadow="xs"
                overflow="hidden"
              >
                {/* Gantt Header Columns */}
                <Flex
                  bg="#F1F5F9"
                  borderBottom="1px solid #E2E8F0"
                  px={3}
                  py={1.5}
                  fontSize="10px"
                  fontWeight="700"
                  color="#475569"
                  align="center"
                >
                  <Box w={{ base: "150px", md: "190px" }} flexShrink={0}>
                    Process &amp; Assigned Vendor
                  </Box>
                  <Box w="115px" flexShrink={0} textAlign="center">
                    Current Status
                  </Box>
                  {/* Timeline Date Scale Header */}
                  <Box flex={1} position="relative" h="22px" pl={3} pr={2}>
                    {timelineData.ticks.map((tick, idx) => (
                      <Box
                        key={idx}
                        position="absolute"
                        left={`${tick.leftPct}%`}
                        transform="translateX(-50%)"
                        textAlign="center"
                        whiteSpace="nowrap"
                      >
                        <Text fontSize="9px" fontWeight="700" color="#334155" lineHeight="1.1">
                          {tick.label}
                        </Text>
                        <Text fontSize="7.5px" fontWeight="500" color="#64748B" lineHeight="1">
                          {tick.weekday}
                        </Text>
                      </Box>
                    ))}
                    {timelineData.showNow && (
                      <Badge
                        position="absolute"
                        left={`${timelineData.nowPct}%`}
                        transform="translateX(-50%)"
                        top="1px"
                        bg="#EF4444"
                        color="white"
                        fontSize="7.5px"
                        px={1}
                        py="0.5px"
                        borderRadius="sm"
                        zIndex={2}
                      >
                        Today
                      </Badge>
                    )}
                  </Box>
                  <Box w="24px" flexShrink={0} />
                </Flex>

                {/* Gantt Process Rows */}
                <VStack spacing={0} align="stretch" divider={<Box borderBottom="1px solid #F1F5F9" />}>
                  {processes.map((proc) => {
                    const statusBadge = getPlateStatusBadge(proc.plateStatus);
                    const gantt = calculateGanttStage(proc);
                    const isExpanded = expandedRow === proc.key;
                    const isReq = proc.isRequired;

                    const startT = parseTime(proc.startDate) || parseTime(proc.sentDate);
                    const sentT = parseTime(proc.sentDate);
                    const endT = parseTime(proc.approvalDate);
                    const isCompleted = gantt.currentStage === 3 || Boolean(proc.approvalDate);

                    let hasBar = false;
                    let barLeft = 0;
                    let barWidth = 0;
                    let durationText = "";
                    let barBg = "#94A3B8";

                    if (isCompleted) {
                      barBg = "#10B981"; // Complete / Approved
                    } else if (sentT) {
                      barBg = "#2563EB"; // Sent to Vendor / In Production
                    } else if (startT || proc.isMovedToProcess || proc.step >= 1) {
                      barBg = "#F59E0B"; // Start Date / Ready
                    }

                    if (startT) {
                      hasBar = true;
                      const effectiveEnd = endT || (isCompleted ? startT + 3600 * 1000 : Date.now());
                      const leftRaw = ((startT - timelineData.snapMin) / timelineData.totalSpan) * 100;
                      const rightRaw = ((effectiveEnd - timelineData.snapMin) / timelineData.totalSpan) * 100;
                      barLeft = Math.max(0, Math.min(96, leftRaw));
                      barWidth = Math.max(4, Math.min(100 - barLeft, rightRaw - leftRaw));
                      durationText = formatDuration(startT, effectiveEnd);
                    }

                    return (
                      <Box
                        key={proc.key}
                        transition="background 0.15s"
                        _hover={{ bg: "#FAFCFF" }}
                      >
                        {/* Main Row */}
                        <Flex
                          px={3}
                          py={1.5}
                          align="center"
                          cursor="pointer"
                          onClick={() => setExpandedRow(isExpanded ? null : proc.key)}
                        >
                          {/* Column 1: Process info & vendor */}
                          <Box w={{ base: "150px", md: "190px" }} flexShrink={0}>
                            <HStack spacing={1.5} align="center">
                              <Flex
                                w="20px"
                                h="20px"
                                borderRadius="4px"
                                bg="#ECF4FF"
                                color="#275B9B"
                                align="center"
                                justify="center"
                                flexShrink={0}
                              >
                                <Icon as={FiLayers} size={11} />
                              </Flex>
                              <Text fontSize="11px" fontWeight="600" color="#1E293B" isTruncated>
                                {proc.name}
                              </Text>
                              {isReq ? (
                                <Badge
                                  fontSize="8.5px"
                                  colorScheme="blue"
                                  variant="subtle"
                                  px={1}
                                  py="0px"
                                  borderRadius="xs"
                                >
                                  Req
                                </Badge>
                              ) : (
                                <Badge
                                  fontSize="8.5px"
                                  colorScheme="gray"
                                  variant="subtle"
                                  px={1}
                                  py="0px"
                                  borderRadius="xs"
                                >
                                  Opt
                                </Badge>
                              )}
                            </HStack>

                            <HStack spacing={1} mt={0.5} pl="26px">
                              <Icon as={FiUser} size={9.5} color="#64748B" />
                              <Text fontSize="9.5px" color="#64748B" fontWeight="500" isTruncated maxW="155px">
                                {proc.isInHouse
                                  ? "In-House Process"
                                  : proc.vendorName && proc.vendorName !== "-"
                                  ? proc.vendorName
                                  : "-"}
                              </Text>
                            </HStack>
                          </Box>

                          {/* Column 2: Status Badge */}
                          <Box w="115px" flexShrink={0} textAlign="center">
                            <Badge
                              fontSize="9px"
                              bg={statusBadge.bg}
                              color={statusBadge.color}
                              px={1.5}
                              py="1px"
                              borderRadius="sm"
                              fontWeight="700"
                              isTruncated
                              maxW="110px"
                              display="inline-block"
                            >
                              {statusBadge.label}
                            </Badge>
                          </Box>

                          {/* Column 3: Date-Scale Gantt Timeline Bar */}
                          <Flex flex={1} align="center" pl={3} pr={2} position="relative" minH="26px">
                            {/* Vertical Gridlines corresponding to Date Ticks */}
                            {timelineData.ticks.map((tick, i) => (
                              <Box
                                key={i}
                                position="absolute"
                                left={`${tick.leftPct}%`}
                                top={-2}
                                bottom={-2}
                                borderLeft="1px dashed #E2E8F0"
                                pointerEvents="none"
                                zIndex={0}
                              />
                            ))}

                            {/* Today / Now Vertical Line */}
                            {timelineData.showNow && (
                              <Box
                                position="absolute"
                                left={`${timelineData.nowPct}%`}
                                top={-2}
                                bottom={-2}
                                borderLeft="2px solid #EF4444"
                                pointerEvents="none"
                                zIndex={1}
                              />
                            )}

                            {/* Gantt Bar or Not-Started State */}
                            {hasBar ? (
                              <Tooltip
                                hasArrow
                                placement="top"
                                p={1.5}
                                borderRadius="md"
                                bg="#1E293B"
                                label={
                                  <Box fontSize="10px" lineHeight="1.35">
                                    <Text fontWeight="700" color="white">{proc.name}</Text>
                                    {proc.startDate && (
                                      <Text color="#CBD5E1">Started: {formatDisplayDateTime(proc.startDate)}</Text>
                                    )}
                                    {proc.sentDate && (
                                      <Text color="#93C5FD">Sent: {formatDisplayDateTime(proc.sentDate)}</Text>
                                    )}
                                    {proc.approvalDate && (
                                      <Text color="#86EFAC">Approved: {formatDisplayDateTime(proc.approvalDate)}</Text>
                                    )}
                                    {durationText && (
                                      <Text fontWeight="700" color="#FDE047">Duration: {durationText}</Text>
                                    )}
                                    <Text color="#94A3B8">Status: {statusBadge.label}</Text>
                                  </Box>
                                }
                              >
                                <Box
                                  position="absolute"
                                  left={`${barLeft}%`}
                                  w={`${barWidth}%`}
                                  h="18px"
                                  bg={barBg}
                                  borderRadius="4px"
                                  boxShadow="xs"
                                  zIndex={2}
                                  display="flex"
                                  alignItems="center"
                                  justifyContent="space-between"
                                  px={1}
                                  transition="all 0.25s ease"
                                  _hover={{ filter: "brightness(1.08)", boxShadow: "sm" }}
                                >
                                  {/* Left Start indicator */}
                                  <Box
                                    w="4px"
                                    h="4px"
                                    borderRadius="full"
                                    bg="whiteAlpha.800"
                                    flexShrink={0}
                                  />

                                  {/* Duration Label */}
                                  {durationText && (
                                    <Text
                                      fontSize="8.5px"
                                      fontWeight="600"
                                      color="white"
                                      isTruncated
                                      px={0.5}
                                      textAlign="center"
                                    >
                                      {durationText}
                                    </Text>
                                  )}

                                  {/* Right End indicator (Check if complete) */}
                                  {isCompleted ? (
                                    <Flex
                                      w="11px"
                                      h="11px"
                                      borderRadius="full"
                                      bg="white"
                                      color="#10B981"
                                      align="center"
                                      justify="center"
                                      flexShrink={0}
                                    >
                                      <FiCheck size={8} strokeWidth={3} />
                                    </Flex>
                                  ) : (
                                    <Box
                                      w="4px"
                                      h="4px"
                                      borderRadius="full"
                                      bg="whiteAlpha.800"
                                      flexShrink={0}
                                    />
                                  )}
                                </Box>
                              </Tooltip>
                            ) : proc.isMovedToProcess || proc.step >= 1 ? (
                              <Badge
                                fontSize="8.5px"
                                bg="#FFF4DE"
                                color="#D97706"
                                px={1.5}
                                py="1px"
                                borderRadius="sm"
                                zIndex={2}
                              >
                                Moved to Process • Pending Dispatch
                              </Badge>
                            ) : (
                              <HStack spacing={1.5} zIndex={1} opacity={0.65} pl={1.5}>
                                <Box w="18px" h="1px" bg="#CBD5E1" />
                                <Text fontSize="9px" color="#94A3B8" fontWeight="500">
                                  Not started yet
                                </Text>
                              </HStack>
                            )}
                          </Flex>

                          {/* Expand Toggle */}
                          <Flex w="24px" justify="center" align="center" color="#94A3B8">
                            <Icon as={isExpanded ? FiChevronUp : FiChevronDown} size={13} />
                          </Flex>
                        </Flex>

                        {/* Expandable Compact Summary Drawer */}
                        <Collapse in={isExpanded} animateOpacity>
                          <Box bg="#F8FAFC" px={4} py={2} borderTop="1px dashed #E2E8F0">
                            {/* Only 4 Fields: Vendor Name, Start Date, Sent Date & Time, Complete / Approved Date */}
                            <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={2.5} mb={1.5}>
                              <Box>
                                <Text fontSize="9px" color="#64748B" fontWeight="600" textTransform="uppercase">
                                  Assigned Vendor
                                </Text>
                                <Text fontSize="10px" fontWeight="600" color="#1E293B" mt={0.5}>
                                  {proc.isInHouse
                                    ? "In-House Process"
                                    : proc.vendorName && proc.vendorName !== "-"
                                    ? proc.vendorName
                                    : "-"}
                                </Text>
                              </Box>

                              <Box>
                                <Text fontSize="9px" color="#64748B" fontWeight="600" textTransform="uppercase">
                                  Start Date (Moved)
                                </Text>
                                <Text fontSize="10px" fontWeight="600" color="#D97706" mt={0.5}>
                                  {formatDisplayDateTime(proc.startDate)}
                                </Text>
                              </Box>

                              <Box>
                                <Text fontSize="9px" color="#64748B" fontWeight="600" textTransform="uppercase">
                                  Sent Date &amp; Time
                                </Text>
                                <Text fontSize="10px" fontWeight="600" color="#2563EB" mt={0.5}>
                                  {formatDisplayDateTime(proc.sentDate)}
                                </Text>
                              </Box>

                              <Box>
                                <Text fontSize="9px" color="#64748B" fontWeight="600" textTransform="uppercase">
                                  Complete / Approved Date
                                </Text>
                                <Text fontSize="10px" fontWeight="600" color="#10B981" mt={0.5}>
                                  {formatDisplayDateTime(proc.approvalDate)}
                                </Text>
                              </Box>
                            </SimpleGrid>

                            {/* Remarks & File Link */}
                            <Flex justify="space-between" align="center" wrap="wrap" gap={1.5} pt={1.5} borderTop="1px solid #EDF2F7">
                              <HStack spacing={1}>
                                <Text fontSize="9.5px" color="#64748B" fontWeight="600">
                                  Remarks:
                                </Text>
                                <Text fontSize="9.5px" color="#334155" fontWeight="500">
                                  {proc.vendorRemarks || proc.requirements || "-"}
                                </Text>
                              </HStack>

                              {proc.fileUrl && (
                                <Link
                                  href={proc.fileUrl}
                                  isExternal
                                  fontSize="9.5px"
                                  color="#2563EB"
                                  fontWeight="600"
                                  display="flex"
                                  alignItems="center"
                                  gap={1}
                                  _hover={{ textDecoration: "underline" }}
                                >
                                  Open Sent File <FiExternalLink size={9.5} />
                                </Link>
                              )}
                            </Flex>
                          </Box>
                        </Collapse>
                      </Box>
                    );
                  })}
                </VStack>
              </Box>

              {/* Quick Legend at bottom */}
              <Flex justify="space-between" align="center" px={1} wrap="wrap" gap={2}>
                <HStack spacing={4} fontSize="11px" color="#64748B">
                  <HStack spacing={1.5}>
                    <Box w="8px" h="8px" borderRadius="full" bg="#10B981" />
                    <Text>Complete / Approved</Text>
                  </HStack>
                  <HStack spacing={1.5}>
                    <Box w="8px" h="8px" borderRadius="full" bg="#2563EB" />
                    <Text>Sent to Vendor / In Production</Text>
                  </HStack>
                  <HStack spacing={1.5}>
                    <Box w="8px" h="8px" borderRadius="full" bg="#F59E0B" />
                    <Text>Start Date / Ready</Text>
                  </HStack>
                  <HStack spacing={1.5}>
                    <Box w="14px" h="2px" bg="#CBD5E1" />
                    <Text>Not Started Yet</Text>
                  </HStack>
                  {timelineData.showNow && (
                    <HStack spacing={1.5}>
                      <Box w="12px" h="2px" bg="#EF4444" />
                      <Text color="#EF4444" fontWeight="600">Today / Now</Text>
                    </HStack>
                  )}
                </HStack>

                <Text fontSize="10.5px" color="#94A3B8" fontStyle="italic">
                  Tip: Click any process row to expand quick details
                </Text>
              </Flex>
            </VStack>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
