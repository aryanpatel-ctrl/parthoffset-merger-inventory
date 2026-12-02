import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useDragControls } from "framer-motion";
import {
    Modal,
    ModalOverlay,
    ModalContent,
    ModalHeader,
    ModalBody,
    ModalFooter,
    Button,
    Table,
    Thead,
    Tbody,
    Tr,
    Th,
    Td,
    Checkbox,
    Input,
    Box,
    Text,
    Flex,
    VStack,
    Badge,
    IconButton,
    Select,
    HStack,
    Spinner,
    Center,
    Tooltip,
} from "@chakra-ui/react";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, ChevronLeftIcon as ArrowLeft, ChevronRightIcon as ArrowRight } from "@chakra-ui/icons";
import { artWorkService } from "../../api/services";
import {
    formatBatchSelectionKey,
    buildBatchEntriesFromArtworks,
    groupBatchEntriesByProduct,
    filterBatchEntries,
    buildSelectionPayload,
    batchesToSelectionKeys,
    computeGroupQtyTotals,
    getArtworkBatchCount,
    parseBatchSelectionKey,
    normalizeBatchNameForKey,
    isBatchKeyMatch,
    buildArtworkSelectionSearchText,
    ARTWORK_SELECTION_SEARCH_PLACEHOLDER
} from "../utils/artworkBatchGroups";

export {
    normalizeBatchNameForKey,
    formatBatchSelectionKey,
    parseBatchSelectionKey,
} from "../utils/artworkBatchGroups";

const ArtworkSelectionModal = ({
    isOpen,
    onClose,
    artWorks,
    selectedArtWorks,
    selectedArtWorkBatches = [],
    batchWiseSelection = true,
    onSelect,
    allCoatings = [],
    allLaminations = [],
    allPestings = [],
    allInks = [],
    viewOnly = false,
    forceShowPaperColumn = false,
    serverSide = false,
    fetchParams = null,
    pageSize: initialPageSize = 10,
}) => {
    const normalizeId = (id) => {
        if (!id) return null;
        if (typeof id === "object" && id._id) return String(id._id);
        return String(id);
    };


    const [searchTerm, setSearchTerm] = useState("");
    // ERPNext's Production Plan › Get Sales Orders filters: Sales Order Status, From / To Date, From / To Delivery Date
    const [soFilters, setSoFilters] = useState({ salesOrderStatus: "", fromDate: "", toDate: "", fromDeliveryDate: "", toDeliveryDate: "" });
    const [tempSelected, setTempSelected] = useState([]);
    // The message of a Confirm with nothing chosen: under the buttons, gone once something is chosen
    const [selectionError, setSelectionError] = useState("");
    useEffect(() => { if (!isOpen) setSelectionError(""); }, [isOpen]);
    const [expandedProductIds, setExpandedProductIds] = useState(() => new Set());
    const [highlightedIndex, setHighlightedIndex] = useState(-1);
    const scrollContainerRef = useRef(null);
    const itemRefs = useRef({});
    const wasOpenRef = useRef(false);
    const dragControls = useDragControls();

    // ===== Server-side pagination state =====
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(initialPageSize);
    const [pagination, setPagination] = useState({ total: 0, totalPages: 0, page: 1, limit: initialPageSize });
    const [loading, setLoading] = useState(false);
    const [serverData, setServerData] = useState([]);
    const fetchSeqRef = useRef(0);
    const searchDebounceRef = useRef(null);
    const fetchParamsRef = useRef(null);
    fetchParamsRef.current = fetchParams;

    const effectiveArtWorks = serverSide ? serverData : (artWorks || []);

    const getPaperName = (aw = {}, sob = {}) => {
        const getFromType = (pt) => {
            if (!pt) return null;
            if (typeof pt === "string") {
                const trimmed = pt.trim();
                if (trimmed && !/^[a-f\d]{24}$/i.test(trimmed)) return trimmed;
                return null;
            }
            if (typeof pt === "object") {
                return pt.name || pt.paperType || pt.label || null;
            }
            return null;
        };

        const p1 = getFromType(aw?.paperType) || getFromType(aw?.paperTypeObj);
        if (p1) return p1;

        const p2 = getFromType(sob?.paperType) || getFromType(aw?.salesOrderBookingId?.paperType);
        if (p2) return p2;

        if (aw?.paperName) return aw.paperName;
        if (sob?.paperName) return sob.paperName;

        return "-";
    };

    const hasMultiplePapers = useMemo(() => {
        const paperSet = new Set();
        effectiveArtWorks.forEach(aw => {
            const name = getPaperName(aw, aw.salesOrderBookingId);
            if (name && name !== "-") paperSet.add(name);
        });
        return paperSet.size > 1 || forceShowPaperColumn;
    }, [effectiveArtWorks, forceShowPaperColumn]);

    useEffect(() => {
        if (isOpen && !wasOpenRef.current) {
            let initialKeys = [];
            if (batchWiseSelection && Array.isArray(selectedArtWorkBatches) && selectedArtWorkBatches.length > 0) {
                initialKeys = batchesToSelectionKeys(selectedArtWorkBatches);
            } else {
                initialKeys = (selectedArtWorks || [])
                    .map((id) => formatBatchSelectionKey(id, ""))
                    .filter(Boolean);
            }
            setTempSelected(initialKeys);
            setSearchTerm("");
            if (page !== 1) setPage(1);
        }
        wasOpenRef.current = isOpen;
    }, [isOpen, batchWiseSelection, selectedArtWorks, selectedArtWorkBatches, page]);

    useEffect(() => {
        const expandIds = new Set();
        buildBatchEntriesFromArtworks(effectiveArtWorks).forEach((entry) => {
            const hasMultipleBatches = Array.isArray(entry.aw?.batches) && entry.aw.batches.length > 1;
            if (hasMultipleBatches && tempSelected.includes(entry.rowKey)) {
                expandIds.add(entry.artWorkId);
            }
        });
        if (expandIds.size > 0) {
            setExpandedProductIds((prev) => {
                const next = new Set(prev);
                expandIds.forEach((id) => next.add(id));
                return next;
            });
        }
    }, [effectiveArtWorks, tempSelected]);

    const cleanValue = (val) => {
        if (!val) return "-";
        const strVal = String(val).toLowerCase().replace(/\s+/g, "").trim();

        const placeholders = [
            "backcoating", "frontcoating", "pasting", "pesting", "diecut", "emboss",
            "windowpasting", "backtobackpasting", "spotuv", "foil", "printing",
            "select", "none", "n/a", "--", "undefined", "null"
        ];

        if (placeholders.some(p => strVal === p || strVal.includes(p)) || strVal === "-" || strVal === "") {
            return "-";
        }
        return val;
    };

    const formatProcessValue = (val) => {
        if (!val) return "-";
        const cleaned = cleanValue(val);
        if (cleaned === "-") return "-";
        const capitalize = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1).toLowerCase();

        let items = [];
        if (Array.isArray(val)) {
            items = val.map(v => {
                const c = cleanValue(v);
                return c === "-" ? null : capitalize(v);
            }).filter(Boolean);
        } else if (typeof val === "string") {
            items = val.split(",").map(v => v.trim()).filter(Boolean).map(v => {
                const c = cleanValue(v);
                return c === "-" ? null : capitalize(v);
            }).filter(Boolean);
        } else {
            items = [capitalize(val)];
        }

        if (items.length === 0) return "-";

        return (
            <Box fontSize="11px" lineHeight="1.15" textAlign="left" verticalAlign="top">
                {items.map((item, idx) => (
                    <Text key={idx} fontSize="11px" whiteSpace="nowrap" m={0} p={0} lineHeight="1.15">• {item}</Text>
                ))}
            </Box>
        );
    };

    const filteredArtWorks = useMemo(() => {
        return effectiveArtWorks.filter((aw) => {
            const awId = normalizeId(aw._id);
            const isSelected = tempSelected.some((k) => k.startsWith(`${awId}::`));
            if (!serverSide && aw.status !== 1 && !isSelected) return false;

            const pendingQtyValue = aw.calculatedPendingQty !== undefined ? aw.calculatedPendingQty : aw.pendingQty;
            const hasPendingQty = pendingQtyValue !== undefined && pendingQtyValue !== null;
            if (hasPendingQty && Number(pendingQtyValue) <= 0 && !isSelected && !serverSide) return false;

            if (serverSide) return true;
            return buildArtworkSelectionSearchText(aw).includes(searchTerm.trim().toLowerCase());
        });
    }, [effectiveArtWorks, searchTerm, tempSelected, serverSide]);

    const hasAnyBinding = useMemo(() => {
        return (filteredArtWorks || []).some(aw => {
            const val = aw.binding || aw.salesOrderBookingId?.binding;
            return val && cleanValue(val) !== "-";
        });
    }, [filteredArtWorks]);

    const hasAnyCutting = useMemo(() => {
        return (filteredArtWorks || []).some(aw => {
            const val = aw.cutting || aw.salesOrderBookingId?.cutting;
            return val && cleanValue(val) !== "-";
        });
    }, [filteredArtWorks]);

    const hasAnyFolding = useMemo(() => {
        return (filteredArtWorks || []).some(aw => {
            const val = aw.folding || aw.salesOrderBookingId?.folding;
            return val && cleanValue(val) !== "-";
        });
    }, [filteredArtWorks]);

    const batchEntries = useMemo(() => buildBatchEntriesFromArtworks(filteredArtWorks), [filteredArtWorks]);

    const filteredEntries = useMemo(
        () => filterBatchEntries(batchEntries, { searchTerm, tempSelected, serverSide }),
        [batchEntries, searchTerm, tempSelected, serverSide]
    );

    const initialSelectedIds = useMemo(() => {
        const set = new Set();
        (selectedArtWorks || []).forEach((id) => {
            const norm = normalizeId(id);
            if (norm) set.add(norm);
        });
        (selectedArtWorkBatches || []).forEach((b) => {
            const norm = normalizeId(b?.artWorkId);
            if (norm) set.add(norm);
        });
        return set;
    }, [selectedArtWorks, selectedArtWorkBatches]);

    const productGroups = useMemo(() => {
        const groups = groupBatchEntriesByProduct(filteredEntries);
        if (initialSelectedIds.size === 0) return groups;
        return [...groups].sort((a, b) => {
            const aSel = initialSelectedIds.has(normalizeId(a.artWorkId)) ? 1 : 0;
            const bSel = initialSelectedIds.has(normalizeId(b.artWorkId)) ? 1 : 0;
            return bSel - aSel;
        });
    }, [filteredEntries, initialSelectedIds]);

    const visibleItems = useMemo(() => {
        const items = [];
        productGroups.forEach((group) => {
            items.push({ type: "group", group, id: `group-${group.artWorkId}` });
            const allBatchCount = getArtworkBatchCount(group);
            if (allBatchCount > 1 && expandedProductIds.has(group.artWorkId)) {
                group.batches.forEach((batch) => {
                    items.push({ type: "batch", group, batch, id: `batch-${batch.rowKey}` });
                });
            }
        });
        return items;
    }, [productGroups, expandedProductIds]);

    useEffect(() => {
        setHighlightedIndex(-1);
    }, [searchTerm, productGroups, expandedProductIds]);

    useEffect(() => {
        if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
            const itemId = visibleItems[highlightedIndex].id;
            const el = itemRefs.current[itemId];
            if (el && scrollContainerRef.current) {
                const container = scrollContainerRef.current;
                const top = el.offsetTop;
                const bottom = top + el.offsetHeight;
                const headerOffset = 45;
                if (top < container.scrollTop + headerOffset) {
                    container.scrollTop = top - headerOffset;
                } else if (bottom > container.scrollTop + container.clientHeight) {
                    container.scrollTop = bottom - container.clientHeight;
                }
            }
        }
    }, [highlightedIndex, visibleItems]);

    const fetchServerData = useCallback(async (currentSearch) => {
        if (!serverSide) return;
        const seq = ++fetchSeqRef.current;
        setLoading(true);
        try {
            const params = {
                page,
                limit: pageSize,
                search: currentSearch || undefined,
                ...Object.fromEntries(Object.entries(soFilters).filter(([, v]) => v)),
            };
            const fp = fetchParamsRef.current;
            if (fp) {
                if (fp.categoryIds) params.categoryIds = fp.categoryIds;
                if (fp.paperTypeIds) params.paperTypeIds = fp.paperTypeIds;
            }
            const artIdsToFetch = new Set();
            if (Array.isArray(selectedArtWorks)) {
                selectedArtWorks.forEach((id) => {
                    const norm = normalizeId(id);
                    if (norm) artIdsToFetch.add(norm);
                });
            }
            if (Array.isArray(selectedArtWorkBatches)) {
                selectedArtWorkBatches.forEach((b) => {
                    const norm = normalizeId(b?.artWorkId);
                    if (norm) artIdsToFetch.add(norm);
                });
            }
            if (artIdsToFetch.size > 0) {
                params.selectedArtworkIds = Array.from(artIdsToFetch);
            }
            const res = await artWorkService.getBatchesForJobSheet(params);
            if (seq !== fetchSeqRef.current) return;
            const payload = res?.data;
            const data = payload?.data || payload || [];
            const pageInfo = payload?.pagination || {
                total: data.length,
                totalPages: data.length > 0 ? 1 : 0,
                page,
                limit: pageSize,
            };
            setServerData(Array.isArray(data) ? data : []);
            setPagination({
                total: Number(pageInfo.total) || 0,
                totalPages: Number(pageInfo.totalPages) || 0,
                page: Number(pageInfo.page) || page,
                limit: Number(pageInfo.limit) || pageSize,
            });
        } catch (err) {
            if (seq !== fetchSeqRef.current) return;
            console.error("getBatchesForJobSheet error:", err);
            setServerData([]);
            setPagination({ total: 0, totalPages: 0, page, limit: pageSize });
        } finally {
            if (seq === fetchSeqRef.current) setLoading(false);
        }
    }, [serverSide, page, pageSize, selectedArtWorks, selectedArtWorkBatches, soFilters]);

    useEffect(() => {
        if (!serverSide) return;
        if (!isOpen) return;
        if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
        const request = () => {
            fetchServerData(searchTerm);
        };
        if (!searchTerm.trim()) {
            request();
        } else {
            searchDebounceRef.current = setTimeout(request, 250);
        }
        return () => {
            if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
        };
    }, [serverSide, isOpen, page, pageSize, fetchParams, searchTerm, fetchServerData]);

    const isGroupHighlighted = (group) =>
        highlightedIndex >= 0 &&
        visibleItems[highlightedIndex]?.type === "group" &&
        visibleItems[highlightedIndex]?.group.artWorkId === group.artWorkId;

    const isBatchHighlighted = (batch) =>
        highlightedIndex >= 0 &&
        visibleItems[highlightedIndex]?.type === "batch" &&
        visibleItems[highlightedIndex]?.batch.rowKey === batch.rowKey;

    const toggleProductExpand = (artWorkId) => {
        setExpandedProductIds((prev) => {
            const next = new Set(prev);
            if (next.has(artWorkId)) next.delete(artWorkId);
            else next.add(artWorkId);
            return next;
        });
    };

    const isKeySelected = (rowKey) => {
        if (tempSelected.includes(rowKey)) return true;
        const target = parseBatchSelectionKey(rowKey);
        return tempSelected.some((selKey) => {
            const sel = parseBatchSelectionKey(selKey);
            return isBatchKeyMatch(sel, target);
        });
    };

    const isGroupFullySelected = (group) =>
        group.batches.length > 0 && group.batches.every((b) => isKeySelected(b.rowKey));

    const isGroupPartiallySelected = (group) =>
        group.batches.some((b) => isKeySelected(b.rowKey)) && !isGroupFullySelected(group);

    const handleProductGroupCheckbox = (group, checked) => {
        if (viewOnly) return;
        const groupKeys = group.batches.map((b) => b.rowKey);
        setTempSelected((prev) => {
            const withoutGroupArtwork = prev.filter((k) => {
                const sel = parseBatchSelectionKey(k);
                return normalizeId(sel.artWorkId) !== normalizeId(group.artWorkId);
            });
            if (checked) return [...withoutGroupArtwork, ...groupKeys];
            return withoutGroupArtwork;
        });
    };

    const handleCheckboxChange = (rowKey, checked) => {
        if (viewOnly || !rowKey) return;
        setTempSelected((prev) => {
            const target = parseBatchSelectionKey(rowKey);
            const matches = (selKey) => {
                if (selKey === rowKey) return true;
                const sel = parseBatchSelectionKey(selKey);
                return isBatchKeyMatch(sel, target);
            };

            const hasKey = prev.some(matches);
            if (checked === true) return hasKey ? prev : [...prev, rowKey];
            return hasKey ? prev.filter((item) => !matches(item)) : prev;
        });
    };

    const handleSelectAll = () => {
        if (viewOnly) return;
        const filteredKeys = filteredEntries.map((e) => e.rowKey);
        const allSelected = allFilteredSelected;

        if (allSelected) {
            setTempSelected((prev) => prev.filter((k) => {
                const sel = parseBatchSelectionKey(k);
                return !filteredEntries.some((entry) => {
                    const target = parseBatchSelectionKey(entry.rowKey);
                    return isBatchKeyMatch(sel, target);
                });
            }));
        } else {
            setTempSelected((prev) => Array.from(new Set([...prev, ...filteredKeys])));
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlightedIndex((prev) => Math.min(prev + 1, visibleItems.length - 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlightedIndex((prev) => Math.max(prev - 1, 0));
        } else if (e.key === "ArrowRight") {
            if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
                const item = visibleItems[highlightedIndex];
                if (item.type === "group" && getArtworkBatchCount(item.group) > 1 && !expandedProductIds.has(item.group.artWorkId)) {
                    e.preventDefault();
                    toggleProductExpand(item.group.artWorkId);
                }
            }
        } else if (e.key === "ArrowLeft") {
            if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
                const item = visibleItems[highlightedIndex];
                if (item.type === "group" && getArtworkBatchCount(item.group) > 1 && expandedProductIds.has(item.group.artWorkId)) {
                    e.preventDefault();
                    toggleProductExpand(item.group.artWorkId);
                }
            }
        } else if (e.key === "Enter") {
            e.preventDefault();
            if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
                if (viewOnly) {
                    onClose();
                    return;
                }
                const item = visibleItems[highlightedIndex];
                let nextSelected = [...tempSelected];
                
                if (item.type === "group") {
                    const groupKeys = item.group.batches.map((b) => b.rowKey);
                    const isGroupSelected = groupKeys.length > 0 && groupKeys.every((k) => nextSelected.includes(k));
                    if (!isGroupSelected) {
                        nextSelected = Array.from(new Set([...nextSelected, ...groupKeys]));
                    } else {
                        nextSelected = nextSelected.filter((k) => !groupKeys.includes(k));
                    }
                } else if (item.type === "batch") {
                    const isChecked = isKeySelected(item.batch.rowKey);
                    if (!isChecked) {
                        nextSelected.push(item.batch.rowKey);
                    } else {
                        const target = parseBatchSelectionKey(item.batch.rowKey);
                        nextSelected = nextSelected.filter(k => {
                            const sel = parseBatchSelectionKey(k);
                            return !isBatchKeyMatch(sel, target);
                        });
                    }
                }
                
                setTempSelected(nextSelected);
                
                if (onSelect) {
                    const { artworkIds, selectedBatches } = buildSelectionPayload(nextSelected, batchEntries);
                    const selectedArtWorks = (effectiveArtWorks || []).filter((aw) =>
                        artworkIds.includes(normalizeId(aw._id))
                    );
                    if (batchWiseSelection) {
                        onSelect({ artworkIds, selectedBatches, selectedArtWorks });
                    } else {
                        onSelect(artworkIds);
                    }
                }
                onClose();
            } else {
                handleConfirm();
            }
        }
    };

    const handleConfirm = () => {
        if (viewOnly) return;
        if (tempSelected.length === 0) {
            setSelectionError("Select at least one artwork batch.");
            return;
        }

        const { artworkIds, selectedBatches } = buildSelectionPayload(tempSelected, batchEntries);
        const selectedArtWorks = (effectiveArtWorks || []).filter((aw) =>
            artworkIds.includes(normalizeId(aw._id))
        );

        if (batchWiseSelection) {
            onSelect({ artworkIds, selectedBatches, selectedArtWorks });
        } else {
            onSelect(artworkIds);
        }
        onClose();
    };

    const allFilteredSelected =
        filteredEntries.length > 0 &&
        filteredEntries.every((e) => isKeySelected(e.rowKey));

    const formatPrinting = (printing) => {
        if (!printing || !printing.colors) return "-";
        const colors = printing.colors;
        const basicParts = [];
        if (colors.c) basicParts.push("C");
        if (colors.m) basicParts.push("M");
        if (colors.y) basicParts.push("Y");
        if (colors.k) basicParts.push("K");

        const basicColorsStr = basicParts.join("/");
        const names = [];

        if (colors.pantone && printing.pantoneInkCodes && printing.pantoneInkCodes.length > 0) {
            const isMongoId = (val) => typeof val === 'string' && /^[a-f\d]{24}$/i.test(val.trim());
            const extractId = (val) => {
                if (!val) return null;
                if (typeof val === 'object') return String(val._id || val.id || '');
                return String(val);
            };

            printing.pantoneInkCodes.forEach(id => {
                if (typeof id === 'object' && id !== null) {
                    const name = id.materialName || id.PANTONENAME || id.name;
                    if (name) { names.push(name); return; }
                }

                const targetId = extractId(id);
                if (targetId) {
                    const found = (allInks || []).find(ink =>
                        extractId(ink._id || ink.id || ink) === targetId ||
                        String(ink._id || ink.id || '').toLowerCase() === targetId.toLowerCase() ||
                        (ink && (ink.materialName === targetId || ink.PANTONENAME === targetId || ink.name === targetId))
                    );
                    if (found) { names.push(found.materialName || found.PANTONENAME || found.name); return; }
                }

                if (typeof id === 'string' && id.trim() !== '' && !isMongoId(id)) names.push(id);
            });
        }

        if (!basicColorsStr && names.length === 0) {
            return "-";
        }

        return (
            <Box fontSize="11px" lineHeight="1.15" textAlign="left" verticalAlign="top">
                {basicColorsStr && <Text fontSize="11px" whiteSpace="nowrap" m={0} p={0} lineHeight="1.15">• {basicColorsStr}</Text>}
                {names.map((name, idx) => (
                    <Text key={idx} fontSize="11px" whiteSpace="nowrap" m={0} p={0} lineHeight="1.15">• {name}</Text>
                ))}
            </Box>
        );
    };

    const getCoatingNames = (coatings) => {
        if (!Array.isArray(coatings) || coatings.length === 0) return "-";
        const names = coatings
            .map((item) => {
                const targetId = normalizeId(item);
                let name = "-";

                if (typeof item === "object" && item !== null) {
                    name = item.name || item.materialName || item.PANTONENAME || item.label || targetId || "-";
                } else {
                    const coating = allCoatings.find((c) => normalizeId(c) === targetId);
                    if (coating) {
                        name = coating.name || coating.materialName;
                    } else {
                        const inkFallback = allInks.find((i) => normalizeId(i) === targetId);
                        if (inkFallback) {
                            name = inkFallback.name || inkFallback.materialName || inkFallback.PANTONENAME;
                        } else {
                            name = item;
                        }
                    }
                }
                return cleanValue(name) === "-" ? null : name;
            })
            .filter(Boolean);

        if (names.length === 0) return "-";

        return (
            <Box fontSize="11px" lineHeight="1.15" textAlign="left" verticalAlign="top">
                {names.map((item, idx) => (
                    <Text key={idx} fontSize="11px" whiteSpace="nowrap" m={0} p={0} lineHeight="1.15">• {item}</Text>
                ))}
            </Box>
        );
    };

    const FullProductName = ({ name }) => {
        if (!name) return "-";
        const cleanName = cleanValue(name);
        if (cleanName === "-") return "-";

        return (
            <Text
                fontSize="0.85rem"
                lineHeight="shorter"
                whiteSpace="nowrap"
                overflow="hidden"
                textOverflow="ellipsis"
                maxW="100%"
            >
                {cleanName}
            </Text>
        );
    };

    const uniqueProductsCount = useMemo(() => {
        const artIds = new Set();
        tempSelected.forEach((key) => {
            const { artWorkId } = parseBatchSelectionKey(key);
            if (artWorkId) artIds.add(String(artWorkId));
        });
        return artIds.size;
    }, [tempSelected]);

    const selectionCountLabel = `${uniqueProductsCount} product${uniqueProductsCount === 1 ? "" : "s"}`;
    const specCellsCount = useMemo(() => {
        return 15 + (hasAnyCutting ? 1 : 0) + (hasAnyFolding ? 1 : 0) + (hasAnyBinding ? 1 : 0);
    }, [hasAnyCutting, hasAnyFolding, hasAnyBinding]);

    return (
        <Modal isOpen={isOpen} onClose={onClose}>
            <ModalOverlay />
            <ModalContent
                width="95vw" maxW="95vw" h="90vh" maxH="90vh" my="5vh" mx="auto" borderRadius="xl" boxShadow="2xl" display="flex" flexDirection="column" overflow="hidden"
                motionProps={{
                    drag: true,
                    dragListener: false,
                    dragControls: dragControls,
                    dragMomentum: false
                }}
            >
                <ModalHeader
                    cursor="grab" _active={{ cursor: "grabbing" }} py={3.5} px={5} borderBottom="1px solid" borderColor="gray.100" bg="gray.50" borderTopRadius="xl" flexShrink={0}
                    onPointerDown={(e) => dragControls.start(e)}
                >
                    <Flex justify="space-between" align="center" w="100%">
                        <Text fontSize="md" fontWeight="bold" color="gray.800" fontFamily="Outfit, Inter, sans-serif">
                            Select Artwork Products
                        </Text>
                        <Flex align="center" gap={3} minW="fit-content">
                            <Badge colorScheme="blue" variant="solid" fontSize="xs" px={2} py={0.5} borderRadius="full">
                                {selectionCountLabel} Selected
                            </Badge>
                            <IconButton
                                aria-label="Close"
                                icon={<CloseIcon boxSize={3} />}
                                size="sm"
                                variant="ghost"
                                onClick={onClose}
                            />
                        </Flex>
                    </Flex>
                </ModalHeader>
                <ModalBody p={4} flex="1" minH={0} overflow="hidden" display="flex">
                    <VStack spacing={3} align="stretch" h="full" w="full" flex="1" minH={0}>
                        <Input
                            placeholder={ARTWORK_SELECTION_SEARCH_PLACEHOLDER}
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            onKeyDown={handleKeyDown}
                            size="sm"
                            borderRadius="md"
                            focusBorderColor="blue.500"
                            flexShrink={0}
                        />
                        <Flex gap={2} wrap="wrap" align="center" flexShrink={0} data-testid="get-sales-orders-filters">
                            <Select size="xs" w="11rem" aria-label="Sales Order Status" value={soFilters.salesOrderStatus} onChange={(e) => setSoFilters((f) => ({ ...f, salesOrderStatus: e.target.value }))}>
                                <option value="">Sales Order Status: any</option>
                                {["To Deliver", "Not Delivered", "Partly Delivered"].map((x) => <option key={x} value={x}>{x}</option>)}
                            </Select>
                            {[["fromDate", "From Date"], ["toDate", "To Date"], ["fromDeliveryDate", "From Delivery Date"], ["toDeliveryDate", "To Delivery Date"]].map(([k, label]) => (
                                <Flex key={k} align="center" gap={1}>
                                    <Text fontSize="xs" color="gray.600" whiteSpace="nowrap">{label}</Text>
                                    <Input size="xs" type="date" w="9rem" aria-label={label} value={soFilters[k]} onChange={(e) => setSoFilters((f) => ({ ...f, [k]: e.target.value }))} />
                                </Flex>
                            ))}
                        </Flex>
                        <Box
                            ref={scrollContainerRef}
                            className="show-scrollbar"
                              position="relative"
                            overflowX="auto"
                            overflowY="auto"
                            flex="1"
                            minH={0}
                            border="1px solid #E2E8F0"
                            borderRadius="lg"
                            pb={4}
                            sx={{
                                "display": "block !important",
                                "&::-webkit-scrollbar": {
                                    height: "6px !important",
                                    width: "6px !important",
                                    display: "block !important",
                                },
                                "&::-webkit-scrollbar-track": {
                                    background: "#F7FAFC !important",
                                    borderRadius: "10px !important",
                                },
                                "&::-webkit-scrollbar-thumb": {
                                    background: "#CBD5E0 !important",
                                    borderRadius: "10px !important",
                                    border: "none !important",
                                },
                                "&::-webkit-scrollbar-thumb:hover": {
                                    background: "#A0AEC0 !important",
                                },
                                scrollbarWidth: "thin !important",
                                scrollbarColor: "#CBD5E0 #F7FAFC !important",
                            }}
                        >
                         {loading && (
                                <Center
                                    position="absolute"
                                    inset={0}
                                    zIndex={3}
                                    bg="rgba(255, 255, 255, 0.72)"
                                    pointerEvents="none"
                                >
                                    <VStack spacing={2} bg="white" px={5} py={4} borderRadius="md" boxShadow="md">
                                        <Spinner size="lg" color="blue.500" thickness="3px" />
                                        <Text fontSize="0.75rem" color="gray.600">Loading products...</Text>
                                    </VStack>
                                </Center>
                            )}
                            <Table variant="simple" size="sm" minW="1950px" mb={3}>
                                <Thead bg="gray.50" borderBottom="2px solid" borderColor="gray.200" position="sticky" top={0} zIndex={1}>
                                    <Tr>
                                        <Th width="40px" py={3} px={1} textAlign="center" />
                                        <Th width="40px" py={3} px={1} textAlign="center">
                                            <Checkbox
                                                size="sm"
                                                isChecked={allFilteredSelected}
                                                isDisabled={viewOnly}
                                                cursor={viewOnly ? "not-allowed" : "pointer"}
                                                onChange={handleSelectAll}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        handleSelectAll();
                                                    }
                                                }}
                                            />
                                        </Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">SOB ID</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="220px" color="gray.600">Client Name</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="250px" color="gray.600">Product Name</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="130px" color="gray.600">Paper</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="60px" color="gray.600">GSM</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="100px" color="gray.600">PO-No</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="100px" color="gray.600">Sales Order Date</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="100px" color="gray.600">Delivery Date</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="110px" color="gray.600">SO Status</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="90px" color="gray.600">Batches</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.700">Total Qty</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="90px" color="gray.700">Pending Qty</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Front-Print</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Front-Coat</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="90px" color="gray.600">Front-Lami</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Foils-Front</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Spot UV-F</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Back-Print</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Back-Coat</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="90px" color="gray.600">Back-Lami</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Foils-Back</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Spot UV-B</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="70px" color="gray.600">Die-Cut</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="70px" color="gray.600">Emboss</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="75px" color="gray.600">Pesting</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">B2B-Pest</Th>
                                        <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Window-Pest</Th>
                                        {hasAnyCutting && (
                                            <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Cutting</Th>
                                        )}
                                        {hasAnyFolding && (
                                            <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Folding</Th>
                                        )}
                                        {hasAnyBinding && (
                                            <Th fontSize="0.7rem" fontWeight="bold" py={3} px={2} whiteSpace="nowrap" textTransform="uppercase" width="80px" color="gray.600">Binding</Th>
                                        )}
                                    </Tr>
                                </Thead>
                                <Tbody>
                                    {productGroups.map((group) => {
                                        const { aw } = group;
                                        const sob = aw.salesOrderBookingId || {};
                                        const expanded = expandedProductIds.has(group.artWorkId);
                                        const isGroupSelected = isGroupFullySelected(group) || isGroupPartiallySelected(group);

                                        const renderSpecCells = () => (
                                            <>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatPrinting(sob.printingFrontSide)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{getCoatingNames(sob.frontCoating)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.frontLamination)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">
                                                    {sob.foilsFrontSide?.toLowerCase() === "yes"
                                                        ? formatProcessValue(sob.foilsFrontSideDetails || "yes")
                                                        : "-"}
                                                </Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.spotUvFrontSide)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatPrinting(sob.printingBackSide)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{getCoatingNames(sob.backCoating)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">
                                                    {formatProcessValue(sob.backLamination)}
                                                </Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">
                                                    {sob.foilsBackSide?.toLowerCase() === "yes"
                                                        ? formatProcessValue(sob.foilsBackSideDetails || "yes")
                                                        : "-"}
                                                </Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.spotUvBackSide)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.dieCut)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.emboss)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.pesting)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.backToBackPesting)}</Td>
                                                <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.windowPesting)}</Td>
                                                {hasAnyCutting && (
                                                    <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(aw.cutting || sob.cutting || "-")}</Td>
                                                )}
                                                {hasAnyFolding && (
                                                     <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(aw.folding || sob.folding || "-")}</Td>
                                                )}
                                                {hasAnyBinding && (
                                                     <Td fontSize="0.85rem" py={2} px={2} whiteSpace="normal" wordBreak="break-word" verticalAlign="top">{formatProcessValue(sob.binding || "-")}</Td>
                                                )}
                                            </>
                                        );

                                        const { totalBatchQty, totalPendingQty, selectedPendingQty } = computeGroupQtyTotals(
                                            group,
                                            tempSelected
                                        );
                                        const remainingPendingQty = Math.max(
                                            0,
                                            Number(totalPendingQty || 0) - Number(selectedPendingQty || 0)
                                        );
                                        const allBatchCount = getArtworkBatchCount(group);
                                        const paperName = aw.paperType?.name || sob.paperType?.name || aw.salesOrderBookingId?.paperType?.name || "-";

                                        return (
                                            <React.Fragment key={group.artWorkId}>
                                                <Tr
                                                    ref={(el) => (itemRefs.current[`group-${group.artWorkId}`] = el)}
                                                    bg={isGroupHighlighted(group) ? "blue.100" : (isGroupSelected ? "blue.50/30" : "white")}
                                                    _hover={{ bg: isGroupHighlighted(group) ? "blue.100" : (isGroupSelected ? "blue.50/60" : "gray.50") }}
                                                    transition="background-color 0.2s"
                                                    borderLeft={isGroupSelected ? "3px solid #3182CE" : "3px solid transparent"}
                                                >
                                                    <Td py={1.5} px={1} textAlign="center">
                                                        {allBatchCount > 1 && (
                                                            <IconButton
                                                                aria-label={expanded ? "Collapse batches" : "Expand batches"}
                                                                icon={expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                                                size="xs"
                                                                variant="ghost"
                                                                minW="22px"
                                                                h="22px"
                                                                onClick={() => toggleProductExpand(group.artWorkId)}
                                                            />
                                                        )}
                                                    </Td>
                                                    <Td py={1.5} px={1} onClick={(e) => e.stopPropagation()} textAlign="center">
                                                        <Checkbox
                                                            size="sm"
                                                            isChecked={isGroupFullySelected(group)}
                                                            isIndeterminate={isGroupPartiallySelected(group)}
                                                            isDisabled={viewOnly}
                                                            cursor={viewOnly ? "not-allowed" : "pointer"}
                                                            onChange={(e) => handleProductGroupCheckbox(group, e.target.checked)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    handleProductGroupCheckbox(group, !isGroupFullySelected(group));
                                                                }
                                                            }}
                                                        />
                                                    </Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap" fontWeight="medium">{cleanValue(sob.sobNo || aw.sobNo || "-")}</Td>
                                                    <Td
                                                        fontSize="0.85rem"
                                                        py={1.5}
                                                        px={4}
                                                        minW="220px"
                                                        maxW="280px"
                                                        whiteSpace="normal"
                                                    >
                                                        <Text
                                                            noOfLines={2}
                                                            whiteSpace="normal"
                                                            wordBreak="break-word"
                                                            lineHeight="1.25"
                                                        >
                                                            {sob.client?.clientName || aw.client?.clientName || "-"}
                                                        </Text>
                                                    </Td>
                                                    <Td py={1.5} px={2} minW="220px" maxW="350px">
                                                        <FullProductName name={group.productName} />
                                                    </Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap" color="gray.700" fontWeight="medium">
                                                        {cleanValue(getPaperName(aw, sob))}
                                                    </Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap">{cleanValue(aw.gsm || sob.gsm || "-")}</Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap">{cleanValue(group.poNo)}</Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap">{cleanValue(group.salesOrderDate)}</Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap">{cleanValue(group.deliveryDate)}</Td>
                                                    <Td fontSize="0.85rem" py={1.5} px={2} whiteSpace="nowrap">{cleanValue(group.salesOrderStatus)}</Td>
                                                    <Td py={1.5} px={2}>
                                                        <Badge colorScheme="purple" variant="subtle" fontSize="0.6rem" px={2} py={0.5} borderRadius="md">
                                                            {allBatchCount} Batch{allBatchCount === 1 ? "" : "es"}
                                                        </Badge>
                                                    </Td>
                                                    <Td
                                                        fontSize="0.85rem"
                                                        py={1.5}
                                                        px={2}
                                                        whiteSpace="nowrap"
                                                        fontWeight="bold"
                                                        color="#275B9B"
                                                    >
                                                        {totalBatchQty > 0 ? totalBatchQty : "-"}
                                                    </Td>
                                                    <Td
                                                        fontSize="0.85rem"
                                                        py={1.5}
                                                        px={2}
                                                        whiteSpace="nowrap"
                                                        color={remainingPendingQty > 0 ? "orange.600" : "gray.500"}
                                                        fontWeight="bold"
                                                    >
                                                        {remainingPendingQty}
                                                    </Td>
                                                    {renderSpecCells()}
                                                </Tr>
                                                {expanded && allBatchCount > 1 && group.batches.map((entry) => {
                                                    const { rowKey, batchName, batchQty, batchPending } = entry;
                                                    const isChecked = isKeySelected(rowKey);
                                                    const isBatchHigh = isBatchHighlighted(entry);
                                                    return (
                                                        <Tr
                                                            ref={(el) => (itemRefs.current[`batch-${rowKey}`] = el)}
                                                            key={rowKey}
                                                            bg={isBatchHigh ? "blue.100" : (isChecked ? "blue.50/80" : "gray.50/40")}
                                                            _hover={{ bg: isBatchHigh ? "blue.100" : (isChecked ? "blue.100/80" : "gray.100/50") }}
                                                            borderLeft={isChecked ? "3px solid #3182CE" : "3px solid transparent"}
                                                            transition="background-color 0.2s"
                                                        >
                                                            <Td py={1} px={1} />
                                                            <Td py={1} px={1} onClick={(e) => e.stopPropagation()} textAlign="center">
                                                                <Checkbox
                                                                    size="sm"
                                                                    isChecked={isChecked}
                                                                    isDisabled={viewOnly || Number(batchPending) <= 0}
                                                                    cursor={viewOnly || Number(batchPending) <= 0 ? "not-allowed" : "pointer"}
                                                                    onChange={(e) => {
                                                                        e.stopPropagation();
                                                                        handleCheckboxChange(rowKey, e.target.checked);
                                                                    }}
                                                                    onClick={(e) => e.stopPropagation()}
                                                                    onKeyDown={(e) => {
                                                                        if (e.key === 'Enter') {
                                                                            e.preventDefault();
                                                                            e.stopPropagation();
                                                                            handleCheckboxChange(rowKey, !isChecked);
                                                                        }
                                                                    }}
                                                                />
                                                            </Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400" fontWeight="bold">↳</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400">—</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400">—</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400">—</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400">—</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="gray.400">—</Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} color="blue.600" fontWeight="semibold">
                                                                {batchName || "-"}
                                                            </Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} whiteSpace="nowrap" fontWeight="semibold" color="gray.700">
                                                                {cleanValue(batchQty)}
                                                            </Td>
                                                            <Td
                                                                fontSize="0.85rem"
                                                                py={1}
                                                                px={2}
                                                                whiteSpace="nowrap"
                                                                color={Number(batchPending) > 0 ? "orange.600" : "gray.500"}
                                                                fontWeight="semibold"
                                                            >
                                                                {batchPending !== undefined && batchPending !== null
                                                                    ? Number(batchPending)
                                                                    : "-"}
                                                            </Td>
                                                            <Td fontSize="0.85rem" py={1} px={2} colSpan={specCellsCount} color="gray.400" textAlign="center" fontWeight="bold">—</Td>
                                                        </Tr>
                                                    );
                                                })}
                                            </React.Fragment>
                                        );
                                    })}
                                    {productGroups.length === 0 && (
                                        <Tr>
                                            <Td colSpan={30} textAlign="center" py={5} fontSize="0.75rem" color="gray.500">
                                                No artworks found
                                            </Td>
                                        </Tr>
                                    )}
                                </Tbody>
                            </Table>
                        </Box>

 {serverSide && (
                            <Flex
                                flexShrink={0}
                                justify="space-between"
                                align="center"
                                px={2}
                                py={2}
                                border="1px solid #E2E8F0"
                                borderRadius="lg"
                                bg="gray.50"
                                wrap="wrap"
                                gap={2}
                            >
                                <HStack spacing={3}>
                                    <Text fontSize="xs" color="gray.600" whiteSpace="nowrap">
                                        {loading ? (
                                            <Text as="span" color="blue.600">Loading…</Text>
                                        ) : (
                                            <>Total <Text as="span" fontWeight="bold" color="gray.800">{pagination.total}</Text> records</>
                                        )}
                                    </Text>
                                    <HStack spacing={1}>
                                        <Text fontSize="xs" color="gray.600">Rows:</Text>
                                        <Select
                                            size="xs"
                                            value={pageSize}
                                            onChange={(e) => {
                                                setPageSize(Number(e.target.value));
                                                setPage(1);
                                            }}
                                            w="80px"
                                            bg="white"
                                        >
                                            {[10, 15, 30, 50, 100].map((n) => (
                                                <option key={n} value={n}>{n}</option>
                                            ))}
                                        </Select>
                                    </HStack>
                                </HStack>
                                <HStack spacing={1} flexWrap="wrap">
                                    <Tooltip label="Previous page">
                                        <IconButton
                                            aria-label="Previous page"
                                            icon={<ArrowLeft boxSize={3.5} />}
                                            size="xs"
                                            isDisabled={page <= 1 || loading}
                                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                                        />
                                    </Tooltip>
                                    {(() => {
                                        const tp = Math.max(1, pagination.totalPages || 1);
                                        const cp = Math.min(Math.max(1, page), tp);
                                        const pages = new Set([1, tp, cp - 2, cp - 1, cp, cp + 1, cp + 2]);
                                        const arr = Array.from(pages).filter((n) => n >= 1 && n <= tp).sort((a, b) => a - b);
                                        const out = [];
                                        let prev = 0;
                                        arr.forEach((n, idx) => {
                                            if (prev > 0 && n - prev > 1) {
                                                out.push(
                                                    <Text key={`gap-${idx}`} px={1} fontSize="xs" color="gray.400">…</Text>
                                                );
                                            }
                                            out.push(
                                                <Button
                                                    key={n}
                                                    size="xs"
                                                    minW="28px"
                                                    variant={n === cp ? "solid" : "ghost"}
                                                    colorScheme={n === cp ? "blue" : "gray"}
                                                    isDisabled={loading}
                                                    onClick={() => setPage(n)}
                                                >
                                                    {n}
                                                </Button>
                                            );
                                            prev = n;
                                        });
                                        return out;
                                    })()}
                                    <Tooltip label="Next page">
                                        <IconButton
                                            aria-label="Next page"
                                            icon={<ArrowRight boxSize={3.5} />}
                                            size="xs"
                                            isDisabled={page >= (pagination.totalPages || 1) || loading}
                                            onClick={() => setPage((p) => Math.min(pagination.totalPages || 1, p + 1))}
                                        />
                                    </Tooltip>
                                </HStack>
                            </Flex>
                        )}
                    </VStack>
                </ModalBody>
                <ModalFooter py={3} px={5} borderTop="1px solid" borderColor="gray.100" bg="gray.50" borderBottomRadius="xl" flexShrink={0}>
                    {selectionError && tempSelected.length === 0 && <Text color="red.500" fontSize="xs" mr={3}>{selectionError}</Text>}
                    <Button variant="ghost" size="sm" mr={3} onClick={onClose} borderRadius="md">
                        Cancel
                    </Button>
                    {!viewOnly && (
                        <Button colorScheme="blue" size="sm" onClick={handleConfirm} borderRadius="md" boxShadow="sm">
                            Confirm selection ({selectionCountLabel})
                        </Button>
                    )}
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
};

export default ArtworkSelectionModal;
