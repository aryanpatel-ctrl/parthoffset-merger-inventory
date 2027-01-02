import { useEffect, useState } from "react";
import { FormControl, Input, Select, SimpleGrid, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../../../shared/doc";

const idOf = (x) => x?._id ?? x?.id;
const box = { size: "sm", fontSize: "0.8rem" };
const EMPTY = { woNumber: "", seq: "", decisionId: "", returnId: "", problem: "", rootCause: "", corrective: "", preventive: "", ownerId: "", dueDate: "" };

/** A saved CAPA as the form reads it */
export const capaStart = (r) => ({ id: idOf(r), number: r.number, returnId: r.returnId || "", woNumber: r.woNumber || "", seq: r.seq || "", problem: r.problem, rootCause: r.rootCause || "", corrective: r.corrective || "", preventive: r.preventive || "", ownerId: r.ownerId || "", dueDate: r.dueDate || "" });

/**
 * The CAPA form: the problem, its cause, both actions, who sees it through and by when. `start` opens it: a saved one
 * (id), one of a QC decision or a work order, or a supplier complaint (returnId: the purchase return it is raised from)
 */
export function CapaFormDialog({ start, onClose, onSaved }) {
  const { showError } = useCustomToast();
  const [people, setPeople] = useState(null);
  const [form, setForm] = useState(null);
  useEffect(() => {
    if (!start) { setForm(null); return; }
    setForm({ ...EMPTY, ...start });
    if (!people) apiClient.get("/capa/options").then((res) => setPeople(res?.data?.people || [])).catch((e) => showError("Not loaded", getErrorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);
  const complaint = !!form?.returnId;
  const set = (k) => (e) => setForm((x) => ({ ...x, [k]: e.target.value }));
  const area = (k, label) => (
    <FormControl mb={2}><CustomFormLabel>{label}</CustomFormLabel>
      <Textarea size="sm" fontSize="0.8rem" rows={2} maxLength={1000} value={form[k]} onChange={set(k)} aria-label={label} /></FormControl>
  );
  return (
    <ReasonDialog
      isOpen={!!form}
      title={form?.id ? form.number : complaint ? "Supplier complaint" : "New CAPA"}
      confirmLabel={form?.id ? "Save" : "Raise"}
      colorScheme="blue"
      minLength={0}
      hideReason
      validate={() => ((form?.problem || "").trim().length < 5 ? "Say the problem (at least 5 characters)" : "")}
      onClose={onClose}
      onConfirm={async () => {
        const body = { problem: form.problem, rootCause: form.rootCause, corrective: form.corrective, preventive: form.preventive, ownerId: form.ownerId || null, dueDate: form.dueDate || null };
        if (form.id) await apiClient.put(`/capa/${form.id}`, body);
        else if (complaint) await apiClient.post(`/capa/returns/${form.returnId}`, body);
        else await apiClient.post("/capa", { ...body, ...(form.decisionId ? { decisionId: form.decisionId } : { woNumber: form.woNumber || null, seq: form.seq || null }) });
        onSaved();
      }}
    >
      {form && (
        <>
          {!form.id && !complaint && (
            <SimpleGrid columns={2} spacing={2} mb={2}>
              <FormControl><CustomFormLabel>Work Order (if it is about one)</CustomFormLabel>
                <Input {...box} value={form.woNumber} onChange={set("woNumber")} isReadOnly={!!form.decisionId} placeholder="Its number" aria-label="Work Order" /></FormControl>
              <FormControl><CustomFormLabel>Operation</CustomFormLabel>
                <Input {...box} type="number" min={1} value={form.seq} onChange={set("seq")} isReadOnly={!!form.decisionId} placeholder="Its number on the work order" aria-label="Operation" /></FormControl>
            </SimpleGrid>
          )}
          {area("problem", "Problem")}
          {area("rootCause", "Root cause")}
          {area("corrective", "Corrective action (what fixes it now)")}
          {area("preventive", "Preventive action (what stops it happening again)")}
          <SimpleGrid columns={2} spacing={2} mb={2}>
            <FormControl><CustomFormLabel>Owner</CustomFormLabel>
              <Select {...box} value={form.ownerId} onChange={set("ownerId")} aria-label="Owner">
                <option value="">None yet</option>
                {(people || []).map((p) => <option key={idOf(p)} value={idOf(p)}>{p.name}</option>)}
              </Select></FormControl>
            <FormControl><CustomFormLabel>Due</CustomFormLabel>
              <Input {...box} type="date" value={form.dueDate} onChange={set("dueDate")} aria-label="Due" /></FormControl>
          </SimpleGrid>
        </>
      )}
    </ReasonDialog>
  );
}

/** Done with how it was checked, or cancelled with why. `closing`: { row, to: "done" | "cancel" } */
export function CapaCloseDialog({ closing, onClose, onSaved }) {
  const done = closing?.to === "done";
  return (
    <ReasonDialog
      isOpen={!!closing}
      title={done ? `${closing?.row?.number} done` : `Cancel ${closing?.row?.number}`}
      prompt={closing?.row?.problem}
      placeholder={done ? "How it was checked that it worked" : "Why it is cancelled"}
      confirmLabel={done ? "Done" : "Cancel CAPA"}
      colorScheme={done ? "green" : "red"}
      minLength={5}
      onClose={onClose}
      onConfirm={async (said) => {
        await apiClient.post(`/capa/${idOf(closing.row)}/${closing.to}`, done ? { note: said } : { reason: said });
        onSaved();
      }}
    />
  );
}
