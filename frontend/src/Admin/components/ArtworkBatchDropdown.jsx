import React, { useMemo, useState, useEffect, useRef } from "react";
import {
  Box,
  Button,
  Checkbox,
  Flex,
  IconButton,
  Input,
  Popover,
  PopoverBody,
  PopoverContent,
  PopoverTrigger,
  Text,
  VStack,
  Badge,
} from "@chakra-ui/react";
import { ChevronDownIcon, ChevronRightIcon } from "@chakra-ui/icons";
import {
  buildBatchEntriesFromArtworks,
  groupBatchEntriesByProduct,
  filterBatchEntries,
  batchesToSelectionKeys,
  buildSelectionPayload,
  computeGroupQtyTotals,
  getArtworkBatchCount,
  ARTWORK_SELECTION_SEARCH_PLACEHOLDER,
} from "../utils/artworkBatchGroups";

const ArtworkBatchDropdown = ({
  artWorks = [],
  selectedArtWorkBatches = [],
  onSelectionChange,
  isDisabled = false,
  isReadOnly = false,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const scrollContainerRef = useRef(null);
  const itemRefs = useRef({});

  const selectedKeys = useMemo(
    () => batchesToSelectionKeys(selectedArtWorkBatches),
    [selectedArtWorkBatches]
  );

  // Every batch of the artworks (unfiltered: a chosen batch hidden by the search still keeps its details)
  const batchEntries = useMemo(() => buildBatchEntriesFromArtworks(artWorks), [artWorks]);

  const productGroups = useMemo(() => {
    const filtered = filterBatchEntries(batchEntries, {
      searchTerm,
      tempSelected: selectedKeys,
    });
    return groupBatchEntriesByProduct(filtered);
  }, [batchEntries, searchTerm, selectedKeys]);

  const visibleItems = useMemo(() => {
    const items = [];
    productGroups.forEach((group) => {
      items.push({ type: "group", group, id: `group-${group.artWorkId}` });
      if (expandedIds.has(group.artWorkId)) {
        group.batches.forEach((batch) => {
          items.push({ type: "batch", group, batch, id: `batch-${batch.rowKey}` });
        });
      }
    });
    return items;
  }, [productGroups, expandedIds]);

  useEffect(() => {
    setHighlightedIndex(-1);
  }, [searchTerm, productGroups, expandedIds]);

  useEffect(() => {
    if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
      const itemId = visibleItems[highlightedIndex].id;
      const el = itemRefs.current[itemId];
      if (el && scrollContainerRef.current) {
        const container = scrollContainerRef.current;
        const top = el.offsetTop;
        const bottom = top + el.offsetHeight;
        if (top < container.scrollTop) {
          container.scrollTop = top;
        } else if (bottom > container.scrollTop + container.clientHeight) {
          container.scrollTop = bottom - container.clientHeight;
        }
      }
    }
  }, [highlightedIndex, visibleItems]);

  useEffect(() => {
    if (productGroups.length === 0) return;
    setExpandedIds((prev) => {
      const next = new Set(prev);
      productGroups.forEach((g) => {
        const hasSelected = g.batches.some((b) => selectedKeys.includes(b.rowKey));
        if (hasSelected) next.add(g.artWorkId);
      });
      return next;
    });
  }, [productGroups, selectedKeys]);

  const applySelection = (keys) => {
    if (isReadOnly || !onSelectionChange) return;
    onSelectionChange(buildSelectionPayload(keys, batchEntries));
  };

  const toggleBatch = (rowKey, checked) => {
    const hasKey = selectedKeys.includes(rowKey);
    let next;
    if (checked === true) next = hasKey ? selectedKeys : [...selectedKeys, rowKey];
    else if (checked === false) next = hasKey ? selectedKeys.filter((k) => k !== rowKey) : selectedKeys;
    else next = hasKey ? selectedKeys.filter((k) => k !== rowKey) : [...selectedKeys, rowKey];
    applySelection(next);
  };

  const toggleProduct = (group, checked) => {
    const groupKeys = group.batches.map((b) => b.rowKey);
    let next;
    if (checked) {
      next = Array.from(new Set([...selectedKeys, ...groupKeys]));
    } else {
      next = selectedKeys.filter((k) => !groupKeys.includes(k));
    }
    applySelection(next);
  };

  const toggleExpand = (artWorkId) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(artWorkId)) next.delete(artWorkId);
      else next.add(artWorkId);
      return next;
    });
  };

  const isProductFullySelected = (group) =>
    group.batches.length > 0 && group.batches.every((b) => selectedKeys.includes(b.rowKey));

  const isProductPartiallySelected = (group) =>
    group.batches.some((b) => selectedKeys.includes(b.rowKey)) && !isProductFullySelected(group);

  const isGroupHighlighted = (group) =>
    highlightedIndex >= 0 &&
    visibleItems[highlightedIndex]?.type === "group" &&
    visibleItems[highlightedIndex]?.group.artWorkId === group.artWorkId;

  const isBatchHighlighted = (batch) =>
    highlightedIndex >= 0 &&
    visibleItems[highlightedIndex]?.type === "batch" &&
    visibleItems[highlightedIndex]?.batch.rowKey === batch.rowKey;

  const handleKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.min(prev + 1, visibleItems.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
        const item = visibleItems[highlightedIndex];
        if (item.type === "group") {
          toggleProduct(item.group, !isProductFullySelected(item.group));
        } else if (item.type === "batch") {
          const isChecked = selectedKeys.includes(item.batch.rowKey);
          toggleBatch(item.batch.rowKey, !isChecked);
        }
      }
    } else if (e.key === "ArrowRight") {
      if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
        const item = visibleItems[highlightedIndex];
        if (item.type === "group" && !expandedIds.has(item.group.artWorkId)) {
          e.preventDefault();
          toggleExpand(item.group.artWorkId);
        }
      }
    } else if (e.key === "ArrowLeft") {
      if (highlightedIndex >= 0 && highlightedIndex < visibleItems.length) {
        const item = visibleItems[highlightedIndex];
        if (item.type === "group" && expandedIds.has(item.group.artWorkId)) {
          e.preventDefault();
          toggleExpand(item.group.artWorkId);
        }
      }
    }
  };

  return (
    <Popover placement="bottom-end" isLazy>
      {({ onClose, isOpen }) => (
        <>
          <PopoverTrigger>
            <IconButton
              aria-label="Show batches by product"
              icon={isOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
              size="sm"
              variant="ghost"
              h="100%"
              minW="28px"
              isDisabled={isDisabled || isReadOnly}
              onClick={(e) => e.stopPropagation()}
            />
          </PopoverTrigger>
          <PopoverContent w="420px" maxW="95vw" onClick={(e) => e.stopPropagation()}>
            <PopoverBody p={2} maxH="360px" overflowY="auto" ref={scrollContainerRef}>
              <VStack align="stretch" spacing={2}>
                <Input
                  size="xs"
                  placeholder={ARTWORK_SELECTION_SEARCH_PLACEHOLDER}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  onKeyDown={handleKeyDown}
                />
                {productGroups.length === 0 ? (
                  <Text fontSize="xs" color="gray.500" textAlign="center" py={3}>
                    No artwork batches found
                  </Text>
                ) : (
                  productGroups.map((group) => {
                    const expanded = expandedIds.has(group.artWorkId);
                    const { totalBatchQty, selectedPendingQty } = computeGroupQtyTotals(
                      group,
                      selectedKeys
                    );
                    const allBatchCount = getArtworkBatchCount(group);
                    const groupId = `group-${group.artWorkId}`;
                    return (
                      <Box
                        key={group.artWorkId}
                        border="1px solid"
                        borderColor="gray.200"
                        borderRadius="md"
                        overflow="hidden"
                      >
                        <Flex
                          ref={(el) => (itemRefs.current[groupId] = el)}
                          align="center"
                          gap={1}
                          px={2}
                          py={1.5}
                          bg={isGroupHighlighted(group) ? "blue.100" : "gray.50"}
                          _hover={{ bg: isGroupHighlighted(group) ? "blue.100" : "gray.100" }}
                        >
                          {allBatchCount > 1 ? (
                            <IconButton
                              aria-label={expanded ? "Collapse" : "Expand"}
                              icon={expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                              size="xs"
                              variant="ghost"
                              minW="22px"
                              h="22px"
                              onClick={() => toggleExpand(group.artWorkId)}
                            />
                          ) : (
                            <Box w="22px" h="22px" />
                          )}
                          <Checkbox
                            size="sm"
                            isChecked={isProductFullySelected(group)}
                            isIndeterminate={isProductPartiallySelected(group)}
                            isDisabled={isReadOnly}
                            onChange={(e) => toggleProduct(group, e.target.checked)}
                          />
                          <Box flex={1} minW={0}>
                            <Text fontSize="xs" fontWeight="semibold" noOfLines={1}>
                              {group.productName}
                            </Text>
                            <Text fontSize="0.65rem" color="gray.600">
                              Art: {group.artWorkNumber}
                              {(() => {
                                const pName =
                                  group.aw?.paperType?.name ||
                                  group.aw?.salesOrderBookingId?.paperType?.name ||
                                  (typeof group.aw?.paperType === "string" ? group.aw.paperType : null);
                                return pName ? ` · Paper: ${pName}` : "";
                              })()} · PO: {group.poNo}
                            </Text>
                          </Box>
                          <Badge fontSize="0.6rem" colorScheme="blue">
                            {allBatchCount} batch{allBatchCount === 1 ? "" : "es"}
                          </Badge>
                          <Text fontSize="0.65rem" color="#275B9B" fontWeight="semibold">
                            Batch Qty: {totalBatchQty > 0 ? totalBatchQty : "-"}
                          </Text>
                          <Text fontSize="0.65rem" color="orange.600" fontWeight="semibold">
                            Pending: {selectedPendingQty}
                          </Text>
                        </Flex>
                        {expanded && (
                          <VStack align="stretch" spacing={0} pl={8} pr={2} py={1} bg="white">
                            {group.batches.map((entry) => {
                              const isChecked = selectedKeys.includes(entry.rowKey);
                              const batchId = `batch-${entry.rowKey}`;
                              const isBatchHigh = isBatchHighlighted(entry);
                              return (
                                <Flex
                                  ref={(el) => (itemRefs.current[batchId] = el)}
                                  key={entry.rowKey}
                                  align="center"
                                  gap={2}
                                  py={1}
                                  px={1}
                                  borderRadius="sm"
                                  bg={isBatchHigh ? "blue.100" : (isChecked ? "blue.50" : undefined)}
                                  _hover={{ bg: isBatchHigh ? "blue.100" : (isChecked ? "blue.100" : "gray.50") }}
                                  cursor={isReadOnly ? "default" : "pointer"}
                                  onClick={() => {
                                    if (!isReadOnly) toggleBatch(entry.rowKey, !isChecked);
                                  }}
                                >
                                  <Checkbox
                                    size="sm"
                                    isChecked={isChecked}
                                    isDisabled={isReadOnly}
                                    pointerEvents="none"
                                  />
                                  <Text fontSize="xs" fontWeight="medium" flex={1}>
                                    {entry.batchName}
                                  </Text>
                                  <Text fontSize="0.65rem" color="gray.600">
                                    Qty: {entry.batchQty}
                                  </Text>
                                  <Text
                                    fontSize="0.65rem"
                                    color={
                                      Number(entry.batchPending) > 0 ? "orange.600" : "gray.500"
                                    }
                                    fontWeight="medium"
                                  >
                                    Pend:{" "}
                                    {entry.batchPending !== undefined &&
                                    entry.batchPending !== null
                                      ? Number(entry.batchPending)
                                      : "-"}
                                  </Text>
                                </Flex>
                              );
                            })}
                          </VStack>
                        )}
                      </Box>
                    );
                  })
                )}
                <Button size="xs" variant="ghost" onClick={onClose}>
                  Close
                </Button>
              </VStack>
            </PopoverBody>
          </PopoverContent>
        </>
      )}
    </Popover>
  );
};

export default ArtworkBatchDropdown;
