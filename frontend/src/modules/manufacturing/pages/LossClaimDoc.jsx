import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, Input, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Radio, RadioGroup, Stack, Text, Textarea } from "@chakra-ui/react";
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
const formOf = (r) => ({ quantity: str(r.quantity), note: str(r.note) });

// How a claim ends (the backend's LOSS_OUTCOMES); what the note asks for each
const OUTCOMES = [
  { key: "recovered", label: "Recovered", hint: "A debit note in the accounts software", ask: "The debit note's number" },
  { key: "replaced", label: "Replaced", hint: "The job worker gave the pieces or material back", ask: "What they replaced, and on which document" },
  { key: "waived", label: "Waived", hint: "Let go: nothing recovered", ask: "Why it is waived" },
];

/** Settle: how the claim ended, with its note (recovered / replaced need one; waived needs a reason) */
function SettleDialog({ isOpen, number, onClose, onSettle, busy }) {
  const [outcome, setOutcome] = useState("recovered");
  const [note, setNote] = useState("");
  useEffect(() => { if (isOpen) { setOutcome("recovered"); setNote(""); } }, [isOpen]);
  const ask = OUTCOMES.find((o) => o.key === outcome)?.ask;
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>{`Settle ${number}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <RadioGroup value={outcome} onChange={setOutcome}>
            <Stack spacing={2} data-testid="lcl-outcome">
              {OUTCOMES.map((o) => (
                <Radio key={o.key} value={o.key} data-testid={`lcl-outcome-${o.key}`}>
                  <Text as="span" fontWeight="600">{o.label}</Text>
                  <Text as="span" fontSize="xs" color="fg.subtle">{` · ${o.hint}`}</Text>
                </Radio>
              ))}
            </Stack>
          </RadioGroup>
          <Text fontSize="xs" color="fg.subtle" mt={4} mb={1}>{ask}</Text>
          <Textarea size="sm" rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="lcl-outcome-note" />
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
          <Button size="sm" colorScheme="green" isLoading={busy} isDisabled={!note.trim()} title={note.trim() ? undefined : ask} onClick={() => onSettle({ outcome, note: note.trim() })} data-testid="lcl-settle-confirm">Settle</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * A job worker Loss Claim (owner 2026-12-13, the workflow PDF: the vendor accounts for what came back and what was
 * lost): a Subcontracting Receipt row's Short, claimed. Draft (quantity up to the short, a note) → Submit (sent to the
 * job worker) → Settle (recovered on a debit note, replaced, or waived). No money here: a debit note is made in the
 * accounts software. Cancel while not settled
 */
export default function LossClaimDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("jobcardgenerate_update");
  const { doc: r, error: failed, reload } = useFlowDoc(`/loss-claim/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [settling, setSettling] = useState(false);
  useEffect(() => { if (r) setForm(formOf(r)); }, [r]);
  const draft = r?.status === "draft";
  const changing = editing && mayWrite && draft;
  const dirty = useMemo(() => !!(r && form && JSON.stringify(form) !== JSON.stringify(formOf(r))), [r, form]);
  if (failed) return <DocNotFound name="Loss Claim" backTo="/admin/manufacturing/loss-claim" backLabel="Back to Loss Claims" error={failed} onRetry={reload} />;
  if (!r || !form) return <DocLoading name="Loss Claim" />;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const qty = Number(form.quantity) || 0;
  const problems = [
    !(qty > 0) ? "Enter the quantity lost" : "",
    qty > r.short + 0.0005 ? `${formatNumber(qty)} is more than the ${formatNumber(r.short)} short` : "",
  ].filter(Boolean);
  const save = () => act(() => apiClient.put(`/loss-claim/${id}`, { quantity: qty, note: form.note }), { title: "Saved", message: `${r.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/loss-claim/${id}/submit`, {}), { title: "Submitted", message: `${r.number}: sent to ${r.supplierName}` }, "Not submitted");
  const settle = async (body) => {
    await act(() => apiClient.post(`/loss-claim/${id}/settle`, body), { title: "Settled", message: `${r.number}: ${OUTCOMES.find((o) => o.key === body.outcome)?.label.toLowerCase()}` }, "Not settled", { rethrow: true });
    setSettling(false);
  };
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/loss-claim/${id}/cancel`, { reason }), { title: "Cancelled", message: `${r.number} is cancelled` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const primary = !mayWrite ? undefined
    : !editing ? (draft || r.status === "submitted" ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/loss-claim/edit/${id}`) } : undefined)
      : changing ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : problems.length ? undefined : { label: "Submit", onClick: submit, isLoading: busy })
        : r.status === "submitted" ? { label: "Settle", onClick: () => setSettling(true) } : undefined;
  const lost = `${formatNumber(r.quantity)} ${r.unit}`;
  const headline = r.status === "cancelled" ? { color: "red", text: `Cancelled${r.cancelReason ? `: ${r.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: problems.length ? problems.join(" · ") : `${formatNumber(qty)} ${r.unit} lost at ${r.supplierName} (of ${formatNumber(r.short)} short on ${r.receiptNumber}). Submit sends the claim.` }
      : r.status === "submitted" ? { color: "blue", text: `${lost} claimed from ${r.supplierName}. Settle once it is recovered, replaced or waived.` }
        : { color: "green", text: `${lost}: ${r.outcomeLabel}${r.outcomeNote ? ` · ${r.outcomeNote}` : ""}.` };
  const linkTo = (to, text) => (text ? <Link as={RouterLink} to={to} color="fg.link">{text}</Link> : "-");

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${r.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={r.number} indicator={<span data-testid="lcl-status"><IndicatorPill type="lossClaim" doc={r} /></span>}
        subtitle={`${r.supplierName} · ${r.operation} · ${r.jobNumber}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(r)) }] : []}
        menus={editing && mayWrite && ["draft", "submitted"].includes(r.status) ? [{ label: "Status", items: [{ label: draft ? "Cancel draft…" : "Cancel…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1100px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="lcl-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="What was lost">
              <ErpFields columns={[
                [
                  { label: "Job Worker", value: r.supplierName },
                  { label: "Short on the receipt", value: `${formatNumber(r.short)} ${r.unit}` },
                  { label: "Received", value: <>{linkTo(`/admin/manufacturing/subcontracting-receipt/${idOf(r.receiptId)}`, r.receiptNumber)}{r.receiptDate ? ` · ${formatDate(r.receiptDate)}` : ""}</> },
                ],
                [
                  { label: "Process", value: linkTo(`/admin/manufacturing/operation-cards/${idOf(r.opcId)}`, `${r.opcNumber} · ${r.operation}`) },
                  { label: "Sent on", value: linkTo(`/admin/manufacturing/job-work/${idOf(r.challanId)}`, r.challanNumber) },
                  { label: "Job", value: r.jobNumber },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Claim">
              <Grid templateColumns={{ base: "1fr", md: "12rem 1fr" }} gap={3}>
                <Box>
                  <Text fontSize="xs" color="fg.subtle" mb={1}>{`Quantity lost (${r.unit})`}</Text>
                  {changing ? <Input size="sm" type="number" min={0} max={r.short} value={form.quantity} onChange={(e) => set("quantity", e.target.value)} data-testid="lcl-quantity" />
                    : <Text fontSize="lg" fontWeight="700" data-testid="lcl-quantity">{lost}</Text>}
                </Box>
                <Box>
                  <Text fontSize="xs" color="fg.subtle" mb={1}>Note</Text>
                  {changing ? <Textarea size="sm" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)} data-testid="lcl-note" /> : <Text fontSize="sm">{r.note || "-"}</Text>}
                </Box>
              </Grid>
              {r.status === "settled" && (
                <Grid templateColumns={{ base: "1fr", md: "12rem 1fr" }} gap={3} mt={4} data-testid="lcl-settled">
                  <Box><Text fontSize="xs" color="fg.subtle" mb={1}>How it ended</Text><Text fontSize="sm" fontWeight="600">{r.outcomeLabel}</Text></Box>
                  <Box><Text fontSize="xs" color="fg.subtle" mb={1}>Settled</Text><Text fontSize="sm">{[r.outcomeNote, r.settledAt ? formatDate(r.settledAt) : ""].filter(Boolean).join(" · ")}</Text></Box>
                </Grid>
              )}
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="lcl-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="lcl-connections" groups={[
          ...(r.scoNumber ? [{ label: "Subcontracting Order", items: [{ key: "sco", label: r.scoNumber, to: `/admin/manufacturing/subcontracting-order/${idOf(r.scoId)}` }] }] : []),
          { label: "Subcontracting Receipt", items: [{ key: "scr", label: r.receiptNumber, to: `/admin/manufacturing/subcontracting-receipt/${idOf(r.receiptId)}` }] },
          { label: "Send to Subcontractor", items: [{ key: "jwc", label: r.challanNumber, to: `/admin/manufacturing/job-work/${idOf(r.challanId)}` }] },
          { label: "Operation Card", items: [{ key: "opc", label: r.opcNumber, sub: r.operation, to: `/admin/manufacturing/operation-cards/${idOf(r.opcId)}` }] },
        ]} />
      </Flex>
      <SettleDialog isOpen={settling} number={r.number} busy={busy} onClose={() => setSettling(false)} onSettle={settle} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${r.number}?`} prompt={draft ? "Nothing was sent: the draft is cancelled." : "The claim is withdrawn: the short stays as waste at the job worker."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
