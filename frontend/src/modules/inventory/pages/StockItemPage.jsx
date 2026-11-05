import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Center, Flex, HStack, Link, SimpleGrid, Spinner, Text, Tooltip, VStack } from "@chakra-ui/react";
import { qk, getErrorMessage, useDocMutation } from "../../../api/query";
import { inventoryStockService, reorderService } from "../../../api/services/inventoryModule.service";
import { useCustomToast } from "../../../hooks/useCustomToast";
import ReorderRuleDialog from "../components/reorder/ReorderRuleDialog";
import BatchQcDialog from "../components/BatchQcDialog";
import { breakdownRows, docLabel, useProjectedStock } from "../components/reorder/projectedQuery";
import { usePermission } from "../../../hooks/usePermission";
import { DocPage, FieldSection, ItemsGrid, formatDate, formatDateTime, formatMoney, formatNumber, formatQty, formatRate } from "../../../shared/doc";
import { docUrlOf } from "../utils/docLifecycle";
import { movementLabel, referenceOf } from "../utils/stockMovement";
import useInventoryEnums from "../hooks/useInventoryEnums";

const STOCK_LIST = "/admin/manufacturing/tracking";
const STATUS = {
  in_stock: { label: "In stock", color: "green" },
  low_stock: { label: "Low stock", color: "red" },
  overstocked: { label: "Overstocked", color: "blue" },
  not_usable: { label: "Only in quarantine", color: "purple" },
  out_of_stock: { label: "Out of stock", color: "red" },
};
const LOT_STATE = { usable: { label: "Usable", color: "green" }, quarantine: { label: "Quarantine", color: "purple" }, expired: { label: "Expired", color: "red" } };

const Pill = ({ label, color, indicator }) => <Badge data-indicator={indicator || undefined} colorScheme={color} variant="subtle" textTransform="none" fontWeight="medium" px={2} borderRadius="md">{label}</Badge>;
const DocLink = ({ to, children }) => (to ? <Link as={RouterLink} to={to} textDecoration="underline" textDecorationColor="border.strong">{children}</Link> : <Text as="span">{children}</Text>);
const Muted = ({ children }) => <Text as="span" color="fg.subtle">{children}</Text>;

/** One figure of the summary strip */
const Figure = ({ label, value, hint, color }) => (
  <Box borderWidth="1px" borderColor="border.default" borderRadius="md" px={3} py={2} bg="bg.surface">
    <Text fontSize="xs" color="fg.muted" textTransform="uppercase" letterSpacing="0.04em">{label}</Text>
    <Text fontSize="lg" fontWeight="semibold" color={color || "fg.default"} sx={{ fontVariantNumeric: "tabular-nums" }}>{value}</Text>
    {hint && <Text fontSize="xs" color="fg.subtle">{hint}</Text>}
  </Box>
);

/** Age of a lot in days since it was received */
const ageOf = (date) => {
  if (!date) return "";
  const days = Math.floor((Date.now() - new Date(date).getTime()) / 864e5);
  return days <= 0 ? "today" : `${days} day${days === 1 ? "" : "s"}`;
};

// The document behind a projected-stock figure: an MR, a PO or an RFQ
const FIGURE_DOC = { "Held for MRs": "mr", "On order (POs)": "po", "In RFQ": "rfq", "Requested (MRs to buy)": "mr", "Wanted by approved MRs": "mr", "Waiting approval": "mr" };

/**
 * The item's reorder level and projected stock (user decision 2026-10-26): the rule (add / edit / remove it with the
 * stock update right) and every figure of the projection with the documents behind it, in the stock unit
 */
function ReorderTab({ item }) {
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const canEdit = hasPermission("inventoryStock_update");
  const itemType = item.itemType === "chemical" ? "ink" : item.itemType;
  const params = { itemType, ...(item.item ? { item: String(item.item) } : { itemName: item.itemName }), unit: item.unit };
  const query = useProjectedStock(params);
  const [dialog, setDialog] = useState(false);
  const { run: saveRule } = useDocMutation((id, body) => (id ? reorderService.updateRule(id, body) : reorderService.createRule(body)), { invalidate: "reorder" });
  const { run: deleteRule } = useDocMutation((id) => reorderService.deleteRule(id), { invalidate: "reorder" });
  const p = query.data;
  if (!p) return <Center py={8}>{query.isError ? <Text fontSize="sm" color="fg.muted">{getErrorMessage(query.error, "Could not load the projected stock.")}</Text> : <Spinner size="sm" color="fg.subtle" />}</Center>;
  const rule = p.rule;
  const unit = p.unit || item.unit;
  const q = (v) => formatQty(v || 0, unit) || `0 ${unit}`;
  const rows = [...breakdownRows(p).map(([label, value, docs, note]) => ({ label, value, docs: docs || [], note })), { label: "Projected", value: p.projected, docs: [], note: "on hand + on order + in RFQ + requested − wanted", total: true }];
  const remove = async () => {
    try {
      await deleteRule(String(rule._id));
      showSuccess("Removed", `${item.itemName} has no reorder level any more`);
    } catch (error) {
      showError("Not removed", getErrorMessage(error, "Could not remove the reorder level"));
    }
  };
  return (
    <VStack align="stretch" spacing={4} px={{ base: 2, md: 4 }} py={4}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={2}>
        <Box>
          <Text fontSize="sm" fontWeight="semibold">Reorder level</Text>
          {rule ? (
            <Text fontSize="sm" data-testid="reorder-rule-summary">
              Reorder at {q(rule.reorderLevel)}, buy {q(rule.reorderQty)}, lead time {rule.leadTimeDays} days.{" "}
              <Text as="span" color={rule.isLow ? "indicator.red.fg" : "indicator.green.fg"} fontWeight="medium">
                {rule.isLow ? `Below level: suggested ${q(rule.suggestedQty)} (Stock › Buying List).` : "Above the level."}
              </Text>
            </Text>
          ) : <Text fontSize="sm" color="fg.muted">No reorder level: the item is not watched on Low stock.</Text>}
        </Box>
        {canEdit && (
          <HStack spacing={2}>
            <Button size="sm" variant="outline" onClick={() => setDialog(true)}>{rule ? "Edit reorder level" : "Set reorder level"}</Button>
            {rule && <Button size="sm" variant="ghost" colorScheme="red" onClick={remove}>Remove</Button>}
          </HStack>
        )}
      </Flex>
      <Box>
        <Text fontSize="sm" fontWeight="semibold" mb={2}>Projected stock ({unit})</Text>
        <ItemsGrid mode="read" rows={rows} rowKey={(r) => r.label} columns={[
          { key: "figure", label: "Figure", render: (r) => <Box><Text fontSize="sm" fontWeight={r.total ? "semibold" : undefined}>{r.label}</Text>{r.note && <Text fontSize="xs" color="fg.subtle">{r.note}</Text>}</Box> },
          { key: "qty", label: "Quantity", align: "right", render: (r) => <Text as="span" fontWeight={r.total ? "semibold" : undefined} color={r.total && rule?.isLow ? "indicator.red.fg" : undefined}>{q(r.value)}</Text> },
          {
            key: "docs", label: "Documents", render: (r) => (r.docs.length ? (
              <Text fontSize="sm">
                {r.docs.map((d, i) => <span key={d._id}>{i ? ", " : ""}<DocLink to={FIGURE_DOC[r.label] ? docUrlOf(FIGURE_DOC[r.label], d._id) : null}>{docLabel(d)}</DocLink> ({formatNumber(d.qty)})</span>)}
              </Text>
            ) : <Muted>—</Muted>),
          },
        ]} />
      </Box>
      <ReorderRuleDialog
        isOpen={dialog}
        rule={rule}
        preset={rule ? null : { itemType, item: item.item || null, itemName: item.itemName, unit }}
        onClose={() => setDialog(false)}
        onSave={async (body) => {
          const res = await saveRule(rule ? String(rule._id) : null, body);
          showSuccess("Saved", res?.message || "Reorder level saved");
        }}
      />
    </VStack>
  );
}

/**
 * Item page (Stock › Stock Balance › item): everything about one item, as ERPNext's item stock view / SAP MMBE.
 *   Where it is   each lot / batch in each bin: quantity, reserved, free, rate, value, age, expiry, state
 *   Reserved for  the Job Cards (MRs) the stock is kept for
 *   Coming in     open POs, GRNs not posted yet, open RFQs
 *   Movements     the item's stock ledger (newest first), each with its document
 *   Activity      the same history as sentences, with the reservations
 * Address: /admin/inventory/stock/item/:itemType/:ref (ref = item master id, or "~" + name); ?lot=<stock row>
 * highlights a lot (old per-lot links land here).
 */
/** The router gives the address part decoded; a name with "%" in it ("50% off") is not an encoding (no URIError) */
const safeDecode = (value) => {
  try { return decodeURIComponent(value); } catch { return value; }
};

export default function StockItemPage() {
  const { itemType, ref } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { labelOf } = useInventoryEnums();
  const highlightLot = searchParams.get("lot");
  const { showSuccess } = useCustomToast();
  // A lot's batch retested or its expiry extended (BatchQcDialog)
  const [batchQc, setBatchQc] = useState(null);
  const { run: saveBatchQc, isPending: savingBatchQc } = useDocMutation((mode, body) => (mode === "retest" ? inventoryStockService.retestBatch(body) : inventoryStockService.extendBatchExpiry(body)), { invalidate: "stock" });

  const query = useQuery({
    queryKey: qk.inventory.stock.extra("item", itemType, ref),
    queryFn: async ({ signal }) => (await inventoryStockService.getItem(itemType, safeDecode(ref), { signal }))?.data,
  });
  const data = query.data;

  if (!data) {
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {query.isError ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(query.error, "Item not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(STOCK_LIST)}>Back to Stock Balance</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  const { item, lots, reservedFor, comingIn, movements } = data;
  const unit = item.unit;
  const q = (v) => formatQty(v || 0, unit) || `0 ${unit}`;
  const status = STATUS[item.status] || STATUS.in_stock;
  const canAdjust = hasPermission("stockAdjustment_create");
  // A batch's retest or expiry extension by QC (grn_qc): a batch blocked by a failed retest (any of its lots), or a
  // usable lot of a batch with an expiry date; a lot set aside for another reason (rejected at QC, held in quarantine) is not
  const canQc = hasPermission("grn_qc");
  const qcable = (l) => canQc && !!l.batchNumber && (l.batchStatus === "blocked" || (!!l.expiryDate && l.stockType === "unrestricted"));
  const incomingCount = comingIn.purchaseOrders.length + comingIn.grns.length + comingIn.rfqs.length;
  const pendingOnPos = comingIn.purchaseOrders.reduce((t, p) => t + p.pending, 0);
  const inQc = comingIn.grns.reduce((t, g) => t + g.received, 0);

  // Where the item stands, in one sentence
  const jobsText = reservedFor.length === 1 ? (reservedFor[0].jobCardNo || reservedFor[0].requisitionNo) : `${reservedFor.length} jobs`;
  const extras = [
    item.quarantine > 0 ? `${q(item.quarantine)} in quarantine.` : "",
    inQc > 0 ? `${q(inQc)} received, waiting for QC.` : "",
    pendingOnPos > 0 ? `${q(pendingOnPos)} on order.` : "",
  ].filter(Boolean).join(" ");
  let notice;
  if (item.quantity <= 0 && item.itemTotal > 0) notice = { color: "purple", text: `No usable stock: ${q(item.quarantine + item.expired)} is in quarantine or expired.` };
  else if (item.quantity <= 0) notice = { color: "red", text: `Out of stock.${pendingOnPos > 0 ? ` ${q(pendingOnPos)} on order.` : ""}` };
  else if (item.status === "low_stock") notice = { color: "red", text: `Low stock: ${q(item.quantity)} usable, minimum ${q(item.minLevel)}. ${extras}`.trim() };
  else if (item.reserved > 0) notice = { color: "blue", text: `${q(item.quantity)} usable: ${q(item.reserved)} kept for ${jobsText}, ${q(item.free)} free. ${extras}`.trim() };
  else notice = { color: "blue", text: `${q(item.quantity)} usable, all free. ${extras}`.trim() };

  // ---------------------------------------------------------------- tabs
  const summary = (
    <SimpleGrid columns={{ base: 2, md: 4, xl: 7 }} spacing={3} px={{ base: 2, md: 4 }} pt={3}>
      <Figure label="On hand (usable)" value={q(item.quantity)} hint={`${item.lots} lot${item.lots === 1 ? "" : "s"} · ${item.bins} bin${item.bins === 1 ? "" : "s"}`} />
      <Figure label="Reserved" value={q(item.reserved)} color={item.reserved > 0 ? "orange.600" : undefined} hint={reservedFor.map((r) => r.jobCardNo || r.requisitionNo).join(", ") || "for no job"} />
      <Figure label="Free" value={q(item.free)} color={item.free > 0 ? "green.600" : undefined} hint="any job may take it" />
      <Figure label="Quarantine" value={q(item.quarantine)} hint={item.expired > 0 ? `+ ${q(item.expired)} expired` : "not usable"} />
      <Figure label="Item total" value={q(item.itemTotal)} hint="usable + quarantine" />
      <Figure label="Stock value (now)" value={formatMoney(item.value)} hint={`avg ${formatRate(item.rate)} / ${unit} now`} />
      <Figure label="Min / Max" value={item.minLevel || item.maxLevel ? `${formatNumber(item.minLevel)} / ${item.maxLevel ? formatNumber(item.maxLevel) : "—"}` : "Not set"} hint={[pendingOnPos > 0 ? `${q(pendingOnPos)} on order` : "", inQc > 0 ? `${q(inQc)} in QC` : ""].filter(Boolean).join(" · ") || "nothing coming in"} />
    </SimpleGrid>
  );

  const lotColumns = [
    { key: "batch", label: "Lot / batch", render: (l) => <Text fontSize="sm" fontWeight={l._id === highlightLot ? "semibold" : undefined}>{l.batchNumber || <Muted>No batch</Muted>}</Text> },
    { key: "bin", label: "Bin", render: (l) => l.location?.name || <Muted>No bin</Muted> },
    { key: "quantity", label: "Quantity", align: "right", render: (l) => q(l.quantity) },
    { key: "reserved", label: "Reserved", align: "right", render: (l) => (l.state !== "usable" ? <Muted>—</Muted> : l.reserved > 0 ? <Text as="span" color="orange.600">{formatNumber(l.reserved)}</Text> : <Muted>—</Muted>) },
    { key: "free", label: "Free", align: "right", render: (l) => (l.state !== "usable" ? <Muted>not usable</Muted> : <Text as="span" color={l.free > 0 ? "green.600" : "fg.subtle"}>{formatNumber(l.free)}</Text>) },
    { key: "rate", label: "Rate", align: "right", render: (l) => formatRate(l.rate) },
    { key: "value", label: "Value", align: "right", render: (l) => formatMoney(l.value) },
    { key: "received", label: "Received on", render: (l) => <Box><Text fontSize="sm">{formatDate(l.receivedOn)}</Text>{l.quantity > 0 && <Text fontSize="xs" color="fg.subtle">{ageOf(l.receivedOn)} old</Text>}</Box> },
    { key: "expiry", label: "Expiry", render: (l) => (l.expiryDate ? formatDate(l.expiryDate) : <Muted>—</Muted>) },
    { key: "state", label: "State", render: (l) => <Pill {...(LOT_STATE[l.state] || LOT_STATE.usable)} /> },
    {
      key: "actions", label: "", align: "right", hidden: !canAdjust && !canQc && !lots.some((l) => l.batchNumber),
      render: (l) => (
        <HStack spacing={1} justify="flex-end">
          {l.batchNumber && <Button size="xs" variant="ghost" onClick={() => navigate(`/admin/inventory/batch-trace?${new URLSearchParams({ itemType, ref: safeDecode(ref), batch: l.batchNumber })}`)}>Trace</Button>}
          {qcable(l) && <Button size="xs" variant="ghost" onClick={() => setBatchQc({ lot: l, mode: "retest" })}>Retest</Button>}
          {qcable(l) && l.batchStatus !== "blocked" && <Button size="xs" variant="ghost" onClick={() => setBatchQc({ lot: l, mode: "extend" })}>Extend expiry</Button>}
          {canAdjust && <Button size="xs" variant="ghost" onClick={() => navigate(`/admin/inventory/stock-adjustment/new?stockId=${l._id}`)}>Adjust</Button>}
        </HStack>
      ),
    },
  ];
  const shownLots = lots.filter((l) => l.quantity !== 0 || l._id === highlightLot);
  const emptiedLots = lots.length - shownLots.length;

  const reservedColumns = [
    { key: "job", label: "Job Card", render: (r) => (r.jobCardNo ? <Text fontSize="sm" fontWeight="medium">{r.jobCardNo}</Text> : <Muted>—</Muted>) },
    { key: "mr", label: "Material Requisition", render: (r) => <DocLink to={docUrlOf("mr", r.mrId)}>{r.requisitionNo}</DocLink> },
    { key: "approved", label: "Approved", render: (r) => formatDate(r.approvedAt) },
    { key: "asked", label: "MR asks", align: "right", render: (r) => formatQty(r.lineQty, r.unit) },
    { key: "issued", label: "Issued so far", align: "right", render: (r) => formatQty(r.issuedQty, r.unit) || "0" },
    { key: "reserved", label: "Reserved now", align: "right", render: (r) => <Text as="span" color="orange.600" fontWeight="medium">{q(r.reserved)}</Text> },
  ];

  const comingInContent = (
    <VStack align="stretch" spacing={5} px={{ base: 2, md: 4 }} py={4}>
      <Box>
        <Text fontSize="sm" fontWeight="semibold" mb={2}>Purchase orders still to arrive</Text>
        <ItemsGrid mode="read" rows={comingIn.purchaseOrders} emptyText="Nothing on order" columns={[
          { key: "po", label: "PO", render: (p) => <DocLink to={docUrlOf("po", p.id)}>{p.number}</DocLink> },
          { key: "supplier", label: "Supplier", render: (p) => p.supplier || "—" },
          { key: "ordered", label: "Ordered", align: "right", render: (p) => q(p.ordered) },
          { key: "received", label: "In stock", align: "right", render: (p) => q(p.received) },
          { key: "inGrn", label: "At store (GRN)", align: "right", render: (p) => (p.inGrn > 0 ? q(p.inGrn) : <Muted>—</Muted>) },
          { key: "pending", label: "To arrive", align: "right", render: (p) => <Text as="span" fontWeight="medium">{q(p.pending)}</Text> },
          { key: "expected", label: "Expected", render: (p) => formatDate(p.expected) || "—" },
        ]} />
      </Box>
      <Box>
        <Text fontSize="sm" fontWeight="semibold" mb={2}>Received, not in stock yet (GRN / quality check)</Text>
        <ItemsGrid mode="read" rows={comingIn.grns} emptyText="No receipt waiting" columns={[
          { key: "grn", label: "GRN", render: (g) => <DocLink to={g.status === "draft" ? docUrlOf("grn", g.id) : `/admin/inventory/quality-check/${g.id}`}>{g.number}</DocLink> },
          { key: "supplier", label: "Supplier", render: (g) => g.supplier || "—" },
          { key: "date", label: "Received on", render: (g) => formatDate(g.date) },
          { key: "received", label: "Received", align: "right", render: (g) => q(g.received) },
          { key: "status", label: "Stage", render: (g) => ({ draft: "Draft at the store", pending_qc: "Waiting for QC", qc_passed: "QC done, to post", qc_failed: "QC failed, to complete" }[g.status] || g.status) },
        ]} />
      </Box>
      <Box>
        <Text fontSize="sm" fontWeight="semibold" mb={2}>Open requests for quotation</Text>
        <ItemsGrid mode="read" rows={comingIn.rfqs} emptyText="No open RFQ" columns={[
          { key: "rfq", label: "RFQ", render: (r) => <DocLink to={docUrlOf("rfq", r.id)}>{r.number}</DocLink> },
          { key: "qty", label: "Asked", align: "right", render: (r) => q(r.quantity) },
          { key: "valid", label: "Quotes valid until", render: (r) => formatDate(r.validUntil) || "—" },
        ]} />
      </Box>
    </VStack>
  );

  const movementColumns = [
    {
      // The posting date (a back-dated movement shows its own date); when it was written, below, if that differs
      key: "at", label: "Date & time", render: (m) => (
        <Box>
          <Text fontSize="sm" textDecoration={m.isCancelled && !m.reversalOf ? "line-through" : undefined}>{formatDateTime(m.at)}</Text>
          {m.enteredAt && Math.abs(new Date(m.enteredAt) - new Date(m.at)) > 60 * 1000 && <Text fontSize="xs" color="fg.subtle">entered {formatDateTime(m.enteredAt)}</Text>}
        </Box>
      ),
    },
    {
      key: "type", label: "Movement", render: (m) => (
        <Box>
          <Text fontSize="sm">{m.reversalOf ? `Cancelled: ${movementLabel(m).toLowerCase()}` : movementLabel(m)}</Text>
          {m.isCancelled && !m.reversalOf && <Text fontSize="xs" color="red.500">cancelled later</Text>}
        </Box>
      ),
    },
    {
      key: "doc", label: "Document", render: (m) => {
        const ref = referenceOf(m);
        return <Box><DocLink to={ref.url}>{m.referenceNumber || "—"}</DocLink><Text fontSize="xs" color="fg.subtle">{ref.label}</Text></Box>;
      },
    },
    // The bin under the name it had at the movement (stored on the ledger row)
    { key: "bin", label: "Bin / lot", render: (m) => <Box><Text fontSize="sm">{m.bin || "—"}</Text>{m.batchNumber && <Text fontSize="xs" color="fg.subtle">{m.batchNumber}</Text>}</Box> },
    { key: "in", label: "In", align: "right", render: (m) => (m.quantity > 0 ? <Text as="span" color="green.600">+{formatNumber(m.quantity)}</Text> : "") },
    { key: "out", label: "Out", align: "right", render: (m) => (m.quantity < 0 ? <Text as="span" color="red.500">−{formatNumber(Math.abs(m.quantity))}</Text> : "") },
    { key: "bal", label: "Lot after", align: "right", render: (m) => (m.lotBalanceAfter === null ? "—" : formatNumber(m.lotBalanceAfter)) },
    { key: "value", label: "Value", align: "right", render: (m) => <Text as="span" color={m.value < 0 ? "red.500" : undefined}>{m.value < 0 ? `−${formatMoney(Math.abs(m.value))}` : formatMoney(m.value)}</Text> },
    { key: "by", label: "By", render: (m) => m.by || "—" },
  ];

  // Activity: the movements as sentences, with the reservations (newest first)
  const sentence = (m) => {
    const qty = q(Math.abs(m.quantity));
    const where = m.bin ? ` ${m.quantity >= 0 ? "into" : "from"} ${m.bin}${m.batchNumber ? ` (${m.batchNumber})` : ""}` : "";
    const doc = m.referenceNumber ? ` on ${m.referenceNumber}` : "";
    if (m.reversalOf) return `${qty} taken back${where}: ${m.referenceNumber || "the document"} was cancelled`;
    return `${movementLabel(m)}: ${m.quantity >= 0 ? "+" : "−"}${qty}${where}${doc}`;
  };
  const activity = [
    ...movements.map((m) => ({ key: m._id, at: m.at, text: `${sentence(m)}${m.isCancelled && !m.reversalOf ? " (cancelled later)" : ""}`, by: m.by, url: referenceOf(m).url, tone: m.reversalOf ? "red" : m.quantity >= 0 ? "green" : "orange" })),
    ...reservedFor.filter((r) => r.approvedAt).map((r) => ({ key: `res-${r.mrId}`, at: r.approvedAt, text: `${q(r.reserved)} kept for ${r.jobCardNo || "the job"} when ${r.requisitionNo} was approved`, url: docUrlOf("mr", r.mrId), tone: "blue" })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  const activityContent = (
    <VStack align="stretch" spacing={0} px={{ base: 2, md: 4 }} py={3}>
      {activity.length === 0 && <Text fontSize="sm" color="fg.muted">No activity yet.</Text>}
      {activity.map((a) => (
        <Flex key={a.key} gap={3} py={2} borderBottom="1px solid" borderColor="border.default" align="baseline">
          <Box w="8px" h="8px" borderRadius="full" bg={`${a.tone}.400`} flexShrink={0} mt="6px" />
          <Box flex="1" minW={0}>
            <Text fontSize="sm">{a.url ? <Link as={RouterLink} to={a.url}>{a.text}</Link> : a.text}</Text>
            <Text fontSize="xs" color="fg.subtle">{formatDateTime(a.at)}{a.by ? ` · ${a.by}` : ""}</Text>
          </Box>
        </Flex>
      ))}
    </VStack>
  );

  const tabs = [
    {
      key: "lots", label: `Where it is (${shownLots.length})`,
      content: (
        <Box>
          {summary}
          <FieldSection label="Lots and bins (issue order: expiring first, then oldest)">
            <ItemsGrid mode="read" columns={lotColumns} rows={shownLots} rowKey={(l) => l._id} emptyText="No stock in any bin" />
            {emptiedLots > 0 && <Text fontSize="xs" color="fg.subtle" mt={2}>{emptiedLots} emptied lot{emptiedLots === 1 ? "" : "s"} not shown (see Movements).</Text>}
          </FieldSection>
        </Box>
      ),
    },
    {
      key: "reserved", label: `Reserved for (${reservedFor.length})`,
      content: (
        <FieldSection label="Jobs the stock is kept for (oldest approval first)">
          <ItemsGrid mode="read" columns={reservedColumns} rows={reservedFor} rowKey={(r) => `${r.mrId}`} emptyText="Not reserved for any job: all usable stock is free" />
        </FieldSection>
      ),
    },
    { key: "coming", label: `Coming in (${incomingCount})`, content: comingInContent },
    // Reorder level and projected stock (Stock › Buying List)
    { key: "reorder", label: "Reorder level", content: <ReorderTab item={item} /> },
    {
      key: "movements", label: `Movements (${movements.length})`,
      content: (
        <FieldSection label="Every stock movement of this item (newest first)">
          <ItemsGrid mode="read" columns={movementColumns} rows={movements} rowKey={(m) => m._id} emptyText="No movement yet" />
        </FieldSection>
      ),
    },
    { key: "activity", label: "Activity", content: activityContent },
  ];

  const meta = [
    item.lastMovementAt && { key: "last", text: "Last movement", at: item.lastMovementAt },
    lots.length > 0 && { key: "first", text: "First received", at: lots.reduce((d, l) => (!d || new Date(l.receivedOn) < new Date(d) ? l.receivedOn : d), null) },
  ].filter(Boolean);

  const confirmBatchQc = async (body) => {
    const { lot, mode } = batchQc;
    await saveBatchQc(mode, { itemType, ref: safeDecode(ref), location: lot.location?._id, batch: lot.batchNumber, ...body });
    showSuccess("Saved", mode === "retest" ? `Batch ${lot.batchNumber} retested` : `Expiry of batch ${lot.batchNumber} extended`);
    setBatchQc(null);
    await query.refetch();
  };

  return (
    <>
    <BatchQcDialog lot={batchQc?.lot} mode={batchQc?.mode} isOpen={!!batchQc} onClose={() => setBatchQc(null)} onConfirm={confirmBatchQc} isLoading={savingBatchQc} />
    <DocPage
      title={item.itemName}
      subtitle={[item.itemCode, labelOf("itemTypes", item.itemType === "chemical" ? "ink" : item.itemType), unit].filter(Boolean).join(" · ")}
      indicator={<Tooltip label="Usable stock against its minimum / maximum"><span><Pill {...status} indicator={item.status} /></span></Tooltip>}
      secondaryAction={{ label: "Back to Stock Balance", onClick: () => navigate(STOCK_LIST) }}
      notice={notice}
      tabs={tabs}
      meta={meta}
    />
    </>
  );
}

