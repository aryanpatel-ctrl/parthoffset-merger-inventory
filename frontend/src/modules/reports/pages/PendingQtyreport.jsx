import { useEffect, useState, useRef, useMemo } from "react";
import { Helmet } from "react-helmet";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { useTheme } from "../../../Admin/context/ThemeContext";
import { wrapColumnsForReport } from "../reportHelpers";
import apiClient from "../../../api/client";
import { pendingQtyReportService, userService } from "../../../api/services";
import { normalizeId } from "../../../utils/dataUtils";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import {
    AlertDialog,
    AlertDialogBody,
    AlertDialogContent,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogOverlay,
    Box,
    Button,
    FormControl,
    FormErrorMessage,
    Heading,
    HStack,
    Text,
    VStack,
    Flex,
    Tr,
    Td,
    UnorderedList,
    ListItem,
    InputGroup,
    InputRightElement,
    useDisclosure,
    Radio,
    RadioGroup,
    Stack,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

// pending quantity report

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Helper: Format pending/exceed quantity to match UI mock:
// - pendingQuantity > 0  => "X pending" (red)
// - pendingQuantity < 0  => "−X exceeded" (green)  (note: typographic minus)
const formatPendingExceedQty = (pendingQuantity) => {
    const pending = Number(pendingQuantity || 0);
    if (pending > 0) return { display: `-${pending}`, color: "red.500" };
    if (pending < 0) return { display: `+${Math.abs(pending)}`, color: "green.600" };
    return { display: "0", color: "gray.600" }; // Exact
};

const SET_ZERO_REASON_OPTIONS = [
    { label: "Over Quantity Printed Mistake", value: "Over Quantity Printed Mistake" },
    { label: "Production Adjustment", value: "Production Adjustment" },
    { label: "Material / Operational Loss", value: "Material / Operational Loss" },
    { label: "System Migration", value: "System Migration" },
    { label: "Testing", value: "Testing" },
    { label: "Other", value: "Other" },
];

export default function PendingQtyreport() {
    // ✅ All hooks MUST be at the top, before any conditional returns (React Rules of Hooks)
    const { permission, isSuperAdmin } = useUser();
    const toast = useToast();
    const { getStyles } = useTheme();
    const { isOpen: isCloseModalOpen, onOpen: onCloseModalOpen, onClose: onCloseModalClose } = useDisclosure();
    const [pendingCloseRow, setPendingCloseRow] = useState(null);
    const [closingPending, setClosingPending] = useState(false);
    const [closeReason, setCloseReason] = useState("");        // single radio
    const [closeReasonUser, setCloseReasonUser] = useState(""); // user dropdown
    const [closeReasonUserName, setCloseReasonUserName] = useState(""); // user name
    const [otherCloseReason, setOtherCloseReason] = useState("");
    const [users, setUsers] = useState([]);
    const [reasonError, setReasonError] = useState("");

    const [selectedRows, setSelectedRows] = useState([]);
    const [reload, setReload] = useState(0);
    const [query, setQuery] = useState("");
    const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");
    const [selectedCategory, setSelectedCategory] = useState("");
    const [selectedPaperType, setSelectedPaperType] = useState("");
    const [appliedCategory, setAppliedCategory] = useState("");
    const [appliedPaperType, setAppliedPaperType] = useState("");
    const [appliedFromDate, setAppliedFromDate] = useState("");
    const [appliedToDate, setAppliedToDate] = useState("");
    const [showClosedHistory, setShowClosedHistory] = useState(false);
    const [categories, setCategories] = useState([]);
    const [paperTypes, setPaperTypes] = useState([]);
    const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("all");
    const fromDateRef = useRef(null);
    const toDateRef = useRef(null);
    const today = getToday();

    useEffect(() => {
        const MASTERS_TTL_MS = 60 * 60 * 1000;
        const LS_KEYS = {
            CATEGORY: "pendingqty_masters_categories_v1",
            PAPER_TYPE: "pendingqty_masters_papertypes_v1",
            USER: "pendingqty_masters_users_v1",
        };
        const readCache = (key) => {
            try {
                const raw = localStorage.getItem(key);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (!parsed || !parsed.savedAt || !parsed.data) return null;
                if (Date.now() - parsed.savedAt > MASTERS_TTL_MS) return null;
                return parsed.data;
            } catch (e) { return null; }
        };
        const writeCache = (key, data) => {
            try { localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data })); } catch (e) {}
        };

        const processCategories = (catData) => {
            const unique = [];
            const seen = new Set();
            (Array.isArray(catData) ? catData : []).forEach((cat) => {
                const name = String(cat?.name || "").replace(/\s+/g, " ").trim();
                const key = name.toLowerCase();
                const id = normalizeId(cat?._id);
                if (!key || !id) return;
                if (!seen.has(key)) {
                    seen.add(key);
                    unique.push({ _id: id, name, allIds: [id], allowedPaperTypes: cat.allowedPaperTypes || [] });
                    return;
                }
                const existing = unique.find((c) => c.name.toLowerCase() === key);
                if (existing) {
                    if (!existing.allIds.includes(id)) existing.allIds.push(id);
                    if (cat.allowedPaperTypes) {
                        existing.allowedPaperTypes = [...(existing.allowedPaperTypes || []), ...cat.allowedPaperTypes];
                    }
                }
            });
            return unique.sort((a, b) => a.name.localeCompare(b.name));
        };
        const processPaperTypes = (ptData) => {
            const unique = [];
            const seen = new Set();
            (Array.isArray(ptData) ? ptData : []).forEach((pt) => {
                const name = String(pt?.name || "").replace(/\s+/g, " ").trim();
                const key = name.toLowerCase();
                const id = normalizeId(pt?._id);
                if (!key || !id) return;
                if (!seen.has(key)) {
                    seen.add(key);
                    unique.push({ _id: id, name, allIds: [id] });
                    return;
                }
                const existing = unique.find((p) => p.name.toLowerCase() === key);
                if (existing && !existing.allIds.includes(id)) existing.allIds.push(id);
            });
            return unique.sort((a, b) => a.name.localeCompare(b.name));
        };

        const cachedCats = readCache(LS_KEYS.CATEGORY);
        const cachedPts = readCache(LS_KEYS.PAPER_TYPE);
        const cachedUsers = readCache(LS_KEYS.USER);
        if (cachedCats) setCategories(cachedCats);
        if (cachedPts) setPaperTypes(cachedPts);
        if (cachedUsers) setUsers(cachedUsers);

        const needsCat = !cachedCats;
        const needsPt = !cachedPts;
        const needsUser = !cachedUsers;
        if (!needsCat && !needsPt && !needsUser) return;

        const loadMasters = async () => {
            try {
                const promises = [];
                if (needsCat || needsPt) {
                    promises.push(
                        needsCat ? apiClient.get("/category?limit=500&status=1") : Promise.resolve(null),
                        needsPt ? apiClient.get("/paper-type?limit=1000&status=1") : Promise.resolve(null),
                    );
                    const [catRes, ptRes] = await Promise.all(promises);
                    if (needsCat && catRes?.status) {
                        const catData = catRes?.data?.data?.data || catRes?.data?.data || catRes?.data || [];
                        const processed = processCategories(catData);
                        setCategories(processed);
                        writeCache(LS_KEYS.CATEGORY, processed);
                    }
                    if (needsPt && ptRes?.status) {
                        const ptData = ptRes?.data?.data?.data || ptRes?.data?.data || ptRes?.data || [];
                        const processed = processPaperTypes(ptData);
                        setPaperTypes(processed);
                        writeCache(LS_KEYS.PAPER_TYPE, processed);
                    }
                }
                if (needsUser) {
                    const userRes = await apiClient.get("/user?limit=500&status=1");
                    if (userRes?.status) {
                        const userData = userRes?.data?.data?.data || userRes?.data?.data || userRes?.data || [];
                        const final = Array.isArray(userData) ? userData : [];
                        setUsers(final);
                        writeCache(LS_KEYS.USER, final);
                    }
                }
            } catch (error) {
                console.error("Error loading category/paper type filters:", error);
            }
        };
        loadMasters();
    }, []);

    const buildCategoryPaperParams = (categoryId, paperTypeId) => {
        const params = new URLSearchParams();
        if (categoryId) {
            const cat = categories.find((c) => normalizeId(c._id) === normalizeId(categoryId));
            const ids = cat?.allIds?.length ? cat.allIds : [categoryId];
            params.set("categoryIds", ids.join(","));
            if (cat?.name) params.set("categoryName", cat.name);
        }
        if (paperTypeId) {
            const pt = paperTypes.find((p) => normalizeId(p._id) === normalizeId(paperTypeId));
            const ids = pt?.allIds?.length ? pt.allIds : [paperTypeId];
            params.set("paperTypeIds", ids.join(","));
            if (pt?.name) params.set("paperTypeName", pt.name);
        }
        if (showClosedHistory) {
            params.set("showClosedHistory", "true");
        }
        if (appliedFromDate) {
            params.set("fromDate", appliedFromDate);
        }
        if (appliedToDate) {
            params.set("toDate", appliedToDate);
        }
        return params;
    };

    const reportListUrl = useMemo(() => {
        const params = buildCategoryPaperParams(appliedCategory, appliedPaperType);
        const qs = params.toString();
        return `${serverUrl}/report-pending-qty/pending-qty${qs ? `?${qs}` : ""}`;
    }, [appliedCategory, appliedPaperType, appliedFromDate, appliedToDate, categories, paperTypes, showClosedHistory]);

    // ✅ Re-apply filters on mount if they exist in sessionStorage
    useEffect(() => {
        if (fromDate || toDate || query) {
            handleSearch();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const validateDateRange = () => {
        const newErrors = {};

        if (fromDate && !toDate) {
            newErrors.toDate = "To Date is required.";
        }
        if (toDate && !fromDate) {
            newErrors.fromDate = "From Date is required.";
        }

        if (fromDate > today) newErrors.fromDate = "Future dates are not allowed.";
        if (toDate > today) newErrors.toDate = "Future dates are not allowed.";

        if (fromDate && toDate && fromDate > toDate) {
            newErrors.toDate = "To Date cannot be earlier than From Date.";
        }

        if (Object.keys(newErrors).length > 0) {
            setErrors(newErrors);
            return false;
        }
        setErrors({});
        return true;
    };

    const handleSearch = () => {
        if (!validateDateRange()) {
            return;
        }

        const newFilters = [];
        setAppliedCategory(selectedCategory);
        setAppliedPaperType(selectedPaperType);
        setAppliedFromDate(fromDate);
        setAppliedToDate(toDate);
        setFilters(newFilters);
        setReload((prev) => prev + 1);
    };

    const handleClearFilters = () => {
        setFromDate("");
        setToDate("");
        setSelectedCategory("");
        setSelectedPaperType("");
        setAppliedCategory("");
        setAppliedPaperType("");
        setAppliedFromDate("");
        setAppliedToDate("");
        setQuery("");
        setFilters([]);
        setErrors({});
        setReload((prev) => prev + 1);
    };

    const openClosePendingModal = (row) => {
        setPendingCloseRow(row);
        setCloseReason("");
        setCloseReasonUser("");
        setCloseReasonUserName("");
        setOtherCloseReason("");
        setReasonError("");
        onCloseModalOpen();
    };

    const handleConfirmClosePending = async () => {
        // ✅ Frontend validation
        if (!closeReason) {
            setReasonError("Please select a reason.");
            return;
        }
        if (closeReason === "Over Quantity Printed Mistake" && !closeReasonUser) {
            setReasonError("Please select a user.");
            return;
        }
        if (closeReason === "Other" && !otherCloseReason.trim()) {
            setReasonError("Please enter a reason.");
            return;
        }
        setReasonError("");

        // Build display reason
        let displayReason = closeReason;
        if (closeReason === "Over Quantity Printed Mistake") {
            displayReason = `Over Quantity Printed Mistake by ${closeReasonUserName}`;
        } else if (closeReason === "Other") {
            displayReason = otherCloseReason.trim();
        }

        if (!pendingCloseRow?.jobSheetId) {
            toast({ title: "Cannot update", description: "No job sheet linked.", status: "error", duration: 4000, isClosable: true });
            return;
        }

        setClosingPending(true);
        try {
            const artWorkNo = pendingCloseRow.artworkInfo?.artWorkNumber || pendingCloseRow.artWorkNo || "";
            const response = await pendingQtyReportService.setPendingZero({
                jobSheetId: pendingCloseRow.jobSheetId,
                sobNo: pendingCloseRow.sobNo,
                artWorkNo: artWorkNo === "-" ? "" : artWorkNo,
                batchName: pendingCloseRow.batchName || pendingCloseRow.batchNumber || "-",
                setToZeroReason: closeReason,
                setToZeroReasonUser: closeReasonUser || null,
                setToZeroReasonText: closeReason === "Other" ? otherCloseReason.trim() : null,
                setToZeroDisplayReason: displayReason,
                previousPendingQty: pendingCloseRow.pendingQuantity ?? null,
            });

            if (response?.status) {
                toast({ title: "Success", description: "Pending quantity set to 0.", status: "success", duration: 4000, isClosable: true });
                onCloseModalClose();
                setPendingCloseRow(null);
                setReload((prev) => prev + 1);
            } else {
                throw new Error(response?.message || "Update failed");
            }
        } catch (error) {
            toast({ title: "Update failed", description: error?.response?.data?.message || error?.message || "Could not update.", status: "error", duration: 5000, isClosable: true });
        } finally {
            setClosingPending(false);
        }
    };

    const handleDownload = async () => {
        if (!validateDateRange()) {
            return;
        }
        try {
            const queryParams = buildCategoryPaperParams(appliedCategory, appliedPaperType);
            if (status) queryParams.set("status", status);

            const token = localStorage.getItem("admin_accessToken");
            if (!token) {
                alert("You are not logged in. Please log in again.");
                return;
            }

            const response = await fetch(
                `${serverUrl}/report-pending-qty/pending-qty-download?${queryParams.toString()}`,
                {
                    method: "GET",
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                }
            );

            if (!response.ok) {
                throw new Error("Failed to download report");
            }

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = showClosedHistory ? "PendingQtyHistoryReport.xlsx" : "PendingQtyReport.xlsx";
            document.body.appendChild(a);
            a.click();
            a.remove();
        } catch (error) {
            console.error("Download failed:", error);
            alert("Error downloading report");
        }
    };

    const columns = wrapColumnsForReport([
        {
            name: "Date",
            value: "reportDate",
            width: "100px",
            render: (row) => formatDate(row.reportDate || row.date || row.createdAt || row.updatedAt) || "-"
        },
        {
            name: "Product Name",
            value: "productName",
            width: "120px",
            render: (row) => (
                <Text fontWeight={row.isOrderGrouped ? "bold" : "normal"} color="blue.700" fontSize="sm">
                    {row.productName || row.product?.productName || "-"}
                </Text>
            )
        },
        { name: "PO NO.", value: "poNo", width: "90px", render: (row) => row.poNo || "-" },
        {
            name: "Artwork No",
            value: "artworkNo",
            width: "120px",
            render: (row) => row.artworkInfo?.salesOrderBookingId?.artWorkNumber || row.artworkInfo?.artWorkNumber || row.artWorkNumber || row.artworkInfo?.salesOrderBookingId?.artWorkNo || row.artworkInfo?.artWorkNo || row.artWorkNo || "-"
        },
        { name: "SOB ID", value: "sobNo", width: "110px", render: (row) => row.sobNo || "-" },
        { name: "Batch No.", value: "batchNumber", width: "90px", render: (row) => <Text fontWeight={row.isOrderGrouped ? "bold" : "normal"}>{row.batchNumber || row.batchName || "-"}</Text> },
        {
            name: "Client",
            value: "clientName",
            width: "120px",
            render: (row) => row.client?.clientName || row.artworkInfo?.salesOrderBookingId?.client?.clientName || row.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName || "-"
        },
        { name: "Category", value: "categoryName", width: "100px", render: (row) => row.category?.name || row.category || "-" },

        {
            name: "Paper Type", value: "paperTypeName", width: "130px", render: (row) => {
                const paper = row.paperType?.name || row.paper?.name || row.paperType || row.paper || row.artworkInfo?.paperType?.name || row.artworkInfo?.paperType || row.artworkInfo?.paper || "-";
                return typeof paper === 'object' && paper !== null ? paper.name || paper.paperTypeName || "-" : paper;
            }
        },
        { name: "Job Card No.", value: "jobCardNo", width: "100px", render: (row) => <Text fontWeight="500">{row.jobCardNo || "-"}</Text> },
        { name: "Order Qty", value: "totalQuantity", width: "90px" },
        {
            name: "Prod. Qty",
            value: "producedQuantity",
            width: "90px",
            render: (row) => (
                <Text fontWeight="bold" color="blue.600">
                    {row.producedQuantity || 0}
                </Text>
            )
        },
        {
            name: "Pending Qty",
            value: "pendingQuantity",
            width: "110px",
            render: (row) => {
                const pendingValue = Number(row.pendingQuantity ?? 0);
                const pendingTotal = Number(row.pendingQtyTotal ?? 0);
                const exceedTotal = Number(row.exceedQtyTotal ?? 0);

                if (row.isOrderGrouped) {
                    if (pendingTotal > 0 || exceedTotal > 0) {
                        return (
                            <VStack spacing={0.5} align="flex-start" maxW="120px">
                                {pendingTotal > 0 && (
                                    <Text fontWeight="bold" color="red.500" fontSize="xs">
                                        -{pendingTotal}
                                    </Text>
                                )}
                                {exceedTotal > 0 && (
                                    <Text fontWeight="bold" color="green.600" fontSize="xs">
                                        +{exceedTotal}
                                    </Text>
                                )}
                            </VStack>
                        );
                    }
                    return <Text fontWeight="bold" color="gray.600" fontSize="xs">0</Text>;
                }

                const result = formatPendingExceedQty(pendingValue);

                return (
                    <Text fontWeight="bold" color={result.color} fontSize="xs">
                        {result.display}
                    </Text>
                );
            }
        },
        ...(isSuperAdmin && !showClosedHistory
            ? [{
                name: "Action",
                width: "80px",
                render: (row) => {
                    if (row.isOrderGrouped || !row.canClosePendingQty || !row.jobSheetId) {
                        return <Text fontSize="xs" color="gray.400">—</Text>;
                    }

                    const pendingValue = Number(row.pendingQuantity ?? 0);
                    const canClose = pendingValue > 0;

                    return (
                        <Button
                            size="xs"
                            colorScheme="blue"
                            variant="outline"
                            isDisabled={!canClose}
                            onClick={() => openClosePendingModal(row)}
                            title={canClose ? "Set pending quantity to 0" : "No pending quantity to close"}
                        >
                            Set to 0
                        </Button>
                    );
                },
            }]
            : []),
        ...(showClosedHistory
            ? [
                {
                    name: "Old Pending Qty",
                    width: "120px",
                    render: (row) => {
                        const val = row.setToZeroPreviousPreviousPendingQty || row.setToZeroPreviousPendingQty;
                        if (val === null || val === undefined) return <Text fontSize="xs" color="gray.400">-</Text>;
                        const num = Number(val);
                        return (
                            <Text fontSize="xs" fontWeight="bold" color={num > 0 ? "red.500" : num < 0 ? "green.600" : "gray.600"}>
                                {num > 0 ? `-${num}` : num < 0 ? `+${Math.abs(num)}` : "0"}
                            </Text>
                        );
                    },
                },
                {
                    name: "Closed Reason",
                    width: "200px",
                    render: (row) => (
                        <Text fontSize="xs" color="orange.700" whiteSpace="pre-wrap">
                            {row.setToZeroDisplayReason || row.pendingQtyManuallyClosedReason || "-"}
                        </Text>
                    ),
                },
            ]
            : []),
    ]);

    const renderExpandedRow = (row) => {
        if (!row.isOrderGrouped || !row.batches || row.batches.length === 0) {
            return null;
        }

        const visibleBatches = showClosedHistory
            ? row.batches
            : row.batches.filter(batch => Number(batch.pendingQuantity ?? 0) !== 0);

        if (visibleBatches.length === 0) {
            return null;
        }

        return (
            <>
                {visibleBatches.map((batch, index) => {
                    const pendingValue = Number(batch.pendingQuantity ?? 0);
                    const result = formatPendingExceedQty(pendingValue);
                    const clientName = batch.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName || "-";
                    const categoryName = batch.category?.name || batch.category || "-";
                    const paperTypeName = batch.paperType?.name || batch.paper?.name || batch.paperType || batch.paper || batch.artworkInfo?.paperType?.name || batch.artworkInfo?.paperType || batch.artworkInfo?.paper || "-";
                    const bNameNorm = String(batch.batchNumber || batch.batchName || "-").trim().toLowerCase();
                    const hasLaterEntryForBatch = visibleBatches.slice(index + 1).some(later => {
                        const laterBName = String(later.batchNumber || later.batchName || "-").trim().toLowerCase();
                        return laterBName === bNameNorm;
                    });
                    const canClose = !hasLaterEntryForBatch && batch.canClosePendingQty && batch.jobSheetId && pendingValue > 0;

                    const batchDate = formatDate(batch.reportDate || batch.date || row.reportDate || row.date || batch.createdAt || row.createdAt) || "-";

                    return (
                        <Tr key={index} bg="gray.50" _hover={{ bg: "gray.100" }}>
                            {/* Empty column for Expander Toggle */}
                            <Td borderLeft="3px solid #3182CE"></Td>

                            {/* Date column */}
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{batchDate}</Td>

                            {/* Data columns */}
                            <Td py={2} fontSize="11px" color="blue.700" fontWeight="600" wordBreak="break-word">{batch.productName || batch.product?.productName || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{batch.poNo || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{batch.artworkInfo?.salesOrderBookingId?.artWorkNumber || batch.artworkInfo?.artWorkNumber || batch.artWorkNumber || batch.artworkInfo?.salesOrderBookingId?.artWorkNo || batch.artworkInfo?.artWorkNo || batch.artWorkNo || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{batch.sobNo || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" fontWeight="600" wordBreak="break-word">{batch.batchNumber || batch.batchName || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{clientName}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{categoryName}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" wordBreak="break-word">{typeof paperTypeName === 'object' && paperTypeName !== null ? paperTypeName.name || paperTypeName.paperTypeName || "-" : paperTypeName}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" fontWeight="600" wordBreak="break-word">{batch.jobCardNo || "-"}</Td>
                            <Td py={2} fontSize="11px" color="gray.800" fontWeight="500" wordBreak="break-word">{batch.totalQuantity || 0}</Td>
                            <Td py={2} fontSize="11px" fontWeight="bold" color="blue.600" wordBreak="break-word">{batch.producedQuantity || 0}</Td>
                            <Td py={2} fontSize="11px">
                                {pendingValue <= 0 && batch.pendingQtyManuallyClosed && !showClosedHistory ? (
                                    <VStack spacing={0} title={batch.setToZeroDisplayReason || batch.pendingQtyManuallyClosedReason || "Manually closed"}>
                                        <Text fontWeight="bold" color="orange.600" fontSize="xs">Set to 0</Text>
                                        <Text fontSize="10px" color="gray.500">(Manual)</Text>
                                    </VStack>
                                ) : (
                                    <Text fontWeight="bold" color={result.color} fontSize="xs" title={pendingValue > 0 ? "Pending production" : pendingValue < 0 ? "Over-produced" : "Complete"}>
                                        {result.display}
                                    </Text>
                                )}
                            </Td>
                            {isSuperAdmin && !showClosedHistory && (
                                <Td py={2} textAlign="center">
                                    {canClose ? (
                                        <Button size="xs" colorScheme="blue" variant="outline" onClick={() => openClosePendingModal(batch)}>Set to 0</Button>
                                    ) : (
                                        <Text fontSize="xs" color="gray.400">—</Text>
                                    )}
                                </Td>
                            )}
                            {showClosedHistory && (
                                <>
                                    <Td py={2} fontSize="11px" fontWeight="bold"
                                        color={
                                            Number(batch.setToZeroPreviousPendingQty) > 0 ? "red.500" :
                                                Number(batch.setToZeroPreviousPendingQty) < 0 ? "green.600" : "gray.400"
                                        }
                                    >
                                        {batch.setToZeroPreviousPendingQty != null
                                            ? (Number(batch.setToZeroPreviousPendingQty) > 0
                                                ? `-${batch.setToZeroPreviousPendingQty}`
                                                : Number(batch.setToZeroPreviousPendingQty) < 0
                                                    ? `+${Math.abs(batch.setToZeroPreviousPendingQty)}`
                                                    : "0")
                                            : "-"}
                                    </Td>
                                    <Td py={2} fontSize="11px" color="orange.700" wordBreak="break-word">
                                        {batch.setToZeroDisplayReason || batch.pendingQtyManuallyClosedReason || "-"}
                                    </Td>
                                </>
                            )}
                        </Tr>
                    );
                })}
            </>
        );
    };



    return (
        <Flex direction="column" h="100%" minH="0">
            <Helmet>
                <title>Pending Qty Report | Parthoffset</title>
            </Helmet>


            {/* Header Section */}
            <Box
                p={4}
                bg="white"
                borderRadius="xl"
                boxShadow="sm"
                mb={2}
                flexShrink={0}
                position="sticky"
                top={0}
                zIndex={5}
            >
                {/* <Heading size="md" mb={4} color="#275B9B">
                    Pending Quantity Report
                </Heading> */}

                <HStack spacing={4} align="flex-start" wrap="wrap">
                    <FormControl maxW="160px" isInvalid={!!errors.fromDate}>
                        <CustomFormLabel>From Date</CustomFormLabel>
                        <InputGroup size="sm">
                            <InputMask
                                mask="99/99/9999"
                                value={toDisplayDate(fromDate)}
                                onChange={(e) => {
                                    const stateVal = toStateDate(e.target.value);
                                    setFromDate(stateVal);
                                    setErrors({ ...errors, fromDate: "" });
                                }}
                            >
                                {(inputProps) => (
                                    <CustomInput
                                        {...inputProps}
                                        placeholder="DD/MM/YYYY"
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                fromDateRef.current?.showPicker();
                                            }
                                        }}
                                    />
                                )}
                            </InputMask>
                            <InputRightElement h="1.5rem" pr={1} cursor="pointer" onClick={() => fromDateRef.current?.showPicker()}>
                                <CalendarIcon color="gray.500" fontSize="0.75rem" />
                                <input
                                    type="date"
                                    ref={fromDateRef}
                                    tabIndex={-1}
                                    value={fromDate}
                                    max={today}
                                    onChange={(e) => {
                                        setFromDate(e.target.value);
                                        setErrors({ ...errors, fromDate: "" });
                                    }}
                                    style={{
                                        position: "absolute",
                                        top: 0,
                                        left: 0,
                                        opacity: 0,
                                        width: "100%",
                                        height: "100%",
                                        pointerEvents: "none",
                                    }}
                                />
                            </InputRightElement>
                        </InputGroup>
                        <FormErrorMessage style={{ fontSize: "0.65rem" }}>
                            {errors.fromDate}
                        </FormErrorMessage>
                    </FormControl>

                    <FormControl maxW="160px" isInvalid={!!errors.toDate}>
                        <CustomFormLabel>To Date</CustomFormLabel>
                        <InputGroup size="sm">
                            <InputMask
                                mask="99/99/9999"
                                value={toDisplayDate(toDate)}
                                onChange={(e) => {
                                    const stateVal = toStateDate(e.target.value);
                                    setToDate(stateVal);
                                    setErrors({ ...errors, toDate: "" });
                                }}
                            >
                                {(inputProps) => (
                                    <CustomInput
                                        {...inputProps}
                                        placeholder="DD/MM/YYYY"
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                toDateRef.current?.showPicker();
                                            }
                                        }}
                                    />
                                )}
                            </InputMask>
                            <InputRightElement h="1.5rem" pr={1} cursor="pointer" onClick={() => toDateRef.current?.showPicker()}>
                                <CalendarIcon color="gray.500" fontSize="0.75rem" />
                                <input
                                    type="date"
                                    ref={toDateRef}
                                    tabIndex={-1}
                                    value={toDate}
                                    max={today}
                                    onChange={(e) => {
                                        setToDate(e.target.value);
                                        setErrors({ ...errors, toDate: "" });
                                    }}
                                    style={{
                                        position: "absolute",
                                        top: 0,
                                        left: 0,
                                        opacity: 0,
                                        width: "100%",
                                        height: "100%",
                                        pointerEvents: "none",
                                    }}
                                />
                            </InputRightElement>
                        </InputGroup>
                        <FormErrorMessage style={{ fontSize: "0.65rem" }}>
                            {errors.toDate}
                        </FormErrorMessage>
                    </FormControl>

                    <FormControl maxW="180px">
                        <CustomFormLabel>Category</CustomFormLabel>
                        <CustomSelect
                            placeholder="All Categories"
                            value={selectedCategory}
                            onChange={(e) => {
                                setSelectedCategory(e.target.value);
                                setSelectedPaperType("");
                            }}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        >
                            {/* <option value="">All Categories</option> */}
                            {categories.map((cat) => (
                                <option key={cat._id} value={cat._id}>
                                    {cat.name}
                                </option>
                            ))}
                        </CustomSelect>
                    </FormControl>

                    <FormControl maxW="180px">
                        <CustomFormLabel>Paper Type</CustomFormLabel>
                        <CustomSelect
                            placeholder="All Paper Types"
                            value={selectedPaperType}
                            onChange={(e) => setSelectedPaperType(e.target.value)}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            isDisabled={!selectedCategory || paperTypes.length === 0}
                        >
                            {/* <option value="">All Paper Types</option> */}
                            {paperTypes
                                .filter(pt => {
                                    if (!selectedCategory) return true;
                                    const cat = categories.find(c => c._id === selectedCategory);
                                    if (!cat) return true;
                                    const allowed = (cat.allowedPaperTypes || []).map(id => typeof id === "object" ? String(id._id || id) : String(id));
                                    return allowed.length === 0 || allowed.includes(String(pt._id)) || pt.allIds.some(id => allowed.includes(String(id)));
                                })
                                .map((pt) => (
                                    <option key={pt._id} value={pt._id}>
                                        {pt.name}
                                    </option>
                                ))}
                        </CustomSelect>
                    </FormControl>

                    <HStack spacing={3} pt={5}>
                        <Button
                            colorScheme="blue"
                            onClick={handleSearch}
                            isDisabled={!selectedCategory && !selectedPaperType && (!fromDate || !toDate)}
                            style={{ height: "1.7rem", fontSize: "0.75rem" }}
                        >
                            Search
                        </Button>
                        <Button
                            colorScheme="gray"
                            variant="outline"
                            onClick={handleClearFilters}
                            isDisabled={!selectedCategory && !selectedPaperType && (!fromDate || !toDate)}
                            style={{ height: "1.7rem", fontSize: "0.75rem" }}
                        >
                            Reset
                        </Button>
                        <Button
                            colorScheme="gray"
                            onClick={handleDownload}
                            style={{ height: "1.7rem", fontSize: "0.75rem" }}
                        >
                            Download
                        </Button>
                        <Button
                            colorScheme={showClosedHistory ? "orange" : "teal"}
                            onClick={() => setShowClosedHistory(!showClosedHistory)}
                            style={{ height: "1.7rem", fontSize: "0.75rem" }}
                            title="Show only rows that were manually set to 0"
                        >
                            {showClosedHistory ? "Back to Pending" : "History (Set to 0)"}
                        </Button>
                    </HStack>
                </HStack>
            </Box>

            <AlertDialog
                isOpen={isCloseModalOpen}
                leastDestructiveRef={undefined}
                onClose={onCloseModalClose}
                isCentered
            >
                <AlertDialogOverlay>
                    <AlertDialogContent>
                        <AlertDialogHeader fontSize="md" fontWeight="bold">
                            Set Pending Quantity to Zero?
                        </AlertDialogHeader>
                        <AlertDialogBody fontSize="sm">
                            <Text mb={4}>
                                Pending quantity ko <strong>0</strong> set karne se pehle reason select karein.
                            </Text>

                            {/* ✅ Radio Buttons */}
                            <FormControl isInvalid={!!reasonError} mb={4}>
                                <CustomFormLabel>Reason <Text as="span" color="red.500">*</Text></CustomFormLabel>
                                <RadioGroup value={closeReason} onChange={(val) => {
                                    setCloseReason(val);
                                    setCloseReasonUser("");
                                    setCloseReasonUserName("");
                                    setOtherCloseReason("");
                                    setReasonError("");
                                }}>
                                    <Stack spacing={2}>
                                        {SET_ZERO_REASON_OPTIONS.map((opt) => (
                                            <Radio key={opt.value} value={opt.value} size="sm">
                                                {opt.label}
                                            </Radio>
                                        ))}
                                    </Stack>
                                </RadioGroup>
                                {reasonError === "Please select a reason." && (
                                    <Text color="red.500" fontSize="xs" mt={1}>{reasonError}</Text>
                                )}
                            </FormControl>

                            {/* ✅ Over Quantity — User Dropdown */}
                            {closeReason === "Over Quantity Printed Mistake" && (
                               <FormControl mb={3} isInvalid={reasonError === "Please select a user."}>
                                    <CustomFormLabel>Select User <Text as="span" color="red.500">*</Text></CustomFormLabel>
                                    <CustomSelect
                                        placeholder="Select User"
                                        value={closeReasonUser}
                                        onChange={(e) => {
                                            const selected = users.find(u => u._id === e.target.value);
                                            setCloseReasonUser(e.target.value);
                                            setCloseReasonUserName(selected?.name || "");
                                            setReasonError("");
                                        }}
                                        style={{ height: "1.7rem", fontSize: "0.75rem" }}
                                    >
                                        {users.map((u) => (
                                            <option key={u._id} value={u._id}>{u.name}</option>
                                        ))}
                                    </CustomSelect>
                                    {reasonError === "Please select a user." && (
                                        <Text color="red.500" fontSize="xs" mt={1}>{reasonError}</Text>
                                    )}
                                </FormControl>
                            )}

                            {/* ✅ Other — Textarea */}
                            {closeReason === "Other" && (
                                <FormControl mb={3} isInvalid={reasonError === "Please enter a reason."}>
                                    <CustomFormLabel>Other Reason <Text as="span" color="red.500">*</Text></CustomFormLabel>
                                    <CustomInput
                                        as="textarea"
                                        placeholder="Enter reason..."
                                        value={otherCloseReason}
                                        maxLength={500}
                                        onChange={(e) => {
                                            setOtherCloseReason(e.target.value);
                                            setReasonError("");
                                        }}
                                        style={{ height: "4rem", fontSize: "0.75rem" }}
                                    />
                                    {reasonError === "Please enter a reason." && (
                                        <Text color="red.500" fontSize="xs" mt={1}>{reasonError}</Text>
                                    )}
                                </FormControl>
                            )}
                        </AlertDialogBody>
                        <AlertDialogFooter>
                            <Button variant="ghost" size="sm" onClick={onCloseModalClose} mr={3}>
                                Cancel
                            </Button>
                            <Button
                                colorScheme="blue"
                                size="sm"
                                isLoading={closingPending}
                                onClick={handleConfirmClosePending}
                            >
                                Confirm
                            </Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialogOverlay>
            </AlertDialog>

            {/* Listing Layout */}
            <Box flex="1" minH="0">
            <ListingLayout
                columns={columns}
                url={reportListUrl}
                actionsShow={false}
                selectedRows={selectedRows}
                setSelectedRows={setSelectedRows}
                reload={reload}
                query={query}
                setQuery={setQuery}
                filters={filters}
                setFilters={setFilters}
                searchFields={[
                    "sobNo",
                    "orderNo",
                    "poNo",
                    "jobCardNo",
                    "batchNumber",
                    "productNamesText",
                    "artworkInfo.artWorkNumber",
                    "artworkInfo.salesOrderBookingId.artWorkNumber",
                    "client.clientName",
                    "artworkInfo.salesOrderBookingId.client.clientName",
                    "product.productName",
                    "artworkInfo.product.productName",
                    "category.name",
                    "paperType.name"
                ]}
                showStatus={false}
                moduleName="PendingQtyReport"
                expandableRows={true}
                expandableRowsDirect={true}
                renderExpandedRow={renderExpandedRow}
                isRowExpandable={(row) => row.isOrderGrouped === true}
            />
            </Box>
        </Flex>
    );
}
