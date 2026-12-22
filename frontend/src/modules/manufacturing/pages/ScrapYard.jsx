import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Input, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection } from "../../../shared/erp";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";
import FieldsDialog from "../components/FieldsDialog";

/** A Scrap Sale's tabs (owner 2026-11-17: one per status, no status dropdown) */
const SALE_TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["sold", "cancelled"] },
  sold: { label: "Sold", color: "#1BC5BD", statuses: ["sold"] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
};
const saleStatus = (s) => (s.status === "cancelled" ? "cancelled" : "sold");

/**
 * The Scrap Yard (scrap as stock; ERPNext: the scrap warehouse): what is in the plant's scrap yard by weight, the
 * receipts whose waste brought it, and the Scrap Sales that sold it (New Scrap Sale; a sale cancelled puts it back).
 * No cost here (owner 2026-11-17): only what a sale was sold for
 */
export default function ScrapYard() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const maySell = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [data, setData] = useState(null);
  const [selling, setSelling] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const read = useCallback(() => { apiClient.get("/scrap").then((res) => setData(res.data)).catch(() => setData({ lots: [], sales: [], received: [], failed: true })); }, []);
  useEffect(() => { read(); }, [read]);
  const lots = data?.lots ?? [];
  const matches = (...words) => !q.trim() || words.filter(Boolean).join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const sales = (data?.sales ?? []).filter((s) => SALE_TABS[tab].statuses.includes(saleStatus(s)) && matches(s.number, s.buyer, s.vehicleNo));
  const inYard = lots.reduce((t, l) => t + l.quantity, 0);
  // A lot is its plant's yard and its scrap item: the sale goes out of that plant's yard
  const idOf = (x) => String(x?._id ?? x ?? "");
  const lotKey = (l) => `${idOf(l.plantId)}|${idOf(l.itemId)}`;
  const sell = async (v) => {
    const lot = lots.find((l) => lotKey(l) === v.lot) ?? lots[0];
    if (await act(() => apiClient.post("/scrap/sales", { plantId: idOf(lot?.plantId) || undefined, buyer: v.buyer, vehicleNo: v.vehicleNo, lines: [{ itemId: idOf(lot?.itemId), quantity: Number(v.quantity), rate: Number(v.rate) }] }), { title: "Scrap sold", message: `${formatNumber(v.quantity)} ${lot?.uom ?? "Kg"} of ${lot?.itemName ?? "scrap"} sold to ${v.buyer}` }, "Not sold")) { setSelling(false); read(); }
  };
  const cancel = async (reason) => {
    const s = cancelling;
    await act(() => apiClient.post(`/scrap/sales/${s._id ?? s.id}/cancel`, { reason }), { title: "Sale cancelled", message: `${s.number} is cancelled: its scrap is back in the yard` }, "Not cancelled", { rethrow: true });
    setCancelling(null);
    read();
  };
  return (
    <Box bg="white" minH="100%" data-testid="scrap-yard">
      <Helmet><title>Scrap Yard | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Scrap Yard" subtitle={data ? `${formatNumber(inYard)} Kg in the yard` : "The jobs' waste, by weight, and what was sold"}
        primary={maySell && lots.length ? { label: "New Scrap Sale", onClick: () => setSelling(true) } : undefined} busy={busy} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {!data ? <Skeleton h="120px" /> : (
          <ErpCard>
            <Flex px={4} pt={4}><Input size="sm" w="16rem" placeholder="Sale number, buyer or vehicle" aria-label="Search scrap sales" value={q} onChange={(e) => setQ(e.target.value)} /></Flex>
            <ErpSection title="In the yard">
              <ErpGrid testId="yard-lots" rows={lots} rowKey={(l, i) => `${l.itemName}-${i}`} empty="The scrap yard is empty" columns={[
                { key: "itemName", label: "Scrap" }, { key: "location", label: "Yard" },
                { key: "quantity", label: "Quantity", isNumeric: true, render: (l) => `${formatNumber(l.quantity)} ${l.uom}` },
              ]} />
            </ErpSection>
            <ErpSection title="Sales" right={<StatusTabs tabs={SALE_TABS} tab={tab} onTab={setTab} testId="scrap-sales-tabs" />}>
              <ErpGrid testId="yard-sales" rows={sales} rowKey={(s) => s._id ?? s.id} empty="No scrap sold yet" columns={[
                { key: "number", label: "Sale", render: (s) => <><Text fontSize="sm" fontWeight="medium">{s.number}</Text><Text fontSize="xs" color="fg.subtle">{formatDate(s.saleDate)}</Text></> },
                { key: "buyer", label: "Buyer", render: (s) => `${s.buyer}${s.vehicleNo ? ` · ${s.vehicleNo}` : ""}` },
                { key: "kg", label: "Quantity", isNumeric: true, render: (s) => s.lines.map((l) => `${formatNumber(l.quantity)} ${l.uom}`).join(", ") },
                // The scrap sale's amount: kept on purpose (owner 2026-11-17)
                { key: "amount", label: "Sold for", isNumeric: true, render: (s) => formatMoney(s.amount) },
                { key: "saleStatus", label: "Sale Status", render: (s) => <StatusBadge tabs={SALE_TABS} status={saleStatus(s)} /> },
                { key: "act", label: "", render: (s) => (maySell && s.status !== "cancelled" ? <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setCancelling(s)}>Cancel…</Text> : "") },
              ]} />
            </ErpSection>
            <ErpSection title="From the jobs' receipts">
              <ErpGrid testId="yard-received" rows={data.received ?? []} rowKey={(r) => r._id ?? r.id} onRowClick={(r) => navigate(`/admin/manufacturing/receipts/${r._id ?? r.id}`)} empty="No receipt brought scrap yet" columns={[
                { key: "number", label: "Receipt", render: (r) => `${r.number} · ${r.jobNumber}` }, { key: "date", label: "Date", render: (r) => formatDate(r.receiptDate) },
                { key: "kg", label: "Scrap", isNumeric: true, render: (r) => `${formatNumber(r.kg)} Kg` },
              ]} />
            </ErpSection>
          </ErpCard>
        )}
      </Box>
      <FieldsDialog isOpen={selling} onClose={() => setSelling(false)} title="New Scrap Sale" testId="scrap-sale-dialog" busy={busy} saveLabel="Sell"
        prompt="Out of the scrap yard to the buyer, by weight at the price a Kg."
        initial={{ lot: lots[0] ? lotKey(lots[0]) : "" }}
        fields={[
          { key: "lot", label: "Scrap", type: "select", required: true, options: lots.map((l) => [lotKey(l), `${l.itemName} · ${formatNumber(l.quantity)} ${l.uom} · ${l.location}`]) },
          { key: "quantity", label: "Quantity (Kg)", type: "number", min: 0, required: true },
          { key: "rate", label: "Price a Kg", type: "number", min: 0, required: true },
          { key: "buyer", label: "Buyer", type: "text", required: true },
          { key: "vehicleNo", label: "Vehicle", type: "text" },
        ]}
        check={(v) => (Number(v.quantity) > 0 ? "" : "How many Kg?")} onSave={sell} />
      <ReasonDialog isOpen={!!cancelling} title={`Cancel ${cancelling?.number}?`} prompt="Its scrap goes back in the yard." placeholder="Why (e.g. the buyer did not come)" confirmLabel="Cancel sale" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(null)} />
    </Box>
  );
}
