import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, HStack, Input, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection } from "../../../shared/erp";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";
import FieldsDialog from "../components/FieldsDialog";

const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id : x);
/** The lots' tabs: by stock type (usable, in QC, blocked) */
const LOT_TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["unrestricted", "quality", "blocked"] },
  unrestricted: { label: "Usable", color: "#1BC5BD", statuses: ["unrestricted"] },
  quality: { label: "In QC", color: "#FFA800", statuses: ["quality"] },
  blocked: { label: "Blocked", color: "#E53E3E", statuses: ["blocked"] },
};
const MOVE_TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["posted", "cancelled"] },
  posted: { label: "Posted", color: "#1BC5BD", statuses: ["posted"] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
};
const KIND_WORDS = { write_off: "Written off", to_order: "To another order", release: "Released to usable" };

/**
 * Finished Goods Stock (owner 2026-11-22, the ERPNext / SAP check of manufacturing to dispatch): each order's finished
 * goods, lot by lot (the job's batch, its bin, usable / in QC / blocked), and the ways out besides a dispatch:
 * Write off (with a reason from Master › Reasons), Move to another open order of the same product (overs for a repeat
 * order), and Release from quarantine to usable (a customer's return found fine). Each is a document, cancelled with a reason. Its own right (fgStock_adjust)
 */
export default function FinishedGoodsStock() {
  const { hasPermission } = usePermission();
  const mayAdjust = hasPermission("fgStock_adjust");
  const { busy, act } = useDocAction();
  const [data, setData] = useState(null);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState("all");
  const [moveTab, setMoveTab] = useState("posted");
  const [writing, setWriting] = useState(null);
  const [moving, setMoving] = useState(null);
  const [releasing, setReleasing] = useState(null);
  const [orders, setOrders] = useState([]);
  const [cancelling, setCancelling] = useState(null);
  const read = useCallback(() => {
    apiClient.get(`/fg-stock${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`).then((res) => setData(res.data)).catch(() => setData({ lots: [], moves: [], reasons: [], failed: true }));
  }, [q]);
  useEffect(() => { const t = setTimeout(read, 250); return () => clearTimeout(t); }, [read]);
  const lots = (data?.lots ?? []).filter((l) => LOT_TABS[tab].statuses.includes(l.stockType));
  const moves = (data?.moves ?? []).filter((m) => MOVE_TABS[moveTab].statuses.includes(m.status));
  const reasons = data?.reasons ?? [];
  const lotBody = (l) => ({ itemId: idOf(l.itemId), storageLocationId: idOf(l.storageLocationId), batch: l.batch, stockType: l.stockType, orderId: idOf(l.order) });

  const openMove = async (l) => {
    setOrders([]);
    setMoving(l);
    try {
      const res = await apiClient.get(`/fg-stock/orders?${new URLSearchParams({ itemId: idOf(l.itemId), orderId: idOf(l.order), storageLocationId: idOf(l.storageLocationId) })}`);
      setOrders(res.data || []);
    } catch { setOrders([]); }
  };
  const writeOff = async (v) => {
    const l = writing;
    if (await act(() => apiClient.post("/fg-stock/moves", { kind: "write_off", lot: lotBody(l), quantity: Number(v.quantity), reasonCode: v.reasonCode, note: v.note }), { title: "Written off", message: `${formatNumber(v.quantity)} of ${l.itemName} (${l.order?.number ?? ""}) written off` }, "Not written off")) { setWriting(null); read(); }
  };
  const moveTo = async (v) => {
    const l = moving;
    if (await act(() => apiClient.post("/fg-stock/moves", { kind: "to_order", lot: lotBody(l), quantity: Number(v.quantity), toOrderId: v.toOrderId, note: v.note }), { title: "Moved to another order", message: `${formatNumber(v.quantity)} of ${l.itemName} moved to ${orders.find((o) => String(idOf(o)) === String(v.toOrderId))?.number ?? "the other order"}` }, "Not moved")) { setMoving(null); read(); }
  };
  const release = async (v) => {
    const l = releasing;
    if (await act(() => apiClient.post("/fg-stock/moves", { kind: "release", lot: lotBody(l), quantity: Number(v.quantity), note: v.note }), { title: "Released to usable", message: `${formatNumber(v.quantity)} of ${l.itemName} are usable for ${l.order?.number ?? "their order"} again` }, "Not released")) { setReleasing(null); read(); }
  };
  const cancel = async (reason) => {
    const m = cancelling;
    await act(() => apiClient.post(`/fg-stock/moves/${idOf(m)}/cancel`, { reason }), { title: "Move cancelled", message: `${m.number} is cancelled: its pieces are back in the lot they came from` }, "Not cancelled", { rethrow: true });
    setCancelling(null);
    read();
  };
  const noteNeeded = (code) => !!reasons.find((r) => r.code === code)?.needsNote;
  const total = (data?.lots ?? []).reduce((t, l) => t + l.quantity, 0);

  return (
    <Box bg="white" minH="100%" data-testid="fg-stock">
      <Helmet><title>Finished Goods Stock | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Finished Goods Stock" subtitle={data ? `${formatNumber(total)} pieces in ${(data.lots ?? []).length} lots, each its order's` : "Each order's finished goods, lot by lot"} busy={busy} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {!data ? <Skeleton h="120px" /> : (
          <ErpCard>
            <ErpSection title="Lots" right={(
              <HStack spacing={3}>
                <Input size="xs" w="220px" bg="white" placeholder="Product, batch, order or customer" aria-label="Search finished goods" value={q} onChange={(e) => setQ(e.target.value)} />
                <StatusTabs tabs={LOT_TABS} tab={tab} onTab={setTab} testId="fg-lot-tabs" />
              </HStack>
            )}>
              <ErpGrid testId="fg-lots" rows={lots} rowKey={(l, i) => `${idOf(l.itemId)}|${l.batch}|${idOf(l.storageLocationId)}|${l.stockType}|${idOf(l.order)}|${i}`} empty="No finished goods here" columns={[
                { key: "itemName", label: "Product" },
                { key: "order", label: "Order", render: (l) => <><Text fontSize="sm">{l.order?.number}</Text><Text fontSize="xs" color="fg.subtle">{l.clientName || ""}{l.order?.status === "closed" ? " · closed" : ""}</Text></> },
                { key: "batch", label: "Batch", render: (l) => l.batch || "—" },
                { key: "location", label: "Bin" },
                { key: "stockType", label: "Stock", render: (l) => <StatusBadge tabs={LOT_TABS} status={l.stockType} /> },
                { key: "madeAt", label: "Made", render: (l) => (l.madeAt ? formatDate(l.madeAt) : "—") },
                { key: "quantity", label: "Pieces", isNumeric: true, render: (l) => formatNumber(l.quantity) },
                { key: "act", label: "", render: (l) => (l.stockType === "quality" ? <Text fontSize="xs" color="fg.subtle">Inspect it first</Text> : mayAdjust ? (
                  <HStack spacing={3} justify="flex-end">
                    <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setWriting(l)}>Write off…</Text>
                    {l.locationKind !== "scrap" && <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => openMove(l)}>Move to order…</Text>}
                    {l.locationKind === "quarantine" && <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setReleasing(l)}>Release…</Text>}
                  </HStack>
                ) : "") },
              ]} />
            </ErpSection>
            <ErpSection title="Moves" right={<StatusTabs tabs={MOVE_TABS} tab={moveTab} onTab={setMoveTab} testId="fg-move-tabs" />}>
              <ErpGrid testId="fg-moves" rows={moves} rowKey={(m) => idOf(m)} empty="Nothing written off or moved yet" columns={[
                { key: "number", label: "Move", render: (m) => <><Text fontSize="sm" fontWeight="medium">{m.number}</Text><Text fontSize="xs" color="fg.subtle">{formatDate(m.moveDate)}</Text></> },
                { key: "kind", label: "What", render: (m) => (m.kind === "to_order" ? `${KIND_WORDS.to_order}: ${m.toOrder?.number ?? ""}` : m.kind === "release" ? KIND_WORDS.release : `${KIND_WORDS.write_off}: ${m.reason ?? ""}`) },
                { key: "item", label: "Product", render: (m) => `${m.itemName} · ${m.order?.number ?? ""} · ${m.batch || "—"}` },
                { key: "note", label: "Note", render: (m) => m.note || "—" },
                { key: "quantity", label: "Pieces", isNumeric: true, render: (m) => formatNumber(m.quantity) },
                { key: "status", label: "Move Status", render: (m) => <StatusBadge tabs={MOVE_TABS} status={m.status} /> },
                { key: "act", label: "", render: (m) => (mayAdjust && m.status !== "cancelled" ? <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setCancelling(m)}>Cancel…</Text> : "") },
              ]} />
            </ErpSection>
          </ErpCard>
        )}
      </Box>
      <FieldsDialog isOpen={!!writing} onClose={() => setWriting(null)} title="Write off finished goods" testId="fg-write-off" busy={busy} saveLabel="Write off"
        prompt={writing ? `${writing.itemName} · ${writing.order?.number} · batch ${writing.batch || "—"} · ${formatNumber(writing.quantity)} in ${writing.location}` : ""}
        initial={{ quantity: writing ? String(writing.quantity) : "", reasonCode: "" }}
        fields={[
          { key: "quantity", label: "Pieces", type: "number", min: 0, required: true },
          { key: "reasonCode", label: "Reason", type: "select", required: true, options: reasons.map((r) => [r.code, r.label]) },
          { key: "note", label: "Note", type: "textarea" },
        ]}
        check={(v) => (Number(v.quantity) > Number(writing?.quantity ?? 0) ? `Only ${formatNumber(writing?.quantity)} are in this lot` : noteNeeded(v.reasonCode) && !String(v.note ?? "").trim() ? "Say what it is (a note)" : "")}
        onSave={writeOff} />
      <FieldsDialog isOpen={!!moving} onClose={() => setMoving(null)} title="Move to another order" testId="fg-move" busy={busy} saveLabel="Move"
        prompt={moving ? `${moving.itemName} · ${moving.order?.number} · batch ${moving.batch || "—"}: to an open order of the same product at this plant` : ""}
        initial={{ quantity: moving ? String(moving.quantity) : "", toOrderId: "" }}
        fields={[
          { key: "quantity", label: "Pieces", type: "number", min: 0, required: true },
          { key: "toOrderId", label: "To order", type: "select", required: true, options: orders.map((o) => [String(idOf(o)), `${o.number} · ${o.clientName ?? ""} · ${formatNumber(o.quantity)}`]) },
          { key: "note", label: "Why", type: "textarea", required: true, placeholder: "e.g. overs kept for the repeat order" },
        ]}
        check={(v) => (Number(v.quantity) > Number(moving?.quantity ?? 0) ? `Only ${formatNumber(moving?.quantity)} are in this lot` : !orders.length ? "No other open order of this product" : "")}
        onSave={moveTo} />
      <FieldsDialog isOpen={!!releasing} onClose={() => setReleasing(null)} title="Release to usable" testId="fg-release" busy={busy} saveLabel="Release"
        prompt={releasing ? `${releasing.itemName} · ${releasing.order?.number} · batch ${releasing.batch || "—"}: out of quarantine into the finished goods store, usable for its order` : ""}
        initial={{ quantity: releasing ? String(releasing.quantity) : "" }}
        fields={[
          { key: "quantity", label: "Pieces", type: "number", min: 0, required: true },
          { key: "note", label: "Why they are fine", type: "textarea", required: true, placeholder: "e.g. checked again: the cartons are fine" },
        ]}
        check={(v) => (Number(v.quantity) > Number(releasing?.quantity ?? 0) ? `Only ${formatNumber(releasing?.quantity)} are in this lot` : "")}
        onSave={release} />
      <ReasonDialog isOpen={!!cancelling} title={`Cancel ${cancelling?.number}?`} prompt="Its pieces go back to the lot they came from." placeholder="Why (e.g. counted again: they are there)" confirmLabel="Cancel move" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(null)} />
    </Box>
  );
}
