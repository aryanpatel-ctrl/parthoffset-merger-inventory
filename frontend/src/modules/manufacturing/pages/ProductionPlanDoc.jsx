import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, HStack, IconButton, Input, Link, Select, SimpleGrid, Table, Tbody, Td, Text, Textarea, Th, Thead, Tooltip, Tr, Wrap, WrapItem } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { FiArrowDown, FiArrowUp, FiTrash2 } from "react-icons/fi";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpHeadline, ErpPageHead, ErpSection, IndicatorPill } from "../../../shared/erp";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";
import JobCardMaterials from "../../process_approval/components/JobCardMaterials";
import MaterialWorking from "../../production/components/MaterialWorking";
import LoadProblem from "../../../shared/doc/LoadProblem";
import MrItemsGrid from "../../inventory/components/mr/MrItemsGrid";
import { mrItemsAsAsked } from "../../inventory/utils/materialRequisition";
import { viewUrlOf } from "../../inventory/utils/docLifecycle";
import { qk, useDocQuery } from "../../../api/query";
import { materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { JobCardGenerateHeaderSection } from "../../process_approval/pages/JobCardGenerateForm";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";

const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id : x) ?? null;
const sideWords = (r) => [r.side ? `${r.side[0].toUpperCase()}${r.side.slice(1)}` : null, r.colours ? `${r.colours} col` : null, r.pass > 1 ? `pass ${r.pass}` : null].filter(Boolean).join(" ");
/** A need's chip: green ready, orange on its way, red missing, grey not asked */
const TONE = { ok: ["green.50", "green.700", "✓"], wait: ["orange.50", "orange.700", "…"], missing: ["red.50", "red.700", "✕"], none: ["gray.100", "gray.600", "–"] };
const TOOL_STATE = {
  ready: ["ok", "ready"], being_made: ["wait", "being made"], not_started: ["missing", "not started"], not_needed: ["none", "not needed for this job"],
  // A kept tool (Spot UV's film, owner 2026-11-26): chosen here from the Tool master
  not_chosen: ["missing", "choose one"], none_in_master: ["missing", "none in the Tool master"],
};

function Chip({ tone, label, title, testId }) {
  const [bg, color, mark] = TONE[tone];
  return (
    <Tooltip label={title} isDisabled={!title} hasArrow placement="top">
      <Box as="span" display="inline-flex" alignItems="center" gap={1} px={2} py={0.5} borderRadius="full" bg={bg} color={color} fontSize="xs" fontWeight="medium" whiteSpace="nowrap" data-testid={testId} data-tone={tone}>
        <span aria-hidden>{mark}</span>{label}
      </Box>
    </Tooltip>
  );
}

/** What a step needs before it can start (the Process Master), against what the job has */
function Needs({ step, draft, onTool, editable }) {
  const m = step.needs.materials;
  const t = step.needs.tools;
  const others = step.needs.otherMaterials ?? [];
  if (!m.length && !t.length && !others.length) return <Text fontSize="xs" color="fg.subtle">Nothing (Process Master)</Text>;
  return (
    <Wrap spacing={1}>
      {m.map((n) => {
        const tone = n.lines.length ? "ok" : n.fromBefore ? "ok" : "missing";
        const said = n.lines.length ? n.lines.map((l) => `${l.itemName}: ${formatNumber(l.quantity)} ${l.uom}`).join(", ") : n.fromBefore ? "From the step before" : "Not on the job: add it in Material for this job";
        return <WrapItem key={n.type}><Chip tone={tone} label={n.label} title={said} testId={`need-${step.operation}-${n.type}`} /></WrapItem>;
      })}
      {others.map((o) => (
        <WrapItem key={o.itemName}><Chip tone="ok" label={o.itemName} title={`${formatNumber(o.quantity)} ${o.uom} (${o.type}: chosen for this process)`} testId={`material-${step.operation}`} /></WrapItem>
      ))}
      {t.map((n) => {
        const chosen = draft.toolIds.find((tid) => n.options.some((o) => idOf(o) === tid)) ?? "";
        // A kept tool is ready as soon as one is chosen (before Save too)
        const [tone, words] = TOOL_STATE[n.kept ? (chosen ? "ready" : n.options.length ? "not_chosen" : "none_in_master") : n.state];
        return (
          <WrapItem key={n.need}>
            <HStack spacing={1}>
              <Chip tone={tone} label={`${n.label}: ${words}`} title={n.kept ? "Kept in the Tool master: choose this product's here" : n.steps.length ? n.steps.map((x) => `${x.number} (${x.status})`).join(", ") : "Its Process Approval step is not made yet"} testId={`need-${step.operation}-${n.need}`} />
              {n.options.length > 0 && (
                <Select size="xs" w="9rem" aria-label={`${step.label} ${n.label} from the Tool master`} value={chosen} isDisabled={!editable} onChange={(e) => onTool(n, e.target.value)}>
                  <option value="">{n.kept ? "Choose…" : "Any (Tool master)"}</option>
                  {n.options.map((o) => <option key={idOf(o)} value={idOf(o)}>{o.code}{o.ups ? ` · ${o.ups} UPS` : ""}</option>)}
                </Select>
              )}
            </HStack>
          </WrapItem>
        );
      })}
    </Wrap>
  );
}

const draftOf = (s) => ({
  key: idOf(s), id: idOf(s), operation: s.operation, sobId: s.sobId ? idOf(s.sobId) : null, group: s.sobId ? idOf(s.sobId) : "sheet", stage: s.stage,
  machineId: s.machine ? idOf(s.machine) : null, machineChanged: false, toolIds: (s.needs?.tools ?? []).flatMap((n) => n.chosen.map(idOf)),
  // ERPNext's Job Card › Workstation Type: any free workstation of the type is booked
  machineTypeId: s.machineType ? idOf(s.machineType) : null, typeChanged: false,
});
/** The Job Card's own figures the page edits (owner 2026-11-23: the Job Card page merged into Production Planning) */
const jobDraftOf = (j, press) => ({
  wastage: Number(j?.wastage) ? String(j.wastage) : "", hasExtraSheet: Number(j?.wastage) ? "Yes" : "No", paperCut: j?.paperCut ?? 1, pattern: null,
  jobSize: j?.jobSize ?? "", trimWaste: "", notes: j?.notes ?? "", pressId: press ? String(idOf(press)) : "",
});
/** "23 x 36", "11.5x18": its two sizes */
const sizesOf = (text) => { const m = /^\s*([\d.]+)\s*[x×X]\s*([\d.]+)\s*$/.exec(String(text || "")); return m ? { length: m[1], width: m[2] } : { length: "", width: "" }; };
const jobChangesOf = (d, j, press) => {
  const out = {};
  if (d.pressId && d.pressId !== (press ? String(idOf(press)) : "")) out.pressId = d.pressId;
  if (Number(d.wastage || 0) !== Number(j?.wastage ?? 0)) out.wastage = Number(d.wastage || 0);
  if (d.paperCut !== "" && d.paperCut !== null && Number(d.paperCut) !== Number(j?.paperCut)) out.paperCut = Number(d.paperCut);
  if ((d.jobSize || "") !== (j?.jobSize || "")) out.jobSize = d.jobSize || null;
  if ((d.notes || "") !== (j?.notes || "")) out.notes = d.notes || null;
  return out;
};
const sameDraft = (a, b) => JSON.stringify(a.map((s) => [s.key, s.machineId, s.machineTypeId, s.toolIds])) === JSON.stringify(b.map((s) => [s.key, s.machineId, s.machineTypeId, s.toolIds]));

/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, a stage of Manufacturing): a
 * job's operations before it goes to production, in the manufacturing look. Its bar: Planning → MR made → In production
 * (then locked: the Operation Cards keep it). The planner orders the processes (within the floor's order), adds one,
 * chooses each one's machine (the machines that do it) and tools (no operator: owner 2026-11-23, the Shop Floor's Start
 * asks who runs it), and sees what
 * each needs before it can start (the Process Master) against the job's material and tools. One button: Save plan
 * while it is changed, else Create MR until the job has its MR
 */
/** Step 2 (owner 2026-11-24): the items of its MR as asked (No., Item, Qty, each line's detail), its number and status, and a link to the MR page for the rest */
/** Every calculated material with its working (owner 2026-12-14): read again whenever the plan is */
function PlanWorking({ id, version }) {
  const [working, setWorking] = useState(null);
  const [failed, setFailed] = useState(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    apiClient.get(`/job-card-generate/${id}/working`)
      .then((res) => { if (live) { setWorking(res?.data ?? null); setFailed(null); } })
      .catch((err) => { if (live) setFailed(err); });
    return () => { live = false; };
  }, [id, version, tries]);
  if (failed) return <LoadProblem what="the calculation" error={failed} onRetry={() => setTries((n) => n + 1)} />;
  if (!working) return <Text fontSize="sm" color="fg.subtle">Working it out…</Text>;
  return <MaterialWorking working={working} />;
}

function PlanMrItems({ mr }) {
  const mrId = String(idOf(mr));
  const { data: doc, isLoading } = useDocQuery(qk.inventory.mr, materialRequisitionService.getById, mrId);
  const items = mrItemsAsAsked(doc?.items || []);
  const status = String(doc?.mrStatus ?? mr.status ?? "").replace(/_/g, " ");
  return (
    <ErpCard p={{ base: 3, md: 5 }}>
      <ErpSection title={isLoading ? "Items" : `Items (${items.length})`} testId="plan-mr-items"
        right={(
          <HStack spacing={3} fontSize="sm">
            <Text color="fg.muted" data-testid="plan-mr-number">{mr.number}{status ? ` · ${status.charAt(0).toUpperCase()}${status.slice(1)}` : ""}</Text>
            <Link as={RouterLink} to={viewUrlOf("mr", mrId)} color="fg.link" fontWeight="medium" data-testid="plan-mr-open">Open MR ▸</Link>
          </HStack>
        )}>
        {isLoading ? <Text fontSize="sm" color="fg.subtle">Reading its MR…</Text>
          : items.length ? <MrItemsGrid mode="read" items={items} plan={null} mrId={mrId} />
            : <Text fontSize="sm" color="fg.subtle">No items on its MR.</Text>}
      </ErpSection>
    </ErpCard>
  );
}

export default function ProductionPlanDoc() {
  const { id } = useParams();
  const editing = useLocation().pathname.includes("/production-planning/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: plan, error: failed, reload } = useFlowDoc(`/production-planning/${id}`);
  const { busy, act } = useDocAction();
  const { showSuccess } = useCustomToast();
  const [draft, setDraft] = useState([]);
  const [viewedStep, setViewedStep] = useState(null);
  const [jobDraft, setJobDraft] = useState(jobDraftOf(null, null));
  // Planned Start Date (ERPNext: the Work Order's; its booking starts from it), local 'YYYY-MM-DDTHH:mm'
  const [startDraft, setStartDraft] = useState("");
  const loaded = useMemo(() => (plan ? plan.steps.map(draftOf) : []), [plan]);
  useEffect(() => { setDraft(loaded); }, [loaded]);
  useEffect(() => { if (plan) { setJobDraft(jobDraftOf(plan.job, plan.press)); setStartDraft(plan.plannedStartDate ?? ""); } }, [plan]);
  // The Job Card's own read (its date, category, paper type, GSM, quality, mill): the header shows it as the Job Card page did
  const [cardRead, setCardRead] = useState(null);
  const [jobErrors, setJobErrors] = useState({});
  const [toggleError, setToggleError] = useState("");
  useEffect(() => {
    let live = true;
    apiClient.get(`/job-card-generate/${id}`).then((res) => { if (live) setCardRead(res?.data ?? res ?? null); }).catch(() => { if (live) setCardRead({}); });
    return () => { live = false; };
  }, [id, plan?.job?.wastage, plan?.job?.paperCut]);

  if (failed) return <DocNotFound name="Production plan" backTo="/admin/manufacturing/production-planning" backLabel="Back to Production Planning" error={failed} onRetry={reload} />;
  if (!plan) return <DocLoading name="production plan" />;

  const mayChange = editing && hasPermission("jobcardgenerate_update") && plan.editable;
  const stepsChanged = !sameDraft(draft, loaded);
  const jobChanges = jobChangesOf(jobDraft, plan.job, plan.press);
  // Anything touched on the header counts (Extra Sheet switched on with nothing typed yet: Save says what is missing)
  const draftKey = (d) => JSON.stringify([d.wastage, d.hasExtraSheet, String(d.paperCut ?? ""), d.jobSize, d.notes, d.pressId]);
  const jobDirty = draftKey(jobDraft) !== draftKey(jobDraftOf(plan.job, plan.press));
  const startChanged = (startDraft || "") !== (plan.plannedStartDate || "");
  const changed = stepsChanged || jobDirty || startChanged || Object.keys(jobChanges).length > 0;
  // Paper, cut, extra sheets and job size give its MR's paper: fixed while an MR of it is open (only the notes change)
  const figuresFixed = !!plan.job.fixedBy;
  const setJob = (patch) => setJobDraft((d) => ({ ...d, ...patch }));
  const stepOf = (key) => plan.steps.find((s) => idOf(s) === key);
  const press = plan.press;

  const set = (key, patch) => setDraft((d) => d.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  // Moved up or down among its own group's steps (the sheet's, or one product's)
  const move = (key, by) => setDraft((d) => {
    const at = d.findIndex((s) => s.key === key);
    const group = d[at].group;
    let to = at + by;
    while (to >= 0 && to < d.length && d[to].group !== group) to += by;
    if (to < 0 || to >= d.length) return d;
    const next = [...d];
    [next[at], next[to]] = [next[to], next[at]];
    return next;
  });
  // Added where the floor's order puts it (owner 2026-12-02: every process may be added): cutting first on the sheet,
  // a sheet's process before the step that makes pieces, that step last on the sheet; a pieces' process before packing,
  // packing last for its product. A process the job keeps but doesn't run now (Cutting at Paper Cut 1) is switched on
  const add = (group, code) => setDraft((d) => {
    const entry = (group === "sheet" ? plan.addable.sheet : plan.addable.pieces).find((a) => a.code === code);
    const stage = entry?.stage ?? (group === "sheet" ? "sheet" : "piece");
    const step = { key: `add-${Date.now()}`, id: null, operation: code, label: entry?.label ?? code, sobId: group === "sheet" ? null : group, group, stage, machineId: null, machineChanged: false, toolIds: [], added: true };
    const inGroup = d.map((s, i) => [s, i]).filter(([s]) => s.group === group);
    const end = inGroup.length ? inGroup[inGroup.length - 1][1] + 1 : d.length;
    const first = (test) => inGroup.find(([s]) => test(s))?.[1];
    const at = stage === "cut" ? (inGroup.length ? inGroup[0][1] : d.length)
      : stage === "sheet" ? first((s) => s.stage === "convert") ?? end
        : stage === "piece" ? first((s) => s.stage === "pack") ?? end
          : end;
    return [...d.slice(0, at), step, ...d.slice(at)];
  });
  const remove = (key) => setDraft((d) => d.filter((s) => s.key !== key));

  // One Save (owner 2026-11-23): the Job Card's figures and its plan together, only what changed; the header's checks first
  const save = () => {
    const errs = {};
    if (jobDraft.paperCut === "" || jobDraft.paperCut === null) errs.paperCut = "Choose the paper cut.";
    if (jobDraft.hasExtraSheet === "Yes" && !Number(jobDraft.wastage)) errs.wastage = "Type the extra sheets.";
    setJobErrors(errs);
    if (Object.keys(errs).length) return undefined;
    return saveNow();
  };
  // Each toast a title and a message (owner rule): said here, not by act's one line
  const saveNow = async () => {
    const out = await act(
      () => apiClient.put(`/production-planning/${id}`, {
        ...(Object.keys(jobChanges).length || startChanged ? { job: { ...jobChanges, ...(startChanged ? { plannedStartDate: startDraft ? startDraft.replace("T", " ") : null } : {}) } } : {}),
        ...(stepsChanged ? {
          steps: draft.map((s) => ({
            id: s.id, operation: s.operation, sobId: s.sobId,
            ...(s.machineChanged ? { machineId: s.machineId } : {}), ...(s.typeChanged ? { machineTypeId: s.machineTypeId } : {}), operatorId: null, toolIds: s.toolIds,
          })),
        } : {}),
      }),
      null, "Plan not saved",
    );
    if (out) showSuccess("Production plan saved", `${plan.number}: its processes, machines and figures are kept.`);
  };
  // Its MR waits on Review, or is approved at once (its stock held) when the plant's review is off: said as it is
  const createMr = async () => {
    const out = await act(() => apiClient.post(`/job-card-generate/${id}/mr`, {}), null, "MR not made");
    if (!out) return;
    const made = out?.data ?? {};
    const number = made.number || "Its MR";
    showSuccess("MR made", made.status === "approved" ? `${number} is approved: its stock is held for this job.` : `${number} waits on Review.`);
  };

  // The bar and headline follow the job's status: open is planning (then its MR), submitted is in production, completed
  // or closed is done, cancelled is said in red (no Work Order was made for it)
  const inProduction = ["not_started", "in_process", "stopped"].includes(plan.status);
  const finished = ["completed", "closed"].includes(plan.status);
  const cancelled = plan.status === "cancelled";
  const current = inProduction || finished ? 3 : plan.mr ? 2 : 1;
  const steps = [{ step: 1, label: "Planning", status: "open" }, { step: 2, label: "MR made", status: "mr" }, { step: 3, label: finished ? "Done" : "In production", status: "locked" }];
  // Editing opens on Planning (where the plan changes); reading, on the step it is at (owner 2026-11-24)
  const viewed = viewedStep ?? (editing ? 1 : current);
  // Step 2 is its MR as the MR page shows it, nothing else (owner 2026-11-24)
  const showMr = viewed === 2 && !!plan.mr;
  const mayCreateMr = mayChange && !plan.mr && ["draft", "in_planning"].includes(plan.demandStatus);
  const primary = mayChange && changed ? { label: "Save plan", onClick: save, isLoading: busy }
    : mayCreateMr ? { label: "Create MR", onClick: createMr, isLoading: busy } : undefined;
  // Like inventory (owner 2026-12-14): where the job goes on is one button on top. Its MR until it is approved, then
  // its Work Order (Send for material issue there)
  const mrApproved = ["approved", "closed", "fulfilled"].includes(String(plan.mr?.status ?? ""));
  const mrKey = plan.mr ? String(plan.mr._id ?? plan.mr.id) : "";
  const nextStep = cancelled || changed ? undefined
    : plan.mr && !mrApproved && plan.status === "open" ? { label: `Open ${plan.mr.number}`, onClick: () => navigate(viewUrlOf("mr", mrKey)) }
      : plan.mr || inProduction || finished ? { label: "Open Work Order", onClick: () => navigate(`/admin/manufacturing/jobs/edit/${id}`) } : undefined;
  const headline = cancelled ? { color: "red", text: "Cancelled: this job is not made. Its plan stays as it was." }
    : finished ? { color: "green", text: `${plan.status === "closed" ? "Closed" : "Completed"}: its Operation Cards kept this plan, in this order.` }
    : inProduction ? { color: "green", text: "In production: its Operation Cards keep this plan, in this order." }
    : changed ? { color: "orange", text: "Changed: save the plan to keep it." }
      : { color: "blue", text: !plan.mr ? "Planned: create its MR." : mrApproved ? `Planned, and ${plan.mr.number} is approved: its Work Order sends it for material issue.` : `Planned: ${plan.mr.number} is ${String(plan.mr.status).replace(/_/g, " ")}; once it is approved the Work Order goes on.` };
  const products = plan.job.products;
  const customers = [...new Set(products.map((p) => p.clientName))].join(", ");
  const productNames = [...new Set(products.map((p) => p.productName))].join(", ");
  const stepInfo = {
    1: <Text fontSize="sm" color="fg.muted">Set its extra sheets and paper cut, arrange its processes, choose each one&apos;s machine, and check what each needs. {plan.own ? "Its own plan is saved." : "It follows its routing until a change is saved."}</Text>,
    2: <Text fontSize="sm" color="fg.muted">{plan.mr ? `${plan.mr.number}: ${String(plan.mr.status).replace(/_/g, " ")}. The plan can still change until it goes to production.` : "Not made yet: Create MR asks all the material the job needs."}</Text>,
    3: <Text fontSize="sm" color="fg.muted">{inProduction ? "Sent to production from Work Orders: the plan is locked." : finished ? "Made: the plan is locked." : cancelled ? "Cancelled: it never went to production." : "Not yet: Work Orders sends it, once its material is ready."}</Text>,
  };

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${plan.number} plan | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={`Production Plan · ${plan.number}`}
        indicator={<span data-testid="plan-status"><IndicatorPill type="job" doc={{ status: plan.status }} /></span>}
        subtitle={[customers, productNames].filter(Boolean).join(" · ")}
        primary={(editing && !showMr ? primary : undefined) ?? nextStep}
        secondary={[
          ...(!editing && hasPermission("jobcardgenerate_update") && plan.editable ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/production-planning/edit/${id}`) }] : []),
          // The Job Card printed as before (its own print layout), in a tab of its own
          { label: "Print Job Card", onClick: () => window.open(`/admin/job-card-generate/print/${id}`, "_blank", "noopener") },
        ]}
        busy={busy}
      />
      <Box px={{ base: 3, md: 5 }} pt={4}>
        <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="plan-dashboard">
            <Box data-testid="plan-steps" data-step={current}>
              <StatusFlowStepper steps={steps} currentStep={current} currentStatus={current === 3 ? "locked" : plan.mr ? "mr" : "open"}
                onStepClick={(st) => setViewedStep(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewedStep} />
            </Box>
            {/* Its MR step shows the MR alone (owner 2026-11-24): no plan words above it */}
            {!showMr && (
              <>
                <Box mt={3} p={3} bg="bg.subtle" borderRadius="md">
                  <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={1}>{steps[viewed - 1].label}</Text>
                  {stepInfo[viewed]}
                </Box>
                <Box mt={4}><ErpHeadline color={headline.color} testId="plan-headline">{headline.text}</ErpHeadline></Box>
              </>
            )}
          </ErpCard>
        {!showMr && (<>
        {/* The job at the page's full width: the Job Card's header needs it, as on the Job Card page (owner 2026-11-23) */}
        <ErpCard p={{ base: 3, md: 5 }}>
            <ErpSection title="The job" testId="plan-job"
              right={mayChange && figuresFixed ? <Text fontSize="xs" color="orange.600" data-testid="plan-job-fixed">{plan.job.fixedBy}</Text> : null}>
              <Text fontSize="sm" color="fg.muted" mb={2}>
                {plan.job.sheetNumber ? <>Job Sheet <Link as={RouterLink} to={`/admin/job-sheet-preparation/update/${idOf(plan.job.sheetId)}`} color="fg.link">{plan.job.sheetNumber}</Link> · </> : null}
                {[customers, productNames, plan.job.paperName].filter(Boolean).join(" · ")}
              </Text>
              {/* The Job Card's header as the floor knows it (owner 2026-11-23): Date, Job Card No, Category; Paper and Sheet
                  Size; Paper Sheet Qty, Trim Waste, Press; Job Sheet Qty, Extra Sheet, Total Job Sheet Qty; Paper Type, GSM,
                  Quality, Mill; Paper Cut. Its figures are this page's draft, kept by Save plan */}
              <Box data-testid="plan-job-header">
                {cardRead ? (() => {
                  const sheets = Number(plan.job.sheets) || 0;
                  const waste = Number(jobDraft.wastage) || 0;
                  const cut = Number(jobDraft.paperCut) || 1;
                  const header = {
                    ...cardRead,
                    categoryName: cardRead.category?.name ?? cardRead.categoryName ?? "",
                    jobSheetQuantity: sheets, hasExtraSheet: jobDraft.hasExtraSheet, wastage: jobDraft.wastage,
                    totalJobSheetQty: sheets + waste > 0 ? String(sheets + waste) : "", totalSheet: sheets > 0 ? String(Math.ceil((sheets + waste) / cut)) : "",
                    paperCut: jobDraft.paperCut, paperCutPattern: jobDraft.pattern, jobSize: jobDraft.jobSize, trimWaste: jobDraft.trimWaste,
                  };
                  const fromHeader = (next) => {
                    setJobDraft((d) => ({
                      ...d, wastage: next.wastage ?? "", hasExtraSheet: next.hasExtraSheet, paperCut: next.paperCut ?? d.paperCut,
                      pattern: next.paperCutPattern ?? null, jobSize: next.jobSize ?? d.jobSize, trimWaste: next.trimWaste ?? d.trimWaste,
                    }));
                    setJobErrors({});
                  };
                  const pressField = (
                    <FormControl data-testid="job-card-press">
                      <CustomFormLabel noOfLines={undefined} whiteSpace="nowrap">Press</CustomFormLabel>
                      <Select size="xs" aria-label="Press" value={jobDraft.pressId} placeholder={jobDraft.pressId ? undefined : "Choose the press"} isDisabled={!mayChange}
                        onChange={(e) => setJob({ pressId: e.target.value })} style={{ height: "1.85rem", fontSize: "0.85rem", maxWidth: "260px" }}>
                        {[...(plan.presses ?? []), ...(press && !(plan.presses ?? []).some((m) => String(idOf(m)) === String(idOf(press))) ? [press] : [])]
                          .map((m) => <option key={idOf(m)} value={String(idOf(m))}>{m.name}</option>)}
                      </Select>
                    </FormControl>
                  );
                  return (
                    <JobCardGenerateHeaderSection
                      jobCard={header} setJobCard={(next) => fromHeader(typeof next === "function" ? next(header) : next)}
                      errors={jobErrors} setErrors={setJobErrors} isReadOnly={!mayChange || figuresFixed} id={id} dateInputRef={{ current: null }}
                      sheetSizeDimensions={{ length: plan.job.paperWidthIn ?? "", width: plan.job.paperLengthIn ?? "" }} setSheetSizeDimensions={() => {}}
                      jobSizeDimensions={sizesOf(jobDraft.jobSize)} setJobSizeDimensions={() => {}}
                      toggleError={toggleError} setToggleError={setToggleError} pressField={pressField} paperFixed
                    />
                  );
                })() : <Text fontSize="sm" color="fg.subtle">Reading the Job Card…</Text>}
              </Box>
              {mayChange ? (
                <FormControl mt={2}>
                  <FormLabel fontSize="sm" mb={1}>Notes</FormLabel>
                  <Textarea size="sm" rows={2} maxLength={2000} value={jobDraft.notes} aria-label="Notes" onChange={(e) => setJob({ notes: e.target.value })} />
                </FormControl>
              ) : plan.job.notes ? <Text mt={3} fontSize="sm" color="fg.muted" whiteSpace="pre-wrap">Notes: {plan.job.notes}</Text> : null}
            </ErpSection>
            <ErpSection title="Time" testId="plan-time">
              <Flex gap={6} wrap="wrap" align="flex-end">
                <FormControl w="16rem">
                  <FormLabel fontSize="sm" mb={1}>Planned Start Date</FormLabel>
                  {mayChange ? (
                    <Input size="sm" type="datetime-local" aria-label="Planned Start Date" value={startDraft || plan.plannedStartDefault || ""} onChange={(e) => setStartDraft(e.target.value)} />
                  ) : <Text fontSize="sm">{plan.plannedStartDate ? plan.plannedStartDate.replace("T", " ") : "When it is sent"}</Text>}
                </FormControl>
                <Box>
                  <Text fontSize="sm" color="fg.subtle">Planned End Date</Text>
                  <Text fontSize="sm" data-testid="plan-end">{plan.plannedEndDate ? plan.plannedEndDate.replace("T", " ") : "Worked out when its steps are booked"}</Text>
                </Box>
                <Box>
                  <Text fontSize="sm" color="fg.subtle">Expected Delivery Date</Text>
                  <Text fontSize="sm">{plan.expectedDeliveryDate ? formatDate(plan.expectedDeliveryDate) : "-"}</Text>
                </Box>
              </Flex>
              <Text fontSize="xs" color="fg.subtle" mt={2}>Its steps are booked on their workstations from this date and time (now when none is set), each after the step before it.</Text>
            </ErpSection>

        </ErpCard>
        </>)}
      </Box>
      {showMr ? (
        // Step 2: the items of its MR only, to review at a glance (owner 2026-11-24); the full MR opens on its own page
        <Box px={{ base: 3, md: 5 }} pb={4} data-testid="plan-mr">
          <PlanMrItems mr={plan.mr} />
        </Box>
      ) : (
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0}>

          <ErpCard>
            <ErpSection title="Products and artworks" testId="plan-products">
              <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="md">
                <Table size="sm">
                  <Thead bg="bg.subtle"><Tr><Th>Product</Th><Th>Customer</Th><Th>Order</Th><Th>SOB</Th><Th>ArtWork</Th><Th isNumeric>Ups</Th><Th isNumeric>Order qty</Th><Th isNumeric>Production qty</Th></Tr></Thead>
                  <Tbody>
                    {products.map((p, i) => (
                      <Tr key={`${idOf(p.sobId)}-${i}`}>
                        <Td>{p.productName}</Td><Td>{p.clientName}</Td><Td>{p.orderNumber}</Td><Td>{p.sobNumber}</Td><Td>{p.artworkNumber ?? "-"}</Td>
                        <Td isNumeric>{formatNumber(p.ups)}</Td><Td isNumeric>{formatNumber(p.orderQuantity)}</Td><Td isNumeric>{formatNumber(p.pieces)}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            </ErpSection>

            <ErpSection title="Operations, in order" testId="plan-operations"
              right={<Text fontSize="xs" color="fg.subtle">What each needs comes from the Process Master; machines from the Machine master</Text>}>
              {plan.groups.map((g) => {
                const key = g.sobId ? idOf(g.sobId) : "sheet";
                const rows = draft.filter((s) => s.group === key);
                if (!rows.length && key !== "sheet" && !mayChange) return null;
                const addable = key === "sheet" ? plan.addable.sheet : plan.addable.pieces;
                return (
                  <Box key={key} mb={5} data-testid={`plan-group-${key === "sheet" ? "sheet" : "product"}`}>
                    {plan.groups.length > 1 && <Text fontSize="sm" fontWeight="semibold" color="fg.heading" mb={1}>{g.label}</Text>}
                    <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="md">
                      <Table size="sm">
                        <Thead bg="bg.subtle">
                          <Tr><Th w="40px">No.</Th><Th>Process</Th><Th>Machine</Th><Th>Needs before it can start</Th>{mayChange && <Th w="110px" />}</Tr>
                        </Thead>
                        <Tbody>
                          {rows.map((d) => {
                            const s = stepOf(d.key);
                            const no = draft.indexOf(d) + 1;
                            const machineOptions = s?.machineOptions ?? [];
                            const machineId = d.operation === "printing" ? (d.machineChanged ? d.machineId : press ? idOf(press) : null) : d.machineId ?? (s?.machine ? idOf(s.machine) : null);
                            const runs = s?.runs ?? [];
                            return (
                              <Tr key={d.key} data-testid={`plan-step-${d.operation}`} bg={d.added ? "blue.50" : undefined}>
                                <Td color="fg.subtle">{no}</Td>
                                <Td minW="190px">
                                  <Text fontWeight="medium" color="fg.heading">{s?.label ?? d.label}{d.added || s?.added ? <Text as="span" fontSize="xs" color="blue.600" ml={2}>added</Text> : null}</Text>
                                  {runs.length > 0 && (
                                    <Text fontSize="xs" color="fg.subtle">
                                      {runs.map((r) => [sideWords(r), `${formatNumber(r.plannedIn)} ${r.unitIn} → ${formatNumber(r.plannedOut)} ${r.unitOut}`].filter(Boolean).join(": ")).join(" · ")}
                                    </Text>
                                  )}
                                  {!s && <Text fontSize="xs" color="fg.subtle">New: its figures show once the plan is saved</Text>}
                                </Td>
                                <Td minW="170px">
                                  {s && d.operation !== "printing" && (s.machineTypeOptions ?? []).length > 0 && (mayChange ? (
                                    <Select size="xs" mb={1} aria-label={`${s?.label ?? d.label} workstation type`} value={d.machineTypeId ?? ""}
                                      onChange={(e) => set(d.key, { machineTypeId: e.target.value || null, typeChanged: true })}>
                                      <option value="">A chosen workstation</option>
                                      {s.machineTypeOptions.map((t) => <option key={idOf(t)} value={idOf(t)}>{`Any free ${t.name} (Workstation Type)`}</option>)}
                                    </Select>
                                  ) : s.machineType ? <Text fontSize="xs" color="fg.muted">{`Any free ${s.machineType.name}`}</Text> : null)}
                                  {d.machineTypeId ? <Text fontSize="xs" color="fg.subtle">Booked on the free one that finishes it first</Text>
                                  : !s ? <Text fontSize="xs" color="fg.subtle">Chosen once the plan is saved</Text> : d.operation === "printing" ? (
                                    // Printing runs on the job's Press (chosen above, as the Job Card page did)
                                    <Text fontSize="sm" color={jobDraft.pressId ? undefined : "orange.600"} data-testid="plan-printing-press">
                                      {(plan.presses ?? []).find((m) => String(idOf(m)) === jobDraft.pressId)?.name ?? press?.name ?? "Choose the Press above"}
                                    </Text>
                                  ) : mayChange && machineOptions.length > 0 ? (
                                    <Select size="xs" aria-label={`${s?.label ?? d.label} machine`} value={machineId ?? ""} placeholder={machineId ? undefined : "Where it normally runs"}
                                      onChange={(e) => set(d.key, { machineId: e.target.value || null, machineChanged: true })}>
                                      {machineOptions.map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}{m.outside ? " (outside)" : ""}</option>)}
                                    </Select>
                                  ) : (
                                    <Text fontSize="sm" color={s?.machine ? undefined : "orange.600"}>{s?.machine?.name ?? (machineOptions.length ? "Where it normally runs" : "No machine does it (Process Master)")}</Text>
                                  )}
                                </Td>
                                <Td minW="260px">
                                  {s ? <Needs step={s} draft={d} editable={mayChange}
                                    onTool={(n, toolId) => set(d.key, { toolIds: [...d.toolIds.filter((t) => !n.options.some((o) => idOf(o) === t)), ...(toolId ? [toolId] : [])] })} />
                                    : <Text fontSize="xs" color="fg.subtle">Shown once saved</Text>}
                                </Td>
                                {mayChange && (
                                  <Td whiteSpace="nowrap">
                                    <IconButton size="xs" variant="ghost" icon={<FiArrowUp />} aria-label={`Move ${s?.label ?? d.label} up`} onClick={() => move(d.key, -1)} />
                                    <IconButton size="xs" variant="ghost" icon={<FiArrowDown />} aria-label={`Move ${s?.label ?? d.label} down`} onClick={() => move(d.key, 1)} />
                                    {(d.added || s?.removable) && <IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label={`Remove ${s?.label ?? d.label}`} onClick={() => remove(d.key)} />}
                                  </Td>
                                )}
                              </Tr>
                            );
                          })}
                          {!rows.length && <Tr><Td colSpan={6}><Text fontSize="sm" color="fg.subtle">No step of its own.</Text></Td></Tr>}
                        </Tbody>
                      </Table>
                    </Box>
                    {mayChange && addable.length > 0 && (
                      <Select size="xs" mt={2} w="16rem" value="" aria-label={`Add a process to ${g.label}`} onChange={(e) => e.target.value && add(key, e.target.value)}>
                        <option value="">+ Add a process{plan.groups.length > 1 ? ` to ${g.label}` : ""}</option>
                        {addable.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                      </Select>
                    )}
                  </Box>
                );
              })}
            </ErpSection>

            {/* Worked backwards from the packing target (owner 2026-12-13, the workflow PDF): what each step must take in for
                the pieces packed, beside what the plan gives it; the Extra Sheet that makes it so is entered by the planner */}
            {plan.backward && (
              <ErpSection title="From the packing target" testId="plan-backward"
                right={mayChange && !figuresFixed && !plan.backward.enough && Number(jobDraft.wastage || 0) < plan.backward.extraSheets ? (
                  <Button size="xs" variant="outline" onClick={() => setJob({ wastage: String(plan.backward.extraSheets), hasExtraSheet: "Yes" })} data-testid="plan-backward-use">
                    {`Use ${formatNumber(plan.backward.extraSheets)} extra sheets`}
                  </Button>
                ) : null}>
                <Text fontSize="sm" mb={2} data-testid="plan-backward-summary">
                  {`${formatNumber(plan.backward.target)} ${plan.backward.unit ?? "pieces"} packed need ${formatNumber(plan.backward.printingSheets)} printing sheets (${formatNumber(plan.backward.paperSheets)} paper sheets): Extra Sheet ${formatNumber(plan.backward.extraSheets)}`}
                  <Text as="span" color={plan.backward.enough ? "indicator.green.fg" : "indicator.orange.fg"} fontWeight="600">{plan.backward.enough ? `, the plan has ${formatNumber(plan.backward.wastage)}` : `, the plan has ${formatNumber(plan.backward.wastage)}: short`}</Text>
                </Text>
                <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="md">
                  <Table size="sm">
                    <Thead bg="bg.subtle"><Tr><Th>Step</Th><Th isNumeric>Must give</Th><Th isNumeric>Must take in</Th><Th isNumeric>Plan gives it</Th></Tr></Thead>
                    <Tbody>
                      {[...plan.backward.rows].reverse().map((r, i) => (
                        <Tr key={`${r.planStepId ?? r.operation}-${i}`}>
                          <Td>{r.label}</Td>
                          <Td isNumeric>{`${formatNumber(r.needOut)} ${r.unitOut}`}</Td>
                          <Td isNumeric fontWeight="600">{`${formatNumber(r.needIn)} ${r.unitIn}`}</Td>
                          <Td isNumeric color={r.short ? "indicator.orange.fg" : undefined} fontWeight={r.short ? "600" : undefined}>{`${formatNumber(r.plannedIn)} ${r.unitIn}`}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Box>
              </ErpSection>
            )}

            <ErpSection title="Calculation" testId="plan-calculation">
              <PlanWorking id={id} version={plan} />
            </ErpSection>

            <ErpSection title="Material for this job">
              {/* Changed only in Edit, and not while the plan has changes unsaved: its change reads the plan again */}
              <JobCardMaterials jobCardId={id} onChanged={reload} titled={false} allowed={mayChange && !changed}
                lockedWords={mayChange && changed ? "Save the plan first: a material change reads the plan again, so unsaved changes would be lost." : null} />
            </ErpSection>
          </ErpCard>
        </Box>
      </Flex>
      )}
    </Box>
  );
}
