/**
 * The Process Master, one page (owner 2026-11-19: Process Types and Operation Standards folded in; in the Master menu).
 * The list: one row per process, Active and Inactive tabs, a search box, Add process. A process opened shows all of it
 * in one form, saved at once:
 *   1. Basics: its name, where it runs, per printed side (a built-in one's are the platform's; the factory's own change)
 *   2. Needs before it can start: the material types it takes and the tools it needs (printing: paper, ink, a plate)
 *   3. Machines: the machines that run it, outsourced to which job workers, where it normally runs
 *   4. Standard figures: speed, make-ready time and waste, for every plant or one (used where a machine has none)
 *   5. Sub Operations (ERPNext: Operation › Sub Operations): other processes done within it, in order, each with its
 *      Operation Time; Total Operation Time their sum. A new Operation Card takes them; each entry names one
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, Flex, FormControl, FormErrorMessage, HStack, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid,
  Spinner, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import { BiPlus } from "react-icons/bi";
import { useTheme } from "../../../../Admin/context/ThemeContext";
import SearchBar from "../../../../Admin/components/SearchBar";
import { useStyledToast as useToast } from "../../../../hooks/useCustomToast";
import { FiTrash2 } from "react-icons/fi";
import apiClient from "../../../../api/client";
import { CustomButton, CustomFormLabel, CustomMultiSelect } from "../../../../shared/components/forms";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import { EMOJI } from "../../../../utils/partyValidation";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const TABS = {
  active: { label: "Active", color: "#1BC5BD" },
  inactive: { label: "Inactive", color: "#4A5568" },
};
const FIGURES = [
  { key: "speedPerHour", label: "Speed / hour", step: "1" },
  { key: "makeReadyMinutes", label: "Make-ready (min)", step: "0.01" },
  { key: "makeReadyWaste", label: "Make-ready waste", step: "1" },
  { key: "runningWastePct", label: "Running waste %", step: "0.01" },
];
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => (x && typeof x === "object" ? x._id || x.id : x) || "";
const atOf = (a) => `${a?.kind || "factory"}:${idOf(a?.id)}`;
const blankFigure = (plantId = "") => ({ plantId, speedPerHour: "", makeReadyMinutes: "", makeReadyWaste: "", runningWastePct: "", source: "factory", notes: "" });
const namesOf = (list, ids) => ids.map((id) => list.find((x) => idOf(x) === id || x.value === id)?.label || list.find((x) => idOf(x) === id)?.name).filter(Boolean);

// A process's name as the server keeps it: starts with a letter, at most 60 characters, no emoji
const nameIssue = (value) => {
  const name = String(value ?? "").trim();
  if (!name) return "Name is required.";
  if (name.length > 60) return "Maximum 60 characters allowed.";
  if (EMOJI.test(name)) return "Emojis are not allowed.";
  if (!/^[A-Za-z]/.test(name)) return "A process name starts with a letter (e.g. Window patching).";
  return "";
};

// The standard figures, each in the server's range: a message, or "" when the box is fine (a blank box is fine)
const figureIssue = (key, value) => {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (key === "speedPerHour") return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 100000 ? "" : "A whole number from 1 to 1,00,000.";
  if (key === "makeReadyMinutes") return /^\d+(\.\d{1,2})?$/.test(text) && Number(text) <= 1440 ? "" : "0 to 1440 minutes, up to 2 decimals.";
  if (key === "makeReadyWaste") return /^\d+$/.test(text) && Number(text) <= 100000 ? "" : "A whole number from 0 to 1,00,000.";
  if (key === "runningWastePct") return /^\d+(\.\d{1,2})?$/.test(text) && Number(text) <= 100 ? "" : "0 to 100, up to 2 decimals.";
  return "";
};

const formOf = (r) => ({
  code: r.code, builtIn: r.builtIn, label: r.label, description: r.description || "", stage: r.stage, stageLabel: r.stageLabel, perSide: r.perSide, askedWhen: r.askedWhen,
  needsMaterials: r.needsMaterials || [], needsTools: r.needsTools || [], inProcessCheck: !!r.inProcessCheck, waitsForPrevious: !!r.waitsForPrevious, isPress: !!r.isPress, defaultRework: !!r.defaultRework, isCorrectiveOperation: !!r.isCorrectiveOperation, makeReadyReusable: !!r.makeReadyReusable, reusableScope: r.reusableScope || "any", waitMinutes: String(r.waitMinutes || 0),
  // Its QC (owner 2026-12-14, the final flow): the QC template, rework allowed, where it runs, part batches
  qcTemplateId: r.qcTemplate ? idOf(r.qcTemplate) : "", reworkAllowed: r.reworkAllowed !== false, execution: r.execution || "ask", partialTransfer: r.partialTransfer !== false, firstPieceCheck: !!r.firstPieceCheck, firstPieceByQc: !!r.firstPieceByQc,
  // Minimum transfer quantity (owner 2026-12-21): empty, any quantity
  minTransfer: r.minTransfer === null || r.minTransfer === undefined ? "" : String(r.minTransfer),
  subOperations: (r.subOperations || []).map((x) => ({ subOperation: x.subOperation, timeInMins: String(x.timeInMins ?? 0), description: x.description || "" })),
  // What goes with its job work (owner 2026-12-26): a new job work draft starts with these on its challan
  jobWorkSends: (r.jobWorkSends || []).map((x) => ({ description: x.description, quantity: String(x.quantity), unit: x.unit, mustReturn: x.mustReturn !== false })),
  machineIds: r.machines.map(idOf), outsource: r.outsource, jobWorkerIds: r.jobWorkers.map(idOf), normallyAt: atOf(r.normallyAt),
  standards: (r.standards || []).map((f) => ({
    plantId: idOf(f.plantId), source: f.source, notes: f.notes || "",
    ...Object.fromEntries(FIGURES.map(({ key }) => [key, f[key] === null || f[key] === undefined ? "" : String(f[key])])),
  })),
});

/** One process's form: its four sections, saved at once */
function ProcessForm({ row, options, processes, checkLists, reworkBy, canEdit, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(() => formOf(row));
  const [busy, setBusy] = useState(false);
  // Messages under the boxes (nothing is said until Save is pressed)
  const [errors, setErrors] = useState({});
  const clear = (key) => setErrors((e) => (e[key] ? { ...e, [key]: "" } : e));
  const set = (key, value) => { setForm((f) => ({ ...f, [key]: value })); clear(key); };
  // Its machine is chosen on each job (Printing's press, Production Planning): the server says so
  const perJob = row.normallyAt?.kind === "job";
  const nameOf = (list, id) => list.find((x) => idOf(x) === id)?.name || "";
  const places = [
    ...form.machineIds.map((id) => ({ value: `machine:${id}`, label: nameOf(options.machines, id) })),
    ...(form.outsource ? form.jobWorkerIds : []).map((id) => ({ value: `jobWorker:${id}`, label: `${nameOf(options.vendors, id)} (outside)` })),
    ...(form.machineIds.length ? [] : [{ value: "factory:", label: "In the factory" }]),
  ];
  const normallyAt = places.some((p) => p.value === form.normallyAt) ? form.normallyAt : places[0]?.value || "factory:";
  const plantName = (id) => (id ? options.plants.find((p) => idOf(p) === id)?.name || "A plant" : "Every plant");
  const freePlants = [{ id: "", name: "Every plant" }, ...options.plants.map((p) => ({ id: idOf(p), name: p.name }))].filter((p) => !form.standards.some((f) => f.plantId === p.id));
  const setFigure = (i, key, value) => {
    setForm((f) => ({ ...f, standards: f.standards.map((x, j) => (j === i ? { ...x, [key]: value } : x)) }));
    setErrors((e) => (e[`figure_${i}`] || e[`figure_${i}_${key}`] ? { ...e, [`figure_${i}`]: "", [`figure_${i}_${key}`]: "" } : e));
  };

  const save = async () => {
    const found = {};
    // A built-in one may carry the factory's name (blank: the platform's, owner 2026-11-26)
    if ((!row.builtIn || form.label.trim()) && nameIssue(form.label)) found.label = nameIssue(form.label);
    if (form.outsource && !form.jobWorkerIds.length) found.jobWorkerIds = "Choose its job workers: say which job workers do it, or untick Outsource.";
    form.standards.forEach((f, i) => {
      const filled = FIGURES.filter(({ key }) => String(f[key] ?? "").trim());
      if (!filled.length) found[`figure_${i}`] = "Give at least one figure.";
      FIGURES.forEach(({ key }) => { const issue = figureIssue(key, f[key]); if (issue) found[`figure_${i}_${key}`] = issue; });
    });
    // ERPNext Operation's checks: each sub operation once, never the process itself, its time 0 or more
    const seenSubs = new Set();
    form.subOperations.forEach((x, i) => {
      if (!x.subOperation) found[`sub_${i}`] = "Choose its Operation.";
      else if (seenSubs.has(x.subOperation)) found[`sub_${i}`] = `The operation ${processes.find((p) => p.code === x.subOperation)?.label || x.subOperation} can not add multiple times.`;
      else if (!/^\d+(\.\d{1,2})?$/.test(String(x.timeInMins ?? "").trim() || "0")) found[`sub_${i}`] = "Operation Time is 0 or more minutes, up to 2 decimals.";
      seenSubs.add(x.subOperation);
    });
    form.jobWorkSends.forEach((x, i) => {
      if (x.description.trim().length < 2) found[`send_${i}`] = "Say what goes (at least 2 characters).";
      else if (!(Number(x.quantity) > 0)) found[`send_${i}`] = "How many is a number above 0.";
    });
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    setBusy(true);
    try {
      const [kind, id] = (perJob ? "job:" : normallyAt).split(":");
      const res = await apiClient.put(`/process-master/${row.code}`, {
        ...(row.builtIn ? (form.label.trim() !== row.label ? { label: form.label.trim() } : {}) : { label: form.label, perSide: form.perSide }),
        ...(form.description.trim() !== (row.description || "") ? { description: form.description.trim() || null } : {}),
        needsMaterials: form.needsMaterials, needsTools: form.needsTools, inProcessCheck: form.inProcessCheck, waitsForPrevious: form.waitsForPrevious,
        qcTemplateId: form.qcTemplateId || null, reworkAllowed: form.reworkAllowed, execution: form.execution, partialTransfer: form.partialTransfer, firstPieceCheck: form.firstPieceCheck, firstPieceByQc: form.firstPieceByQc,
        ...(form.partialTransfer ? { minTransfer: form.minTransfer.trim() === "" ? null : Number(form.minTransfer) } : {}),
        // The two flags only when changed (untouched, the platform's default stays)
        ...(form.isPress !== !!row.isPress ? { isPress: form.isPress } : {}),
        ...(form.defaultRework !== !!row.defaultRework ? { defaultRework: form.defaultRework } : {}),
        ...(form.isCorrectiveOperation !== !!row.isCorrectiveOperation ? { isCorrectiveOperation: form.isCorrectiveOperation } : {}),
        ...(form.makeReadyReusable !== !!row.makeReadyReusable ? { makeReadyReusable: form.makeReadyReusable } : {}),
        ...(form.reusableScope !== (row.reusableScope || "any") ? { reusableScope: form.reusableScope } : {}),
        ...(Number(form.waitMinutes || 0) !== (row.waitMinutes || 0) ? { waitMinutes: Number(form.waitMinutes || 0) } : {}),
        machineIds: form.machineIds, jobWorkerIds: form.outsource ? form.jobWorkerIds : [], normallyAt: { kind, id: id || null },
        standards: form.standards.map((f) => ({ ...f, plantId: f.plantId || null })),
        subOperations: form.subOperations.map((x) => ({ subOperation: x.subOperation, timeInMins: Number(x.timeInMins || 0), description: x.description.trim() || null })),
        jobWorkSends: form.jobWorkSends.map((x) => ({ description: x.description.trim(), quantity: Number(x.quantity), unit: x.unit.trim() || "Nos", mustReturn: x.mustReturn })),
      });
      onSaved(res?.data, res?.message);
    } catch (error) {
      toast({ title: `${row.label} not saved`, description: error?.message, status: "error", duration: 7000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  const section = (title, hint, children) => (
    <Box mb={5}>
      <Text fontSize="sm" fontWeight="600" color="#4C585B">{title}</Text>
      {hint && <Text fontSize="xs" color="gray.500" mb={2}>{hint}</Text>}
      {children}
    </Box>
  );

  return (
    <Modal isOpen onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid={`process-form-${row.code}`}>
        <ModalHeader fontSize="md">{canEdit ? `${row.label}` : `${row.label} (read only)`}</ModalHeader>
        <ModalCloseButton isDisabled={busy} />
        <ModalBody>
          {section("1. Basics", row.builtIn ? `A built-in process: give it the factory's name (blank: ${row.platformLabel || row.label}); where it runs is the platform's.` : "Where it runs stays once it is made (routings and jobs keep it).",
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
              <FormControl isInvalid={!!errors.label}>
                <CustomFormLabel>Operation</CustomFormLabel>
                <Input size="sm" aria-label="Name" value={form.label} maxLength={60} placeholder={row.platformLabel || ""} isReadOnly={!canEdit} onChange={(e) => set("label", e.target.value)} />
                {errors.label && <FormErrorMessage>{errors.label}</FormErrorMessage>}
              </FormControl>
              <FormControl>
                <CustomFormLabel>Runs</CustomFormLabel>
                <Text fontSize="sm" mt={1}>{form.stageLabel}</Text>
              </FormControl>
              <FormControl>
                <CustomFormLabel>Per printed side</CustomFormLabel>
                <Checkbox size="sm" mt={1} isChecked={form.perSide} isDisabled={row.builtIn || !canEdit || form.stage !== "sheet"} onChange={(e) => set("perSide", e.target.checked)}>Runs on each side</Checkbox>
              </FormControl>
              {/* ERPNext Operation's Description (0214) */}
              <FormControl gridColumn={{ md: "span 3" }}>
                <CustomFormLabel>Description</CustomFormLabel>
                <Textarea size="sm" rows={2} aria-label="Description" value={form.description} maxLength={1000} isReadOnly={!canEdit} onChange={(e) => set("description", e.target.value)} />
              </FormControl>
              {row.builtIn && <Text fontSize="xs" color="gray.500" gridColumn={{ md: "span 3" }}>Asked on a job when {form.askedWhen}.{row.platformLabel && row.platformLabel !== row.label ? ` Built in as ${row.platformLabel}.` : ""}{row.staysOn ? ` It stays on the list: ${row.staysOn}.` : ""}</Text>}
            </SimpleGrid>)}

          {section("2. Needs before it can start", "An operation starts only when what it needs is with the job (Production Planning and the Operation Cards check it).",
            <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
              <FormControl data-testid="process-needs-materials">
                <CustomFormLabel>Materials</CustomFormLabel>
                <CustomMultiSelect placeholder="No material" value={form.needsMaterials} options={options.materialTypes || []} isReadOnly={!canEdit} hideSelectAll
                  onChange={(v) => set("needsMaterials", Array.isArray(v) ? v.filter(Boolean) : [])} />
              </FormControl>
              <FormControl data-testid="process-needs-tools">
                <CustomFormLabel>Tools</CustomFormLabel>
                <CustomMultiSelect placeholder="No tool" value={form.needsTools} options={options.toolTypes || []} isReadOnly={!canEdit} hideSelectAll
                  onChange={(v) => set("needsTools", Array.isArray(v) ? v.filter(Boolean) : [])} />
              </FormControl>
              {/* Owner 2026-11-21 (ERPNext: the operation's Quality Inspection Required): what it gives waits for an accepted check */}
              <FormControl gridColumn={{ md: "span 2" }} data-testid="process-in-process-check">
                <Checkbox size="sm" isChecked={form.inProcessCheck} isDisabled={!canEdit} onChange={(e) => set("inProcessCheck", e.target.checked)}>In-process check required</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>
                  {checkLists === null ? "Once it gives something, its Operation Card waits for an in-process quality check; the next step starts after the check is accepted."
                    : checkLists.some((l) => l.operation === row.code && l.active !== false)
                      ? `Once it gives something, its Operation Card waits for its check (${checkLists.filter((l) => l.operation === row.code).map((l) => l.name).join(", ")}); the next step starts after the check is accepted.`
                      : "Once it gives something, QC counts what passed and failed; the next step takes only what QC accepted."}
                </Text>
              </FormControl>
              {/* Owner 2026-12-14 (the final flow): the QC template its QC reads, and whether QC may send pieces to rework */}
              {form.inProcessCheck && (
                <>
                  <FormControl data-testid="process-qc-template">
                    <CustomFormLabel>QC template</CustomFormLabel>
                    <Select size="sm" aria-label="QC template" value={form.qcTemplateId} isDisabled={!canEdit} onChange={(e) => set("qcTemplateId", e.target.value)}>
                      <option value="">The check list that fits the product</option>
                      {(options.qcTemplates || []).filter((t) => t.operation === row.code || idOf(t) === form.qcTemplateId).map((t) => <option key={idOf(t)} value={idOf(t)}>{t.name}</option>)}
                      {row.qcTemplate && !row.qcTemplate.active && idOf(row.qcTemplate) === form.qcTemplateId && <option value={form.qcTemplateId}>{row.qcTemplate.name} (inactive)</option>}
                    </Select>
                    <Text fontSize="xs" color="gray.500" mt={1}>Its QC marks each parameter Pass or Defect. Templates: Master › QC Templates.</Text>
                  </FormControl>
                  <FormControl data-testid="process-rework-allowed">
                    <Checkbox size="sm" mt={6} isChecked={form.reworkAllowed} isDisabled={!canEdit} onChange={(e) => set("reworkAllowed", e.target.checked)}>Rework allowed</Checkbox>
                    <Text fontSize="xs" color="gray.500" mt={1}>{form.reworkAllowed ? "QC may send pieces to rework." : "QC accepts, rejects or holds; no rework."}</Text>
                  </FormControl>
                </>
              )}
              <FormControl data-testid="process-execution">
                <CustomFormLabel>In house or outward</CustomFormLabel>
                <Select size="sm" aria-label="In house or outward" value={form.execution} isDisabled={!canEdit} onChange={(e) => set("execution", e.target.value)}>
                  {(options.executions || [{ value: "ask", label: "Ask on each job" }]).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                </Select>
              </FormControl>
              <FormControl data-testid="process-partial-transfer">
                <Checkbox size="sm" mt={6} isChecked={form.partialTransfer} isDisabled={!canEdit} onChange={(e) => set("partialTransfer", e.target.checked)}>Transfer in part batches</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>{form.partialTransfer ? "Accepted output goes to the next step batch by batch." : "Its output goes on only once the step is completed."}</Text>
              </FormControl>
              {/* Owner 2026-12-21 (plan.txt step 3): a part batch sends at least this much; the last one, once completed, may be less */}
              <FormControl data-testid="process-min-transfer" isInvalid={form.minTransfer.trim() !== "" && !(Number(form.minTransfer) > 0)}>
                <CustomFormLabel>Minimum transfer quantity</CustomFormLabel>
                <Input size="sm" type="number" min={0} step="any" value={form.partialTransfer ? form.minTransfer : ""} placeholder={form.partialTransfer ? "Any quantity" : "Sent once completed"}
                  isDisabled={!canEdit || !form.partialTransfer} onChange={(e) => set("minTransfer", e.target.value)} aria-label="Minimum transfer quantity" />
                <Text fontSize="xs" color="gray.500" mt={1}>{form.partialTransfer ? "In the step's output unit (sheets or pieces). Its last batch, once completed, may be less." : "Part batches are off."}</Text>
              </FormControl>
              {/* Owner 2026-12-20 (plan.txt rule 6): QC passes a first piece before the run gives good output */}
              <FormControl data-testid="process-first-piece">
                <Checkbox size="sm" mt={6} isChecked={form.firstPieceCheck} isDisabled={!canEdit} onChange={(e) => set("firstPieceCheck", e.target.checked)}>First-piece QC</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>{form.firstPieceCheck ? "QC passes the first piece before the run's good output is entered." : "The run starts without a first-piece check."}</Text>
              </FormControl>
              {/* Owner 2026-12-26 (the operator's phone link): the operator checks the first sheet; QC passes it too when ticked */}
              <FormControl data-testid="process-first-piece-by-qc">
                <Checkbox size="sm" mt={6} isChecked={form.firstPieceByQc} isDisabled={!canEdit} onChange={(e) => set("firstPieceByQc", e.target.checked)}>QC must approve the first sheet</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>{form.firstPieceByQc ? "The operator's phone check waits until QC passes the first sheet." : "The operator's own check on the phone is enough to run."}</Text>
              </FormControl>
              {/* Owner 2026-12-13 (the workflow PDF's sequential route): it starts only once the step before it is finished */}
              <FormControl gridColumn={{ md: "span 2" }} data-testid="process-waits-for-previous">
                <Checkbox size="sm" isChecked={form.waitsForPrevious} isDisabled={!canEdit} onChange={(e) => set("waitsForPrevious", e.target.checked)}>Waits for the step before to finish</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>{form.waitsForPrevious ? "It starts only once the step before it is completed." : "It starts on what the step before has given so far (steps overlap)."}</Text>
              </FormControl>
              {/* Owner 2027-01-01: ink or coating dries before the next process may start on it */}
              <FormControl gridColumn={{ md: "span 2" }} data-testid="process-wait">
                <CustomFormLabel>Drying time before the next process (minutes)</CustomFormLabel>
                <Input size="sm" type="number" min={0} max={10080} maxW="160px" value={form.waitMinutes} isDisabled={!canEdit} onChange={(e) => set("waitMinutes", e.target.value)} aria-label="Drying time" />
              </FormControl>
              {/* Owner 2027-01-01: its Make Ready may set up with reusable waste (waste sheets still good for a setting) */}
              <FormControl gridColumn={{ md: "span 2" }} data-testid="process-make-ready-reusable">
                <Checkbox size="sm" isChecked={form.makeReadyReusable} isDisabled={!canEdit} onChange={(e) => set("makeReadyReusable", e.target.checked)}>Make Ready may use reusable waste</Checkbox>
                {form.makeReadyReusable && (
                  <Select size="sm" mt={1} maxW="360px" value={form.reusableScope} isDisabled={!canEdit} onChange={(e) => set("reusableScope", e.target.value)} aria-label="Whose reusable waste" data-testid="process-reusable-scope">
                    <option value="job">Of its own job only</option>
                    <option value="product">Of its own job, or another job of the same product</option>
                    <option value="any">Of any job on the same sheet and board</option>
                  </Select>
                )}
              </FormControl>
              {/* Owner 2026-11-30 (MANUFACTURING-16): the two Process Master flags the floor's rules read */}
              <FormControl data-testid="process-is-press">
                <Checkbox size="sm" isChecked={form.isPress} isDisabled={!canEdit} onChange={(e) => set("isPress", e.target.checked)}>The press</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>A tool for a step after it (a die, a block, a coating plate) may still be made while it runs: the job is sent on with a warning, not stopped.</Text>
              </FormControl>
              <FormControl data-testid="process-default-rework">
                <Checkbox size="sm" isChecked={form.defaultRework} isDisabled={!canEdit} onChange={(e) => set("defaultRework", e.target.checked)}>Reworks rejected finished goods</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>
                  {form.defaultRework && reworkBy && reworkBy.code !== row.code ? `Only one process does: saving takes it off ${reworkBy.label}.`
                    : "Rejected finished goods of a job go back to this step when no other step is named. Only one process does."}
                </Text>
              </FormControl>
              {/* ERPNext Operation › Is Corrective Operation */}
              <FormControl data-testid="process-corrective">
                <Checkbox size="sm" isChecked={form.isCorrectiveOperation} isDisabled={!canEdit} onChange={(e) => set("isCorrectiveOperation", e.target.checked)}>Is Corrective Operation</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>It may rework another step: offered on an Operation Card&apos;s Corrective card (a step&apos;s own process always is).</Text>
              </FormControl>
            </SimpleGrid>)}

          {section("3. Machines", perJob ? `${row.label}'s press is chosen for each job (Production Planning).` : null,
            <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
              <FormControl data-testid="process-machines">
                <CustomFormLabel>Machines that do it</CustomFormLabel>
                <CustomMultiSelect placeholder="No machine" value={form.machineIds} options={options.machines.map((m) => ({ value: idOf(m), label: m.name }))} isReadOnly={!canEdit} hideSelectAll
                  onChange={(v) => set("machineIds", Array.isArray(v) ? v.filter(Boolean) : [])} />
              </FormControl>
              <FormControl>
                <CustomFormLabel>Default Workstation</CustomFormLabel>
                {perJob ? <Text fontSize="sm" mt={1}>Chosen per job</Text> : (
                  <Select size="sm" aria-label="Normally done at" value={normallyAt} isDisabled={!canEdit || places.length < 2} onChange={(e) => set("normallyAt", e.target.value)}>
                    {places.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </Select>
                )}
              </FormControl>
              <FormControl>
                <Checkbox size="sm" aria-label="Outsource" isChecked={form.outsource} isDisabled={!canEdit} onChange={(e) => { set("outsource", e.target.checked); clear("jobWorkerIds"); }}>Outsourced to job workers</Checkbox>
              </FormControl>
              {form.outsource && (
                <FormControl data-testid="process-job-workers" isInvalid={!!errors.jobWorkerIds}>
                  <CustomFormLabel>Job workers</CustomFormLabel>
                  <CustomMultiSelect placeholder="Select Job Workers" value={form.jobWorkerIds} options={options.vendors.map((v) => ({ value: idOf(v), label: v.name }))} isReadOnly={!canEdit} hideSelectAll
                    onChange={(v) => set("jobWorkerIds", Array.isArray(v) ? v.filter(Boolean) : [])} />
                  {errors.jobWorkerIds && <FormErrorMessage>{errors.jobWorkerIds}</FormErrorMessage>}
                </FormControl>
              )}
            </SimpleGrid>)}

          {section("4. Standard figures", "Used where a machine has no figure of its own: for every plant, or one plant (a plant's row comes first).",
            <Box overflowX="auto">
              <Table size="sm" data-testid="process-standards">
                <Thead><Tr><Th>Plant</Th>{FIGURES.map((f) => <Th key={f.key} isNumeric>{f.label}</Th>)}<Th>Source</Th>{canEdit && <Th />}</Tr></Thead>
                <Tbody>
                  {form.standards.map((f, i) => (
                    <Fragment key={f.plantId || "every"}><Tr data-testid={`standard-${f.plantId || "every"}`}>
                      <Td whiteSpace="nowrap">{plantName(f.plantId)}</Td>
                      {FIGURES.map(({ key, label, step }) => (
                        <Td key={key} isNumeric>
                          <Input size="xs" type="number" min="0" step={step} textAlign="right" w="90px" aria-label={`${plantName(f.plantId)} ${label}`} value={f[key]} isReadOnly={!canEdit} isInvalid={!!errors[`figure_${i}_${key}`] || !!errors[`figure_${i}`]} onChange={(e) => setFigure(i, key, e.target.value)} />
                          {errors[`figure_${i}_${key}`] && <Text fontSize="10px" color="red.500" mt={0.5} maxW="90px" whiteSpace="normal">{errors[`figure_${i}_${key}`]}</Text>}
                        </Td>
                      ))}
                      <Td>
                        <Select size="xs" w="110px" aria-label={`${plantName(f.plantId)} source`} value={f.source} isDisabled={!canEdit} onChange={(e) => setFigure(i, "source", e.target.value)}>
                          {(options.sources || []).map((s) => <option key={s} value={s}>{s === "factory" ? "Factory's" : "Estimate"}</option>)}
                        </Select>
                      </Td>
                      {canEdit && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label={`Remove ${plantName(f.plantId)} figures`} onClick={() => { set("standards", form.standards.filter((_, j) => j !== i)); setErrors({}); }} /></Td>}
                    </Tr>
                    {errors[`figure_${i}`] && <Tr><Td colSpan={7} py={0}><Text fontSize="xs" color="red.500">{plantName(f.plantId)}: {errors[`figure_${i}`]}</Text></Td></Tr>}
                    </Fragment>
                  ))}
                  {!form.standards.length && <Tr><Td colSpan={7}><Text fontSize="sm" color="gray.500">No standard figures: the machine&apos;s own are used, else the platform&apos;s estimate.</Text></Td></Tr>}
                </Tbody>
              </Table>
              {canEdit && freePlants.length > 0 && (
                <Select size="xs" mt={2} w="16rem" value="-" aria-label="Add figures for" onChange={(e) => e.target.value !== "-" && set("standards", [...form.standards, blankFigure(e.target.value === "every" ? "" : e.target.value)])}>
                  <option value="-">+ Add figures for…</option>
                  {freePlants.map((p) => <option key={p.id || "every"} value={p.id || "every"}>{p.name}</option>)}
                </Select>
              )}
            </Box>)}

          {section("5. Sub Operations", "Other processes done within this one, in order (ERPNext: Sub Operations). A new Operation Card takes them: each entry names its sub operation, and the last one's quantity is the step's good.",
            <Box overflowX="auto" data-testid="process-sub-operations">
              <Table size="sm">
                <Thead><Tr><Th isNumeric w="3rem">No.</Th><Th>Operation</Th><Th isNumeric>Operation Time (min)</Th><Th>Description</Th>{canEdit && <Th />}</Tr></Thead>
                <Tbody>
                  {form.subOperations.map((x, i) => (
                    <Fragment key={i}>
                      <Tr>
                        <Td isNumeric>{i + 1}</Td>
                        <Td>
                          <Select size="xs" minW="12rem" aria-label={`Sub operation ${i + 1}`} value={x.subOperation} isDisabled={!canEdit} isInvalid={!!errors[`sub_${i}`]}
                            onChange={(e) => { set("subOperations", form.subOperations.map((y, j) => (j === i ? { ...y, subOperation: e.target.value } : y))); clear(`sub_${i}`); }}>
                            <option value="">Choose an operation</option>
                            {processes.filter((p) => p.code !== row.code && (p.status === 1 || p.code === x.subOperation)).map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
                          </Select>
                        </Td>
                        <Td isNumeric><Input size="xs" type="number" min="0" step="0.01" w="90px" textAlign="right" aria-label={`Sub operation ${i + 1} time`} value={x.timeInMins} isReadOnly={!canEdit}
                          onChange={(e) => { set("subOperations", form.subOperations.map((y, j) => (j === i ? { ...y, timeInMins: e.target.value } : y))); clear(`sub_${i}`); }} /></Td>
                        <Td><Input size="xs" minW="12rem" maxLength={1000} aria-label={`Sub operation ${i + 1} description`} value={x.description} isReadOnly={!canEdit}
                          onChange={(e) => set("subOperations", form.subOperations.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} /></Td>
                        {canEdit && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label={`Remove sub operation ${i + 1}`} onClick={() => { set("subOperations", form.subOperations.filter((_, j) => j !== i)); setErrors({}); }} /></Td>}
                      </Tr>
                      {errors[`sub_${i}`] && <Tr><Td colSpan={5} py={0}><Text fontSize="xs" color="red.500">Row {i + 1}: {errors[`sub_${i}`]}</Text></Td></Tr>}
                    </Fragment>
                  ))}
                  {!form.subOperations.length && <Tr><Td colSpan={5}><Text fontSize="sm" color="gray.500">No sub operations: an entry is for the whole operation.</Text></Td></Tr>}
                </Tbody>
              </Table>
              <Flex justify="space-between" align="center" mt={2}>
                {canEdit ? <CustomButton variant="outline" style={small} onClick={() => set("subOperations", [...form.subOperations, { subOperation: "", timeInMins: "0", description: "" }])}>Add Row</CustomButton> : <span />}
                <Text fontSize="xs" color="gray.600" data-testid="process-total-operation-time">Total Operation Time: {Math.round(form.subOperations.reduce((t, x) => t + (Number(x.timeInMins) || 0), 0) * 100) / 100} min</Text>
              </Flex>
            </Box>)}

          {section("6. Goes with job work", "What goes to the job worker with this process's sheets besides its material and tools: an approved sample, a colour proof, a cutting guide. Each new job work draft of it starts with these on its challan; changed there for one job.",
            <Box overflowX="auto" data-testid="process-job-work-sends">
              <Table size="sm">
                <Thead><Tr><Th isNumeric w="3rem">No.</Th><Th>What goes</Th><Th isNumeric>How many</Th><Th>Unit</Th><Th>Comes back</Th>{canEdit && <Th />}</Tr></Thead>
                <Tbody>
                  {form.jobWorkSends.map((x, i) => {
                    const put = (k, v) => { set("jobWorkSends", form.jobWorkSends.map((y, j) => (j === i ? { ...y, [k]: v } : y))); clear(`send_${i}`); };
                    return (
                      <Fragment key={i}>
                        <Tr>
                          <Td isNumeric>{i + 1}</Td>
                          <Td><Input size="xs" minW="14rem" maxLength={200} placeholder="Approved sample, colour proof…" aria-label={`Goes with job work ${i + 1}`} value={x.description} isReadOnly={!canEdit} isInvalid={!!errors[`send_${i}`]} onChange={(e) => put("description", e.target.value)} /></Td>
                          <Td isNumeric><Input size="xs" type="number" min="0" step="any" w="80px" textAlign="right" aria-label={`Goes with job work ${i + 1} how many`} value={x.quantity} isReadOnly={!canEdit} onChange={(e) => put("quantity", e.target.value)} /></Td>
                          <Td><Input size="xs" w="80px" maxLength={20} aria-label={`Goes with job work ${i + 1} unit`} value={x.unit} isReadOnly={!canEdit} onChange={(e) => put("unit", e.target.value)} /></Td>
                          <Td><Checkbox size="sm" isChecked={x.mustReturn} isDisabled={!canEdit} onChange={(e) => put("mustReturn", e.target.checked)} aria-label={`Goes with job work ${i + 1} comes back`} /></Td>
                          {canEdit && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label={`Remove goes with job work ${i + 1}`} onClick={() => { set("jobWorkSends", form.jobWorkSends.filter((_, j) => j !== i)); setErrors({}); }} /></Td>}
                        </Tr>
                        {errors[`send_${i}`] && <Tr><Td colSpan={6} py={0}><Text fontSize="xs" color="red.500">Row {i + 1}: {errors[`send_${i}`]}</Text></Td></Tr>}
                      </Fragment>
                    );
                  })}
                  {!form.jobWorkSends.length && <Tr><Td colSpan={6}><Text fontSize="sm" color="gray.500">Nothing besides its material and tools.</Text></Td></Tr>}
                </Tbody>
              </Table>
              {canEdit && form.jobWorkSends.length < 20 && <CustomButton variant="outline" style={small} mt={2} onClick={() => set("jobWorkSends", [...form.jobWorkSends, { description: "", quantity: "1", unit: "Nos", mustReturn: true }])} data-testid="process-job-work-send-add">Add Row</CustomButton>}
            </Box>)}
        </ModalBody>
        <ModalFooter gap={2}>
          <CustomButton variant="outline" style={main} onClick={onClose} isDisabled={busy}>{canEdit ? "Cancel" : "Close"}</CustomButton>
          {canEdit && <CustomButton style={main} onClick={save} isLoading={busy}>Save</CustomButton>}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default function ProcessMaster() {
  const toast = useToast();
  const { getStyles } = useTheme();
  const { hasPermission } = usePermission();
  const canEdit = hasPermission("machine_update");
  const canAdd = hasPermission("machine_create");
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("active");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(null);
  const [addError, setAddError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => apiClient.get("/process-master?all=1").then((res) => setData(res?.data))
    .catch((error) => toast({ title: "Processes not loaded", description: error?.message, status: "error", duration: 7000, isClosable: true })), [toast]);
  useEffect(() => { load(); }, [load]);
  // The in-process QC Check Lists (what a ticked process's check uses); none readable: no hint
  const [checkLists, setCheckLists] = useState(null);
  useEffect(() => { apiClient.get("/qc-check-lists?stage=in_process").then((res) => setCheckLists(Array.isArray(res?.data) ? res.data : null)).catch(() => setCheckLists(null)); }, []);

  const rows = useMemo(() => (data?.rows || []).filter((r) => (tab === "active" ? r.status === 1 : r.status !== 1) && (!q.trim() || r.label.toLowerCase().includes(q.trim().toLowerCase()))), [data, tab, q]);
  const tabs = { active: { ...TABS.active, label: `Active (${(data?.rows || []).filter((r) => r.status === 1).length})` }, inactive: { ...TABS.inactive, label: `Inactive (${(data?.rows || []).filter((r) => r.status !== 1).length})` } };
  const saved = (row, words) => {
    toast({ title: "Saved", description: words || `${row.label} is saved.`, status: "success", duration: 4000, isClosable: true });
    setOpen(null);
    load();
  };
  const addProcess = async () => {
    const issue = nameIssue(adding?.label);
    if (issue) { setAddError(issue); return; }
    setBusy(true);
    try {
      const res = await apiClient.post("/process-master", { ...adding, label: adding.label.trim() });
      setAdding(null);
      await load();
      setOpen(res?.data);
      toast({ title: "Process added", description: res?.message || `${res?.data?.label} is added.`, status: "success", duration: 6000, isClosable: true });
    } catch (error) {
      // A refusal of the name (used, a built-in one, how it starts) is said under the box
      const message = String(error?.message || "");
      if (/already exists|built-in process type|starts with a letter|process type.s name/i.test(message)) setAddError(message);
      else toast({ title: "Not added", description: message, status: "error", duration: 7000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = async (r, status, reason) => {
    try {
      const res = await apiClient.post(`/process-master/${r.code}/status`, { status, ...(reason ? { reason } : {}) });
      toast({ title: status === 1 ? "Made active" : "Made inactive", description: res?.message || `${r.label} is ${status === 1 ? "active" : "inactive"}.`, status: "success", duration: 4000, isClosable: true });
      load();
    } catch (error) {
      toast({ title: "Not changed", description: error?.message, status: "error", duration: 7000, isClosable: true });
    }
  };
  const options = data?.options;
  const needsWords = (r) => [...namesOf(options?.materialTypes || [], r.needsMaterials || []), ...namesOf(options?.toolTypes || [], r.needsTools || []), ...(r.inProcessCheck ? ["In-process check"] : []), ...(r.waitsForPrevious ? ["Waits for the step before"] : [])].join(", ") || "-";
  const speedOf = (r) => {
    const every = (r.standards || []).find((f) => !f.plantId) || (r.standards || [])[0];
    return every?.speedPerHour ? `${every.speedPerHour} ${every.speedUnit}/h` : "-";
  };

  return (
    <VStack w="100%" h="100%" minH="0" py={1} spacing={2} align="stretch">
      <Helmet><title>Process Master | Parthoffset</title></Helmet>
      {/* The toolbar of the other master lists: the search box, the tabs right after it, Create at the right */}
      <Flex direction={{ base: "column", md: "row" }} w="100%" justify="space-between" align="center" gap={2}>
        <HStack spacing={2} wrap="wrap" flex={1}>
          <SearchBar query={q} setQuery={setQ} showStatus={false} onlySearch />
          <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="process-tabs" />
        </HStack>
        {canAdd && (
          <CustomButton
            designType={1} variant="outline" rightIcon={<BiPlus />} size="xs" color="white" style={{ paddingRight: 15, paddingLeft: 15 }}
            background="#275B9B" border="1px solid #ECF4FF" borderRadius="md" _hover={{ color: "#275B9B", background: "white", border: "1px solid #275B9B" }}
            onClick={() => { setAddError(""); setAdding({ label: "", stage: "piece", perSide: false }); }}
          >Add process</CustomButton>
        )}
      </Flex>
      <Text fontSize="xs" color="gray.500" w="100%">Each process of a job: what it is, what it needs before it can start, which machines run it, and its standard figures. Open one to see or change all of it.</Text>
      {!data ? <Spinner size="sm" /> : (
        <Box overflowX="auto" w="100%">
          <Table {...getStyles("table")} fontSize="11px" minW="100%" data-testid="process-master">
            <Thead bg="#E8F0FE">
              <Tr>{["Process", "Runs", "Needs", "Machines", "Outsourced to", "Standard speed", "Kind", "Process Status", "Actions"].map((h) => <Th key={h} {...getStyles(["table", "th"])} textAlign="left" px={2}>{h}</Th>)}</Tr>
            </Thead>
            <Tbody>
              {rows.map((r) => (
                <Tr key={r.code} data-testid={`process-${r.code}`}>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} fontWeight="semibold" whiteSpace="nowrap">{r.label}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2}>{r.stageLabel}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} maxW="14rem" whiteSpace="normal">{needsWords(r)}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} maxW="14rem" whiteSpace="normal">{r.normallyAt?.kind === "job" ? "Chosen per job" : r.machines.map((m) => m.name).join(", ") || "-"}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} maxW="12rem" whiteSpace="normal">{r.jobWorkers.map((v) => v.name).join(", ") || "-"}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} whiteSpace="nowrap">{speedOf(r)}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2}>{r.builtIn ? "Built in" : "Own"}</Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2}><StatusBadge tabs={TABS} status={r.status === 1 ? "active" : "inactive"} /></Td>
                  <Td {...getStyles(["table", "td"])} fontSize="11px" textAlign="left" py={2} px={2} whiteSpace="nowrap">
                    <CustomButton variant="outline" style={small} onClick={() => setOpen(r)} aria-label={`${canEdit && r.status === 1 ? "Edit" : "View"} ${r.label}`}>{canEdit && r.status === 1 ? "Edit" : "View"}</CustomButton>
                    {canEdit && !(r.builtIn && r.staysOn) && (
                      r.status === 1 ? (
                        <CustomAlertDialog
                          button={<CustomButton ml={1} variant="outline" style={small}>Deactivate</CustomButton>}
                          title={`Deactivate ${r.label}`}
                          description={`${r.label} will no longer be offered for new work. Jobs that have it keep it.`}
                          confirmFunction={(reason) => setStatus(r, 0, reason)}
                          confirmButton="Deactivate"
                          cancelButton="Close"
                          moduleName="processType"
                          deactivating
                          confirmColorScheme="blue"
                        />
                      ) : <CustomButton ml={1} variant="outline" style={small} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
                    )}
                  </Td>
                </Tr>
              ))}
              {!rows.length && <Tr><Td colSpan={9} {...getStyles(["table", "td"])} fontSize="11px" py={10}><Text fontSize="sm" color="gray.500">No process here.</Text></Td></Tr>}
            </Tbody>
          </Table>
        </Box>
      )}

      {open && options && <ProcessForm row={open} options={options} processes={data?.rows || []} checkLists={checkLists} reworkBy={(data?.rows || []).find((r) => r.defaultRework && r.status === 1)} canEdit={canEdit && open.status === 1} onClose={() => setOpen(null)} onSaved={saved} />}

      <Modal isOpen={!!adding} onClose={() => setAdding(null)}>
        <ModalOverlay />
        {adding && (
          <ModalContent>
            <ModalHeader fontSize="md">Add a process</ModalHeader>
            <ModalCloseButton isDisabled={busy} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <Text fontSize="sm" color="gray.600">A process of the factory&apos;s own (window patching, braille…). Then its form opens for what it needs, its machines and its figures; a SOB ticks it under Other processes.</Text>
                <FormControl isInvalid={!!addError}>
                  <CustomFormLabel>Name</CustomFormLabel>
                  <Input size="sm" aria-label="Name" placeholder="e.g. Window patching" value={adding.label} maxLength={60} onChange={(e) => { setAdding((a) => ({ ...a, label: e.target.value })); setAddError(""); }} onKeyDown={(e) => { if (e.key === "Enter") addProcess(); }} />
                  {addError && <FormErrorMessage>{addError}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Runs</CustomFormLabel>
                  <Select size="sm" aria-label="Runs" value={adding.stage} onChange={(e) => setAdding((a) => ({ ...a, stage: e.target.value, perSide: e.target.value === "sheet" ? a.perSide : false }))}>
                    {(options?.stages || []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </Select>
                </FormControl>
                <Checkbox size="sm" isDisabled={adding.stage !== "sheet"} isChecked={adding.perSide} onChange={(e) => setAdding((a) => ({ ...a, perSide: e.target.checked }))}>Runs on each printed side (front and back)</Checkbox>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={addProcess} isLoading={busy} style={main}>Add</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </VStack>
  );
}
