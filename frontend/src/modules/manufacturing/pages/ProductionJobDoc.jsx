import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { DocPage, FactsRow, FieldSection, ProgressBar, ReasonDialog, StatusIndicator } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ChangeHistory, FlowPath, metaOf, useDocTrail } from "../../order/components/DocTrail";
import JobMaterials from "../../process_approval/components/JobMaterials";

const STATE = { ok: ["✓", "indicator.green.fg"], warn: ["!", "indicator.orange.fg"], block: ["✕", "indicator.red.fg"] };
const ASKS = {
  submit: { title: "Submit it as it stands?", placeholder: "Why it goes as it stands (e.g. the die comes before printing ends)", confirm: "Submit to production", color: "blue" },
  withdraw: { title: "Take it back to open?", placeholder: "Why (e.g. press 1 is down this week)", confirm: "Back to open", color: "red", prompt: "Its Operation Cards are cancelled; it can be corrected and submitted again. Refused once material has gone to it." },
  stop: { title: "Stop this job?", placeholder: "Why (e.g. client payment pending)", confirm: "Stop", color: "red", prompt: "No material goes to it and none of its steps is entered until it is opened again." },
};

/** The check, each line with its state: what stops Submit, what only warns */
function CheckList({ items, testId }) {
  return (
    <Box data-testid={testId}>
      {items.map((i) => (
        <Flex key={i.key} gap={3} py={1} align="baseline" data-state={i.state} data-testid={`check-${i.key}`}>
          <Text as="span" w="1.25rem" textAlign="center" fontWeight="semibold" color={STATE[i.state][1]} aria-label={i.state}>{STATE[i.state][0]}</Text>
          <Text as="span" fontSize="sm" fontWeight="medium" minW="12rem">{i.label}</Text>
          <Text as="span" fontSize="sm" color="fg.muted">{i.detail}</Text>
        </Flex>
      ))}
    </Box>
  );
}

/**
 * A Job Card in production (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order form): open, its check
 * and its one action, Submit to production; submitted, its Operation Cards (one per step), Stop, Back to open; stopped,
 * Re-open. Its material, its place in the order flow and its history on their tabs
 */
export default function ProductionJobDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: job, error: failed, reload } = useFlowDoc(`/production-jobs/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [asking, setAsking] = useState(null);

  if (failed) return <DocNotFound name="Job" backTo="/admin/manufacturing/jobs" backLabel="Back to Production Jobs" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="job" />;

  const mayChange = hasPermission("jobcardgenerate_update");
  const { status } = job;
  const check = job.check;
  const blocked = !!check && check.blocks.length > 0;
  const warns = !!check && check.warnings.length > 0;
  const post = (path, body, done, words) => act(() => apiClient.post(`/production-jobs/${id}/${path}`, body ?? {}), done, words);
  const submit = (reason) => post("submit", reason ? { reason } : {}, `${job.number} submitted to production`, "Not submitted");
  const answer = async (reason) => {
    const kind = asking;
    setAsking(null);
    if (kind === "submit") await submit(reason);
    else if (kind === "withdraw") await post("withdraw", { reason }, `${job.number} is open again`, "Not taken back");
    else if (kind === "stop") await post("stop", { reason }, `${job.number} stopped`, "Not stopped");
  };

  // Start (ERPNext: the Work Order's Start): the store's Material Issue of the job's MR, into its work in process
  const mayIssue = hasPermission("materialIssue_create") && !!job.mainMrId && ["not_started", "in_process"].includes(status);
  const start = () => navigate(`/admin/inventory/material-issue/new?mrId=${job.mainMrId}`);
  const primary = mayChange && status === "open" && !blocked ? { label: "Submit to production", onClick: () => (warns ? setAsking("submit") : submit()), isLoading: busy }
    : mayChange && status === "stopped" ? { label: "Re-open", onClick: () => post("reopen", {}, `${job.number} opened again`, "Not opened"), isLoading: busy }
      : mayIssue ? { label: status === "not_started" ? "Start" : "Send more material", onClick: start }
        : undefined;
  const transitions = mayChange ? [
    { label: "Stop…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("stop") },
    { label: "Back to open…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("withdraw") },
  ] : [];
  const notice = status === "open"
    ? (blocked ? { color: "orange", text: `Not ready to submit: ${check.blocks.join(". ")}` } : { color: "blue", text: warns ? `Ready to submit, with a warning: ${check.warnings.join(". ")}` : "Ready to submit to production." })
    : status === "stopped" ? { color: "red", text: `Stopped${job.stopped?.reason ? `: ${job.stopped.reason}` : ""}. Re-open it to go on.` }
      : status === "not_started" ? { color: "blue", text: "Submitted to production: Start sends its material from the store into its work in process." }
        : status === "in_process" ? { color: "yellow", text: "In process: its material is in its work in process. Its steps are entered on its Operation Cards (coming with F4)." } : null;

  const byStatus = job.steps?.byStatus ?? {};
  const facts = [
    { label: "Pieces", value: formatNumber(job.pieces) },
    { label: "Good sheets", value: formatNumber(job.sheets) },
    { label: "Sheets from store", value: `${formatNumber(job.paperSheets)} (cut ${job.paperCut})` },
    { label: "Press", value: job.press || "—" },
  ];
  const details = (
    <Box data-testid="production-job">
      <FactsRow facts={facts} testId="job-facts" />
      <FieldSection label="Production">
        <Box maxW="40rem" display="grid" gap={4}>
          <ProgressBar label="Pieces" unit="Pcs" total={job.pieces} testId="job-progress" parts={[
            { key: "received", label: "received", value: 0, color: "green" },
            { key: "process", label: "in process", value: 0, color: "yellow" },
            { key: "lost", label: "lost", value: 0, color: "red" },
          ]} />
          {job.steps.total > 0 && (
            <ProgressBar label="Operation Cards" total={job.steps.total} testId="steps-progress" parts={[
              { key: "completed", label: "completed", value: byStatus.completed ?? 0, color: "green" },
              { key: "running", label: "running", value: byStatus.work_in_progress ?? 0, color: "yellow" },
            ]} />
          )}
        </Box>
      </FieldSection>
      <FieldSection label="In its work in process" hidden={!job.wip?.length}>
        <Table size="sm" data-testid="job-wip">
          <Thead><Tr>{["Material", "Batch", "Quantity"].map((h) => <Th key={h} isNumeric={h === "Quantity"}>{h}</Th>)}</Tr></Thead>
          <Tbody>{(job.wip ?? []).map((w, i) => (
            <Tr key={`${w.itemName}-${w.batch}-${i}`}><Td>{w.itemName}</Td><Td>{w.batch || "—"}</Td><Td isNumeric>{`${formatNumber(w.quantity)} ${w.uom}`}</Td></Tr>
          ))}</Tbody>
        </Table>
      </FieldSection>
      <FieldSection label={status === "open" ? "Ready to submit?" : "Check at submit"}>
        {status === "open" ? <CheckList items={check.items} testId="submit-check" /> : job.submitted && (
          <>
            <Text fontSize="sm" color="fg.subtle" mb={2}>{`Submitted ${formatDate(job.submitted.at)}${job.submitted.by ? ` by ${job.submitted.by}` : ""}${job.submitted.warningReason ? `. Warning accepted: ${job.submitted.warningReason}` : ""}`}</Text>
            <CheckList items={job.submitted.checks} testId="submitted-check" />
          </>
        )}
      </FieldSection>
      <FieldSection label="What it makes">
        <Table size="sm" data-testid="job-products">
          <Thead><Tr>{["SOB", "Order", "Product", "UPS", "Pieces"].map((h) => <Th key={h} isNumeric={["UPS", "Pieces"].includes(h)}>{h}</Th>)}</Tr></Thead>
          <Tbody>{job.products.map((p, i) => (
            <Tr key={`${p.sobNumber}-${i}`}><Td>{p.sobNumber}</Td><Td>{p.orderNumber}</Td><Td>{p.productName}</Td><Td isNumeric>{p.ups}</Td><Td isNumeric>{formatNumber(p.pieces)}</Td></Tr>
          ))}</Tbody>
        </Table>
      </FieldSection>
    </Box>
  );
  const operations = (
    <Box px={{ base: 2, md: 4 }} py={3} data-testid="operation-cards">
      {job.operations.length === 0 ? <Text fontSize="sm" color="fg.subtle">Its Operation Cards are made when it is submitted to production, one for each step of its routing.</Text> : (
        <Table size="sm">
          <Thead><Tr>{["#", "Operation Card", "Step", "Machine", "In", "Waste allowed", "Out", "Minutes", "Status"].map((h) => <Th key={h} isNumeric={["In", "Waste allowed", "Out", "Minutes"].includes(h)}>{h}</Th>)}</Tr></Thead>
          <Tbody>{job.operations.map((o) => (
            <Tr key={o._id ?? o.id} data-testid={`opc-${o.seq}`}>
              <Td>{o.seq}</Td>
              <Td>{o.number}</Td>
              <Td>{[o.label, o.side, o.sobNumber].filter(Boolean).join(" · ")}</Td>
              <Td>{o.machineName || (o.outside ? "Outside" : "—")}</Td>
              <Td isNumeric>{`${formatNumber(o.plannedIn)} ${o.unitIn}`}</Td>
              <Td isNumeric>{formatNumber(o.allowance)}</Td>
              <Td isNumeric>{`${formatNumber(o.plannedOut)} ${o.unitOut}`}</Td>
              <Td isNumeric>{o.setupMinutes || o.runMinutes ? formatNumber(Math.round((o.setupMinutes ?? 0) + (o.runMinutes ?? 0))) : ""}</Td>
              <Td><StatusIndicator docType="operationCard" doc={o} /></Td>
            </Tr>
          ))}</Tbody>
        </Table>
      )}
    </Box>
  );

  const ask = asking ? ASKS[asking] : null;
  return (
    <>
      <Helmet><title>{`${job.number} | Parthoffset`}</title></Helmet>
      <DocPage
        title={job.number}
        subtitle={[job.customers.join(", "), [...new Set(job.products.map((p) => p.productName))].join(", ")].filter(Boolean).join(" · ")}
        indicator={<span data-testid="job-status"><StatusIndicator size="md" docType="job" doc={job} /></span>}
        primaryAction={primary}
        extraActions={[{ label: "Open Job Card", onClick: () => navigate(`/admin/job-card-generate/view/${id}`) }]}
        actionsMenu={transitions}
        busy={busy}
        notice={notice}
        stepBar={<FlowPath trail={trail} current="JC" />}
        tabs={[
          { key: "details", label: "Job", content: details },
          { key: "operations", label: `Operation Cards${job.operations.length ? ` (${job.operations.length})` : ""}`, content: operations },
          { key: "material", label: "Material", content: <Box px={{ base: 2, md: 4 }} py={3}><JobMaterials jobCardId={id} /></Box> },
          { key: "history", label: "History", content: <ChangeHistory trail={trail} /> },
        ]}
        meta={metaOf(trail, { by: null, at: null })}
      />
      <ReasonDialog
        isOpen={!!ask} title={ask?.title ?? ""} prompt={asking === "submit" ? check?.warnings.join(". ") : ask?.prompt} colorScheme={ask?.color}
        placeholder={ask?.placeholder} confirmLabel={ask?.confirm} closeLabel="Not now" onConfirm={answer} onClose={() => setAsking(null)}
      />
    </>
  );
}
