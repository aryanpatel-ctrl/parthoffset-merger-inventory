import { useState } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useEditing } from "../components/JobSheetParts";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";

/**
 * A WIP Transfer (owner 2026-12-14, the final flow): QC-accepted output of one step sent to the next. In Transit →
 * Receive (the next step may take it from then on); Cancel while in transit (the pieces stay at the step that sent them)
 */
export default function WipTransferDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const { hasPermission } = usePermission();
  const mayMove = editing && hasPermission("jobcardgenerate_update");
  const { doc: t, error: failed, reload } = useFlowDoc(`/wip-transfers/${id}`);
  const { busy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(false);
  if (failed) return <DocNotFound name="WIP Transfer" backTo="/admin/manufacturing/wip-transfers" backLabel="Back to WIP Transfers" error={failed} onRetry={reload} />;
  if (!t) return <DocLoading name="WIP Transfer" />;

  const qty = `${formatNumber(t.quantity)} ${t.unit}`;
  const inTransit = t.status === "in_transit";
  const receive = () => act(() => apiClient.post(`/wip-transfers/${id}/receive`, {}), { title: "Received", message: `${t.number}: ${qty} received at ${t.to?.label ?? "the next step"}` }, "Not received");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/wip-transfers/${id}/cancel`, { reason }), { title: "Cancelled", message: `${t.number} cancelled: the pieces stay at ${t.from?.label ?? "the step that sent them"}` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const headline = t.status === "cancelled" ? { color: "red", text: "Cancelled: the pieces stayed at the step that sent them." }
    : inTransit ? { color: "orange", text: `${qty} on the way to ${t.to?.label ?? "the next step"}. Receive when they reach it.` }
      : { color: "green", text: `${qty} received at ${t.to?.label ?? "the next step"}${t.receivedAt ? ` on ${formatDate(t.receivedAt)}` : ""}${t.receivedBy ? ` by ${t.receivedBy}` : ""}.` };
  const card = (c) => (c ? <Link as={RouterLink} to={`/admin/manufacturing/operation-cards/${idOf(c)}`} color="fg.link">{`${c.number} · ${c.label}`}</Link> : "-");

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${t.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={t.number} indicator={<span data-testid="wtr-status"><IndicatorPill type="wipTransfer" doc={t} /></span>}
        subtitle={`${t.job?.number ?? ""} · ${t.from?.label ?? ""} → ${t.to?.label ?? ""}`}
        primary={mayMove && inTransit ? { label: "Receive", onClick: receive, isLoading: busy } : undefined}
        menus={mayMove && inTransit ? [{ label: "Status", items: [{ label: "Cancel…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1100px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="wtr-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="Transfer">
              <ErpFields columns={[
                [
                  { label: "Quantity", value: <Text as="span" fontWeight="700" data-testid="wtr-quantity">{qty}</Text> },
                  { label: "From", value: card(t.from) },
                  { label: "To", value: card(t.to) },
                ],
                [
                  { label: "Job", value: t.job?.number },
                  { label: "QC accepted on", value: t.check ? <Link as={RouterLink} to={`/admin/manufacturing/in-process-checks/${idOf(t.check)}`} color="fg.link">{t.check.number}</Link> : "-" },
                  { label: "Sent", value: formatDate(t.createdAt) },
                  { label: "Note", value: t.note || "-" },
                ],
              ]} />
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="wtr-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="wtr-connections" groups={[
          { label: "Operation Card", items: [t.from && { key: "from", label: t.from.number, sub: `From · ${t.from.label}`, to: `/admin/manufacturing/operation-cards/${idOf(t.from)}` }, t.to && { key: "to", label: t.to.number, sub: `To · ${t.to.label}`, to: `/admin/manufacturing/operation-cards/${idOf(t.to)}` }].filter(Boolean) },
          ...(t.check ? [{ label: "In-process check", items: [{ key: "pqc", label: t.check.number, to: `/admin/manufacturing/in-process-checks/${idOf(t.check)}` }] }] : []),
        ]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${t.number}?`} prompt="The pieces stay at the step that sent them; it may send them again."
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
