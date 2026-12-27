import React, { useState, useRef, useEffect, Suspense } from "react";
import {
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Image,
  Tag,
  HStack,
  Box,
  Icon,
  Text,
  Checkbox,
  Tooltip,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  TableContainer,
  IconButton,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  PopoverArrow,
  Portal,
  useDisclosure,
  Skeleton,
  Button,
  VStack,
} from "@chakra-ui/react";
import { FiChevronRight } from "react-icons/fi";
import { BiSolidPencil, BiSolidShow, BiSolidTrash, BiDotsVerticalRounded } from "react-icons/bi";
import { MdCancel } from "react-icons/md";
import CustomAlertDialog from "./CustomAlertDialog";
import { useNavigate } from "react-router-dom";
import { useBreadCumb } from "../context/BreadcumbContext";
import { FaSort, FaSortDown, FaSortUp, FaStar } from "react-icons/fa";
import { formatTo24HourTime, formatToDDMMMYYYY } from "dtf_package";
import { useTheme } from "../context/ThemeContext";
import { useApiCall } from "../context/ApiCallContext";
import { useCustomToast } from "../../hooks/useCustomToast";
import CustomIconButton from "../../shared/components/forms/CustomIconButton";
import miniLogo from "../../assets/logo.svg";
import { ViewIcon, ChevronDownIcon, ChevronRightIcon } from "@chakra-ui/icons";
import { capitalizeStatus, formatName } from "../../utils";
import { clearDropdownCache } from "../../hooks/useDropdownData";
import { useScrollMemory } from "../navigation/scrollMemory";
import { PageLoader } from "../utils/lazyLoad.jsx";
import { DEACTIVATE_NOUNS } from "./deactivateNouns";

// import "./Table.css";

const photoUrl = import.meta.env.VITE_PHOTO_URL;

// Helper to format table column headers: converts all-caps text to Title Case while preserving standard abbreviations
export const formatColumnHeader = (name) => {
  if (!name || typeof name !== "string") return name;
  const trimmed = name.trim();
  if (!trimmed) return name;

  const words = trimmed.split(/\s+/);
  return words
    .map((word) => {
      const upper = word.toUpperCase().replace(/[^A-Z0-9]/g, "");
      // Standard acronyms/abbreviations to keep capitalized
      // (+ the inventory ones: MR, QC, CS, DN, PR, MRN, LR, HSN, UOM, GSTIN, CGST / SGST / IGST)
      if (["SOB", "PO", "ID", "GST", "GSM", "RFQ", "GRN", "MI", "JWC", "URL", "PDF",
        "MR", "QC", "CS", "DN", "PR", "MRN", "LR", "HSN", "UOM", "GSTIN", "CGST", "SGST", "IGST", "IPQC", "WIP"].includes(upper)) {
        return word.toUpperCase();
      }
      if (upper === "NO" || upper === "NO.") {
        return word.endsWith(".") ? "No." : "No";
      }
      if (upper === "SR" || upper === "SR.") {
        return word.endsWith(".") ? "Sr." : "Sr.";
      }
      // If the word was all-caps (length > 1), convert to Capitalized:
      const cleanLetters = word.replace(/[^A-Za-z]/g, "");
      if (cleanLetters.length > 1 && cleanLetters === cleanLetters.toUpperCase()) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      // Otherwise ensure first letter is capitalized
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
};

// Helper to recursively find if any part of the row or its populated sub-documents contains isRevoked: true
const checkIsRevoked = (obj, depth = 0) => {
  if (!obj || depth > 3) return false;
  if (typeof obj !== "object") return false;
  if (obj instanceof Date) return false;
  if (obj.isRevoked === true) return true;
  
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (checkIsRevoked(item, depth + 1)) return true;
    }
  } else {
    for (const key of Object.keys(obj)) {
      if (key.startsWith('$')) continue;
      if (checkIsRevoked(obj[key], depth + 1)) return true;
    }
  }
  return false;
};

// table component

const CustomTable = ({
  columns,
  data,
  updateurl,
  deleteurl,
  toggleDeletedRow,
  deleteMessage,
  selectedRows,
  setSelectedRows,
  updatePermission,
  deletePermission,
  actionsShow = true,
  viewOnlyCondition = false,
  viewurl = null,
  showId = false,
  showEmpty = false,
  compactActions = false,
  disableEditCondition = null,
  disableDeleteCondition = null,
  hideEditCondition = null,
  hideDeleteCondition = null,
  // Width of the sticky Actions column when its buttons need more than the default
  actionsWidth = null,
  // (row) => true hides View / Edit / Delete for that row, leaving only renderExtraActions
  hideRowActionsCondition = null,
  renderExtraActions = null,
  // true: renderExtraActions sits inside the row's Actions popover, after View / Edit / Cancel (TEAM: SOB Report)
  extraActionsInMenu = false,
  // (row) => node: a ">" before the ID opens this under the row (e.g. the items of an MR); rowLabel names the row
  renderRowDetails = null,
  rowLabel = null,
  ViewComponent = null,
  page = 1,
  limit = 10,
  moduleName = "default",
  autoViewId = null,
  clearAutoViewId = null,
  showCheckbox = false,
  expandableRows = false,
  expandableRowsDirect = false,
  renderExpandedRow = null,
  isRowExpandable = null,
  onEditClick = null,
  onCancelClick = null,
  actionMenu = true,
  // How the row's remove button works: "cancel" (TEAM: PUT status 3 with a reason, admins only) or "delete"
  // (DELETE with a reason). Default: "delete" for inventory / manufacturing documents, "cancel" for the rest
  removeAction = null,
  // (path, "asc" | "desc") — when given, header sort is also sent to the server (whole list, not one page)
  onSortChange = null,
  // Called by a popup ViewComponent after it changed the record (status etc.) so the list reloads
  onDataChanged = null,
  // First load (no rows yet): skeleton rows instead of "No records found"
  loading = false,
  // The list could not be loaded: message shown with a Retry button (onRetry)
  error = null,
  onRetry = null,
  // Header sort restored from the URL ({ key: ["poNumber"], direction: "desc" })
  initialSortConfig = null,
  // Status values capitalised and names title-cased in cells (TEAM); inventory lists pass false
  formatCellText = true,
  // Remember this table's scroll position under this key (page URL) and restore it on return
  scrollMemoryKey = null,
}) => {
  const { getStyles } = useTheme();
  const navigate = useNavigate();

  const theadRef = useRef(null);
  // The scroll box (drag-to-scroll, sticky header wheel, scroll memory)
  const scrollContainerRef = useRef(null);

  // Back to a list: same scroll position once its rows are on screen; another page of it starts at the top
  useScrollMemory(scrollContainerRef, scrollMemoryKey, {
    ready: !!scrollMemoryKey && !loading && !!data?.length,
    onKeyChange: (_key, prevKey) => (prevKey === null ? "restore" : "top"),
  });

  // Handle wheel events on the sticky header to prevent whole-page scrolling
  useEffect(() => {
    const thead = theadRef.current;
    const container = scrollContainerRef.current;
    if (!thead || !container) return;

    const handleWheel = (e) => {
      const canScrollVertically = container.scrollHeight > container.clientHeight;
      const canScrollHorizontally = container.scrollWidth > container.clientWidth;

      if (canScrollVertically || canScrollHorizontally) {
        let prevented = false;
        if (canScrollVertically && e.deltaY !== 0) {
          container.scrollTop += e.deltaY;
          prevented = true;
        }
        if (canScrollHorizontally && e.deltaX !== 0) {
          container.scrollLeft += e.deltaX;
          prevented = true;
        }
        if (prevented) {
          e.preventDefault();
        }
      }
    };

    thead.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      thead.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const [sortConfig, setSortConfig] = useState(() => initialSortConfig || { key: null, direction: "asc" });
  const [selectedRow, setSelectedRow] = useState(null);
  const [expandedRowIds, setExpandedRowIds] = useState(() => new Set());
  // Rows opened with ">" (renderRowDetails; several can be open at once)
  const [openRows, setOpenRows] = useState(() => new Set());
  const toggleRow = (id) => setOpenRows((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const getRowKey = (row) => String(row?._id || row?.id || "");

  const toggleRowExpand = (rowKey) => {
    if (!rowKey) return;
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const hasExpandOrEmpty = Boolean(showEmpty || expandableRows || renderRowDetails);
  const totalColumnCount =
    columns.length +
    (showCheckbox ? 1 : 0) +
    (showId ? 1 : 0) +
    (hasExpandOrEmpty ? 1 : 0) +
    (actionsShow ? 1 : 0);

  const actionsColWidth =
    actionsWidth || (actionMenu ? (renderExtraActions && !extraActionsInMenu ? "85px" : "70px") : compactActions ? "100px" : "150px");

  // Auto-open popup when autoViewId is provided (from URL query param)
  React.useEffect(() => {
    if (autoViewId && data && data.length > 0 && ViewComponent && !selectedRow) {
      // Find the row with matching ID in current data
      const targetRow = data.find(row => row._id === autoViewId);
      if (targetRow) {
        setSelectedRow(targetRow);
        // Clear the URL param after opening
        if (clearAutoViewId) clearAutoViewId();
      } else {
        // Row not in current page - create a minimal row object to open popup
        // The ViewComponent will fetch full data using the ID
        setSelectedRow({ _id: autoViewId });
        if (clearAutoViewId) clearAutoViewId();
      }
    }
  }, [autoViewId, data, ViewComponent, selectedRow, clearAutoViewId]);

  // Handle view/edit action - navigate or open modal
  const handleViewClick = (row, isEditMode = false) => {
    if (!isEditMode && viewurl) {
      navigate(`/admin${viewurl}/${row._id}`);
    } else {
      setSelectedRow({ ...row, _isEditMode: isEditMode });
    }
  };

  // Enter on a highlighted row (useListKeys, owner 2026-12-22): the row's View, as its Actions menu would
  const tableRef = useRef(null);
  const openRow = useRef(null);
  openRow.current = (index) => {
    const row = sortedData?.[index];
    if (!row || !viewOnlyCondition || (hideRowActionsCondition && hideRowActionsCondition(row))) return false;
    handleViewClick(row);
    return true;
  };
  useEffect(() => {
    const el = tableRef.current;
    if (!el) return undefined;
    const onOpen = (e) => {
      const index = Number(e.target.closest?.("[data-row-index]")?.getAttribute("data-row-index"));
      if (Number.isInteger(index) && openRow.current(index)) e.preventDefault();
    };
    el.addEventListener("list-open", onOpen);
    return () => el.removeEventListener("list-open", onOpen);
  }, []);

  // Sorting logic - works on current page data only
  const sortedData = React.useMemo(() => {
    if (!sortConfig.key) return data;

    const getNestedValue = (obj, keys) =>
      keys.reduce(
        (acc, key) => (acc && acc[key] !== undefined ? acc[key] : null),
        obj
      );

    return [...data].sort((a, b) => {
      let aValue = getNestedValue(a, sortConfig.key);
      let bValue = getNestedValue(b, sortConfig.key);

      // Handle null/undefined values - push them to the end
      if (aValue === null || aValue === undefined) {
        return sortConfig.direction === "asc" ? 1 : -1;
      }
      if (bValue === null || bValue === undefined) {
        return sortConfig.direction === "asc" ? -1 : 1;
      }

      // Handle Date objects
      if (aValue instanceof Date && bValue instanceof Date) {
        return sortConfig.direction === "asc"
          ? aValue - bValue
          : bValue - aValue;
      }

      // Handle alphanumeric patterns (e.g., "OR-123", "PO-456")
      if (typeof aValue === 'string' && typeof bValue === 'string') {
        // Match pattern: prefix (letters/symbols) + separator (optional) + number
        const alphanumericPattern = /^([A-Za-z-]+)[\s-]*(\d+)$/;
        const aMatch = aValue.match(alphanumericPattern);
        const bMatch = bValue.match(alphanumericPattern);

        if (aMatch && bMatch) {
          const aPrefix = aMatch[1];
          const bPrefix = bMatch[1];
          const aNumber = parseInt(aMatch[2], 10);
          const bNumber = parseInt(bMatch[2], 10);

          // If prefixes are the same, sort by number
          if (aPrefix === bPrefix) {
            return sortConfig.direction === "asc"
              ? aNumber - bNumber
              : bNumber - aNumber;
          }
          // If prefixes differ, sort by prefix first
          if (aPrefix < bPrefix) return sortConfig.direction === "asc" ? -1 : 1;
          if (aPrefix > bPrefix) return sortConfig.direction === "asc" ? 1 : -1;
        }
      }

      // Handle pure numeric values first (including numeric strings)
      const aNum = Number(aValue);
      const bNum = Number(bValue);
      const aIsNumber = !isNaN(aNum) && aValue.toString().trim() !== '' && typeof aValue !== 'boolean';
      const bIsNumber = !isNaN(bNum) && bValue.toString().trim() !== '' && typeof bValue !== 'boolean';

      if (aIsNumber && bIsNumber) {
        // Check if these are actually dates (contains dashes, slashes, or is very long)
        const aStr = String(aValue);
        const bStr = String(bValue);
        const isLikelyDate = (str) => str.includes('-') || str.includes('/') || str.includes('T') || str.length > 10;

        if (!isLikelyDate(aStr) && !isLikelyDate(bStr)) {
          return sortConfig.direction === "asc"
            ? aNum - bNum
            : bNum - aNum;
        }
      }

      // Handle date strings (ISO format or common date formats)
      if (typeof aValue === 'string' && typeof bValue === 'string') {
        const aDate = new Date(aValue);
        const bDate = new Date(bValue);

        // Check if values look like dates (contain month names, dashes, slashes, or T)
        const datePattern = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|may|june|july|august|september|october|november|december|\d{4})\b/i;
        const aLooksLikeDate = datePattern.test(aValue) || aValue.includes('-') || aValue.includes('/') || aValue.includes('T');
        const bLooksLikeDate = datePattern.test(bValue) || bValue.includes('-') || bValue.includes('/') || bValue.includes('T');

        // Only treat as dates if they parse correctly and look like dates
        const aIsDate = !isNaN(aDate) && aLooksLikeDate;
        const bIsDate = !isNaN(bDate) && bLooksLikeDate;

        if (aIsDate && bIsDate) {
          return sortConfig.direction === "asc"
            ? aDate - bDate
            : bDate - aDate;
        }
      }

      // Default string comparison (case-insensitive)
      const aStr = String(aValue).toLowerCase();
      const bStr = String(bValue).toLowerCase();

      if (aStr < bStr) return sortConfig.direction === "asc" ? -1 : 1;
      if (aStr > bStr) return sortConfig.direction === "asc" ? 1 : -1;
      return 0;
    });
  }, [data, sortConfig]);

  // Handle sorting
  const handleSort = (key) => {
    const value = Array.isArray(key) ? key : [key];
    const direction =
      sortConfig?.key?.join("") === value.join("") && sortConfig.direction === "asc"
        ? "desc"
        : "asc";
    setSortConfig({ key: value, direction });
    // Field paths ("poNumber", ["supplier", "name"]) go to the server too; the page is still sorted
    // locally above, which also covers list endpoints that ignore the sort param
    if (onSortChange && value.every((part) => typeof part === "string")) {
      onSortChange(value.join("."), direction);
    }
  };

  // Handle row selection
  const handleSelectRow = (id) => {
    setSelectedRows((prev) =>
      prev.includes(id) ? prev.filter((rowId) => rowId !== id) : [...prev, id]
    );
  };

  const handleSelectAllRows = (isChecked) => {
    setSelectedRows(isChecked ? data.map((row) => row._id) : []);
  };

  // Modules where drag-to-scroll is enabled
  const DRAG_SCROLL_MODULES = [
    'orderReceived', 'salesOrderBooking', 'artWork',
    'jobCardGenerate', 'jobSheetPreparation',
    'foils', 'emboss', 'dieDrawing',
    'OrderReceivedReport', 'SalesOrderBookingReport', 'ArtWorkReport', 'PendingQtyReport', 'auditLogs',
    'CancelledRecords',
  ];
  const isDragScrollEnabled = DRAG_SCROLL_MODULES.includes(moduleName);

  // Drag-to-scroll state
  const isDragging = useRef(false);
  const startX = useRef(0);
  const startY = useRef(0);
  const scrollLeftStart = useRef(0);
  const scrollTopStart = useRef(0);

  const handleMouseDown = (e) => {
    if (!isDragScrollEnabled) return;
    // Don't start drag on buttons, inputs, checkboxes, icons, or interactive elements
    const tag = e.target.tagName?.toLowerCase();
    const isInteractive = e.target.closest('button, a, input, select, textarea, [role="button"], .chakra-checkbox, svg, [data-no-drag]');
    if (isInteractive || tag === 'button' || tag === 'input' || tag === 'a' || tag === 'select') return;

    isDragging.current = true;
    startX.current = e.pageX;
    startY.current = e.pageY;
    scrollLeftStart.current = scrollContainerRef.current?.scrollLeft || 0;
    scrollTopStart.current = scrollContainerRef.current?.scrollTop || 0;
  };

  const handleMouseMove = (e) => {
    if (!isDragging.current) return;
    e.preventDefault();
    const dx = e.pageX - startX.current;
    const dy = e.pageY - startY.current;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollLeft = scrollLeftStart.current - dx;
      scrollContainerRef.current.scrollTop = scrollTopStart.current - dy;
    }
  };

  const handleMouseUp = () => {
    if (!isDragging.current) return;
    isDragging.current = false;
  };

  // Attach mousemove and mouseup to window so dragging works even outside the container
  useEffect(() => {
    if (!isDragScrollEnabled) return;
    const onMove = (e) => handleMouseMove(e);
    const onUp = () => handleMouseUp();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDragScrollEnabled]);

  return (
    <Box
      width="100%"
      height="100%"
      overflow="hidden"
    >
      {/* Scroll container — dynamic sleek scrollbar & drag-to-scroll */}
      <Box
        ref={scrollContainerRef}
        className="erp-scrollbar"
        overflowX="auto"
        overflowY="auto"
        width="100%"
        height="100%"
        whiteSpace="nowrap"
        cursor="default"
        onMouseDown={isDragScrollEnabled ? handleMouseDown : undefined}
      >
        <Table ref={tableRef} {...getStyles("table")} fontSize="11px" minW="100%">
          <Thead ref={theadRef} position="sticky" top="0" zIndex="4" bg="white">
            <Tr>
              {/* Checkbox Column */}
              {showCheckbox && (
                <Th
                  {...getStyles(["table", "th"])}
                  px={2}
                  width="40px"
                  textAlign="center"
                  borderLeftRadius="md"
                >
                  <Checkbox
                    size="sm"
                    isChecked={
                      data && data.length > 0 &&
                      data.every((r) => Array.isArray(selectedRows) && selectedRows.some((sr) => (sr._id || sr) === (r._id || r)))
                    }
                    isIndeterminate={
                      Array.isArray(selectedRows) && selectedRows.length > 0 &&
                      data && data.some((r) => selectedRows.some((sr) => (sr._id || sr) === (r._id || r))) &&
                      !data.every((r) => selectedRows.some((sr) => (sr._id || sr) === (r._id || r)))
                    }
                    onChange={(e) => {
                      if (!setSelectedRows) return;
                      if (e.target.checked) {
                        const newSelected = Array.isArray(selectedRows) ? [...selectedRows] : [];
                        (data || []).forEach((r) => {
                          if (!newSelected.some((sr) => (sr._id || sr) === (r._id || r))) {
                            newSelected.push(r);
                          }
                        });
                        setSelectedRows(newSelected);
                      } else {
                        const dataIds = new Set((data || []).map((r) => r._id || r));
                        setSelectedRows((Array.isArray(selectedRows) ? selectedRows : []).filter((sr) => !dataIds.has(sr._id || sr)));
                      }
                    }}
                  />
                </Th>
              )}

              {/* Expand Column or Empty Spacer */}
              {hasExpandOrEmpty && (
                <Th
                  {...getStyles(["table", "th"])}
                  px={2}
                  width={expandableRows ? "40px" : "50px"}
                  textAlign="center"
                  borderLeftRadius={!showCheckbox ? "md" : undefined}
                >
                  {expandableRows ? (
                    <Text fontSize="10px" color="gray.500" fontWeight="normal">
                      {/* expand */}
                    </Text>
                  ) : null}
                </Th>
              )}



              {/* SR / ID Column */}
              {showId && (
                <Th
                  className="action-col-left"
                  {...getStyles(["table", "th"])}
                  px={2}
                  width="60px"
                  textAlign="left"
                  fontWeight="600"
                  textTransform="capitalize"
                >
                  <Text fontSize="12px" fontWeight="600" textTransform="capitalize">
                    Sr. No.
                  </Text>
                </Th>
              )}

              {columns.map((column, index) => {
                const isColumnEmpty = () => {
                  if (!data || data.length === 0) return true;
                  // render-only column with a sortValue — use sortValue to determine emptiness
                  const checkKey = column.value ?? column.sortValue;
                  if (!checkKey) {
                    // Has a render function but no value/sortValue — treat as non-empty
                    return typeof column.render !== "function";
                  }
                  return data.every((row) => {
                    let value;
                    if (typeof checkKey === "function") {
                      value = checkKey(row);
                    } else if (Array.isArray(checkKey)) {
                      value = checkKey.reduce(
                        (acc, key) =>
                          acc && acc[key] !== undefined ? acc[key] : null,
                        row
                      );
                    } else {
                      value = row[checkKey];
                    }

                    return (
                      value === null ||
                      value === undefined ||
                      value === "" ||
                      (typeof value === "string" && value.trim() === "-") ||
                      (Array.isArray(value) && value.length === 0)
                    );
                  });
                };

                const isEmpty = isColumnEmpty();
                const sortKey = column.sortValue || column.value;
                const isFirstCol = index === 0 && !showCheckbox && !hasExpandOrEmpty && !showId;

                return (
                  <Th
                    key={index}
                    {...getStyles(["table", "th"])}
                    px={2}
                    borderLeftRadius={isFirstCol ? "md" : undefined}
                    cursor={(isEmpty || !sortKey) ? "default" : "pointer"}
                    onClick={() => !isEmpty && sortKey && handleSort(sortKey)}
                    textAlign="left"
                    width={column.width}
                    minW={column.minW || column.width}
                    fontWeight="600"
                    textTransform="capitalize"
                  >
                    <HStack justifyContent="flex-start" spacing={1}>
                      <Text
                        fontSize={column.fontSize || "12px"}
                        fontWeight="600"
                        textTransform="capitalize"
                      >
                        {formatColumnHeader(column.name)}
                      </Text>
                      {column.name !== "Image" &&
                        (() => {
                          if (isEmpty || !sortKey) return <FaSort color="#CBD5E0" />;

                          const currentSortKey = Array.isArray(sortConfig.key)
                            ? sortConfig.key.join("")
                            : sortConfig.key || "";
                          const columnKey = Array.isArray(sortKey)
                            ? sortKey.join("")
                            : sortKey;
                          const isActive = currentSortKey === columnKey;

                          if (isActive) {
                            return sortConfig.direction === "asc" ? (
                              <FaSortUp />
                            ) : (
                              <FaSortDown />
                            );
                          }
                          return <FaSort />;
                        })()}
                    </HStack>
                  </Th>
                );
              })}

              {actionsShow && (
                <Th
                  className="action-col"
                  {...getStyles(["table", "th"])}
                  px={2}
                  textAlign="left"
                  width={actionsColWidth}
                  minW={actionsColWidth}
                  position="sticky"
                  top="0"
                  right="0"
                  zIndex="3"
                  bg="white"
                  borderRightRadius="md"
                  whiteSpace="nowrap"
                  fontWeight="600"
                  textTransform="capitalize"
                >
                  <Text fontSize="12px" fontWeight="600" textTransform="capitalize">
                    Actions
                  </Text>
                </Th>
              )}
            </Tr>
          </Thead>

          <Tbody>
            {loading && !(sortedData && sortedData.length > 0) ? (
              Array.from({ length: Math.min(Math.max(limit, 3), 10) }, (_, rowIndex) => (
                <Tr key={`skeleton-${rowIndex}`} aria-hidden="true">
                  {Array.from({ length: totalColumnCount }, (_, cellIndex) => (
                    <Td key={cellIndex} py={2} {...getStyles(["table", "td"])}>
                      <Skeleton
                        h="10px"
                        w={cellIndex === 0 && hasExpandOrEmpty ? "0" : `${60 + ((rowIndex + cellIndex) % 4) * 10}%`}
                        borderRadius="sm"
                        startColor="gray.100"
                        endColor="gray.200"
                      />
                    </Td>
                  ))}
                </Tr>
              ))
            ) : error && !(sortedData && sortedData.length > 0) ? (
              <Tr>
                <Td colSpan={totalColumnCount} textAlign="center" {...getStyles(["table", "td"])} py={10}>
                  <VStack spacing={2}>
                    <Text fontSize="md" fontWeight="medium" color="red.600">
                      Couldn&apos;t load the list
                    </Text>
                    <Text fontSize="sm" color="gray.500" maxW="480px" whiteSpace="normal">
                      {error}
                    </Text>
                    {onRetry && (
                      <Button size="xs" colorScheme="blue" variant="outline" onClick={onRetry}>
                        Retry
                      </Button>
                    )}
                  </VStack>
                </Td>
              </Tr>
            ) : sortedData && sortedData.length > 0 ? (
              sortedData.map((row, index) => {
                const rowKey = getRowKey(row);
                const detailsKey = String(row?._id ?? index);
                const isDetailsOpen = !!renderRowDetails && openRows.has(detailsKey);
                const detailsName = (rowLabel && rowLabel(row)) || `row ${index + 1}`;
                const isExpanded = expandableRows && expandedRowIds.has(rowKey);
                const canExpand = expandableRows && typeof renderExpandedRow === "function" && (!isRowExpandable || isRowExpandable(row));
                const rowIsRevoked = (moduleName && String(moduleName).toLowerCase() === "cancelledrecords") ? false : checkIsRevoked(row);

                return (
                <React.Fragment key={rowKey || index}>
                <Tr
                  data-row-index={index}
                  bg={rowIsRevoked ? "#FFFDE7" : isDetailsOpen ? "gray.50" : undefined}
                  _hover={{ bg: rowIsRevoked ? "#FFFDE7" : undefined }}
                >
                  {/* Checkbox Column */}
                  {showCheckbox && (
                    <Td
                      {...getStyles(["table", "td"])}
                      px={2}
                      width="40px"
                      textAlign="center"
                      py={1}
                    >
                      <Checkbox
                        size="sm"
                        isChecked={Array.isArray(selectedRows) && selectedRows.some((sr) => (sr._id || sr) === (row._id || row))}
                        onChange={(e) => {
                          if (!setSelectedRows) return;
                          if (e.target.checked) {
                            setSelectedRows([...(Array.isArray(selectedRows) ? selectedRows : []), row]);
                          } else {
                            setSelectedRows((Array.isArray(selectedRows) ? selectedRows : []).filter((sr) => (sr._id || sr) !== (row._id || row)));
                          }
                        }}
                      />
                    </Td>
                  )}

                  {/* Expand toggle or empty spacer */}
                  {hasExpandOrEmpty && (
                    <Td
                      {...getStyles(["table", "td"])}
                      px={2}
                      width={expandableRows ? "40px" : "50px"}
                      textAlign="center"
                      py={1}
                    >
                      {renderRowDetails ? (
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label={`${isDetailsOpen ? "Hide" : "Show"} items of ${detailsName}`}
                          aria-expanded={isDetailsOpen}
                          icon={<FiChevronRight style={{ transform: isDetailsOpen ? "rotate(90deg)" : "none", transition: "transform 0.15s" }} />}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRow(detailsKey);
                          }}
                        />
                      ) : canExpand ? (
                        <IconButton
                          aria-label={isExpanded ? "Collapse row" : "Expand row"}
                          icon={isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          size="xs"
                          variant="ghost"
                          colorScheme="blue"
                          minW="24px"
                          h="24px"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRowExpand(rowKey);
                          }}
                        />
                      ) : null}
                    </Td>
                  )}

                  {/* SR / ID Column */}
                  {showId && (
                    <Td
                      py={1}
                      px={2}
                      className="action-col-left"
                      {...getStyles(["table", "td"])}
                      width="60px"
                      textAlign="left"
                    >
                      {(page - 1) * limit + index + 1}
                    </Td>
                  )}

                  {/* Render data columns */}
                  {columns.map((column, colIndex) => (
                    <Td
                      key={colIndex}
                      py={1}
                      px={2}
                      {...getStyles(["table", "td"])}
                      textAlign="left"
                      fontSize={column.fontSize || "11px"}
                      width={column.width}
                      minW={column.minW || column.width}
                    >
                      {renderCellContent(column, row, { formatText: formatCellText })}
                    </Td>
                  ))}

                  {/* Actions column */}
                  {actionsShow && (
                    <Td
                      py={1}
                      px={2}
                      className="action-col"
                      position="sticky"
                      right="0"
                      backgroundColor="white"
                      zIndex="3"
                      {...getStyles(["table", "td"])}
                      textAlign="left"
                      width={actionsColWidth}
                      minW={actionsColWidth}
                      whiteSpace="nowrap"
                    >
                      <ActionsRow
                        row={row}
                        updateurl={updateurl}
                        deleteMessage={deleteMessage}
                        deleteurl={deleteurl}
                        toggleDeletedRow={toggleDeletedRow}
                        updatePermission={updatePermission}
                        deletePermission={deletePermission}
                        viewPermission={viewOnlyCondition}
                        onView={(opts) => handleViewClick(row, opts?.isEditMode)}
                        moduleName={moduleName}
                        compact={compactActions}
                        disableEditCondition={disableEditCondition}
                        disableDeleteCondition={disableDeleteCondition}
                        hideEditCondition={hideEditCondition}
                        hideDeleteCondition={hideDeleteCondition}
                        hideStandardActions={!!(hideRowActionsCondition && hideRowActionsCondition(row))}
                        renderExtraActions={renderExtraActions}
                        extraActionsInMenu={extraActionsInMenu}
                        onEditClick={onEditClick}
                        onCancelClick={onCancelClick}
                        actionMenu={actionMenu}
                        removeAction={removeAction}
                      />
                    </Td>
                  )}
                </Tr>
                {isDetailsOpen && (
                  <Tr>
                    <Td colSpan={totalColumnCount} bg="gray.50" px={4} py={3} {...getStyles(["table", "td"])} whiteSpace="normal">
                      {renderRowDetails(row)}
                    </Td>
                  </Tr>
                )}
                {canExpand && isExpanded && (
                  expandableRowsDirect ? (
                    renderExpandedRow(row)
                  ) : (
                    <Tr bg="white" _hover={{ bg: "white" }}>
                      <Td
                        colSpan={totalColumnCount}
                        {...getStyles(["table", "td"])}
                        p={0}
                        borderTop="none"
                      >
                        {renderExpandedRow(row)}
                      </Td>
                    </Tr>
                  )
                )}
                </React.Fragment>
              );
              })
            ) : (
              <Tr>
                <Td
                  colSpan={totalColumnCount}
                  textAlign="center"
                  {...getStyles(["table", "td"])}
                  py={10}
                >
                  <Text fontSize="md" fontWeight="medium" color="gray.500">
                    No records found
                  </Text>
                </Td>
              </Tr>
            )}
          </Tbody>
        </Table>
      </Box>
      {/* View Modal */}
      <Modal
        isOpen={!!selectedRow}
        onClose={() => setSelectedRow(null)}
        size={ViewComponent ? { base: "full", sm: "2xl", md: "4xl", lg: "6xl" } : { base: "full", sm: "lg" }}
        scrollBehavior="inside"
      >
        <ModalOverlay />
        <ModalContent maxH={{ base: "100vh", sm: "90vh" }} my={{ base: 0, sm: 4 }}>
          <ModalHeader>{selectedRow?._isEditMode ? "Edit Details" : "View Details"}</ModalHeader>
          <ModalCloseButton />
          <ModalBody overflowY="auto" pb={6}>
            {selectedRow && ViewComponent ? (
              // The popup form may be code-split: its own spinner, never the page's
              <Suspense fallback={<PageLoader />}>
                <ViewComponent
                  id={selectedRow._id}
                  propId={selectedRow._id}
                  isReadOnly={!selectedRow._isEditMode}
                  initialEditReasons={selectedRow._editReasons}
                  onClose={(targetTab) => {
                    setSelectedRow(null);
                    if (targetTab && typeof targetTab === "string") {
                      navigate(".", { state: { activeTab: targetTab }, replace: true });
                    }
                  }}
                  onSaved={onDataChanged || undefined}
                />
              </Suspense>
            ) : (
              selectedRow &&
              columns.map((column, index) => (
                <Box key={index} mb={2}>
                  <Text fontWeight="bold">{column.name}:</Text>
                  <Text>{renderCellContent(column, selectedRow, { formatText: formatCellText })}</Text>
                </Box>
              ))
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
    </Box>
  );
};

// ... keep your imports

// const CustomTable = ({
//   columns,
//   data,
//   updateurl,
//   deleteurl,
//   toggleDeletedRow,
//   deleteMessage,
//   selectedRows,
//   setSelectedRows,
//   updatePermission,
//   deletePermission,
//   actionsShow = true,
//   fontSize = "14px", // default font size
//   textAlign = "center", // default text align
// }) => {
//   const { getStyles } = useTheme();
//   const [sortConfig, setSortConfig] = useState({ key: null, direction: "asc" });

//   const sortedData = React.useMemo(() => {
//     if (!sortConfig.key) return data;

//     const getNestedValue = (obj, keys) =>
//       keys.reduce(
//         (acc, key) => (acc && acc[key] !== undefined ? acc[key] : null),
//         obj
//       );

//     return [...data].sort((a, b) => {
//       const aValue = getNestedValue(a, sortConfig.key);
//       const bValue = getNestedValue(b, sortConfig.key);

//       if (aValue < bValue) return sortConfig.direction === "asc" ? -1 : 1;
//       if (aValue > bValue) return sortConfig.direction === "asc" ? 1 : -1;
//       return 0;
//     });
//   }, [data, sortConfig]);

//   const handleSort = (key) => {
//     const value = Array.isArray(key) ? key : [key];
//     setSortConfig((prev) => ({
//       key: value,
//       direction:
//         prev?.key?.join("") === value.join("") && prev.direction === "asc"
//           ? "desc"
//           : "asc",
//     }));
//   };

//   return (
//     <Box
//       maxW={"100%"}
//       maxH={"100%"}
//       overflowY="auto"
//       sx={{
//         "&::-webkit-scrollbar": { width: "3px", height: "3px" },
//         "&::-webkit-scrollbar-thumb": { background: "#3F4254" },
//         "&::-webkit-scrollbar-thumb:hover": { background: "#555" },
//         "&::-webkit-scrollbar-track": { background: "#f1f1f1" },
//       }}
//     >
//       <Table {...getStyles("table")} fontSize={fontSize} textAlign={textAlign}>
//         <Thead position="sticky" top="0" zIndex="2">
//           <Tr>
//             <Th {...getStyles(["table", "th"])} borderLeftRadius={"md"}>
//               {/* Optional select all checkbox */}
//             </Th>
//             <Th {...getStyles(["table", "th"])}>SR</Th>
//             {columns.map((column, index) => (
//               <Th
//                 key={index}
//                 {...getStyles(["table", "th"])}
//                 onClick={() => handleSort(column.value)}
//                 cursor="pointer"
//               >
//                 <HStack justifyContent={"center"}>
//                   <Text>{column.name}</Text>
//                   {sortConfig.key === column.value ? (
//                     sortConfig.direction === "asc" ? (
//                       <FaSortUp />
//                     ) : (
//                       <FaSortDown />
//                     )
//                   ) : (
//                     <FaSort />
//                   )}
//                 </HStack>
//               </Th>
//             ))}
//             {actionsShow && (
//               <Th
//                 {...getStyles(["table", "th"])}
//                 position="sticky"
//                 right="0"
//                 zIndex="1"
//                 borderRightRadius={"md"}
//               >
//                 Actions
//               </Th>
//             )}
//           </Tr>
//         </Thead>
//         <Tbody>
//           {sortedData?.map((row, index) => (
//             <Tr key={index}>
//               <Td {...getStyles(["table", "td"])}>{/* Optional checkbox */}</Td>
//               <Td {...getStyles(["table", "td"])}>{index + 1}</Td>
//               {columns.map((column, colIndex) => (
//                 <Td
//                   key={colIndex}
//                   {...getStyles(["table", "td"])}
//                   fontSize={fontSize}
//                   textAlign={textAlign}
//                 >
//                   {renderCellContent(column, row)}
//                 </Td>
//               ))}
//               {actionsShow && (
//                 <Td
//                   {...getStyles(["table", "td"])}
//                   position="sticky"
//                   right="0"
//                   backgroundColor="white"
//                   zIndex="1"
//                 >
//                   <ActionsRow
//                     row={row}
//                     updateurl={updateurl}
//                     deleteMessage={deleteMessage}
//                     deleteurl={deleteurl}
//                     toggleDeletedRow={toggleDeletedRow}
//                     updatePermission={updatePermission}
//                     deletePermission={deletePermission}
//                   />
//                 </Td>
//               )}
//             </Tr>
//           ))}
//         </Tbody>
//       </Table>
//     </Box>
//   );
// };

const ActionsRow = ({
  row,
  updateurl,
  deleteMessage,
  deleteurl,
  toggleDeletedRow,
  updatePermission,
  deletePermission,
  viewPermission,
  onView,
  compact,
  disableEditCondition,
  disableDeleteCondition,
  hideEditCondition,
  hideDeleteCondition,
  hideStandardActions = false,
  renderExtraActions,
  extraActionsInMenu = false,
  moduleName,
  onEditClick,
  onCancelClick,
  actionMenu = true,
  removeAction = null,
}) => {
  const { updateBreadCumb } = useBreadCumb();
  const navigate = useNavigate();
  const { callApi } = useApiCall();
  const { showSuccess } = useCustomToast();
  const [reason, setReason] = useState("");
  const { isOpen, onClose, onToggle } = useDisclosure();
  const menuRef = useRef(null);
  const menuButtonRef = useRef(null);
  // The menu closes by itself only while it has the keyboard, which it does not always get (the row drawn again as it
  // opens): Escape and a click elsewhere close it all the same
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    const onDown = (e) => { if (!menuRef.current?.contains(e.target) && !menuButtonRef.current?.contains(e.target)) onClose(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [isOpen, onClose]);
  const cancelTriggerRef = useRef();
  const deleteTriggerRef = useRef();


  // Owner 2026-11-21: cancelling follows the page's delete right (as the server checks it), never a role's name

  // Remove = cancel (TEAM: PUT status 3 with a reason, admins only) or delete (inventory / manufacturing
  // documents: DELETE with a reason, by the delete permission). Hidden for rows whose standard actions are hidden
  const removeMode = removeAction || (/\/(inventory|manufacturing)\//.test(String(deleteurl || "")) ? "delete" : "cancel");
  const canDelete = !hideStandardActions && removeMode === "delete" && Boolean(deleteurl) && Boolean(deletePermission);
  const canCancel = !hideStandardActions && removeMode === "cancel" && Boolean(deleteurl) && deletePermission;

  const deleteRow = async (reasonArg) => {
    const finalReason = reasonArg || reason;
    const response = await callApi({
      url: `${deleteurl}/${row._id}?reason=${encodeURIComponent(finalReason)}`,
      method: "DELETE",
    });

    if (response && response.status) {
      clearDropdownCache();
      // Use the row we're deleting, not response.data.data (backend may not return it)
      toggleDeletedRow(row);
    }
  };

  // Records that are never deleted, only deactivated (the server keeps them): the row action reads Deactivate
  const deactivateNoun = DEACTIVATE_NOUNS[moduleName];
  const isUserModule = Boolean(deactivateNoun);

  const cancelRow = async (reasonArg) => {
    const finalReason = reasonArg || reason;
    const response = await callApi({
      url: `${deleteurl}/${row._id}`,
      method: "PUT",
      body: JSON.stringify({ status: 3, editReasons: finalReason, cancelReason: finalReason }),
      // The server's own words for a deactivation can read "deleted": the page says what happened
      showSuccessToast: !deactivateNoun,
    });

    if (response && response.status) {
      if (deactivateNoun) showSuccess("Success", `${deactivateNoun} deactivated`);
      clearDropdownCache();
      toggleDeletedRow(row);
    }
  };

  const editBlocked = disableEditCondition ? disableEditCondition(row) : false;
  const renderButtons = () => (
    <HStack align="center" justifyContent={actionMenu ? "center" : "left"} spacing={compact ? 1 : 2} w="100%">
      {viewPermission && !hideStandardActions && (
        <Tooltip label="View" closeOnClick={true} shouldWrapChildren isFocusable={false} closeOnPointerDown={true}>
          <CustomIconButton
            designType={3}
            icon={<ViewIcon color="#275B9B" />}
            onClick={(e) => {
              e.currentTarget.blur();
              if (actionMenu) onClose();
              if (onView) onView();
            }}
            aria-label="View"
            size={compact ? "xs" : "sm"}
          />
        </Tooltip>
      )}
      {updatePermission && !hideStandardActions && (
        // A page's disableEditCondition may give the reason it is greyed (a text): its hover says why
        <Tooltip label={typeof editBlocked === "string" && editBlocked ? editBlocked : "Edit"} closeOnClick={true} shouldWrapChildren isFocusable={false} closeOnPointerDown={true}>
          <CustomIconButton
            designType={1}
            icon={<BiSolidPencil color="#1BC5BD" />}
            onClick={() => {
              if (actionMenu) onClose();
              const doProceed = () => {
                if (updateurl) {
                  updateBreadCumb(row.name);
                  navigate(`/admin${updateurl}/${row._id}`, { state: { editReasons: row._editReasons } });
                } else if (onView) {
                  onView({ isEditMode: true });
                }
              };

              if (onEditClick) {
                onEditClick(row, doProceed);
              } else {
                doProceed();
              }
            }}
            border={0}
            aria-label="Edit"
            isDisabled={
              updateurl?.split("/").includes("reviews") ||
              Boolean(editBlocked)
            }
            display={
              row.status === 2 || (hideEditCondition && hideEditCondition(row))
                ? "none"
                : "flex"
            }
            size={compact ? "xs" : "sm"}
          />
        </Tooltip>
      )}
      {canDelete && (
        <Tooltip label="Delete" closeOnClick={true} shouldWrapChildren isFocusable={false} closeOnPointerDown={true}>
          <CustomIconButton
            designType={3}
            aria-label="Delete"
            icon={<BiSolidTrash color="#275B9B" />}
            display={
              row.status === 2 || (hideDeleteCondition && hideDeleteCondition(row))
                ? "none"
                : "flex"
            }
            isDisabled={
              disableDeleteCondition
                ? disableDeleteCondition(row)
                : disableEditCondition && disableEditCondition(row)
            }
            onClick={(e) => {
              e.stopPropagation();
              if (actionMenu) onClose();
              setTimeout(() => {
                if (deleteTriggerRef.current) {
                  deleteTriggerRef.current.click();
                }
              }, 50);
            }}
            size={compact ? "xs" : "sm"}
          />
        </Tooltip>
      )}
      {canCancel && (
        <Tooltip
          label={
            disableDeleteCondition && disableDeleteCondition(row)
              ? "Cannot cancel"
              : row.artWorkStatus?.toLowerCase() === "approved"
                ? "Revert to Approval Pending"
                : isUserModule ? "Deactivate" : "Cancel"
          }
          closeOnClick={true}
          shouldWrapChildren
          isFocusable={false}
          closeOnPointerDown={true}
        >
          <CustomIconButton
            designType={3}
            icon={
              <MdCancel
                color={
                  disableDeleteCondition && disableDeleteCondition(row)
                    ? "#A0AEC0"
                    : "#E53E3E"
                }
                fontSize="18px"
              />
            }
            display={
              row.status === 3 || (hideDeleteCondition && hideDeleteCondition(row))
                ? "none"
                : "flex"
            }
            isDisabled={disableDeleteCondition ? disableDeleteCondition(row) : false}
            onClick={(e) => {
              if (disableDeleteCondition && disableDeleteCondition(row)) return;
              e.stopPropagation();
              if (actionMenu) onClose();
              if (onCancelClick) {
                const handled = onCancelClick(row);
                if (handled !== false) return;
              }
              setTimeout(() => {
                if (cancelTriggerRef.current) {
                  cancelTriggerRef.current.click();
                }
              }, 50);
            }}
            size={compact ? "xs" : "sm"}
          />
        </Tooltip>
      )}
      {!actionMenu && renderExtraActions && renderExtraActions(row)}
    </HStack>
  );

  const renderCancelDialog = () => (
    canCancel && (
      <CustomAlertDialog
        button={<span ref={cancelTriggerRef} style={{ display: "none" }} />}
        title={isUserModule ? `Deactivate This ${deactivateNoun}` : "Cancel This Record"}
        description={isUserModule ? deleteMessage : "Are you sure you want to cancel this record?"}
        setReason={setReason}
        confirmFunction={(r) => {
          cancelRow(r);
        }}
        confirmButton={isUserModule ? "Deactivate" : "Submit"}
        cancelButton={"Close"}
        moduleName={moduleName}
        confirmColorScheme={"blue"}
      />
    )
  );

  const renderDeleteDialog = () => (
    canDelete && (
      <CustomAlertDialog
        button={<span ref={deleteTriggerRef} style={{ display: "none" }} />}
        title={"Delete This Row"}
        description={deleteMessage}
        setReason={setReason}
        confirmFunction={(r) => {
          deleteRow(r);
        }}
        confirmButton={"Delete"}
        cancelButton={"Cancel"}
        moduleName={moduleName}
      />
    )
  );

  if (!actionMenu) {
    return (
      <>
        {renderButtons()}
        {renderCancelDialog()}
        {renderDeleteDialog()}
      </>
    );
  }

  // The row's extra actions (rendered once); inside the ⋮ menu they keep it open on rows whose standard actions are hidden
  const extras = renderExtraActions ? renderExtraActions(row) : null;
  // The standard buttons this row shows: none (a page with View / Edit / Delete off) leaves no empty box in the menu
  const hasStandard = !hideStandardActions && !!(viewPermission || updatePermission || canDelete || canCancel);
  const showMenu = hasStandard || (extraActionsInMenu && !!extras);

  return (
    <HStack spacing={1.5} align="center" justifyContent="flex-start" flexWrap="nowrap" whiteSpace="nowrap" onClick={(e) => e.stopPropagation()}>
      {/* Rows whose standard actions are hidden keep only their extra actions */}
      {showMenu && (
        <Popover
          isOpen={isOpen}
          onClose={onClose}
          placement="left"
          isLazy
          // An action's own dialog lives in the menu: it stays when the menu closes behind it
          lazyBehavior="keepMounted"
          closeOnBlur={true}
        >
          <PopoverTrigger>
            <Box display="inline-block" ref={menuButtonRef}>
              <Tooltip label="Actions" placement="top" hasArrow>
                <IconButton
                  icon={<BiDotsVerticalRounded fontSize="18px" color="#275B9B" />}
                  size="xs"
                  variant="outline"
                  borderColor="#CBD5E0"
                  bg="white"
                  _hover={{ bg: "#EBF8FF", borderColor: "#275B9B" }}
                  aria-label="Actions"
                  onClick={onToggle}
                />
              </Tooltip>
            </Box>
          </PopoverTrigger>
          <Portal>
            <PopoverContent
              ref={menuRef}
              width="max-content"
              minW="auto"
              maxW="none"
              boxShadow="0 4px 12px rgba(0, 0, 0, 0.15)"
              borderRadius="md"
              borderColor="#E2E8F0"
              bg="white"
              _focus={{ boxShadow: "0 4px 12px rgba(0, 0, 0, 0.15)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <PopoverArrow bg="white" />
              <PopoverBody p={1.5} bg="white" borderRadius="md">
                {/* Its buttons keep their width: a worded one (Raise request) is never squeezed and cut */}
                <HStack spacing={1.5} sx={{ "& > *": { flexShrink: 0, width: "auto !important" } }}>
                  {hasStandard && renderButtons()}
                  {extraActionsInMenu && extras}
                </HStack>
              </PopoverBody>
            </PopoverContent>
          </Portal>
        </Popover>
      )}
      {!extraActionsInMenu && (
        <Box display="inline-flex" alignItems="center" justifyContent="center" minW="16px" minH="16px">
          {extras}
        </Box>
      )}

      {renderCancelDialog()}
      {renderDeleteDialog()}
    </HStack>
  );
};

// const TruncatedText = ({ text, maxWidth = "300px" }) => {
//   const textRef = useRef(null);
//   const [isTruncated, setIsTruncated] = useState(false);

//   useEffect(() => {
//     if (textRef.current) {
//       setIsTruncated(textRef.current.scrollWidth > textRef.current.clientWidth);
//     }
//   }, [text]);

//   return (
//     <Tooltip label={text} isDisabled={!isTruncated} placement="top" hasArrow>
//       <Text ref={textRef} isTruncated maxW={maxWidth}>
//         {text}
//       </Text>
//     </Tooltip>
//   );
// };

export const TruncatedText = ({ text, maxWidth = "200px", maxWords, multiLine }) => {
  const textRef = useRef(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    if (textRef.current) {
      setIsTruncated(
        textRef.current.scrollWidth > textRef.current.clientWidth ||
        (maxWords && text.split(" ").length > maxWords)
      );
    }
  }, [text, maxWords]);

  const words = text.split(" ");
  const displayValue = maxWords
    ? words.slice(0, maxWords).join(multiLine ? "\n" : " ") + (words.length > maxWords ? "..." : "")
    : text;

  const isEmailOrUrl = (str) => {
    if (typeof str !== "string") return false;
    const lower = str.toLowerCase();
    return lower.includes("@") || lower.startsWith("http://") || lower.startsWith("https://");
  };

  return (
    <Tooltip label={text} isDisabled={!isTruncated} placement="top" hasArrow>
      <Text
        ref={textRef}
        maxW={maxWidth}
        whiteSpace={multiLine ? "pre-line" : "nowrap"}
        overflow="hidden"
        textOverflow="ellipsis"
        fontSize="inherit"
        lineHeight="1.2"
        sx={isEmailOrUrl(displayValue) ? {} : { "&::first-letter": { textTransform: "uppercase" } }}
      >
        {displayValue}
      </Text>
    </Tooltip>
  );
};
// formatText (TEAM, default on): status values capitalised, names as "First Letter Capital". Inventory /
// manufacturing lists turn it off: their names carry codes and sizes typed on purpose ("JK Paper", "ITC PCB")
const renderCellContent = (column, row, { formatText = true } = {}) => {
  const isStatusCol = formatText && (
    (column.name && column.name.toLowerCase().includes("status")) ||
    (typeof column.value === "string" && column.value.toLowerCase().includes("status")));

  const isNameCol = formatText && !isStatusCol && (
    (typeof column.name === "string" && (
      /name$/i.test(column.name.trim()) ||
      /\bname\b/i.test(column.name.trim()) ||
      /^(department|designation)$/i.test(column.name.trim())
    )) ||
    (Array.isArray(column.value) && typeof column.value[1] === "string" && (
      /name$/i.test(column.value[1].trim()) ||
      /\bname\b/i.test(column.value[1].trim())
    )) ||
    (typeof column.value === "string" && (
      /name$/i.test(column.value.trim()) ||
      /\bname\b/i.test(column.value.trim())
    ))
  ) && !/^(file|sheet|collection|tag|icon|color|image|folder)name/i.test(column.name || "");

  if (typeof column.render === "function") {
    const val = column.render(row);
    if (val === null || val === undefined || val === "") return "-";
    if (typeof val === "string" && (val.trim() === "" || val.trim() === "-")) return "-";
    return val;
  }
  if (typeof column.value === "function") {
    const val = column.value(row);
    if (val === null || val === undefined || val === "") return "-";
    if (typeof val === "string" && (val.trim() === "" || val.trim() === "-")) return "-";
    return val;
  }

  if (column.name === "Image") {
    return (
      <Box height={"40px"} width={"40px"}>
        <Image
          src={
            row[column.value] != undefined
              ? `${photoUrl}/${row[column.value]}`
              : `${photoUrl}/${row.attributes[0]?.media?.[row.attributes[0]?.thumbnail ?? 0]
              }`
          }
          w={"100%"}
          h={"100%"}
          borderRadius={"0px"}
          fallbackSrc={miniLogo}
        />
      </Box>
    );
  } else if (
    column.name === "Price" ||
    column.name === "Total" ||
    column.name === "Current Price" ||
    column.name === "Total Amount" ||
    column.name === "Campaign Budget" ||
    column.name === "Cost Per No" ||
    column.name === "Discount Amount" ||
    column.name === "Discount Value" ||
    column.name === "Max Discount Value"
  ) {
    const val = row[column.value];
    return (
      <Text textAlign={"right"}>
        {val !== undefined && val !== null && val !== "" ? `${val}` : "-"}
      </Text>
    );
  } else if (
    column.name === "Product Count" ||
    column.name === "Order Status" ||
    column.name === "Quantity"
  ) {
    const val = row[column.value];
    return (
      <Text textAlign={"left"}>
        {val !== undefined && val !== null && val !== "" ? `${val}` : "-"}
      </Text>
    );
  } else if (column.name === "Status") {
    return (
      <HStack justifyContent={"left"} ml="-8px">
        <Tag
          fontSize="12px"
          color={
            row[column.value] === 0
              ? "#275B9B"
              : row[column.value] === 1
                ? "#1BC5BD"
                : "red"
          }
          background={"transparent"}
        >
          {row[column.value] === 0
            ? "Inactive"
            : row[column.value] === 1
              ? "Active"
              : "Deleted"}
        </Tag>
      </HStack>
    );
  } else if (
    column.name === "Created At" ||
    column.name === "Updated At" ||
    column.name === "Date" ||
    column.name === "Delivery Date" ||
    column.name === "PO Date" ||
    column.name === "P.O. Date" ||
    column.name === "Approved Date"
  ) {
    const val = row[column.value];
    return (
      <Text textAlign={"left"}>
        {val ? formatToDDMMMYYYY(new Date(val)) : "-"}
      </Text>
    );
  } else if (column.name === "Time") {
    const val = row[column.value];
    return val ? formatTo24HourTime(new Date(val)) : "-";
  } else if (column.name === "Rating") {
    return (
      <HStack spacing={1}>
        {Array.from({ length: 5 }, (_, index) => (
          <Icon
            key={index}
            as={FaStar}
            color={index < row[column.value] ? "yellow.400" : "gray.300"}
            boxSize={5}
          />
        ))}
      </HStack>
    );
  } else if (typeof column.value === "object") {
    const data = row?.[column.value[0]];
    const displayTextRaw = Array.isArray(data)
      ? data.length > 0
        ? data
          .map((item) => {
            const v = item?.[column.value[1]];
            if (v === null || v === undefined || v === "") return "";
            const s = v.toString().trim();
            if (s === "" || s.toLowerCase() === "no" || s.toLowerCase() === "notselected" || s.toLowerCase() === "not selected" || s === "-") return "";
            if (isStatusCol) return capitalizeStatus(s);
            if (isNameCol) return formatName(s);
            return s;
          })
          .filter(Boolean)
          .join(", ")
        : "-"
      : (() => {
          const v = data?.[column.value[1]];
          if (v === null || v === undefined || v === "") return "-";
          const s = v.toString().trim();
          if (s === "" || s.toLowerCase() === "no" || s.toLowerCase() === "notselected" || s.toLowerCase() === "not selected" || s === "-") return "-";
          if (isStatusCol) return capitalizeStatus(s);
          if (isNameCol) return formatName(s);
          return s;
        })();

    const displayText = !displayTextRaw || displayTextRaw.trim() === "" ? "-" : displayTextRaw;

    return !column.disableViewMode ? (
      <HStack w="100%" justifyContent="space-between" spacing={5}>
        <TruncatedText text={displayText} maxWords={column.maxWords} multiLine={column.multiLine} />
      </HStack>
    ) : (
      <TruncatedText text={displayText} maxWords={column.maxWords} multiLine={column.multiLine} />
    );
  } else {
    const rawVal = row[column.value];
    const normalizeVal = (v) => {
      if (v === null || v === undefined) return "-";
      const s = v.toString();
      const lowS = s.toLowerCase().trim();
      if (lowS === "no" || lowS === "notselected" || lowS === "not selected" || lowS === "" || lowS === "-") return "-";
      if (isStatusCol) return capitalizeStatus(s);
      if (isNameCol) return formatName(s);
      return s;
    };
    const finalVal = normalizeVal(rawVal);
    return finalVal !== "-" ? (
      <TruncatedText text={finalVal} maxWords={column.maxWords} multiLine={column.multiLine} />
    ) : (
      "-"
    );
  }
};

export default CustomTable;
