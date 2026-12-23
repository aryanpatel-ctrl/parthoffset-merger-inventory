import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Link, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useDocTrail } from "../../order/components/DocTrail";
import QualityCheckDialog from "../components/QualityCheckDialog";
import { DocSteps, useEditing } from "../components/JobSheetParts";
import ReceiptDraft from "../components/ReceiptDraft";
import ReceiptPacks from "../components/ReceiptPacks";

/** A plain link to another document's page */
const DocLink = ({ to, children, testId }) => <Link as={RouterLink} to={to} color="fg.link" data-testid={testId}>{children}</Link>;
/** Its move to cancelled in its history: who, when, why */
const cancelledIn = (trail) => [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c?.field === "status" && c?.to === "cancelled"));

/**
 * A Production Receipt (backend/docs/manufacturing-erp-flow.md F5; ERPNext: a Manufacture stock entry): the job's pieces
 * into the finished goods store. Owner 2026-11-17, as the Work Order page: View (its plain address) reads only, with Edit
 * while it can still change; Edit shows its one next step on top, Quality Check, and Status ▾ (Cancel). Its own steps:
 * Received, Inspected (a cancelled one: Received, Cancelled in red). Only its own details: its pieces per product, its
 * scrap, its job and its check as plain links. No cost
 */
export default function ProductionReceiptDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: prd, error: failed, reload } = useFlowDoc(`/production-jobs/receipts/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  if (failed) return <DocNotFound name="Production Receipt" backTo="/admin/manufacturing/receipts" backLabel="Back to Production Receipts" error={failed} onRetry={reload} />;
  if (!prd) return <DocLoading name="Production Receipt" />;
  // A draft (owner 2026-12-02): nothing has moved yet; its own page, Submit posts it
  if (prd.draft) return <ReceiptDraft prd={prd} id={id} editing={editing} />;
  const jobId = prd.job._id ?? prd.job.id;
  const checkId = prd.check?._id ?? prd.check?.id;
  const cancelled = prd.status === "cancelled";
  const pieces = prd.cost?.pieces ?? (prd.lines ?? []).reduce((t, l) => t + Number(l.quantity || 0), 0);
  const scrapKg = prd.cost?.scrapKg ?? 0;
  // The job's last receipt with nothing more in it: nothing to inspect, and no category skipped anything
  const nothingIn = !prd.check && !(pieces > 0);
  // Its category skips QC: nothing of it waits for a check, and none was made
  const skipsQc = !nothingIn && !prd.check && !(prd.awaitingQc > 0);
  const mayUpdate = hasPermission("jobcardgenerate_update");
  // Its QC is decided with its own right (owner 2026-11-22: the one who makes the pieces is not the one who passes them)
  const mayInspect = hasPermission("fgQc_decide");
  // Something can still change while it is posted and not inspected: its check, or its cancel
  const mayEdit = (mayUpdate || mayInspect) && !cancelled && !prd.check;
  const mayChange = editing && mayUpdate;
  const cancel = async (reason) => {
    // With the version this page loaded: a receipt someone else changed since is refused (Reload), not cancelled blind
    await act(() => apiClient.post(`/production-jobs/receipts/${id}/cancel`, { reason, __v: prd.__v }), `${prd.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const decide = async (body) => {
    const done = await act(() => apiClient.post(`/fg-quality-checks/receipt/${id}`, body), "Decision saved", "Not saved");
    if (done) setInspecting(false);
  };
  // Its next step (owner 2026-11-17: the one button on top while its pieces wait for their check)
  const primary = editing && mayInspect && !cancelled && !prd.check && !skipsQc && !nothingIn ? { label: "Quality Check", onClick: () => setInspecting(true) } : undefined;
  const statusMenu = mayChange ? [{ label: "Cancel…", danger: true, hidden: cancelled || !!prd.check, onClick: () => setCancelling(true) }] : [];

  const gone = cancelled ? cancelledIn(trail) : null;
  const steps = cancelled
    ? [{ step: 1, label: "Received", status: "posted" }, { step: 2, label: "Cancelled", status: "cancelled" }]
    : [{ step: 1, label: "Received", status: "posted" }, { step: 2, label: nothingIn ? "Nothing to inspect" : skipsQc ? "Usable (no QC)" : "Inspected", status: "inspected" }];
  const current = cancelled || prd.check || skipsQc || nothingIn ? 2 : 1;
  const info = {
    1: (
      <Box data-testid="prd-step-received">
        <Text fontSize="sm" color="fg.muted">{`Received ${formatDate(prd.receiptDate)}${prd.by ? ` by ${prd.by}` : ""}: ${formatNumber(pieces)} pieces into the finished goods store${prd.final ? ", the job's last receipt" : ""}.`}</Text>
        {scrapKg > 0 && <Text fontSize="sm" color="fg.muted" mt={1}>{`${formatNumber(scrapKg)} Kg of scrap to the scrap yard.`}</Text>}
      </Box>
    ),
    2: cancelled ? (
      <Box data-testid="prd-step-cancelled">
        <Text fontSize="sm" color="fg.muted">{`Cancelled${gone?.at ? ` ${formatDate(gone.at)}` : ""}${gone?.by ? ` by ${gone.by}` : ""}: its pieces left the finished goods store and its material went back into the job's work in process.`}</Text>
        {gone?.reason && <Text fontSize="sm" color="fg.muted" mt={1}>{`Why: ${gone.reason}`}</Text>}
      </Box>
    ) : prd.check ? (
      <Box data-testid="prd-step-inspected">
        <Text fontSize="sm" color="fg.muted">Inspected on <DocLink to={`/admin/manufacturing/quality/${checkId}`}>{prd.check.number}</DocLink>: its accepted pieces are usable, its rejected ones in quarantine.</Text>
      </Box>
    ) : nothingIn ? (
      <Box data-testid="prd-step-inspected">
        <Text fontSize="sm" color="fg.muted">The job's last receipt: nothing more came in, so there is nothing to inspect.</Text>
      </Box>
    ) : skipsQc ? (
      <Box data-testid="prd-step-inspected">
        <Text fontSize="sm" color="fg.muted">Its category skips QC: its pieces went straight to usable stock.</Text>
      </Box>
    ) : null,
  };

  // A line only while it asks something (its pieces wait for their check): inspected, skipped or cancelled, the step's
  // own story says it (ERP deep dive 2026-12-22: "Inspected on FQC-…" was said twice in a row)
  const headline = !cancelled && !prd.check && !nothingIn && !skipsQc ? { color: "blue", text: `${formatNumber(prd.awaitingQc)} pieces wait for their quality check.` } : null;

  return (
    <Box bg="white" minH="100%">
      <Helmet><title>{`${prd.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={prd.number}
        indicator={<span data-testid="prd-status"><IndicatorPill type="productionReceipt" doc={prd} /></span>}
        subtitle={`${prd.job.number} · ${formatDate(prd.receiptDate)}${prd.final ? " · the job's last receipt" : ""}${prd.rework ? " · rework" : ""}`}
        // Like inventory (owner 2026-12-14): received and checked (or its category skips QC), the job goes on at its Work Order
        primary={(editing ? primary : undefined) ?? (prd.status === "posted" && (prd.check || skipsQc) && !["closed", "cancelled"].includes(prd.job.status) ? { label: "Open Work Order", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${jobId}`) } : undefined)}
        secondary={!editing && mayEdit ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/receipts/edit/${id}`) }] : []}
        menus={editing ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }}>
          <DocSteps steps={steps} current={current} info={info} testId="prd-steps" stopped={cancelled} done={current === 2 && !cancelled} />
          {headline && <Box mt={4}><ErpHeadline color={headline.color} testId="prd-headline">{headline.text}</ErpHeadline></Box>}
        </ErpCard>
        <ErpCard testId="prd-details">
          <ErpSection title="Production Receipt details">
            <ErpFields columns={[
              // Its job, date and kind are in the head; its job, check and rework card in Connections (said once)
              [
                { label: "Pieces", value: formatNumber(pieces), testId: "prd-pieces" },
                { label: "Scrap", value: scrapKg > 0 ? `${formatNumber(scrapKg)} Kg` : null, testId: "prd-scrap" },
              ],
              [
                // Beyond the order and its overs (owner 2026-12-13): kept in finished goods, not counted as received
                { label: "Extra pieces", value: prd.extra ? <Tooltip label={(prd.extra.lines ?? []).map((l) => `${l.itemName}: ${formatNumber(l.quantity)} (batch ${l.batch})`).join(" · ")} hasArrow><Text as="span" textDecoration="underline dotted" cursor="help">{`${formatNumber(prd.extra.pieces)} in finished goods stock, checked with this receipt's QC`}</Text></Tooltip> : null, testId: "prd-extra" },
                { label: "Waiting for QC", value: !prd.check && !skipsQc && !nothingIn && !cancelled ? `${formatNumber(prd.awaitingQc)} pieces` : null },
                { label: "Note", value: prd.note },
              ],
            ]} />
          </ErpSection>
          <ErpSection title={prd.lines.length > 1 ? "Pieces per product" : "Product"}>
            {/* One product: its pieces are the Pieces above, not a second time in its row */}
            <ErpGrid testId="prd-lines" rows={prd.lines} rowKey={(l) => l.lineNo} columns={[
              { key: "itemName", label: "Finished goods item" }, { key: "orderNumber", label: "Order" }, { key: "batch", label: "Batch" },
              ...(prd.lines.length > 1 ? [{ key: "quantity", label: "Pieces", isNumeric: true, render: (l) => formatNumber(l.quantity) }] : []),
            ]} />
          </ErpSection>
          {!cancelled && <ReceiptPacks receiptId={id} mayChange={mayUpdate} />}
        </ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its job, its quality check, its rework card */}
        <ErpSidebar side="right" testId="prd-connections" groups={[
          { label: "Work Order", items: [{ key: jobId, label: prd.job.number, to: `/admin/manufacturing/jobs/${jobId}`, testId: "prd-job" }] },
          { label: "Quality Check", empty: skipsQc ? "Its category skips QC" : nothingIn || cancelled ? undefined : "Not inspected yet", items: prd.check ? [{ key: checkId, label: prd.check.number, to: `/admin/manufacturing/quality/${checkId}`, testId: "prd-check" }] : [] },
          { label: "Rework card", items: prd.rework ? [{ key: prd.rework._id ?? prd.rework.id, label: prd.rework.number, to: `/admin/manufacturing/operation-cards/${prd.rework._id ?? prd.rework.id}` }] : [] },
        ]} />
      </Flex>
      <QualityCheckDialog isOpen={inspecting} onClose={() => setInspecting(false)} receiptId={id} onSave={decide} busy={busy} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${prd.number}?`} prompt="Its pieces leave the finished goods store and its material goes back into the job's work in process. Only the job's latest receipt, while its goods are untouched."
        placeholder="Why (e.g. cartons counted twice)" confirmLabel="Cancel receipt" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
