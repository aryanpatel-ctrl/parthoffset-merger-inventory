import { getToday } from "../../../utils/dateUtils";
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate, Navigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useUser } from "../../../Admin/context/UserContext";
import {
  Box,
  Flex,
  Heading,
  Text,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  Select,
  Button,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  Spinner,
  Center,
  Badge,
  VStack,
  Divider,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  PopoverArrow,
} from "@chakra-ui/react";
import {
  FiSearch,
  FiChevronLeft,
  FiDownload,
  FiAlertCircle,
  FiPrinter,
  FiFileText,
  FiInbox,
  FiTag,
  FiDroplet,
  FiChevronRight,
  FiTrendingUp,
  FiTruck,
  FiChevronDown,
  FiCheck,
} from "react-icons/fi";
import { FaSort, FaSortUp, FaSortDown } from "react-icons/fa";
import { BiBrush } from "react-icons/bi";
import apiClient from "../../../api/client";
import JobCardTrackModal from "../components/JobCardTrackModal";
import Pagination from "../../../Admin/components/Pagination";

// Helper to compute elapsed duration: 0-24h = 1d, 24-48h = 2d, 48-72h = 3d
const formatDuration24h = (fromStr, toStr, isLive = false) => {
  if (!fromStr) return "-";
  const fromDate = new Date(fromStr);
  if (isNaN(fromDate.getTime())) return "-";
  const toDate = toStr ? new Date(toStr) : new Date();
  if (isNaN(toDate.getTime())) return "-";

  const diffMs = Math.max(0, toDate.getTime() - fromDate.getTime());
  const days = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  const text = `${days}d`;

  if (isLive) {
    return `${text} so far`;
  }
  return text;
};

// Helper to format date strictly as DD-MM-YYYY
const formatDDMMYYYY = (dateStr) => {
  if (!dateStr || dateStr === "-") return "-";
  if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) return dateStr;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
};

// Helper to format SOB display: comma-separated if multiple, '-' if none
const formatSobDisplay = (sob) => {
  if (!sob || sob === "-") return "-";
  if (Array.isArray(sob)) {
    const list = sob.map((s) => String(s || "").trim()).filter((s) => s && s !== "-");
    const unique = [...new Set(list)];
    return unique.length > 0 ? unique.join(", ") : "-";
  }
  const str = String(sob).trim();
  if (!str || str === "-") return "-";
  return str;
};

const getStageProgressDetails = (row) => {
  const currentStep = row?.stageProgress?.step || 1;
  const stageDates = row?.stageDates || {};
  const isSobDone = row?.isSobCompleted === true;
  const isArtworkDone = row?.isArtworkCompleted === true;

  // 1. Order Received
  const s1Start = row?.orderPlacedDate || stageDates.orderReceived || row?.createdAt;
  const rawS1End = currentStep > 1 ? (stageDates.orderReceivedEnd || stageDates.sob || stageDates.artwork) : null;
  const s1End = (s1Start && rawS1End && new Date(rawS1End).getTime() < new Date(s1Start).getTime()) ? s1Start : rawS1End;

  // 2. Sales Booking
  const rawS2Start = currentStep >= 2 ? (stageDates.sob || (currentStep === 2 ? (row?.createdAt || row?.stageDate) : null)) : null;
  const minS2Start = s1End || s1Start;
  const s2Start = (rawS2Start && minS2Start && new Date(rawS2Start).getTime() < new Date(minS2Start).getTime()) ? minS2Start : rawS2Start;
  const rawS2End = isSobDone
    ? (stageDates.sobCompleted || stageDates.artwork || stageDates.jobSheet || stageDates.jobCard || s2Start)
    : currentStep > 2
    ? (stageDates.artwork || stageDates.jobSheet || stageDates.jobCard || s2Start)
    : null;
  const s2End = (s2Start && rawS2End && new Date(rawS2End).getTime() < new Date(s2Start).getTime()) ? s2Start : rawS2End;

  // 3. Artwork
  const minS3Start = s2End || s2Start || s1End || s1Start;
  const rawS3Start = currentStep >= 3 ? (stageDates.artwork || (currentStep === 3 ? (row?.createdAt || row?.stageDate) : minS3Start)) : null;
  const s3Start = (rawS3Start && minS3Start && new Date(rawS3Start).getTime() < new Date(minS3Start).getTime()) ? minS3Start : (rawS3Start || minS3Start);
  const rawS3End = isArtworkDone
    ? (stageDates.artworkCompleted || stageDates.jobSheet || stageDates.jobCard || s3Start)
    : currentStep > 3
    ? (stageDates.jobSheet || stageDates.jobCard || s3Start)
    : null;
  const s3End = (s3Start && rawS3End && new Date(rawS3End).getTime() < new Date(s3Start).getTime()) ? s3Start : rawS3End;

  // 4. Jobsheet
  const minS4Start = s3End || s3Start || s2End || s1End || s1Start;
  const rawS4Start = currentStep >= 4 ? (stageDates.jobSheet || (currentStep === 4 ? (row?.createdAt || row?.stageDate) : minS4Start)) : null;
  const s4Start = (rawS4Start && minS4Start && new Date(rawS4Start).getTime() < new Date(minS4Start).getTime()) ? minS4Start : (rawS4Start || minS4Start);
  const rawS4End = currentStep > 4
    ? (stageDates.jobSheetCompleted || stageDates.jobCard || (row?.isJobCardGenerated === false ? row?.stageDate : null) || s4Start)
    : null;
  const s4End = (s4Start && rawS4End && new Date(rawS4End).getTime() < new Date(s4Start).getTime()) ? s4Start : rawS4End;

  // 5. Jobcard
  const isRowJobCardGenerated = Boolean(
    row?.isJobCardGenerated !== false &&
    row?.jobCardStatus !== "pending_generation" &&
    row?.jobCardStatusDisplay !== "Pending Generation" &&
    row?.jobCardStatusDisplay !== "Not Generated" &&
    ((row?.jobCardId && row?.jobCardId !== "-") || (row?.jobCardNo && row?.jobCardNo !== "-"))
  );
  const isJcCompleted = Boolean(
    row?.jobCardStatus
      ? (row.jobCardStatus === "complete" || row.jobCardStatus === "completed" || row.jobCardStatusDisplay === "Completed")
      : currentStep > 5
  );
  const minS5Start = s4End || (currentStep >= 5 ? s4Start : null);
  const rawS5Start = currentStep >= 5
    ? (isRowJobCardGenerated
        ? (stageDates.jobCard || minS5Start)
        : (s4End || stageDates.jobSheetCompleted || row?.stageDate || minS5Start))
    : null;
  const s5Start = (rawS5Start && minS5Start && new Date(rawS5Start).getTime() < new Date(minS5Start).getTime()) ? minS5Start : (rawS5Start || minS5Start);
  const rawS5End = (isRowJobCardGenerated && isJcCompleted && currentStep > 5) ? (stageDates.dispatch || row?.stageDate) : null;
  const s5End = (s5Start && rawS5End && new Date(rawS5End).getTime() < new Date(s5Start).getTime()) ? s5Start : rawS5End;

  const isDispatchDone = currentStep === 6 && (
    row?.status === "Done" ||
    row?.status === "Completed" ||
    row?.dispatchStatus === "complete" ||
    row?.dispatchStatus === "completed" ||
    row?.dispatchStatus === "done" ||
    row?.stageProgress?.isDone === true ||
    (Boolean(row?.challanNo) && row?.challanNo !== "-") ||
    (row?.currentStage === "Dispatch" && row?.dispatchStatus !== "pending_dispatch" && row?.dispatchStatusDisplay !== "Pending Dispatch")
  );

  // 6. Dispatch
  const minS6Start = s5End || s5Start || s4End || s3End || s2End || s1End || s1Start;
  const rawS6Start = currentStep >= 6 ? (stageDates.dispatch || (currentStep === 6 ? (row?.createdAt || row?.stageDate) : minS6Start)) : null;
  const s6Start = (rawS6Start && minS6Start && new Date(rawS6Start).getTime() < new Date(minS6Start).getTime()) ? minS6Start : (rawS6Start || minS6Start);
  const rawS6End = currentStep > 6 ? row?.stageDate : null;
  const s6End = (s6Start && rawS6End && new Date(rawS6End).getTime() < new Date(s6Start).getTime()) ? s6Start : rawS6End;

  // Cumulative Gantt calculations matching ProductDetailReport exactly
  const ganttS1Duration = currentStep > 1 ? formatDuration24h(s1Start, s1End) : (currentStep === 1 ? formatDuration24h(s1Start, null, true) : "-");
  const ganttS2Duration = (isSobDone || currentStep > 2) ? formatDuration24h(s1Start, s2End) : (currentStep === 2 ? formatDuration24h(s1Start, null, true) : "-");
  const ganttS3Duration = (isArtworkDone || currentStep > 3) ? formatDuration24h(s1Start, s3End) : (currentStep >= 3 ? formatDuration24h(s1Start, null, true) : "-");
  const ganttS4Duration = currentStep > 4 ? formatDuration24h(s1Start, s4End) : (currentStep === 4 ? formatDuration24h(s1Start, null, true) : "-");
  const ganttS5Duration = (currentStep > 5 && isJcCompleted)
    ? formatDuration24h(s1Start, s5End || stageDates.dispatch || s5Start)
    : (currentStep >= 5 ? formatDuration24h(s1Start, null, true) : "-");
  const ganttS6Duration = currentStep >= 6
    ? (isDispatchDone ? "Done" : formatDuration24h(s1Start, s6End || s6Start))
    : "-";

  return [
    {
      step: 1,
      name: "Order Received",
      isCompleted: currentStep > 1,
      isActive: currentStep === 1,
      isPending: currentStep < 1,
      durationText: ganttS1Duration,
      meta: row?.orderMode && row.orderMode !== "-" ? `Via ${row.orderMode}` : (row?.qty ? `${Number(row.qty).toLocaleString()} units` : null),
    },
    {
      step: 2,
      name: "Sales Booking",
      isCompleted: isSobDone,
      isActive: !isSobDone && currentStep >= 2,
      isPending: currentStep < 2,
      durationText: ganttS2Duration,
      meta: row?.sobNo && row.sobNo !== "-" ? `SOB: ${row.sobNo}` : null,
      customBadgeText: !isSobDone && currentStep >= 2 ? "Pending" : null,
    },
    {
      step: 3,
      name: "Artwork",
      isCompleted: isArtworkDone,
      isActive: !isArtworkDone && currentStep >= 3,
      isPending: currentStep < 3,
      durationText: ganttS3Duration,
      meta: isArtworkDone
        ? (row?.designer && row.designer !== "-" ? `Designer: ${row.designer}` : (row?.signature && row.signature !== "-" ? `Approved: ${row.signature}` : null))
        : (row?.designer && row.designer !== "-" ? `Designer: ${row.designer}` : null),
      customBadgeText: !isArtworkDone && currentStep >= 3
        ? (row?.artworkStatus === "rejected"
            ? "Rejected"
            : row?.artworkStatus === "approval_pending"
            ? "Pending Approval"
            : row?.artworkStatus === "correction_required"
            ? "Correction Required"
            : "Pending")
        : null,
    },
    {
      step: 4,
      name: "Jobsheet Preparation",
      isCompleted: currentStep > 4,
      isActive: currentStep === 4,
      isPending: currentStep < 4,
      durationText: ganttS4Duration,
      meta: row?.jobSheetNo && row.jobSheetNo !== "-" ? `JS: ${row.jobSheetNo}` : (!row?.isJobSheetGenerated ? "Not Generated" : null),
      customBadgeText:
        currentStep === 4 &&
        (row?.isJobSheetGenerated === false || row?.jobSheetStatus === "pending_creation" || row?.jobSheetStatusDisplay === "Not Generated")
          ? "Not Generated"
          : null,
    },
    {
      step: 5,
      name: "Jobcard Generation",
      isCompleted: isJcCompleted,
      isActive: !isJcCompleted && currentStep >= 5,
      isPending: currentStep < 5,
      durationText: currentStep >= 5 ? (isJcCompleted ? ganttS5Duration : "Pending") : "-",
      meta: (row?.jobCardNo && row.jobCardNo !== "-")
        ? `JC: ${row.jobCardNo}`
        : (!isRowJobCardGenerated ? "Not Generated" : null),
      customBadgeText: !isJcCompleted && currentStep >= 5
        ? (!isRowJobCardGenerated
            ? "Not Generated"
            : "Pending")
        : null,
    },
    {
      step: 6,
      name: "Dispatch",
      isCompleted: isDispatchDone,
      isActive: currentStep === 6 && !isDispatchDone,
      isPending: currentStep < 6,
      durationText: isDispatchDone ? "Done" : ganttS6Duration,
      meta: (row?.challanNo && row.challanNo !== "-")
        ? `Challan: ${row.challanNo}`
        : (row?.dispatchStatusDisplay && row.dispatchStatusDisplay !== "-"
            ? row.dispatchStatusDisplay
            : (row?.dispatchStatus && row.dispatchStatus !== "-" ? row.dispatchStatus : null)),
      customBadgeText:
        currentStep === 6 && (row?.dispatchStatus === "pending_dispatch" || row?.dispatchStatusDisplay === "Pending Dispatch")
          ? "Pending Dispatch"
          : null,
    },
  ];
};

// Module-level in-memory SWR cache for ultra-fast instant rendering (<0.01s)
const reportDataCache = new Map();
const REPORT_CACHE_MAX = 50;

// Module-level in-memory cache to preserve state and avoid reloading when navigating back from detail page
let reportCache = {
  data: null,
  summary: null,
  page: 1,
  limit: 10,
  lastPage: 1,
  totalDocs: 0,
  searchTerm: "",
  selectedStage: "All Stages",
  selectedClient: "All Clients",
  showOverdueOnly: false,
  sortConfig: { key: null, direction: "asc" },
};

export default function DetailedProductWiseProgressReport() {
  const navigate = useNavigate();
  const { user, isSuperAdmin } = useUser();
  const isFirstMount = useRef(true);
  const requestIdRef = useRef(0);

  const isAdmin = user?.roles?.some((role) => {
    const name = typeof role === "object" ? role?.roleName : role;
    return name && (name.toLowerCase().trim() === "admin" || name.toLowerCase().trim() === "super admin");
  });
  const isAdminOrSuperAdmin = Boolean(isSuperAdmin || isAdmin);

  // State (initialized from cache if available)
  const [data, setData] = useState(() => reportCache.data || []);
  const [loading, setLoading] = useState(() => !reportCache.data);
  const [summary, setSummary] = useState(() => reportCache.summary || {
    total: 0,
    totalPending: 0,
    inOrderReceived: 0,
    inSob: 0,
    inArtwork: 0,
    inJobSheet: 0,
    inJobCard: 0,
    inPrinting: 0,
    overdue: 0,
    onTrack: 0,
    atRisk: 0,
    clients: [],
  });
  const [page, setPage] = useState(() => reportCache.page || 1);
  const [limit, setLimit] = useState(() => reportCache.limit || 10);
  const [lastPage, setLastPage] = useState(() => reportCache.lastPage || 1);
  const [totalDocs, setTotalDocs] = useState(() => reportCache.totalDocs || 0);
  const [isExporting, setIsExporting] = useState(false);
  const [isTrackModalOpen, setIsTrackModalOpen] = useState(false);
  const [selectedTrackProduct, setSelectedTrackProduct] = useState(null);

  // Filters
  const [searchInput, setSearchInput] = useState(() => reportCache.searchTerm || "");
  const [searchTerm, setSearchTerm] = useState(() => reportCache.searchTerm || "");
  const [selectedStage, setSelectedStage] = useState(() => reportCache.selectedStage || "All Stages");
  const [selectedClient, setSelectedClient] = useState(() => reportCache.selectedClient || "All Clients");
  const [clientSearchQuery, setClientSearchQuery] = useState("");
  const [isClientPopoverOpen, setIsClientPopoverOpen] = useState(false);
  const [showOverdueOnly, setShowOverdueOnly] = useState(() => Boolean(reportCache.showOverdueOnly));

  const filteredClients = useMemo(() => {
    const list = summary?.clients || [];
    if (!clientSearchQuery.trim()) return list;
    const q = clientSearchQuery.toLowerCase().trim();
    return list.filter((c) => String(c || "").toLowerCase().includes(q));
  }, [summary?.clients, clientSearchQuery]);

  const handleSelectClient = (clientName) => {
    setSelectedClient(clientName);
    setPage(1);
    setIsClientPopoverOpen(false);
    setClientSearchQuery("");
  };

  // Debounce search input by 350ms to prevent request flooding and typing lag
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchTerm(searchInput);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Column Sorting
  const [sortConfig, setSortConfig] = useState(() => reportCache.sortConfig || { key: null, direction: "asc" });

  const handleSort = (key) => {
    let direction = "asc";
    if (sortConfig.key === key && sortConfig.direction === "asc") {
      direction = "desc";
    }
    const newConfig = { key, direction };
    setSortConfig(newConfig);
    reportCache.sortConfig = newConfig;
  };

  const sortedData = useMemo(() => {
    if (!sortConfig.key) return data;
    return [...data].sort((a, b) => {
      let aVal = a[sortConfig.key];
      let bVal = b[sortConfig.key];
      if (typeof aVal === "string") aVal = aVal.toLowerCase();
      if (typeof bVal === "string") bVal = bVal.toLowerCase();
      if (aVal < bVal) return sortConfig.direction === "asc" ? -1 : 1;
      if (aVal > bVal) return sortConfig.direction === "asc" ? 1 : -1;
      return 0;
    });
  }, [data, sortConfig]);

  const renderSortIcon = (key) => {
    if (sortConfig.key !== key) return <FaSort color="#CBD5E0" size={11} />;
    return sortConfig.direction === "asc" ? (
      <FaSortUp color="#275B9B" size={11} />
    ) : (
      <FaSortDown color="#275B9B" size={11} />
    );
  };

  // Fetch report data
  const fetchData = useCallback(async (targetPage = 1, targetLimit = 10, silent = false) => {
    const currentRequestId = ++requestIdRef.current;
    const cacheKey = `p=${targetPage}&l=${targetLimit}&s=${searchTerm.trim()}&st=${selectedStage}&cl=${selectedClient}&ov=${showOverdueOnly}`;

    // SWR Instant Paint: if cached in memory, render immediately (<0.01s)
    const cached = reportDataCache.get(cacheKey);
    if (cached) {
      setData(cached.data);
      if (cached.summary) setSummary(cached.summary);
      setTotalDocs(cached.totalDocs);
      setLastPage(cached.lastPage);
      setLoading(false);
      silent = true; // Refresh in background silently
    } else if (!silent) {
      setLoading(true);
    }

    try {
      const params = new URLSearchParams();
      params.append("page", targetPage);
      params.append("limit", targetLimit);

      if (searchTerm.trim()) {
        params.append("search", searchTerm.trim());
      }
      if (selectedStage && selectedStage !== "All Stages") {
        params.append("stage", selectedStage);
      }
      if (selectedClient && selectedClient !== "All Clients") {
        params.append("client", selectedClient);
      }
      if (showOverdueOnly) {
        params.append("overdueOnly", "true");
      }

      const res = await apiClient.get(`/report-product-progress/list?${params.toString()}`);

      // Abort stale responses if a newer request was dispatched
      if (currentRequestId !== requestIdRef.current) return;

      const list = res?.data || [];
      const sum = res?.summary || {};
      const pag = res?.pagination || { page: targetPage, limit: targetLimit, total: list.length, totalPages: 1 };

      setData(list);
      let updatedSummary;
      setSummary((prev) => {
        const nextSummary = {
          ...prev,
          total: sum.total ?? prev.total,
          totalPending: sum.totalPending ?? sum.total ?? prev.totalPending,
          inOrderReceived: sum.inOrderReceived ?? prev.inOrderReceived,
          inSob: sum.inSob ?? prev.inSob,
          inArtwork: sum.inArtwork ?? prev.inArtwork,
          inJobSheet: sum.inJobSheet ?? sum.inPrinting ?? prev.inJobSheet,
          inJobCard: sum.inJobCard ?? prev.inJobCard,
          inPrinting: sum.inJobSheet ?? sum.inPrinting ?? prev.inPrinting,
          overdue: sum.overdue ?? prev.overdue,
          onTrack: sum.onTrack ?? prev.onTrack,
          atRisk: sum.atRisk ?? prev.atRisk,
          clients: Array.isArray(sum.clients) && sum.clients.length > 0 ? sum.clients : prev.clients,
        };
        updatedSummary = nextSummary;
        reportCache.summary = nextSummary;
        return nextSummary;
      });

      const totalDocuments = pag.total != null ? pag.total : list.length;
      const calculatedTotalPages = pag.totalPages || Math.max(1, Math.ceil(totalDocuments / targetLimit));

      setTotalDocs(totalDocuments);
      setLastPage(calculatedTotalPages);

      if (targetPage > calculatedTotalPages && calculatedTotalPages > 0) {
        setPage(1);
      }

      // Store in SWR cache map
      if (reportDataCache.size >= REPORT_CACHE_MAX) {
        const firstKey = reportDataCache.keys().next().value;
        reportDataCache.delete(firstKey);
      }
      reportDataCache.set(cacheKey, {
        data: list,
        summary: updatedSummary || sum,
        totalDocs: totalDocuments,
        lastPage: calculatedTotalPages,
      });

      reportCache.data = list;
      reportCache.page = targetPage;
      reportCache.limit = targetLimit;
      reportCache.lastPage = calculatedTotalPages;
      reportCache.totalDocs = totalDocuments;
      reportCache.searchTerm = searchTerm;
      reportCache.selectedStage = selectedStage;
      reportCache.selectedClient = selectedClient;
      reportCache.showOverdueOnly = showOverdueOnly;
    } catch (err) {
      if (currentRequestId === requestIdRef.current) {
        console.error("Failed to fetch product-wise progress report:", err);
      }
    } finally {
      if (currentRequestId === requestIdRef.current) {
        if (!silent) setLoading(false);
      }
    }
  }, [searchTerm, selectedStage, selectedClient, showOverdueOnly]);

  // Initial fetch and fetch on page/limit change
  useEffect(() => {
    if (isFirstMount.current && reportCache.data) {
      isFirstMount.current = false;
      // Already populated from cache, silently revalidate in background without full-screen loading spinner
      fetchData(page, limit, true);
    } else {
      isFirstMount.current = false;
      fetchData(page, limit, false);
    }
  }, [fetchData, page, limit]);

  // Reset to page 1 on filter changes
  const handleSearchChange = (e) => {
    setSearchInput(e.target.value);
    setPage(1);
  };

  const handleStageChange = (e) => {
    setSelectedStage(e.target.value);
    setPage(1);
  };

  const handleClientChange = (e) => {
    setSelectedClient(e.target.value);
    setPage(1);
  };

  const handleToggleOverdue = () => {
    setShowOverdueOnly((prev) => !prev);
    setPage(1);
  };

  // Stage Badge Configuration for 6 stages
  const getStageBadge = (stage) => {
    const s = String(stage || "").toLowerCase();
    if (s.includes("dispatch")) {
      return {
        bg: "#F0FDF4",
        color: "#15803D",
        border: "#BBF7D0",
        icon: <FiTruck size={13} />,
        label: "Dispatch",
      };
    }
    if (s.includes("card")) {
      return {
        bg: "#ECFDF5",
        color: "#047857",
        border: "#A7F3D0",
        icon: <FiPrinter size={13} />,
        label: "Job Card",
      };
    }
    if (s.includes("sheet")) {
      return {
        bg: "#FFEDD5",
        color: "#C2410C",
        border: "#FED7AA",
        icon: <FiFileText size={13} />,
        label: "Job Sheet",
      };
    }
    if (s.includes("art")) {
      return {
        bg: "#E0F2FE",
        color: "#0284C7",
        border: "#BAE6FD",
        icon: <BiBrush size={13} />,
        label: "Artwork",
      };
    }
    if (s.includes("sob") || s.includes("sales")) {
      return {
        bg: "#FAF5FF",
        color: "#7E22CE",
        border: "#E9D5FF",
        icon: <FiTag size={13} />,
        label: "SOB",
      };
    }
    return {
      bg: "#EEF2FF",
      color: "#4F46E5",
      border: "#E0E7FF",
      icon: <FiInbox size={13} />,
      label: "Order Received",
    };
  };

  // Status Badge Configuration
  const getStatusBadge = (status) => {
    const s = String(status || "").toLowerCase();
    if (s === "done" || s === "completed") {
      return {
        bg: "#E8FFF3",
        color: "#0BB783",
        border: "#B5F5D0",
        label: "Done",
      };
    }
    if (s === "overdue") {
      return {
        bg: "#FEE2E2",
        color: "#DC2626",
        border: "#FECACA",
        label: "Overdue",
      };
    }
    if (s === "at risk") {
      return {
        bg: "#FEF3C7",
        color: "#D97706",
        border: "#FDE68A",
        label: "At Risk",
      };
    }
    return {
      bg: "#DCFCE7",
      color: "#16A34A",
      border: "#BBF7D0",
      label: "On Track",
    };
  };

  // CSV Export Handler - downloads ALL products (not just current page)
  const handleExport = async () => {
    setIsExporting(true);
    try {
      const params = new URLSearchParams();
      params.append("all", "true");
      params.append("limit", "100000");

      if (searchTerm.trim()) {
        params.append("search", searchTerm.trim());
      }
      if (selectedStage && selectedStage !== "All Stages") {
        params.append("stage", selectedStage);
      }
      if (selectedClient && selectedClient !== "All Clients") {
        params.append("client", selectedClient);
      }
      if (showOverdueOnly) {
        params.append("overdueOnly", "true");
      }

      const res = await apiClient.get(`/report-product-progress/list?${params.toString()}`);
      const exportList = res?.data || data || [];
      if (!exportList || exportList.length === 0) {
        return;
      }

      const isSobStage = selectedStage === "SOB";
      const isJobSheetStage = selectedStage === "Job Sheet";
      const isJobCardStage = selectedStage === "Job Card";
      const isOrderReceivedStage = selectedStage === "Order Received";
      const isArtworkStage = selectedStage === "Artwork";

      const showSobNo = !isOrderReceivedStage;
      const showJobSheetNo = !isOrderReceivedStage && !isSobStage && !isArtworkStage && !isJobCardStage;
      const showJobCardNo = !isOrderReceivedStage && !isSobStage && !isArtworkStage && !isJobSheetStage;

      const headers = ["PRODUCT NAME"];
      if (showSobNo) headers.push("SOB NO");
      if (showJobSheetNo) headers.push("JOB SHEET NO");
      if (showJobCardNo) headers.push("JOB CARD NO");
      headers.push(
        "CLIENT",
        "ORDER ID",
        "QTY",
        "CURRENT STAGE",
        "STAGE PROGRESS",
        "DAYS ELAPSED",
        "DUE DATE",
        "STATUS"
      );

      const rows = exportList.map((item) => {
        const hasCode = item.productCode && item.productCode !== "-" && !String(item.productName || "").includes(item.productCode);
        const productNameText = hasCode
          ? `${item.productName || "-"} (${item.productCode})`
          : item.productName || "-";
        const sobNoText = item.sobNo && item.sobNo !== "-" && item.sobNo !== "" ? item.sobNo : "-";
        const jobSheetNoText = item.jobSheetNo && item.jobSheetNo !== "-" && item.jobSheetNo !== "" ? item.jobSheetNo : "-";
        const jobCardNoText = item.jobCardNo && item.jobCardNo !== "-" && item.jobCardNo !== "" ? item.jobCardNo : "-";
        const currentStep = item.stageProgress?.step || 1;
        const stageProgressText = `Stage ${currentStep}/6`;
        const daysElapsedText = item.daysElapsed || item.daysInStage || "-";
        const rawDueDate = formatDDMMYYYY(item.dueDate);
        const dueDateCell = rawDueDate && rawDueDate !== "-" ? `"=""${rawDueDate}"""` : `"-"`;
        const statusText = item.status || "-";

        const row = [`"${productNameText.replace(/"/g, '""')}"`];
        if (showSobNo) row.push(`"${sobNoText.replace(/"/g, '""')}"`);
        if (showJobSheetNo) row.push(`"${jobSheetNoText.replace(/"/g, '""')}"`);
        if (showJobCardNo) row.push(`"${jobCardNoText.replace(/"/g, '""')}"`);
        row.push(
          `"${(item.client || "-").replace(/"/g, '""')}"`,
          `"${(item.orderId && !String(item.orderId).trim().toUpperCase().startsWith('SOB') ? item.orderId : '-').replace(/"/g, '""')}"`,
          item.qty || 0,
          `"${(item.currentStage || "-").replace(/"/g, '""')}"`,
          `"${stageProgressText}"`,
          `"${daysElapsedText.replace(/"/g, '""')}"`,
          dueDateCell,
          `"${statusText.replace(/"/g, '""')}"`
        );
        return row;
      });

      const csvContent = "\uFEFF" + [headers.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.setAttribute("href", url);
      link.setAttribute("download", `Product_Wise_Progress_Report_${getToday()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Failed to export complete product progress report:", err);
    } finally {
      setIsExporting(false);
    }
  };

  const startEntry = totalDocs === 0 ? 0 : (page - 1) * limit + 1;
  const endEntry = Math.min(page * limit, totalDocs);

  if (user && !isAdminOrSuperAdmin) {
    return <Navigate to="/admin/profile" replace />;
  }

  return (
    <>
      <Helmet>
        <title>Product-wise Progress Report | Parth Offset</title>
      </Helmet>

      <Flex
        direction="column"
        minH="calc(100vh - 95px)"
        h="100%"
        p={{ base: 2, md: 3 }}
        bg="white"
        w="100%"
      >
        <Box flexShrink={0}>
        {/* Page Title & Top Header Action */}
        <Flex
          justify="space-between"
          align={{ base: "flex-start", sm: "center" }}
          direction={{ base: "column", sm: "row" }}
          gap={2}
          mb={2}
        >
          <Heading
            as="h1"
            fontSize={{ base: "15px", md: "16px" }}
            fontWeight="700"
            color="#3F4254"
            lineHeight="1.2"
          >
            Product-wise Progress Report
          </Heading>
          {/* <Button
            leftIcon={<FiTrendingUp size={12} />}
            variant="outline"
            borderColor="#275B9B"
            color="#275B9B"
            bg="white"
            fontSize="11px"
            fontWeight="600"
            h="28px"
            borderRadius="md"
            px={3}
            _hover={{ bg: "#ECF4FF" }}
            onClick={() => {
              setSelectedTrackProduct(null);
              setIsTrackModalOpen(true);
            }}
          >
            Job Card Track
          </Button> */}
        </Flex>

        {/* 7 Metric Cards */}
        <Flex
          gap={1.5}
          wrap="wrap"
          mb={2}
          align="stretch"
        >
          {/* Card 1: TOTAL PENDING */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#275B9B" lineHeight="1.1" mb={0.5}>
              {summary.totalPending ?? (
                (summary.inOrderReceived || 0) +
                (summary.inSob || 0) +
                (summary.inArtwork || 0) +
                (summary.inJobSheet ?? summary.inPrinting ?? 0) +
                (summary.inJobCard || 0)
              )}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              TOTAL PENDING
            </Text>
          </Box>

          {/* Card 2: IN ORDER RECEIVED */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#275B9B" lineHeight="1.1" mb={0.5}>
              {summary.inOrderReceived}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              IN ORDER RECEIVED
            </Text>
          </Box>

          {/* Card 3: IN SOB */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#7E22CE" lineHeight="1.1" mb={0.5}>
              {summary.inSob}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              IN SOB
            </Text>
          </Box>

          {/* Card 4: IN ARTWORK */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#0284C7" lineHeight="1.1" mb={0.5}>
              {summary.inArtwork}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              IN ARTWORK
            </Text>
          </Box>

          {/* Card 5: IN JOBSHEET */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#D97706" lineHeight="1.1" mb={0.5}>
              {summary.inJobSheet ?? summary.inPrinting ?? 0}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              IN JOBSHEET
            </Text>
          </Box>

          {/* Card 6: IN JOBCARD */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#F8FAFC"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #E2E8F0"
          >
            <Text fontSize="15px" fontWeight="700" color="#059669" lineHeight="1.1" mb={0.5}>
              {summary.inJobCard}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#7E8299" letterSpacing="0.03em">
              IN JOBCARD
            </Text>
          </Box>

          {/* Card 7: OVERDUE */}
          <Box
            flex="1"
            minW={{ base: "80px", sm: "90px" }}
            bg="#FFF5F5"
            p="6px 10px"
            borderRadius="6px"
            border="1px solid #FED7D7"
          >
            <Text fontSize="15px" fontWeight="700" color="#DC2626" lineHeight="1.1" mb={0.5}>
              {summary.overdue}
            </Text>
            <Text fontSize="9px" fontWeight="600" color="#DC2626" letterSpacing="0.03em">
              OVERDUE
            </Text>
          </Box>
        </Flex>

        {/* Filter & Control Bar */}
        <Flex
          direction="row"
          align="center"
          justify="space-between"
          gap={2}
          mb={2}
          wrap="nowrap"
          w="100%"
        >
          {/* Left: Search Input */}
          <InputGroup maxW={{ base: "140px", sm: "180px", md: "220px" }} minW="120px" size="sm" flexShrink={1}>
            <InputLeftElement pointerEvents="none" h="30px">
              <FiSearch color="#94A3B8" size={13} />
            </InputLeftElement>
            <Input
              placeholder="Search"
              value={searchInput}
              onChange={handleSearchChange}
              bg="white"
              borderRadius="md"
              borderColor="#CBD5E1"
              fontSize="12px"
              h="30px"
              _placeholder={{ color: "#94A3B8" }}
              focusBorderColor="#275B9B"
            />
          </InputGroup>

          {/* Right: Stage, Client, Overdue, Export - Strictly one single line */}
          <HStack spacing={2} align="center" flexShrink={0} wrap="nowrap">
            {/* Stage Selector */}
            <Select
              size="xs"
              value={selectedStage}
              onChange={handleStageChange}
              w={{ base: "105px", md: "120px" }}
              bg="white"
              borderRadius="md"
              borderColor="#CBD5E1"
              fontSize="11px"
              fontWeight="500"
              color="#3F4254"
              h="30px"
              focusBorderColor="#275B9B"
              flexShrink={0}
            >
              <option value="All Stages">All Stages</option>
              <option value="Order Received">Order Received</option>
              <option value="SOB">SOB</option>
              <option value="Artwork">Artwork</option>
              <option value="Job Sheet">Job Sheet</option>
              <option value="Job Card">Job Card</option>
              <option value="Dispatch">Dispatch</option>
            </Select>

            {/* Searchable Client Selector */}
            <Popover
              isOpen={isClientPopoverOpen}
              onOpen={() => setIsClientPopoverOpen(true)}
              onClose={() => {
                setIsClientPopoverOpen(false);
                setClientSearchQuery("");
              }}
              placement="bottom-start"
              isLazy
              closeOnBlur={true}
            >
              <PopoverTrigger>
                <Button
                  size="xs"
                  variant="outline"
                  bg="white"
                  borderRadius="md"
                  borderColor={selectedClient !== "All Clients" ? "#275B9B" : "#CBD5E1"}
                  fontSize="11px"
                  fontWeight="500"
                  color="#3F4254"
                  h="30px"
                  minW={{ base: "120px", md: "140px" }}
                  maxW={{ base: "170px", md: "210px" }}
                  px={2.5}
                  flexShrink={0}
                  display="flex"
                  justifyContent="space-between"
                  alignItems="center"
                  _hover={{ borderColor: "#275B9B", bg: "white" }}
                  _active={{ bg: "white" }}
                >
                  <Text isTruncated textAlign="left" flex="1" mr={1.5}>
                    {selectedClient}
                  </Text>
                  <FiChevronDown size={12} color="#7E8299" style={{ flexShrink: 0 }} />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                w={{ base: "220px", md: "250px" }}
                bg="white"
                borderColor="#E2E8F0"
                boxShadow="0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)"
                borderRadius="md"
                p={2}
                _focus={{ outline: "none" }}
                zIndex={2000}
              >
                <PopoverArrow bg="white" />
                <PopoverBody p={0}>
                  {/* Search Input Box */}
                  <InputGroup size="xs" mb={1.5}>
                    <InputLeftElement pointerEvents="none" h="28px">
                      <FiSearch color="#7E8299" size={12} />
                    </InputLeftElement>
                    <Input
                      placeholder="Search client..."
                      value={clientSearchQuery}
                      onChange={(e) => setClientSearchQuery(e.target.value)}
                      fontSize="11px"
                      h="28px"
                      borderRadius="md"
                      borderColor="#CBD5E1"
                      focusBorderColor="#275B9B"
                      autoFocus
                    />
                  </InputGroup>

                  {/* Client Options List */}
                  <VStack
                    spacing={0.5}
                    align="stretch"
                    maxH="210px"
                    overflowY="auto"
                    sx={{
                      "&::-webkit-scrollbar": { width: "4px" },
                      "&::-webkit-scrollbar-track": { background: "transparent" },
                      "&::-webkit-scrollbar-thumb": { background: "#CBD5E0", borderRadius: "10px" },
                    }}
                  >
                    {/* "All Clients" option */}
                    <Box
                      px={2}
                      py={1.5}
                      borderRadius="md"
                      cursor="pointer"
                      fontSize="11px"
                      fontWeight={selectedClient === "All Clients" ? "600" : "500"}
                      bg={selectedClient === "All Clients" ? "#EBF5FF" : "transparent"}
                      color={selectedClient === "All Clients" ? "#275B9B" : "#3F4254"}
                      _hover={{ bg: selectedClient === "All Clients" ? "#EBF5FF" : "#F4F8FA", color: "#275B9B" }}
                      onClick={() => handleSelectClient("All Clients")}
                      display="flex"
                      justifyContent="space-between"
                      alignItems="center"
                    >
                      <Text isTruncated>All Clients</Text>
                      {selectedClient === "All Clients" && <FiCheck size={12} color="#275B9B" />}
                    </Box>

                    <Divider my={1} borderColor="#EDF2F7" />

                    {filteredClients.length === 0 ? (
                      <Box py={3} textAlign="center">
                        <Text fontSize="11px" color="#7E8299">
                          No clients found
                        </Text>
                      </Box>
                    ) : (
                      filteredClients.map((clientName) => {
                        const isSelected = selectedClient === clientName;
                        return (
                          <Box
                            key={clientName}
                            px={2}
                            py={1.5}
                            borderRadius="md"
                            cursor="pointer"
                            fontSize="11px"
                            fontWeight={isSelected ? "600" : "500"}
                            bg={isSelected ? "#EBF5FF" : "transparent"}
                            color={isSelected ? "#275B9B" : "#3F4254"}
                            _hover={{ bg: isSelected ? "#EBF5FF" : "#F4F8FA", color: "#275B9B" }}
                            onClick={() => handleSelectClient(clientName)}
                            display="flex"
                            justifyContent="space-between"
                            alignItems="center"
                          >
                            <Text isTruncated title={clientName}>
                              {clientName}
                            </Text>
                            {isSelected && <FiCheck size={12} color="#275B9B" style={{ flexShrink: 0 }} />}
                          </Box>
                        );
                      })
                    )}
                  </VStack>
                </PopoverBody>
              </PopoverContent>
            </Popover>

            {/* Show Overdue Only Toggle Button */}
            <Button
              size="xs"
              onClick={handleToggleOverdue}
              leftIcon={<FiAlertCircle color="#DC2626" size={12} />}
              variant="outline"
              borderColor={showOverdueOnly ? "#DC2626" : "#CBD5E1"}
              bg={showOverdueOnly ? "#FEF2F2" : "white"}
              color="#DC2626"
              fontSize="11px"
              fontWeight="600"
              h="30px"
              borderRadius="md"
              px={2.5}
              flexShrink={0}
              _hover={{ bg: "#FEF2F2", borderColor: "#DC2626" }}
            >
              Show Overdue Only
            </Button>

            {/* Export Button */}
            <Button
              size="xs"
              onClick={handleExport}
              isLoading={isExporting}
              loadingText="Exporting..."
              leftIcon={<FiDownload size={12} />}
              bg="#275B9B"
              color="white"
              fontSize="11px"
              fontWeight="600"
              h="30px"
              borderRadius="md"
              px={3.5}
              flexShrink={0}
              _hover={{ bg: "#1e477a" }}
            >
              Export
            </Button>
          </HStack>
        </Flex>
        </Box>

        {/* Table Container Card */}
        <Box
          bg="white"
          borderRadius="8px"
          border="1px solid #E2E8F0"
          overflow="hidden"
          mb={1}
          flex="1"
          display="flex"
          flexDirection="column"
          minH="0"
        >
          {loading && data.length === 0 ? (
            <Center py={12}>
              <Spinner size="md" color="#275B9B" thickness="2.5px" />
            </Center>
          ) : !loading && data.length === 0 ? (
            <Center py={12} flexDirection="column" gap={2}>
              <Text fontSize="13px" fontWeight="600" color="#3F4254">
                No products found
              </Text>
              <Text fontSize="11px" color="#7E8299">
                Try adjusting your search or stage/client filters
              </Text>
            </Center>
          ) : (
            <Box position="relative" flex="1" h="100%" w="100%" display="flex" flexDirection="column" minH="0">
              {loading && (
                <Box
                  position="absolute"
                  top={0}
                  left={0}
                  right={0}
                  bottom={0}
                  bg="rgba(255, 255, 255, 0.5)"
                  zIndex={10}
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  backdropFilter="blur(1px)"
                >
                  <Spinner size="md" color="#275B9B" thickness="2.5px" />
                </Box>
              )}
              <TableContainer className="erp-scrollbar" overflowX="auto" overflowY="auto" flex="1" h="100%" w="100%">
              <Table variant="simple" size="sm">
                <Thead bg="#ECF4FF" position="sticky" top={0} zIndex={2}>
                  <Tr>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("productName")}
                      minW="240px"
                      maxW="300px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Product Name</Text>
                        {renderSortIcon("productName")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("client")}
                      minW="150px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Client</Text>
                        {renderSortIcon("client")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("orderId")}
                      minW="95px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Order ID</Text>
                        {renderSortIcon("orderId")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("qty")}
                      minW="80px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Qty</Text>
                        {renderSortIcon("qty")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("currentStage")}
                      minW="135px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Current Stage</Text>
                        {renderSortIcon("currentStage")}
                      </HStack>
                    </Th>
                    <Th
                      minW="115px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Stage Progress</Text>
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("daysElapsed")}
                      minW="100px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Days Elapsed</Text>
                        {renderSortIcon("daysElapsed")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("dueDate")}
                      minW="100px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Due Date</Text>
                        {renderSortIcon("dueDate")}
                      </HStack>
                    </Th>
                    <Th
                      cursor="pointer"
                      onClick={() => handleSort("status")}
                      minW="95px"
                      py={2.5}
                      px={3}
                      fontSize="11px"
                      fontWeight="600"
                      color="#3F4254"
                      borderBottom="1px solid #E2E8F0"
                    >
                      <HStack spacing={1.5} align="center">
                        <Text>Status</Text>
                        {renderSortIcon("status")}
                      </HStack>
                    </Th>
                  </Tr>
                </Thead>

                <Tbody>
                  {sortedData.map((row, idx) => {
                    const stageBadge = getStageBadge(row.currentStage);
                    const currentStep = row.stageProgress?.step || 1;
                    const isRowJobCardCompleted = Boolean(
                      row.jobCardStatus === "complete" ||
                      row.jobCardStatus === "completed" ||
                      row.jobCardStatusDisplay === "Completed"
                    );
                    const isRowDispatched = currentStep === 6 && (
                      row.status === "Done" ||
                      row.status === "Completed" ||
                      row.dispatchStatus === "complete" ||
                      row.dispatchStatus === "completed" ||
                      row.dispatchStatus === "done" ||
                      row.stageProgress?.isDone === true ||
                      (Boolean(row.challanNo) && row.challanNo !== "-") ||
                      (row.currentStage === "Dispatch" && row.dispatchStatus !== "pending_dispatch" && row.dispatchStatusDisplay !== "Pending Dispatch")
                    );
                    const statusBadge = getStatusBadge(isRowDispatched ? "Done" : row.status);

                    return (
                      <Tr
                        key={row.id || row.orderId || idx}
                        _hover={{ bg: "#F4F8FA" }}
                        transition="background 0.1s"
                        borderBottom="1px solid #E2E8F0"
                        cursor="pointer"
                        onClick={() =>
                          navigate("/detailedproductwiseprogressreport/detail", {
                            state: { product: row },
                          })
                        }
                      >
                        {/* 1. PRODUCT & JOB DETAILS */}
                        <Td minW="240px" maxW="320px" py={2.5} px={3}>
                          {(currentStep === 4 || currentStep === 5) ? (
                            <Box>
                              <Text
                                fontSize="12px"
                                fontWeight="700"
                                color="#275B9B"
                                lineHeight="1.35"
                                whiteSpace="normal"
                                wordBreak="break-word"
                                cursor="pointer"
                                _hover={{ textDecoration: "underline" }}
                              >
                                {row.productNames || row.productName}
                              </Text>
                              {(() => {
                                const jobNo = currentStep === 4
                                  ? (row.jobSheetNo && row.jobSheetNo !== "-" ? row.jobSheetNo : null)
                                  : (row.jobCardNo && row.jobCardNo !== "-" ? row.jobCardNo : (row.jobSheetNo && row.jobSheetNo !== "-" ? row.jobSheetNo : null));
                                if (!jobNo) return null;
                                const label = currentStep === 4 ? "JS" : (row.jobCardNo && row.jobCardNo !== "-" ? "JC" : "JS");
                                const displayNo = String(jobNo).toUpperCase().startsWith(label) ? jobNo : `${label}: ${jobNo}`;
                                return (
                                  <Text
                                    fontSize="11px"
                                    fontWeight="500"
                                    color="#3F4254"
                                    mt="1px"
                                    lineHeight="1.35"
                                    whiteSpace="normal"
                                    wordBreak="break-word"
                                  >
                                    {displayNo}
                                  </Text>
                                );
                              })()}
                              <Text
                                fontSize="10px"
                                color="#7E8299"
                                mt="1px"
                                lineHeight="1.35"
                                whiteSpace="normal"
                                wordBreak="break-word"
                              >
                                SOB: {formatSobDisplay(row.sobNo)}
                              </Text>
                            </Box>
                          ) : (
                            <Box>
                              <Text
                                fontSize="12px"
                                fontWeight="600"
                                color="#275B9B"
                                lineHeight="1.35"
                                whiteSpace="normal"
                                wordBreak="break-word"
                                cursor="pointer"
                                _hover={{ textDecoration: "underline" }}
                              >
                                {row.productName}
                              </Text>
                              <Text
                                fontSize="10px"
                                color="#7E8299"
                                mt="1px"
                                lineHeight="1.35"
                                whiteSpace="normal"
                                wordBreak="break-word"
                              >
                                SOB: {formatSobDisplay(row.sobNo)}
                              </Text>
                            </Box>
                          )}
                        </Td>

                        {/* 2. CLIENT */}
                        <Td minW="150px" py={2.5} px={3} fontSize="12px" color="#3F4254" fontWeight="500" whiteSpace="normal" wordBreak="break-word">
                          {row.client}
                        </Td>

                        {/* 3. ORDER ID */}
                        <Td minW="95px" py={2.5} px={3} fontSize="12px" color="#7E8299" fontWeight="500" whiteSpace="nowrap">
                          {row.orderId && !String(row.orderId).trim().toUpperCase().startsWith("SOB") ? row.orderId : "-"}
                        </Td>

                        {/* 4. QTY */}
                        <Td minW="80px" py={2.5} px={3} fontSize="12px" color="#3F4254" fontWeight="500" whiteSpace="nowrap">
                          {Number(row.qty || 0).toLocaleString()}
                        </Td>

                        {/* 5. CURRENT STAGE */}
                        <Td minW="135px" py={2.5} px={3} whiteSpace="nowrap">
                          <VStack align="flex-start" spacing={1}>
                            <Badge
                              bg={stageBadge.bg}
                              color={stageBadge.color}
                              border="1px solid"
                              borderColor={stageBadge.border}
                              borderRadius="md"
                              px={2}
                              py="2px"
                              fontSize="10px"
                              fontWeight="600"
                              display="inline-flex"
                              alignItems="center"
                              gap={1}
                              textTransform="capitalize"
                            >
                              {stageBadge.icon}
                              <span>{stageBadge.label}</span>
                            </Badge>
                            {currentStep === 4 && (row.isJobSheetGenerated === false || row.jobSheetStatus === "pending_creation" || row.jobSheetStatusDisplay === "Not Generated") && (
                              <Badge
                                bg="#FFF4DE"
                                color="#FFA800"
                                border="1px solid #FFE2B7"
                                borderRadius="md"
                                px={1.5}
                                py="1px"
                                fontSize="9px"
                                fontWeight="600"
                              >
                                Not Generated
                              </Badge>
                            )}
                            {currentStep === 5 && (row.isJobCardGenerated === false || row.jobCardStatus === "pending_generation" || row.jobCardStatusDisplay === "Not Generated") && (
                              <Badge
                                bg="#FFF4DE"
                                color="#FFA800"
                                border="1px solid #FFE2B7"
                                borderRadius="md"
                                px={1.5}
                                py="1px"
                                fontSize="9px"
                                fontWeight="600"
                              >
                                Not Generated
                              </Badge>
                            )}
                            {currentStep === 6 && (row.dispatchStatus === "pending_dispatch" || row.dispatchStatusDisplay === "Pending Dispatch") && (
                              <Badge
                                bg="#FFF4DE"
                                color="#FFA800"
                                border="1px solid #FFE2B7"
                                borderRadius="md"
                                px={1.5}
                                py="1px"
                                fontSize="9px"
                                fontWeight="600"
                              >
                                Pending Dispatch
                              </Badge>
                            )}
                          </VStack>
                        </Td>


                        {/* 6. STAGE PROGRESS (6 Dots + Hover Detailed Card) */}
                        <Td minW="115px" py={2.5} px={3} whiteSpace="nowrap">
                          <Popover trigger="hover" placement="left" openDelay={100} closeDelay={150} isLazy>
                            <PopoverTrigger>
                              <Box
                                as="span"
                                display="inline-block"
                                cursor="pointer"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <HStack spacing="4px" align="center">
                                  {[1, 2, 3, 4, 5, 6].map((step) => {
                                    if (step === 2 && row.isSobCompleted === false && currentStep > 2) {
                                      return (
                                        <Box
                                          key={step}
                                          w="6.5px"
                                          h="6.5px"
                                          borderRadius="full"
                                          bg="#FFA800"
                                          flexShrink={0}
                                        />
                                      );
                                    }
                                    if (step === 3 && row.isArtworkCompleted === false && currentStep >= 3) {
                                      const isAwRejected = row.artworkStatus === "rejected";
                                      return (
                                        <Box
                                          key={step}
                                          w="6.5px"
                                          h="6.5px"
                                          borderRadius="full"
                                          bg={isAwRejected ? "#F64E60" : "#FFA800"}
                                          flexShrink={0}
                                        />
                                      );
                                    }
                                    if (step === 5 && !isRowJobCardCompleted && currentStep >= 5) {
                                      return (
                                        <Box
                                          key={step}
                                          w="6.5px"
                                          h="6.5px"
                                          borderRadius="full"
                                          bg="#FFA800"
                                          flexShrink={0}
                                        />
                                      );
                                    }
                                    const isRowDispatchDone = isRowDispatched;
                                    if (step < currentStep || (step === 6 && isRowDispatchDone)) {
                                      return (
                                        <Box
                                          key={step}
                                          w="6.5px"
                                          h="6.5px"
                                          borderRadius="full"
                                          bg="#1BC5BD"
                                          flexShrink={0}
                                        />
                                      );
                                    }
                                    if (step === currentStep) {
                                      return (
                                        <Box
                                          key={step}
                                          w="6.5px"
                                          h="6.5px"
                                          borderRadius="full"
                                          bg="#FFA800"
                                          flexShrink={0}
                                        />
                                      );
                                    }
                                    return (
                                      <Box
                                        key={step}
                                        w="6.5px"
                                        h="6.5px"
                                        borderRadius="full"
                                        bg="#F1F5F9"
                                        border="1px solid #CBD5E1"
                                        flexShrink={0}
                                      />
                                    );
                                  })}
                                  <Text fontSize="11px" color="#7E8299" fontWeight="600" ml={1}>
                                    {currentStep}/6
                                  </Text>
                                </HStack>
                              </Box>
                            </PopoverTrigger>
                            <PopoverContent
                              bg="white"
                              borderColor="#E2E8F0"
                              boxShadow="0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)"
                              borderRadius="8px"
                              p={3}
                              w="320px"
                              _focus={{ outline: "none" }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <PopoverArrow bg="white" />
                              <PopoverBody p={0}>
                                <Flex justify="space-between" align="center" mb={2}>
                                  <Box isTruncated maxW="205px">
                                    <Text fontSize="12px" fontWeight="700" color="#3F4254" isTruncated>
                                      {row.productName}
                                    </Text>
                                    <Text fontSize="10px" color="#7E8299">
                                      {row.productCode || row.orderId}
                                    </Text>
                                  </Box>
                                  <Badge
                                    bg={stageBadge.bg}
                                    color={stageBadge.color}
                                    border="1px solid"
                                    borderColor={stageBadge.border}
                                    borderRadius="md"
                                    px={1.5}
                                    py="1px"
                                    fontSize="9px"
                                    fontWeight="700"
                                  >
                                    Stage {currentStep}/6
                                  </Badge>
                                </Flex>

                                <Divider mb={2} borderColor="#EDF2F7" />

                                <VStack spacing={1.5} align="stretch">
                                  {getStageProgressDetails(row).map((stg) => {
                                    const dotColor = stg.isCompleted
                                      ? "#1BC5BD"
                                      : stg.isActive
                                      ? "#FFA800"
                                      : "#CBD5E1";

                                    return (
                                      <Flex
                                        key={stg.step}
                                        justify="space-between"
                                        align="center"
                                        fontSize="11px"
                                        py={0.5}
                                      >
                                        <HStack spacing={1.5} flex="1" isTruncated mr={2}>
                                          <Box
                                            w="6px"
                                            h="6px"
                                            borderRadius="full"
                                            bg={dotColor}
                                            flexShrink={0}
                                          />
                                          <Text
                                            fontWeight={stg.isActive ? "700" : "500"}
                                            color={stg.isActive ? "#FFA800" : "#3F4254"}
                                            isTruncated
                                          >
                                            {stg.step}. {stg.name}
                                          </Text>
                                          {stg.meta && (
                                            <Text fontSize="10px" color="#7E8299" isTruncated maxW="135px" title={stg.meta}>
                                              ({stg.meta})
                                            </Text>
                                          )}
                                        </HStack>

                                        <Box flexShrink={0}>
                                          {stg.isCompleted ? (
                                            <Badge
                                              bg="#E8FFF3"
                                              color="#1BC5BD"
                                              border="1px solid #B5EEDB"
                                              fontSize="9.5px"
                                              fontWeight="700"
                                              px={1.5}
                                              py="1px"
                                              borderRadius="md"
                                            >
                                              {stg.durationText}
                                            </Badge>
                                          ) : stg.isActive ? (
                                            <Badge
                                              bg={stg.customBadgeText === "Rejected" ? "#FFE2E5" : stg.customBadgeText === "Correction Required" ? "#EEE5FF" : "#FFF8DD"}
                                              color={stg.customBadgeText === "Rejected" ? "#F64E60" : stg.customBadgeText === "Correction Required" ? "#8950FC" : "#FFA800"}
                                              border="1px solid"
                                              borderColor={stg.customBadgeText === "Rejected" ? "#F64E60" : stg.customBadgeText === "Correction Required" ? "#D7C3FB" : "#FFE29A"}
                                              fontSize="9.5px"
                                              fontWeight="700"
                                              px={1.5}
                                              py="1px"
                                              borderRadius="md"
                                            >
                                              {stg.customBadgeText || stg.durationText}
                                            </Badge>
                                          ) : (
                                            <Text fontSize="11px" color="#CBD5E1" fontWeight="600" pr={1.5}>
                                              -
                                            </Text>
                                          )}
                                        </Box>
                                      </Flex>
                                    );
                                  })}
                                </VStack>

                                <Divider my={2} borderColor="#EDF2F7" />

                                <Flex justify="space-between" align="center" fontSize="10px" color="#7E8299">
                                  <Text>
                                    Elapsed: <Text as="span" fontWeight="700" color="#3F4254">{row.daysElapsed || "0 days"}</Text>
                                  </Text>
                                  <Text>
                                    Due: <Text as="span" fontWeight="700" color="#FFA800">{formatDDMMYYYY(row.dueDate)}</Text>
                                  </Text>
                                </Flex>
                              </PopoverBody>
                            </PopoverContent>
                          </Popover>
                        </Td>

                        {/* 7. DAYS ELAPSED */}
                        <Td minW="100px" py={2.5} px={3} fontSize="12px" color="#7E8299" whiteSpace="nowrap">
                          {(row.daysElapsed && row.daysElapsed !== "Done" && row.daysElapsed !== "-")
                            ? row.daysElapsed
                            : (row.daysInStage && row.daysInStage !== "Done" ? row.daysInStage : (isRowDispatched ? "1 day" : "-"))}
                        </Td>

                        {/* 8. DUE DATE */}
                        <Td minW="100px" py={2.5} px={3} fontSize="12px" color="#3F4254" fontWeight="500" whiteSpace="nowrap">
                          {formatDDMMYYYY(row.dueDate)}
                        </Td>

                        {/* 9. STATUS */}
                        <Td minW="95px" py={2.5} px={3} whiteSpace="nowrap">
                          <Badge
                            bg={statusBadge.bg}
                            color={statusBadge.color}
                            border="1px solid"
                            borderColor={statusBadge.border}
                            borderRadius="md"
                            px={2}
                            py="2px"
                            fontSize="10px"
                            fontWeight="600"
                            textTransform="capitalize"
                          >
                            {statusBadge.label}
                          </Badge>
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
            </TableContainer>
            </Box>
          )}
        </Box>

        {/* Fixed / Sticky Bottom Pagination Bar */}
        {data.length > 0 && (
          <Box
            flexShrink={0}
            mt="auto"
            bg="white"
            pt={1}
            pb={0.5}
            w="100%"
          >
            <Pagination
              page={page}
              setPage={setPage}
              lastPage={lastPage}
              totalDocs={totalDocs}
              limit={limit}
              setLimit={(newLimit) => {
                setLimit(newLimit);
                setPage(1);
              }}
            />
          </Box>
        )}
      </Flex>

      {/* Job Card Process Track Modal */}
      {/* <JobCardTrackModal
        isOpen={isTrackModalOpen}
        onClose={() => {
          setIsTrackModalOpen(false);
          setSelectedTrackProduct(null);
        }}
        product={selectedTrackProduct}
      /> */}
    </>
  );
}
