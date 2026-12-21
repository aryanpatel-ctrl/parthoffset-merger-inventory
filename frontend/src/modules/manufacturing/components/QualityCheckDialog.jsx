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
 * category has none), and its lot split into accepted and rejected (with its reason). The sample: 1 piece or more.
 * Four buckets (owner 2026-12-20, as the in-process check): rejected, rework and on hold (with why) are typed; accepted is
 * the rest.
 * Counts only (owner 2026-12-14, the setting, on unless said): just how many passed and how many failed, and why they failed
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
      setLines(f.lines.map((l) => ({ lineNo: l.lineNo, accepted: String(l.quantity), rejected: "0", rework: "0", onHold: "0", holdReason: "", rejectReasonId: "", checks: l.checks.map((c) => ({ ...c, note: "" })) })));
      setHead({ inspectionDate: f.today, sampleSize: f.countsOnly ? "" : "1", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, receiptId]);

  const rows = form?.lines ?? [];
  const co = !!form?.countsOnly;
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const accOf = (r, i) => r.quantity - n(lines[i]?.rejected) - n(lines[i]?.rework) - n(lines[i]?.onHold);
  const wrong = rows.some((r, i) => accOf(r, i) < 0 || ["rejected", "rework", "onHold"].some((k) => !(Number.isInteger(n(lines[i]?.[k])) && n(lines[i]?.[k]) >= 0)) || (n(lines[i]?.rejected) > 0 && !lines[i]?.rejectReasonId));
  const holdWhy = rows.some((r, i) => n(lines[i]?.onHold) > 0 && String(lines[i]?.holdReason ?? "").trim().length < 5);
  // A product whose check failed and nothing of it rejected needs a note
  const failedAccepted = rows.filter((r, i) => (lines[i]?.checks ?? []).some((c) => judgeRow(c) === "fail") && n(lines[i]?.rejected) + n(lines[i]?.rework) + n(lines[i]?.onHold) === 0);
  const lot = rows.reduce((t, r) => t + r.quantity, 0);
  const badSample = !co && !(Number.isInteger(n(head.sampleSize)) && n(head.sampleSize) >= 1 && n(head.sampleSize) <= lot);
  const failed = failedAccepted.length > 0;
  const save = () => onSave({ ...head, lines: lines.map((l, i) => ({ ...l, accepted: accOf(rows[i], i), rejected: n(l.rejected), rework: n(l.rework), onHold: n(l.onHold), holdReason: n(l.onHold) > 0 ? l.holdReason.trim() : null, checks: readingsBody(l.checks) })) });

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="4xl" scroll testId="qc-dialog" title={`Quality Check${form?.receipt ? `: ${form.receipt.number}` : ""}`} saveLabel="Save decision" busy={busy} saveDisabled={!form || form.failed || !rows.length || !!form.hint}
      problems={[!co && unmarkedOf(lines.flatMap((l) => l.checks ?? [])).length ? `Mark each check by hand: ${[...new Set(unmarkedOf(lines.flatMap((l) => l.checks ?? [])))].join(", ")}` : "", wrong ? (co ? "Fail, rework and on hold are whole pieces, no more than was received, and failed pieces have a reason" : "Rejected, rework and on hold are whole pieces, no more than the lot, and rejected pieces have a reason") : "", holdWhy ? "Say why the pieces are on hold (5 characters or more)" : "", badSample ? "The sample is a whole number from 1 to the lot" : "", failed && !head.note.trim() ? "A failed check with nothing rejected needs a note: why it is accepted" : ""]} onSave={save}>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the receipt…</Text>}
          {form?.failed && <LoadProblem what="the receipt" />}
          {form && !form.failed && (
            <Box display="grid" gap={5}>
              <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
                <FormControl><FormLabel {...label}>Inspection date</FormLabel><Input type="date" {...field} value={head.inspectionDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, inspectionDate: e.target.value }))} /></FormControl>
                {!co && <FormControl isInvalid={badSample}><FormLabel {...label}>{`Sample size (1 to ${formatNumber(lot)} pieces)`}</FormLabel><Input type="number" min={1} max={lot} {...field} value={head.sampleSize} onChange={(e) => setHead((h) => ({ ...h, sampleSize: e.target.value }))} aria-label="Sample size" /></FormControl>}
              </Grid>
              {rows.map((r, i) => (
                <Box key={r.lineNo} data-testid={`qc-product-${r.lineNo}`}>
                  <Flex justify="space-between" align="baseline" mb={2} gap={3} wrap="wrap">
                    <Box>
                      <Text fontSize="sm" fontWeight="semibold">{r.itemName}</Text>
                      <Text fontSize="xs" color="fg.subtle">{`${r.orderNumber} · batch ${r.batch} · ${formatNumber(r.quantity)} received${r.extra > 0 ? ` (${formatNumber(r.extra)} of them extra, beyond the order)` : ""}${co ? "" : ` · ${r.checkList ? `check list ${r.checkList.name}` : r.hint ? "no check list" : "the default carton checks (no check list set up yet)"}`}`}</Text>
                      {r.hint && <Text fontSize="sm" color="indicator.orange.fg" data-testid={`qc-hint-${r.lineNo}`}>{`${r.hint}.`}</Text>}
                    </Box>
                  </Flex>
                  {!co && <QcReadings testId={`qc-readings-${r.lineNo}`} rows={lines[i]?.checks ?? []} onChange={(next) => setLine(i, "checks", next)} />}
                  <Grid templateColumns={{ base: "1fr 1fr", md: "7rem 7rem 7rem 7rem 1fr" }} gap={3} mt={3} alignItems="end" data-testid={`qc-buckets-${r.lineNo}`}>
                    <FormControl><FormLabel {...label}>{co ? "Pass" : "Accepted"}</FormLabel><Input {...field} textAlign="right" isReadOnly value={formatNumber(Math.max(0, accOf(r, i)))} aria-label={`${co ? "Pass" : "Accepted"} ${r.itemName}`} /></FormControl>
                    <FormControl><FormLabel {...label}>{co ? "Fail" : "Rejected"}</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={lines[i]?.rejected ?? ""} aria-label={`${co ? "Fail" : "Rejected"} ${r.itemName}`} onChange={(e) => setLine(i, "rejected", e.target.value)} /></FormControl>
                    <FormControl><FormLabel {...label}>Rework</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={lines[i]?.rework ?? ""} aria-label={`Rework ${r.itemName}`} onChange={(e) => setLine(i, "rework", e.target.value)} /></FormControl>
                    <FormControl><FormLabel {...label}>On hold</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={lines[i]?.onHold ?? ""} aria-label={`On hold ${r.itemName}`} onChange={(e) => setLine(i, "onHold", e.target.value)} /></FormControl>
                    {(!co || n(lines[i]?.rejected) > 0) && <FormControl><FormLabel {...label}>{co ? "Why failed" : "Reject reason"}</FormLabel>
                      <Select {...field} value={lines[i]?.rejectReasonId ?? ""} isDisabled={n(lines[i]?.rejected) === 0} placeholder={form.rejectReasons.length ? "Choose" : "No QC reject reasons yet: add them under Master › Reasons"} aria-label={`Reject reason ${r.itemName}`} onChange={(e) => setLine(i, "rejectReasonId", e.target.value)}>
                        {form.rejectReasons.map((x) => <option key={x._id} value={x._id}>{x.label}</option>)}
                      </Select></FormControl>}
                    {n(lines[i]?.onHold) > 0 && <FormControl gridColumn={{ md: "1 / -1" }}><FormLabel {...label}>Why on hold</FormLabel>
                      <Input {...field} maxLength={300} value={lines[i]?.holdReason ?? ""} aria-label={`Why on hold ${r.itemName}`} onChange={(e) => setLine(i, "holdReason", e.target.value)} /></FormControl>}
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
