import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Grid, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const fmt = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/**
 * Transfer to the next step (owner 2026-12-14, the final flow: a WIP Transfer): the step's accepted output, all it may
 * send or part of it, to the next step, which receives it there. What it may send is the server's (accepted, less what
 * it sent before)
 */
export default function TransferDialog({ cardId, onClose, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [v, setV] = useState({ toOpcId: "", quantity: "", note: "" });
  useEffect(() => {
    let live = true;
    apiClient.get(`/wip-transfers/opc/${cardId}/form`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setV({ toOpcId: res.data.to?.[0]?._id ?? "", quantity: String(res.data.available ?? ""), note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [cardId]);
  const q = Number(v.quantity || 0);
  const unit = form?.from?.unit ?? "";
  // Minimum transfer quantity (owner 2026-12-21): a part batch at least that; the last, once completed, is all that is left
  const min = Number(form?.minTransfer || 0);
  const belowMin = !!form && !form.why && min > 0 && q > 0 && q < min - 0.0005 && (!form.final || q < Number(form.available) - 0.0005);
  return (
    <ErpDialog isOpen onClose={onClose} size="lg" testId="transfer-dialog" title={`Transfer to the next step${form?.from ? `: ${form.from.number} · ${form.from.label}` : ""}`} cancelLabel="Close" busy={busy}
      showSave={!!form && !form.failed && !form.why} saveLabel="Transfer"
      problems={[form && !form.why && !(q > 0) ? "The quantity is more than 0" : "", form && !form.why && Math.round((q - Number(form.available)) * 1000) > 0 ? `At most ${fmt(form.available)} ${unit} may be sent now` : "",
        belowMin ? (form.final ? `At least ${fmt(min)} ${unit} at a time: send all that is left (${fmt(form.available)})` : `At least ${fmt(min)} ${unit} at a time (Process Master: minimum transfer quantity)`) : ""]}
      onSave={() => onSave({ toOpcId: v.toOpcId || null, quantity: q, note: v.note.trim() || null })}>
      {!form && <Text fontSize="sm" color="fg.subtle">Reading the step…</Text>}
      {form?.failed && <LoadProblem what="the step" />}
      {form?.why && <Text fontSize="sm" color="fg.muted" data-testid="transfer-why">{form.why}.</Text>}
      {form && !form.failed && !form.why && (
        <Box display="grid" gap={4}>
          <Text fontSize="sm" color="fg.muted" data-testid="transfer-figures">{`${fmt(form.given)} ${unit} accepted · ${fmt(form.sent)} sent before · ${fmt(form.available)} may go now${min > 0 ? ` · at least ${fmt(min)} at a time` : ""}`}</Text>
          <Grid templateColumns={{ base: "1fr", md: "1fr 10rem" }} gap={4}>
            <FormControl><FormLabel {...label}>To</FormLabel>
              <Select {...field} value={v.toOpcId} isDisabled={form.to.length < 2} onChange={(e) => setV((x) => ({ ...x, toOpcId: e.target.value }))} aria-label="To step" data-testid="transfer-to">
                {form.to.map((t) => <option key={t._id} value={t._id}>{`${t.label} · ${t.number}`}</option>)}
              </Select></FormControl>
            <FormControl><FormLabel {...label}>{`Quantity (${unit})`}</FormLabel>
              <Input type="number" min={0} {...field} value={v.quantity} onChange={(e) => setV((x) => ({ ...x, quantity: e.target.value }))} aria-label="Quantity" data-testid="transfer-quantity" /></FormControl>
          </Grid>
          <FormControl><FormLabel {...label}>Note</FormLabel>
            <Input {...field} value={v.note} maxLength={1000} onChange={(e) => setV((x) => ({ ...x, note: e.target.value }))} placeholder="e.g. pallet 3, trolley B" aria-label="Note" /></FormControl>
        </Box>
      )}
    </ErpDialog>
  );
}
