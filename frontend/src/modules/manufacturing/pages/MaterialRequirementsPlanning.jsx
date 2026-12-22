import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, Flex, FormControl, FormLabel, Input, Select, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpPageHead } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const ACTION_COLOR = { buy: "indicator.red.fg", expedite: "indicator.orange.fg", transfer: "indicator.blue.fg", wait_supply: "fg.muted", wait_approval: "fg.muted", covered: "indicator.green.fg" };
const idOf = (x) => x?._id ?? x?.id;

/**
 * ERPNext's Material Requirements Planning report (BUILD-PLAN Phase 4; spec D, map-D WP1): the latest planning run, one
 * row per material and need date with ERPNext's columns (Delivery Date, Release Date, Demand, Adhoc, Planned, In Hand,
 * PO Ordered, Safety Stock, Required, Min Order, Lead Time), the filters, Run Planning, and the Buy rows ticked made into
 * one Purchase Requisition that opens at once (ERPNext's Make Purchase / Work Order returned nothing). A proposal is
 * advice: nothing is bought by the run itself
 */
export default function MaterialRequirementsPlanning() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess } = useCustomToast();
  const { busy, act } = useDocAction();
  const [filters, setFilters] = useState({ fromDate: "", toDate: "", plant: "", itemType: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [ticked, setTicked] = useState([]);
  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
      const res = await apiClient.get(`/inventory/material-planning${q ? `?${q}` : ""}`);
      setData(res?.data ?? null);
      setError(null);
    } catch (e) { setError(e); }
  }, [filters]);
  useEffect(() => { load(); }, [load]);
  const rows = data?.proposals ?? [];
  const buyable = useMemo(() => rows.filter((r) => r.action === "buy" && r.status === "open"), [rows]);
  const mayRun = hasPermission("materialRequisition_create");
  const runPlanning = async () => {
    const out = await act(() => apiClient.post("/inventory/material-planning/run", {}), null, "Not planned");
    if (out) { showSuccess("Planning run", "The materials are worked out again from every open job, order and stock"); setTicked([]); load(); }
  };
  const requisition = async () => {
    const out = await act(() => apiClient.post("/inventory/material-planning/requisitions", { proposalIds: ticked }), null, "No requisition made");
    const made = out?.data;
    if (made) {
      showSuccess("Purchase Requisition made", `${made.number ?? "It"} is sent for approval`);
      setTicked([]);
      navigate(`/admin/inventory/material-requisition/${idOf(made)}`);
    }
  };
  if (error) return <LoadProblem error={error} onRetry={load} />;
  const toggle = (id) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  const set = (k, v) => setFilters((f) => ({ ...f, [k]: v }));
  return (
    <Box bg="white" minH="100%">
      <Helmet><title>Material Requirements Planning | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Material Requirements Planning"
        subtitle={data?.run ? `Last run ${formatDateTime(data.run.ranAt)} (${data.run.kind})` : "Not run yet"}
        primary={mayRun ? (ticked.length ? { label: `Make Purchase Requisition (${ticked.length})`, onClick: requisition, isLoading: busy } : { label: "Run Planning", onClick: runPlanning, isLoading: busy }) : undefined}
        secondary={mayRun && ticked.length ? [{ label: "Run Planning", onClick: runPlanning }] : []} busy={busy} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        <ErpCard p={{ base: 3, md: 4 }} mb={4}>
          <Flex gap={4} wrap="wrap" align="flex-end" data-testid="mrp-filters">
            <FormControl w="10rem"><FormLabel fontSize="xs" mb={1}>From Date</FormLabel><Input {...field} type="date" value={filters.fromDate} onChange={(e) => set("fromDate", e.target.value)} /></FormControl>
            <FormControl w="10rem"><FormLabel fontSize="xs" mb={1}>To Date</FormLabel><Input {...field} type="date" value={filters.toDate} onChange={(e) => set("toDate", e.target.value)} /></FormControl>
            <FormControl w="12rem"><FormLabel fontSize="xs" mb={1}>Warehouse</FormLabel>
              <Select {...field} value={filters.plant} onChange={(e) => set("plant", e.target.value)}>
                <option value="">All plants</option>
                {(data?.options?.plants ?? []).map((p) => <option key={idOf(p)} value={idOf(p)}>{p.name}</option>)}
              </Select>
            </FormControl>
            <FormControl w="12rem"><FormLabel fontSize="xs" mb={1}>Type of Material</FormLabel>
              <Select {...field} value={filters.itemType} onChange={(e) => set("itemType", e.target.value)}>
                <option value="">All</option>
                {(data?.options?.itemTypes ?? []).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </FormControl>
            <Text fontSize="xs" color="fg.subtle" ml="auto">{`${rows.length} rows · ${buyable.length} to buy`}</Text>
          </Flex>
        </ErpCard>
        <ErpCard p={0}>
          {!data ? <Skeleton h="200px" /> : (
            <Box overflowX="auto">
              <Table size="sm" data-testid="mrp-rows">
                <Thead bg="bg.subtle">
                  <Tr>
                    <Th w="32px" />
                    {["Item Code", "Item Name", "UOM", "Warehouse", "Delivery Date", "Release Date", "Demand Qty", "Adhoc Qty", "Planned Qty", "In Hand Qty", "PO Ordered Qty", "Safety Stock", "Required Qty", "Min Order Qty", "Lead Time", "Action"].map((h) => (
                      <Th key={h} isNumeric={/Qty|Stock|Lead/.test(h)} whiteSpace="nowrap" fontSize="11px">{h}</Th>
                    ))}
                  </Tr>
                </Thead>
                <Tbody>
                  {rows.map((r) => {
                    const id = idOf(r);
                    const canTick = mayRun && r.action === "buy" && r.status === "open";
                    return (
                      <Tr key={id} data-testid={`mrp-row-${r.itemCode}`}>
                        <Td>{canTick && <Checkbox size="sm" isChecked={ticked.includes(id)} onChange={() => toggle(id)} aria-label={`Tick ${r.itemName}`} />}</Td>
                        <Td whiteSpace="nowrap">{r.itemCode}</Td>
                        <Td minW="14rem">{r.itemName}</Td>
                        <Td>{r.uom}</Td>
                        <Td whiteSpace="nowrap">{r.plantName}</Td>
                        <Td whiteSpace="nowrap">{r.requiredBy ? formatDate(r.requiredBy) : "-"}</Td>
                        <Td whiteSpace="nowrap" color={r.releaseLate ? "indicator.red.fg" : undefined}>{r.orderBy ? formatDate(r.orderBy) : "-"}</Td>
                        {["demandQty", "adhocQty", "plannedQty", "inHandQty", "poOrderedQty", "safetyStock", "requiredQty", "minOrderQty"].map((k) => <Td key={k} isNumeric>{formatNumber(r[k])}</Td>)}
                        <Td isNumeric>{`${formatNumber(r.leadTimeDays ?? 0)} d`}</Td>
                        <Td whiteSpace="nowrap" color={ACTION_COLOR[r.action] ?? "fg.muted"} fontWeight="medium">
                          {r.status === "requisitioned" ? `On ${r.prqNumber ?? "a requisition"}` : r.actionLabel ?? r.action}
                        </Td>
                      </Tr>
                    );
                  })}
                  {!rows.length && <Tr><Td colSpan={17}><Text fontSize="sm" color="fg.subtle" py={4}>{data.run ? "Nothing needed in this window." : "Run Planning to work out what every open job and order needs."}</Text></Td></Tr>}
                </Tbody>
              </Table>
            </Box>
          )}
        </ErpCard>
      </Box>
    </Box>
  );
}
