/**
 * Quote comparison for an RFQ (UI standard §1–§2): one grid, items down the side, one column per supplier.
 * Suppliers run cheapest first (complete quotes first); the cheapest complete quote is tagged "Lowest"
 * (same rule as the supplier responses panel, utils/quoteCompare.js). Footer rows carry the totals, lead
 * time, validity and coverage. Colour only for meaning: Lowest (green), alternate spec (amber),
 * expired (red), selected (brand).
 */
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supplierTermsService } from "../../../api/services/inventoryModule.service";
import {
  Box,
  Button,
  Flex,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  HStack,
  IconButton,
  Input,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Table,
  Tbody,
  Td,
  Text,
  Textarea,
  Th,
  Thead,
  Tooltip,
  Tr,
  useDisclosure,
} from "@chakra-ui/react";
import {
  alternateSpecText,
  awardFigures,
  awardText,
  chargesOf,
  daysText,
  findQuoteItem,
  formatMoney,
  grandTotalOf,
  isLineQuoted,
  isLowestQuote,
  isQuoteComplete,
  isQuoteExpired,
  itemsQuotedCount,
  leadTimeText,
  lowestCompleteTotal,
  requestedSpecLine,
  quoteTaxLine,
  sortQuotesForCompare,
  validUntilText,
} from "../utils/quoteCompare.js";
import { formatNumber, formatQty, inStockWords } from "../../../shared/doc/format.js";
import { liveHintsOf } from "../utils/quotationReview.js";
import { FiMoreVertical } from "react-icons/fi";

const ITEM_COL_W = { base: "180px", md: "260px" };
const SUPPLIER_COL_MIN_W = "184px";

// The name it quoted under (the quote's own copy, sent as supplierName), else the master's
const supplierNameOf = (quote) => quote.supplierName || quote.supplier?.supplierName || quote.vendor?.vendorName || "Unknown supplier";

// Sticky first column (stays put while the supplier columns scroll)
const stickyCell = {
  position: "sticky",
  left: 0,
  zIndex: 1,
  minW: ITEM_COL_W,
  maxW: ITEM_COL_W,
  w: ITEM_COL_W,
  boxShadow: "inset -1px 0 0 var(--chakra-colors-border-default)",
};

const Tag = ({ children, bg, color }) => (
  <Box as="span" display="inline-flex" alignItems="center" h="20px" px={2} borderRadius="full" bg={bg} color={color} fontSize="xs" fontWeight="normal" whiteSpace="nowrap">
    {children}
  </Box>
);

export default function QuoteComparisonTable({
  quotes = [],
  rfqItems = [],
  selectedQuoteId,
  onSelectQuote,
  // Split award (#13): onAwardSplit(awards, reason) with awards = [{ rfqItemIndex, quoteId, quantity }]
  onAwardSplit,
  // Quotation validity (#12): onQuoteAction('request_extension' | 'extend', quote); shown when given (Reopen for revision removed 2026-10-23)
  onQuoteAction,
  // Remove a recorded quotation (before a supplier is selected): onRemoveQuote(quote); shown when given
  onRemoveQuote,
  // Undo the selection (no PO made yet): "Undo selection…" in the ⋮ menu of a selected supplier (user request 2026-10-23)
  onUndoSelection,
  isSelectable = true,
  saving = false,
  // Saved awards of the RFQ ([{ rfqItemIndex, quote, quantity }]): with a split, every awarded supplier is marked
  awards = [],
  // Quotation Review: `quotes` are the figures frozen when the RFQ was sent for review; liveQuotes are the quotations
  // now. Where a live figure differs, a small "now: …" hint shows under the frozen one (point-in-time rule)
  liveQuotes = null,
}) {
  const selectionModal = useDisclosure();
  const [pendingQuoteId, setPendingQuoteId] = useState(null);
  const [selectionReason, setSelectionReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  // A selection is being saved: every Select button waits for it
  const [selecting, setSelecting] = useState(false);
  const busy = selecting || saving;
  // Once a winner is chosen there is nothing left to select
  const canSelect = isSelectable && !selectedQuoteId;
  // Split award mode: award quantities typed per supplier per line, keyed "index:quoteId"
  const [splitting, setSplitting] = useState(false);
  const [awardQty, setAwardQty] = useState({});
  const awardOf = (index, quoteId) => Number(awardQty[`${index}:${quoteId}`]) || 0;
  // What is wrong with one typed award quantity (shown under its box), or ""
  const awardInputProblem = (index, quote, rfqItem, line) => {
    const raw = awardQty[`${index}:${quote._id}`];
    if (raw === undefined || raw === "") return "";
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0) return "Enter 0 or more";
    if (qty === 0) return "";
    const quoted = Number(line?.quotedQty ?? rfqItem.quantity);
    const asked = Number(rfqItem.quantity) || 0;
    if (Number.isFinite(quoted) && qty > quoted + 1e-9) return `Max ${formatNumber(quoted)}: quoted only ${formatNumber(quoted)}`;
    if (qty > asked + 1e-9) return `Max ${formatNumber(asked)}: the RFQ asks ${formatNumber(asked)}`;
    return "";
  };
  const lineAwardTotal = (index) => quotes.reduce((t, q) => t + awardOf(index, q._id), 0);
  // What was awarded and saved, per line and quote: awarded as decided (frozen), ordered = on the PO now
  const savedAwardOf = (index, quoteId) => awardFigures(awards, index, quoteId);
  const awardedQuoteIds = new Set(awards.map((a) => String(a.quote?._id || a.quote)));

  // Supplier columns: complete quotes first, cheapest first; "Lowest" = cheapest complete quote
  // Vendor rating (#23): on time, quality, price, derived from receipts and awards
  const supplierIds = useMemo(() => [...new Set(quotes.map((q) => String(q.supplier?._id || q.supplier || "")).filter(Boolean))], [quotes]);
  const rating = useQuery({
    queryKey: ["inventory", "supplierTerms", "rating", supplierIds.join(",")],
    queryFn: async ({ signal }) => (await supplierTermsService.rating(supplierIds, { signal }))?.data ?? {},
    enabled: supplierIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const columns = useMemo(() => {
    const lowestTotal = lowestCompleteTotal(quotes, rfqItems);
    return sortQuotesForCompare(quotes, rfqItems).map((quote) => {
      const itemsQuoted = itemsQuotedCount(quote, rfqItems);
      return {
        quote,
        name: supplierNameOf(quote),
        // From the basis the quote was priced on (frozen when recorded), not the supplier master today
        taxLine: quoteTaxLine(quote),
        itemsQuoted,
        // Every line priced for its full RFQ quantity (the same rule as "Lowest" and the frozen review sheet): a quote
        // that prices every line but for less than asked is not complete
        isComplete: isQuoteComplete(quote, rfqItems),
        isLowest: isLowestQuote(quote, lowestTotal, rfqItems),
        isExpired: isQuoteExpired(quote.validUntil),
        isSelected: (!!selectedQuoteId && selectedQuoteId === quote._id) || awardedQuoteIds.has(String(quote._id)),
        hints: liveQuotes ? liveHintsOf(quote, liveQuotes, rfqItems) : null,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotes, rfqItems, selectedQuoteId, awards, liveQuotes]);

  // Rows: one per RFQ line, with each supplier's line and the lowest rate among them
  const rows = useMemo(
    () =>
      rfqItems.map((rfqItem, index) => {
        const lines = columns.map(({ quote }) => findQuoteItem(quote, index, rfqItem));
        const rates = lines.filter(isLineQuoted).map((line) => Number(line.rate));
        const gsts = new Set(lines.filter(isLineQuoted).map((line) => Number(line.gstPercent ?? 18)));
        return {
          rfqItem,
          index,
          lines,
          // "Lowest rate" means something only when two or more suppliers priced the item
          lowestRate: rates.length > 1 ? Math.min(...rates) : null,
          // GST % is shown in the cells only when the suppliers differ on it
          gstDiffers: gsts.size > 1,
        };
      }),
    [rfqItems, columns]
  );

  const showCharges = columns.some(({ quote }) => chargesOf(quote) > 0);
  // Why a quote is not complete: lines left unpriced ("1 of 2 items"), else every line priced but for less than asked
  const shortOfText = (col) => (col.itemsQuoted < rfqItems.length ? `${col.itemsQuoted} of ${rfqItems.length} items` : "Part quantity");

  const handleSelectClick = (quoteId) => {
    if (busy || !canSelect) return;
    setPendingQuoteId(quoteId);
    setSelectionReason("");
    setReasonError("");
    selectionModal.onOpen();
  };

  const handleConfirmSelection = async () => {
    if (busy) return;
    if (!selectionReason.trim()) {
      setReasonError(pendingQuoteId === "split" ? "Enter the reason for splitting the award." : "Enter the reason for choosing this supplier.");
      return;
    }

    setSelecting(true);
    try {
      if (pendingQuoteId === "split") {
        const awards = [];
        rfqItems.forEach((_, index) => quotes.forEach((q) => {
          const quantity = awardOf(index, q._id);
          if (quantity > 0) awards.push({ rfqItemIndex: index, quoteId: q._id, quantity });
        }));
        await onAwardSplit(awards, selectionReason.trim());
      } else {
        await onSelectQuote(pendingQuoteId, selectionReason.trim());
      }
    } finally {
      setSelecting(false);
      selectionModal.onClose();
      setPendingQuoteId(null);
      setSelectionReason("");
    }
  };

  // Split award: every typed quantity within what that supplier quoted, and per line not above the RFQ
  const splitProblems = useMemo(() => {
    if (!splitting) return [];
    const problems = [];
    let any = false;
    rfqItems.forEach((rfqItem, index) => {
      quotes.forEach((q) => {
        const raw = awardQty[`${index}:${q._id}`];
        if (raw !== undefined && raw !== "" && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) problems.push(`${rfqItem.itemName}: ${supplierNameOf(q)}: enter 0 or more`);
        const qty = awardOf(index, q._id);
        if (qty <= 0) return;
        any = true;
        const line = findQuoteItem(q, index, rfqItem);
        if (!isLineQuoted(line)) problems.push(`${rfqItem.itemName}: ${supplierNameOf(q)} did not quote it`);
        else if (qty > Number(line.quotedQty) + 1e-9) problems.push(`${rfqItem.itemName}: ${supplierNameOf(q)} quoted only ${formatNumber(line.quotedQty)}`);
      });
      if (lineAwardTotal(index) > Number(rfqItem.quantity) + 1e-9) problems.push(`${rfqItem.itemName}: awards add up to ${formatNumber(lineAwardTotal(index))}, more than the ${formatNumber(rfqItem.quantity)} asked`);
    });
    if (!any) problems.push("Enter the quantity each supplier gets on at least one line");
    return problems;
  }, [splitting, awardQty, quotes, rfqItems]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSplitClick = () => {
    if (busy || splitProblems.length) return;
    setPendingQuoteId("split");
    setSelectionReason("");
    setReasonError("");
    selectionModal.onOpen();
  };

  const pending = columns.find((c) => c.quote._id === pendingQuoteId);
  const pendingIsSplit = pendingQuoteId === "split";
  const splitSummary = pendingIsSplit
    ? columns.filter((c) => rfqItems.some((_, i) => awardOf(i, c.quote._id) > 0)).map((c) => `${c.name}: ${rfqItems.map((it, i) => (awardOf(i, c.quote._id) > 0 ? `${formatNumber(awardOf(i, c.quote._id))} ${it.unit || ""}`.trim() : null)).filter(Boolean).join(", ")}`)
    : [];

  if (!quotes.length) {
    return (
      <Text fontSize="sm" color="fg.subtle" py={2}>
        No quotes yet. Quotes appear here as suppliers respond.
      </Text>
    );
  }

  // ---------------------------------------------------------------- cells

  const renderHeader = (col) => (
    <Th
      key={col.quote._id}
      minW={SUPPLIER_COL_MIN_W}
      maxW="240px"
      h="auto"
      py={2}
      px={3}
      verticalAlign="top"
      textAlign="right"
      bg="white"
      borderBottom="1px solid"
      borderBottomColor="border.default"
      boxShadow={col.isSelected ? "inset 0 2px 0 var(--chakra-colors-brand-500)" : undefined}
    >
      <Flex direction="column" align="flex-end" gap={1} minH="100%">
        <Tooltip label={col.name} openDelay={400}>
          <Text fontSize="sm" fontWeight="medium" color="fg.heading" whiteSpace="normal" noOfLines={2} textAlign="right" wordBreak="break-word">
            {col.name}
          </Text>
        </Tooltip>
        {(() => {
          const r = rating.data?.[String(col.quote.supplier?._id || col.quote.supplier || "")];
          if (!r || r.score == null) return null;
          return (
            <Tooltip label={`On time ${r.onTimePct ?? "—"}% · Quality ${r.qualityPct ?? "—"}% · Price ${r.pricePct ?? "—"}% (${r.deliveries} deliveries)`} openDelay={300}>
              <Text fontSize="xs" color={r.score >= 85 ? "green.600" : r.score >= 70 ? "orange.600" : "red.600"} whiteSpace="nowrap">Rating {r.score} (as of today)</Text>
            </Tooltip>
          );
        })()}
        {col.taxLine && (
          <Tooltip label="GST basis the quotation was priced on (when it was recorded)" openDelay={400}>
            <Text fontSize="xs" color="fg.subtle" whiteSpace="normal">
              {col.taxLine}
            </Text>
          </Tooltip>
        )}
        {col.hints?.removed && (
          <Text fontSize="xs" color="notice.orange.fg" whiteSpace="normal" textAlign="right">now: removed from the RFQ</Text>
        )}
        <HStack spacing={2} justify="flex-end" flexWrap="wrap" minH="24px">
          {col.isExpired && <Tag bg="indicator.red.bg" color="red.600">Expired</Tag>}
          {(onQuoteAction || onRemoveQuote || (onUndoSelection && col.isSelected)) && (
            <Menu placement="bottom-end" isLazy>
              <MenuButton as={IconButton} icon={<FiMoreVertical />} size="xs" variant="ghost" aria-label={`Actions for ${col.name}'s quotation`} />
              <MenuList fontSize="sm">
                {onUndoSelection && col.isSelected && (
                  <MenuItem color="orange.600" onClick={onUndoSelection}>Undo selection…</MenuItem>
                )}
                {onQuoteAction && (
                  <>
                    <MenuItem onClick={() => onQuoteAction("request_extension", col.quote)}>Ask to extend validity (email)</MenuItem>
                    <MenuItem onClick={() => onQuoteAction("extend", col.quote)}>Record a confirmed extension…</MenuItem>
                  </>
                )}
                {onRemoveQuote && !col.isSelected && (
                  <MenuItem color="red.600" onClick={() => onRemoveQuote(col.quote)}>Remove quotation…</MenuItem>
                )}
              </MenuList>
            </Menu>
          )}
          {col.isSelected ? (
            <Tag bg="brand.50" color="brand.600">Selected</Tag>
          ) : (
            <>
              {col.isLowest && <Tag bg="indicator.green.bg" color="indicator.green.fg">Lowest</Tag>}
              {!col.isComplete && (
                <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">
                  {shortOfText(col)}
                </Text>
              )}
              {/* Its award was withdrawn when its PO was cancelled (released RFQ): it cannot be selected again */}
              {col.quote.awardWithdrawn?.at && <Tag bg="indicator.gray.bg" color="indicator.gray.fg" title={col.quote.awardWithdrawn.reason || undefined}>Award withdrawn</Tag>}
              {canSelect && !col.isExpired && !col.quote.awardWithdrawn?.at && (
                <Button
                  size="xs"
                  variant={col.isLowest ? "primary" : "secondary"}
                  onClick={() => handleSelectClick(col.quote._id)}
                  isLoading={busy && pendingQuoteId === col.quote._id}
                  isDisabled={busy}
                >
                  Select
                </Button>
              )}
            </>
          )}
        </HStack>
      </Flex>
    </Th>
  );

  const renderCell = (row, line, col) => {
    const { rfqItem } = row;
    const key = col.quote._id;
    if (!isLineQuoted(line)) {
      return (
        <Td key={key} px={3} py={2} textAlign="right" verticalAlign="top">
          <Text fontSize="sm" color="fg.placeholder">Not quoted</Text>
          {line?.remarks && (
            <Text fontSize="xs" color="fg.subtle" noOfLines={2} whiteSpace="normal">{line.remarks}</Text>
          )}
        </Td>
      );
    }
    const rate = Number(line.rate);
    const isBest = row.lowestRate !== null && rate === row.lowestRate;
    const qty = Number(line.quotedQty ?? rfqItem.quantity);
    const amount = Number(line.amount) || qty * rate;
    const requested = Number(rfqItem.quantity);
    const qtyDiffers = Number.isFinite(qty) && Number.isFinite(requested) && requested > 0 && qty !== requested;
    const alt = alternateSpecText(line, rfqItem);
    const lead = line.deliveryDays !== null && line.deliveryDays !== undefined && line.deliveryDays !== "" ? daysText(line.deliveryDays) : "";
    const meta = [formatMoney(amount), lead].filter(Boolean).join(" · ");

    return (
      <Td key={key} px={3} py={2} textAlign="right" verticalAlign="top">
        <Text fontSize="sm" color="fg.heading" fontWeight={isBest ? "semibold" : "normal"} sx={{ fontVariantNumeric: "tabular-nums" }}>
          {formatMoney(rate)}
        </Text>
        {col.hints?.rate(row.index) && (
          <Text fontSize="xs" color="notice.orange.fg" whiteSpace="nowrap" data-testid="live-hint" sx={{ fontVariantNumeric: "tabular-nums" }}>
            {col.hints.rate(row.index)}
          </Text>
        )}
        <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap" sx={{ fontVariantNumeric: "tabular-nums" }}>
          {meta}
        </Text>
        {qtyDiffers && (
          <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">
            Qty {formatNumber(qty)} of {formatNumber(requested)}
          </Text>
        )}
        {/* Split or part award: how much of this line this supplier got */}
        {/* "Awarded 60 (ordered 50)": the award as decided, beside what its PO orders now */}
        {(() => {
          const award = savedAwardOf(row.index, key);
          if (!(award.awarded > 0) || !(awardedQuoteIds.size > 1 || award.awarded !== qty || (award.hasPo && award.ordered !== award.awarded))) return null;
          return (
            <Tooltip label="Awarded: the quantity when the supplier was selected. Ordered: on its purchase order now." openDelay={300}>
              <Text fontSize="xs" color="brand.600" fontWeight="medium" whiteSpace="nowrap" sx={{ fontVariantNumeric: "tabular-nums" }}>
                {awardText(award, rfqItem.unit)}
              </Text>
            </Tooltip>
          );
        })()}
        {row.gstDiffers && (
          <Text fontSize="xs" color="fg.subtle">GST {formatNumber(line.gstPercent ?? 18)}%</Text>
        )}
        {alt && (
          <Tooltip label={alt} openDelay={300}>
            <Text fontSize="xs" color="notice.yellow.fg" whiteSpace="normal" noOfLines={2} textAlign="right">
              {alt}
            </Text>
          </Tooltip>
        )}
        {splitting && (() => {
          const problem = awardInputProblem(row.index, col.quote, rfqItem, line);
          const cap = Math.min(qty, Number(rfqItem.quantity) || qty);
          return (
            <>
              <Input
                id={`award-${row.index}-${key}`}
                aria-label={`Award ${rfqItem.itemName} to ${supplierNameOf(col.quote)}`}
                size="xs"
                type="number"
                min={0}
                max={cap}
                mt={1}
                w="90px"
                ml="auto"
                textAlign="right"
                placeholder={`max ${formatNumber(cap)}`}
                value={awardQty[`${row.index}:${key}`] ?? ""}
                isInvalid={!!problem}
                errorBorderColor="red.500"
                onChange={(e) => setAwardQty((prev) => ({ ...prev, [`${row.index}:${key}`]: e.target.value }))}
                isDisabled={busy}
              />
              {problem && <Text fontSize="xs" color="red.600" whiteSpace="nowrap" role="alert">{problem}</Text>}
            </>
          );
        })()}
      </Td>
    );
  };

  // Footer rows: label + one value per supplier
  const footerRows = [
    { key: "subtotal", label: "Subtotal", value: (c) => formatMoney(c.quote.subtotal) },
    { key: "gst", label: "GST", value: (c) => formatMoney(c.quote.totalGst) },
    showCharges && {
      key: "charges",
      label: "Charges",
      value: (c) => (chargesOf(c.quote) > 0 ? formatMoney(chargesOf(c.quote)) : "—"),
      tip: (c) => {
        const parts = [
          ["Freight", c.quote.freightCharges],
          ["Packing", c.quote.packingCharges],
          ["Other", c.quote.otherCharges],
        ].filter(([, v]) => Number(v) > 0);
        return parts.length > 1 ? parts.map(([l, v]) => `${l} ${formatMoney(v)}`).join(" · ") : null;
      },
    },
    { key: "grand", label: "Grand total", value: (c) => formatMoney(grandTotalOf(c.quote)), strong: true, hint: (c) => c.hints?.grand },
    {
      // Delivered cost (#11): rate + share of freight / packing / other + GST that cannot be claimed back
      key: "landed",
      label: "Landed cost",
      value: (c) => (c.quote.landedTotal != null ? formatMoney(c.quote.landedTotal) : "—"),
      tip: (c) => (c.quote.itcEligible === false ? "No input tax credit from this supplier: its GST is part of the cost" : "Rate + share of charges; GST excluded (claimed back)"),
    },
    { key: "lead", label: "Lead time", value: (c) => leadTimeText(c.quote) || "—" },
    {
      key: "valid",
      label: "Valid until",
      value: (c) => (c.quote.validUntil ? `${validUntilText(c.quote.validUntil)}${c.isExpired ? " · expired" : ""}` : "—"),
      color: (c) => (c.isExpired ? "red.600" : undefined),
      hint: (c) => c.hints?.valid,
    },
    { key: "items", label: "Items quoted", value: (c) => `${c.itemsQuoted} of ${rfqItems.length}` },
  ].filter(Boolean);

  const splitTotals = rfqItems.map((rfqItem, index) => ({ index, total: lineAwardTotal(index), asked: Number(rfqItem.quantity) || 0 }));

  return (
    <Box>
      {canSelect && onAwardSplit && quotes.length > 1 && (
        <Flex justify="space-between" align="center" gap={3} mb={2} flexWrap="wrap">
          <Text fontSize="xs" color="fg.subtle">
            {splitting
              ? "Type the quantity each supplier gets on each line. A line may be awarded in part; the rest stays to buy on the MR."
              : "One supplier for everything: Select. Several suppliers on the same line (capacity, two sources): Split award."}
          </Text>
          <HStack spacing={2}>
            {splitting ? (
              <>
                <Button size="xs" variant="secondary" onClick={() => { setSplitting(false); setAwardQty({}); }} isDisabled={busy}>Cancel split</Button>
                <Tooltip label={splitProblems[0] || ""} isDisabled={!splitProblems.length} hasArrow>
                  <Box as="span">
                    <Button size="xs" variant="primary" onClick={handleSplitClick} isDisabled={busy || !!splitProblems.length}>Award split</Button>
                  </Box>
                </Tooltip>
              </>
            ) : (
              <Button size="xs" variant="secondary" onClick={() => setSplitting(true)} isDisabled={busy}>Split award</Button>
            )}
          </HStack>
        </Flex>
      )}
      {splitting && Object.values(awardQty).some((v) => v !== "" && v !== undefined) && splitProblems.length > 0 && (
        <Box mb={2} px={3} py={2} borderRadius="md" bg="notice.red.bg" color="notice.red.fg" fontSize="sm" role="alert" data-testid="split-problems">
          <Text fontWeight="medium">Fix before awarding:</Text>
          {splitProblems.map((p) => <Text key={p}>• {p}</Text>)}
        </Box>
      )}
      <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="lg">
        <Table size="sm" variant="simple" sx={{ borderCollapse: "separate", borderSpacing: 0 }}>
          <Thead>
            <Tr>
              <Th {...stickyCell} zIndex={2} h="auto" py={2} px={3} verticalAlign="bottom" bg="white" borderBottom="1px solid" borderBottomColor="border.default">
                <Text fontSize="xs" color="fg.subtle">Item</Text>
              </Th>
              {columns.map(renderHeader)}
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((row) => (
              <Tr key={row.index}>
                <Td {...stickyCell} bg="white" px={3} py={2} verticalAlign="top">
                  <Flex direction={{ base: "column", md: "row" }} justify="space-between" gap={{ base: 0, md: 3 }} align="flex-start">
                    <Box minW={0}>
                      <Text fontSize="sm" fontWeight="medium" color="fg.default" whiteSpace="normal" wordBreak="break-word">
                        {row.rfqItem.itemName || "Item"}
                        {inStockWords(row.rfqItem) && <Text as="span" fontSize="xs" color="gray.500" fontWeight="normal" ml={2}>{formatQty(row.rfqItem.quantity, row.rfqItem.unit)} {inStockWords(row.rfqItem)}</Text>}
                      </Text>
                      {splitting && (
                        <Text fontSize="xs" color={splitTotals[row.index].total > splitTotals[row.index].asked + 1e-9 ? "red.600" : splitTotals[row.index].total > 0 && splitTotals[row.index].total < splitTotals[row.index].asked ? "orange.600" : "fg.subtle"} fontWeight={splitTotals[row.index].total > splitTotals[row.index].asked + 1e-9 ? "semibold" : "normal"} sx={{ fontVariantNumeric: "tabular-nums" }}>
                          Awarded {formatNumber(splitTotals[row.index].total)} of {formatNumber(splitTotals[row.index].asked)}
                          {splitTotals[row.index].total > splitTotals[row.index].asked + 1e-9 ? `: ${formatNumber(splitTotals[row.index].total - splitTotals[row.index].asked)} too many` : ""}
                          {splitTotals[row.index].total > 0 && splitTotals[row.index].total < splitTotals[row.index].asked ? ` · ${formatNumber(splitTotals[row.index].asked - splitTotals[row.index].total)} stays on the MR` : ""}
                        </Text>
                      )}
                      {requestedSpecLine(row.rfqItem) && (
                        <Text fontSize="xs" color="fg.subtle" whiteSpace="normal">
                          {/* wrap between parts only ("30 × 20 in" stays on one line) */}
                          {requestedSpecLine(row.rfqItem).split(" · ").map((part, i) => (
                            <Fragment key={i}>
                              {i > 0 && " · "}
                              <Box as="span" whiteSpace="nowrap">{part}</Box>
                            </Fragment>
                          ))}
                        </Text>
                      )}
                    </Box>
                    <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap" pt={{ base: 0, md: "2px" }} sx={{ fontVariantNumeric: "tabular-nums" }}>
                      {/* The unit as written everywhere else ("100 Kg", "1,750 Sheets") */}
                      {formatQty(row.rfqItem.quantity, row.rfqItem.unit)}
                    </Text>
                  </Flex>
                </Td>
                {columns.map((col, i) => renderCell(row, row.lines[i], col))}
              </Tr>
            ))}

            {footerRows.map((f, fi) => (
              <Tr key={f.key}>
                <Td
                  {...stickyCell}
                  bg="white"
                  px={3}
                  py={2}
                  borderTop={fi === 0 ? "1px solid" : undefined}
                  borderTopColor="border.strong"
                  borderBottom={fi === footerRows.length - 1 ? "none" : undefined}
                >
                  <Text fontSize="sm" color={f.strong ? "fg.heading" : "fg.subtle"} fontWeight={f.strong ? "semibold" : "normal"}>
                    {f.label}
                  </Text>
                </Td>
                {columns.map((col) => {
                  const tip = f.tip?.(col);
                  const hint = f.hint?.(col);
                  const text = (
                    <Text
                      fontSize="sm"
                      color={f.color?.(col) || (f.strong ? "fg.heading" : "fg.muted")}
                      fontWeight={f.strong ? "semibold" : "normal"}
                      whiteSpace="nowrap"
                      sx={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {f.value(col)}
                    </Text>
                  );
                  return (
                    <Td
                      key={col.quote._id}
                      bg="white"
                      px={3}
                      py={2}
                      textAlign="right"
                      borderTop={fi === 0 ? "1px solid" : undefined}
                      borderTopColor="border.strong"
                      borderBottom={fi === footerRows.length - 1 ? "none" : undefined}
                    >
                      {tip ? <Tooltip label={tip}><Box as="span" display="inline-block">{text}</Box></Tooltip> : text}
                      {hint && <Text fontSize="xs" color="notice.orange.fg" whiteSpace="nowrap" data-testid="live-hint" sx={{ fontVariantNumeric: "tabular-nums" }}>{hint}</Text>}
                    </Td>
                  );
                })}
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>

      {/* Selection reason (kept in the audit trail) */}
      <Modal isOpen={selectionModal.isOpen} onClose={() => !busy && selectionModal.onClose()} size="md">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>{pendingIsSplit ? "Award split" : "Select supplier"}</ModalHeader>
          <ModalCloseButton isDisabled={busy} />
          <ModalBody>
            {pendingIsSplit && (
              <Box border="1px solid" borderColor="border.default" borderRadius="lg" px={3} py={2} mb={4}>
                {splitSummary.map((line) => (
                  <Text key={line} fontSize="sm" color="fg.heading">{line}</Text>
                ))}
                <Text fontSize="xs" color="fg.subtle" mt={1}>One purchase order per supplier is created with "Create purchase order". Quantities not awarded stay to buy on the MR.</Text>
              </Box>
            )}
            {pending && (
              <Box border="1px solid" borderColor="border.default" borderRadius="lg" px={3} py={2} mb={4}>
                <Flex justify="space-between" gap={3} align="baseline">
                  <Text fontSize="sm" fontWeight="medium" color="fg.heading">{pending.name}</Text>
                  <Text fontSize="sm" fontWeight="semibold" color="fg.heading" whiteSpace="nowrap">
                    {formatMoney(grandTotalOf(pending.quote))}
                  </Text>
                </Flex>
                <Text fontSize="xs" color="fg.subtle">
                  {[
                    pending.isLowest ? "Lowest complete quote" : null,
                    !pending.isComplete ? `${shortOfText(pending)} quoted` : null,
                    leadTimeText(pending.quote) ? `Lead time ${leadTimeText(pending.quote)}` : null,
                  ].filter(Boolean).join(" · ")}
                </Text>
                {!pending.isLowest && columns.some((c) => c.isLowest) && (
                  <Text fontSize="xs" color="notice.orange.fg" mt={1}>
                    This is not the lowest quote. Say why it is the better choice.
                  </Text>
                )}
              </Box>
            )}

            <FormControl isRequired isInvalid={!!reasonError}>
              <FormLabel>Reason</FormLabel>
              <Textarea
                placeholder="For example: better quality, faster delivery, reliable supplier"
                value={selectionReason}
                onChange={(e) => {
                  setSelectionReason(e.target.value);
                  if (e.target.value.trim()) setReasonError("");
                }}
                rows={3}
              />
              {reasonError ? <FormErrorMessage>{reasonError}</FormErrorMessage> : <FormHelperText>Kept in the audit trail.</FormHelperText>}
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={selectionModal.onClose} isDisabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleConfirmSelection} isLoading={busy}>
              Select supplier
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
