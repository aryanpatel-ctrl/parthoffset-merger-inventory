import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Input, Select, Text } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";
import apiClient from "../../../api/client";

/**
 * Start (or resume) an Operation Card on its machine (ERPNext: Start Job asks the employee): who runs it, from the plant's
 * floor people. A plant with none set up starts it without asking. A resume offers the operator before. The ones who run
 * this card's machine (Employees: the machines they run) come first, and the only one is chosen already (owner
 * 2026-11-26: every floor person was offered alike). A new run asks its size (owner 2026-12-20, plan.txt rule 5): the input it
 * runs on, at most what the step may take now (all of it to begin with); a resume keeps the size it was started for.
 * Authorised operator (owner 2026-12-21, plan.txt step 15): one without the machine or the process skill (or whose skill
 * ran out) is shown greyed with why, never chosen
 */
export default function StartDialog({ card, resume = false, operatorId = "", onClose, onStart, busy, handOver = false }) {
  const [people, setPeople] = useState(null);
  const [who, setWho] = useState(handOver ? "" : operatorId || "");
  const asksSize = !handOver && !resume;
  const may = Math.max(0, Number(card?.totals?.available ?? 0));
  const [size, setSize] = useState(may > 0 ? String(Math.round(may * 1000) / 1000) : "");
  const cardId = card?._id ?? card?.id;
  const machineId = card?.machineId ?? null;
  const idOf = (p) => p._id ?? p.id;
  const runsIt = (p) => !p.refused && !!machineId && (p.machineIds ?? []).includes(machineId);
  useEffect(() => {
    if (!cardId) return undefined;
    let live = true;
    apiClient.get(`/operation-cards/${cardId}/entry-form`).then((res) => {
      if (!live) return;
      // Hand over (owner 2026-12-03): to anyone but who runs it now
      const list = (res.data.people ?? []).filter((p) => !handOver || (p._id ?? p.id) !== operatorId);
      setPeople(list);
      const own = list.filter(runsIt);
      const may = list.filter((p) => !p.refused);
      if ((handOver || !operatorId) && own.length === 1) setWho(idOf(own[0]));
      else if ((handOver || !operatorId) && may.length === 1) setWho(idOf(may[0]));
      else if (operatorId && list.some((p) => idOf(p) === operatorId && p.refused)) setWho("");
    }).catch(() => live && setPeople([]));
    return () => { live = false; };
  }, [cardId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another card runs on the machine (owner 2026-12-04: something urgent): asked, never done without saying so
  const busyWith = !handOver ? card?.machineRuns ?? null : null;
  // No floor people: nothing to ask (unless the machine is busy: that is always asked)
  useEffect(() => {
    if (people && people.length === 0 && !handOver && !busyWith && !asksSize) onStart({});
  }, [people]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!card || !people || (people.length === 0 && !handOver && !busyWith && !asksSize)) return null;
  const n = Number(size);
  const unit = String(card.unitIn ?? "").toLowerCase();
  const own = people.filter(runsIt);
  const others = people.filter((p) => !runsIt(p) && !p.refused);
  const refused = people.filter((p) => p.refused);
  const option = (p) => <option key={idOf(p)} value={idOf(p)} disabled={!!p.refused} title={p.refused ?? undefined}>{p.refused ? `${p.name} (not authorised)` : p.name}</option>;
  const groups = [[`Runs ${card.machineName ?? "this machine"}`, own], ["Others", others], ["Not authorised for this step", refused]].filter(([, l]) => l.length);
  const chosenWhy = people.find((p) => idOf(p) === who)?.refused ?? "";
  return (
    <ErpDialog isOpen onClose={onClose} size="sm" testId={handOver ? "handover-dialog" : "start-dialog"} title={`${handOver ? "Hand over" : resume ? "Resume" : "Start"} ${card.number}`} saveLabel={handOver ? "Hand over" : busyWith ? `Pause ${busyWith.number} and ${resume ? "resume" : "start"}` : resume ? "Resume" : "Start"} busy={busy} cancelLabel="Close"
        problems={[!who && people.length ? (people.every((p) => p.refused) ? "No one here is authorised for this step (their machines and skills, on Employees)" : handOver ? "Choose who takes over" : "Choose the operator") : "",
          chosenWhy,
          asksSize && !(n > 0) ? "Give the run size: the input it runs on" : "",
          asksSize && n > may + 0.0005 ? `Only ${may.toLocaleString("en-IN")} ${unit} may be taken now: a run of ${may.toLocaleString("en-IN")} or less` : ""]}
        onSave={() => onStart({ ...(who ? { operatorId: who } : {}), ...(busyWith ? { pauseOther: true } : {}), ...(asksSize ? { runSize: n } : {}) })}>
          {busyWith && (
            <Box mb={3} p={3} borderRadius="md" bg="indicator.orange.bg" color="indicator.orange.fg" data-testid="start-busy">
              <Text fontSize="sm" fontWeight="600">{`${card.machineName ?? "The machine"} runs ${busyWith.number} now (${busyWith.jobNumber} · ${busyWith.operation})`}</Text>
              <Text fontSize="xs" mt={0.5}>{`Something urgent? ${busyWith.number} is paused (its time so far kept, it resumes later) and ${card.number} starts.`}</Text>
            </Box>
          )}
          <Text fontSize="sm" color="fg.muted" mb={3}>{handOver
            ? `It keeps running on ${card.machineName ?? "its machine"}: from now its time is the next operator's (a new shift taking over).`
            : `Its timer runs on ${card.machineName ?? "its machine"} from now. One operator runs one card at a time.`}</Text>
          {asksSize && <FormControl isRequired mb={3}>
            <FormLabel fontSize="sm">{`Run size (${unit})`}</FormLabel>
            <Input size="sm" type="number" min={0} step="any" value={size} onChange={(e) => setSize(e.target.value)} aria-label="Run size" data-testid="start-run-size" />
            <Text fontSize="xs" color="fg.muted" mt={1}>{`${may.toLocaleString("en-IN")} ${unit} may be taken now${card.source?.label ? ` from ${card.source.label.toLowerCase()}` : ""}.`}</Text>
          </FormControl>}
          {people.length > 0 && <FormControl isRequired>
            <FormLabel fontSize="sm">Operator</FormLabel>
            <Select size="sm" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Choose" aria-label="Operator">
              {groups.length > 1 ? groups.map(([label, list]) => <optgroup key={label} label={label}>{list.map(option)}</optgroup>) : people.map(option)}
            </Select>
          </FormControl>}
    </ErpDialog>
  );
}
