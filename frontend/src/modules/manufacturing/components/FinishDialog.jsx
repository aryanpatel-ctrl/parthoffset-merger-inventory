import { useEffect, useState } from "react";
import { Box, Checkbox, FormControl, FormLabel, Input, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { ErpGrid } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };

/**
 * Finish (manufacturing F5; ERPNext: the Work Order's Finish): how many pieces of each product the job gives now, never
 * more than its last step gave less what was received; a final receipt completes the job
 */
export default function FinishDialog({ isOpen, onClose, job, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [qty, setQty] = useState({});
  const [final, setFinal] = useState(false);
  const [date, setDate] = useState("");
  const [scrapKg, setScrapKg] = useState("");
  useEffect(() => {
    if (!isOpen || !job) return undefined;
    let live = true;
    setForm(null);
    setFinal(false);
    apiClient.get(`/production-jobs/${job._id ?? job.id}/finish-form`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setDate(res.data.today);
      setScrapKg(res.data.scrapKg ? String(res.data.scrapKg) : "0");
      setQty(Object.fromEntries(res.data.rows.map((r, i) => [i, r.max > 0 ? String(r.max) : ""])));
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, job]);
  if (!job) return null;
  const rows = form?.rows ?? [];
  const over = rows.some((r, i) => Number(qty[i] || 0) > r.max);
  const pieces = rows.reduce((t, r, i) => t + Number(qty[i] || 0), 0);
  // What a last receipt leaves short of what it makes: its process loss (ERPNext: Consider Process Loss)
  const short = rows.reduce((t, r, i) => (r.stopped ? t : t + Math.max(0, r.productionQty - r.received - Number(qty[i] || 0))), 0);
  // Good pieces its last step gave beyond what may be received (the over-production allowance): said, never dropped in
  // silence (2026-11-26: packing gave 6,078, the final receipt took the order's 6,000 and the 78 were nowhere)
  const beyond = rows.reduce((t, r, i) => (r.stopped ? t : t + Math.max(0, r.made - r.received - Number(qty[i] || 0) - Math.max(0, r.max - Number(qty[i] || 0)))), 0);
  const save = () => onSave({ receiptDate: date, final, scrapKg: scrapKg === "" ? null : Number(scrapKg), lines: rows.map((r, i) => ({ sobId: r.sobId, orderId: r.orderId, quantity: Number(qty[i] || 0) })).filter((l) => l.quantity > 0) });

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" testId="finish-dialog" title={`Finish: ${job.number}`} saveLabel="Receive" busy={busy} saveDisabled={!form || form.failed}
      problems={[over ? "A product gets more than its last step gave" : "", pieces <= 0 && !final ? "Enter the pieces received (or mark it final)" : ""]} onSave={save}>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading what it gave…</Text>}
          {form?.failed && <LoadProblem what="what the job gave" />}
          {form && !form.failed && (
            <Box display="grid" gap={4}>
              <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm">
                Each product's pieces go to the finished goods store, waiting for their QC. Its material is used out of the job's work in process in the same share.
              </Box>
              <ErpGrid testId="finish-rows" rows={rows} rowKey={(r, i) => `${r.sobId}-${i}`} columns={[
                { key: "product", label: "Product", render: (r) => <><Text fontSize="sm">{r.productName}</Text><Text fontSize="xs" color="fg.subtle">{`${r.orderNumber} · ${r.sobNumber}`}</Text></> },
                { key: "made", label: "Its last step gave", isNumeric: true, render: (r) => formatNumber(r.made) },
                { key: "received", label: "Received", isNumeric: true, render: (r) => formatNumber(r.received) },
                { key: "qty", label: "Receive now", isNumeric: true, render: (r) => {
                  const i = rows.indexOf(r);
                  return (
                    <Input type="number" min={0} max={r.max} {...field} w="7rem" textAlign="right" value={qty[i] ?? ""} aria-label={`Receive ${r.productName}`}
                      borderColor={Number(qty[i] || 0) > r.max ? "indicator.red.fg" : "border.default"} onChange={(e) => setQty((q) => ({ ...q, [i]: e.target.value }))} />
                  );
                } },
                // What its last step gave waits for its in-process check: not received until it is accepted
                { key: "max", label: "At most", isNumeric: true, render: (r) => (r.waitsForCheck ? <><Text fontSize="sm">{formatNumber(r.max)}</Text><Text fontSize="xs" color="indicator.orange.fg">Waits for its in-process check</Text></> : formatNumber(r.max)) },
              ]} />
              <Box display="flex" gap={4} flexWrap="wrap">
                <FormControl w="12rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Date</FormLabel><Input type="date" {...field} value={date} max={form.today} onChange={(e) => setDate(e.target.value)} /></FormControl>
                <FormControl w="14rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Scrap to the scrap yard (Kg)</FormLabel>
                  <Input type="number" min={0} step="0.001" {...field} value={scrapKg} onChange={(e) => setScrapKg(e.target.value)} aria-label="Scrap Kg" data-testid="finish-scrap" />
                  <Text fontSize="xs" color="fg.subtle" mt={1}>{form.scrapWeighable ? `${formatNumber(form.scrapKg)} Kg from its steps' waste since the last receipt. Weigh the bin and type it if different.` : "Its paper has no size or GSM: weigh the scrap and type it."}</Text></FormControl>
              </Box>
              <Checkbox isChecked={final} onChange={(e) => setFinal(e.target.checked)} data-testid="finish-final">The last receipt: the job makes nothing more (it completes, its work in process all used)</Checkbox>
              {beyond > 0 && <Text fontSize="xs" color="indicator.orange.fg" mt={1} data-testid="finish-beyond">{`${formatNumber(beyond)} good pieces its last step gave are more than the job may receive (the order and its over-production allowance, Settings): they are not received${final ? " and the job completes without them" : ""}.`}</Text>}
              {final && short > 0 && <Text fontSize="xs" color="indicator.red.fg" mt={1} data-testid="finish-loss">{`${formatNumber(short)} pieces short of what it makes: booked as its process loss.`}</Text>}
              <Text fontSize="sm" color={over ? "indicator.red.fg" : "fg.subtle"}>{over ? "More than a product's last step gave" : `${formatNumber(pieces)} pieces received now; ${formatNumber(form.received)} of ${formatNumber(form.toMake)} before`}</Text>
            </Box>
          )}
    </ErpDialog>
  );
}
