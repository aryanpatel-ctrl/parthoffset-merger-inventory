/**
 * A process step's Received (owner 2026-11-05): the plate, block or die coming in is marked here, sent through the app or
 * ordered by phone (its tool goes into the Tool master); a wrong click is taken back with a reason, by who may change a
 * completed step (completedStep_edit: the server checks it too).
 * Owner 2026-12-25: received means ready. Once received the box says Ready (In use while issued; To inspect, with its
 * Inspected OK button, only where the setting tools.received_inspection is on); a foils / emboss entry's other step is
 * received with its entry's first step, so it names that step and opens it.
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, HStack, Input, Text, Tooltip } from "@chakra-ui/react";
import { useMayEditCompleted } from "../../../shared/roleRules";
import { usePermission } from "../../../hooks/usePermission";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import apiClient from "../../../api/client";

const WAITING = ["Not Sent", "Sent to Vendor", "Viewed", "Vendor Response Received"];
/** Finished: received (taken back with Undo), approved (a die drawing's tool is made on approval) or reused from an earlier order */
const FINISHED = { Done: "Received", Approved: "Approved", Reused: "Reused" };
const TOOL_WORDS = { inspect: ["To inspect", "orange"], ready: ["Ready", "green"], issued: ["In use", "blue"], damaged: ["Damaged", "red"], retired: ["Retired", "gray"] };
const docOf = (res) => res?.data?.data ?? res?.data ?? null;
const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id ?? "" : x ?? "");

export default function StepReceived({ path, id, plateStatus, words, vendor, onChange, isReadOnly }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  const [step, setStep] = useState(null);
  const [tool, setTool] = useState(null);
  const mayTakeBack = useMayEditCompleted("step");

  // The step as it stands (its tool, its entry), read again whenever its status changes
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

  if (!id || isReadOnly) return null;

  const call = async (action, body, done) => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/${path}/${id}/${action}`, body);
      onChange(res?.data?.data || res?.data);
      toast({ title: "Success", description: done, status: "success", duration: 3000, isClosable: true });
      setUndoing(false);
      setReason("");
      await load();
    } catch (error) {
      toast({ title: "Not done", description: error?.message, status: "error", duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  const inspected = async () => {
    setBusy(true);
    try {
      const t = docOf(await apiClient.post(`/inventory/tools/${idOf(tool)}/move`, { action: "inspect_ok" }));
      setTool(t);
      toast({ title: "Saved", description: `${t?.code || tool.code}: Ready`, status: "success", duration: 3000, isClosable: true });
    } catch (error) {
      toast({ title: "Not done", description: error?.message, status: "error", duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  if (WAITING.includes(plateStatus)) {
    // An entry's other step: received with the entry's first step
    if (step?.isEntryMember && step?.entryMainId) {
      return (
        <HStack mb={2} data-testid="step-received">
          <Text fontSize="xs" color="fg.subtle">Goes with {step.entryMainNumber || "its entry"}: received there.</Text>
          <Button size="xs" variant="outline" onClick={() => navigate(`/admin/${path}/update/${step.entryMainId}`)} data-testid="step-received-open-main">Open {step.entryMainNumber || "entry"}</Button>
        </HStack>
      );
    }
    return (
      <HStack mb={2} data-testid="step-received">
        <Text fontSize="xs" color="fg.subtle">Has the {words} come in?</Text>
        <Button size="xs" colorScheme="blue" isLoading={busy} onClick={() => call("mark-received", { vendorName: vendor?._id || vendor || undefined }, `Marked received: the ${words} is ready`)}>Mark Received</Button>
      </HStack>
    );
  }
  if (!FINISHED[plateStatus]) return null;
  const [toolWord, toolColour] = TOOL_WORDS[tool?.condition] || [];
  const mayMove = hasPermission("machine_update");
  return (
    <HStack mb={2} data-testid="step-received" flexWrap="wrap">
      <Text fontSize="xs" color="fg.subtle">{FINISHED[plateStatus]}: {words}.</Text>
      {tool && (
        <Badge colorScheme={toolColour || "gray"} fontSize="0.65rem" data-testid="step-received-tool-condition">{toolWord || tool.condition}</Badge>
      )}
      {tool?.condition === "inspect" && (
        <Tooltip label="You do not have the right to move tools (machine_update)" isDisabled={mayMove} hasArrow>
          <span><Button size="xs" colorScheme="blue" isLoading={busy} isDisabled={!mayMove} onClick={inspected} data-testid="step-received-inspect">Inspected OK</Button></span>
        </Tooltip>
      )}
      {plateStatus !== "Done" ? null : undoing ? (
        <>
          <Input size="xs" maxW="260px" placeholder="Why take it back?" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why take it back" />
          <Tooltip label="Say why in at least 5 characters" isDisabled={reason.trim().length >= 5} hasArrow shouldWrapChildren>
            <Button size="xs" isLoading={busy} isDisabled={reason.trim().length < 5} onClick={() => call("undo-received", { reason }, `Taken back: the ${words} is waiting again`)}>Take Back</Button>
          </Tooltip>
        </>
      ) : (
        <Tooltip label="Taken back by who may change completed steps" isDisabled={mayTakeBack} hasArrow>
          <span><Button size="xs" variant="ghost" isDisabled={!mayTakeBack} onClick={() => setUndoing(true)}>Undo</Button></span>
        </Tooltip>
      )}
    </HStack>
  );
}
