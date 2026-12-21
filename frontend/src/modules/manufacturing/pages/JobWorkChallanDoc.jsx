import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { openPdf } from "../../../shared/doc/openPdf";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useDocTrail } from "../../order/components/DocTrail";
import { DraftDialog, InwardDialog, QcDialog } from "../components/JobWorkDialogs";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { DocSteps, useEditing } from "../components/JobSheetParts";

/** The last move of its history into `status` (who, when, why) */
const movedTo = (trail, status) => [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c.field === "status" && c.to === status));
const byLine = (h) => (h ? `${h.at ? ` ${formatDate(h.at)}` : ""}${h.by ? ` by ${h.by}` : ""}` : "");

/**
 * A Job Work Challan (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55 delivery challan): what of a job went
 * to a job worker for an outside step, what came back on each inward and what was used up there, what is still there
 * and by when it is due back (section 143). Owner 2026-11-17, as Work Orders: View (its plain address) reads only, with
 * Edit and Print challan; Edit (/job-work/edit/:id) has its next step on top (Record inward while goods are out), the
 * rare ones in Status ▾ (cancel an inward, cancel the challan). Its own steps on top: At job worker → Partly received →
 * Received (Cancelled in red). No cost on it: only the goods' taxable value (ITC-04). The job worker's bill is not entered
 * here (owner 2026-11-16/17: supplier bills go in the accounts software; no cost on these pages): bills entered before stay listed
 */
export default function JobWorkChallanDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayUpdate = hasPermission("jobcardgenerate_update");
  const { doc: ch, error: failed, reload } = useFlowDoc(`/job-work/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [receiving, setReceiving] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [changing, setChanging] = useState(false);
  const [checking, setChecking] = useState(null);
  if (failed) return <DocNotFound name="Job Work Challan" backTo="/admin/manufacturing/job-work" backLabel="Back to Job Work Challans" error={failed} onRetry={reload} />;
  if (!ch) return <DocLoading name="Job Work Challan" />;

  const { status } = ch;
  const cancelled = status === "cancelled";
  const draft = status === "draft";
  const mayChange = editing && mayUpdate && !cancelled;
  const out = ["sent", "partly_received"].includes(status);
  const unit = ch.unitIn ?? "";
  // Owner 2026-11-26: a draft first (Submit sends it); each inward waits for its QC; rejected pieces back on a rework challan
  const waitingQc = (ch.inwards ?? []).filter((w) => !w.cancelledAt && w.qcStatus === "pending");
  const submit = () => act(() => apiClient.post(`/job-work/${id}/submit`, {}), `${ch.number}: sent to ${ch.supplierName}`, "Not sent");
  const saveDraft = async (body) => { if (await act(() => apiClient.put(`/job-work/${id}`, body), "Draft saved", "Not saved")) setChanging(false); };
  const saveQc = async (body) => {
    const done = await act(() => apiClient.post(`/job-work/${id}/inwards/${checking.inwardNo}/qc`, body), "QC saved", "Not saved");
    if (done) setChecking(null);
  };
  const outstanding = ch.lines.reduce((t, l) => t + l.outstanding, 0);
  const inward = async (body) => {
    if (await act(() => apiClient.post(`/job-work/${id}/inwards`, body), "Inward recorded: it waits for its QC", "Not recorded")) setReceiving(false);
  };
  const cancel = async (reason) => {
    const what = cancelling;
    if (what === "challan") await act(() => apiClient.post(`/job-work/${id}/cancel`, { reason }), draft ? `Draft ${ch.number} is cancelled` : `${ch.number} is cancelled`, "Not cancelled", { rethrow: true });
    else await act(() => apiClient.post(`/job-work/${id}/inwards/${what}/cancel`, { reason }), `Inward ${what} cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(null);
  };
  const print = () => act(() => openPdf(`/job-work/${id}/pdf`, `${ch.number}.pdf`), null, "Not printed");
  const inwards = ch.inwards.filter((w) => !w.cancelledAt);
  const bills = (ch.bills ?? []).filter((b) => !b.cancelledAt);
  const opcId = ch.opcId?._id ?? ch.opcId;
  const jobId = ch.cardId?._id ?? ch.cardId;

  // Owner 2026-12-02 (ERPNext's subcontracting): a challan of a Subcontracting Order comes back on a Subcontracting Receipt
  const orderId = ch.subcontractingOrderId?._id ?? ch.subcontractingOrderId;
  const receive = async () => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${orderId}/receipt`, {}), { title: "Subcontracting Receipt", message: "A draft receipt is made: enter what came back and its QC, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/subcontracting-receipt/edit/${made.data._id}`);
  };
  // Its one next step on top: Submit a draft; QC what came back; a receipt (or, made before the orders, an inward) while goods are out
  // QC's people (owner 2026-12-15): Return QC is their button, the rest is production's
  const primary = !mayChange ? (!cancelled && !draft && waitingQc.length && hasPermission("processQc_decide") ? { label: `QC inward ${waitingQc[0].inwardNo}`, onClick: () => setChecking(waitingQc[0]), isLoading: busy } : undefined)
    : draft ? { label: `Submit: send to ${ch.supplierName}`, onClick: submit, isLoading: busy }
      : waitingQc.length ? { label: `QC inward ${waitingQc[0].inwardNo}`, onClick: () => setChecking(waitingQc[0]), isLoading: busy }
        : out && orderId ? { label: "Create Subcontracting Receipt", onClick: receive, isLoading: busy }
          : out ? { label: "Record inward", onClick: () => setReceiving(true), isLoading: busy } : undefined;
  const statusMenu = mayChange ? [
    { label: "Change draft…", hidden: !draft, onClick: () => setChanging(true) },
    { label: "Record inward…", hidden: !out || !waitingQc.length || !!orderId, onClick: () => setReceiving(true) },
    // An inward entered wrong (the step's latest entry is the one reversed)
    ...inwards.map((w) => ({ label: `Cancel inward ${w.inwardNo}…`, danger: true, onClick: () => setCancelling(w.inwardNo) })),
    { label: draft ? "Cancel draft…" : "Cancel challan…", danger: true, hidden: !["sent", "draft"].includes(status), onClick: () => setCancelling("challan") },
  ] : [];

  // Its own steps (owner 2026-11-17): At job worker, Partly received, Received; a cancelled one At job worker, then Cancelled in red
  const steps = cancelled
    ? [{ step: 1, label: "Draft", status: "draft" }, { step: 2, label: "Cancelled", status: "cancelled" }]
    : [{ step: 1, label: "Draft", status: "draft" }, { step: 2, label: "At job worker", status: "sent" }, { step: 3, label: "Partly received", status: "partly_received" }, { step: 4, label: "Received", status: "received" }];
  const current = cancelled ? 2 : { draft: 1, sent: 2, partly_received: 3, received: 4 }[status] ?? 2;
  const made = (trail?.history ?? [])[0];
  const gone = movedTo(trail, "cancelled");
  const inwardLine = (w) => `Inward ${w.inwardNo} on ${formatDate(w.inwardDate)}${w.supplierDocNo ? ` (their ${w.supplierDocNo})` : ""}: ${w.lines.map((l) => `line ${l.lineNo} ${formatNumber(l.back)} back${l.used ? `, ${formatNumber(l.used)} used there` : ""}`).join("; ")}`;
  // What its QC decided; withRework: the rework challan named (the grid links it instead)
  const qcWords = (w, withRework = true) => (w.qcStatus === "pending" ? "waiting for QC" : w.accepted === null ? "" : `QC: ${formatNumber(w.accepted)} accepted${w.rejected ? `, ${formatNumber(w.rejected)} rejected${w.rejectedAs === "waste" ? " as waste" : w.rejectedAs === "hold" ? (w.rework ? " (Rejection Note: rework)" : " (Rejection Note)") : " for rework"}${withRework && w.rework ? ` (${w.rework.number})` : ""}` : ""}${(w.qcMarks ?? []).some((m) => m.result === "fail") ? ` · defect: ${w.qcMarks.filter((m) => m.result === "fail").map((m) => m.parameter).join(", ")}` : ""}`);
  const stepInfo = {
    1: (
      <Box data-testid="jwc-step-draft">
        <Text fontSize="sm" color="fg.muted">{draft ? `A draft: nothing has left the factory. Submit sends ${ch.pieces !== null ? `${formatNumber(ch.pieces)} ${unit} ` : ""}to ${ch.supplierName}.` : `Made as a draft${byLine(made)}, sent${ch.submittedAt ? ` ${formatDate(ch.submittedAt)}` : ""}.`}</Text>
      </Box>
    ),
    2: cancelled ? null : (
      <Box data-testid="jwc-step-sent">
        <Text fontSize="sm" color="fg.muted">{`Sent ${formatDate(ch.challanDate)} to ${ch.supplierName}${ch.vehicleNo ? ` on vehicle ${ch.vehicleNo}` : ""}, due back by ${formatDate(ch.dueBack)}.`}</Text>
        {made && <Text fontSize="sm" color="fg.muted" mt={1}>{`Made${byLine(made)}.`}</Text>}
      </Box>
    ),
    ...(cancelled ? { 2: (
      <Box data-testid="jwc-step-cancelled">
        <Text fontSize="sm" color="fg.muted">{`Cancelled${byLine(gone)}${gone?.reason ? `: ${gone.reason}` : ""}.${ch.submittedAt ? " Its goods are back in the job's work in process." : " It was a draft: nothing had left."}`}</Text>
      </Box>
    ) } : {}),
    3: (
      <Box data-testid="jwc-step-part">
        {inwards.length === 0 ? <Text fontSize="sm" color="fg.muted">Nothing came back yet.</Text>
          : inwards.map((w) => <Text key={w.inwardNo} fontSize="sm" color="fg.muted">{`${inwardLine(w)}${qcWords(w) ? ` · ${qcWords(w)}` : ""}`}</Text>)}
        {status === "partly_received" && <Text fontSize="sm" color="fg.muted" mt={1}>{`${formatNumber(outstanding)} still at ${ch.supplierName}.`}</Text>}
      </Box>
    ),
    4: (
      <Box data-testid="jwc-step-received">
        <Text fontSize="sm" color="fg.muted">{`Everything came back (or was used up at the job worker)${inwards.length ? `: the last on ${formatDate(inwards[inwards.length - 1].inwardDate)}` : ""}.`}</Text>
      </Box>
    ),
  };

  const headline = cancelled ? { color: "red", text: ch.submittedAt ? "Cancelled: its goods are back in the job's work in process." : "Cancelled draft: nothing left the factory." }
    : draft ? { color: "blue", text: `Draft: Submit sends ${ch.pieces !== null ? `${formatNumber(ch.pieces)} ${unit} of the job's work ` : "it "}to ${ch.supplierName}${ch.kind === "rework" ? " for rework" : ""}.` }
    : waitingQc.length ? { color: "orange", text: `Back from ${ch.supplierName}, waiting for QC: inward ${waitingQc.map((w) => w.inwardNo).join(", ")} (${formatNumber(waitingQc.reduce((t, w) => t + (w.received ?? 0), 0))} ${unit}). The step takes them once QC accepts them.` }
    : status === "received" ? { color: "green", text: "Everything came back (or was used up at the job worker), and its QC is done." }
      : ch.overdue ? { color: "red", text: `Overdue: ${formatNumber(outstanding)} still at ${ch.supplierName}, due back by ${formatDate(ch.dueBack)}.` }
        : { color: "orange", text: `${formatNumber(outstanding)} at ${ch.supplierName}, due back by ${formatDate(ch.dueBack)}.` };
  const linkTo = (to, text) => <Link as={RouterLink} to={to} color="fg.link">{text}</Link>;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${ch.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={ch.number} indicator={<span data-testid="jwc-status"><IndicatorPill type="jobWork" doc={ch} /></span>}
        subtitle={`${ch.supplierName} · ${ch.operation} · ${ch.jobNumber} · ${formatDate(ch.challanDate)}`}
        primary={primary}
        secondary={[
          ...(!editing && mayUpdate && !cancelled ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/job-work/edit/${id}`) }] : []),
          // The challan travels with the goods: printed in View and in Edit alike
          { label: "Print challan", onClick: print },
        ]}
        menus={editing ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="jwc-dashboard">
          <DocSteps steps={steps} current={current} info={stepInfo} testId="jwc-steps" stopped={cancelled} />
          <Box mt={4}><ErpHeadline color={headline.color} testId="jwc-headline">{headline.text}</ErpHeadline></Box>
        </ErpCard>
        <ErpCard>
          <ErpSection title="Challan details">
            <ErpFields columns={[
              [
                { label: "Job worker", value: ch.supplierName },
                { label: "GSTIN", value: ch.gstin || "Unregistered" },
                { label: "Challan date", value: formatDate(ch.challanDate) },
                { label: "Due back by", value: <Text as="span" color={ch.overdue ? "indicator.red.fg" : undefined}>{`${formatDate(ch.dueBack)}${ch.overdue ? " (overdue)" : ""}`}</Text> },
                { label: "Vehicle", value: ch.vehicleNo },
                { label: `${unit || "Pieces"} of the job's work`, value: ch.pieces === null ? null : <span data-testid="jwc-pieces">{`${formatNumber(ch.pieces)} ${unit}${ch.received ? ` · ${formatNumber(ch.received)} came back` : ""}`}</span> },
                { label: "Rework of", value: ch.parentId ? linkTo(`/admin/manufacturing/job-work/${ch.parentId?._id ?? ch.parentId}`, ch.parentNumber) : null },
              ],
              [
                { label: "Subcontracting Order", value: orderId ? linkTo(`/admin/manufacturing/subcontracting-order/${orderId}`, ch.subcontractingOrderNumber) : null },
                { label: "Operation Card", value: opcId ? linkTo(`/admin/manufacturing/operation-cards/${opcId}`, `${ch.opcNumber} · ${ch.operation}`) : null },
                { label: "Work Order", value: jobId ? linkTo(`/admin/manufacturing/jobs/${jobId}`, ch.jobNumber) : null },
                { label: "Taxable value sent", value: <span data-testid="jwc-value">{formatMoney(ch.value)}</span> },
                { label: "Still there", value: <span data-testid="jwc-outstanding">{formatNumber(outstanding)}</span> },
                { label: "Note", value: ch.note },
              ],
            ]} />
          </ErpSection>
          <ErpSection title="Goods sent (Rule 55: for job work, not for sale)">
            <ErpGrid testId="jwc-lines" rows={ch.lines} rowKey={(l) => l.lineNo} columns={[
              { key: "item", label: "Description", render: (l) => <><Text fontSize="sm">{l.description || l.itemName}</Text><Text fontSize="xs" color="fg.subtle">{`${l.source === "store" ? "Store material · " : ""}${l.itemName}${l.batch ? ` · batch ${l.batch}` : ""}${l.hsn ? ` · HSN ${l.hsn}` : ""}`}</Text></> },
              { key: "quantity", label: "Sent", isNumeric: true, render: (l) => `${formatNumber(l.quantity)} ${l.uom}` },
              // The taxable value (GST ITC-04), kept on purpose (owner 2026-11-17)
              { key: "value", label: "Value", isNumeric: true, render: (l) => formatMoney(l.value) },
              { key: "back", label: "Came back", isNumeric: true, render: (l) => formatNumber(l.back) },
              { key: "used", label: "Used", isNumeric: true, render: (l) => formatNumber(l.used) },
              { key: "outstanding", label: "Still there", isNumeric: true, render: (l) => (l.outstanding ? <Text as="span" color={ch.overdue ? "indicator.red.fg" : undefined}>{formatNumber(l.outstanding)}</Text> : "0") },
            ]} />
          </ErpSection>
          <ErpSection title="Inwards">
            <ErpGrid testId="jwc-inwards" rows={ch.inwards} rowKey={(w) => w.inwardNo} empty="Nothing came back yet" columns={[
              { key: "no", label: "Inward", render: (w) => <Text as="span" textDecoration={w.cancelledAt ? "line-through" : undefined}>{`${w.inwardNo} · ${formatDate(w.inwardDate)}`}</Text> },
              { key: "doc", label: "Their document", render: (w) => w.supplierDocNo || "" },
              { key: "received", label: `Came back${unit ? ` (${unit})` : ""}`, isNumeric: true, render: (w) => (w.received === null ? "" : formatNumber(w.received)) },
              { key: "qc", label: "QC", render: (w) => (w.cancelledAt ? "" : w.qcStatus === "pending" ? <Text as="span" color="indicator.orange.fg" data-testid={`jwc-qc-${w.inwardNo}`}>Waiting for QC</Text>
                : <Text as="span" data-testid={`jwc-qc-${w.inwardNo}`}>{qcWords(w, false)}{w.rework && <> · {linkTo(`/admin/manufacturing/job-work/${w.rework.id?._id ?? w.rework.id}`, `${w.rework.number} (${String(w.rework.status).replace(/_/g, " ")})`)}</>}</Text>) },
              { key: "lines", label: "Back / used there", render: (w) => w.lines.map((l) => `line ${l.lineNo}: ${formatNumber(l.back)} / ${formatNumber(l.used)}`).join(" · ") },
              { key: "state", label: "", render: (w) => (w.cancelledAt ? <Text as="span" fontSize="xs" color="indicator.red.fg">{`Cancelled: ${w.cancelReason}`}</Text> : "") },
            ]} />
          </ErpSection>
          <ErpSection title="Job worker's bills" hidden={!bills.length}>
            <ErpGrid testId="jwc-bills" rows={bills} rowKey={(b) => b.billNo} columns={[
              { key: "billNo", label: "Bill", render: (b) => `Bill ${b.billNo}` },
              { key: "billDate", label: "Date", render: (b) => formatDate(b.billDate) },
              { key: "note", label: "Note", render: (b) => b.note || "" },
            ]} />
          </ErpSection>
        </ErpCard>
        <ErpCard mt={4}><DocTimeline docId={id} testId="jwc-activity" /></ErpCard>
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its card, its work order, the challan it reworks, its rework challans */}
        <ErpSidebar side="right" testId="jwc-connections" groups={[
          { label: "Subcontracting Order", items: orderId ? [{ key: orderId, label: ch.subcontractingOrderNumber, to: `/admin/manufacturing/subcontracting-order/${orderId}` }] : [] },
          { label: "Operation Card", items: opcId ? [{ key: opcId, label: ch.opcNumber, sub: ch.operation, to: `/admin/manufacturing/operation-cards/${opcId}` }] : [] },
          { label: "Work Order", items: jobId ? [{ key: jobId, label: ch.jobNumber, to: `/admin/manufacturing/jobs/${jobId}` }] : [] },
          { label: "Rework of", items: ch.parentId ? [{ key: "parent", label: ch.parentNumber, to: `/admin/manufacturing/job-work/${ch.parentId?._id ?? ch.parentId}` }] : [] },
          { label: "Rework challans", items: (ch.inwards ?? []).filter((w) => w.rework).map((w) => ({ key: w.rework.id?._id ?? w.rework.id, label: w.rework.number, sub: String(w.rework.status ?? "").replace(/_/g, " "), to: `/admin/manufacturing/job-work/${w.rework.id?._id ?? w.rework.id}` })) },
        ]} />
      </Flex>
      <InwardDialog isOpen={receiving} onClose={() => setReceiving(false)} challan={ch} onSave={inward} busy={busy} />
      <DraftDialog isOpen={changing} onClose={() => setChanging(false)} challan={ch} onSave={saveDraft} busy={busy} />
      <QcDialog isOpen={!!checking} onClose={() => setChecking(null)} challan={ch} inward={checking} onSave={saveQc} busy={busy} />
      <ReasonDialog isOpen={cancelling !== null} title={cancelling === "challan" ? `Cancel ${ch.number}?` : `Cancel inward ${cancelling}?`}
        prompt={cancelling === "challan" ? (draft ? "Nothing has left: the draft is cancelled." : "Its goods are back in the job's work in process. Only while nothing came back on it.") : "What it brought back goes back to the job worker; its QC's step entry is reversed (the step's latest only) and a draft rework challan is cancelled."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(null)} />
    </Box>
  );
}
