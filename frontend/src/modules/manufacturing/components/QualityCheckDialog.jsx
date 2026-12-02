import { useEffect, useState } from "react";
import { Box, Flex, FormControl, FormLabel, Grid, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import QcReadings from "./QcReadings";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { judgeRow, readingsBody, unmarkedOf } from "./qcRules";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * An FG Quality Check (manufacturing F6; ERPNext: Quality Inspection; SAP: the usage decision): each product of the
 * receipt on its category's check list (its readings judged as they are typed; the default carton checks when its
 * category has none), and its lot split into accepted and rejected (with its reason). The sample: 1 piece or more
 */
export default function QualityCheckDialog({ isOpen, onClose, receiptId, onSave, busy }) {
  const [form, setForm] = useState(null);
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
      setLines(f.lines.map((l) => ({ lineNo: l.lineNo, accepted: String(l.quantity), rejected: "0", rejectReasonId: "", checks: l.checks.map((c) => ({ ...c, note: "" })) })));
      setHead({ inspectionDate: f.today, sampleSize: "1", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, receiptId]);

  const rows = form?.lines ?? [];
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const wrong = rows.some((r, i) => n(lines[i]?.accepted) + n(lines[i]?.rejected) !== r.quantity || (n(lines[i]?.rejected) > 0 && !lines[i]?.rejectReasonId));
  // A product whose check failed and nothing of it rejected needs a note
  const failedAccepted = rows.filter((r, i) => (lines[i]?.checks ?? []).some((c) => judgeRow(c) === "fail") && n(lines[i]?.rejected) === 0);
  const lot = rows.reduce((t, r) => t + r.quantity, 0);
  const badSample = !(Number.isInteger(n(head.sampleSize)) && n(head.sampleSize) >= 1 && n(head.sampleSize) <= lot);
  const failed = failedAccepted.length > 0;
  const save = () => onSave({ ...head, lines: lines.map((l) => ({ ...l, accepted: n(l.accepted), rejected: n(l.rejected), checks: readingsBody(l.checks) })) });

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="4xl" scroll testId="qc-dialog" title={`Quality Check${form?.receipt ? `: ${form.receipt.number}` : ""}`} saveLabel="Save decision" busy={busy} saveDisabled={!form || form.failed || !rows.length || !!form.hint}
      problems={[unmarkedOf(lines.flatMap((l) => l.checks ?? [])).length ? `Mark each check by hand: ${[...new Set(unmarkedOf(lines.flatMap((l) => l.checks ?? [])))].join(", ")}` : "", wrong ? "Each lot's accepted and rejected add up to what it holds, and rejected pieces have a reason" : "", badSample ? "The sample is a whole number from 1 to the lot" : "", failed && !head.note.trim() ? "A failed check with nothing rejected needs a note: why it is accepted" : ""]} onSave={save}>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the receipt…</Text>}
          {form?.failed && <LoadProblem what="the receipt" />}
          {form && !form.failed && (
            <Box display="grid" gap={5}>
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                <FormControl><FormLabel {...label}>Inspection date</FormLabel><Input type="date" {...field} value={head.inspectionDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, inspectionDate: e.target.value }))} /></FormControl>
                <FormControl isInvalid={badSample}><FormLabel {...label}>{`Sample size (1 to ${formatNumber(lot)} pieces)`}</FormLabel><Input type="number" min={1} max={lot} {...field} value={head.sampleSize} onChange={(e) => setHead((h) => ({ ...h, sampleSize: e.target.value }))} aria-label="Sample size" /></FormControl>
              </Grid>
              {rows.map((r, i) => (
                <Box key={r.lineNo} data-testid={`qc-product-${r.lineNo}`}>
                  <Flex justify="space-between" align="baseline" mb={2} gap={3} wrap="wrap">
                    <Box>
                      <Text fontSize="sm" fontWeight="semibold">{r.itemName}</Text>
                      <Text fontSize="xs" color="fg.subtle">{`${r.orderNumber} · batch ${r.batch} · ${formatNumber(r.quantity)} received · ${r.checkList ? `check list ${r.checkList.name}` : r.hint ? "no check list" : "the default carton checks (no check list set up yet)"}`}</Text>
                      {r.hint && <Text fontSize="sm" color="indicator.orange.fg" data-testid={`qc-hint-${r.lineNo}`}>{`${r.hint}.`}</Text>}
                    </Box>
                  </Flex>
                  <QcReadings testId={`qc-readings-${r.lineNo}`} rows={lines[i]?.checks ?? []} onChange={(next) => setLine(i, "checks", next)} />
                  <Grid templateColumns={{ base: "1fr 1fr", md: "8rem 8rem 1fr" }} gap={3} mt={3} alignItems="end">
                    <FormControl><FormLabel {...label}>Accepted</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={lines[i]?.accepted ?? ""} aria-label={`Accepted ${r.itemName}`} onChange={(e) => { setLine(i, "accepted", e.target.value); setLine(i, "rejected", String(Math.max(0, r.quantity - n(e.target.value)))); }} /></FormControl>
                    <FormControl><FormLabel {...label}>Rejected</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={lines[i]?.rejected ?? ""} aria-label={`Rejected ${r.itemName}`} onChange={(e) => { setLine(i, "rejected", e.target.value); setLine(i, "accepted", String(Math.max(0, r.quantity - n(e.target.value)))); }} /></FormControl>
                    <FormControl><FormLabel {...label}>Reject reason</FormLabel>
                      <Select {...field} value={lines[i]?.rejectReasonId ?? ""} isDisabled={n(lines[i]?.rejected) === 0} placeholder={form.rejectReasons.length ? "Choose" : "No QC reject reasons yet: add them under Master › Reasons"} aria-label={`Reject reason ${r.itemName}`} onChange={(e) => setLine(i, "rejectReasonId", e.target.value)}>
                        {form.rejectReasons.map((x) => <option key={x._id} value={x._id}>{x.label}</option>)}
                      </Select></FormControl>
                  </Grid>
                </Box>
              ))}
              <FormControl><FormLabel {...label} color={failed ? "indicator.orange.fg" : "fg.subtle"}>{failed ? `${failedAccepted.map((r) => r.itemName).join(", ")}: a check failed and nothing is rejected: say why it is accepted` : "Note"}</FormLabel>
                <Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} /></FormControl>
            </Box>
          )}
    </ErpDialog>
  );
}
