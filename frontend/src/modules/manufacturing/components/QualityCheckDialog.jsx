import { useEffect, useState } from "react";
import {
  Box, Button, FormControl, FormLabel, Grid, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Text,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpGrid } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * An FG Quality Check (manufacturing F6; ERPNext: Quality Inspection; SAP: the usage decision): the receipt's checks
 * (pass, fail, not applicable) and each product's lot split into accepted and rejected (with its reason)
 */
export default function QualityCheckDialog({ isOpen, onClose, receiptId, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [checks, setChecks] = useState([]);
  const [lines, setLines] = useState([]);
  const [head, setHead] = useState({ inspectionDate: "", sampleSize: "", note: "" });
  useEffect(() => {
    if (!isOpen || !receiptId) return undefined;
    let live = true;
    setForm(null);
    apiClient.get(`/fg-quality-checks/form/${receiptId}`).then((res) => {
      if (!live) return;
      const f = res.data;
      setForm(f);
      setChecks(f.checks.map((c) => ({ ...c, note: "" })));
      setLines(f.lines.map((l) => ({ lineNo: l.lineNo, accepted: String(l.quantity), rejected: "0", rejectReasonId: "" })));
      setHead({ inspectionDate: f.today, sampleSize: "", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, receiptId]);

  const rows = form?.lines ?? [];
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const wrong = rows.some((r, i) => n(lines[i]?.accepted) + n(lines[i]?.rejected) !== r.quantity || (n(lines[i]?.rejected) > 0 && !lines[i]?.rejectReasonId));
  const failed = checks.some((c) => c.result === "fail");
  const nothingRejected = lines.every((l) => n(l.rejected) === 0);
  const save = () => onSave({ ...head, checks, lines: lines.map((l) => ({ ...l, accepted: n(l.accepted), rejected: n(l.rejected) })) });

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="qc-dialog">
        <ModalHeader fontSize="lg">{`Quality Check${form?.receipt ? `: ${form.receipt.number}` : ""}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the receipt…</Text>}
          {form?.failed && <Text fontSize="sm" color="indicator.red.fg">Could not read the receipt.</Text>}
          {form && !form.failed && (
            <Box display="grid" gap={5}>
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                <FormControl><FormLabel {...label}>Inspection date</FormLabel><Input type="date" {...field} value={head.inspectionDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, inspectionDate: e.target.value }))} /></FormControl>
                <FormControl><FormLabel {...label}>Sample size (pieces)</FormLabel><Input type="number" min={0} {...field} value={head.sampleSize} onChange={(e) => setHead((h) => ({ ...h, sampleSize: e.target.value }))} /></FormControl>
              </Grid>
              <Box>
                <Text fontSize="sm" fontWeight="semibold" mb={2}>Checks</Text>
                <ErpGrid testId="qc-checks" rows={checks} rowKey={(c) => c.parameter} columns={[
                  { key: "parameter", label: "Check" },
                  { key: "result", label: "Result", render: (c) => (
                    <Select {...field} w="10rem" value={c.result} aria-label={`Result: ${c.parameter}`} onChange={(e) => setChecks((cs) => cs.map((x) => (x.parameter === c.parameter ? { ...x, result: e.target.value } : x)))}>
                      <option value="pass">Pass</option><option value="fail">Fail</option><option value="na">Not applicable</option>
                    </Select>
                  ) },
                  { key: "note", label: "Note", render: (c) => <Input {...field} value={c.note} onChange={(e) => setChecks((cs) => cs.map((x) => (x.parameter === c.parameter ? { ...x, note: e.target.value } : x)))} /> },
                ]} />
              </Box>
              <Box>
                <Text fontSize="sm" fontWeight="semibold" mb={2}>Decision</Text>
                <ErpGrid testId="qc-lines" rows={rows} rowKey={(r) => r.lineNo} columns={[
                  { key: "item", label: "Finished goods", render: (r) => <><Text fontSize="sm">{r.itemName}</Text><Text fontSize="xs" color="fg.subtle">{`${r.orderNumber} · batch ${r.batch}`}</Text></> },
                  { key: "quantity", label: "Received", isNumeric: true, render: (r) => formatNumber(r.quantity) },
                  { key: "accepted", label: "Accepted", isNumeric: true, render: (r) => { const i = rows.indexOf(r); return <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={lines[i]?.accepted ?? ""} aria-label={`Accepted ${r.itemName}`} onChange={(e) => { setLine(i, "accepted", e.target.value); setLine(i, "rejected", String(Math.max(0, r.quantity - n(e.target.value)))); }} />; } },
                  { key: "rejected", label: "Rejected", isNumeric: true, render: (r) => { const i = rows.indexOf(r); return <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={lines[i]?.rejected ?? ""} aria-label={`Rejected ${r.itemName}`} onChange={(e) => { setLine(i, "rejected", e.target.value); setLine(i, "accepted", String(Math.max(0, r.quantity - n(e.target.value)))); }} />; } },
                  { key: "reason", label: "Reject reason", render: (r) => { const i = rows.indexOf(r); return (
                    <Select {...field} value={lines[i]?.rejectReasonId ?? ""} isDisabled={n(lines[i]?.rejected) === 0} placeholder={form.rejectReasons.length ? "Choose" : "No QC reject reasons set up"} aria-label={`Reject reason ${r.itemName}`} onChange={(e) => setLine(i, "rejectReasonId", e.target.value)}>
                      {form.rejectReasons.map((x) => <option key={x._id} value={x._id}>{x.label}</option>)}
                    </Select>
                  ); } },
                ]} />
              </Box>
              <FormControl><FormLabel {...label} color={failed && nothingRejected ? "indicator.orange.fg" : "fg.subtle"}>{failed && nothingRejected ? "A check failed and nothing is rejected: say why it is accepted" : "Note"}</FormLabel>
                <Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} /></FormControl>
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={save} isLoading={busy} isDisabled={!form || form.failed || !rows.length || wrong || (failed && nothingRejected && !head.note.trim())}>Save decision</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
