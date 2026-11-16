import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection, ErpStatusFilter, IndicatorPill } from "../../../shared/erp";
import FieldsDialog from "../components/FieldsDialog";

function Figure({ label, value, testId }) {
  return <Box data-testid={testId}><Text fontSize="xs" color="fg.subtle">{label}</Text><Text fontSize="lg" fontWeight="semibold" color="fg.heading">{value}</Text></Box>;
}

/**
 * The Scrap Yard (scrap as stock; ERPNext: the scrap warehouse): what is in the plant's scrap yard, the receipts whose
 * waste brought it (by weight, at the scrap's rate), and the Scrap Sales that sold it (New Scrap Sale; a sale cancelled
 * puts it back)
 */
export default function ScrapYard() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const maySell = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [data, setData] = useState(null);
  const [selling, setSelling] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const read = useCallback(() => { apiClient.get("/scrap").then((res) => setData(res.data)).catch(() => setData({ lots: [], sales: [], received: [], failed: true })); }, []);
  useEffect(() => { read(); }, [read]);
  const lots = data?.lots ?? [];
  const sell = async (v) => {
    const lot = lots.find((l) => (l.itemId?._id ?? l.itemId) === v.itemId) ?? lots[0];
    if (await act(() => apiClient.post("/scrap/sales", { buyer: v.buyer, vehicleNo: v.vehicleNo, lines: [{ itemId: v.itemId || (lot?.itemId?._id ?? lot?.itemId), quantity: Number(v.quantity), rate: Number(v.rate) }] }), "Scrap sold", "Not sold")) { setSelling(false); read(); }
  };
  const cancel = async (reason) => {
    const s = cancelling;
    await act(() => apiClient.post(`/scrap/sales/${s._id ?? s.id}/cancel`, { reason }), `${s.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(null);
    read();
  };
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="scrap-yard">
      <Helmet><title>Scrap Yard | Parthoffset</title></Helmet>
      <ErpPageHead title="Scrap Yard" subtitle="The jobs' waste, by weight, and what was sold"
        primary={maySell && lots.length ? { label: "New Scrap Sale", onClick: () => setSelling(true) } : undefined}
        more={[{ label: "Production Jobs", onClick: () => navigate("/admin/manufacturing/jobs") }, { label: "Waste vs allowance", onClick: () => navigate("/admin/manufacturing/reports/waste") }, { label: "Reload", onClick: read }]} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <Box flex="1" minW={0} w="100%">
          {!data ? <Skeleton h="120px" /> : (
            <>
              <ErpCard mb={4} p={{ base: 3, md: 5 }}>
                <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(3, 1fr)" }} gap={6}>
                  <Figure label="In the yard" value={`${formatNumber(lots.reduce((t, l) => t + l.quantity, 0))} Kg`} testId="yard-kg" />
                  <Figure label="Its value" value={formatMoney(lots.reduce((t, l) => t + l.value, 0))} />
                  <Figure label="Sold (shown)" value={formatMoney((data.sales ?? []).filter((s) => s.status !== "cancelled").reduce((t, s) => t + s.amount, 0))} />
                </Grid>
              </ErpCard>
              <ErpCard>
                <ErpSection title="In the yard">
                  <ErpGrid testId="yard-lots" rows={lots} rowKey={(l, i) => `${l.itemName}-${i}`} empty="The scrap yard is empty" columns={[
                    { key: "itemName", label: "Scrap" }, { key: "location", label: "Yard" },
                    { key: "quantity", label: "Quantity", isNumeric: true, render: (l) => `${formatNumber(l.quantity)} ${l.uom}` },
                    { key: "value", label: "Value", isNumeric: true, render: (l) => formatMoney(l.value) },
                  ]} />
                </ErpSection>
                <ErpSection title="Sales">
                  <ErpGrid testId="yard-sales" rows={data.sales ?? []} rowKey={(s) => s._id ?? s.id} empty="No scrap sold yet" columns={[
                    { key: "number", label: "Sale", render: (s) => <><Text fontSize="sm" fontWeight="medium">{s.number}</Text><Text fontSize="xs" color="fg.subtle">{formatDate(s.saleDate)}</Text></> },
                    { key: "status", label: "Status", render: (s) => <IndicatorPill label={s.status === "cancelled" ? "Cancelled" : "Sold"} color={s.status === "cancelled" ? "red" : "green"} /> },
                    { key: "buyer", label: "Buyer", render: (s) => `${s.buyer}${s.vehicleNo ? ` · ${s.vehicleNo}` : ""}` },
                    { key: "kg", label: "Quantity", isNumeric: true, render: (s) => s.lines.map((l) => `${formatNumber(l.quantity)} ${l.uom}`).join(", ") },
                    { key: "amount", label: "Sold for", isNumeric: true, render: (s) => formatMoney(s.amount) },
                    { key: "book", label: "Book value", isNumeric: true, render: (s) => formatMoney(s.bookValue) },
                    { key: "act", label: "", render: (s) => (maySell && s.status !== "cancelled" ? <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setCancelling(s)}>Cancel…</Text> : "") },
                  ]} />
                </ErpSection>
                <ErpSection title="From the jobs' receipts">
                  <ErpGrid testId="yard-received" rows={data.received ?? []} rowKey={(r) => r._id ?? r.id} onRowClick={(r) => navigate(`/admin/manufacturing/receipts/${r._id ?? r.id}`)} empty="No receipt brought scrap yet" columns={[
                    { key: "number", label: "Receipt", render: (r) => `${r.number} · ${r.jobNumber}` }, { key: "date", label: "Date", render: (r) => formatDate(r.receiptDate) },
                    { key: "kg", label: "Scrap", isNumeric: true, render: (r) => `${formatNumber(r.kg)} Kg` }, { key: "value", label: "Value", isNumeric: true, render: (r) => formatMoney(r.value) },
                  ]} />
                </ErpSection>
              </ErpCard>
            </>
          )}
        </Box>
      </Flex>
      <FieldsDialog isOpen={selling} onClose={() => setSelling(false)} title="New Scrap Sale" testId="scrap-sale-dialog" busy={busy} saveLabel="Sell"
        prompt="Out of the scrap yard to the buyer, by weight at the price a Kg."
        initial={{ itemId: lots[0] ? String(lots[0].itemId?._id ?? lots[0].itemId) : "" }}
        fields={[
          { key: "itemId", label: "Scrap", type: "select", required: true, options: lots.map((l) => [String(l.itemId?._id ?? l.itemId), `${l.itemName} · ${formatNumber(l.quantity)} ${l.uom}`]) },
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
