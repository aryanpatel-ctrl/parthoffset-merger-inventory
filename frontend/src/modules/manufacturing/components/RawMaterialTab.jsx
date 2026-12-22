import { useCallback, useEffect, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Box, Button, Flex, FormControl, FormLabel, Grid, Input, Link, Select, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { ReasonDialog } from "../../../shared/doc";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { ErpGrid, IndicatorPill } from "../../../shared/erp";
import useInventoryEnums from "../../inventory/hooks/useInventoryEnums";

const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "-");
const qty = (n, uom) => `${formatNumber(n ?? 0)}${uom ? ` ${String(uom).toLowerCase()}` : ""}`;
const dataOf = (res) => res?.data?.data ?? res?.data ?? res;
const MR_PAGE = (id) => `/admin/inventory/material-requisition/${id}`;

function Section({ title, hint, children, action, testId }) {
  return (
    <Box mb={6} data-testid={testId}>
      <Flex justify="space-between" align="flex-end" mb={2} gap={3} wrap="wrap">
        <Box>
          <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{title}</Text>
          {hint && <Text fontSize="xs" color="fg.subtle">{hint}</Text>}
        </Box>
        {action}
      </Flex>
      {children}
    </Box>
  );
}

/** A figure with its word: over the plan in red, under in green */
function OverPlan({ value, uom }) {
  if (Math.abs(value) < 0.0005) return <Text as="span" color="fg.subtle">On plan</Text>;
  return <Text as="span" fontWeight="semibold" color={value > 0 ? "indicator.red.fg" : "indicator.green.fg"}>{`${value > 0 ? "+" : "−"}${qty(Math.abs(value), uom)}`}</Text>;
}

/**
 * Ask more material for the job from this card (owner 2026-12-04: a machine fault spoils sheets, a defect in the paper):
 * which material, how much, why (the waste reasons of the master) and a note. It makes a supplementary MR as a draft,
 * submitted from its page (nothing automatic)
 */
function AskMaterialDialog({ data, opcId, onClose, onDone }) {
  const { busy, act } = useDocAction();
  const [itemId, setItemId] = useState(data.items[0]?.itemId ?? "");
  const [quantity, setQuantity] = useState("");
  // A quantity typed by the person is theirs: the suggestion (it arrives a moment later) never replaces it
  const typed = useRef(false);
  const [why, setWhy] = useState(data.whys[0] ?? "");
  const [note, setNote] = useState("");
  const item = data.items.find((i) => i.itemId === itemId);
  // How much more (owner 2026-12-13): worked out for the job's paper at its first step, the free stock and what is uncovered
  const [setup, setSetup] = useState("");
  const [hint, setHint] = useState(null);
  useEffect(() => {
    if (!itemId) return undefined;
    let live = true;
    const t = setTimeout(() => {
      apiClient.get(`/operation-cards/${opcId}/ask-material-form?itemId=${encodeURIComponent(itemId)}&setup=${Number(setup) || 0}`).then((res) => {
        if (!live) return;
        const f = dataOf(res);
        setHint(f);
        if (f?.suggested !== null && f?.suggested !== undefined && !typed.current) setQuantity(String(f.suggested));
      }).catch(() => live && setHint(null));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [opcId, itemId, setup]);
  const n = Number(quantity);
  const problems = [!itemId && "Choose the material", !(n > 0) && quantity !== "" && "How much more: above 0", !why && "Say why"].filter(Boolean);
  const save = async () => {
    const done = await act(() => apiClient.post(`/operation-cards/${opcId}/ask-material`, { itemId, quantity: n, why: [why, note.trim()].filter(Boolean).join(": ") }),
      null, "Not asked");
    if (done) onDone(dataOf(done));
  };
  return (
    <ErpDialog isOpen onClose={onClose} size="lg" testId="ask-material-dialog" title="Ask more material" saveLabel="Make the MR" busy={busy}
      saveDisabled={!itemId || !(n > 0) || !why} problems={problems} onSave={save}>
      <Text fontSize="sm" color="fg.subtle" mb={4}>
        {`For ${data.job.number}. It makes a supplementary MR as a draft: open it and Submit, then the store reviews and issues it as any MR. The material issued comes to the step that takes it.`}
      </Text>
      <Grid templateColumns={{ base: "1fr", md: "2fr 1fr" }} gap={3}>
        <FormControl isRequired>
          <FormLabel fontSize="sm">Material</FormLabel>
          <Select size="sm" value={itemId} onChange={(e) => setItemId(e.target.value)} data-testid="ask-material-item">
            {data.items.map((i) => <option key={i.itemId} value={i.itemId}>{i.itemName}</option>)}
          </Select>
          {item && <Text mt={1} fontSize="xs" color="fg.subtle">{`Planned ${qty(item.planned, item.uom)} · issued ${qty(item.issued, item.uom)} · used ${qty(item.used, item.uom)}`}</Text>}
        </FormControl>
        <FormControl isRequired>
          <FormLabel fontSize="sm">{`How much more${item ? ` (${item.uom})` : ""}`}</FormLabel>
          <Input size="sm" type="number" min={0} step="any" value={quantity} onChange={(e) => { typed.current = e.target.value !== ""; setQuantity(e.target.value); }} data-testid="ask-material-qty" />
        </FormControl>
        {hint?.suggested !== null && hint?.suggested !== undefined && (
          <FormControl>
            <FormLabel fontSize="sm">Setup sheets for the restart</FormLabel>
            <Input size="sm" type="number" min={0} value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="0" data-testid="ask-material-setup" />
          </FormControl>
        )}
        {hint && (
          <Box gridColumn={{ md: "span 2" }} fontSize="xs" color="fg.subtle" data-testid="ask-material-hint">
            {hint.words && <Text>{hint.words}</Text>}
            <Text>{`Free in the store: ${qty(hint.free, item?.uom)}${hint.uncovered !== null && hint.uncovered !== undefined ? ` · still uncovered (to buy): ${qty(hint.uncovered, item?.uom)}` : ""}`}</Text>
          </Box>
        )}
        <FormControl isRequired>
          <FormLabel fontSize="sm">Why</FormLabel>
          <Select size="sm" value={why} onChange={(e) => setWhy(e.target.value)} data-testid="ask-material-why">
            {data.whys.map((w) => <option key={w} value={w}>{w}</option>)}
          </Select>
        </FormControl>
        <FormControl>
          <FormLabel fontSize="sm">Note</FormLabel>
          <Textarea size="sm" rows={1} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened (optional)" data-testid="ask-material-note" />
        </FormControl>
      </Grid>
    </ErpDialog>
  );
}

/**
 * The Operation Card's Raw material tab (owner 2026-12-04: after Activity, "how much material we gave to this job, how
 * much is used, the rest back to the store; after the job, all the details"): the job's material item by item (planned,
 * extra asked, issued, used at its steps, returned, still with the job, over or under plan), each step's take, good and
 * waste by reason, the extra material asked and the leftovers returned. Ask more material and Return leftovers from here
 */
export default function RawMaterialTab({ opcId, mayChange, mayReturn: mayReturnRight }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [asking, setAsking] = useState(false);
  const [returning, setReturning] = useState(false);
  const { act } = useDocAction();
  const targets = useInventoryEnums().offered("issueReturnTargets");
  const [returnTo, setReturnTo] = useState("stock");
  const load = useCallback(() => {
    setFailed(null);
    apiClient.get(`/operation-cards/${opcId}/raw-material`).then((r) => setData(dataOf(r))).catch((e) => setFailed(e));
  }, [opcId]);
  useEffect(() => { load(); }, [load]);
  if (failed && !data) return <Box p={5}><LoadProblem what="the raw material" error={failed} onRetry={load} /></Box>;
  if (!data) return <Box p={5}><Text fontSize="sm" color="fg.subtle">Reading the job's material…</Text></Box>;

  const sendBack = async (reason) => {
    await act(() => apiClient.post(`/production-jobs/${data.job.id}/return-leftovers`, { reason, returnTo }),
      { title: "Leftovers returned", message: `What ${data.job.number} did not use is back in the store` }, "Not returned", { rethrow: true });
    setReturning(false);
    load();
  };
  const leftover = data.items.filter((i) => i.withJob > 0);
  const done = ["completed", "closed"].includes(data.job.status);
  return (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-raw-material">
      <Section title={`Material of ${data.job.number}`} testId="raw-material-items"
        hint="For the whole job, all its steps: what it needs, what the store gave, what its steps used and what is left with it"
        action={mayChange && (
          <Flex gap={2}>
            {data.mayAsk && <Button size="sm" variant="outline" onClick={() => setAsking(true)} data-testid="ask-material">Ask more material</Button>}
            {mayReturnRight && data.mayReturn && <Button size="sm" variant="outline" onClick={() => { setReturnTo(targets[0]?.value || "stock"); setReturning(true); }} data-testid="return-leftovers">Return leftovers</Button>}
          </Flex>
        )}>
        <ErpGrid rows={data.items} rowKey={(i) => i.itemId} rowTestId={(i) => `raw-item-${i.itemName}`} empty="No material for this job" columns={[
          { key: "item", label: "Material", render: (i) => <Box><Text as="span" fontWeight="medium">{i.itemName}</Text>{i.for && <Text fontSize="xs" color="fg.subtle">{i.for}</Text>}</Box> },
          { key: "planned", label: "Planned", isNumeric: true, render: (i) => qty(i.planned, i.uom) },
          { key: "extra", label: "Extra asked", isNumeric: true, render: (i) => (i.extra > 0 ? <Text as="span" color="indicator.orange.fg">{qty(i.extra, i.uom)}</Text> : "-") },
          { key: "issued", label: "Issued", isNumeric: true, render: (i) => qty(i.issued, i.uom) },
          { key: "used", label: "Used at steps", isNumeric: true, render: (i) => qty(i.used, i.uom) },
          { key: "returned", label: "Returned", isNumeric: true, render: (i) => (i.returned > 0 ? qty(i.returned, i.uom) : "-") },
          { key: "withJob", label: "With the job now", isNumeric: true, render: (i) => (i.withJob > 0 ? <Text as="span" fontWeight="semibold">{qty(i.withJob, i.uom)}</Text> : "-") },
          { key: "toIssue", label: "Still to issue", isNumeric: true, render: (i) => (i.toIssue > 0 ? qty(i.toIssue, i.uom) : "-") },
          // Under the plan is said once the job is done (until then it may still use it); over the plan at once
          { key: "over", label: "Over / under plan", isNumeric: true, render: (i) => (i.used > 0 && (i.overPlan > 0.0005 || done) ? <OverPlan value={i.overPlan} uom={i.uom} /> : "-") },
        ]} />
        {leftover.length > 0 && (
          <Text mt={2} fontSize="xs" color="fg.subtle" data-testid="raw-leftover-note">
            {`Not used yet, with the job: ${leftover.map((i) => `${qty(i.withJob, i.uom)} ${i.itemName}`).join(", ")}. Once the job is done, Return leftovers sends it back to the store.`}
          </Text>
        )}
      </Section>

      <Section title="Each step" hint="What each step took, made good and wasted against its allowance, and why the waste" testId="raw-material-steps">
        <ErpGrid rows={data.steps} rowKey={(s) => s.opcId} rowTestId={(s) => `raw-step-${s.seq}`} empty="No step yet" columns={[
          { key: "step", label: "Step", render: (s) => <Link as={RouterLink} to={`/admin/manufacturing/operation-cards/${s.opcId}`} color="fg.link" fontWeight={s.opcId === opcId ? "semibold" : "normal"}>{`${s.seq} · ${s.label}`}</Link> },
          { key: "taken", label: "Took", isNumeric: true, render: (s) => qty(s.taken, s.unitIn) },
          { key: "good", label: "Good", isNumeric: true, render: (s) => formatNumber(s.good) },
          { key: "waste", label: "Waste (allowed)", isNumeric: true, render: (s) => <Text as="span" color={s.waste > s.allowance ? "indicator.red.fg" : undefined} fontWeight={s.waste > s.allowance ? "semibold" : "normal"}>{`${formatNumber(s.waste)} (${formatNumber(s.allowance)})`}</Text> },
          { key: "why", label: "Waste by reason", render: (s) => (s.wasteBy.length ? s.wasteBy.map((w) => `${w.reason} ${formatNumber(w.quantity)}`).join(", ") : "-") },
          { key: "started", label: "Started", render: (s) => when(s.startedAt) },
          { key: "completed", label: "Completed", render: (s) => (s.completedAt ? when(s.completedAt) : <Text as="span" color="fg.subtle">{s.status === "cancelled" ? "Cancelled" : "Not yet"}</Text>) },
        ]} />
      </Section>

      {/* Shown only when there is something (owner 2026-12-04: no empty tables) */}
      {data.requests.length > 0 && <Section title="Extra material asked" hint="Supplementary MRs of the job: why, how much, and where each stands" testId="raw-material-requests">
        <ErpGrid rows={data.requests} rowKey={(r) => r.mrId} rowTestId={(r) => `raw-request-${r.number}`} empty="No extra material asked" columns={[
          { key: "mr", label: "MR", render: (r) => <Link as={RouterLink} to={MR_PAGE(r.mrId)} color="fg.link">{r.number}</Link> },
          { key: "status", label: "Status", render: (r) => <IndicatorPill type="mr" doc={r} /> },
          { key: "why", label: "Why", render: (r) => <Text as="span" noOfLines={2} maxW="22rem">{r.purpose || "-"}</Text> },
          { key: "lines", label: "Asked", render: (r) => r.lines.map((l) => `${qty(l.quantity, l.uom)} ${l.itemName}`).join(", ") },
          { key: "issued", label: "Issued", render: (r) => r.lines.map((l) => qty(l.issued, l.uom)).join(", ") },
          { key: "at", label: "Asked on", render: (r) => when(r.createdAt) },
        ]} />
      </Section>}

      {data.returns.length > 0 && <Section title="Returned to the store" hint="Leftovers sent back from the job" testId="raw-material-returns">
        <ErpGrid rows={data.returns} rowKey={(r, i) => `${r.number}-${r.itemName}-${i}`} empty="Nothing returned yet" columns={[
          { key: "item", label: "Material", render: (r) => r.itemName },
          { key: "qty", label: "Quantity", isNumeric: true, render: (r) => qty(r.quantity, r.uom) },
          { key: "doc", label: "Slip", render: (r) => r.number || "-" },
          { key: "at", label: "On", render: (r) => when(r.at) },
        ]} />
      </Section>}

      {asking && <AskMaterialDialog data={data} opcId={opcId} onClose={() => setAsking(false)} onDone={(d) => { setAsking(false); setData(d); }} />}
      <ReasonDialog isOpen={returning} title={`Return the leftovers of ${data.job.number}?`} colorScheme="blue" confirmLabel="Return" closeLabel="Not now"
        prompt={`Back to the store: ${leftover.map((i) => `${qty(i.withJob, i.uom)} ${i.itemName}`).join(", ") || "what the job did not use"}.`}
        placeholder="Why (e.g. job done, 40 sheets not needed)" onConfirm={sendBack} onClose={() => setReturning(false)}>
        <FormControl mb={3}>
          <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Back to</FormLabel>
          <Select size="sm" value={returnTo} onChange={(e) => setReturnTo(e.target.value)} aria-label="Back to">
            {targets.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </FormControl>
      </ReasonDialog>
    </Box>
  );
}
