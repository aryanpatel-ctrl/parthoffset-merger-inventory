import { useEffect, useState } from "react";
import {
  Box, Button, Checkbox, FormControl, FormLabel, Grid, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Text,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpGrid } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/** A Job Work Challan (GST Rule 55) from an outside step: what of the job's work in process goes, the vehicle, when it is due back */
export function ChallanDialog({ isOpen, onClose, opcId, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [qty, setQty] = useState({});
  const [head, setHead] = useState({ challanDate: "", dueBack: "", vehicleNo: "", note: "" });
  useEffect(() => {
    if (!isOpen) return undefined;
    let live = true;
    setForm(null);
    apiClient.get(`/job-work/form/${opcId}`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setQty(Object.fromEntries(res.data.lots.map((l, i) => [i, String(l.quantity)])));
      setHead({ challanDate: res.data.today, dueBack: res.data.dueBack, vehicleNo: "", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, opcId]);
  const lots = form?.lots ?? [];
  const over = lots.some((l, i) => n(qty[i]) > l.quantity);
  const total = lots.reduce((t, l, i) => t + n(qty[i]), 0);
  const save = () => onSave({ ...head, lines: lots.map((l, i) => ({ itemId: l.itemId, batch: l.batch, quantity: n(qty[i]) })).filter((l) => l.quantity > 0) });
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl">
      <ModalOverlay />
      <ModalContent data-testid="challan-dialog">
        <ModalHeader fontSize="lg">{`Job Work Challan${form?.supplier ? ` to ${form.supplier.name}` : ""}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the job's work in process…</Text>}
          {form?.failed && <Text fontSize="sm" color="indicator.red.fg">Could not read the job's work in process.</Text>}
          {form && !form.failed && (
            <Box display="grid" gap={4}>
              <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm">
                {`For ${form.opc.operation} (${form.opc.number}, ${form.opc.jobNumber}). It stays the job's at the job worker${form.supplier?.gstin ? ` (GSTIN ${form.supplier.gstin})` : ""}, and comes back within a year.`}
              </Box>
              <ErpGrid testId="challan-lots" rows={lots} rowKey={(l, i) => `${l.itemId}-${l.batch}-${i}`} empty="Nothing is in the job's work in process: send its material first" columns={[
                { key: "item", label: "In its work in process", render: (l) => `${l.itemName}${l.batch ? ` (${l.batch})` : ""}` },
                { key: "have", label: "There", isNumeric: true, render: (l) => `${formatNumber(l.quantity)} ${l.uom}` },
                { key: "send", label: "Sends", isNumeric: true, render: (l) => { const i = lots.indexOf(l); return <Input type="number" min={0} {...field} w="8rem" textAlign="right" value={qty[i] ?? ""} aria-label={`Send ${l.itemName}`} onChange={(e) => setQty((q) => ({ ...q, [i]: e.target.value }))} />; } },
              ]} />
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                <FormControl><FormLabel {...label}>Challan date</FormLabel><Input type="date" {...field} value={head.challanDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, challanDate: e.target.value }))} /></FormControl>
                <FormControl><FormLabel {...label}>Due back by</FormLabel><Input type="date" {...field} value={head.dueBack} onChange={(e) => setHead((h) => ({ ...h, dueBack: e.target.value }))} /></FormControl>
                <FormControl><FormLabel {...label}>Vehicle</FormLabel><Input {...field} value={head.vehicleNo} onChange={(e) => setHead((h) => ({ ...h, vehicleNo: e.target.value }))} aria-label="Vehicle" /></FormControl>
              </Grid>
              <Text fontSize="sm" color={over ? "indicator.red.fg" : "fg.subtle"}>{over ? "More than its work in process holds" : `${formatNumber(total)} going`}</Text>
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={save} isLoading={busy} isDisabled={!form || form.failed || over || total <= 0}>Send to job worker</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** An inward from the job worker: per line what came back and what was used up there; the outside step's entry (good, final) */
export function InwardDialog({ isOpen, onClose, challan, onSave, busy }) {
  const [rows, setRows] = useState({});
  const [head, setHead] = useState({ inwardDate: "", supplierDocNo: "", good: "", final: false, notAccountedReasonId: "" });
  const [reasons, setReasons] = useState([]);
  useEffect(() => {
    if (!isOpen || !challan) return;
    setRows(Object.fromEntries(challan.lines.map((l) => [l.lineNo, { back: String(l.outstanding), used: "0" }])));
    setHead({ inwardDate: "", supplierDocNo: "", good: "", final: false, notAccountedReasonId: "" });
    apiClient.get(`/operation-cards/${challan.opcId?._id ?? challan.opcId}/entry-form`).then((res) => setReasons(res.data.wasteReasons ?? [])).catch(() => setReasons([]));
  }, [isOpen, challan]);
  if (!challan) return null;
  const over = challan.lines.some((l) => n(rows[l.lineNo]?.back) + n(rows[l.lineNo]?.used) > l.outstanding);
  const any = challan.lines.some((l) => n(rows[l.lineNo]?.back) + n(rows[l.lineNo]?.used) > 0);
  const set = (lineNo, k, v) => setRows((r) => ({ ...r, [lineNo]: { ...r[lineNo], [k]: v } }));
  const save = () => onSave({
    inwardDate: head.inwardDate || undefined, supplierDocNo: head.supplierDocNo,
    lines: challan.lines.map((l) => ({ lineNo: l.lineNo, back: n(rows[l.lineNo]?.back), used: n(rows[l.lineNo]?.used) })),
    entry: { good: n(head.good), final: head.final, notAccountedReasonId: head.notAccountedReasonId || undefined },
  });
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl">
      <ModalOverlay />
      <ModalContent data-testid="inward-dialog">
        <ModalHeader fontSize="lg">{`Inward from ${challan.supplierName}: ${challan.number}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Box display="grid" gap={4}>
            <ErpGrid testId="inward-lines" rows={challan.lines} rowKey={(l) => l.lineNo} columns={[
              { key: "item", label: "Sent", render: (l) => `${l.itemName}${l.batch ? ` (${l.batch})` : ""} · ${formatNumber(l.outstanding)} ${l.uom} still there` },
              { key: "back", label: "Came back", isNumeric: true, render: (l) => <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={rows[l.lineNo]?.back ?? ""} aria-label={`Back ${l.itemName}`} onChange={(e) => set(l.lineNo, "back", e.target.value)} /> },
              { key: "used", label: "Used up there", isNumeric: true, render: (l) => <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={rows[l.lineNo]?.used ?? ""} aria-label={`Used ${l.itemName}`} onChange={(e) => set(l.lineNo, "used", e.target.value)} /> },
            ]} />
            <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
              <FormControl><FormLabel {...label}>{`${challan.operation}: good`}</FormLabel><Input type="number" min={0} {...field} value={head.good} onChange={(e) => setHead((h) => ({ ...h, good: e.target.value }))} aria-label="Good" /></FormControl>
              <FormControl><FormLabel {...label}>The job worker's challan / bill</FormLabel><Input {...field} value={head.supplierDocNo} onChange={(e) => setHead((h) => ({ ...h, supplierDocNo: e.target.value }))} aria-label="Their document" /></FormControl>
              <FormControl><FormLabel {...label}>Inward date</FormLabel><Input type="date" {...field} value={head.inwardDate} onChange={(e) => setHead((h) => ({ ...h, inwardDate: e.target.value }))} aria-label="Inward date" /></FormControl>
            </Grid>
            <Checkbox isChecked={head.final} onChange={(e) => setHead((h) => ({ ...h, final: e.target.checked }))}>{`The step's final entry (${challan.opcNumber} takes no more)`}</Checkbox>
            {head.final && (
              <FormControl w={{ md: "50%" }}><FormLabel {...label}>What the step did not account for, why</FormLabel>
                <Select {...field} placeholder="Choose (when something is not accounted for)" value={head.notAccountedReasonId} onChange={(e) => setHead((h) => ({ ...h, notAccountedReasonId: e.target.value }))}>
                  {reasons.map((r) => <option key={r._id ?? r.id} value={r._id ?? r.id}>{r.label}</option>)}
                </Select></FormControl>
            )}
            <Text fontSize="sm" color={over ? "indicator.red.fg" : "fg.subtle"}>{over ? "More than is still at the job worker" : "What came back goes into the job's work in process; what was used up there is out of stock."}</Text>
          </Box>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={save} isLoading={busy} isDisabled={over || !any || (!n(head.good) && !head.final)}>Record inward</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
