import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Input, Link, Select, Text, Textarea } from "@chakra-ui/react";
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
const str = (v) => (v === null || v === undefined ? "" : String(v));
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));
// The reason by its code (Master › Reasons › waste; a company with none yet: the starting list, as on Complete)
const formOf = (r) => ({ rework: str(r.rework), scrap: str(r.scrap), waste: str(r.waste), reasonCode: str(r.reasonCode).toLowerCase(), note: str(r.note) });

/** The three decisions, each with what it does (in house, owner 2026-12-13: rework on a corrective card at the step) */
const decisionsOf = (inHouse) => [
  { key: "rework", label: "Rework", hint: inHouse ? "Reworked on a corrective card at the step, then checked again" : "Back to the job worker on a draft rework challan" },
  { key: "scrap", label: "Scrap", hint: "To the scrap yard" },
  { key: "waste", label: "Waste", hint: "Thrown away" },
];

/**
 * A Rejection Note (owner 2026-12-04: QC judges, a note decides): the pieces QC rejected on a job work inward, decided
 * quantity by quantity as Rework, Scrap or Waste. Draft → Submit (rework goes back on a draft challan; scrap and waste
 * are the step's waste); Cancel while its rework is still a draft
 */
export default function RejectionNoteDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("jobcardgenerate_update");
  const { doc: r, error: failed, reload } = useFlowDoc(`/rejection-note/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => { if (r) setForm(formOf(r)); }, [r]);
  const draft = r?.status === "draft";
  const changing = editing && mayWrite && draft;
  useEffect(() => {
    if (!changing || !r?.opcId) return;
    apiClient.get(`/operation-cards/${idOf(r.opcId)}/entry-form`).then((res) => setReasons(res.data?.wasteWhys ?? [])).catch(() => setReasons([]));
  }, [changing, r?.opcId]);
  const dirty = useMemo(() => !!(r && form && JSON.stringify(form) !== JSON.stringify(formOf(r))), [r, form]);
  if (failed) return <DocNotFound name="Rejection Note" backTo="/admin/manufacturing/rejection-note" backLabel="Back to Rejection Notes" error={failed} onRetry={reload} />;
  if (!r || !form) return <DocLoading name="Rejection Note" />;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const inHouse = !!r.checkId;
  const DECISIONS = decisionsOf(inHouse);
  const decided = n(form.rework) + n(form.scrap) + n(form.waste);
  const left = Math.round((r.rejected - decided) * 1000) / 1000;
  const lost = n(form.scrap) + n(form.waste);
  const problems = [
    left < 0 ? `${formatNumber(decided)} decided: more than the ${formatNumber(r.rejected)} rejected` : "",
    left > 0 ? `${formatNumber(left)} ${r.unit} still to decide` : "",
    lost > 0 && !form.reasonCode ? "Choose the reason" : "",
  ].filter(Boolean);
  const body = () => ({ rework: n(form.rework), scrap: n(form.scrap), waste: n(form.waste), reasonCode: form.reasonCode || null, note: form.note });
  const save = () => act(() => apiClient.put(`/rejection-note/${id}`, body()), { title: "Saved", message: `${r.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/rejection-note/${id}/submit`, {}), { title: "Submitted", message: `${r.number}: ${[r.rework ? `${formatNumber(r.rework)} for rework` : "", r.scrap ? `${formatNumber(r.scrap)} scrap` : "", r.waste ? `${formatNumber(r.waste)} waste` : ""].filter(Boolean).join(", ")}` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/rejection-note/${id}/cancel`, { reason }), { title: "Cancelled", message: `${r.number} is cancelled${r.status === "submitted" ? ": the pieces wait for a decision again" : ""}` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const primary = !mayWrite ? undefined
    : !editing ? (draft ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/rejection-note/edit/${id}`) }
      : r.status === "submitted" && r.reworkChallanId && r.reworkChallanStatus === "draft" ? { label: `Open ${r.reworkChallanNumber}`, onClick: () => navigate(`/admin/manufacturing/job-work/edit/${idOf(r.reworkChallanId)}`) }
        : r.status === "submitted" && r.correctiveId && !["completed", "cancelled"].includes(r.correctiveStatus) ? { label: `Open ${r.correctiveNumber}`, onClick: () => navigate(`/admin/manufacturing/operation-cards/${idOf(r.correctiveId)}`) } : undefined)
      : changing ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : problems.length ? undefined : { label: "Submit", onClick: submit, isLoading: busy })
        : r.status === "submitted" && r.reworkChallanId && r.reworkChallanStatus === "draft" ? { label: `Open ${r.reworkChallanNumber}`, onClick: () => navigate(`/admin/manufacturing/job-work/edit/${idOf(r.reworkChallanId)}`) } : undefined;
  const said = (x) => [x.rework ? `${formatNumber(x.rework)} rework` : "", x.scrap ? `${formatNumber(x.scrap)} scrap` : "", x.waste ? `${formatNumber(x.waste)} waste` : ""].filter(Boolean).join(" · ");
  const headline = r.status === "cancelled" ? { color: "red", text: `Cancelled${r.cancelReason ? `: ${r.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: problems.length ? `${formatNumber(r.rejected)} ${r.unit} rejected: ${problems.join(" · ")}` : `${formatNumber(r.rejected)} ${r.unit} rejected: ${said({ rework: n(form.rework), scrap: n(form.scrap), waste: n(form.waste) })}. Submit to decide.` }
      : { color: "green", text: `Decided: ${said(r)}${r.reworkChallanNumber ? ` · rework on ${r.reworkChallanNumber}` : ""}${r.correctiveNumber ? ` · rework on ${r.correctiveNumber}` : ""}.` };
  const linkTo = (to, text) => (text ? <Link as={RouterLink} to={to} color="fg.link">{text}</Link> : "-");

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${r.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={r.number} indicator={<span data-testid="rjn-status"><IndicatorPill type="rejectionNote" doc={r} /></span>}
        subtitle={`${r.supplierName ?? "In house"} · ${r.operation} · ${r.jobNumber}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(r)) }] : []}
        menus={editing && mayWrite && r.status !== "cancelled" ? [{ label: "Status", items: [{ label: draft ? "Cancel draft…" : "Cancel…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1100px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="rjn-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="What QC rejected">
              <ErpFields columns={[
                [
                  { label: "Rejected", value: <Text as="span" fontWeight="700" data-testid="rjn-rejected">{`${formatNumber(r.rejected)} ${r.unit}`}</Text> },
                  { label: "Why rejected", value: r.qcReason },
                  { label: "Checked", value: [r.qcBy, r.qcAt ? formatDate(r.qcAt) : ""].filter(Boolean).join(" · ") },
                ],
                inHouse ? [
                  { label: "Process", value: linkTo(`/admin/manufacturing/operation-cards/${idOf(r.opcId)}`, `${r.opcNumber} · ${r.operation}`) },
                  { label: "In-process check", value: linkTo(`/admin/manufacturing/in-process-checks/${idOf(r.checkId)}`, r.checkNumber) },
                ] : [
                  { label: "Job Worker", value: r.supplierName },
                  { label: "Process", value: linkTo(`/admin/manufacturing/operation-cards/${idOf(r.opcId)}`, `${r.opcNumber} · ${r.operation}`) },
                  { label: "Came back on", value: <>{linkTo(`/admin/manufacturing/job-work/${idOf(r.challanId)}`, r.challanNumber)}{r.receiptNumber && <> · {linkTo(`/admin/manufacturing/subcontracting-receipt/${idOf(r.receiptId)}`, r.receiptNumber)}</>}</> },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Decision">
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={3} data-testid="rjn-decision">
                {DECISIONS.map((d) => (
                  <Box key={d.key} border="1px solid" borderColor={n(form[d.key]) > 0 ? "border.emphasized" : "border.default"} borderRadius="md" px={3} py={3}>
                    <Text fontSize="sm" fontWeight="700" color="fg.heading">{d.label}</Text>
                    <Text fontSize="xs" color="fg.subtle" mb={2}>{d.hint}</Text>
                    {changing ? <Input size="sm" type="number" min={0} value={form[d.key]} onChange={(e) => set(d.key, e.target.value)} data-testid={`rjn-${d.key}`} />
                      : <Text fontSize="lg" fontWeight="700">{`${formatNumber(r[d.key])} ${r.unit}`}</Text>}
                  </Box>
                ))}
              </Grid>
              <Grid templateColumns={{ base: "1fr", md: "1fr 2fr" }} gap={3} mt={4}>
                {(lost > 0 || r.reasonLabel) && (
                  <Box>
                    <Text fontSize="xs" color="fg.subtle" mb={1}>Reason (scrap and waste)</Text>
                    {changing ? (
                      <Select size="sm" placeholder="Choose" value={form.reasonCode} onChange={(e) => set("reasonCode", e.target.value)} data-testid="rjn-reason">
                        {reasons.map((w) => <option key={w.code} value={String(w.code).toLowerCase()}>{w.label}</option>)}
                      </Select>
                    ) : <Text fontSize="sm">{r.reasonLabel || "-"}</Text>}
                  </Box>
                )}
                <Box>
                  <Text fontSize="xs" color="fg.subtle" mb={1}>Note</Text>
                  {changing ? <Textarea size="sm" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)} data-testid="rjn-note" /> : <Text fontSize="sm">{r.note || "-"}</Text>}
                </Box>
              </Grid>
              {r.correctiveNumber && (
                <Text fontSize="sm" mt={4} data-testid="rjn-corrective">Rework: {linkTo(`/admin/manufacturing/operation-cards/${idOf(r.correctiveId)}`, r.correctiveNumber)}{` (${String(r.correctiveStatus ?? "").replace(/_/g, " ")})`}</Text>
              )}
              {r.reworkChallanNumber && (
                <Text fontSize="sm" mt={4} data-testid="rjn-rework-challan">Rework: {linkTo(`/admin/manufacturing/job-work/${idOf(r.reworkChallanId)}`, r.reworkChallanNumber)}{` (${String(r.reworkChallanStatus ?? "").replace(/_/g, " ")})`}</Text>
              )}
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="rjn-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="rjn-connections" groups={[
          ...(r.scoNumber ? [{ label: "Subcontracting Order", items: [{ key: "sco", label: r.scoNumber, to: `/admin/manufacturing/subcontracting-order/${idOf(r.scoId)}` }] }] : []),
          ...(r.receiptNumber ? [{ label: "Subcontracting Receipt", items: [{ key: "scr", label: r.receiptNumber, to: `/admin/manufacturing/subcontracting-receipt/${idOf(r.receiptId)}` }] }] : []),
          ...(r.challanNumber ? [{ label: "Send to Subcontractor", items: [{ key: "jwc", label: r.challanNumber, to: `/admin/manufacturing/job-work/${idOf(r.challanId)}` }, ...(r.reworkChallanNumber ? [{ key: "rw", label: r.reworkChallanNumber, sub: "Rework", to: `/admin/manufacturing/job-work/${idOf(r.reworkChallanId)}` }] : [])] }] : []),
          ...(r.checkNumber ? [{ label: "In-process check", items: [{ key: "pqc", label: r.checkNumber, to: `/admin/manufacturing/in-process-checks/${idOf(r.checkId)}` }] }] : []),
          ...(r.correctiveNumber ? [{ label: "Corrective card", items: [{ key: "cor", label: r.correctiveNumber, sub: "Rework", to: `/admin/manufacturing/operation-cards/${idOf(r.correctiveId)}` }] }] : []),
          { label: "Operation Card", items: [{ key: "opc", label: r.opcNumber, sub: r.operation, to: `/admin/manufacturing/operation-cards/${idOf(r.opcId)}` }] },
        ]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${r.number}?`} prompt={draft ? "Nothing moved: the draft is cancelled." : inHouse ? "Its corrective card (nothing entered on it yet) is cancelled: the pieces wait for a decision again." : "Its rework challan (a draft) is cancelled and its scrap and waste entry reversed: the pieces wait for a decision again."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
