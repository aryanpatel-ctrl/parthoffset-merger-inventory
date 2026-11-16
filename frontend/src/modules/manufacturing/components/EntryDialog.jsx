import { useEffect, useMemo, useState } from "react";
import { Box, Button, Checkbox, FormControl, FormLabel, Grid, HStack, IconButton, Input, Select, Text } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import NoticeLine from "../../../shared/doc/NoticeLine";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { formatNumber } from "../../../shared/doc/format.js";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * An Operation Card's entry (manufacturing F4; ERPNext: a Job Card's time log, typed at a desk, D5): the shift, machine and
 * people, the minutes, what the step gave good and its waste by reason, the floor stock it used, and whether it is the
 * step's final entry. What the step may take is said, and the words under it say what is left and what goes over.
 */
export default function EntryDialog({ isOpen, onClose, card, onSave, busy, initial = null, title = null }) {
  const [form, setForm] = useState(null);
  const [entry, setEntry] = useState(null);
  const [opened, setOpened] = useState(null);
  useEffect(() => {
    if (!isOpen || !card) return undefined;
    let live = true;
    setForm(null);
    apiClient.get(`/operation-cards/${card._id ?? card.id}/entry-form`).then((res) => {
      if (!live) return;
      const f = res.data;
      setForm(f);
      const first = {
        entryDate: f.today, shiftId: f.shifts[0]?._id ?? "", machineId: card.machineId ?? f.machines[0]?._id ?? "", operatorId: "", makeReadyMinutes: "", runningMinutes: "",
        good: "", waste: [], final: false, notAccountedReasonId: "", overWasteReasonId: "", materials: f.floorStock.map((l) => ({ mrLineId: l._id ?? l.mrLineId, quantity: "" })), note: "",
        // F13: what the machine screen's timer measured (its minutes, its machine and operator)
        ...(initial ?? {}),
      };
      setEntry(first);
      setOpened(JSON.stringify(first));
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, card]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k, v) => setEntry((e) => ({ ...e, [k]: v }));
  const waste = useMemo(() => (entry?.waste ?? []).reduce((t, w) => t + n(w.quantity), 0), [entry]);
  if (!card) return null;
  const t = card.totals;
  const taking = n(entry?.good) + waste;
  const left = Math.max(0, t.available - taking);
  const over = t.waste + t.notAccounted + waste + (entry?.final ? left : 0) - card.allowance;
  const save = () => onSave({
    ...entry,
    good: n(entry.good),
    waste: entry.waste.filter((w) => n(w.quantity) > 0).map((w) => ({ ...w, quantity: n(w.quantity) })),
    materials: entry.materials.filter((m) => n(m.quantity) > 0).map((m) => ({ ...m, quantity: n(m.quantity) })),
  });
  const reasons = form?.wasteReasons ?? [];
  const whole = (v) => v === "" || Number.isInteger(Number(v));
  // What is still wrong, in words: Save lists them all (ErpDialog), never a greyed-out button
  const problems = !entry ? [] : [
    taking > t.available ? `${formatNumber(taking)} entered: more than the ${formatNumber(t.available)} it may take` : "",
    taking <= 0 && !entry.final ? "Enter what the step gave good, or its waste" : "",
    !whole(entry.good) ? `Good is a whole number of ${card.unitIn}` : "",
    ...entry.waste.map((w, i) => (w.quantity !== "" && (!(Number(w.quantity) > 0) || !whole(w.quantity)) ? `Waste ${i + 1} is a whole number more than 0` : "")),
    ...["makeReadyMinutes", "runningMinutes"].map((k) => (entry[k] !== "" && !(Number(entry[k]) >= 0) ? `${k === "makeReadyMinutes" ? "Make-ready" : "Running"} minutes are 0 or more` : "")),
    entry.final && left > 0 && !entry.notAccountedReasonId ? `Say why ${formatNumber(left)} ${card.unitIn} are not accounted for` : "",
    over > 0 && (waste > 0 || (entry.final && left > 0)) && !entry.overWasteReasonId ? "Say why the waste is above the allowance" : "",
  ].filter(Boolean);
  const words = taking > t.available ? null : `Takes ${formatNumber(taking)} of ${formatNumber(t.available)}; ${formatNumber(left)} left${entry?.final && left > 0 ? " (not accounted for)" : ""}`;

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" scroll testId="entry-dialog" title={title ?? `New entry: ${card.number} · ${card.label}`}
      saveLabel="Save entry" busy={busy} saveDisabled={!entry} dirty={!!entry && JSON.stringify(entry) !== opened} problems={problems} onSave={save}
      footerLeft={entry && <Text fontSize="sm" color="fg.subtle" data-testid="entry-words">{words}</Text>}>
      {(tried) => (
        <>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the form…</Text>}
          {form?.failed && <LoadProblem what="the entry form" />}
          {form && !form.failed && entry && (
            <Box display="grid" gap={5}>
              <NoticeLine color="blue" testId="entry-available">
                {`It may take ${formatNumber(t.available)} ${card.unitIn} now (${card.source.label} gave ${formatNumber(card.source.given)}). Waste allowed: ${formatNumber(card.allowance)}, used ${formatNumber(t.waste + t.notAccounted)}.`}
              </NoticeLine>
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                <FormControl><FormLabel {...label}>Date</FormLabel><Input type="date" {...field} value={entry.entryDate} max={form.today} onChange={(e) => set("entryDate", e.target.value)} /></FormControl>
                <FormControl><FormLabel {...label}>Shift</FormLabel>
                  <Select {...field} value={entry.shiftId} onChange={(e) => set("shiftId", e.target.value)} placeholder={form.shifts.length ? undefined : "No shifts set up"}>{form.shifts.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Workstation</FormLabel>
                  <Select {...field} value={entry.machineId} onChange={(e) => set("machineId", e.target.value)}>{form.machines.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Operator</FormLabel>
                  <Select {...field} value={entry.operatorId} onChange={(e) => set("operatorId", e.target.value)} placeholder={form.people.length ? "Choose" : "No floor people set up"}>{form.people.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Make-ready minutes</FormLabel><Input type="number" min={0} {...field} value={entry.makeReadyMinutes} onChange={(e) => set("makeReadyMinutes", e.target.value)} /></FormControl>
                <FormControl><FormLabel {...label}>Running minutes</FormLabel><Input type="number" min={0} {...field} value={entry.runningMinutes} onChange={(e) => set("runningMinutes", e.target.value)} /></FormControl>
              </Grid>
              <Grid templateColumns={{ base: "1fr", md: "1fr 2fr" }} gap={4} alignItems="start">
                <FormControl isInvalid={tried && (taking > t.available || !whole(entry.good) || (taking <= 0 && !entry.final))}><FormLabel {...label}>{`Good (${card.unitIn})`}</FormLabel>
                  <Input type="number" min={0} {...field} value={entry.good} onChange={(e) => set("good", e.target.value)} aria-label="Good" /></FormControl>
                <Box>
                  <HStack justify="space-between" mb={1}><Text {...label} mb={0}>Waste by reason</Text>
                    <Button size="xs" variant="secondary" leftIcon={<FiPlus />} isDisabled={!reasons.length} onClick={() => set("waste", [...entry.waste, { phase: "running", reasonId: reasons[0]?._id ?? "", quantity: "" }])}>Add waste</Button></HStack>
                  {!reasons.length && <Text fontSize="xs" color="fg.subtle">No waste reasons set up (Masters, Reasons).</Text>}
                  {entry.waste.map((w, i) => (
                    <HStack key={i} mb={2}>
                      <Select {...field} w="9rem" value={w.phase} onChange={(e) => set("waste", entry.waste.map((x, j) => (j === i ? { ...x, phase: e.target.value } : x)))}><option value="make_ready">Make-ready</option><option value="running">Running</option></Select>
                      <Select {...field} value={w.reasonId} onChange={(e) => set("waste", entry.waste.map((x, j) => (j === i ? { ...x, reasonId: e.target.value } : x)))} aria-label={`Waste reason ${i + 1}`}>{reasons.map((r) => <option key={r._id} value={r._id}>{r.label}</option>)}</Select>
                      <Input type="number" min={0} {...field} w="7rem" value={w.quantity} onChange={(e) => set("waste", entry.waste.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} aria-label={`Waste ${i + 1}`} />
                      <IconButton size="sm" variant="ghost" icon={<FiTrash2 />} aria-label="Remove waste line" onClick={() => set("waste", entry.waste.filter((_, j) => j !== i))} />
                    </HStack>
                  ))}
                </Box>
              </Grid>
              {form.floorStock.length > 0 && (
                <Box>
                  <Text {...label}>Floor stock used (inks, glue)</Text>
                  {form.floorStock.map((l, i) => (
                    <HStack key={l._id ?? l.mrLineId} mb={2}>
                      <Text fontSize="sm" flex="1">{`${l.itemName} · ${l.mrNumber}`}<Text as="span" color="fg.subtle">{` (holds ${formatNumber(l.stillToUse)} ${l.uom})`}</Text></Text>
                      <Input type="number" min={0} step="0.001" {...field} w="8rem" value={entry.materials[i]?.quantity ?? ""} aria-label={`Used ${l.itemName}`}
                        onChange={(e) => set("materials", entry.materials.map((m, j) => (j === i ? { ...m, quantity: e.target.value } : m)))} />
                      <Text fontSize="sm" w="2.5rem">{l.uom}</Text>
                    </HStack>
                  ))}
                </Box>
              )}
              <Box>
                <Checkbox isChecked={entry.final} onChange={(e) => set("final", e.target.checked)} data-testid="entry-final">This is the step's final entry: it takes no more</Checkbox>
                {entry.final && left > 0 && (
                  <FormControl mt={2} isInvalid={tried && !entry.notAccountedReasonId}><FormLabel {...label}>{`${formatNumber(left)} ${card.unitIn} not accounted for: why`}</FormLabel>
                    <Select {...field} value={entry.notAccountedReasonId} onChange={(e) => set("notAccountedReasonId", e.target.value)} placeholder="Choose a reason" aria-label="Not accounted reason">{reasons.map((r) => <option key={r._id} value={r._id}>{r.label}</option>)}</Select></FormControl>
                )}
              </Box>
              {over > 0 && (waste > 0 || (entry.final && left > 0)) && (
                <FormControl isInvalid={tried && !entry.overWasteReasonId}><FormLabel {...label} color="indicator.orange.fg">{`Waste ${formatNumber(over)} above the allowance of ${formatNumber(card.allowance)}: why`}</FormLabel>
                  <Select {...field} value={entry.overWasteReasonId} onChange={(e) => set("overWasteReasonId", e.target.value)} placeholder="Choose a reason" aria-label="Over waste reason">{reasons.map((r) => <option key={r._id} value={r._id}>{r.label}</option>)}</Select></FormControl>
              )}
              <FormControl><FormLabel {...label}>Note</FormLabel><Input {...field} value={entry.note} onChange={(e) => set("note", e.target.value)} /></FormControl>
              {taking > t.available && <Text fontSize="sm" color="indicator.red.fg" data-testid="entry-over">{`${formatNumber(taking)} entered: more than the ${formatNumber(t.available)} it may take`}</Text>}
            </Box>
          )}
        </>
      )}
    </ErpDialog>
  );
}
