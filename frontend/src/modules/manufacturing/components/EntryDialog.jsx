import { useEffect, useState } from "react";
import { Box, Button, FormControl, FormHelperText, FormLabel, Grid, HStack, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { formatNumber } from "../../../shared/doc/format.js";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * An Operation Card's entry (manufacturing F4; ERPNext: a Job Card's time log, typed at a desk, D5): the shift, machine and
 * people, the minutes, what the step gave good and its waste, the floor stock it used, and whether it is the
 * step's final entry. What the step may take is said, and the words under it say what is left and what goes over.
 *
 * Owner 2026-12-02: the step's input is shown on top (what the step before gave, what this step used so far, what it may
 * take now) and is never typed: it is what the step before finished. Completion is a choice (Partially complete / Fully
 * complete), not a tick. A partial entry is its good only; Fully complete takes all it may take, the waste worked out as
 * that less the good (so over the step: its whole input less all its good, never more). No waste reason, no note.
 */
export default function EntryDialog({ isOpen, onClose, card, onSave, busy, initial = null, title = null, fromTimer = false }) {
  const [form, setForm] = useState(null);
  const [entry, setEntry] = useState(null);
  const [opened, setOpened] = useState(null);
  // Asking the store for floor stock the floor lacks (owner 2026-11-23): its answer, in words
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(null);
  useEffect(() => {
    if (!isOpen || !card) return undefined;
    let live = true;
    setForm(null);
    setAsked(null);
    apiClient.get(`/operation-cards/${card._id ?? card.id}/entry-form`).then((res) => {
      if (!live) return;
      const f = res.data;
      setForm(f);
      const first = {
        entryDate: f.today, shiftId: f.shifts[0]?._id ?? "", machineId: card.machineId ?? f.machines[0]?._id ?? "", operatorId: "", makeReadyMinutes: "", runningMinutes: "",
        // ERPNext Job Card › Sub Operations: the first one not done yet (else the last)
        subOperation: (card.subOperations ?? []).length ? ((card.subOperations.find((x) => x.status !== "Complete") ?? card.subOperations[card.subOperations.length - 1]).subOperation) : "",
        good: "", completion: "partial", final: false, materials: f.floorStock.map((l) => ({ mrLineId: l._id ?? l.mrLineId, quantity: "" })), note: "",
        // F13: what the machine screen's timer measured (its machine, operator and shift; its minutes measured by the
        // server at Complete, to the second)
        ...(fromTimer && f.measured ? {
          machineId: f.measured.machineId ?? card.machineId ?? f.machines[0]?._id ?? "", operatorId: f.measured.operatorId ?? "",
          shiftId: f.measured.shiftId ?? f.shifts[0]?._id ?? "", runningMinutes: "", makeReadyMinutes: "",
        } : {}),
        ...(initial ?? {}),
      };
      setEntry(first);
      setOpened(JSON.stringify(first));
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, card]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k, v) => setEntry((e) => ({ ...e, [k]: v }));
  if (!card) return null;
  const t = card.totals;
  const q3 = (v) => Math.round(v * 1000) / 1000;
  const full = entry?.completion === "full";
  const good = n(entry?.good);
  // The input this entry used: Fully complete, all it may take now (what the step before finished, less what this step
  // took); a partial entry, just its good (its waste is settled by the Fully complete entry)
  const used = full ? t.available : good;
  const taking = Math.max(used, good);
  // The waste, worked out: the input used less the good, in whole pieces (a fraction left on a full entry is not accounted)
  // Nothing is worked out until Good is typed (choosing Fully complete alone never fills the waste)
  const goodTyped = entry?.good !== "" && entry?.good !== undefined && entry?.good !== null;
  const wasteAll = goodTyped ? Math.max(0, q3(used - good)) : 0;
  const waste = Math.floor(wasteAll + 1e-9);
  const fraction = full ? q3(wasteAll - waste) : 0;
  const left = full ? 0 : Math.max(0, q3(t.available - taking));
  const subs = card.subOperations ?? [];
  const lastSub = subs[subs.length - 1];
  const earlierSub = subs.length > 0 && !!entry?.subOperation && entry.subOperation !== lastSub?.subOperation;
  // An earlier sub operation's quantity is what it completed, not the step's good (the last one's is)
  const subLabel = earlierSub ? "Completed Qty" : "Good";
  const unit = card.unitIn;
  // The step before still open: more is to come, so this step can't be fully complete yet (the server says the same)
  const sourceOpen = card.source?.complete === false;
  const save = () => {
    const { completion: _completion, ...kept } = entry;
    return onSave({
      ...kept,
      final: full,
      subOperation: subs.length ? entry.subOperation || null : null,
      good,
      // The waste worked out, as one line with no reason (owner 2026-12-02); a fraction of a piece left on a full entry
      // the server keeps as not accounted for
      waste: waste > 0 ? [{ phase: "running", reasonId: null, quantity: waste }] : [],
      materials: entry.materials.filter((m) => n(m.quantity) > 0).map((m) => ({ ...m, quantity: n(m.quantity) })),
    });
  };
  // Complete from the machine console: what the timer measured (its machine, operator, shift and minutes) is used as it
  // is, neither asked nor shown (owner 2026-12-02: the form shows only what the worker enters)
  // A timer left running (owner 2026-12-03: started one day, never paused): it measured more than a shift has, so its
  // minutes are not taken as they are; the time boxes open with what it ran said, and the real running minutes asked
  const longestShift = Math.max(0, ...(form?.shifts ?? []).map((s) => Number(s.minutes) || 0)) || 24 * 60;
  const ranTooLong = fromTimer && !!form?.measured && Number(form.measured.minutes) > longestShift;
  const measuredShown = fromTimer && !!form?.measured && !ranTooLong;
  const hm = (m) => `${Math.floor(m / 60)} h ${m % 60} min`;
  // Its real time, one click (owner 2026-12-03): until the shift it started in ended (one run), or its planned minutes
  const pad = (x) => String(x).padStart(2, "0");
  const localAt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const untilShiftEnd = (() => {
    if (!ranTooLong || Number(form.measured.runs) !== 1 || !form.measured.firstStartedAt) return null;
    const shift = (form.shifts ?? []).find((x) => String(x._id ?? x.id) === String(form.measured.shiftId ?? "")) ?? null;
    if (!shift?.startsAt || !shift?.endsAt) return null;
    const start = new Date(form.measured.firstStartedAt);
    const [eh, em] = String(shift.endsAt).split(":").map(Number);
    const end = new Date(start);
    end.setHours(eh, em, 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);
    const minutes = Math.round((end - start) / 60000);
    return minutes > 0 ? { shift, start, end, minutes } : null;
  })();
  const plannedRun = Math.round(Number(card.runMinutes ?? 0));
  const useShiftEnd = () => setEntry((e) => ({ ...e, runningMinutes: String(untilShiftEnd.minutes), fromTime: localAt(untilShiftEnd.start), toTime: localAt(untilShiftEnd.end),
    entryDate: localAt(untilShiftEnd.start).slice(0, 10), shiftId: String(untilShiftEnd.shift._id ?? untilShiftEnd.shift.id) }));
  const usePlanned = () => setEntry((e) => ({ ...e, runningMinutes: String(plannedRun), fromTime: "", toTime: "" }));
  const timeOf = (d) => d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  // A floor line the floor can't cover now (what it still needs beyond what is on the floor and on its way), with the store having some
  const floorLacks = (form?.floorStock ?? []).filter((l) => n(l.onFloor) + n(l.coming) < n(l.mayTake ?? l.stillToUse) && n(l.inStore) > 0);
  const askStore = async () => {
    setAsking(true);
    try {
      const res = await apiClient.post(`/operation-cards/${card._id ?? card.id}/ask-store`, {});
      setAsked({ ok: true, text: res.message || "Asked the store" });
      if (res.data?.form?.floorStock) setForm((f) => ({ ...f, floorStock: res.data.form.floorStock }));
    } catch (e) {
      setAsked({ ok: false, text: getErrorMessage(e, "Could not ask the store") });
    } finally {
      setAsking(false);
    }
  };
  const whole = (v) => v === "" || Number.isInteger(Number(v));
  // What is still wrong, in words: Save lists them all (ErpDialog), never a greyed-out button
  const problems = !entry ? [] : [
    // Floor stock is used from the Production Floor only: more than is there can't be entered (Ask the store first)
    ...(form?.floorStock ?? []).map((l, i) => (n(entry.materials[i]?.quantity) > n(l.onFloor) ? `${l.itemName}: ${formatNumber(n(entry.materials[i]?.quantity))} ${l.uom} entered, the Production Floor has ${formatNumber(n(l.onFloor))} ${l.uom}${n(l.inStore) > 0 ? " (Ask the store)" : ""}` : "")),
    // Held for jobs before it (2026-11-26): the job uses no more than its own share and what is free
    ...(form?.floorStock ?? []).map((l, i) => (l.mayTake !== undefined && n(entry.materials[i]?.quantity) > n(l.mayTake) && n(entry.materials[i]?.quantity) <= n(l.onFloor) ? `${l.itemName}: ${formatNumber(n(entry.materials[i]?.quantity))} ${l.uom} entered, this job may use ${formatNumber(n(l.mayTake))} ${l.uom} now: the rest is held for ${(l.heldBy ?? []).join(", ")}` : "")),
    taking > t.available ? `${formatNumber(taking)} entered: more than the ${formatNumber(t.available)} it may take` : "",
    taking <= 0 && !full ? `Enter what the step gave good (${subLabel})` : "",
    full && !goodTyped ? `Enter what the step gave good (${subLabel}): the waste is worked out from it (0 if it gave none)` : "",
    full && sourceOpen ? `${card.source.label} is still open: more is to come, so this step can't be fully complete yet. Choose Partially complete` : "",
    subs.length && !entry.subOperation ? "Choose the Sub Operation this entry is for" : "",
    subs.length && full && earlierSub ? `Fully complete is the last Sub Operation's (${lastSub.label})` : "",
    !whole(entry.good) ? `${subLabel} is a whole number of ${unit}` : "",
    ranTooLong && (entry.runningMinutes === "" || entry.runningMinutes === undefined) ? `Enter the real running minutes: the timer ran ${hm(Number(form.measured.minutes))} (it was left running)` : "",
    ...["makeReadyMinutes", "runningMinutes"].map((k) => (entry[k] !== "" && !(Number(entry[k]) >= 0) ? `${k === "makeReadyMinutes" ? "Make-ready" : "Running"} minutes are 0 or more` : "")),
  ].filter(Boolean);
  const words = !entry || taking > t.available ? null : full && !goodTyped ? "Enter the good: the waste is worked out from it" : full
    ? `Takes ${formatNumber(used)} of ${formatNumber(t.available)}: ${formatNumber(good)} good, ${formatNumber(waste + fraction)} waste; the step is complete`
    : `Takes ${formatNumber(taking)} of ${formatNumber(t.available)}; ${formatNumber(left)} left`;
  const figure = (title, value, hint, testId, color) => (
    <Box px={3} py={2} borderRight={{ md: "1px solid" }} borderColor="border.default" _last={{ borderRight: "none" }} data-testid={testId}>
      <Text fontSize="xs" color="fg.subtle">{title}</Text>
      <Text fontSize="lg" fontWeight="700" color={color ?? "fg.heading"} lineHeight="1.3">{value}<Text as="span" fontSize="xs" fontWeight="normal" color="fg.subtle">{` ${unit}`}</Text></Text>
      {hint && <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{hint}</Text>}
    </Box>
  );

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" scroll testId="entry-dialog" title={title ?? `New entry: ${card.number} · ${card.label}`}
      saveLabel="Save entry" busy={busy} saveDisabled={!entry} dirty={!!entry && JSON.stringify(entry) !== opened} problems={problems} onSave={save}
      headerRight={form && !form.failed && entry && (
        <HStack spacing={2}>
          <Text fontSize="xs" color="fg.subtle">Date</Text>
          <Input type="date" {...field} w="9.5rem" value={entry.entryDate} max={form.today} onChange={(e) => set("entryDate", e.target.value)} aria-label="Date" data-testid="entry-date" />
        </HStack>
      )}
      footerLeft={entry && <Text fontSize="sm" color="fg.subtle" data-testid="entry-words">{words}</Text>}>
      {(tried) => (
        <>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the form…</Text>}
          {form?.failed && <LoadProblem what="the entry form" />}
          {form && !form.failed && entry && (
            <Box display="grid" gap={5}>
              {/* The step's input (owner 2026-12-02): what it was given, what it used so far, what it may take now */}
              <Box border="1px solid" borderColor="border.default" borderRadius="md" bg="bg.subtle" data-testid="entry-available">
                <HStack px={3} pt={2} justify="space-between" wrap="wrap">
                  <Text fontSize="sm" fontWeight="600" color="fg.heading">{`Input for this step: ${card.source.label}`}</Text>
                  <Text fontSize="xs" color="fg.subtle">{`Waste allowed ${formatNumber(card.allowance)}, used ${formatNumber(t.waste + t.notAccounted)}`}</Text>
                </HStack>
                <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }}>
                  {figure("Total input", formatNumber(card.source.given), sourceOpen ? `${card.source.label} still open` : `planned ${formatNumber(card.plannedIn)}`, "entry-input-total")}
                  {figure("Used so far", formatNumber(t.taken ?? t.good + t.waste + t.notAccounted), `${formatNumber(t.good)} good, ${formatNumber(t.waste + t.notAccounted)} waste`, "entry-input-used")}
                  {figure("May take now", formatNumber(t.available), null, "entry-input-available", "blue.600")}
                  {figure("This entry", full && !goodTyped ? "-" : formatNumber(taking > t.available ? taking : used), taking > t.available ? "more than it may take" : full && !goodTyped ? "enter the good" : `${formatNumber(good)} good, ${formatNumber(waste + fraction)} waste`, "entry-input-this", taking > t.available ? "indicator.red.fg" : undefined)}
                </Grid>
              </Box>
              {ranTooLong && (
                <Box p={3} borderRadius="md" border="1px solid" borderColor="red.200" bg="red.50" data-testid="entry-ran-too-long">
                  <Text fontSize="sm" fontWeight="600" color="red.700">
                    {`The timer ran ${hm(Number(form.measured.minutes))}${form.measured.firstStartedAt ? ` since ${new Date(form.measured.firstStartedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}: it was left running`}
                  </Text>
                  <Text fontSize="xs" color="red.700" mt={0.5}>{`More than a shift has (${hm(longestShift)}). Choose its real time, or type the running minutes below.`}</Text>
                  <HStack mt={2} spacing={2} wrap="wrap">
                    {untilShiftEnd && (
                      <Button size="xs" colorScheme="red" variant={entry.runningMinutes === String(untilShiftEnd.minutes) ? "solid" : "outline"} onClick={useShiftEnd} data-testid="ran-until-shift-end">
                        {`Until its ${untilShiftEnd.shift.name} shift ended: ${timeOf(untilShiftEnd.start)} → ${timeOf(untilShiftEnd.end)} (${hm(untilShiftEnd.minutes)})`}
                      </Button>
                    )}
                    {plannedRun > 0 && (
                      <Button size="xs" colorScheme="red" variant={entry.runningMinutes === String(plannedRun) && !entry.fromTime ? "solid" : "outline"} onClick={usePlanned} data-testid="ran-planned">
                        {`Its planned minutes (${plannedRun} min)`}
                      </Button>
                    )}
                  </HStack>
                </Box>
              )}
              {!measuredShown && (
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                  <>
                <FormControl><FormLabel {...label}>Shift</FormLabel>
                  <Select {...field} value={entry.shiftId} onChange={(e) => set("shiftId", e.target.value)} placeholder={form.shifts.length ? undefined : "No shifts set up"}>{form.shifts.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Workstation</FormLabel>
                  <Select {...field} value={entry.machineId} onChange={(e) => set("machineId", e.target.value)}>{form.machines.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Operator</FormLabel>
                  <Select {...field} value={entry.operatorId} onChange={(e) => set("operatorId", e.target.value)} placeholder={form.people.length ? "Choose" : "No floor people set up"}>{form.people.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</Select></FormControl>
                <FormControl><FormLabel {...label}>Make-ready minutes</FormLabel><Input type="number" min={0} {...field} value={entry.makeReadyMinutes} onChange={(e) => set("makeReadyMinutes", e.target.value)} /></FormControl>
                <FormControl isInvalid={tried && ranTooLong && entry.runningMinutes === ""}><FormLabel {...label}>Running minutes</FormLabel><Input type="number" min={0} {...field} value={entry.runningMinutes} onChange={(e) => set("runningMinutes", e.target.value)} /></FormControl>
                {/* ERPNext's Time Log: when it ran (optional); the running minutes come from it when left blank */}
                <FormControl><FormLabel {...label}>From Time</FormLabel><Input type="datetime-local" {...field} value={entry.fromTime ?? ""} onChange={(e) => set("fromTime", e.target.value)} aria-label="From Time" /></FormControl>
                <FormControl><FormLabel {...label}>To Time</FormLabel><Input type="datetime-local" {...field} value={entry.toTime ?? ""} onChange={(e) => set("toTime", e.target.value)} aria-label="To Time" /></FormControl>
                  </>
              </Grid>
              )}
              {subs.length > 0 && (
                <FormControl isInvalid={tried && !entry.subOperation} maxW={{ md: "50%" }}><FormLabel {...label}>Sub Operation</FormLabel>
                  <Select {...field} value={entry.subOperation} onChange={(e) => setEntry((x) => ({ ...x, subOperation: e.target.value, completion: e.target.value !== lastSub.subOperation ? "partial" : x.completion }))} aria-label="Sub Operation" data-testid="entry-sub-operation">
                    {subs.map((x) => <option key={x.subOperation} value={x.subOperation}>{`${x.lineNo}. ${x.label} (${x.status}, ${formatNumber(x.completedQty)} done)`}</option>)}
                  </Select></FormControl>
              )}
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4} alignItems="start">
                {/* Completion (owner 2026-12-02): a choice, not a tick. Fully complete: the step takes no more, the rest is waste */}
                <FormControl isInvalid={tried && full && (sourceOpen || earlierSub)}><FormLabel {...label}>Completion</FormLabel>
                  <Select {...field} value={entry.completion} onChange={(e) => set("completion", e.target.value)} aria-label="Completion" data-testid="entry-completion">
                    <option value="partial">Partially complete</option>
                    <option value="full" disabled={earlierSub}>Fully complete</option>
                  </Select>
                  <FormHelperText fontSize="xs" mt={1}>{full ? "The step takes no more" : "More entries to come"}</FormHelperText></FormControl>
                <FormControl isInvalid={tried && (taking > t.available || !whole(entry.good) || (taking <= 0 && !full) || (full && !goodTyped))}><FormLabel {...label}>{`${subLabel} (${unit})`}</FormLabel>
                  <Input type="number" min={0} {...field} value={entry.good} onChange={(e) => set("good", e.target.value)} aria-label="Good" /></FormControl>
                <FormControl><FormLabel {...label}>{`Waste (${unit})`}</FormLabel>
                  <Input {...field} value={goodTyped ? formatNumber(waste + fraction) : ""} placeholder="From the good" isReadOnly bg="bg.muted" aria-label="Waste" data-testid="entry-waste"
                    color={waste + fraction > 0 ? "indicator.orange.fg" : undefined} fontWeight={waste + fraction > 0 ? "600" : undefined} />
                  <FormHelperText fontSize="xs" mt={1}>{full ? `${formatNumber(t.available)} it may take, less the good` : "Worked out when fully complete"}</FormHelperText></FormControl>
              </Grid>
              {form.floorStock.length > 0 && (
                <Box>
                  <HStack justify="space-between" mb={1}>
                    <Text {...label} mb={0}>Floor stock used (inks, glue): from the Production Floor</Text>
                    {floorLacks.length > 0 && (
                      <Button size="xs" colorScheme="blue" variant="outline" onClick={askStore} isLoading={asking} data-testid="ask-store">Ask the store</Button>
                    )}
                  </HStack>
                  {form.floorStock.map((l, i) => {
                    const short = n(entry.materials[i]?.quantity) > n(l.onFloor);
                    return (
                      <Box key={l._id ?? l.mrLineId} mb={2} data-testid={`floor-line-${i}`}>
                        <HStack>
                          <Text fontSize="sm" flex="1">{`${l.itemName} · ${l.mrNumber}`}<Text as="span" color="fg.subtle">{` (still to use ${formatNumber(l.stillToUse)} ${l.uom})`}</Text></Text>
                          <Input type="number" min={0} step="0.001" {...field} w="8rem" value={entry.materials[i]?.quantity ?? ""} aria-label={`Used ${l.itemName}`} borderColor={short ? "red.400" : field.borderColor}
                            onChange={(e) => set("materials", entry.materials.map((m, j) => (j === i ? { ...m, quantity: e.target.value } : m)))} />
                          <Text fontSize="sm" w="2.5rem">{l.uom}</Text>
                        </HStack>
                        {/* Where it is now: on the floor (what can be used), in the store, on its way */}
                        <Text fontSize="xs" color={n(l.onFloor) > 0 ? "fg.subtle" : "red.500"} data-testid={`floor-where-${i}`}>
                          {`On the floor ${formatNumber(n(l.onFloor))} ${l.uom}`}
                          {n(l.coming) > 0 ? ` · on its way ${formatNumber(n(l.coming))} ${l.uom}` : ""}
                          {` · in ${l.storeName || "the store"} ${formatNumber(n(l.inStore))} ${l.uom}`}
                        </Text>
                        {(l.heldBy ?? []).length > 0 && (
                          <Text fontSize="xs" color="indicator.orange.fg" data-testid={`floor-held-${i}`}>
                            {`This job may use ${formatNumber(n(l.mayTake))} ${l.uom} now: the rest is held for ${l.heldBy.join(", ")} (this job's is bought: Low stock list)`}
                          </Text>
                        )}
                      </Box>
                    );
                  })}
                  {asked && <Text fontSize="xs" color={asked.ok ? "green.600" : "red.500"} data-testid="ask-store-answer">{asked.text}</Text>}
                </Box>
              )}
              {taking > t.available && <Text fontSize="sm" color="indicator.red.fg" data-testid="entry-over">{`${formatNumber(taking)} entered: more than the ${formatNumber(t.available)} it may take`}</Text>}
            </Box>
          )}
        </>
      )}
    </ErpDialog>
  );
}
