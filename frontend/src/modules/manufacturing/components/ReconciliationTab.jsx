import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Box, Grid, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpGrid, ErpHeadline, ErpSection, IndicatorPill } from "../../../shared/erp";

const idOf = (x) => x?._id ?? x?.id;
const n = (v) => formatNumber(v ?? 0);
const DocLink = ({ to, children }) => <Link as={RouterLink} to={to} color="fg.link">{children}</Link>;
const Figure = ({ label, value, tone, testId }) => (
  <Box p={3} borderWidth="1px" borderColor="border.default" borderRadius="md" data-testid={testId}>
    <Text fontSize="11px" color="fg.subtle" textTransform="uppercase" letterSpacing="0.04em">{label}</Text>
    <Text fontSize="xl" fontWeight="700" color={tone ?? "fg.heading"} sx={{ fontVariantNumeric: "tabular-nums" }}>{value}</Text>
  </Box>
);

/**
 * Production Reconciliation (owner 2026-12-20, plan.txt step 31): the Work Order's whole balance, each row opening the
 * document behind it. A. material issued = used + returned + still at the job; B. each step's take = good + waste (its
 * QC split beside); C. pieces: received, final QC's four buckets, dispatched, still here; D. job workers: sent = back +
 * confirmed loss + still out. What does not balance is listed on top
 */
export default function ReconciliationTab({ jobId }) {
  const [rec, setRec] = useState(null);
  const [problem, setProblem] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`/production-jobs/${jobId}/reconciliation`).then((res) => live && setRec(res.data)).catch((e) => live && setProblem(e));
    return () => { live = false; };
  }, [jobId]);
  if (problem) return <LoadProblem what="the reconciliation" error={problem} />;
  if (!rec) return <Text fontSize="sm" color="fg.subtle" p={4}>Reading the job's balance…</Text>;
  const p = rec.pieces;
  return (
    <Box data-testid="job-reconciliation">
      <Box px={{ base: 3, md: 5 }} pt={4}>
        <ErpHeadline color={rec.balanced ? "green" : "orange"} testId="rec-headline">
          {rec.balanced ? "Balanced: every quantity is accounted for." : `Not balanced yet: ${rec.open.join("; ")}.`}
        </ErpHeadline>
      </Box>
      <ErpSection title="Pieces">
        <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={3} data-testid="rec-pieces">
          <Figure label="Planned" value={n(p.planned)} />
          <Figure label="Received" value={n(p.received)} />
          <Figure label="QC accepted" value={n(p.accepted)} tone="green.600" />
          <Figure label="Dispatched" value={n(p.dispatched)} />
          <Figure label="Waiting for final QC" value={n(p.waitingQc)} tone={p.waitingQc ? "orange.500" : undefined} />
          <Figure label="Rejected / rework" value={`${n(p.rejected)} / ${n(p.rework)}`} tone={p.rejected + p.rework ? "red.600" : undefined} />
          <Figure label="On hold" value={n(p.onHold)} tone={p.onHold ? "orange.500" : undefined} />
          <Figure label="In finished goods now" value={n(p.inStock)} />
        </Grid>
        {p.checks?.length > 0 && (
          <Text mt={3} fontSize="sm" color="fg.muted">Final QC: {p.checks.map((c, i) => <span key={idOf(c)}>{i ? ", " : ""}<DocLink to={`/admin/manufacturing/quality/${idOf(c)}`}>{c.number}</DocLink></span>)}</Text>
        )}
      </ErpSection>
      <ErpSection title="Steps">
        <ErpGrid testId="rec-steps" rows={rec.steps} rowKey={(s) => idOf(s) ?? s.opcId} columns={[
          { key: "number", label: "Step", render: (s) => <><DocLink to={`/admin/manufacturing/operation-cards/${s.opcId}`}>{s.number}</DocLink><Text fontSize="xs" color="fg.subtle">{s.label}{s.outside ? " · outward" : ""}</Text></> },
          { key: "taken", label: "Took", isNumeric: true, render: (s) => `${n(s.taken)} ${String(s.unitIn ?? "").toLowerCase()}` },
          { key: "good", label: "Good", isNumeric: true, render: (s) => n(s.good) },
          { key: "waste", label: "Waste", isNumeric: true, render: (s) => n(s.waste) },
          { key: "qc", label: "QC accepted / rejected / rework / hold", render: (s) => (s.qc ? `${n(s.qc.accepted)} / ${n(s.qc.rejected)} / ${n(s.qc.rework)} / ${n(s.qc.onHold)}` : "-") },
          { key: "sentOn", label: "Sent on", isNumeric: true, render: (s) => (s.sentOn ? n(s.sentOn) : "-") },
          { key: "balance", label: "Balance", render: (s) => (s.unexplained ? <IndicatorPill label={`${n(s.unexplained)} not explained`} color="red" />
            : s.inProcess ? <IndicatorPill label={`${n(s.inProcess)} in process`} color="blue" /> : <IndicatorPill label="Balanced" color="green" />) },
        ]} />
      </ErpSection>
      <ErpSection title="Material" hidden={!rec.material.length}>
        <ErpGrid testId="rec-material" rows={rec.material} rowKey={(m) => m.itemId} columns={[
          { key: "itemName", label: "Item", render: (m) => <><Text fontSize="sm">{m.itemName}</Text><Text fontSize="xs" color="fg.subtle">{m.itemCode}</Text></> },
          { key: "issued", label: "Issued", isNumeric: true, render: (m) => `${n(m.issued)} ${m.uom ?? ""}` },
          { key: "used", label: "Used", isNumeric: true, render: (m) => n(m.used) },
          { key: "returned", label: "Returned", isNumeric: true, render: (m) => n(m.returned) },
          { key: "atJob", label: "Still at the job", isNumeric: true, render: (m) => n(m.atJob) },
          { key: "balanced", label: "Balance", render: (m) => <IndicatorPill label={m.balanced ? "Balanced" : "Open"} color={m.balanced ? "green" : "orange"} /> },
        ]} />
      </ErpSection>
      <ErpSection title="Job workers" hidden={!rec.jobWork.length}>
        <ErpGrid testId="rec-job-work" rows={rec.jobWork} rowKey={(w) => idOf(w)} columns={[
          { key: "number", label: "Challan", render: (w) => <><DocLink to={`/admin/manufacturing/job-work/${idOf(w)}`}>{w.number}</DocLink><Text fontSize="xs" color="fg.subtle">{`${w.supplier ?? ""} · ${w.opcNumber}`}</Text></> },
          { key: "sent", label: "Sent", isNumeric: true, render: (w) => n(w.sent) },
          { key: "received", label: "Back", isNumeric: true, render: (w) => n(w.received) },
          { key: "qc", label: "Accepted / rejected", render: (w) => `${n(w.accepted)} / ${n(w.rejected)}` },
          { key: "lost", label: "Confirmed loss", isNumeric: true, render: (w) => n(w.lost) },
          { key: "outstanding", label: "Still out", render: (w) => (w.outstanding ? <IndicatorPill label={n(w.outstanding)} color="orange" /> : <IndicatorPill label="Settled" color="green" />) },
        ]} />
      </ErpSection>
    </Box>
  );
}
