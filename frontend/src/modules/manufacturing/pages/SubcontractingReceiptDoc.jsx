import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Input, Link, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import JobWorkQc from "../components/JobWorkQc";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useEditing } from "../components/JobSheetParts";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const str = (v) => (v === null || v === undefined ? "" : String(v));
const formOf = (r) => ({
  postingDate: str(r.postingDate).slice(0, 10), supplierDocNo: str(r.supplierDocNo), vehicleNo: str(r.vehicleNo), remarks: str(r.remarks),
  items: r.items.map((x) => ({ challanId: idOf(x.challanId), challanNumber: x.challanNumber, rework: x.rework, receivedQty: str(x.receivedQty), shortQty: str(x.shortQty ?? 0), stillOut: x.stillOut })),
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
  const [cancelling, setCancelling] = useState(false);
  const [qcOf, setQcOf] = useState(null);
  const [lost, setLost] = useState([]);
  // Its failed pieces waiting for a Rejection Note (owner 2026-12-15: Return QC is Pass or Fail; Fail is decided as
  // rework, scrap or waste on the note)
  const [held, setHeld] = useState([]);
  useEffect(() => { if (r) setForm(formOf(r)); }, [r]);
  useEffect(() => {
    if (r?.status !== "completed") { setHeld([]); return; }
    apiClient.get("/rejection-note/waiting").then((res) => setHeld(res.data ?? [])).catch(() => setHeld([]));
  }, [r?.status, r?.updatedAt]);
  // A submitted receipt's Short rows and their Loss Claims (owner 2026-12-13)
  useEffect(() => {
    if (r?.status !== "completed") { setLost([]); return; }
    apiClient.get(`/loss-claim/of-receipt/${id}`).then((res) => setLost(res.data ?? [])).catch(() => setLost([]));
  }, [id, r?.status, r?.updatedAt]);
  const draft = r?.status === "draft";
  const changing = editing && mayWrite && draft;
  const dirty = useMemo(() => !!(r && form && JSON.stringify(form) !== JSON.stringify(formOf(r))), [r, form]);
  if (failed) return <DocNotFound name="Subcontracting Receipt" backTo="/admin/manufacturing/subcontracting-receipt" backLabel="Back to Subcontracting Receipts" error={failed} onRetry={reload} />;
  if (!r || !form) return <DocLoading name="Subcontracting Receipt" />;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setRow = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((x, n) => {
    if (n !== i) return x;
    const next = { ...x, ...patch };
    if ("receivedQty" in patch) {
      // Short worked out by itself (owner 2026-12-04): what was at the job worker less what came back
      if (x.stillOut !== null && x.stillOut !== undefined) next.shortQty = String(Math.max(0, Math.round((Number(x.stillOut) - (Number(next.receivedQty) || 0)) * 1000) / 1000));
    }
    return next;
  }) }));
  const body = () => ({
    ...form, items: form.items.map((x) => ({
      challanId: x.challanId, receivedQty: Number(x.receivedQty) || 0, shortQty: Number(x.shortQty) || 0,
    })),
  });
  // The receipt only counts (owner 2026-12-04): what came back and what is short; QC decides pass or reject afterwards
  const problems = form.items.flatMap((x, i) => [
    !(Number(x.receivedQty) > 0) && !(Number(x.shortQty) > 0) ? `Row ${i + 1}: enter the Received Qty` : "",
    x.stillOut !== null && x.stillOut !== undefined && (Number(x.receivedQty) || 0) + (Number(x.shortQty) || 0) > Number(x.stillOut) + 0.0005 ? `Row ${i + 1}: Received and Short are more than the ${formatNumber(x.stillOut)} at the job worker` : "",
  ]).filter(Boolean);
  const qcRow = r.items.find((x) => x.qcStatus === "pending");
  const unclaimed = lost.find((x) => !x.claimId);
  const failedRow = r.items.find((x) => x.inwardNo && held.some((h) => idOf(h.challanId) === idOf(x.challanId) && h.inwardNo === x.inwardNo));
  const makeNote = async () => {
    const made = await act(() => apiClient.post(`/rejection-note/from-inward/${idOf(failedRow.challanId)}/${failedRow.inwardNo}`, {}), { title: "Rejection Note", message: `A draft for the ${formatNumber(failedRow.rejectedQty)} failed: decide rework, scrap or waste, then Submit` }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/rejection-note/edit/${idOf(made.data)}`);
  };
  const claimOf = (row) => r.items.find((x) => idOf(x.challanId) === idOf(row.challanId));
  const makeClaim = async () => {
    const res = await act(() => apiClient.post(`/loss-claim/from-receipt/${id}/${idOf(unclaimed.challanId)}`, {}), { title: "Loss Claim made", message: `A draft for the ${formatNumber(unclaimed.short)} short on ${claimOf(unclaimed)?.challanNumber ?? r.number}` }, "Not made");
    const made = res?.data ?? res;
    if (idOf(made)) navigate(`/admin/manufacturing/loss-claim/edit/${idOf(made)}`);
  };
  const save = () => act(() => apiClient.put(`/subcontracting-receipt/${id}`, body()), { title: "Saved", message: `${r.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/subcontracting-receipt/${id}/submit`, {}), { title: "Submitted", message: `${r.number}: what came back waits for its Quality check${r.items.some((x) => x.shortQty > 0) ? "; the short is waste at the job worker" : ""}` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/subcontracting-receipt/${id}/cancel`, { reason }), { title: "Cancelled", message: `${r.number} is cancelled${r.status === "completed" ? ": its inwards and the step's entries are reversed" : ""}` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  // QC's people (owner 2026-12-15): Return QC is their button, the rest is production's
  const primary = !mayWrite ? (r.status === "completed" && qcRow && hasPermission("processQc_decide") ? { label: `Quality check (${qcRow.challanNumber})`, onClick: () => setQcOf(idOf(qcRow.challanId)) } : undefined)
    : !editing ? (draft ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/subcontracting-receipt/edit/${id}`) } : undefined)
      : changing ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : problems.length ? undefined : { label: "Submit", onClick: submit, isLoading: busy })
        : r.status === "completed" && qcRow ? { label: `Quality check (${qcRow.challanNumber})`, onClick: () => setQcOf(idOf(qcRow.challanId)) }
          : r.status === "completed" && failedRow ? { label: "Create Rejection Note", onClick: makeNote, isLoading: busy }
          : r.status === "completed" && unclaimed ? { label: "Create Loss Claim", onClick: makeClaim, isLoading: busy } : undefined;
  const headline = r.status === "cancelled" ? { color: "red", text: `Cancelled${r.cancelReason ? `: ${r.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: problems.length ? problems.join(" · ") : `Draft: ${formatNumber(form.items.reduce((t, x) => t + (Number(x.receivedQty) || 0), 0))} ${r.uom} back from ${r.supplierName}${form.items.some((x) => Number(x.shortQty) > 0) ? `, ${formatNumber(form.items.reduce((t, x) => t + (Number(x.shortQty) || 0), 0))} short` : ""}, nothing moved yet. Submit records what came back; then QC checks it.` }
      : r.waitingQc > 0 ? { color: "purple", text: `Received ${formatNumber(r.totalReceived)} ${r.uom}${r.totalShort ? `, ${formatNumber(r.totalShort)} short (waste at the job worker)` : ""}. Waiting for the Quality check: QC passes or fails them.` }
        : { color: "green", text: `Received ${formatNumber(r.totalReceived)} ${r.uom}${r.totalShort ? `, ${formatNumber(r.totalShort)} short (waste at the job worker)` : ""}. QC passed ${formatNumber(r.totalAccepted)}${r.totalRejected ? `, failed ${formatNumber(r.totalRejected)}` : ""}${failedRow ? ": decide rework, scrap or waste on its Rejection Note" : ""}.` };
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
                // Short (owner 2026-12-04): sent, not back and not coming: worked out (at the job worker − received), the job
                // worker's waste. Set to 0 when the rest still comes
                { key: "short", label: "Short Qty", isNumeric: true, render: (x) => (changing ? num(x.shortQty, (v) => setRow(x.i, { shortQty: v }), `scr-short-${x.i + 1}`)
                  : <Text as="span" color={Number(x.shortQty) > 0 ? "indicator.orange.fg" : undefined} fontWeight={Number(x.shortQty) > 0 ? "600" : "normal"}>{formatNumber(Number(x.shortQty))}</Text>) },
                // After Submit: what QC did with them (owner 2026-12-04: QC decides, not the receipt)
                ...(draft ? [] : [{ key: "qc", label: "Quality check", render: (x) => (x.saved?.qcStatus === "pending" ? <Text as="span" color="indicator.purple.fg" fontWeight="600">Waiting for QC</Text>
                  : x.saved?.qcStatus === "none" || !x.saved ? "" : <Text as="span" fontSize="sm">{`Passed ${formatNumber(x.saved.acceptedQty)}${x.saved.rejectedQty ? ` · rejected ${formatNumber(x.saved.rejectedQty)} (${x.saved.rejectedAs === "waste" ? "waste" : x.saved.rejectedAs === "hold" ? "Rejection Note" : "rework"})` : ""}`}</Text>) }]),
              ]} />
              <Text fontSize="xs" color="fg.subtle" mt={2}>The receipt only counts. Short Qty is worked out: what was at the job worker less what came back, recorded as waste at the job worker (set it to 0 if the rest still comes). After Submit, the Quality check passes or rejects what came back: only what passes goes on to the next step.</Text>
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="scr-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="scr-connections" groups={[
          { label: "Subcontracting Order", items: [{ key: "sco", label: r.scoNumber, to: `/admin/manufacturing/subcontracting-order/${idOf(r.scoId)}` }] },
          { label: "Send to Subcontractor", items: r.items.map((x) => ({ key: idOf(x.challanId), label: x.challanNumber, to: `/admin/manufacturing/job-work/${idOf(x.challanId)}` })) },
          { label: "Operation Card", items: [{ key: "opc", label: r.opcNumber, sub: r.service, to: `/admin/manufacturing/operation-cards/${idOf(r.opcId)}` }] },
          ...(lost.some((x) => x.claimId) ? [{ label: "Loss Claim", items: lost.filter((x) => x.claimId).map((x) => ({ key: x.claimId, label: x.claimNumber, sub: String(x.claimStatus ?? "").replace(/_/g, " "), to: `/admin/manufacturing/loss-claim/${idOf(x.claimId)}` })) }] : []),
        ]} />
      </Flex>
      <JobWorkQc challanId={qcOf} onClose={() => setQcOf(null)} onDone={reload} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${r.number}?`} prompt={draft ? "Nothing moved: the draft is cancelled." : "Its inwards are cancelled: what came back is at the job worker again and the step's entries are reversed (the latest only)."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
