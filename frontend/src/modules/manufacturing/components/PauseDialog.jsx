import { useEffect, useState } from "react";
import { FormControl, FormLabel, Radio, RadioGroup, Stack, Text, Textarea } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";
import apiClient from "../../../api/client";

/**
 * Pause an Operation Card on its machine, and why (owner 2026-11-21): a plain pause (a tea break, a shift change) only
 * stops its timer; a downtime reason (a breakdown, no material) also makes the machine down from now, a Downtime Entry
 * of this card and its operator that the Downtime page and its analysis count. Resume ends that downtime.
 * The reasons are the plant's downtime reasons (Manufacturing Setup › Reasons)
 */
export default function PauseDialog({ card, onClose, onPause, busy }) {
  const [reasons, setReasons] = useState(null);
  const [why, setWhy] = useState("");
  const [note, setNote] = useState("");
  const plantId = card?.plantId;
  useEffect(() => {
    let live = true;
    apiClient.get(`/downtime-entries/form${plantId ? `?plantId=${plantId}` : ""}`)
      .then((res) => live && setReasons(res.data?.reasons ?? []))
      .catch(() => live && setReasons([]));
    return () => { live = false; };
  }, [plantId]);
  if (!card) return null;
  const reason = (reasons ?? []).find((r) => (r._id ?? r.id) === why);
  const needsNote = !!reason?.needsNote && !note.trim();
  return (
    <ErpDialog isOpen onClose={onClose} size="sm" testId="pause-dialog" title={`Pause ${card.number}`} saveLabel="Pause" busy={busy || reasons === null} cancelLabel="Close"
      problems={[needsNote ? `"${reason.label}" needs a note: say what happened` : ""]}
      onSave={() => onPause(why ? { reasonId: why, note: note.trim() || null } : {})}>
      <Text fontSize="sm" color="fg.muted" mb={3}>{`Its timer stops now. A machine reason also records ${card.machineName ?? "the machine"} as down until Resume.`}</Text>
      <FormControl>
        <FormLabel fontSize="sm">Why</FormLabel>
        <RadioGroup value={why} onChange={setWhy} aria-label="Why">
          <Stack spacing={1.5}>
            <Radio value="" size="sm">Just a pause (break, shift change): no downtime</Radio>
            {(reasons ?? []).map((r) => <Radio key={r._id ?? r.id} value={r._id ?? r.id} size="sm">{`${r.label}: machine down`}</Radio>)}
          </Stack>
        </RadioGroup>
      </FormControl>
      {why && (
        <FormControl mt={3} isRequired={!!reason?.needsNote}>
          <FormLabel fontSize="sm">Note</FormLabel>
          <Textarea size="sm" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened (e.g. gripper bar jammed)" aria-label="Note" />
        </FormControl>
      )}
    </ErpDialog>
  );
}
