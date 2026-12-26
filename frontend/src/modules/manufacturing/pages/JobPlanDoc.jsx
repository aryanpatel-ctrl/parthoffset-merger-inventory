import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, HStack, IconButton, Input, Link, Select, SimpleGrid, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { usePermission } from "../../../hooks/usePermission";
import { StatusBadge } from "../../../shared/list/StatusParts";
import { CALC_TABS, KIND_WORDS, PLAN_TABS } from "../planWords";
import WorkOrderButton from "../components/WorkOrderButton";
import JobDetails from "../components/JobDetails";
import JobTypeBadge from "../components/JobTypeBadge";
import { JobWholeButton } from "../components/JobWhole";
import PrintJob from "../components/PrintJob";
import { formatDate } from "../../../shared/doc/format.js";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const cell = { size: "xs", h: "1.5rem", fontSize: "0.75rem" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const btn = { height: "1.5rem", fontSize: "0.75rem" };

/** The route as the page edits it: the processes in order, each after the one above it (the server chains them) */
const editable = (steps) => steps.map((s) => ({ seq: s.seq, operation: s.operation, yieldPct: String(s.yieldPct), setupLoss: String(s.setupLoss) }));
const sent = (rows) => rows.map((r, i) => ({ seq: i + 1, operation: r.operation, yieldPct: Number(r.yieldPct), setupLoss: Number(r.setupLoss) }));

/** What of the plan's head the planner may change on a draft */
const headOf = (p) => ({ paperCut: String(p.paperCut ?? ""), extraSheets: String(p.extraSheets ?? 0), trimWaste: p.trimWaste || "" });
const inch = (inches, cm) => (inches ? `${inches} inch${cm ? ` (${cm} cm)` : ""}` : "-");

/**
 * One Job Plan (manufacturing step 1; the owner's PDF "Job sheet to shop floor", page 2): what its completed Job Sheet
 * needs to be made. The job as the old Job Card showed it (owner 2026-12-26): new or repeat, the paper and sheet sizes, the
 * sheets with the extra ones and the paper cut (both the planner's on a draft), trim waste, the two sides, what comes
 * after printing, the products; its Print, its Product-wise Process Excel and the whole job's popup. Its route (a draft's processes in order, moved, added or taken off here; yield and setup
 * loss only when the plant counts losses by step; Save checks it before anything is kept), each step's quantity in and
 * out, and the material lines, each Complete or Incomplete with what is missing named. In house or outside, and the
 * machine or job worker, are chosen when a step starts on the floor (owner 2026-12-24), not here. One button sends it on:
 * Approve (greyed with every reason on hover until nothing blocks it), then Create / Open Work Order. Cancel asks a reason
 */
export default function JobPlanDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [plan, setPlan] = useState(null);
  const [rows, setRows] = useState([]);
  const [notes, setNotes] = useState("");
  const [head, setHead] = useState({ paperCut: "", extraSheets: "", trimWaste: "" });
  const [form, setForm] = useState({ operations: [] });
  const [cancelAsk, setCancelAsk] = useState(false);

  const take = useCallback((p) => {
    setPlan(p);
    setRows(editable(p.steps || []));
    setNotes(p.notes || "");
    setHead(headOf(p));
  }, []);
  const load = useCallback(() => apiClient.get(`/job-plan/${id}`).then((res) => take(res.data)).catch(() => setPlan(false)), [id, take]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiClient.get("/qc-check-lists/form").then((res) => setForm((f) => ({ ...f, operations: res.data?.operations || [] }))).catch(() => {});
  }, [id]);

  const draft = plan?.status === "draft";
  const mayChange = draft && hasPermission("jobcardgenerate_update");
  // Yield and setup loss count only when the plant counts losses by step (Settings › Production); else the Job Sheet's wastage
  const bySteps = plan?.allowance === "steps";
  const dirty = useMemo(() => !!plan && (JSON.stringify(sent(rows)) !== JSON.stringify(sent(editable(plan.steps || []))) || notes !== (plan.notes || "") || JSON.stringify(head) !== JSON.stringify(headOf(plan))), [plan, rows, notes, head]);

  if (plan === false) return <Text p={4} fontSize="sm">This Job Plan could not be read.</Text>;
  if (!plan) return <Skeleton h="200px" m={4} />;

  const setRow = (i, k, v) => setRows((rs) => rs.map((r, x) => (x === i ? { ...r, [k]: v } : r)));
  const move = (i, by) => setRows((rs) => {
    const out = [...rs];
    const [r] = out.splice(i, 1);
    out.splice(i + by, 0, r);
    return out;
  });
  const opLabel = (k) => form.operations.find((o) => o.key === k)?.label || plan.steps.find((s) => s.operation === k)?.label || k;
  const quantityOf = (seq) => plan.steps.find((s) => s.seq === seq);

  const save = async () => {
    const res = await act(() => apiClient.put(`/job-plan/${id}`, { steps: sent(rows), notes, paperCut: Number(head.paperCut), ...(bySteps ? {} : { extraSheets: Number(head.extraSheets) }), trimWaste: head.trimWaste }), `${plan.number} saved`, "Not saved");
    if (res?.data) take(res.data);
  };
  const recalc = async () => {
    const res = await act(() => apiClient.post(`/job-plan/${id}/recalculate`, {}), `${plan.number} worked out again`, "Not worked out");
    if (res?.data) take(res.data);
  };
  const approve = async () => {
    const res = await act(() => apiClient.post(`/job-plan/${id}/approve`, {}), `${plan.number} approved`, "Not approved");
    if (res?.data) take(res.data);
  };

  const job = plan.job || {};
  const paper = job.paper || {};
  const setTop = (k) => (e) => setHead((h) => ({ ...h, [k]: e.target.value }));
  // Against the stock until its Work Order is made (its MR says what is held and issued from then on)
  const stock = plan.stock || null;
  const mayApprove = hasPermission("jobPlan_approve");
  const approveWhy = dirty ? "Save the changes first" : !mayApprove ? "You do not have the right to approve a Job Plan" : (plan.blockers || []).join("\n");

  return (
    <Box data-testid="job-plan-doc">
      <Helmet><title>{`${plan.number} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Job Plan</CustomFormLabel><HStack><CustomInput value={plan.number} isReadOnly /><Box flexShrink={0}><StatusBadge tabs={PLAN_TABS} status={plan.status} /></Box></HStack></FormControl>
            <FormControl><CustomFormLabel>Job Sheet</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/job-sheet-preparation/update/${plan.jobSheetId}`)} data-testid="plan-job-sheet">{plan.jobSheetNumber} (revision {plan.sheetRevision})</Link></FormControl>
            <FormControl><CustomFormLabel>Date</CustomFormLabel><CustomInput value={formatDate(plan.createdAt)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Job</CustomFormLabel><Box pt={1} data-testid="plan-job-type"><JobTypeBadge word={job.jobTypeWord} /></Box></FormControl>
            <FormControl><CustomFormLabel>Materials</CustomFormLabel><Box pt={1}><StatusBadge tabs={CALC_TABS} status={plan.calcStatus} /></Box></FormControl>
            <FormControl><CustomFormLabel>Customer</CustomFormLabel><CustomInput value={job.clientName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Category</CustomFormLabel><CustomInput value={job.categoryName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Paper type</CustomFormLabel><CustomInput value={paper.paperTypeName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Quality</CustomFormLabel><CustomInput value={paper.quality || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>GSM</CustomFormLabel><CustomInput value={paper.gsm ?? "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Mill</CustomFormLabel><CustomInput value={paper.mill || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Paper size</CustomFormLabel><CustomInput value={inch(paper.sizeIn, paper.sizeCm)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Sheet size</CustomFormLabel><CustomInput value={inch(job.sheetSizeIn, job.sheetSizeCm)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Paper cut</CustomFormLabel><CustomInput type={mayChange ? "number" : "text"} min={1} value={head.paperCut} onChange={setTop("paperCut")} isReadOnly={!mayChange} aria-label="Paper cut" data-testid="plan-paper-cut" /></FormControl>
            <FormControl><CustomFormLabel>Machine</CustomFormLabel><CustomInput value={job.machineName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>To make (pcs)</CustomFormLabel><CustomInput value={n(plan.targetQty)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>UPS</CustomFormLabel><CustomInput value={n(plan.ups)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Job sheets</CustomFormLabel><CustomInput value={n(bySteps ? plan.netSheets : plan.grossSheets - plan.extraSheets)} isReadOnly data-testid="plan-job-sheets" /></FormControl>
            {/* Counted by each step's yield and setup loss: the extra comes from the route, not typed here */}
            <FormControl><CustomFormLabel>Extra sheets</CustomFormLabel>
              <CustomInput type={mayChange && !bySteps ? "number" : "text"} min={0} value={bySteps ? n(plan.printingSheets - plan.netSheets) : head.extraSheets} onChange={setTop("extraSheets")} isReadOnly={!mayChange || bySteps} aria-label="Extra sheets" data-testid="plan-extra-sheets" /></FormControl>
            <FormControl><CustomFormLabel>Total job sheets</CustomFormLabel><CustomInput value={n(plan.printingSheets)} isReadOnly data-testid="plan-printing-sheets" /></FormControl>
            <FormControl><CustomFormLabel>Paper sheets</CustomFormLabel><CustomInput value={n(plan.paperSheets)} isReadOnly data-testid="plan-paper-sheets" /></FormControl>
            <FormControl><CustomFormLabel>Trim waste</CustomFormLabel><CustomInput value={head.trimWaste} onChange={setTop("trimWaste")} isReadOnly={!mayChange} maxLength={20} aria-label="Trim waste" data-testid="plan-trim-waste" /></FormControl>
          </SimpleGrid>
        </SectionLayout>

        <JobDetails job={job} />

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Route</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="plan-route" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr>
              <Th {...th}>Step</Th><Th {...th}>Process</Th>{bySteps && <><Th {...th}>Yield %</Th><Th {...th}>Setup loss</Th></>}
              <Th {...th}>Takes</Th><Th {...th}>Gives</Th>{mayChange && <Th {...th} />}
            </Tr></Thead>
            <Tbody>
              {rows.map((r, i) => {
                const q = !dirty ? quantityOf(r.seq) : null;
                return (
                  <Tr key={`${i}-${r.operation}`} data-testid={`route-step-${i + 1}`}>
                    <Td {...td}>{i + 1}</Td>
                    <Td {...td}>{mayChange ? (
                      <Select {...cell} value={r.operation} onChange={(e) => setRow(i, "operation", e.target.value)} aria-label={`Process ${i + 1}`}>
                        {!form.operations.some((o) => o.key === r.operation) && <option value={r.operation}>{opLabel(r.operation)}</option>}
                        {form.operations.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                      </Select>) : opLabel(r.operation)}</Td>
                    {bySteps && <>
                      <Td {...td}>{mayChange ? <Input {...cell} w="4.5rem" type="number" value={r.yieldPct} onChange={(e) => setRow(i, "yieldPct", e.target.value)} aria-label={`Yield ${i + 1}`} /> : r.yieldPct}</Td>
                      <Td {...td}>{mayChange ? <Input {...cell} w="4.5rem" type="number" value={r.setupLoss} onChange={(e) => setRow(i, "setupLoss", e.target.value)} aria-label={`Setup loss ${i + 1}`} /> : r.setupLoss}</Td>
                    </>}
                    <Td {...td}><Tooltip label={q?.how || ""} isDisabled={!q?.how} hasArrow><span>{q ? `${n(q.inQty)} ${q.inUnit || ""}` : "-"}</span></Tooltip></Td>
                    <Td {...td}>{q ? `${n(q.outQty)} ${q.outUnit || ""}` : "-"}</Td>
                    {mayChange && (
                      <Td {...td}><HStack spacing={0}>
                        <IconButton size="xs" variant="ghost" aria-label={`Move step ${i + 1} up`} icon={<span aria-hidden>↑</span>} isDisabled={i === 0} onClick={() => move(i, -1)} />
                        <IconButton size="xs" variant="ghost" aria-label={`Move step ${i + 1} down`} icon={<span aria-hidden>↓</span>} isDisabled={i === rows.length - 1} onClick={() => move(i, 1)} />
                        <IconButton size="xs" variant="ghost" aria-label={`Remove step ${i + 1}`} icon={<span aria-hidden>×</span>} onClick={() => setRows((rs) => rs.filter((_, x) => x !== i))} />
                      </HStack></Td>
                    )}
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        </Box>
        {mayChange && (
          <CustomButton designType={3} style={{ ...btn, marginTop: "0.4rem" }} onClick={() => setRows((rs) => [...rs, { seq: rs.length + 1, operation: form.operations[0]?.key || "packing", yieldPct: "100", setupLoss: "0" }])}>
            + Add step
          </CustomButton>
        )}

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Materials</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="plan-lines" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr><Th {...th}>Material</Th><Th {...th}>Item</Th><Th {...th}>For step</Th><Th {...th}>Quantity</Th>{stock && <><Th {...th}>In stock</Th><Th {...th}>Short</Th></>}<Th {...th}>Worked out</Th><Th {...th}>Status</Th></Tr></Thead>
            <Tbody>
              {(plan.lines || []).map((l, i) => (
                <Tr key={i} data-testid={`plan-line-${i + 1}`}>
                  <Td {...td}>{KIND_WORDS[l.kind] || l.kind}</Td>
                  <Td {...td}>{l.itemName || "-"}</Td>
                  <Td {...td}>{l.stepSeq ? `${l.stepSeq}. ${opLabel(plan.steps.find((s) => s.seq === l.stepSeq)?.operation)}` : "-"}</Td>
                  <Td {...td}>{l.quantity === null ? "-" : `${n(l.quantity)} ${l.unit}`}</Td>
                  {stock && <>
                    <Td {...td} data-testid={`plan-stock-${i + 1}`}>{stock[i] ? `${n(stock[i].inStock)} ${stock[i].unit}` : "-"}</Td>
                    <Td {...td} data-testid={`plan-short-${i + 1}`} color={stock[i]?.short > 0 ? "red.500" : undefined}>{stock[i] && stock[i].short !== null ? (stock[i].short > 0 ? `${n(stock[i].short)} ${stock[i].unit}` : "0") : "-"}</Td>
                  </>}
                  <Td {...td} maxW="28rem">{l.status === "incomplete" ? <Text as="span" color="red.500">{(l.missing || []).join("; ")}</Text> : l.how}</Td>
                  <Td {...td}><StatusBadge tabs={CALC_TABS} status={l.status} /></Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>

        <FormControl mt={4}><CustomFormLabel>Notes</CustomFormLabel>
          <CustomInput value={notes} onChange={(e) => setNotes(e.target.value)} isReadOnly={!mayChange} maxLength={2000} aria-label="Notes" /></FormControl>
      </FormLayout>

      <ButtonsLayout>
        {mayChange && <CustomButton onClick={save} isLoading={busy} isDisabled={!dirty} style={btn} data-testid="plan-save">Save</CustomButton>}
        {mayChange && <CustomButton designType={3} onClick={recalc} isLoading={busy} isDisabled={dirty} style={btn}>Work out again</CustomButton>}
        {draft && (
          <Tooltip label={<Box whiteSpace="pre-line">{approveWhy}</Box>} isDisabled={!approveWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={approve} isLoading={busy} isDisabled={!!approveWhy} style={btn} data-testid="plan-approve">Approve</CustomButton>
          </Tooltip>
        )}
        <PrintJob endpoint={`/job-plan/${id}/pdf`} fileName={`${plan.number}.pdf`} why={draft ? "It is printed once it is approved" : ""} />
        <PrintJob excel endpoint={`/job-plan/${id}/process-excel`} fileName={`Product_Wise_Process_${plan.number}.xlsx`} testId="process-excel">Product-wise Process</PrintJob>
        <JobWholeButton path={`/job-plan/${id}`} />
        {plan.status === "approved" && <WorkOrderButton jobPlanId={id} />}
        {plan.status !== "cancelled" && hasPermission("jobcardgenerate_delete") && <CustomButton designType={3} onClick={() => setCancelAsk(true)} style={btn}>Cancel plan</CustomButton>}
        <CustomButton designType={3} onClick={() => navigate(-1)} style={btn}>Close</CustomButton>
      </ButtonsLayout>

      <ReasonDialog
        isOpen={cancelAsk}
        title={`Cancel ${plan.number}?`}
        prompt="It stays readable; its Job Sheet may then be reopened and planned again. Say why it is cancelled."
        placeholder="e.g. The client changed the size"
        confirmLabel="Cancel with the reason"
        closeLabel="Back"
        colorScheme="red"
        onClose={() => setCancelAsk(false)}
        onConfirm={async (reason) => {
          const res = await act(() => apiClient.post(`/job-plan/${id}/cancel`, { reason }), `${plan.number} cancelled`, "Not cancelled");
          setCancelAsk(false);
          if (res?.data) take(res.data);
        }}
      />
    </Box>
  );
}
