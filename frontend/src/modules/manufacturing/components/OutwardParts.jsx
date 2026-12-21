import { useEffect, useState } from "react";
import { Badge, Box, Flex, FormControl, FormHelperText, FormLabel, Grid, Input, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiHome, FiTruck } from "react-icons/fi";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import NoticeLine from "../../../shared/doc/NoticeLine";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { formatNumber } from "../../../shared/doc/format.js";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const idOf = (x) => (x ? x._id ?? x.id ?? x : "");
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * Where a Ready step runs (owner 2026-12-03), asked once when its Operation Card is opened: In house (on our machine;
 * its page as it is) or Outward (to a job worker: the order popup). Kept once chosen; closed without a choice it asks
 * again next time.
 *
 *   <RunAtDialog card={card} onInHouse={...} onOutward={...} onClose={...} busy />
 */
export function RunAtDialog({ card, onInHouse, onOutward, onClose, busy }) {
  const [pick, setPick] = useState(null);
  const choices = [
    { key: "in_house", icon: FiHome, title: "In house", text: card.machineName ? `Run it on ${card.machineName}` : "Run it in the plant", color: "blue" },
    { key: "outward", icon: FiTruck, title: "Outward", text: "Send it to a job worker (Subcontracting Order)", color: "orange" },
  ];
  return (
    <ErpDialog isOpen onClose={onClose} size="xl" testId="run-at-dialog" title={`Where does ${card.label} run?`}
      prompt={`${card.number} is ready for ${formatNumber(card.totals.available)} ${card.unitIn}. Choose once: it is kept for the step.`}
      saveLabel={pick === "outward" ? "Next" : "Continue"} busy={busy} problems={pick ? [] : ["Choose In house or Outward"]}
      onSave={() => (pick === "outward" ? onOutward() : onInHouse())}>
      {() => (
        <Grid templateColumns="1fr 1fr" gap={3} role="radiogroup" aria-label="Where it runs">
          {choices.map((c) => (
            <Box key={c.key} as="button" type="button" role="radio" aria-checked={pick === c.key} onClick={() => setPick(c.key)} data-testid={`run-at-${c.key}`}
              textAlign="left" p={4} borderRadius="lg" border="2px solid" borderColor={pick === c.key ? `${c.color}.400` : "border.default"}
              bg={pick === c.key ? `${c.color}.50` : "white"} _hover={{ borderColor: `${c.color}.300` }} transition="all .15s">
              <Flex align="center" gap={2} mb={1}>
                <Box as={c.icon} color={`${c.color}.500`} boxSize={5} />
                <Text fontWeight="700" color="fg.heading">{c.title}</Text>
              </Flex>
              <Text fontSize="xs" color="fg.subtle">{c.text}</Text>
            </Box>
          ))}
        </Grid>
      )}
    </ErpDialog>
  );
}

/**
 * Outward (owner 2026-12-03): the Subcontracting Order's details for a step: the job worker (from Master › Supplier, Job work;
 * those who ran this process before first), the pieces (what it did in the plant and live orders already taken off),
 * Required By, the rate, a note, and what goes with them. Submit makes the draft order; the page opens it.
 *
 *   <OutwardDialog card={card} onClose={...} onSubmit={(body) => ...} busy />
 */
export function OutwardDialog({ card, onClose, onSubmit, busy }) {
  const opcId = idOf(card);
  const [form, setForm] = useState(null);
  const [v, setV] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`/subcontracting-order/outward-form/${opcId}`).then((res) => {
      if (!live) return;
      const f = res.data;
      setForm(f);
      setV({ supplierId: f.supplierId ? idOf(f.supplierId) : "", qty: String(f.qty ?? ""), scheduleDate: f.scheduleDate ?? "", rate: "", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [opcId]);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const did = (form?.jobWorkers ?? []).filter((w) => w.did);
  const others = (form?.jobWorkers ?? []).filter((w) => !w.did);
  const max = n(form?.qty);
  const problems = !form || form.failed || !v ? [] : [
    form.notYet ?? "",
    !(form.jobWorkers ?? []).length ? "No job workers yet: in Master › Supplier, tick Job work on one" : "",
    !v.supplierId ? "Choose the job worker" : "",
    max <= 0 ? `${card.number} has nothing left to send` : "",
    v.qty === "" || !(n(v.qty) > 0) ? `Enter the ${card.unitIn} to send` : n(v.qty) > max ? `At most ${formatNumber(max)} ${card.unitIn} (what is left of the step)` : "",
    v.qty !== "" && !Number.isInteger(n(v.qty)) ? `The ${card.unitIn} are a whole number` : "",
    v.rate !== "" && !(n(v.rate) >= 0) ? "The rate is 0 or more" : "",
    !v.scheduleDate ? "Give Required By" : v.scheduleDate < (form.transactionDate ?? "") ? "Required By is not before today" : "",
  ].filter(Boolean);
  const submit = () => onSubmit({ supplierId: v.supplierId, qty: n(v.qty), rate: v.rate === "" ? null : n(v.rate), scheduleDate: v.scheduleDate, note: v.note.trim() || null });

  return (
    <ErpDialog isOpen onClose={onClose} size="3xl" scroll testId="outward-dialog" title={`Outward: ${card.number} · ${card.label}`}
      saveLabel="Submit" busy={busy} saveDisabled={!v} problems={problems} onSave={submit}
      footerLeft={<Text fontSize="xs" color="fg.subtle">Submit makes the draft Subcontracting Order and opens it</Text>}>
      {(tried) => (
        <>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading…</Text>}
          {form?.failed && <LoadProblem what="the order details" />}
          {form && !form.failed && v && (
            <Box display="grid" gap={4}>
              {form.notYet && <NoticeLine color="orange" testId="outward-not-yet">{form.notYet}</NoticeLine>}
              <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(3, 1fr)" }} gap={0} border="1px solid" borderColor="border.default" borderRadius="md" bg="bg.subtle" data-testid="outward-figures">
                {[
                  ["Planned", formatNumber(form.plannedIn)],
                  ["Done in the plant", formatNumber(form.done)],
                  ["Left to send", formatNumber(max)],
                ].map(([k, val], i) => (
                  <Box key={k} px={3} py={2} borderLeft={i ? "1px solid" : "none"} borderColor="border.default">
                    <Text fontSize="xs" color="fg.subtle">{k}</Text>
                    <Text fontSize="lg" fontWeight="700" color={i === 2 ? "blue.600" : "fg.heading"}>{val}<Text as="span" fontSize="xs" fontWeight="normal" color="fg.subtle">{` ${card.unitIn}`}</Text></Text>
                  </Box>
                ))}
              </Grid>
              <Grid templateColumns={{ base: "1fr", md: "2fr 1fr 1fr" }} gap={4}>
                <FormControl isInvalid={tried && !v.supplierId}><FormLabel {...label}>Job worker</FormLabel>
                  <Select {...field} value={v.supplierId} onChange={set("supplierId")} placeholder="Choose" aria-label="Job worker" data-testid="outward-job-worker">
                    {did.length > 0 && <optgroup label={`Ran ${card.label} before`}>{did.map((w) => <option key={idOf(w)} value={idOf(w)}>{`${w.name}${w.city ? ` · ${w.city}` : ""}`}</option>)}</optgroup>}
                    {others.length > 0 && <optgroup label={did.length ? "Other job workers" : "Job workers"}>{others.map((w) => <option key={idOf(w)} value={idOf(w)}>{`${w.name}${w.city ? ` · ${w.city}` : ""}`}</option>)}</optgroup>}
                  </Select>
                  <FormHelperText fontSize="xs" mt={1}>From Master › Supplier (Job work)</FormHelperText></FormControl>
                <FormControl isInvalid={tried && (!(n(v.qty) > 0) || n(v.qty) > max)}><FormLabel {...label}>{`Qty (${card.unitIn})`}</FormLabel>
                  <Input type="number" min={0} {...field} value={v.qty} onChange={set("qty")} aria-label="Qty" data-testid="outward-qty" /></FormControl>
                <FormControl isInvalid={tried && !v.scheduleDate}><FormLabel {...label}>Required By</FormLabel>
                  <Input type="date" {...field} value={v.scheduleDate} min={form.transactionDate} onChange={set("scheduleDate")} aria-label="Required By" /></FormControl>
                <FormControl><FormLabel {...label}>Rate a piece</FormLabel>
                  <Input type="number" min={0} step="0.01" {...field} value={v.rate} onChange={set("rate")} aria-label="Rate" /></FormControl>
                <FormControl gridColumn={{ md: "span 2" }}><FormLabel {...label}>Note for the job worker</FormLabel>
                  <Input {...field} value={v.note} onChange={set("note")} maxLength={1000} aria-label="Note" /></FormControl>
              </Grid>
              <Box data-testid="outward-goes">
                <Text {...label}>What goes to the job worker (sent on its challan, made from the order)</Text>
                {(form.goes ?? []).length === 0 ? <Text fontSize="sm" color="fg.subtle">Nothing to send yet.</Text> : (
                  <Table size="sm" variant="simple" border="1px solid" borderColor="border.default">
                    <Thead bg="bg.subtle"><Tr><Th>Item</Th><Th>Batch</Th><Th>From</Th><Th isNumeric>Qty</Th></Tr></Thead>
                    <Tbody>
                      {form.goes.map((g, i) => (
                        <Tr key={i}><Td fontSize="sm">{g.itemName}</Td><Td fontSize="xs" color="fg.subtle">{g.batch || "-"}</Td>
                          <Td><Badge fontSize="10px" textTransform="none" variant="subtle" colorScheme={g.from === "Store" ? "purple" : "blue"}>{g.from}</Badge></Td>
                          <Td isNumeric fontSize="sm">{`${formatNumber(g.quantity)} ${g.uom ?? ""}`}</Td></Tr>
                      ))}
                    </Tbody>
                  </Table>
                )}
                <Text mt={1} fontSize="xs" color="fg.subtle">{`For ${formatNumber(max)} ${card.unitIn}: the paper for them and this step's own material. The challan sends what you set there.`}</Text>
              </Box>
            </Box>
          )}
        </>
      )}
    </ErpDialog>
  );
}

const localNow = (d = new Date()) => {
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Stop downtime (owner 2026-12-03): the machine ready again, its downtime ended now, or at the time typed; then the step can Start
 * again for the rest.
 */
export function EndDowntimeDialog({ down, machineName, onClose, onEnd, busy }) {
  const [to, setTo] = useState(localNow());
  const from = down.from ? localNow(new Date(down.from)) : "";
  const problems = [!to ? "Give when it ran again" : "", to && to > localNow() ? "Not in the future" : ""].filter(Boolean);
  return (
    <ErpDialog isOpen onClose={onClose} size="md" testId="end-downtime-dialog" title={`${machineName ?? "The machine"} is ready again`}
      prompt={`${down.number}: down since ${new Date(down.from).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} (${down.reason}).`}
      saveLabel="Stop downtime" busy={busy} problems={problems} onSave={() => onEnd(to >= localNow() ? null : to)}>
      {() => (
        <FormControl><FormLabel {...label}>Ran again at</FormLabel>
          <Input type="datetime-local" {...field} value={to} min={from || undefined} max={localNow()} onChange={(e) => setTo(e.target.value)} aria-label="Ran again at" />
          <FormHelperText fontSize="xs">Now, or the time it was ready</FormHelperText></FormControl>
      )}
    </ErpDialog>
  );
}
