import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Grid, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import QcReadings from "./QcReadings";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { judgeRow, readingsBody, unmarkedOf } from "./qcRules";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };

/**
 * An Operation Card's in-process quality check (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In
 * Process, against a Job Card): its operation's check list for its product's category, the readings judged as typed;
 * accepted when all pass, else rejected. A step with no check list says where to set one up. QC by quantity (owner
 * 2026-12-13, the setting): how many of what is still to inspect it accepted and rejected; only the accepted go on, the
 * rejected wait for a Rejection Note. Counts only (owner 2026-12-14, the setting, on unless said): no check list, readings
 * or sample: how many passed and failed (a whole card: pass or fail). The final flow (owner 2026-12-14): the IPQC Request it
 * decides (the oldest waiting, or `requestId`), its process's QC template marked Pass or Defect, and its whole quantity
 * split into accepted, rejected, rework (where the Process Master allows it) and on hold
 */
export default function ProcessQcDialog({ cardId, requestId = null, onClose, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [rows, setRows] = useState([]);
  const [head, setHead] = useState({ inspectionDate: "", sampleSize: "1", note: "" });
  const [qty, setQty] = useState({ accepted: "", rejected: "0", onHold: "0", holdReason: "" });
  const [verdict, setVerdict] = useState("pass");
  const [reqId, setReqId] = useState("");
  const [rework, setRework] = useState("0");
  useEffect(() => {
    let live = true;
    apiClient.get(`/process-quality-checks/opc/${cardId}/form`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setRows(res.data.checks.map((c) => ({ ...c, note: "" })));
      setHead({ inspectionDate: res.data.today, sampleSize: "1", note: "" });
      // The final flow: the request asked (or the oldest waiting), all of it accepted to start with
      const reqs = res.data.requests || [];
      const first = reqs.find((r) => r._id === requestId || r.id === requestId) || reqs[0];
      setReqId(first ? first._id : "");
      setQty({ accepted: String(first ? first.quantity : res.data.toInspect ?? ""), rejected: "0", onHold: "0", holdReason: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [cardId, requestId]);
  const request = (form?.requests || []).find((r) => r._id === reqId) || null;
  const marks = !!form?.marks;
  const unmarked = marks ? rows.filter((r) => !["pass", "fail"].includes(r.result)).map((r) => r.parameter) : [];
  const pickRequest = (id) => {
    setReqId(id);
    const r = (form?.requests || []).find((x) => x._id === id);
    if (r) { setQty({ accepted: String(r.quantity), rejected: "0", onHold: "0", holdReason: "" }); setRework("0"); }
  };
  const co = !!form?.countsOnly;
  const failed = marks ? false : co ? !form?.byQuantity && verdict === "fail" : rows.some((r) => judgeRow(r) === "fail");
  const byQty = !!form?.byQuantity;
  const n = (v) => Number(v || 0);
  const unit = form?.card?.unit || "";
  const fmt = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  // Quality Hold (owner 2026-12-14): a count put aside with a reason, decided later on the card (Decide hold)
  // The final flow: the four buckets make the request's whole quantity
  const sum = n(qty.accepted) + n(qty.rejected) + n(qty.onHold) + (request ? n(rework) : 0);
  const over = byQty && !request && Math.round((sum - n(form.toInspect)) * 1000) > 0;
  const notWhole = !!request && Math.round((sum - n(request.quantity)) * 1000) !== 0;
  const negative = byQty && (n(qty.accepted) < 0 || n(qty.rejected) < 0 || n(qty.onHold) < 0 || n(rework) < 0);
  const words = request ? { a: "Accepted", r: "Rejected" } : co ? { a: "Pass", r: "Fail" } : { a: "Accepted", r: "Rejected" };
  const holdWhy = byQty && n(qty.onHold) > 0 && qty.holdReason.trim().length < 5;
  return (
    <ErpDialog isOpen onClose={onClose} size="3xl" scroll testId="process-qc-dialog" title={`${form?.flow ? form.qcType : "In-process check"}${form?.card ? `: ${form.card.number} · ${form.card.label}` : ""}`} cancelLabel="Close" busy={busy} danger={failed}
      showSave={!!form?.checkList || co} saveLabel={co && byQty ? "Save" : failed ? (co ? "Save as fail" : "Save as rejected") : (co ? "Save as pass" : "Save as accepted")}
      problems={[!co && unmarkedOf(rows).length ? `Mark each check by hand: ${unmarkedOf(rows).join(", ")}` : "", unmarked.length ? `Mark each parameter Pass or Defect: ${unmarked.join(", ")}` : "",
        failed && !head.note.trim() ? (co ? "Say what is wrong (a note)" : "A rejected check needs a note: what is wrong") : "",
        notWhole ? `Accepted, rejected, rework and on hold make ${fmt(sum)} ${unit}: ${request.number} is ${fmt(request.quantity)} ${unit}, all of it decided at once` : "",
        over ? `${words.a}, ${words.r.toLowerCase()} and on hold make ${fmt(sum)} ${unit}: more than the ${fmt(form.toInspect)} ${unit} still to inspect` : "", negative ? `${words.a}, ${words.r.toLowerCase()}${request ? ", rework" : ""} and on hold are 0 or more` : "",
        holdWhy ? "Say why the pieces are on hold (5 characters or more)" : ""]}
      onSave={() => onSave({ ...head,
        ...(marks ? { sampleSize: null, checks: rows.map((r) => ({ parameter: r.parameter, result: r.result, note: r.note?.trim() || null })) } : co ? { sampleSize: null, checks: [], ...(byQty ? {} : { result: verdict }) } : { sampleSize: Number(head.sampleSize || 1), checks: readingsBody(rows) }),
        ...(byQty ? { accepted: n(qty.accepted), rejected: n(qty.rejected), onHold: n(qty.onHold), holdReason: n(qty.onHold) > 0 ? qty.holdReason.trim() : null } : {}),
        ...(request ? { requestId: request._id, rework: n(rework) } : {}) })}>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the card…</Text>}
          {form?.failed && <LoadProblem what="the card" />}
          {form?.hint && <Text fontSize="sm" color="indicator.orange.fg" data-testid="process-qc-hint">{form.hint}.</Text>}
          {(form?.checkList || co) && (
            <Box display="grid" gap={4}>
              {(!co || marks) && <Text fontSize="xs" color="fg.subtle">{`${form.checkList.template ? "QC template" : "Check list"} ${form.checkList.name}`}</Text>}
              {request && (
                <FormControl maxW="28rem"><FormLabel {...label}>IPQC Request</FormLabel>
                  <Select {...field} value={reqId} onChange={(e) => pickRequest(e.target.value)} aria-label="IPQC Request" data-testid="process-qc-request">
                    {form.requests.map((r) => <option key={r._id} value={r._id}>{`${r.number} · entry ${r.rowNo} · ${fmt(r.quantity)} ${r.unit}`}</option>)}
                  </Select></FormControl>
              )}
              <Grid templateColumns={{ base: "1fr 1fr", md: "10rem 10rem" }} gap={4}>
                <FormControl><FormLabel {...label}>Date</FormLabel><Input type="date" {...field} value={head.inspectionDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, inspectionDate: e.target.value }))} /></FormControl>
                {co && !byQty && <FormControl><FormLabel {...label}>Result</FormLabel>
                  <Select {...field} value={verdict} onChange={(e) => setVerdict(e.target.value)} aria-label="Result" data-testid="process-qc-result"><option value="pass">Pass</option><option value="fail">Fail</option></Select></FormControl>}
                {!co && <FormControl><FormLabel {...label}>Sample (sheets or pieces)</FormLabel><Input type="number" min={1} {...field} value={head.sampleSize} onChange={(e) => setHead((h) => ({ ...h, sampleSize: e.target.value }))} aria-label="Sample size" /></FormControl>}
              </Grid>
              {marks && (
                <Box borderWidth="1px" borderColor="border.default" borderRadius="md" data-testid="process-qc-marks">
                  {rows.map((r, i) => (
                    <Grid key={r.parameter} templateColumns={{ base: "1fr", md: "1fr 9rem 1fr" }} gap={3} px={3} py={2} alignItems="center" borderTopWidth={i ? "1px" : 0} borderColor="border.default">
                      <Text fontSize="sm">{r.parameter}</Text>
                      <Select size="sm" value={r.result || ""} aria-label={`${r.parameter}: Pass or Defect`} data-testid={`process-qc-mark-${i}`}
                        color={r.result === "fail" ? "indicator.red.fg" : undefined} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, result: e.target.value || undefined } : x)))}>
                        <option value="">Mark…</option><option value="pass">Pass</option><option value="fail">Defect</option>
                      </Select>
                      <Input size="sm" value={r.note || ""} maxLength={300} placeholder="Note" aria-label={`${r.parameter} note`} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                    </Grid>
                  ))}
                </Box>
              )}
              {byQty && (
                <Grid templateColumns={{ base: "1fr 1fr", md: request ? "8rem 8rem 8rem 8rem 1fr" : "9rem 9rem 9rem 1fr" }} gap={4} alignItems="end" data-testid="process-qc-quantities">
                  <FormControl><FormLabel {...label}>{`${words.a} (${unit})`}</FormLabel><Input type="number" min={0} {...field} value={qty.accepted} onChange={(e) => setQty((q) => ({ ...q, accepted: e.target.value }))} aria-label="Accepted" data-testid="process-qc-accepted" /></FormControl>
                  <FormControl><FormLabel {...label}>{`${words.r} (${unit})`}</FormLabel><Input type="number" min={0} {...field} value={qty.rejected} onChange={(e) => setQty((q) => ({ ...q, rejected: e.target.value }))} aria-label="Rejected" data-testid="process-qc-rejected" /></FormControl>
                  {request && <FormControl><FormLabel {...label}>{`Rework (${unit})`}</FormLabel>
                    <Input type="number" min={0} {...field} value={rework} isDisabled={!form.reworkAllowed} title={form.reworkAllowed ? undefined : "The Process Master allows no rework for this process"} onChange={(e) => setRework(e.target.value)} aria-label="Rework" data-testid="process-qc-rework" /></FormControl>}
                  <FormControl><FormLabel {...label}>{`On hold (${unit})`}</FormLabel><Input type="number" min={0} {...field} value={qty.onHold} onChange={(e) => setQty((q) => ({ ...q, onHold: e.target.value }))} aria-label="On hold" data-testid="process-qc-on-hold" /></FormControl>
                  <Text fontSize="xs" color="fg.subtle" pb={2} data-testid="process-qc-to-inspect">{request ? `${fmt(request.quantity)} ${unit} to decide` : `${fmt(form.toInspect)} ${unit} to inspect · ${fmt(form.made)} made · ${fmt(n(form.accepted) + n(form.rejected))} inspected before${n(form.onHold) > 0 ? ` · ${fmt(form.onHold)} on hold` : ""}`}</Text>
                </Grid>
              )}
              {byQty && n(qty.onHold) > 0 && (
                <FormControl isRequired><FormLabel {...label}>Why on hold</FormLabel>
                  <Input {...field} value={qty.holdReason} maxLength={300} onChange={(e) => setQty((q) => ({ ...q, holdReason: e.target.value }))} placeholder="e.g. colour shift, waiting for the client's OK sheet" aria-label="Why on hold" data-testid="process-qc-hold-reason" /></FormControl>
              )}
              {!co && !marks && <QcReadings testId="process-qc-readings" rows={rows} onChange={setRows} />}
              <FormControl><FormLabel {...label} color={failed ? "indicator.red.fg" : "fg.subtle"}>{failed && co ? "What is wrong" : failed ? "A reading failed: it is saved as rejected. Say what is done about it" : "Note"}</FormLabel>
                <Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} aria-label="Note" /></FormControl>
            </Box>
          )}
    </ErpDialog>
  );
}
