import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, HStack, IconButton, Select, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr, Wrap, WrapItem } from "@chakra-ui/react";
import { FiArrowDown, FiArrowUp, FiTrash2 } from "react-icons/fi";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";
import JobCardMaterials from "../../process_approval/components/JobCardMaterials";

const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id : x) ?? null;
const sideWords = (r) => [r.side ? `${r.side[0].toUpperCase()}${r.side.slice(1)}` : null, r.colours ? `${r.colours} col` : null, r.pass > 1 ? `pass ${r.pass}` : null].filter(Boolean).join(" ");
/** A need's chip: green ready, orange on its way, red missing, grey not asked */
const TONE = { ok: ["green.50", "green.700", "✓"], wait: ["orange.50", "orange.700", "…"], missing: ["red.50", "red.700", "✕"], none: ["gray.100", "gray.600", "–"] };
const TOOL_STATE = { ready: ["ok", "ready"], being_made: ["wait", "being made"], not_started: ["missing", "not started"], not_needed: ["none", "not needed for this job"] };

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
        const [tone, words] = TOOL_STATE[n.state];
        const chosen = draft.toolIds.find((tid) => n.options.some((o) => idOf(o) === tid)) ?? "";
        return (
          <WrapItem key={n.need}>
            <HStack spacing={1}>
              <Chip tone={tone} label={`${n.label}: ${words}`} title={n.steps.length ? n.steps.map((x) => `${x.number} (${x.status})`).join(", ") : "Its Process Approval step is not made yet"} testId={`need-${step.operation}-${n.need}`} />
              {n.options.length > 0 && (
                <Select size="xs" w="9rem" aria-label={`${step.label} ${n.label} from the Tool master`} value={chosen} isDisabled={!editable} onChange={(e) => onTool(n, e.target.value)}>
                  <option value="">Any (Tool master)</option>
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
  machineId: s.machine ? idOf(s.machine) : null, machineChanged: false, operatorId: s.operator ? idOf(s.operator) : null, toolIds: (s.needs?.tools ?? []).flatMap((n) => n.chosen.map(idOf)),
});
const sameDraft = (a, b) => JSON.stringify(a.map((s) => [s.key, s.machineId, s.operatorId, s.toolIds])) === JSON.stringify(b.map((s) => [s.key, s.machineId, s.operatorId, s.toolIds]));

/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, a stage of Manufacturing): a
 * job's operations before it goes to production, in the manufacturing look. Its bar: Planning → MR made → In production
 * (then locked: the Operation Cards keep it). The planner orders the processes (within the floor's order), adds one,
 * chooses each one's machine (the machines that do it) and operator (that machine's people) and tools, and sees what
 * each needs before it can start (the Process Master) against the job's material and tools. One button: Save plan
 * while it is changed, else Create MR until the job has its MR
 */
export default function ProductionPlanDoc() {
  const { id } = useParams();
  const editing = useLocation().pathname.includes("/production-planning/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { doc: plan, error: failed, reload } = useFlowDoc(`/production-planning/${id}`);
  const { busy, act } = useDocAction();
  const [draft, setDraft] = useState([]);
  const [viewedStep, setViewedStep] = useState(null);
  const loaded = useMemo(() => (plan ? plan.steps.map(draftOf) : []), [plan]);
  useEffect(() => { setDraft(loaded); }, [loaded]);

  if (failed) return <DocNotFound name="Production plan" backTo="/admin/manufacturing/production-planning" backLabel="Back to Production Planning" error={failed} onRetry={reload} />;
  if (!plan) return <DocLoading name="production plan" />;

  const mayChange = editing && hasPermission("jobcardgenerate_update") && plan.editable;
  const changed = !sameDraft(draft, loaded);
  const stepOf = (key) => plan.steps.find((s) => idOf(s) === key);
  const people = plan.people ?? [];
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
  // Added at the end of its group, before the step that makes pieces (the sheet) or packing (a product)
  const add = (group, code) => setDraft((d) => {
    const stage = group === "sheet" ? "sheet" : "piece";
    const label = (group === "sheet" ? plan.addable.sheet : plan.addable.pieces).find((a) => a.code === code)?.label ?? code;
    const step = { key: `add-${Date.now()}`, id: null, operation: code, label, sobId: group === "sheet" ? null : group, group, stage, machineId: null, machineChanged: false, operatorId: null, toolIds: [], added: true };
    const inGroup = d.map((s, i) => [s, i]).filter(([s]) => s.group === group);
    const before = inGroup.find(([s]) => (group === "sheet" ? s.stage === "convert" : s.stage === "pack"));
    const at = before ? before[1] : inGroup.length ? inGroup[inGroup.length - 1][1] + 1 : d.length;
    return [...d.slice(0, at), step, ...d.slice(at)];
  });
  const remove = (key) => setDraft((d) => d.filter((s) => s.key !== key));

  const save = () => act(
    () => apiClient.put(`/production-planning/${id}`, {
      steps: draft.map((s) => ({
        id: s.id, operation: s.operation, sobId: s.sobId,
        ...(s.machineChanged ? { machineId: s.machineId } : {}), operatorId: s.operatorId, toolIds: s.toolIds,
      })),
    }),
    "Production plan saved", "Plan not saved",
  );
  const createMr = () => act(() => apiClient.post(`/job-card-generate/${id}/mr`, {}), "MR made: it waits on Review", "MR not made");

  const inProduction = !plan.editable;
  const current = inProduction ? 3 : plan.mr ? 2 : 1;
  const steps = [{ step: 1, label: "Planning", status: "open" }, { step: 2, label: "MR made", status: "mr" }, { step: 3, label: "In production", status: "locked" }];
  const viewed = viewedStep ?? current;
  const mayCreateMr = mayChange && !plan.mr && ["draft", "in_planning"].includes(plan.demandStatus);
  const primary = mayChange && changed ? { label: "Save plan", onClick: save, isLoading: busy }
    : mayCreateMr ? { label: "Create MR", onClick: createMr, isLoading: busy } : undefined;
  const missing = plan.warnings ?? [];
  const headline = inProduction ? { color: "green", text: "In production: its Operation Cards keep this plan, in this order." }
    : changed ? { color: "orange", text: "Changed: save the plan to keep it." }
      : missing.length ? { color: "orange", text: `${missing.length} thing${missing.length > 1 ? "s" : ""} to see: ${missing.join(". ")}` }
        : { color: "blue", text: plan.mr ? "Planned, and its MR is made: it goes on from its MR, then Work Orders." : "Planned: create its MR." };
  const products = plan.job.products;
  const customers = [...new Set(products.map((p) => p.clientName))].join(", ");
  const productNames = [...new Set(products.map((p) => p.productName))].join(", ");
  const stepInfo = {
    1: <Text fontSize="sm" color="fg.muted">Arrange its processes, choose each one&apos;s machine and operator, and check what each needs. {plan.own ? "Its own plan is saved." : "It follows its routing until a change is saved."}</Text>,
    2: <Text fontSize="sm" color="fg.muted">{plan.mr ? `${plan.mr.number}: ${String(plan.mr.status).replace(/_/g, " ")}. The plan can still change until it goes to production.` : "Not made yet: Create MR asks all the material the job needs."}</Text>,
    3: <Text fontSize="sm" color="fg.muted">{inProduction ? "Sent to production from Work Orders: the plan is locked." : "Not yet: Work Orders sends it, once its material is ready."}</Text>,
  };

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${plan.number} plan | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={`Production Plan · ${plan.number}`}
        indicator={<span data-testid="plan-status"><IndicatorPill type="job" doc={{ status: plan.status }} /></span>}
        subtitle={[customers, productNames].filter(Boolean).join(" · ")}
        primary={editing ? primary : undefined}
        secondary={!editing && hasPermission("jobcardgenerate_update") && plan.editable ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/production-planning/edit/${id}`) }] : []}
        busy={busy}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }} testId="plan-dashboard">
            <Box data-testid="plan-steps" data-step={current}>
              <StatusFlowStepper steps={steps} currentStep={current} currentStatus={inProduction ? "locked" : plan.mr ? "mr" : "open"}
                onStepClick={(st) => setViewedStep(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewedStep} />
            </Box>
            <Box mt={3} p={3} bg="bg.subtle" borderRadius="md">
              <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={1}>{steps[viewed - 1].label}</Text>
              {stepInfo[viewed]}
            </Box>
            <Box mt={4}><ErpHeadline color={headline.color} testId="plan-headline">{headline.text}</ErpHeadline></Box>
          </ErpCard>

          <ErpCard>
            <ErpSection title="The job" right={mayChange && <Text as="button" type="button" fontSize="sm" color="fg.link" onClick={() => navigate(`/admin/job-card-generate/update/${id}`)} data-testid="edit-job-card">Edit Job Card (paper, cut, press)</Text>}>
              <ErpFields columns={[
                [
                  { label: "Job Card", value: plan.number },
                  { label: "Customer", value: customers },
                  { label: "Product", value: productNames },
                  { label: "Press", value: press?.name ?? "Not chosen" },
                ],
                [
                  { label: "Printing sheets", value: `${formatNumber(plan.job.sheets)} + ${formatNumber(plan.job.wastage)} wastage` },
                  { label: "Sheets from store", value: `${formatNumber(plan.job.paperSheets)} (cut ${plan.job.paperCut})` },
                  { label: "Paper", value: plan.job.paperName },
                  { label: "Job size", value: plan.job.jobSize || "-" },
                ],
              ]} />
            </ErpSection>

            <ErpSection title="Operations, in order" testId="plan-operations"
              right={<Text fontSize="xs" color="fg.subtle">What each needs comes from the Process Master; machines from the Machine master; operators from Employees</Text>}>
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
                          <Tr><Th w="40px">No.</Th><Th>Process</Th><Th>Machine</Th><Th>Operator</Th><Th>Needs before it can start</Th>{mayChange && <Th w="110px" />}</Tr>
                        </Thead>
                        <Tbody>
                          {rows.map((d) => {
                            const s = stepOf(d.key);
                            const no = draft.indexOf(d) + 1;
                            const machineOptions = s?.machineOptions ?? [];
                            const machineId = d.operation === "printing" ? (d.machineChanged ? d.machineId : press ? idOf(press) : null) : d.machineId ?? (s?.machine ? idOf(s.machine) : null);
                            const operators = people.filter((p) => machineId && (p.machineIds ?? []).map(idOf).includes(machineId));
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
                                  {!s ? <Text fontSize="xs" color="fg.subtle">Chosen once the plan is saved</Text> : mayChange && machineOptions.length > 0 ? (
                                    <Select size="xs" aria-label={`${s?.label ?? d.label} machine`} value={machineId ?? ""} placeholder={machineId ? undefined : "Where it normally runs"}
                                      onChange={(e) => set(d.key, { machineId: e.target.value || null, machineChanged: true, operatorId: null })}>
                                      {machineOptions.map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}{m.outside ? " (outside)" : ""}</option>)}
                                    </Select>
                                  ) : (
                                    <Text fontSize="sm" color={s?.machine ? undefined : "orange.600"}>{s?.machine?.name ?? (machineOptions.length ? "Where it normally runs" : "No machine does it (Process Master)")}</Text>
                                  )}
                                </Td>
                                <Td minW="160px">
                                  {mayChange ? (
                                    <Select size="xs" aria-label={`${s?.label ?? d.label} operator`} value={d.operatorId ?? ""} isDisabled={!machineId}
                                      onChange={(e) => set(d.key, { operatorId: e.target.value || null })}>
                                      <option value="">{!machineId ? "Choose the machine first" : operators.length ? "Not chosen" : "No one runs it (Employees)"}</option>
                                      {operators.map((p) => <option key={idOf(p)} value={idOf(p)}>{p.name} · {p.role}</option>)}
                                    </Select>
                                  ) : <Text fontSize="sm">{s?.operator?.name ?? "-"}</Text>}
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

            <ErpSection title="Material for this job">
              <JobCardMaterials jobCardId={id} onChanged={reload} titled={false} />
            </ErpSection>
          </ErpCard>
        </Box>
        <ErpSidebar side="right" testId="plan-connections" groups={[
          { label: "Material", empty: "No MR yet", items: plan.mr ? [{ key: "mr", label: plan.mr.number, sub: String(plan.mr.status).replace(/_/g, " "), to: `/admin/inventory/material-requisition/${idOf(plan.mr)}` }] : [] },
          { label: "Production", empty: "Not in production yet", items: inProduction ? [{ key: "wo", label: `Work Order ${plan.number}`, to: `/admin/manufacturing/jobs/${id}` }] : [] },
        ]} />
      </Flex>
    </Box>
  );
}
