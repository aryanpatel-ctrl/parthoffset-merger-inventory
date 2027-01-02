/**
 * Stock Aging: every lot on hand with its age since receipt, in the standard buckets (0-30, 31-60, 61-90,
 * 91-180, over 180 days) and the capital each bucket locks. A lot's age counts from its first receipt (a return
 * or a top-up does not reset it). Flags lots past their expiry or re-test date, lots older than the re-test
 * threshold (setting stock_aging_retest_days) and lots in held bins (listed, but kept out of the buckets and total).
 * "As on" a past day: the lots as they stood at the end of that day, rebuilt from the stock ledger (quantity, value,
 * first receipt and bin name then), aged to that day. Empty = now.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Flex, HStack, Input, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { qk, getErrorMessage } from "../../../api/query";
import { inventoryReportsService } from "../../../api/services/inventoryModule.service";
import { formatDateForDisplay as formatDate, getTodayForInput } from "../../../utils/dateHelpers";
import { KPIGrid } from "../components";
import useInventoryEnums from "../hooks/useInventoryEnums";

const money = (v) => `₹${(Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const qty = (v) => (Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
// Bucket colours by age: the buckets themselves (keys, labels, limits) come from the server
const BUCKET_COLOR = (maxDays) => (maxDays === null || maxDays === undefined ? "red" : maxDays <= 60 ? "green" : "orange");

export default function StockAging() {
  const { options } = useInventoryEnums();
  const BUCKETS = options("agingBuckets").map((b) => ({ key: b.value, label: b.label, color: BUCKET_COLOR(b.maxDays) }));
  const bucketColor = (key) => BUCKETS.find((b) => b.key === key)?.color || "gray";
  const ITEM_TYPES = options("itemTypes");
  const [itemType, setItemType] = useState("");
  const [bucket, setBucket] = useState("");
  const [page, setPage] = useState(1);
  // "As on" a past day (from the stock ledger); empty = now
  const [asOf, setAsOf] = useState("");
  const params = { page, limit: 50, ...(itemType ? { itemType } : {}), ...(bucket ? { bucket } : {}), ...(asOf ? { asOf } : {}) };

  const query = useQuery({
    queryKey: [...qk.inventory.stock.all, "aging", params],
    queryFn: async ({ signal }) => (await inventoryReportsService.getStockAging(params, { signal }))?.data ?? null,
    keepPreviousData: true,
  });
  const report = query.data || { data: [], summary: { buckets: {}, totalLots: 0, totalValue: 0, flagged: {} }, pagination: { total: 0, pages: 1 } };
  const { summary } = report;
  const rows = report.data || [];
  const flagged = summary.flagged || {};

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <Box>
          <Text fontSize="lg" fontWeight="semibold">Stock aging {asOf ? `as on ${formatDate(asOf)}` : "(now)"}</Text>
          <Text fontSize="xs" color="fg.subtle">
            {asOf
              ? "The lots as they stood at the end of that day, from the stock ledger: quantity, value and age then. Bin names as they were then."
              : "How long each lot has been on the shelf, and the money it locks. Oldest first. Issue takes the lot expiring first, then the oldest."}
          </Text>
        </Box>
        <HStack spacing={2}>
          <HStack spacing={1}>
            <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">As on</Text>
            <Input size="sm" type="date" value={asOf} max={getTodayForInput()} onChange={(e) => { setAsOf(e.target.value); setPage(1); }} maxW="150px" aria-label="As on date" />
            {asOf && <Button size="xs" variant="ghost" onClick={() => { setAsOf(""); setPage(1); }}>Now</Button>}
          </HStack>
          <Select size="sm" value={itemType} onChange={(e) => { setItemType(e.target.value); setPage(1); }} placeholder="All item types" maxW="160px">
            {ITEM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
          <Select size="sm" value={bucket} onChange={(e) => { setBucket(e.target.value); setPage(1); }} placeholder="All ages" maxW="160px">
            {BUCKETS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </Select>
          <Button size="sm" variant="outline" onClick={() => query.refetch()} isLoading={query.isFetching}>Refresh</Button>
        </HStack>
      </Flex>

      <KPIGrid loading={query.isLoading} kpis={BUCKETS.map((b) => {
        const s = summary.buckets?.[b.key] || { lots: 0, quantity: 0, value: 0 };
        const scheme = s.value > 0 ? (b.color === "orange" ? "warn" : b.color) : "gray";
        return { key: b.key, label: b.label, value: money(s.value), subtext: `${s.lots} lot${s.lots === 1 ? "" : "s"} · ${qty(s.quantity)}`, colorScheme: scheme, onClick: () => { setBucket(bucket === b.key ? "" : b.key); setPage(1); } };
      })} />

      <HStack spacing={4} mt={3} fontSize="xs" color="fg.subtle" wrap="wrap">
        <Text>Total locked{asOf ? ` on ${formatDate(asOf)}` : " now"}: <b>{money(summary.totalValue)}</b> in {summary.totalLots} usable lots</Text>
        {flagged.expired > 0 && <Badge colorScheme="red">{flagged.expired} expired</Badge>}
        {flagged.retestDue > 0 && <Badge colorScheme="orange">{flagged.retestDue} re-test due</Badge>}
        {flagged.retestSuggested > 0 && <Badge colorScheme="yellow">{flagged.retestSuggested} older than {summary.retestDays} days: re-test</Badge>}
        {/* Held lots (quarantine / scrap / at vendor / in transit) are listed but not counted in the buckets or the total */}
        {flagged.held > 0 && (
          <Badge colorScheme="gray" title="Not usable stock: kept out of the age buckets and the total">
            {flagged.held} in held bins{summary.held ? ` · ${money(summary.held.value)}` : ""} (not in totals)
          </Badge>
        )}
      </HStack>

      {query.isError && <Text color="red.600" fontSize="sm" mt={3}>{getErrorMessage(query.error, "Could not load the stock aging report")}</Text>}

      <Box overflowX="auto" mt={4}>
        <Table size="sm" variant="simple">
          <Thead>
            <Tr><Th>Item</Th><Th>Batch</Th><Th>Bin</Th><Th>First received</Th><Th isNumeric>Age</Th><Th isNumeric>Qty</Th><Th isNumeric>Rate</Th><Th isNumeric>Value</Th><Th>Flags</Th></Tr>
          </Thead>
          <Tbody>
            {rows.length === 0 && !query.isLoading && (
              <Tr><Td colSpan={9}><Text fontSize="sm" color="fg.subtle" py={4} textAlign="center">No stock on hand{asOf ? ` on ${formatDate(asOf)}` : ""}{bucket || itemType ? " for this filter" : ""}.</Text></Td></Tr>
            )}
            {rows.map((r) => (
              <Tr key={String(r.stockId)}>
                <Td><Text fontSize="sm" fontWeight="medium">{r.itemName}</Text>{r.specification && <Text fontSize="xs" color="fg.subtle">{r.specification}</Text>}<Text fontSize="xs" color="fg.subtle">{r.itemType}{r.itemCode ? ` · ${r.itemCode}` : ""}</Text></Td>
                <Td>{r.batchNumber || "—"}</Td>
                <Td>{r.locationName || "—"}</Td>
                <Td>{r.since ? formatDate(r.since) : "—"}</Td>
                <Td isNumeric><Badge colorScheme={bucketColor(r.bucket)}>{r.ageDays} d</Badge></Td>
                <Td isNumeric>{qty(r.quantity)} {r.unit}</Td>
                <Td isNumeric>{money(r.rate)}</Td>
                <Td isNumeric>{money(r.value)}</Td>
                <Td>
                  <HStack spacing={1} wrap="wrap">
                    {r.expired && <Badge colorScheme="red">Expired {formatDate(r.expiryDate)}</Badge>}
                    {!r.expired && r.expiryDate && <Badge variant="outline">Expires {formatDate(r.expiryDate)}</Badge>}
                    {r.retestDue && <Badge colorScheme="orange">Re-test due</Badge>}
                    {r.retestSuggested && <Badge colorScheme="yellow">Re-test</Badge>}
                    {r.held && <Badge colorScheme="gray">Held</Badge>}
                  </HStack>
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      {report.pagination?.pages > 1 && (
        <HStack justify="flex-end" mt={3} spacing={2}>
          <Button size="xs" variant="outline" isDisabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <Text fontSize="xs">Page {page} of {report.pagination.pages}</Text>
          <Button size="xs" variant="outline" isDisabled={page >= report.pagination.pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </HStack>
      )}
    </Box>
  );
}
