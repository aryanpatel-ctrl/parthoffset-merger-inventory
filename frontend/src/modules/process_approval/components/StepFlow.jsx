/**
 * The one flow of a Process Approval step (owner 2026-12-26: Printing Plate, Coating Plate, Die Drawing, Emboss and
 * Foils alike: Details > Sent > Received > QC > Ready), at the top of the Die Drawing, Emboss and Foils forms (the
 * plates' page has the same steps). The step bar where it stands, and the one button its step asks for: Mark received
 * (sent through the app or ordered by phone), QC check once received (rejected pieces go back for a remake, whose mistake
 * said), and once Ready its tool's condition with Undo (who may change completed steps). A die drawing answered by the
 * vendor waits for the designer's decision on the form; approved, the die itself is received and checked as the rest. A foils / emboss entry's other step follows its
 * first step, named and opened from here. Our stock at the vendor and every check below the bar.
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Box, Button, HStack, Input, Text, Tooltip } from "@chakra-ui/react";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";
import { useMayEditCompleted } from "../../../shared/roleRules";
import { usePermission } from "../../../hooks/usePermission";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import apiClient from "../../../api/client";
import { StepQcDialog, StepQcPanel } from "./StepQc";

const STEPS = [{ step: 1, label: "Details" }, { step: 2, label: "Sent" }, { step: 3, label: "Received" }, { step: 4, label: "QC" }, { step: 5, label: "Ready" }];
const TOOL_WORDS = { inspect: ["To inspect", "orange"], ready: ["Ready", "green"], issued: ["In use", "blue"], damaged: ["Damaged", "red"], retired: ["Retired", "gray"] };
const docOf = (res) => res?.data?.data ?? res?.data ?? null;
const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id ?? "" : x ?? "");
/** The bar's step from the server's stage: 1 Details, 2 Sent, 4 QC (received, to check), 6 all done; 0 cancelled */
const barStepOf = (s) => (!s ? 1 : s.stage === 0 || Number(s.status) === 3 ? 0 : s.stage === 3 ? 4 : s.stage ?? 1);

export default function StepFlow({ path, id, plateStatus, words, rightOf, vendor, onChange, isReadOnly }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayTakeBack = useMayEditCompleted("step");
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  const [step, setStep] = useState(null);
  const [tool, setTool] = useState(null);
  const [qcOpen, setQcOpen] = useState(false);

  // The step as it stands (its stage, QC, tool, entry), read again whenever its status changes on the form
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const s = docOf(await apiClient.get(`/${path}/${id}?status=all`));
      setStep(s);
      const toolId = idOf(s?.tool);
      setTool(toolId ? docOf(await apiClient.get(`/inventory/tools/${toolId}`)) : null);
    } catch {
      setTool(null);
    }
  }, [path, id]);
  useEffect(() => { load(); }, [load, plateStatus]);

  if (!id || !step) return null;
  const took = async (doc, done) => {
    onChange?.(doc);
    if (done) toast({ title: "Saved", description: done, status: "success", duration: 3000, isClosable: true });
    setUndoing(false);
    setReason("");
    await load();
  };
  const call = async (action, body, done) => {
    setBusy(true);
    try {
      await took(docOf(await apiClient.post(`/${path}/${id}/${action}`, body)), done);
    } catch (error) {
      toast({ title: "Not done", description: error?.message, status: "error", duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };
  const inspected = async () => {
    setBusy(true);
    try {
      setTool(docOf(await apiClient.post(`/inventory/tools/${idOf(tool)}/move`, { action: "inspect_ok" })));
    } catch (error) {
      toast({ title: "Not done", description: error?.message, status: "error", duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  const bar = barStepOf(step);
  const cancelled = bar === 0;
  const member = step.isEntryMember && step.entryMainId;
  const mayEdit = !isReadOnly && (!rightOf || hasPermission(`${rightOf}_update`));
  const noRight = mayEdit ? "" : `You do not have the right to change it (${rightOf}_update)`;
  const qcWaiting = step.plateStatus === "Done" && step.qc?.state === "waiting";
  const dieAnswered = step.plateStatus === "Vendor Response Received" && path === "die-drawing";
  const dieSentBack = ["Need Corrections", "Rejected"].includes(step.plateStatus) && path === "die-drawing";
  const [toolWord, toolColour] = TOOL_WORDS[tool?.condition] || [];
  const mayMove = hasPermission("machine_update");

  let action = null;
  if (isReadOnly || cancelled) action = null;
  else if (member && (bar === 1 || bar === 2 || qcWaiting)) {
    action = (
      <>
        <Text fontSize="xs" color="fg.subtle">Goes with {step.entryMainNumber || "its entry"}: received and checked there.</Text>
        <Button size="xs" variant="outline" onClick={() => navigate(`/admin/${path}/update/${step.entryMainId}`)} data-testid="step-flow-open-main">Open {step.entryMainNumber || "entry"}</Button>
      </>
    );
  } else if (dieAnswered) {
    action = <Text fontSize="xs" color="fg.subtle" data-testid="step-flow-designer">The designer decides on the drawing below.</Text>;
  } else if (dieSentBack) {
    action = <Text fontSize="xs" color="fg.subtle">Send the corrected drawing to the vendor below.</Text>;
  } else if (bar === 1 || bar === 2) {
    action = (
      <Tooltip label={noRight} isDisabled={!noRight} hasArrow shouldWrapChildren>
        <Button size="xs" colorScheme="blue" isLoading={busy} isDisabled={!!noRight} onClick={() => call("mark-received", { vendorName: idOf(vendor) || undefined }, `Received: check the ${words} next (QC)`)} data-testid="step-flow-received">Mark received</Button>
      </Tooltip>
    );
  } else if (qcWaiting) {
    action = (
      <Tooltip label={noRight} isDisabled={!noRight} hasArrow shouldWrapChildren>
        <Button size="xs" colorScheme="blue" isDisabled={!!noRight} onClick={() => setQcOpen(true)} data-testid="step-flow-qc">QC check</Button>
      </Tooltip>
    );
  } else if (bar >= 5) {
    action = (
      <>
        {!idOf(step.tool) && (
          <Tooltip label={noRight} isDisabled={!noRight} hasArrow shouldWrapChildren>
            <Button size="xs" colorScheme="blue" isLoading={busy} isDisabled={!!noRight} onClick={() => call("add-tool", {}, "Its tool is ready")} data-testid="step-flow-add-tool">Add to tools</Button>
          </Tooltip>
        )}
        {tool && <Badge colorScheme={toolColour || "gray"} fontSize="0.65rem" data-testid="step-flow-tool">{`${tool.code}: ${toolWord || tool.condition}`}</Badge>}
        {tool?.condition === "inspect" && (
          <Tooltip label="You do not have the right to move tools (machine_update)" isDisabled={mayMove} hasArrow shouldWrapChildren>
            <Button size="xs" colorScheme="blue" isLoading={busy} isDisabled={!mayMove} onClick={inspected} data-testid="step-flow-inspect">Inspected OK</Button>
          </Tooltip>
        )}
        {step.plateStatus === "Done" && (undoing ? (
          <>
            <Input size="xs" maxW="260px" placeholder="Why take it back?" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why take it back" />
            <Tooltip label="Say why in at least 5 characters" isDisabled={reason.trim().length >= 5} hasArrow shouldWrapChildren>
              <Button size="xs" isLoading={busy} isDisabled={reason.trim().length < 5} onClick={() => call("undo-received", { reason }, `Taken back: the ${words} is waiting again`)}>Take back</Button>
            </Tooltip>
          </>
        ) : (
          <Tooltip label="Taken back by who may change completed steps" isDisabled={mayTakeBack} hasArrow shouldWrapChildren>
            <Button size="xs" variant="ghost" isDisabled={!mayTakeBack} onClick={() => setUndoing(true)} data-testid="step-flow-undo">Undo</Button>
          </Tooltip>
        ))}
      </>
    );
  }

  return (
    <Box mb={4} data-testid="step-flow">
      <StatusFlowStepper currentStatus={cancelled ? "cancelled" : step.plateStatus} docType="processStep" steps={STEPS} currentStep={bar} reachedStep={cancelled ? 1 : 0} />
      {action && <HStack mt={2} spacing={2} flexWrap="wrap" data-testid="step-flow-action">{action}</HStack>}
      <Box mt={2}><StepQcPanel step={step} /></Box>
      <StepQcDialog isOpen={qcOpen} onClose={() => setQcOpen(false)} path={path} step={step} onDone={async (doc) => { setQcOpen(false); await took(doc, `${step.number}: QC saved`); }} />
    </Box>
  );
}
