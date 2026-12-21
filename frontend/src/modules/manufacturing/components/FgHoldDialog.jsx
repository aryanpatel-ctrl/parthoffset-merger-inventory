import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Grid, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { formatNumber } from "../../../shared/doc/format.js";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/**
 * Decide hold (owner 2026-12-20, final QC's fourth bucket): the pieces an FG Quality Check put on hold, line by line, split
 * into accepted (usable), rejected (quarantine, with its reason) and rework (quarantine, then Start rework). Accepted is
 * what is not rejected or reworked
 */
export default function FgHoldDialog({ fqc, onClose, onSave, busy }) {
  const open = (fqc?.lines ?? []).filter((l) => l.onHold > 0);
  const [rows, setRows] = useState(open.map((l) => ({ lineNo: l.lineNo, rejected: "0", rework: "0", rejectReasonId: "" })));
  const [note, setNote] = useState("");
  const [reasons, setReasons] = useState([]);
  useEffect(() => {
    let live = true;
    apiClient.get(`/fg-quality-checks/form/${fqc.receipt._id ?? fqc.receipt.id}`).then((res) => live && setReasons(res.data.rejectReasons ?? [])).catch(() => live && setReasons([]));
    return () => { live = false; };
  }, [fqc]);
  const set = (i, k, v) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const acc = (i) => open[i].onHold - n(rows[i]?.rejected) - n(rows[i]?.rework);
  const wrong = open.some((l, i) => acc(i) < 0 || [rows[i]?.rejected, rows[i]?.rework].some((v) => !(Number.isInteger(n(v)) && n(v) >= 0)));
  const noReason = open.some((l, i) => n(rows[i]?.rejected) > 0 && !rows[i]?.rejectReasonId);
  return (
    <ErpDialog isOpen onClose={onClose} size="3xl" testId="fg-hold-dialog" title={`Decide hold: ${fqc.number}`} saveLabel="Save decision" busy={busy} cancelLabel="Close"
      problems={[wrong ? "Rejected and rework are whole pieces, no more than is on hold" : "", noReason ? "Rejected pieces need a reject reason" : ""]}
      onSave={() => onSave({ lines: open.map((l, i) => ({ lineNo: l.lineNo, accepted: acc(i), rejected: n(rows[i].rejected), rework: n(rows[i].rework), rejectReasonId: rows[i].rejectReasonId || null })), note: note.trim() || null })}>
      <Box display="grid" gap={5}>
        {open.map((l, i) => (
          <Box key={l.lineNo} data-testid={`fg-hold-line-${l.lineNo}`}>
            <Text fontSize="sm" fontWeight="semibold">{l.itemName}</Text>
            <Text fontSize="xs" color="fg.subtle">{`${l.orderNumber} · batch ${l.batch} · ${formatNumber(l.onHold)} on hold: ${l.holdReason}`}</Text>
            <Grid templateColumns={{ base: "1fr 1fr", md: "7rem 7rem 7rem 1fr" }} gap={3} mt={2} alignItems="end">
              <FormControl><FormLabel {...label}>Accepted</FormLabel><Input {...field} textAlign="right" isReadOnly value={formatNumber(Math.max(0, acc(i)))} aria-label={`Accepted ${l.itemName}`} /></FormControl>
              <FormControl><FormLabel {...label}>Rejected</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={rows[i].rejected} aria-label={`Rejected ${l.itemName}`} onChange={(e) => set(i, "rejected", e.target.value)} /></FormControl>
              <FormControl><FormLabel {...label}>Rework</FormLabel><Input type="number" min={0} {...field} textAlign="right" value={rows[i].rework} aria-label={`Rework ${l.itemName}`} onChange={(e) => set(i, "rework", e.target.value)} /></FormControl>
              <FormControl><FormLabel {...label}>Reject reason</FormLabel>
                <Select {...field} value={rows[i].rejectReasonId} isDisabled={n(rows[i].rejected) === 0} placeholder="Choose" aria-label={`Reject reason ${l.itemName}`} onChange={(e) => set(i, "rejectReasonId", e.target.value)}>
                  {reasons.map((x) => <option key={x._id} value={x._id}>{x.label}</option>)}
                </Select></FormControl>
            </Grid>
          </Box>
        ))}
        <FormControl><FormLabel {...label}>Note</FormLabel><Input {...field} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></FormControl>
      </Box>
    </ErpDialog>
  );
}
