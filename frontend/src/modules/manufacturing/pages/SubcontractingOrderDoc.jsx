import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Input, Link, Text, Textarea } from "@chakra-ui/react";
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
const words = (s) => String(s ?? "").replace(/_/g, " ");
const formOf = (o) => ({ qty: String(o.qty), rate: String(o.rate), transactionDate: String(o.transactionDate).slice(0, 10), scheduleDate: String(o.scheduleDate).slice(0, 10), note: o.note ?? "" });

/**
 * A Subcontracting Order (ERPNext's, owner 2026-12-02, no BOM): an outside step's order to its job worker. Its Service
 * Items row (the step's process, Qty, Rate, Amount; the job worker's bill stays in the accounts software), its Supplied
 * Items (what went: Supplied, Consumed, Returned, still at the job worker), its Send to Subcontractor challans and its
 * Subcontracting Receipts. Edit has its one next step on top, in ERPNext's order: Submit → Transfer Material (a draft
 * Send to Subcontractor) → submit that challan → Create Subcontracting Receipt → submit it. Close (the rest is not
 * coming), Re-open and Cancel in Status ▾
 */
export default function SubcontractingOrderDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("jobcardgenerate_update");
  const { doc: o, error: failed, reload } = useFlowDoc(`/subcontracting-order/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [asking, setAsking] = useState(null);
  useEffect(() => { if (o) setForm(formOf(o)); }, [o]);
  const dirty = useMemo(() => !!(o && form && JSON.stringify(form) !== JSON.stringify(formOf(o))), [o, form]);
  if (failed) return <DocNotFound name="Subcontracting Order" backTo="/admin/manufacturing/subcontracting-order" backLabel="Back to Subcontracting Orders" error={failed} onRetry={reload} />;
  if (!o || !form) return <DocLoading name="Subcontracting Order" />;

  const draft = o.status === "draft";
  const live = ["open", "partial_material_transferred", "material_transferred", "partially_received", "completed"].includes(o.status);
  const changing = editing && mayWrite && draft;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = () => act(() => apiClient.put(`/subcontracting-order/${id}`, { ...form, qty: Number(form.qty), rate: form.rate === "" ? 0 : Number(form.rate) }), { title: "Saved", message: `${o.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/subcontracting-order/${id}/submit`, {}), { title: "Submitted", message: `${o.number} is open: Transfer Material sends the job's work` }, "Not submitted");
  const transfer = async () => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${id}/transfer`, {}), { title: "Send to Subcontractor", message: "A draft challan is made: check it and Submit to send" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/job-work/edit/${made.data._id}`);
  };
  const receive = async () => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${id}/receipt`, {}), { title: "Subcontracting Receipt", message: "A draft receipt is made: enter what came back and its QC, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/subcontracting-receipt/edit/${made.data._id}`);
  };
  const withReason = async (reason) => {
    const what = asking;
    await act(() => apiClient.post(`/subcontracting-order/${id}/${what}`, { reason }), { title: what === "close" ? "Closed" : "Cancelled", message: `${o.number} is ${what === "close" ? "closed" : "cancelled"}` }, what === "close" ? "Not closed" : "Not cancelled", { rethrow: true });
    setAsking(null);
  };
  const reopen = () => act(() => apiClient.post(`/subcontracting-order/${id}/reopen`, {}), { title: "Re-opened", message: `${o.number} is open again` }, "Not re-opened");

  const draftChallan = o.challans.find((c) => c.status === "draft");
  const draftReceipt = o.receipts.find((r) => r.status === "draft");
  const leftToSend = Math.max(0, o.qty - o.onChallans);
  // Its one next step (ERPNext's order of the work)
  const primary = !mayWrite || !editing ? (!editing && mayWrite && o.status !== "cancelled" ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/subcontracting-order/edit/${id}`) } : undefined)
    : draft ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : { label: "Submit", onClick: submit, isLoading: busy })
      : !live ? undefined
        : draftReceipt ? { label: `Open ${draftReceipt.number}`, onClick: () => navigate(`/admin/manufacturing/subcontracting-receipt/edit/${idOf(draftReceipt)}`) }
          : draftChallan ? { label: `Submit ${draftChallan.number}`, onClick: () => navigate(`/admin/manufacturing/job-work/edit/${idOf(draftChallan)}`) }
            : o.out > 0 ? { label: "Create Subcontracting Receipt", onClick: receive, isLoading: busy }
              : leftToSend > 0 && o.status !== "completed" ? { label: "Transfer Material", onClick: transfer, isLoading: busy } : undefined;
  const statusMenu = editing && mayWrite ? [
    { label: "Transfer Material", hidden: !live || leftToSend <= 0 || primary?.label === "Transfer Material", onClick: transfer },
    { label: "Create Subcontracting Receipt", hidden: !live || o.out <= 0 || primary?.label === "Create Subcontracting Receipt", onClick: receive },
    { label: "Close…", hidden: !live, onClick: () => setAsking("close") },
    { label: "Re-open", hidden: o.status !== "closed", onClick: reopen },
    { label: draft ? "Cancel draft…" : "Cancel…", danger: true, hidden: !["draft", "open"].includes(o.status), onClick: () => setAsking("cancel") },
  ] : [];
  const headline = o.status === "cancelled" ? { color: "red", text: `Cancelled${o.cancelReason ? `: ${o.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: "Draft: check the order below, then press Submit. After that, Transfer Material sends the work to the job worker." }
      : o.status === "closed" ? { color: "green", text: `Closed: ${formatNumber(o.received)} of ${formatNumber(o.qty)} ${o.uom} received; the rest is not coming.` }
        : o.status === "completed" ? { color: "green", text: `Completed: all ${formatNumber(o.qty)} ${o.uom} received (${formatNumber(o.accepted)} accepted${o.wasted ? `, ${formatNumber(o.wasted)} waste` : ""}).` }
          // Its next step only (its figures are in Progress below)
          : o.out > 0 ? { color: "blue", text: `With ${o.supplierName} now. When it comes back: Create Subcontracting Receipt.` }
            : leftToSend > 0 ? { color: "blue", text: "Submitted: Transfer Material sends the work to the job worker." }
              : { color: "blue", text: `${o.statusLabel}.` };
  const box = (k, testId, props = {}) => <Input size="sm" value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={testId} {...props} />;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${o.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={o.number} indicator={<span data-testid="sco-status"><IndicatorPill type="subcontractingOrder" doc={o} /></span>}
        subtitle={`${o.supplierName} · ${o.service} · ${o.jobNumber}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(o)) }] : []}
        menus={statusMenu.some((x) => !x.hidden) ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="sco-headline">{headline.text}</ErpHeadline></ErpCard>
          {/* Owner 2026-12-03 ("why this much", "remove those tables"): the order in one block and its progress once
              submitted; no tables. Its Operation Card, Work Order, challans and receipts are on the right */}
          <ErpCard>
            <ErpSection title="Order">
              <ErpFields columns={[
                [
                  { label: "Job Worker", value: <span data-testid="sco-job-worker">{o.supplierName}{o.gstin ? <Text as="span" fontSize="xs" color="fg.subtle">{` · ${o.gstin}`}</Text> : null}</span> },
                  { label: "Process", value: o.service },
                  { label: `Qty (${o.uom})`, value: changing ? box("qty", "sco-qty", { type: "number", min: 0, w: "9rem" }) : formatNumber(o.qty) },
                  { label: "Rate a piece", value: changing ? box("rate", "sco-rate", { type: "number", min: 0, w: "9rem" }) : formatMoney(o.rate) },
                  { label: "Amount", value: <span data-testid="sco-amount">{formatMoney(changing ? Math.round((Number(form.qty) || 0) * (Number(form.rate) || 0) * 100) / 100 : o.amount)}</span> },
                ],
                [
                  { label: "Date", value: changing ? box("transactionDate", "sco-date", { type: "date", w: "11rem" }) : formatDate(o.transactionDate) },
                  { label: "Required By", value: changing ? box("scheduleDate", "sco-required-by", { type: "date", w: "11rem" }) : formatDate(o.scheduleDate) },
                  { label: "Note", value: changing ? <Textarea size="sm" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)} /> : o.note },
                ],
              ]} />
            </ErpSection>
            {!draft && o.status !== "cancelled" && (
              <ErpSection title="Progress">
                <Flex gap={3} wrap="wrap" data-testid="sco-progress">
                  {[["Sent", o.sent], ["At the job worker", o.out], ["Received", o.received], ["Received %", `${formatNumber(o.perReceived)}%`]].map(([k, v]) => (
                    <Box key={k} flex="1 1 9rem" border="1px solid" borderColor="border.default" borderRadius="md" px={3} py={2}>
                      <Text fontSize="xs" color="fg.subtle">{k}</Text>
                      <Text fontSize="lg" fontWeight="700" color="fg.heading">{typeof v === "number" ? `${formatNumber(v)} ${o.uom}` : v}</Text>
                    </Box>
                  ))}
                </Flex>
              </ErpSection>
            )}
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="sco-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="sco-connections" groups={[
          { label: "Operation Card", items: [{ key: "opc", label: o.opcNumber, sub: o.service, to: `/admin/manufacturing/operation-cards/${idOf(o.opcId)}` }] },
          { label: "Work Order", items: [{ key: "job", label: o.jobNumber, to: `/admin/manufacturing/jobs/${idOf(o.cardId)}` }] },
          { label: "Send to Subcontractor", items: o.challans.map((c) => ({ key: idOf(c), label: c.number, sub: words(c.status), to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
          { label: "Subcontracting Receipt", items: o.receipts.map((r) => ({ key: idOf(r), label: r.number, sub: words(r.status), to: `/admin/manufacturing/subcontracting-receipt/${idOf(r)}` })) },
        ]} />
      </Flex>
      <ReasonDialog isOpen={!!asking} title={asking === "close" ? `Close ${o.number}?` : `Cancel ${o.number}?`}
        prompt={asking === "close" ? "The rest of the order is not coming: no more is sent or received on it (Re-open brings it back)." : "Nothing went on it: its draft challans are cancelled with it."}
        placeholder="Why" confirmLabel={asking === "close" ? "Close it" : "Cancel it"} colorScheme="red" closeLabel="Keep it" onConfirm={withReason} onClose={() => setAsking(null)} />
    </Box>
  );
}
