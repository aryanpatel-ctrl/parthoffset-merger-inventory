import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Button, Flex, HStack, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { formatDate, formatDateTime, formatNumber } from "../../../../shared/doc/format.js";
import { saveFile } from "../../../../shared/doc/saveFile";
import { ErpCard, ErpFields, ErpGrid, ErpSection } from "../../../../shared/erp";

const COLORS = { gray: "gray", blue: "blue", orange: "orange", green: "green", red: "red", yellow: "yellow", purple: "purple" };
const idOf = (x) => x?._id ?? x?.id;

/** The plan's status as ERPNext's pill: its word and the colour the server gives */
function PlanPill({ status, indicator }) {
  const c = COLORS[indicator?.color] ?? "gray";
  const word = indicator?.label ?? status;
  return (
    <Box as="span" display="inline-flex" alignItems="center" gap="6px" h="22px" px="10px" borderRadius="full" bg={`indicator.${c}.bg`} color={`indicator.${c}.fg`} fontSize="12px" fontWeight="medium" data-testid="plan-side-status">
      <Box as="span" w="6px" h="6px" borderRadius="full" bg="currentColor" />{word}
    </Box>
  );
}

/**
 * The Job Sheet as ERPNext's Production Plan (production planning Phase 3; spec A, map-A WP2–WP6, WP9): its status,
 * Posting Date, Total Planned Qty and Total Produced Qty with the progress bar, its Sales Orders, each row's Planned /
 * Ordered / Produced / Pending Qty, its connections (Work Order, Material Request, Subcontract, Reserved Stock), and two
 * actions: Production Plan Summary (a complete sheet) and Download Required Materials. Shown on the Job Sheet page in its
 * own card; the old page's look is kept above it
 */
export default function PlanSidePanel({ sheetId }) {
  const navigate = useNavigate();
  const { showError } = useCustomToast();
  const [plan, setPlan] = useState(null);
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(`/job-sheet-preparation/${sheetId}/plan`);
      setPlan(res?.data ?? null);
    } catch {
      setPlan(null);
    }
  }, [sheetId]);
  useEffect(() => { if (sheetId) load(); }, [sheetId, load]);
  if (!sheetId || !plan) return null;

  const openSummary = async () => {
    setBusy(true);
    try {
      const res = await apiClient.get(`/job-sheet-preparation/${sheetId}/plan-summary`);
      setSummary(res?.data ?? null);
    } catch (e) {
      showError("No summary", e?.message || "Something went wrong. Please try again.");
    } finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true);
    try {
      await saveFile(`/job-sheet-preparation/${sheetId}/required-materials?format=csv`, `${plan.number}-required-materials.csv`);
    } catch (e) {
      showError("Not downloaded", e?.message || "Something went wrong. Please try again.");
    } finally { setBusy(false); }
  };
  const conn = plan.connections ?? {};
  const pct = Math.max(0, Math.min(100, Number(plan.percentProduced ?? 0)));
  return (
    <ErpCard mt={4} p={{ base: 3, md: 5 }} testId="plan-side">
      <Flex justify="space-between" align="center" wrap="wrap" gap={3} mb={3}>
        <HStack spacing={3}>
          <Text fontWeight="semibold" color="fg.heading">Production Plan</Text>
          <PlanPill status={plan.status} indicator={plan.indicator} />
        </HStack>
        <HStack spacing={2}>
          <Button size="xs" variant="outline" onClick={download} isLoading={busy} data-testid="plan-side-download">Download Required Materials</Button>
          {!["Draft", "Cancelled"].includes(plan.status) ? (
            <Button size="xs" variant="outline" onClick={openSummary} isLoading={busy} data-testid="plan-side-summary">Production Plan Summary</Button>
          ) : null}
        </HStack>
      </Flex>
      <Box mb={3} title={plan.progressTitle || ""}>
        <Flex h="8px" borderRadius="full" overflow="hidden" bg="gray.100" role="img" aria-label={`${formatNumber(pct)}% produced`}>
          <Box w={`${pct}%`} bg="indicator.green.fg" />
        </Flex>
        <Text fontSize="xs" color="fg.subtle" mt={1}>{`${formatNumber(pct)}% produced`}</Text>
      </Box>
      <ErpFields columns={[
        [{ label: "Posting Date", value: plan.postingDate ? formatDate(plan.postingDate) : "-" }, { label: "Reserve Stock", value: plan.reserveStock }],
        [{ label: "Total Planned Qty", value: formatNumber(plan.totalPlannedQty) }, { label: "Total Produced Qty", value: formatNumber(plan.totalProducedQty) }],
        [{ label: "Planned Start Date", value: plan.plannedStartDate ? formatDateTime(plan.plannedStartDate) : "-" }, { label: "Planned End Date", value: plan.plannedEndDate ? formatDateTime(plan.plannedEndDate) : "-" }],
      ]} />
      <ErpSection title="Sales Orders" hidden={!(plan.salesOrders ?? []).length}>
        <ErpGrid testId="plan-side-sales-orders" rows={plan.salesOrders ?? []} rowKey={(r) => idOf(r) ?? r.orderId} columns={[
          { key: "salesOrder", label: "Sales Order" }, { key: "salesOrderDate", label: "Sales Order Date", render: (r) => (r.salesOrderDate ? formatDate(r.salesOrderDate) : "-") },
          { key: "customer", label: "Customer" }, { key: "deliveryDate", label: "Delivery Date", render: (r) => (r.deliveryDate ? formatDate(r.deliveryDate) : "-") },
          { key: "status", label: "Status" },
        ]} />
      </ErpSection>
      <ErpSection title="Items to Manufacture">
        <ErpGrid testId="plan-side-rows" rows={plan.rows ?? []} rowKey={(r) => idOf(r) ?? r.rowId} columns={[
          { key: "productName", label: "Item" }, { key: "orderNumber", label: "Sales Order" }, { key: "artworkNumber", label: "ArtWork", render: (r) => r.artworkNumber || "-" },
          { key: "plannedQty", label: "Planned Qty", isNumeric: true, render: (r) => formatNumber(r.plannedQty) },
          { key: "orderedQty", label: "Ordered Qty", isNumeric: true, render: (r) => formatNumber(r.orderedQty) },
          { key: "producedQty", label: "Produced Qty", isNumeric: true, render: (r) => formatNumber(r.producedQty) },
          { key: "pendingQty", label: "Pending Qty", isNumeric: true, render: (r) => formatNumber(r.pendingQty) },
          { key: "uom", label: "UOM" },
        ]} />
      </ErpSection>
      <ErpSection title="Connections">
        <Flex gap={6} wrap="wrap" data-testid="plan-side-connections">
          {[
            ["Work Order", conn.workOrders ?? [], (x) => `/admin/manufacturing/jobs/${idOf(x)}`],
            ["Material Request", conn.materialRequests ?? [], (x) => `/admin/inventory/material-requisition/${idOf(x)}`],
            ["Subcontract", conn.subcontract ?? [], (x) => `/admin/manufacturing/job-work/${idOf(x)}`],
          ].map(([label, items, to]) => (
            <Box key={label} minW="10rem">
              <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={1}>{`${label} (${items.length})`}</Text>
              {items.length ? items.map((x) => (
                <Text key={idOf(x)} as="button" type="button" display="block" fontSize="sm" color="fg.link" onClick={() => navigate(to(x))}>{`${x.number} · ${String(x.status ?? "").replace(/_/g, " ")}`}</Text>
              )) : <Text fontSize="sm" color="fg.subtle">None</Text>}
            </Box>
          ))}
          <Box minW="12rem">
            <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={1}>{`Reserved Stock (${(conn.reservedStock ?? []).length})`}</Text>
            {(conn.reservedStock ?? []).length ? conn.reservedStock.map((r, i) => (
              <Text key={`${r.lineId ?? r.itemName}-${i}`} fontSize="sm">{`${r.itemName}: ${formatNumber(r.reservedQty)} ${r.stockUom ?? ""} (${r.mrNumber})`}</Text>
            )) : <Text fontSize="sm" color="fg.subtle">None</Text>}
          </Box>
        </Flex>
      </ErpSection>
      <Modal isOpen={!!summary} onClose={() => setSummary(null)} size="5xl">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">{`Production Plan Summary · ${plan.number}`}</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={5}>
            {/* ERPNext's Production Plan Summary: per item its documents (indented by level), then its total */}
            <ErpGrid testId="plan-summary" rows={summary?.data ?? []} rowKey={(r, i) => `${r.documentName ?? "total"}-${i}`} empty="Nothing planned yet" columns={[
              { key: "item", label: "Item", render: (r) => (r.indent ? "" : <Text as="span" fontWeight={r.total ? "semibold" : "normal"}>{`${r.item} ${r.itemName}`}</Text>) },
              { key: "salesOrder", label: "Sales Order", render: (r) => (r.indent ? "" : r.salesOrder) },
              { key: "documentType", label: "Document Type", render: (r) => (r.total ? <Text as="span" fontWeight="semibold">Total</Text> : <Text as="span" pl={`${(r.indent ?? 0) * 14}px`}>{r.documentType}</Text>) },
              { key: "documentName", label: "Document Name", render: (r) => [r.documentName, r.step].filter(Boolean).join(" · ") },
              { key: "orderQty", label: "Order Qty", isNumeric: true, render: (r) => formatNumber(r.orderQty) },
              { key: "producedQty", label: "Received Qty", isNumeric: true, render: (r) => formatNumber(r.producedQty) },
              { key: "pendingQty", label: "Pending Qty", isNumeric: true, render: (r) => formatNumber(r.pendingQty) },
              { key: "uom", label: "UOM" },
            ]} />
          </ModalBody>
        </ModalContent>
      </Modal>
    </ErpCard>
  );
}
