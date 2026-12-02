import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, Flex, Input, Link, Select, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useEditing } from "../components/JobSheetParts";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const str = (v) => (v === null || v === undefined ? "" : String(v));
const formOf = (r) => ({
  postingDate: str(r.postingDate).slice(0, 10), supplierDocNo: str(r.supplierDocNo), vehicleNo: str(r.vehicleNo), remarks: str(r.remarks), isFinal: !!r.isFinal,
  items: r.items.map((x) => ({ challanId: idOf(x.challanId), challanNumber: x.challanNumber, rework: x.rework, receivedQty: str(x.receivedQty), acceptedQty: str(x.acceptedQty), rejectedQty: str(x.rejectedQty), rejectedAs: x.rejectedAs || "rework", rejectionReason: str(x.rejectionReason), wasteReasonId: idOf(x.wasteReasonId) })),
});

/**
 * A Subcontracting Receipt (ERPNext's, owner 2026-12-02): what came back from the job worker against its order, one row
 * per Send to Subcontractor: Received Qty, its QC as Accepted Qty and Rejected Qty (ERPNext: "can't be zero at the same
 * time"), the rejected back for rework (a draft challan of the same order) or the step's waste with a reason. A draft
 * moves nothing; Submit records each challan's inward and its QC (Accepted the step's good, at the order's rate). Its
 * last receipt makes the step complete. Cancel (Status ▾) reverses it
 */
export default function SubcontractingReceiptDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("jobcardgenerate_update");
  const { doc: r, error: failed, reload } = useFlowDoc(`/subcontracting-receipt/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => { if (r) setForm(formOf(r)); }, [r]);
  const draft = r?.status === "draft";
  const changing = editing && mayWrite && draft;
  useEffect(() => {
    if (!changing || !r?.opcId) return;
    apiClient.get(`/operation-cards/${idOf(r.opcId)}/entry-form`).then((res) => setReasons(res.data?.wasteReasons ?? [])).catch(() => setReasons([]));
  }, [changing, r?.opcId]);
  const dirty = useMemo(() => !!(r && form && JSON.stringify(form) !== JSON.stringify(formOf(r))), [r, form]);
  if (failed) return <DocNotFound name="Subcontracting Receipt" backTo="/admin/manufacturing/subcontracting-receipt" backLabel="Back to Subcontracting Receipts" error={failed} onRetry={reload} />;
  if (!r || !form) return <DocLoading name="Subcontracting Receipt" />;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setRow = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((x, n) => {
    if (n !== i) return x;
    const next = { ...x, ...patch };
    // Received = Accepted + Rejected: typing one of Accepted / Rejected fills the other
    if ("acceptedQty" in patch) next.rejectedQty = String(Math.max(0, (Number(next.receivedQty) || 0) - (Number(next.acceptedQty) || 0)));
    if ("rejectedQty" in patch) next.acceptedQty = String(Math.max(0, (Number(next.receivedQty) || 0) - (Number(next.rejectedQty) || 0)));
    if ("receivedQty" in patch) { next.acceptedQty = String(Math.max(0, (Number(next.receivedQty) || 0) - (Number(next.rejectedQty) || 0))); }
    return next;
  }) }));
  const body = () => ({
    ...form, items: form.items.map((x) => ({
      challanId: x.challanId, receivedQty: Number(x.receivedQty), acceptedQty: Number(x.acceptedQty), rejectedQty: Number(x.rejectedQty) || 0,
      rejectedAs: Number(x.rejectedQty) > 0 ? x.rejectedAs : null, rejectionReason: x.rejectionReason || null, wasteReasonId: x.rejectedAs === "waste" ? x.wasteReasonId || null : null,
    })),
  });
  const problems = form.items.flatMap((x, i) => [
    Number(x.rejectedQty) > 0 && x.rejectionReason.trim().length < 5 ? `Row ${i + 1}: say why they are rejected` : "",
    Number(x.rejectedQty) > 0 && x.rejectedAs === "waste" && !x.wasteReasonId ? `Row ${i + 1}: choose the waste reason` : "",
  ]).filter(Boolean);
  const save = () => act(() => apiClient.put(`/subcontracting-receipt/${id}`, body()), { title: "Saved", message: `${r.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/subcontracting-receipt/${id}/submit`, {}), { title: "Submitted", message: `${r.number}: the accepted pieces are ${r.opcNumber}'s good${r.items.some((x) => x.rejectedQty > 0) ? "; the rejected are dealt with" : ""}` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/subcontracting-receipt/${id}/cancel`, { reason }), { title: "Cancelled", message: `${r.number} is cancelled${r.status === "completed" ? ": its inwards and the step's entries are reversed" : ""}` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const primary = !mayWrite ? undefined
    : !editing ? (draft ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/subcontracting-receipt/edit/${id}`) } : undefined)
      : changing ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : problems.length ? undefined : { label: "Submit", onClick: submit, isLoading: busy }) : undefined;
  const headline = r.status === "cancelled" ? { color: "red", text: `Cancelled${r.cancelReason ? `: ${r.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: problems.length ? problems.join(" · ") : `Draft: ${formatNumber(r.items.reduce((t, x) => t + x.receivedQty, 0))} ${r.uom} back from ${r.supplierName}, nothing moved yet. Submit records what came back and its QC.` }
      : { color: "green", text: `Completed: ${formatNumber(r.totalAccepted)} ${r.uom} accepted as ${r.opcNumber}'s good${r.totalRejected ? `, ${formatNumber(r.totalRejected)} rejected` : ""}${r.isFinal ? "; the step is complete" : ""}.` };
  const num = (v, onChange, testId) => <Input size="sm" type="number" min={0} w="7rem" value={v} onChange={(e) => onChange(e.target.value)} data-testid={testId} />;
  const linkTo = (to, text) => <Link as={RouterLink} to={to} color="fg.link">{text}</Link>;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${r.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={r.number} indicator={<span data-testid="scr-status"><IndicatorPill type="subcontractingReceipt" doc={r} /></span>}
        subtitle={`${r.supplierName} · ${r.scoNumber} · ${r.service}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(r)) }] : []}
        menus={editing && mayWrite && r.status !== "cancelled" ? [{ label: "Status", items: [{ label: draft ? "Cancel draft…" : "Cancel receipt…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="scr-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="Subcontracting Receipt">
              <ErpFields columns={[
                [
                  { label: "Job Worker", value: r.supplierName },
                  { label: "Date", value: changing ? <Input size="sm" type="date" w="11rem" value={form.postingDate} onChange={(e) => set("postingDate", e.target.value)} data-testid="scr-date" /> : formatDate(r.postingDate) },
                  { label: "Their Challan No", value: changing ? <Input size="sm" value={form.supplierDocNo} onChange={(e) => set("supplierDocNo", e.target.value)} data-testid="scr-their-no" /> : r.supplierDocNo },
                  { label: "Vehicle Number", value: changing ? <Input size="sm" value={form.vehicleNo} onChange={(e) => set("vehicleNo", e.target.value)} /> : r.vehicleNo },
                ],
                [
                  { label: "Subcontracting Order", value: linkTo(`/admin/manufacturing/subcontracting-order/${idOf(r.scoId)}`, r.scoNumber) },
                  { label: "Operation Card", value: linkTo(`/admin/manufacturing/operation-cards/${idOf(r.opcId)}`, `${r.opcNumber} · ${r.service}`) },
                  { label: "The step's last receipt", value: changing ? <Checkbox isChecked={form.isFinal} onChange={(e) => set("isFinal", e.target.checked)} data-testid="scr-final">The step is complete with it</Checkbox> : r.isFinal ? "Yes: the step is complete" : "No" },
                  { label: "Remarks", value: changing ? <Textarea size="sm" rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} /> : r.remarks },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Items">
              <ErpGrid testId="scr-items" rows={form.items.map((x, i) => ({ ...x, i, saved: r.items[i] }))} rowKey={(x) => x.challanId} columns={[
                { key: "challan", label: "Transfer Material", render: (x) => <>{linkTo(`/admin/manufacturing/job-work/${x.challanId}`, x.challanNumber)}<Text fontSize="xs" color="fg.subtle">{`${x.saved?.rework ? "Rework · " : ""}${x.saved?.challanDate ? formatDate(x.saved.challanDate) : ""}`}</Text></> },
                // Against the Transfer Material: what went, what came back before, what was still there
                { key: "sent", label: `Sent (${r.uom})`, isNumeric: true, render: (x) => (x.saved?.sentQty === null || x.saved?.sentQty === undefined ? "" : formatNumber(x.saved.sentQty)) },
                { key: "before", label: "Received before", isNumeric: true, render: (x) => formatNumber(x.saved?.receivedBefore ?? 0) },
                { key: "out", label: "At job worker", isNumeric: true, render: (x) => (x.saved?.stillOut === null || x.saved?.stillOut === undefined ? "" : formatNumber(x.saved.stillOut)) },
                { key: "received", label: `Received Qty (${r.uom})`, isNumeric: true, render: (x) => (changing ? num(x.receivedQty, (v) => setRow(x.i, { receivedQty: v }), `scr-received-${x.i + 1}`) : formatNumber(Number(x.receivedQty))) },
                { key: "accepted", label: "Accepted Qty", isNumeric: true, render: (x) => (changing ? num(x.acceptedQty, (v) => setRow(x.i, { acceptedQty: v }), `scr-accepted-${x.i + 1}`) : formatNumber(Number(x.acceptedQty))) },
                { key: "rejected", label: "Rejected Qty", isNumeric: true, render: (x) => (changing ? num(x.rejectedQty, (v) => setRow(x.i, { rejectedQty: v }), `scr-rejected-${x.i + 1}`) : formatNumber(Number(x.rejectedQty))) },
                { key: "as", label: "Rejected go", render: (x) => (Number(x.rejectedQty) > 0 ? (changing ? (
                  <Box minW="12rem">
                    <Select size="sm" value={x.rejectedAs} onChange={(e) => setRow(x.i, { rejectedAs: e.target.value })} data-testid={`scr-as-${x.i + 1}`}>
                      <option value="rework">Back for rework</option><option value="waste">Waste</option>
                    </Select>
                    {x.rejectedAs === "waste" && <Select size="sm" mt={1} placeholder="Waste reason" value={x.wasteReasonId} onChange={(e) => setRow(x.i, { wasteReasonId: e.target.value })}>{reasons.map((w) => <option key={idOf(w)} value={idOf(w)}>{w.label}</option>)}</Select>}
                    <Input size="sm" mt={1} placeholder="Why rejected" value={x.rejectionReason} onChange={(e) => setRow(x.i, { rejectionReason: e.target.value })} data-testid={`scr-why-${x.i + 1}`} />
                  </Box>
                ) : <Text fontSize="sm">{`${x.rejectedAs === "waste" ? "Waste" : "Rework"}: ${x.rejectionReason}`}{x.saved?.reworkNumber && <> · {x.saved.reworkNumber}</>}</Text>) : "") },
                { key: "amount", label: "Amount", isNumeric: true, render: (x) => formatMoney(Math.round((Number(x.acceptedQty) || 0) * (r.rate || 0) * 100) / 100) },
              ]} />
              <Text fontSize="xs" color="fg.subtle" mt={2}>{`Amount: the accepted pieces at the order's rate (${formatMoney(r.rate)} a piece). What the job's work and store material came back or were used up there follows the pieces back.`}</Text>
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="scr-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="scr-connections" groups={[
          { label: "Subcontracting Order", items: [{ key: "sco", label: r.scoNumber, to: `/admin/manufacturing/subcontracting-order/${idOf(r.scoId)}` }] },
          { label: "Send to Subcontractor", items: r.items.map((x) => ({ key: idOf(x.challanId), label: x.challanNumber, to: `/admin/manufacturing/job-work/${idOf(x.challanId)}` })) },
          { label: "Operation Card", items: [{ key: "opc", label: r.opcNumber, sub: r.service, to: `/admin/manufacturing/operation-cards/${idOf(r.opcId)}` }] },
        ]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${r.number}?`} prompt={draft ? "Nothing moved: the draft is cancelled." : "Its inwards are cancelled: what came back is at the job worker again and the step's entries are reversed (the latest only)."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
