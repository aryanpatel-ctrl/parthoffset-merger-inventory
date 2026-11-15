import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ProgressBar, ReasonDialog } from "../../../shared/doc";
import DocTabs from "../../../shared/doc/DocTabs";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, ErpTimeline, IndicatorPill } from "../../../shared/erp";
import EntryDialog from "../components/EntryDialog";

const minutesOf = (r) => (r.makeReadyMinutes || r.runningMinutes ? formatNumber((r.makeReadyMinutes ?? 0) + (r.runningMinutes ?? 0)) : "");

/**
 * An Operation Card (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card form): one step of a job in
 * production. The page head: its number, status, Status ▾ (Reverse the latest entry), the primary New entry. On the left
 * its job and the step before it. The dashboard: what it may take now, its progress (good, waste, what is left). Tabs:
 * Details (the step as planned), Entries (its time rows: who, when, minutes, good, waste, final), Activity
 */
export default function OperationCardDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: card, error: failed, reload } = useFlowDoc(`/operation-cards/${id}`);
  const { busy, act } = useDocAction();
  const [entering, setEntering] = useState(false);
  const [reversing, setReversing] = useState(false);

  if (failed) return <DocNotFound name="Operation Card" backTo="/admin/manufacturing/operation-cards" backLabel="Back to Operation Cards" error={failed} onRetry={reload} />;
  if (!card) return <DocLoading name="Operation Card" />;

  const mayEnter = hasPermission("jobcardgenerate_update");
  const t = card.totals;
  const live = card.rows.filter((r) => !r.reversed);
  const jobId = card.job._id ?? card.job.id;
  const jobRunning = card.job.status === "in_process";
  const save = async (entry) => {
    if (await act(() => apiClient.post(`/operation-cards/${id}/entries`, entry), `${card.number}: entry saved`, "Entry not saved")) setEntering(false);
  };
  const reverse = async (reason) => {
    setReversing(false);
    await act(() => apiClient.post(`/operation-cards/${id}/reverse`, { reason }), `${card.number}: its latest entry is reversed`, "Not reversed");
  };
  const primary = mayEnter && jobRunning && card.status !== "completed" && card.status !== "cancelled" ? { label: "New entry", onClick: () => setEntering(true) } : undefined;
  const headline = card.status === "cancelled" ? { color: "red", text: "Cancelled: its job went back to open." }
    : card.status === "completed" ? { color: "green", text: `Completed: ${formatNumber(t.good)} good, ${formatNumber(t.waste + t.notAccounted)} waste. It takes no more.` }
      : card.job.status === "not_started" ? { color: "orange", text: `Its job ${card.job.number} is not started: send its material first (Start, on the job's page).` }
        : card.job.status === "stopped" ? { color: "red", text: `Its job ${card.job.number} is stopped: open it again first.` }
          : { color: t.available > 0 ? "blue" : "yellow", text: t.available > 0 ? `It may take ${formatNumber(t.available)} ${card.unitIn} now: ${card.source.label} gave ${formatNumber(card.source.given)}.` : `Nothing to take yet: ${card.source.label} has given ${formatNumber(card.source.given)}, all taken.` };

  const details = (
    <Box>
      <ErpSection title="Operation">
        <ErpFields columns={[
          [
            { label: "Operation", value: card.label },
            { label: "Job", value: card.job.number },
            { label: "Product (SOB)", value: card.sobNumber },
            { label: "Workstation", value: card.machineName || (card.outside ? "Outside" : "") },
          ],
          [
            { label: `For quantity (${card.unitIn})`, value: formatNumber(card.plannedIn) },
            { label: "Waste allowed", value: formatNumber(card.allowance) },
            { label: `Gives (${card.unitOut})`, value: formatNumber(card.plannedOut) },
            { label: "Planned minutes", value: card.setupMinutes || card.runMinutes ? formatNumber(Math.round((card.setupMinutes ?? 0) + (card.runMinutes ?? 0))) : "" },
          ],
        ]} />
      </ErpSection>
      <ErpSection title="Its source">
        <ErpFields columns={[
          [{ label: "Takes from", value: card.source.label }, { label: "It gave", value: formatNumber(card.source.given) }],
          [{ label: "Taken so far", value: formatNumber(t.taken) }, { label: "May take now", value: formatNumber(t.available), testId: "opc-available" }],
        ]} />
      </ErpSection>
    </Box>
  );

  const entries = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-entries">
      <ErpGrid rows={card.rows} rowKey={(r) => r.rowNo} rowTestId={(r) => `entry-${r.rowNo}`} empty="No entry yet: New entry types what the step did in a shift." columns={[
        { key: "date", label: "Date", render: (r) => <Text as="span" textDecoration={r.reversed ? "line-through" : undefined}>{formatDate(r.entryDate)}</Text> },
        { key: "shift", label: "Shift", render: (r) => r.shiftName || "" },
        { key: "machine", label: "Workstation", render: (r) => r.machineName || "" },
        { key: "operator", label: "Operator", render: (r) => r.operatorName || "" },
        { key: "minutes", label: "Minutes", isNumeric: true, render: minutesOf },
        { key: "good", label: "Good", isNumeric: true, render: (r) => formatNumber(r.good) },
        { key: "waste", label: "Waste", isNumeric: true, render: (r) => formatNumber(r.waste + r.notAccounted) },
        { key: "final", label: "Final", render: (r) => (r.final ? "Yes" : "") },
        { key: "by", label: "By", render: (r) => (r.reversed ? <Text as="span" color="indicator.red.fg">{`Reversed: ${r.reversed.reason}`}</Text> : r.by || "") },
      ]} />
      {live.some((r) => r.waste_lines.length || r.materials.length) && (
        <Box mt={4} fontSize="sm" color="fg.muted">
          {live.filter((r) => r.waste_lines.length || r.materials.length).map((r) => (
            <Text key={r.rowNo}>{`Entry ${r.rowNo}: ${[...r.waste_lines.map((w) => `${formatNumber(w.quantity)} ${w.reason} (${w.phase === "make_ready" ? "make-ready" : "running"})`), ...r.materials.map((m) => `${formatNumber(m.quantity)} ${m.uom} ${m.itemName} used`)].join(", ")}`}</Text>
          ))}
        </Box>
      )}
    </Box>
  );

  // Its downtime (F9): the machine stopped while it ran
  const stops = card.downtime ?? [];
  const downtime = (
    <Box px={{ base: 3, md: 5 }} py={4} data-testid="opc-downtime">
      <ErpGrid rows={stops} rowKey={(d) => d._id ?? d.id} onRowClick={(d) => navigate(`/admin/manufacturing/downtime/${d._id ?? d.id}`)} empty="No downtime entered against it." columns={[
        { key: "number", label: "Downtime Entry", render: (d) => <Text as="span" fontWeight="medium">{d.number}</Text> },
        { key: "machine", label: "Workstation", render: (d) => d.machineName },
        { key: "reason", label: "Stop reason", render: (d) => d.reason },
        { key: "from", label: "From", render: (d) => d.from.replace("T", " ") },
        { key: "to", label: "To", render: (d) => (d.to ? d.to.replace("T", " ") : "still down") },
        { key: "minutes", label: "Minutes", isNumeric: true, render: (d) => formatNumber(d.minutes) },
      ]} />
    </Box>
  );

  const activity = (
    <Box px={{ base: 3, md: 5 }} py={4}>
      <ErpTimeline testId="opc-activity" when={(at) => timeAgo(at)} items={[...card.rows].reverse().flatMap((r) => [
        ...(r.reversed ? [{ key: `rev-${r.rowNo}`, by: "", text: `reversed entry ${r.rowNo}`, at: r.reversed.at, detail: r.reversed.reason }] : []),
        { key: `row-${r.rowNo}`, by: r.by, text: `entered ${formatNumber(r.good)} good${r.waste + r.notAccounted ? `, ${formatNumber(r.waste + r.notAccounted)} waste` : ""}${r.final ? " (final)" : ""}`, at: r.at, detail: r.note || undefined },
      ])} />
    </Box>
  );

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${card.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={card.number}
        indicator={<span data-testid="opc-status"><IndicatorPill type="operationCard" doc={card} /></span>}
        subtitle={[card.label, card.job.number, card.machineName].filter(Boolean).join(" · ")}
        primary={primary}
        menus={[
          { label: "Status", items: [{ label: "Reverse the latest entry…", danger: true, hidden: !mayEnter || live.length === 0 || card.status === "cancelled", onClick: () => setReversing(true) }] },
          { label: "Create", items: [{ label: "Downtime Entry", hidden: !mayEnter || card.status === "cancelled", onClick: () => navigate(`/admin/manufacturing/downtime/new?opcId=${id}`) }] },
        ]}
        more={[{ label: "Open the job", onClick: () => navigate(`/admin/manufacturing/jobs/${jobId}`) }, { label: "Reload", onClick: reload }]}
        busy={busy}
      />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="opc-sidebar" groups={[
          { label: "Job", items: [{ label: `${card.job.number}`, to: `/admin/manufacturing/jobs/${jobId}` }] },
          { label: "Takes from", items: [card.source._id || card.source.id ? { label: card.source.label, to: `/admin/manufacturing/operation-cards/${card.source._id ?? card.source.id}` } : { label: card.source.label }] },
        ]} meta={[{ key: "entries", text: `${live.length} ${live.length === 1 ? "entry" : "entries"}` }]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="opc-dashboard">
            <Box mb={4}><ErpHeadline color={headline.color} testId="opc-headline">{headline.text}</ErpHeadline></Box>
            <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={6}>
              <ProgressBar label={`What it takes (${card.unitIn})`} unit={card.unitIn} total={t.taken + t.available} testId="opc-progress" parts={[
                { key: "good", label: "good", value: t.good, color: "green" },
                { key: "waste", label: "waste", value: t.waste + t.notAccounted, color: "red" },
              ]} />
              <ProgressBar label="Waste against its allowance" total={card.allowance} testId="opc-waste" parts={[
                { key: "waste", label: "waste", value: t.waste + t.notAccounted, color: t.overWaste ? "red" : "yellow" },
              ]} />
            </Grid>
          </ErpCard>
          <ErpCard>
            <DocTabs stickyTop="64px" tabs={[
              { key: "details", label: "Details", content: details },
              { key: "entries", label: `Entries${live.length ? ` (${live.length})` : ""}`, content: entries },
              { key: "downtime", label: `Downtime${stops.length ? ` (${stops.length})` : ""}`, content: downtime },
              { key: "activity", label: "Activity", content: activity },
            ]} />
          </ErpCard>
        </Box>
      </Flex>
      <EntryDialog isOpen={entering} onClose={() => setEntering(false)} card={card} onSave={save} busy={busy} />
      <ReasonDialog isOpen={reversing} title="Reverse the latest entry?" prompt="Its good and waste come off the step, and any floor stock it used goes back. Refused once the next step took what it gave."
        placeholder="Why (e.g. wrong count typed)" confirmLabel="Reverse" colorScheme="red" closeLabel="Not now" onConfirm={reverse} onClose={() => setReversing(false)} />
    </Box>
  );
}
