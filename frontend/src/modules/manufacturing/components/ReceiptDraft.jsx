import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, Flex, Input, Link, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";

const DocLink = ({ to, children, testId }) => <Link as={RouterLink} to={to} color="fg.link" data-testid={testId}>{children}</Link>;
const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const formOf = (d) => ({
  receiptDate: String(d.receiptDate ?? "").slice(0, 10), final: !!d.final, scrapKg: d.scrapKg === null || d.scrapKg === undefined ? "" : String(d.scrapKg), note: d.note ?? "",
  lines: (d.lines ?? []).map((l) => ({ sobId: idOf(l.sobId), orderId: idOf(l.orderId), quantity: String(l.quantity ?? 0) })),
});

/**
 * A draft Production Receipt (owner 2026-12-02; ERPNext: the Work Order's Finish makes a draft Manufacture entry): made by
 * the Work Order's Send to Production Receipt once every process is complete. Nothing has moved: Edit changes the date, each product's pieces (up to what it may be received now), last receipt or not, the
 * scrap weighed (empty: the steps' waste by weight) and a note; Submit posts it (the pieces into the finished goods
 * store, the job's material used, its scrap into the yard; the last completes the job). Cancel in Status ▾
 */
export default function ReceiptDraft({ prd, id, editing }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayUpdate = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(formOf(prd));
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => { setForm(formOf(prd)); }, [prd]);
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(formOf(prd)), [form, prd]);
  const draft = prd.status === "draft";
  const changing = editing && mayUpdate && draft;
  const jobId = idOf(prd.job);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setQty = (i, v) => setForm((f) => ({ ...f, lines: f.lines.map((l, n) => (n === i ? { ...l, quantity: v } : l)) }));
  const pieces = form.lines.reduce((t, l) => t + (Number(l.quantity) || 0), 0);
  // The last receipt's extra pieces (owner 2026-12-13): what the last step gave beyond the order and its overs (its cap),
  // with the pieces typed now; none when the plant's setting leaves them out (the server sends no cap then)
  const extra = form.final ? (prd.lines ?? []).reduce((t, l, i) => (l.cap === null || l.cap === undefined || l.stopped ? t
    : t + Math.max(0, Number(l.made ?? 0) - Math.max(Number(l.cap), Number(l.received ?? 0) + (Number(form.lines[i]?.quantity) || 0)))), 0) : 0;
  const over = (prd.lines ?? []).map((l, i) => (Number(form.lines[i]?.quantity) || 0) > l.max ? `${l.productName}: at most ${formatNumber(l.max)} now` : "").filter(Boolean);
  const save = () => act(() => apiClient.put(`/production-jobs/receipts/${id}`, { ...form, scrapKg: form.scrapKg === "" ? null : Number(form.scrapKg), lines: form.lines.map((l) => ({ ...l, quantity: Number(l.quantity) || 0 })) }), { title: "Saved", message: `${prd.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/production-jobs/receipts/${id}/submit`, {}), { title: "Submitted", message: `${prd.number}: the pieces are in the finished goods store${prd.final ? "; the job is completed" : ""}` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/production-jobs/receipts/${id}/cancel`, { reason }), { title: "Cancelled", message: `${prd.number} is cancelled: nothing had moved` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const primary = !mayUpdate || !draft ? undefined
    : !editing ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/receipts/edit/${id}`) }
      : dirty ? { label: "Save", onClick: save, isLoading: busy } : over.length || !(pieces > 0) ? undefined : { label: "Submit", onClick: submit, isLoading: busy };
  const headline = !draft ? { color: "red", text: "Cancelled draft: nothing had moved." }
    : over.length ? { color: "red", text: over.join(" · ") }
      : !(pieces > 0) ? { color: "red", text: "Enter the pieces received: a receipt with no pieces is not submitted." }
      : { color: "orange", text: `Draft: ${formatNumber(pieces)} pieces${form.final ? ", the job's last receipt" : ""}${extra > 0 ? `; ${formatNumber(extra)} more beyond the order and its overs go to finished goods stock as extra` : ""}. Nothing has moved yet: Submit receives them.` };
  const box = (value, onChange, testId, props = {}) => <Input size="sm" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} {...props} />;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${prd.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={prd.number} indicator={<span data-testid="prd-status"><IndicatorPill type="productionReceipt" doc={prd} /></span>}
        subtitle={`${prd.job.number} · ${formatDate(prd.receiptDate)}${prd.final ? " · the job's last receipt" : ""}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(prd)) }] : []}
        menus={editing && mayUpdate && draft ? [{ label: "Status", items: [{ label: "Cancel draft…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="prd-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard testId="prd-details">
            <ErpSection title="Production Receipt details">
              <ErpFields columns={[
                [
                  { label: "Work Order", value: <DocLink to={`/admin/manufacturing/jobs/${jobId}`} testId="prd-job">{prd.job.number}</DocLink> },
                  { label: "Received", value: changing ? box(form.receiptDate, (v) => set("receiptDate", v), "prd-date", { type: "date", w: "11rem" }) : formatDate(prd.receiptDate) },
                  { label: "The job's last receipt", value: changing ? <Checkbox isChecked={form.final} onChange={(e) => set("final", e.target.checked)} data-testid="prd-final">Last: what is not received is its process loss</Checkbox> : form.final ? "Yes" : "No" },
                ],
                [
                  { label: "Pieces", value: formatNumber(pieces), testId: "prd-pieces" },
                  { label: "Scrap (Kg)", value: changing ? <Box>{box(form.scrapKg, (v) => set("scrapKg", v), "prd-scrap", { type: "number", min: 0, w: "9rem", placeholder: prd.scrapEstimate === null ? "" : String(prd.scrapEstimate) })}<Text fontSize="xs" color="fg.subtle" mt={1}>Empty: the steps' waste by weight</Text></Box> : form.scrapKg ? `${form.scrapKg} Kg` : prd.scrapEstimate !== null ? `${formatNumber(prd.scrapEstimate)} Kg (estimate)` : null },
                  { label: "Note", value: changing ? <Textarea size="sm" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)} /> : prd.note },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Pieces per product">
              <ErpGrid testId="prd-lines" rows={(prd.lines ?? []).map((l, i) => ({ ...l, i }))} rowKey={(l) => `${idOf(l.sobId)}-${idOf(l.orderId)}`} empty="The job is no longer in process" columns={[
                { key: "product", label: "Product", render: (l) => <><Text fontSize="sm">{l.productName}</Text><Text fontSize="xs" color="fg.subtle">{l.orderNumber}</Text></> },
                { key: "toMake", label: "To make", isNumeric: true, render: (l) => formatNumber(l.productionQty) },
                { key: "made", label: "Last step gave", isNumeric: true, render: (l) => formatNumber(l.made) },
                { key: "received", label: "Received before", isNumeric: true, render: (l) => formatNumber(l.received) },
                { key: "max", label: "May receive now", isNumeric: true, render: (l) => formatNumber(l.max) },
                { key: "quantity", label: "Pieces", isNumeric: true, render: (l) => (changing ? box(form.lines[l.i]?.quantity ?? "0", (v) => setQty(l.i, v), `prd-qty-${l.i + 1}`, { type: "number", min: 0, w: "8rem" }) : formatNumber(Number(form.lines[l.i]?.quantity) || 0)) },
              ]} />
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="prd-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="prd-connections" groups={[{ label: "Work Order", items: [{ key: jobId, label: prd.job.number, to: `/admin/manufacturing/jobs/${jobId}` }] }]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${prd.number}?`} prompt="Nothing has moved: the draft is cancelled."
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
