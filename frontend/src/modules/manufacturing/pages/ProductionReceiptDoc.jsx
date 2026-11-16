import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import DocTimeline from "../../../shared/doc/DocTimeline";
import QualityCheckDialog from "../components/QualityCheckDialog";

/** One figure of the dashboard: its label small, its value large */
function Figure({ label, value, testId }) {
  return (
    <Box data-testid={testId}>
      <Text fontSize="xs" color="fg.subtle">{label}</Text>
      <Text fontSize="xl" fontWeight="semibold" color="fg.heading">{value}</Text>
    </Box>
  );
}

/**
 * A Production Receipt (backend/docs/manufacturing-erp-flow.md F5; ERPNext: a Manufacture stock entry): the job's
 * pieces into the finished goods store, the material used out of its work in process, and their value. Its head: the
 * number, its status, Status ▾ (Cancel the latest). Tabs: Received (its products), Material used, Cost
 */
export default function ProductionReceiptDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: prd, error: failed, reload } = useFlowDoc(`/production-jobs/receipts/${id}`);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  if (failed) return <DocNotFound name="Production Receipt" backTo="/admin/manufacturing/jobs" backLabel="Back to Production Jobs" error={failed} onRetry={reload} />;
  if (!prd) return <DocLoading name="Production Receipt" />;
  const jobId = prd.job._id ?? prd.job.id;
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/production-jobs/receipts/${id}/cancel`, { reason }), `${prd.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const c = prd.cost;
  const checkId = prd.check?._id ?? prd.check?.id;
  const mayInspect = hasPermission("jobcardgenerate_update") && prd.status === "posted" && !prd.check && prd.awaitingQc > 0;
  const decide = async (body) => {
    const done = await act(() => apiClient.post(`/fg-quality-checks/receipt/${id}`, body), "Decision saved", "Not saved");
    if (done) setInspecting(false);
  };
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${prd.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={prd.number}
        indicator={<span data-testid="prd-status"><IndicatorPill type="productionReceipt" doc={prd} /></span>}
        subtitle={`${prd.job.number} · ${formatDate(prd.receiptDate)}${prd.final ? " · the job's last receipt" : ""}`}
        primary={mayInspect ? { label: "Quality Check", onClick: () => setInspecting(true) } : undefined}
        menus={[{ label: "Status", items: [{ label: "Cancel…", danger: true, hidden: !hasPermission("jobcardgenerate_update") || prd.status !== "posted" || !!prd.check, onClick: () => setCancelling(true) }] }]}
        more={[{ label: "Open the job", onClick: () => navigate(`/admin/manufacturing/jobs/${jobId}`) }, { label: "Reload", onClick: reload }]}
        busy={busy}
      />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="prd-sidebar" groups={[
          { label: "Job", items: [{ label: prd.job.number, sub: "Production Job", status: { type: "job", doc: prd.job }, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Quality", items: prd.check ? [{ label: prd.check.number, sub: "FG Quality Check", to: `/admin/manufacturing/quality/${checkId}` }] : [], empty: prd.awaitingQc > 0 ? `${formatNumber(prd.awaitingQc)} pieces wait for their QC` : "Its category skips QC",
            action: mayInspect ? { label: "+ Check", onClick: () => setInspecting(true) } : undefined },
          { label: "Rework", items: prd.rework ? [{ label: prd.rework.number, sub: "The rework card it took in", to: `/admin/manufacturing/operation-cards/${prd.rework._id ?? prd.rework.id}` }] : [] },
          { label: "Scrap", items: c.scrapKg > 0 ? [{ label: `${formatNumber(c.scrapKg)} Kg to the scrap yard`, sub: formatMoney(c.scrap), to: "/admin/manufacturing/scrap" }] : [] },
        ]}
          meta={[{ key: "by", text: `Made by ${prd.by || "System"}${prd.at ? ` · ${timeAgo(prd.at)}` : ""}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="prd-dashboard">
            <Box mb={4}>
              <ErpHeadline color={prd.status === "cancelled" ? "red" : "green"}>
                {prd.status === "cancelled" ? "Cancelled: its postings are reversed." : prd.check ? `${formatNumber(c.pieces)} pieces in the finished goods store, inspected on ${prd.check.number}.` : prd.awaitingQc > 0 ? `${formatNumber(prd.awaitingQc)} pieces in the finished goods store, waiting for their QC.` : `${formatNumber(c.pieces)} pieces in the finished goods store, usable (their category skips QC).`}
              </ErpHeadline>
            </Box>
            <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(5, 1fr)" }} gap={6}>
              <Figure label="Pieces" value={formatNumber(c.pieces)} testId="prd-pieces" />
              <Figure label="Material" value={formatMoney(c.material)} />
              <Figure label="Machine and labour" value={formatMoney(c.operating)} />
              {c.scrapKg > 0 && <Figure label={`Scrap (${formatNumber(c.scrapKg)} Kg)`} value={`− ${formatMoney(c.scrapCredit ?? 0)}`} testId="prd-scrap" />}
              <Figure label="Per piece" value={formatMoney(c.perPiece)} testId="prd-per-piece" />
            </Grid>
          </ErpCard>
          <ErpCard>
            <DocTabs stickyTop="64px" tabs={[
              { key: "received", label: "Received", content: (
                <ErpSection title="Finished goods">
                  <ErpGrid testId="prd-lines" rows={prd.lines} rowKey={(l) => l.lineNo} columns={[
                    { key: "itemName", label: "Finished goods item" }, { key: "orderNumber", label: "Order" }, { key: "batch", label: "Batch" },
                    { key: "quantity", label: "Pieces", isNumeric: true, render: (l) => formatNumber(l.quantity) },
                    { key: "rate", label: "Rate", isNumeric: true, render: (l) => formatMoney(l.rate) },
                    { key: "value", label: "Value", isNumeric: true, render: (l) => formatMoney(l.value) },
                  ]} />
                </ErpSection>
              ) },
              { key: "used", label: "Material used", content: (
                <ErpSection title="Out of the job's work in process">
                  <ErpGrid testId="prd-used" rows={prd.used} rowKey={(u, i) => `${u.itemName}-${u.batch}-${i}`} empty="No material was in its work in process" columns={[
                    { key: "itemName", label: "Material" }, { key: "batch", label: "Batch", render: (u) => u.batch || "—" },
                    { key: "quantity", label: "Quantity", isNumeric: true, render: (u) => `${formatNumber(u.quantity)} ${u.uom}` },
                    { key: "value", label: "Value", isNumeric: true, render: (u) => formatMoney(u.value) },
                  ]} />
                </ErpSection>
              ) },
              { key: "cost", label: "Cost", content: (
                <ErpSection title="Its value">
                  <ErpFields columns={[
                    [{ label: "Material used", value: formatMoney(c.material) }, { label: "Machine and labour time", value: formatMoney(c.operating) }],
                    [{ label: "Total", value: formatMoney(c.total) }, { label: "Per piece", value: formatMoney(c.perPiece) }],
                  ]} />
                  {prd.note && <Text fontSize="sm" color="fg.muted" mt={4}>{prd.note}</Text>}
                </ErpSection>
              ) },
            ]} />
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="prd-activity" /></ErpCard>
        </Box>
      </Flex>
      <QualityCheckDialog isOpen={inspecting} onClose={() => setInspecting(false)} receiptId={id} onSave={decide} busy={busy} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${prd.number}?`} prompt="Its pieces leave the finished goods store and its material goes back into the job's work in process. Only the job's latest receipt, while its goods are untouched."
        placeholder="Why (e.g. cartons counted twice)" confirmLabel="Cancel receipt" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
