import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Input, Link, Radio, RadioGroup, Stack, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { docPageOf } from "../../../shared/doc/docPages";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import ErpDialog from "../../../shared/erp/ErpDialog";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const str = (v) => (v === null || v === undefined ? "" : String(v));
const MIN = 5;
const KIND = { store: "Store", production: "Production floor", wip: "Work in process", vendor: "At a job worker", quarantine: "Quarantine", fg: "Finished goods", scrap: "Scrap" };
const STOCK = { unrestricted: "Usable", blocked: "Blocked", quality: "In QC" };
const formOf = (h) => ({ reason: str(h.reason), foundAt: str(h.foundAt), investigation: str(h.investigation), supplierComplaint: str(h.supplierComplaint) });
const traceUrl = (h) => `/admin/inventory/batch-trace?${new URLSearchParams({ itemType: h.itemType, ref: idOf(h.itemId), batch: h.batch })}`;

/** Release or reject a lot on hold (qualityHold_decide): the disposition and why */
function DecideDialog({ hold, isOpen, onClose, onDone }) {
  const { busy, act } = useDocAction();
  const [how, setHow] = useState("release");
  const [note, setNote] = useState("");
  useEffect(() => { if (isOpen) { setHow("release"); setNote(""); } }, [isOpen]);
  const problems = [note.trim().length < MIN ? `Say why (at least ${MIN} characters)` : ""].filter(Boolean);
  const save = async () => {
    const out = how === "release"
      ? await act(() => apiClient.post(`/quality-hold/${hold.id}/release`, { note: note.trim() }), { title: "Released", message: `Batch ${hold.batch} is usable again: what the hold blocked is back in stock` }, "Not released")
      : await act(() => apiClient.post(`/quality-hold/${hold.id}/reject`, { disposition: how, note: note.trim() }), { title: "Rejected", message: `Batch ${hold.batch} stays blocked: ${how === "scrap" ? "scrap it" : "return it to the supplier"}` }, "Not rejected");
    if (out) onDone();
  };
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title={`Decide ${hold.number}`} saveLabel={how === "release" ? "Release" : "Reject"} danger={how !== "release"} busy={busy} problems={problems} onSave={save} testId="qh-decide">
      {(tried) => (
        <Stack spacing={4}>
          <RadioGroup value={how} onChange={setHow}>
            <Stack spacing={2}>
              <Radio value="release" data-testid="qh-decide-release"><Text as="span" fontSize="sm" fontWeight="600">Release</Text><Text as="span" fontSize="sm" color="fg.subtle">: usable again, what the hold blocked goes back to stock</Text></Radio>
              <Radio value="return_supplier" data-testid="qh-decide-return"><Text as="span" fontSize="sm" fontWeight="600">Reject, return to the supplier</Text><Text as="span" fontSize="sm" color="fg.subtle">: blocked for good, sent back on a Purchase Return</Text></Radio>
              <Radio value="scrap" data-testid="qh-decide-scrap"><Text as="span" fontSize="sm" fontWeight="600">Reject, scrap</Text><Text as="span" fontSize="sm" color="fg.subtle">: blocked for good, taken out on a Stock Entry</Text></Radio>
            </Stack>
          </RadioGroup>
          <FormControl isRequired isInvalid={tried && problems.length > 0}>
            <FormLabel fontSize="sm">Why (what the investigation decided)</FormLabel>
            <Textarea size="sm" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} data-testid="qh-decide-note" />
          </FormControl>
        </Stack>
      )}
    </ErpDialog>
  );
}

/**
 * A Quality Hold (owner 2026-12-21, plan.txt step 25): a material lot found bad, held wherever it is. Draft → Place hold
 * (QC: grn_qc) → On hold, the investigation and the supplier complaint written on it → Decide (qualityHold_decide):
 * Release, or Reject (returned to the supplier or scrapped). Where it is now, the jobs it went to and what they made
 */
export default function QualityHoldDoc() {
  const { id } = useParams();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("grn_qc");
  const mayDecide = hasPermission("qualityHold_decide");
  const { doc: h, error: failed, reload } = useFlowDoc(`/quality-hold/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [deciding, setDeciding] = useState(false);
  useEffect(() => { if (h) setForm(formOf(h)); }, [h]);
  const dirty = useMemo(() => !!(h && form && JSON.stringify(form) !== JSON.stringify(formOf(h))), [h, form]);
  if (failed) return <DocNotFound name="Quality Hold" backTo="/admin/inventory/quality-hold" backLabel="Back to Quality Holds" error={failed} onRetry={reload} />;
  if (!h || !form) return <DocLoading name="Quality Hold" />;

  const draft = h.status === "draft";
  const onHold = h.status === "on_hold";
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const unit = h.uom;
  const q = (v) => `${formatNumber(v)} ${unit}`;
  const save = () => act(() => apiClient.put(`/quality-hold/${id}`, draft ? form : { investigation: form.investigation, supplierComplaint: form.supplierComplaint }), { title: "Saved", message: `${h.number} saved` }, "Not saved");
  const place = () => act(() => apiClient.post(`/quality-hold/${id}/place`, {}), { title: "On hold", message: `Batch ${h.batch} is held wherever it is${h.totals.all ? `: ${q(h.totals.all - h.totals.atJobs)} to blocked stock` : ""}` }, "Not placed");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/quality-hold/${id}/cancel`, { reason }), { title: "Cancelled", message: `${h.number} is cancelled: nothing was held` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const reasonShort = draft && form.reason.trim().length < MIN;
  const primary = dirty && mayWrite && (draft || onHold) ? { label: "Save", onClick: save, isLoading: busy, isDisabled: reasonShort, hint: reasonShort ? `Say what was found (at least ${MIN} characters)` : undefined }
    : draft && mayWrite ? { label: "Place hold", onClick: place, isLoading: busy }
      : onHold && mayDecide ? { label: "Decide", onClick: () => setDeciding(true) }
        : onHold && mayWrite ? { label: "Decide", isDisabled: true, hint: "Releasing or rejecting a lot needs the right qualityHold_decide" } : undefined;

  const headline = h.status === "cancelled" ? { color: "red", text: `Cancelled${h.cancelReason ? `: ${h.cancelReason}` : ""}. Nothing was held.` }
    : draft ? { color: "orange", text: `Draft: Place hold blocks batch ${h.batch} wherever it is (${q(h.totals.all)} now).` }
      : onHold ? { color: "red", text: `Batch ${h.batch} is on hold: ${q(h.totals.blocked)} blocked in stock${h.totals.atJobs ? `, ${q(h.totals.atJobs)} at jobs (not worked again)` : ""}. Investigate, then decide.` }
        : h.status === "released" ? { color: "green", text: `Released ${formatDate(h.decidedAt)}${h.decidedBy ? ` by ${h.decidedBy}` : ""}: ${h.decisionNote}` }
          : { color: "red", text: `Rejected (${h.dispositionLabel}) ${formatDate(h.decidedAt)}: ${h.decisionNote}${h.totals.all ? `. ${q(h.totals.all)} still to ${h.disposition === "scrap" ? "scrap" : "return"}.` : "."}` };
  const linkTo = (to, text) => (text ? (to ? <Link as={RouterLink} to={to} color="fg.link">{text}</Link> : text) : "-");
  const area = (k, label, rows, editable) => (
    <FormControl>
      <FormLabel fontSize="xs" color="fg.subtle" mb={1}>{label}</FormLabel>
      {editable ? <Textarea size="sm" rows={rows} value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={`qh-${k}`} /> : <Text fontSize="sm" whiteSpace="pre-wrap">{h[k] || "-"}</Text>}
    </FormControl>
  );
  const jobs = h.jobs ?? [];
  const made = h.made ?? [];

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${h.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={h.number} indicator={<span data-testid="qh-status"><IndicatorPill type="qualityHold" doc={h} /></span>}
        subtitle={`Batch ${h.batch} · ${h.itemName}`} primary={primary ? { ...primary, testId: "qh-primary" } : undefined}
        secondary={dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(h)) }] : []}
        menus={draft && mayWrite ? [{ label: "Status", items: [{ label: "Cancel draft…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1100px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="qh-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="What was found">
              <ErpFields columns={[
                [
                  { label: "Batch", value: linkTo(traceUrl(h), h.batch) },
                  { label: "Item", value: h.itemName },
                  { label: "Supplier", value: h.supplierName },
                ],
                [
                  { label: "Plant", value: h.plantName },
                  { label: "Placed", value: h.placedAt ? [formatDate(h.placedAt), h.placedBy].filter(Boolean).join(" · ") : null },
                  { label: "Expiry", value: h.expiryDate ? formatDate(h.expiryDate) : null },
                ],
              ]} />
              <Stack spacing={3} mt={3}>
                {draft && mayWrite ? (
                  <FormControl>
                    <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Where it was found</FormLabel>
                    <Input size="sm" maxLength={200} value={form.foundAt} onChange={(e) => set("foundAt", e.target.value)} data-testid="qh-foundAt" />
                  </FormControl>
                ) : <Box><Text fontSize="xs" color="fg.subtle" mb={1}>Where it was found</Text><Text fontSize="sm">{h.foundAt || "-"}</Text></Box>}
                {area("reason", "What was found", 2, draft && mayWrite)}
              </Stack>
            </ErpSection>
            <ErpSection title="Where it is now">
              <ErpGrid testId="qh-where" empty="None of it is left anywhere" rows={h.where ?? []} rowKey={(w, i) => `${w.location}|${w.batch}|${w.stockType}|${w.jobNumber ?? ""}|${i}`} columns={[
                { key: "location", label: "Location", render: (w) => <Box><Text fontSize="sm">{w.location}</Text><Text fontSize="xs" color="fg.subtle">{`${KIND[w.locationKind] ?? w.locationKind} · ${w.plant}`}</Text></Box> },
                { key: "batch", label: "Batch", render: (w) => w.batch },
                { key: "job", label: "Job", render: (w) => (w.jobNumber ? linkTo(docPageOf("JC", idOf(w.jobId)), w.jobNumber) : "-") },
                { key: "stock", label: "Stock", render: (w) => (w.specialStock === "job" ? (onHold || h.status === "rejected" ? "Held at the job" : "The job's") : STOCK[w.stockType] ?? w.stockType) },
                { key: "qty", label: "Quantity", isNumeric: true, render: (w) => q(w.quantity) },
              ]} />
            </ErpSection>
            <ErpSection title="Jobs it went to">
              <ErpGrid testId="qh-jobs" empty="Not issued to any job" rows={jobs} rowKey={(j) => j.id} columns={[
                { key: "job", label: "Job", render: (j) => linkTo(docPageOf("JC", idOf(j.id)), j.number) },
                { key: "status", label: "Job status", render: (j) => str(j.status).replace(/_/g, " ") },
                { key: "issued", label: "Issued", isNumeric: true, render: (j) => q(j.issued) },
                { key: "returned", label: "Returned", isNumeric: true, render: (j) => q(j.returned) },
                { key: "at", label: "Still at the job", isNumeric: true, render: (j) => q(j.atJob) },
              ]} />
              {made.some((m) => m.made.length || m.dispatched.length) && (
                <Box mt={4}>
                  <Text fontSize="sm" fontWeight="600" mb={2}>What those jobs made and where it went</Text>
                  <ErpGrid testId="qh-made" rows={made.flatMap((m) => [...m.made.map((x, i) => ({ key: `m${m.job?._id}${i}`, job: m.job, what: `Made ${formatNumber(x.quantity)} ${x.itemName}`, batch: x.batch, to: x.order?.number ?? "-" })),
                    ...m.dispatched.map((d, i) => ({ key: `d${m.job?._id}${i}`, job: m.job, what: `Dispatched ${formatNumber(d.quantity)} ${d.itemName}`, batch: d.batch, to: [d.client, d.dispatch?.number, d.challanNo].filter(Boolean).join(" · ") }))])}
                    rowKey={(r) => r.key} columns={[
                      { key: "job", label: "Job", render: (r) => r.job?.number ?? "-" },
                      { key: "what", label: "What", render: (r) => r.what },
                      { key: "batch", label: "Batch", render: (r) => r.batch },
                      { key: "to", label: "For / to", render: (r) => r.to },
                    ]} />
                </Box>
              )}
            </ErpSection>
            {!draft && h.status !== "cancelled" && (
              <ErpSection title="Investigation">
                <Stack spacing={3}>
                  {area("investigation", "What the investigation found", 3, onHold && mayWrite)}
                  {area("supplierComplaint", "Supplier complaint (its reference and what was said)", 2, onHold && mayWrite)}
                </Stack>
              </ErpSection>
            )}
            {h.decision && (
              <ErpSection title="Decision">
                <ErpFields columns={[
                  [
                    { label: "Decision", value: h.decision === "release" ? "Released" : `Rejected: ${h.dispositionLabel}` },
                    { label: "Why", value: h.decisionNote },
                  ],
                  [
                    { label: "Decided", value: [formatDate(h.decidedAt), h.decidedBy].filter(Boolean).join(" · ") },
                    { label: "Back to stock", value: h.releaseDocNumber },
                  ],
                ]} />
              </ErpSection>
            )}
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="qh-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="qh-connections" groups={[
          { label: "Batch Trace", items: [{ key: "trace", label: `Batch ${h.batch}`, sub: "Where it came from and went", to: traceUrl(h) }] },
          ...(jobs.length ? [{ label: "Jobs", items: jobs.map((j) => ({ key: j.id, label: j.number, sub: str(j.status).replace(/_/g, " "), to: docPageOf("JC", idOf(j.id)) })) }] : []),
          ...(h.blockDocNumber || h.releaseDocNumber ? [{ label: "Stock postings", items: [
            ...(h.blockDocNumber ? [{ key: "block", label: h.blockDocNumber, sub: "To blocked stock" }] : []),
            ...(h.releaseDocNumber ? [{ key: "release", label: h.releaseDocNumber, sub: "Back to stock" }] : []),
          ] }] : []),
        ]} />
      </Flex>
      {onHold && <DecideDialog hold={{ id, number: h.number, batch: h.batch }} isOpen={deciding} onClose={() => setDeciding(false)} onDone={() => setDeciding(false)} />}
      <ReasonDialog isOpen={cancelling} title={`Cancel ${h.number}?`} prompt="Nothing was held: the draft is cancelled."
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
