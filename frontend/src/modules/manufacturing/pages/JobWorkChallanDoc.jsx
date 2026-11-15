import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { InwardDialog } from "../components/JobWorkDialogs";

/** One figure: its label small, its value large */
function Figure({ label, value, testId }) {
  return <Box data-testid={testId}><Text fontSize="xs" color="fg.subtle">{label}</Text><Text fontSize="lg" fontWeight="semibold" color="fg.heading">{value}</Text></Box>;
}

/**
 * A Job Work Challan (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55 delivery challan): what of a job went
 * to a job worker for an outside step, what came back on each inward and what was used up there, what is still there
 * and by when it is due back (section 143). Record inward, cancel an inward or the challan, print it
 */
export default function JobWorkChallanDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("jobcardgenerate_update");
  const { doc: ch, error: failed, reload } = useFlowDoc(`/job-work/${id}`);
  const { busy, act } = useDocAction();
  const [receiving, setReceiving] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  if (failed) return <DocNotFound name="Job Work Challan" backTo="/admin/manufacturing/job-work" backLabel="Back to Job Work Challans" error={failed} onRetry={reload} />;
  if (!ch) return <DocLoading name="Job Work Challan" />;
  const out = ["sent", "partly_received"].includes(ch.status);
  const outstanding = ch.lines.reduce((t, l) => t + l.outstanding, 0);
  const inward = async (body) => {
    if (await act(() => apiClient.post(`/job-work/${id}/inwards`, body), "Inward recorded", "Not recorded")) setReceiving(false);
  };
  const cancel = async (reason) => {
    const what = cancelling;
    setCancelling(null);
    if (what === "challan") await act(() => apiClient.post(`/job-work/${id}/cancel`, { reason }), `${ch.number} is cancelled`, "Not cancelled");
    else await act(() => apiClient.post(`/job-work/${id}/inwards/${what}/cancel`, { reason }), `Inward ${what} cancelled`, "Not cancelled");
  };
  const opcId = ch.opcId?._id ?? ch.opcId;
  const jobId = ch.cardId?._id ?? ch.cardId;
  const headline = ch.status === "cancelled" ? { color: "red", text: "Cancelled: its goods are back in the job's work in process." }
    : ch.status === "received" ? { color: "green", text: "Everything came back (or was used up at the job worker)." }
      : ch.overdue ? { color: "red", text: `Overdue: ${formatNumber(outstanding)} still at ${ch.supplierName}, due back by ${formatDate(ch.dueBack)}.` }
        : { color: "orange", text: `${formatNumber(outstanding)} at ${ch.supplierName}, due back by ${formatDate(ch.dueBack)}.` };
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${ch.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={ch.number} indicator={<span data-testid="jwc-status"><IndicatorPill type="jobWork" doc={ch} /></span>}
        subtitle={`${ch.supplierName} · ${ch.operation} · ${ch.jobNumber} · ${formatDate(ch.challanDate)}`}
        primary={mayChange && out ? { label: "Record inward", onClick: () => setReceiving(true) } : undefined}
        menus={[{ label: "Status", items: [{ label: "Cancel…", danger: true, hidden: !mayChange || ch.status !== "sent", onClick: () => setCancelling("challan") }] }]}
        more={[{ label: "Print challan", onClick: () => window.print() }, { label: "Open the Operation Card", onClick: () => navigate(`/admin/manufacturing/operation-cards/${opcId}`) }, { label: "Reload", onClick: reload }]} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="jwc-sidebar" groups={[
          { label: "Job worker", items: [{ label: ch.supplierName, sub: ch.gstin ? `GSTIN ${ch.gstin}` : "Unregistered" }] },
          { label: "For", items: [{ label: ch.opcNumber, sub: `${ch.operation} · Operation Card`, to: `/admin/manufacturing/operation-cards/${opcId}` }, { label: ch.jobNumber, sub: "Production Job", to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Inwards", count: ch.inwards.filter((w) => !w.cancelledAt).length || undefined, items: ch.inwards.filter((w) => !w.cancelledAt).map((w) => ({ key: w.inwardNo, label: `Inward ${w.inwardNo}`, sub: `${formatDate(w.inwardDate)}${w.supplierDocNo ? ` · ${w.supplierDocNo}` : ""}` })),
            empty: "Nothing back yet", action: mayChange && out ? { label: "+ Inward", onClick: () => setReceiving(true) } : undefined },
          { label: "Related", items: [{ label: "ITC-04", to: "/admin/manufacturing/reports/itc04" }, { label: "Job Work Challans", to: "/admin/manufacturing/job-work" }] },
        ]} meta={[{ key: "at", text: `Made ${timeAgo(ch.at)}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="jwc-dashboard">
            <Box mb={4}><ErpHeadline color={headline.color} testId="jwc-headline">{headline.text}</ErpHeadline></Box>
            <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={6}>
              <Figure label="Job worker" value={ch.supplierName} />
              <Figure label="GSTIN" value={ch.gstin || "—"} />
              <Figure label="Taxable value" value={formatMoney(ch.value)} testId="jwc-value" />
              <Figure label="Still there" value={formatNumber(outstanding)} testId="jwc-outstanding" />
            </Grid>
          </ErpCard>
          <ErpCard>
            <ErpSection title="Goods sent (Rule 55: for job work, not for sale)" right={<Text fontSize="xs" color="fg.subtle">{`${ch.vehicleNo ? `Vehicle ${ch.vehicleNo} · ` : ""}due back by ${formatDate(ch.dueBack)}`}</Text>}>
              <ErpGrid testId="jwc-lines" rows={ch.lines} rowKey={(l) => l.lineNo} columns={[
                { key: "item", label: "Description", render: (l) => <><Text fontSize="sm">{l.description || l.itemName}</Text><Text fontSize="xs" color="fg.subtle">{`${l.itemName}${l.batch ? ` · batch ${l.batch}` : ""}${l.hsn ? ` · HSN ${l.hsn}` : ""}`}</Text></> },
                { key: "quantity", label: "Sent", isNumeric: true, render: (l) => `${formatNumber(l.quantity)} ${l.uom}` },
                { key: "value", label: "Value", isNumeric: true, render: (l) => formatMoney(l.value) },
                { key: "back", label: "Came back", isNumeric: true, render: (l) => formatNumber(l.back) },
                { key: "used", label: "Used there", isNumeric: true, render: (l) => formatNumber(l.used) },
                { key: "outstanding", label: "Still there", isNumeric: true, render: (l) => (l.outstanding ? <Text as="span" color={ch.overdue ? "indicator.red.fg" : undefined}>{formatNumber(l.outstanding)}</Text> : "0") },
              ]} />
              {ch.note && <Text fontSize="sm" color="fg.muted" mt={3}>{ch.note}</Text>}
            </ErpSection>
            <ErpSection title="Inwards">
              <ErpGrid testId="jwc-inwards" rows={ch.inwards} rowKey={(w) => w.inwardNo} empty="Nothing came back yet" columns={[
                { key: "no", label: "Inward", render: (w) => <Text as="span" textDecoration={w.cancelledAt ? "line-through" : undefined}>{`${w.inwardNo} · ${formatDate(w.inwardDate)}`}</Text> },
                { key: "doc", label: "Their document", render: (w) => w.supplierDocNo || "" },
                { key: "lines", label: "Back / used there", render: (w) => w.lines.map((l) => `line ${l.lineNo}: ${formatNumber(l.back)} / ${formatNumber(l.used)}`).join(" · ") },
                { key: "state", label: "", render: (w) => (w.cancelledAt ? <Text as="span" fontSize="xs" color="indicator.red.fg">{`Cancelled: ${w.cancelReason}`}</Text>
                  : mayChange ? <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setCancelling(w.inwardNo)}>Cancel…</Text> : "") },
              ]} />
            </ErpSection>
          </ErpCard>
        </Box>
      </Flex>
      <InwardDialog isOpen={receiving} onClose={() => setReceiving(false)} challan={ch} onSave={inward} busy={busy} />
      <ReasonDialog isOpen={cancelling !== null} title={cancelling === "challan" ? `Cancel ${ch.number}?` : `Cancel inward ${cancelling}?`}
        prompt={cancelling === "challan" ? "Its goods are back in the job's work in process. Only while nothing came back on it." : "What it brought back goes back to the job worker, and its step entry is reversed (the step's latest only)."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(null)} />
    </Box>
  );
}
