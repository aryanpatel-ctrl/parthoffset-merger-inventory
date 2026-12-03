import { useEffect, useState } from "react";
import { FormControl, FormLabel, Select, Text } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";
import apiClient from "../../../api/client";

/**
 * Start (or resume) an Operation Card on its machine (ERPNext: Start Job asks the employee): who runs it, from the plant's
 * floor people. A plant with none set up starts it without asking. A resume offers the operator before. The ones who run
 * this card's machine (Employees: the machines they run) come first, and the only one is chosen already (owner
 * 2026-11-26: every floor person was offered alike)
 */
export default function StartDialog({ card, resume = false, operatorId = "", onClose, onStart, busy, handOver = false }) {
  const [people, setPeople] = useState(null);
  const [who, setWho] = useState(handOver ? "" : operatorId || "");
  const cardId = card?._id ?? card?.id;
  const machineId = card?.machineId ?? null;
  const idOf = (p) => p._id ?? p.id;
  const runsIt = (p) => !!machineId && (p.machineIds ?? []).includes(machineId);
  useEffect(() => {
    if (!cardId) return undefined;
    let live = true;
    apiClient.get(`/operation-cards/${cardId}/entry-form`).then((res) => {
      if (!live) return;
      // Hand over (owner 2026-12-03): to anyone but who runs it now
      const list = (res.data.people ?? []).filter((p) => !handOver || (p._id ?? p.id) !== operatorId);
      setPeople(list);
      const own = list.filter(runsIt);
      if ((handOver || !operatorId) && own.length === 1) setWho(idOf(own[0]));
    }).catch(() => live && setPeople([]));
    return () => { live = false; };
  }, [cardId]); // eslint-disable-line react-hooks/exhaustive-deps
  // No floor people: nothing to ask
  useEffect(() => {
    if (people && people.length === 0 && !handOver) onStart({});
  }, [people]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!card || !people || (people.length === 0 && !handOver)) return null;
  const own = people.filter(runsIt);
  const others = people.filter((p) => !runsIt(p));
  const option = (p) => <option key={idOf(p)} value={idOf(p)}>{p.name}</option>;
  return (
    <ErpDialog isOpen onClose={onClose} size="sm" testId={handOver ? "handover-dialog" : "start-dialog"} title={`${handOver ? "Hand over" : resume ? "Resume" : "Start"} ${card.number}`} saveLabel={handOver ? "Hand over" : resume ? "Resume" : "Start"} busy={busy} cancelLabel="Close"
        problems={[!who ? (handOver ? "Choose who takes over" : "Choose the operator") : ""]} onSave={() => onStart({ operatorId: who })}>
          <Text fontSize="sm" color="fg.muted" mb={3}>{handOver
            ? `It keeps running on ${card.machineName ?? "its machine"}: from now its time is the next operator's (a new shift taking over).`
            : `Its timer runs on ${card.machineName ?? "its machine"} from now. One operator runs one card at a time.`}</Text>
          <FormControl isRequired>
            <FormLabel fontSize="sm">Operator</FormLabel>
            <Select size="sm" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Choose" aria-label="Operator">
              {own.length > 0 && others.length > 0 ? (
                <>
                  <optgroup label={`Runs ${card.machineName ?? "this machine"}`}>{own.map(option)}</optgroup>
                  <optgroup label="Others">{others.map(option)}</optgroup>
                </>
              ) : people.map(option)}
            </Select>
          </FormControl>
    </ErpDialog>
  );
}
