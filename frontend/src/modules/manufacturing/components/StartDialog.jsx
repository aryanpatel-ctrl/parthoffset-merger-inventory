import { useEffect, useState } from "react";
import { FormControl, FormLabel, Select, Text } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";
import apiClient from "../../../api/client";

/**
 * Start (or resume) an Operation Card on its machine (ERPNext: Start Job asks the employee): who runs it, from the plant's
 * floor people. A plant with none set up starts it without asking. A resume offers the operator before
 */
export default function StartDialog({ card, resume = false, operatorId = "", onClose, onStart, busy }) {
  const [people, setPeople] = useState(null);
  const [who, setWho] = useState(operatorId || "");
  const cardId = card?._id ?? card?.id;
  useEffect(() => {
    if (!cardId) return undefined;
    let live = true;
    apiClient.get(`/operation-cards/${cardId}/entry-form`).then((res) => live && setPeople(res.data.people ?? [])).catch(() => live && setPeople([]));
    return () => { live = false; };
  }, [cardId]);
  // No floor people: nothing to ask
  useEffect(() => {
    if (people && people.length === 0) onStart({});
  }, [people]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!card || !people || people.length === 0) return null;
  return (
    <ErpDialog isOpen onClose={onClose} size="sm" testId="start-dialog" title={`${resume ? "Resume" : "Start"} ${card.number}`} saveLabel={resume ? "Resume" : "Start"} busy={busy} cancelLabel="Close"
        problems={[!who ? "Choose the operator" : ""]} onSave={() => onStart({ operatorId: who })}>
          <Text fontSize="sm" color="fg.muted" mb={3}>{`Its timer runs on ${card.machineName ?? "its machine"} from now. One operator runs one card at a time.`}</Text>
          <FormControl isRequired>
            <FormLabel fontSize="sm">Operator</FormLabel>
            <Select size="sm" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Choose" aria-label="Operator">
              {people.map((p) => <option key={p._id ?? p.id} value={p._id ?? p.id}>{p.name}</option>)}
            </Select>
          </FormControl>
    </ErpDialog>
  );
}
