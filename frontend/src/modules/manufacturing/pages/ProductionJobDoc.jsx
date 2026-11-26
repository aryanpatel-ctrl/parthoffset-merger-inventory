import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, IndicatorPill } from "../../../shared/erp";
import { metaOf, useDocTrail } from "../../order/components/DocTrail";
import CloseJobDialog, { ClosureFigures } from "../components/CloseJobDialog";
import FieldsDialog from "../components/FieldsDialog";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";

const STATE = { block: ["✕", "indicator.red.fg", 0], warn: ["!", "indicator.orange.fg", 1], ok: ["✓", "indicator.green.fg", 2] };
const ASKS = {
  submit: { title: "Send it as it stands?", placeholder: "Why it goes as it stands (e.g. the die comes before printing ends)", confirm: "Send for material issue", color: "blue" },
  withdraw: { title: "Take it back to open?", placeholder: "Why (e.g. press 1 is down this week)", confirm: "Back to open", color: "red", prompt: "Its Operation Cards are cancelled; it can be corrected and submitted again. Refused while material is out with it." },
  stop: { title: "Stop this job?", placeholder: "Why (e.g. client payment pending)", confirm: "Stop", color: "red", prompt: "No material goes to it and none of its steps is entered until it is opened again. What its MRs hold in the store is freed meanwhile, and held again when it is opened." },
  reopenClosed: { title: "Re-open this closed job?", placeholder: "Why (e.g. the client wants 2,000 more)", confirm: "Re-open", color: "blue", prompt: "Its MRs hold their stock again and its cancelled Operation Cards are open again. A job closed short comes back stopped: Re-open it from there." },
  leftovers: { title: "Return its leftovers?", placeholder: "Why (e.g. job closed short, 40 sheets not needed)", confirm: "Return", color: "blue", prompt: "Everything still in its work in process goes back to the store on the issue slip it came on. While the job goes on its MR asks for it again; a completed or closed job's asks for nothing more." },
};
/** The statuses a job closes from (ERPNext: Close) */
// Close ends a job short (ERPNext: Close); a completed job is done and needs none
const CLOSABLE = ["not_started", "in_process", "stopped"];

/** The check, what stops it first, then what warns, then what passed; each line with its state */
function CheckList({ items, testId }) {
  const sorted = [...items].sort((a, b) => STATE[a.state][2] - STATE[b.state][2]);
  return (
    <Box data-testid={testId}>
      {sorted.map((i) => (
        <Grid key={i.key} templateColumns={{ base: "20px 1fr", md: "20px 14rem 1fr" }} columnGap={3} py={1.5} borderBottom="1px solid" borderColor="border.default" _last={{ borderBottom: "none" }}
          data-state={i.state} data-testid={`check-${i.key}`} alignItems="baseline">
          <Text as="span" fontWeight="semibold" color={STATE[i.state][1]} aria-label={i.state}>{STATE[i.state][0]}</Text>
          <Text as="span" fontSize="sm" fontWeight="medium" color="fg.heading">{i.label}</Text>
          <Text as="span" fontSize="sm" color="fg.muted" gridColumn={{ base: "2", md: "auto" }}>{i.detail}</Text>
        </Grid>
      ))}
    </Box>
  );
}

/**
 * A Job Card in production (backend/docs/manufacturing-erp-flow.md F2/F3; ERPNext: the Work Order form, owner 2026-11-13:
 * the global ERP's screens). The page head: the job, its status pill, Status ▾ (Stop, Back to open), Create ▾ (Material
 * Issue) and the one primary action (Submit to production, Start, Re-open). On the left its connections and where it came
 * from. The form: its dashboard (its stage bar, what stands, its progress), then the tabs in the order of the work (owner
 * 2026-11-17): Overview (the job, what it makes, its check), Material (required items, its work in process, its MRs and
 * issues), Operation Cards, Output & Quality (its receipts and checks), Cost and Activity
 */
export default function ProductionJobDoc() {
  const { id } = useParams();
  // View reads only; Edit shows the next-step button on top (owner 2026-11-17: as the Job Sheet list's View and Edit)
  const editing = useLocation().pathname.includes("/manufacturing/jobs/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const { doc: job, error: failed, reload } = useFlowDoc(`/production-jobs/${id}`);
  const { trail } = useDocTrail(id);
  const { busy, act } = useDocAction();
  const [asking, setAsking] = useState(null);
  const [closing, setClosing] = useState(false);
  const [returnTo, setReturnTo] = useState("stock");
  const [reprinting, setReprinting] = useState(null);
  const [stopping, setStopping] = useState(null);
  // The step whose story is shown (none: where it stands now)
  const [viewedStep, setViewedStep] = useState(null);
  // A step reached or undone (sent, back to open): its story shows where it stands now
  useEffect(() => { setViewedStep(null); }, [job?.status]);

  if (failed) return <DocNotFound name="Job" backTo="/admin/manufacturing/jobs" backLabel="Back to Work Orders" error={failed} onRetry={reload} />;
  if (!job) return <DocLoading name="job" />;

  // Nothing is left to change on a completed or closed job (its Re-open is a rare step, in Edit's Status ▾)
  // Closing and re-opening a closed job have their own right (owner 2026-11-22)
  const mayCloseJobs = hasPermission("productionJob_close");
  const mayEdit = (hasPermission("jobcardgenerate_update") || mayCloseJobs) && (!["completed", "closed"].includes(job.status) || (job.status === "closed" && !!job.reopenClosedAllowed && mayCloseJobs));
  const mayChange = editing && hasPermission("jobcardgenerate_update");
  const { status } = job;
  const check = job.check;
  const blocked = !!check && check.blocks.length > 0;
  const warns = !!check && check.warnings.length > 0;
  const post = (path, body, done, words, opts) => act(() => apiClient.post(`/production-jobs/${id}/${path}`, body ?? {}), done, words, opts);
  const submit = (reason) => post("submit", reason ? { reason } : {}, `${job.number} sent: its draft Material Issue waits on Issue Material`, "Not sent");
  const answer = async (reason) => {
    const kind = asking;
    if (kind === "submit") await post("submit", { reason }, `${job.number} sent: its draft Material Issue waits on Issue Material`, "Not sent", { rethrow: true });
    else if (kind === "withdraw") await post("withdraw", { reason }, `${job.number} is open again`, "Not taken back", { rethrow: true });
    else if (kind === "stop") await post("stop", { reason }, `${job.number} stopped`, "Not stopped", { rethrow: true });
    else if (kind === "reopenClosed") await post("reopen-closed", { reason }, `${job.number} re-opened`, "Not re-opened", { rethrow: true });
    else if (kind === "leftovers") await post("return-leftovers", { reason, returnTo }, "Leftovers returned", "Not returned", { rethrow: true });
    setAsking(null);
  };
  // F11: a reprint (its reasons read when asked), a product stopped or resumed
  const openReprint = async () => {
    const form = await act(() => apiClient.get(`/production-jobs/${id}/reprint-form`));
    if (form) setReprinting(form.data ?? { reasons: [] });
  };
  const reprint = async (v) => {
    if (await post("reprint", { sheets: Number(v.sheets), reasonId: v.reasonId, note: v.note || null }, "Reprint asked: its MR waits for the store's review", "Not asked")) setReprinting(null);
  };
  const stopOrResume = async (reason) => {
    const p = stopping;
    await post(`products/${p.sobId?._id ?? p.sobId}/${p.stopped ? "resume" : "stop"}`, { reason }, p.stopped ? `${p.productName} resumed` : `${p.productName} stopped`, p.stopped ? "Not resumed" : "Not stopped", { rethrow: true });
    setStopping(null);
  };
  const close = async (reason) => {
    // CloseJobDialog stays open on a refusal (shown as a toast); closed once done
    if (await post("close", { reason }, `${job.number} closed`, "Not closed")) setClosing(false);
  };
  const hasLeftovers = (job.wip ?? []).length > 0;
  // Return Components (ERPNext): while it is in process, and after it is completed or closed; never while stopped
  const mayReturn = mayChange && hasLeftovers && ["in_process", "completed", "closed"].includes(status);
  const mayReopenClosed = editing && mayCloseJobs && status === "closed" && !!job.reopenClosedAllowed;
  const mayClose = editing && mayCloseJobs && CLOSABLE.includes(status);

  // On an open job its next step is always there (owner 2026-11-17); not ready, it says what is missing and shows the check
  const notReady = () => { setViewedStep(1); showError("Not ready to send", check.blocks.join(". ")); };
  const primary = mayChange && status === "open" ? { label: "Send for material issue", onClick: () => (blocked ? notReady() : warns ? setAsking("submit") : submit()), isLoading: busy }
    : mayChange && status === "stopped" ? { label: "Re-open", onClick: () => post("reopen", {}, `${job.number} opened again`, "Not opened"), isLoading: busy }
      : undefined;
  const statusMenu = mayChange ? [
    { label: "Stop…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("stop") },
    { label: "Back to open…", danger: true, hidden: !["not_started", "in_process"].includes(status), onClick: () => setAsking("withdraw") },
    { label: "Reprint…", hidden: status !== "in_process", onClick: openReprint },
    { label: "Plan on machines", hidden: !["not_started", "in_process"].includes(status), onClick: () => post("plan", {}, "Its steps are booked on their machines", "Not booked") },
    { label: "Close…", danger: true, hidden: !mayClose, onClick: () => setClosing(true) },
    // Material sent back while it still runs (rare); a finished job's leftovers go back from 5 Close-out
    { label: "Return material to the store…", hidden: !(mayReturn && status === "in_process"), onClick: () => setAsking("leftovers") },
    { label: "Re-open…", hidden: !mayReopenClosed, onClick: () => setAsking("reopenClosed") },
  ] : [];
  const conn = job.connections ?? { mrs: [], issues: [], operationCards: 0 };
  const idOf = (x) => x._id ?? x.id;
  const productNames = [...new Set(job.products.map((p) => p.productName))].join(", ");
  // A cancelled Job Card never went to the floor: it stands at its first step, drawn cancelled
  const cancelled = status === "cancelled";
  const sent = status !== "open" && !cancelled;
  const made = metaOf(trail, { by: null, at: null }).find((m) => m.key === "created") ?? metaOf(trail, { by: null, at: null })[0];

  // Its three steps (owner 2026-11-17): Open, Ready (its check passes), Sent for material issue (the last; a draft
  // Material Issue then waits on 2 Issue Material). What happens after is on the stage pages, not here
  const current = sent ? 3 : blocked || cancelled ? 1 : 2;
  const steps = [
    cancelled ? { step: 1, label: "Cancelled", status: "rejected" } : { step: 1, label: "Open", status: "open" },
    { step: 2, label: "Ready", status: "ready" },
    { step: 3, label: "Sent for material issue", status: "sent" },
  ];
  const viewed = viewedStep ?? current;
  const issues = (conn.issues ?? []).filter((i) => i.status !== "cancelled");
  const stepInfo = {
    1: (
      <Box data-testid="step-info-open">
        <Text fontSize="sm" color="fg.muted">{made?.text ? `${made.text}${made.at ? ` · ${formatDate(made.at)}` : ""}` : "Made from its Job Card."}</Text>
        <Text fontSize="sm" color={blocked ? "indicator.orange.fg" : "fg.muted"} mt={1} mb={blocked ? 2 : 0}>{blocked ? "Not ready yet: what is missing is marked ✕ below." : "Its check passes."}</Text>
        {blocked && check?.items && <CheckList items={check.items} testId="submit-check" />}
      </Box>
    ),
    2: (
      <Box data-testid="step-info-ready">
        {!sent && check?.items && <CheckList items={check.items} testId="submit-check" />}
        {sent && (
          <>
            {job.submitted?.warningReason && <Text fontSize="sm" color="fg.muted" mb={2}>{`Sent with a warning: ${job.submitted.warningReason}`}</Text>}
            {job.submitted?.checks && <CheckList items={job.submitted.checks} testId="submitted-check" />}
          </>
        )}
      </Box>
    ),
    3: (
      <Box data-testid="step-info-sent">
        {!sent ? <Text fontSize="sm" color="fg.muted">Not sent yet. Send for material issue makes a draft Material Issue of its MR; it waits on 2 Issue Material for the store.</Text> : (
          <>
            <Text fontSize="sm" color="fg.muted" mb={2}>{`Sent${job.submitted?.at ? ` ${formatDate(job.submitted.at)}` : ""}${job.submitted?.by ? ` by ${job.submitted.by}` : ""}.`}</Text>
            {issues.length === 0 ? <Text fontSize="sm" color="fg.subtle">No Material Issue: nothing was left to send from the store.</Text> : (
              <ErpGrid testId="job-issues" rows={issues} rowKey={idOf} onRowClick={(i) => navigate(`/admin/inventory/material-issue/${idOf(i)}`)} columns={[
                { key: "number", label: "Material Issue", render: (i) => <Text as="span" fontWeight="medium">{i.number}</Text> },
                { key: "status", label: "Status", render: (i) => <IndicatorPill type="issue" doc={{ issueStatus: i.status }} /> },
              ]} />
            )}
          </>
        )}
      </Box>
    ),
  };

  const headline = status === "open"
    ? (blocked ? { color: "orange", text: `Not ready: ${check.blocks.join(". ")}` } : { color: "blue", text: warns ? "Ready, with a warning: see step 2." : "Ready: send it for material issue." })
    : status === "stopped" ? { color: "red", text: `Stopped${job.stopped?.reason ? `: ${job.stopped.reason}` : ""}. Re-open it to go on.` }
      : cancelled ? { color: "gray", text: "Cancelled on its Job Card: it never went to the floor." }
      : status === "closed" ? { color: "blue", text: `Closed${job.closure?.reason ? `: ${job.closure.reason}` : ""}.${(job.wip ?? []).length ? " Its leftovers are returned from Close-out › Leftovers to Return." : ""}` }
        // Its pieces received for good (2026-11-26: it still said "goes on from 2 Issue Material" once done)
        : status === "completed" ? { color: "green", text: `Completed: its pieces are received; they go on from 5 Finish & Quality, then Dispatch.${(job.wip ?? []).length ? " Its leftovers are returned from Close-out › Leftovers to Return." : ""}` }
        : status === "in_process" ? { color: "green", text: "In production: its material is issued; it goes on at 4 Shop Floor." }
        : { color: "green", text: "Sent for material issue. The job goes on from 2 Issue Material, then the Shop Floor." };

  const ask = asking ? ASKS[asking] : null;
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${job.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={job.number}
        indicator={<span data-testid="job-status"><IndicatorPill type="job" doc={job} /></span>}
        subtitle={[job.customers.join(", "), productNames].filter(Boolean).join(" · ")}
        primary={editing ? primary : undefined}
        secondary={!editing && mayEdit ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${id}`) }] : []}
        menus={editing ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy}
      />
      <Box px={{ base: 3, md: 5 }} py={4} maxW="1200px">
        <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="job-dashboard">
          {/* Its own steps; each opens what happened there (owner 2026-11-17: the bar is touchable) */}
          <Box data-testid="job-steps" data-step={current} data-viewed={viewed}>
            <StatusFlowStepper steps={steps} currentStep={current} currentStatus={status === "cancelled" ? "cancelled" : status}
              onStepClick={(st) => setViewedStep(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewedStep} />
          </Box>
          <Box mt={3} p={3} bg="bg.subtle" borderRadius="md" data-testid="step-info">
            <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={2}>{steps[viewed - 1].label}</Text>
            {stepInfo[viewed]}
          </Box>
          {headline && <Box mt={4}><ErpHeadline color={headline.color} testId="job-headline">{headline.text}</ErpHeadline></Box>}
        </ErpCard>
        <ErpCard>
          <ErpSection title="Work Order details">
            <ErpFields columns={[
              [
                { label: "Job Card", value: job.number },
                { label: "Customer", value: job.customers.join(", ") },
                { label: "Product", value: productNames },
                { label: "Press", value: job.press },
              ],
              [
                { label: "Pieces to make", value: `${formatNumber(job.pieces)} Pcs` },
                { label: "Good sheets", value: formatNumber(job.sheets) },
                { label: "Sheets from store", value: `${formatNumber(job.paperSheets)} (cut ${job.paperCut})` },
                { label: "Paper", value: job.paperName },
              ],
            ]} />
          </ErpSection>
          <ErpSection title="What it makes">
            <ErpGrid testId="job-products" rows={job.products} rowKey={(p, i) => `${p.sobNumber}-${i}`} columns={[
              { key: "sobNumber", label: "SOB" }, { key: "orderNumber", label: "Order" }, { key: "productName", label: "Product" },
              { key: "ups", label: "UPS", isNumeric: true }, { key: "pieces", label: "Pieces", isNumeric: true, render: (p) => formatNumber(p.pieces) },
              { key: "stopped", label: "", render: (p) => (
                <Flex gap={2} align="center" justify="flex-end">
                  {p.stopped && <Text as="span" fontSize="xs" color="indicator.red.fg">{`Stopped: ${p.stopped.reason}`}</Text>}
                  {mayChange && job.products.length > 1 && ["not_started", "in_process", "stopped"].includes(status) && (
                    <Text as="button" type="button" fontSize="xs" color="fg.link" onClick={() => setStopping(p)} data-testid={`product-${p.stopped ? "resume" : "stop"}-${p.sobNumber}`}>{p.stopped ? "Resume" : "Stop…"}</Text>
                  )}
                </Flex>
              ) },
            ]} />
          </ErpSection>
          <ErpSection title="Reprints" hidden={!job.reprints?.length}>
            <ErpGrid testId="job-reprints" rows={job.reprints ?? []} rowKey={(r) => r._id ?? r.id} columns={[
              { key: "at", label: "Asked", render: (r) => formatDate(r.at) }, { key: "sheets", label: "Sheets", isNumeric: true, render: (r) => formatNumber(r.sheets) },
              { key: "reason", label: "Reason", render: (r) => `${r.reason}${r.note ? ` (${r.note})` : ""}` },
              { key: "mr", label: "Its MR", render: (r) => (r.mrNumber ? `${r.mrNumber} · ${String(r.mrStatus ?? "").replace(/_/g, " ")}` : "") },
            ]} />
          </ErpSection>
          <ErpSection title="Frozen at close" hidden={!job.closure}
            right={job.closure && <Text fontSize="xs" color="fg.subtle">{`Closed ${formatDate(job.closure.at)}${job.closure.by ? ` by ${job.closure.by}` : ""}`}</Text>}>
            <ClosureFigures figures={job.closure?.figures} testId="job-closure" />
          </ErpSection>
        </ErpCard>
      </Box>
      <FieldsDialog isOpen={!!reprinting} onClose={() => setReprinting(null)} title={`Reprint on ${job.number}`} testId="reprint-dialog" busy={busy} saveLabel="Ask the reprint"
        prompt="Their paper and inks go on a supplementary MR for the store's review; its finished steps open again for their second pass, keeping what they counted."
        fields={[
          { key: "sheets", label: "Printing sheets to reprint", type: "number", min: 1, required: true },
          { key: "reasonId", label: "Why", type: "select", required: true, placeholder: reprinting?.reasons?.length ? "Choose" : "No reprint reasons set up", options: (reprinting?.reasons ?? []).map((r) => [r._id ?? r.id, r.label]) },
          { key: "note", label: "Note", type: "textarea" },
        ]}
        check={(v) => (Number(v.sheets) > 0 && Number.isInteger(Number(v.sheets)) ? "" : "Whole sheets, more than 0")} onSave={reprint} />
      <ReasonDialog isOpen={!!stopping} title={stopping?.stopped ? `Resume ${stopping?.productName}?` : `Stop ${stopping?.productName} on ${job.number}?`}
        prompt={stopping?.stopped ? "Its cancelled steps are open again and its pieces asked again." : "Its own untouched steps are cancelled and its pieces are asked no more; the sheet steps go on for the others."}
        placeholder={stopping?.stopped ? "Why (e.g. the client wants it after all)" : "Why (e.g. the client cancelled its order)"} confirmLabel={stopping?.stopped ? "Resume" : "Stop product"} colorScheme={stopping?.stopped ? "blue" : "red"} closeLabel="Not now" onConfirm={stopOrResume} onClose={() => setStopping(null)} />
      <CloseJobDialog isOpen={closing} onClose={() => setClosing(false)} job={job} onSave={close} busy={busy} />
      <ReasonDialog
        isOpen={!!ask} title={ask?.title ?? ""} prompt={asking === "submit" ? check?.warnings.join(". ") : ask?.prompt} colorScheme={ask?.color}
        placeholder={ask?.placeholder} confirmLabel={ask?.confirm} closeLabel="Not now" onConfirm={answer} onClose={() => setAsking(null)}
      >
        {asking === "leftovers" && (
          <Box mb={3} data-testid="leftovers-form">
            {(job.wip ?? []).map((w) => <Text key={`${w.itemName}-${w.batch}`} fontSize="xs" color="fg.muted">{`${formatNumber(w.quantity)} ${w.uom} ${w.itemName}${w.batch ? ` (${w.batch})` : ""}`}</Text>)}
            <FormControl mt={2}>
              <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Back to</FormLabel>
              <Select size="sm" value={returnTo} onChange={(e) => setReturnTo(e.target.value)} aria-label="Back to">
                <option value="stock">The store it came from (usable)</option>
                <option value="quarantine">Quarantine (blocked: damaged)</option>
              </Select>
            </FormControl>
          </Box>
        )}
      </ReasonDialog>
    </Box>
  );
}
