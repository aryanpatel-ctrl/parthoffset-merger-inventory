import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Input, Select, Skeleton, Switch, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpGrid, ErpPageHead } from "../../../shared/erp";
import useInventoryEnums from "../hooks/useInventoryEnums";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };

/**
 * ERPNext's Stock Projected Qty report (BUILD-PLAN Phase 4; spec D, map-D WP2): per item its Actual Qty in hand, Reserved
 * Qty (held for approved job MRs), Ordered Qty (open POs), Requested Qty (RFQs and MRs still to buy), the qty jobs still
 * want, and the Projected Qty planning reads. The item type, a search, and the items with no figure shown or not
 */
export default function StockProjectedQty() {
  const types = useInventoryEnums().offered?.("itemTypes") ?? [];
  const [itemType, setItemType] = useState("paper");
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ itemType, ...(search ? { search } : {}), ...(all ? { all: "1" } : {}) }).toString();
      const res = await apiClient.get(`/inventory/reorder/projected-report?${q}`);
      setRows(res?.data ?? []);
      setError(null);
    } catch (e) { setError(e); }
  }, [itemType, search, all]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  if (error) return <LoadProblem error={error} onRetry={load} />;
  const options = types.length ? types : [{ value: "paper", label: "Paper" }, { value: "ink", label: "Ink" }, { value: "other", label: "Other" }];
  return (
    <Box bg="white" minH="100%">
      <Helmet><title>Stock Projected Qty | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Stock Projected Qty" subtitle="In hand, reserved, ordered, requested and projected, per item" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        <ErpCard p={{ base: 3, md: 4 }} mb={4}>
          <Flex gap={4} wrap="wrap" align="flex-end">
            <FormControl w="12rem"><FormLabel fontSize="xs" mb={1}>Item Type</FormLabel>
              <Select {...field} value={itemType} onChange={(e) => setItemType(e.target.value)}>
                {options.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </FormControl>
            <FormControl w="16rem"><FormLabel fontSize="xs" mb={1}>Item</FormLabel><Input {...field} placeholder="Search name or code" value={search} onChange={(e) => setSearch(e.target.value)} /></FormControl>
            <FormControl display="flex" alignItems="center" w="auto"><Switch size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)} mr={2} /><FormLabel fontSize="xs" mb={0}>Items with no figure too</FormLabel></FormControl>
            <Text fontSize="xs" color="fg.subtle" ml="auto">{rows ? `${rows.length} items` : ""}</Text>
          </Flex>
        </ErpCard>
        <ErpCard p={0}>
          {!rows ? <Skeleton h="200px" /> : (
            <ErpGrid testId="projected-rows" rows={rows} rowKey={(r) => r._id ?? r.itemId} empty="No item of this type has stock or is on order" columns={[
              { key: "itemCode", label: "Item Code" }, { key: "itemName", label: "Item Name", render: (r) => <>{r.itemName}{r.specification && <Text fontSize="xs" color="fg.subtle">{r.specification}</Text>}</> }, { key: "stockUom", label: "UOM" },
              { key: "actualQty", label: "Actual Qty", isNumeric: true, render: (r) => formatNumber(r.actualQty) },
              { key: "reservedQty", label: "Reserved Qty", isNumeric: true, render: (r) => formatNumber(r.reservedQty) },
              { key: "orderedQty", label: "Ordered Qty", isNumeric: true, render: (r) => formatNumber(r.orderedQty) },
              { key: "lateQty", label: "Late Qty", isNumeric: true, render: (r) => <span style={{ color: r.lateQty > 0 ? "#C53030" : undefined }}>{formatNumber(r.lateQty)}</span> },
              { key: "requestedQty", label: "Requested Qty", isNumeric: true, render: (r) => formatNumber(r.requestedQty) },
              { key: "wantedQty", label: "Reserved for Production", isNumeric: true, render: (r) => formatNumber(r.wantedQty) },
              { key: "projectedQty", label: "Projected Qty", isNumeric: true, render: (r) => <Text as="span" fontWeight="semibold" color={r.projectedQty < 0 ? "indicator.red.fg" : undefined}>{formatNumber(r.projectedQty)}</Text> },
            ]} />
          )}
        </ErpCard>
      </Box>
    </Box>
  );
}
