import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Grid, Input, Select, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { ErpGrid } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const n = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));

/** The lines a number of the step's pieces carry, as the server works them out (the paper for them, the step's material) */
function LinesPreview({ opcId, pieces, testId = "challan-lines" }) {
  const [lines, setLines] = useState(null);
  useEffect(() => {
    if (!(n(pieces) > 0)) { setLines([]); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      apiClient.get(`/job-work/form/${opcId}/lines?pieces=${n(pieces)}`).then((res) => live && setLines(res.data ?? [])).catch(() => live && setLines([]));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [opcId, pieces]);
  return (
    <ErpGrid testId={testId} rows={lines ?? []} rowKey={(l, i) => `${l.itemId}-${l.batch}-${i}`} empty={lines === null ? "Working out the lines…" : "Nothing goes"} columns={[
      { key: "item", label: "Goes on the challan", render: (l) => <><Text fontSize="sm">{l.itemName ?? l.itemId}</Text><Text fontSize="xs" color="fg.subtle">{`${l.source === "store" ? "From the store" : "From the job's work in process"}${l.batch ? ` · batch ${l.batch}` : ""}`}</Text></> },
      { key: "qty", label: "Quantity", isNumeric: true, render: (l) => `${formatNumber(l.quantity)}${l.uom ? ` ${l.uom}` : ""}` },
    ]} />
  );
}

/**
 * Send to job worker (owner 2026-11-26): a DRAFT Job Work Challan (GST Rule 55) of an outside step: how many of the step's
 * pieces go (what the step before gave for it, less what is already out or waiting for QC); the paper for them and the
 * step's own material (the lamination film) follow. Nothing leaves until the draft's Submit
 */
export function ChallanDialog({ isOpen, onClose, opcId, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [head, setHead] = useState({ pieces: "", challanDate: "", dueBack: "", vehicleNo: "", note: "" });
  useEffect(() => {
    if (!isOpen) return undefined;
    let live = true;
    setForm(null);
    apiClient.get(`/job-work/form/${opcId}`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setHead({ pieces: res.data.may > 0 ? String(res.data.may) : "", challanDate: res.data.today, dueBack: res.data.dueBack, vehicleNo: "", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isOpen, opcId]);
  const unit = form?.unitIn ?? "";
  const over = form && n(head.pieces) > n(form.may);
  const save = () => onSave({ pieces: n(head.pieces), challanDate: head.challanDate, dueBack: head.dueBack, vehicleNo: head.vehicleNo, note: head.note });
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" testId="challan-dialog" title={`Send to job worker${form?.supplier ? `: ${form.supplier.name}` : ""}`} saveLabel="Make draft challan" busy={busy} saveDisabled={!form || form.failed}
      problems={[over ? `At most ${formatNumber(form?.may)} ${unit} may go now` : "", form && !form.failed && !(n(head.pieces) > 0) ? (form.may > 0 ? `Enter the ${unit} that go` : "Nothing to send now: the step before gave nothing more for it, or it is all out or waiting for QC") : ""]} onSave={save}>
      {!form && <Text fontSize="sm" color="fg.subtle">Reading what the step may send…</Text>}
      {form?.failed && <LoadProblem what="what the step may send" />}
      {form && !form.failed && (
        <Box display="grid" gap={4}>
          <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm">
            {`For ${form.opc.operation} (${form.opc.number}, ${form.opc.jobNumber}). A draft is made: nothing leaves the factory until you Submit it. It stays the job's at the job worker${form.supplier?.gstin ? ` (GSTIN ${form.supplier.gstin})` : ""} and comes back within a year.`}
          </Box>
          <Grid templateColumns={{ base: "1fr", md: "repeat(4, 1fr)" }} gap={4}>
            <FormControl isInvalid={!!over}><FormLabel {...label}>{`${unit} that go (up to ${formatNumber(form.may)})`}</FormLabel>
              <Input type="number" min={0} {...field} value={head.pieces} aria-label="Pieces that go" onChange={(e) => setHead((h) => ({ ...h, pieces: e.target.value }))} /></FormControl>
            <FormControl><FormLabel {...label}>Challan date</FormLabel><Input type="date" {...field} value={head.challanDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, challanDate: e.target.value }))} /></FormControl>
            <FormControl><FormLabel {...label}>Due back by</FormLabel><Input type="date" {...field} value={head.dueBack} onChange={(e) => setHead((h) => ({ ...h, dueBack: e.target.value }))} /></FormControl>
            <FormControl><FormLabel {...label}>Vehicle</FormLabel><Input {...field} value={head.vehicleNo} onChange={(e) => setHead((h) => ({ ...h, vehicleNo: e.target.value }))} aria-label="Vehicle" /></FormControl>
          </Grid>
          <LinesPreview opcId={opcId} pieces={head.pieces} />
          <FormControl><FormLabel {...label}>Note</FormLabel><Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} aria-label="Note" /></FormControl>
        </Box>
      )}
    </ErpDialog>
  );
}

/** A draft changed before it goes: its pieces (the lines follow), date, vehicle, note */
export function DraftDialog({ isOpen, onClose, challan, onSave, busy }) {
  const [head, setHead] = useState({});
  useEffect(() => {
    if (isOpen && challan) setHead({ pieces: challan.pieces ?? "", challanDate: String(challan.challanDate ?? "").slice(0, 10), vehicleNo: challan.vehicleNo ?? "", note: challan.note ?? "" });
  }, [isOpen, challan]);
  if (!challan) return null;
  const rework = challan.kind === "rework";
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" testId="draft-dialog" title={`Change draft ${challan.number}`} saveLabel="Save draft" busy={busy}
      problems={[!rework && !(n(head.pieces) > 0) ? `Enter the ${challan.unitIn} that go` : ""]}
      onSave={() => onSave({ ...(rework ? {} : { pieces: n(head.pieces) }), challanDate: head.challanDate, vehicleNo: head.vehicleNo, note: head.note })}>
      <Box display="grid" gap={4}>
        <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
          <FormControl><FormLabel {...label}>{`${challan.unitIn} that go`}</FormLabel>
            <Input type="number" min={0} {...field} value={head.pieces} isReadOnly={rework} aria-label="Pieces that go" onChange={(e) => setHead((h) => ({ ...h, pieces: e.target.value }))} /></FormControl>
          <FormControl><FormLabel {...label}>Challan date</FormLabel><Input type="date" {...field} value={head.challanDate} onChange={(e) => setHead((h) => ({ ...h, challanDate: e.target.value }))} /></FormControl>
          <FormControl><FormLabel {...label}>Vehicle</FormLabel><Input {...field} value={head.vehicleNo} onChange={(e) => setHead((h) => ({ ...h, vehicleNo: e.target.value }))} aria-label="Vehicle" /></FormControl>
        </Grid>
        {!rework && <LinesPreview opcId={challan.opcId?._id ?? challan.opcId} pieces={head.pieces} testId="draft-lines" />}
        <FormControl><FormLabel {...label}>Note</FormLabel><Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} aria-label="Note" /></FormControl>
      </Box>
    </ErpDialog>
  );
}

/**
 * An inward from the job worker (owner 2026-11-26): how many of the step's pieces came back; they come into the job's
 * work in process and WAIT FOR THEIR QC (the step takes them only once accepted). Each line's back / used follow from the
 * pieces (store material used in the same share), changeable by hand
 */
export function InwardDialog({ isOpen, onClose, challan, onSave, busy }) {
  const [rows, setRows] = useState({});
  const [typed, setTyped] = useState({});
  const [head, setHead] = useState({ inwardDate: "", supplierDocNo: "", received: "" });
  const out = challan?.piecesOut ?? null;
  const shareOf = (received) => (out ? Math.min(1, n(received) / out) : 1);
  const fill = (received, keep = {}) => Object.fromEntries((challan?.lines ?? []).map((l) => {
    const v = String(Math.round(l.outstanding * shareOf(received) * 1000) / 1000);
    if (keep[l.lineNo]) return [l.lineNo, rows[l.lineNo]];
    return [l.lineNo, l.source === "store" ? { back: "0", used: v } : { back: v, used: "0" }];
  }));
  useEffect(() => {
    if (!isOpen || !challan) return;
    const received = out !== null ? String(out) : "";
    setHead({ inwardDate: "", supplierDocNo: "", received });
    setTyped({});
    setRows(Object.fromEntries(challan.lines.map((l) => [l.lineNo, l.source === "store" ? { back: "0", used: String(l.outstanding) } : { back: String(l.outstanding), used: "0" }])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, challan]);
  if (!challan) return null;
  const unit = challan.unitIn ?? "";
  const over = challan.lines.some((l) => n(rows[l.lineNo]?.back) + n(rows[l.lineNo]?.used) > l.outstanding);
  const any = challan.lines.some((l) => n(rows[l.lineNo]?.back) + n(rows[l.lineNo]?.used) > 0);
  const tooMany = out !== null && n(head.received) > out;
  const setReceived = (v) => { setHead((h) => ({ ...h, received: v })); setRows(fill(v, typed)); };
  const set = (lineNo, k, v) => { setTyped((t) => ({ ...t, [lineNo]: true })); setRows((r) => ({ ...r, [lineNo]: { ...r[lineNo], [k]: v } })); };
  const save = () => onSave({
    inwardDate: head.inwardDate || undefined, supplierDocNo: head.supplierDocNo, received: out !== null ? n(head.received) : undefined,
    lines: challan.lines.map((l) => ({ lineNo: l.lineNo, back: n(rows[l.lineNo]?.back), used: n(rows[l.lineNo]?.used) })),
  });
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="3xl" testId="inward-dialog" title={`Inward from ${challan.supplierName}: ${challan.number}`} saveLabel="Record inward" busy={busy}
      problems={[over ? "More than is still at the job worker is entered on a line" : "", !any ? "Enter what came back (or was used up there)" : "", out !== null && !(n(head.received) > 0) ? `Enter the ${unit} that came back` : "", tooMany ? `Only ${formatNumber(out)} ${unit} are still at ${challan.supplierName}` : ""]} onSave={save}>
      <Box display="grid" gap={4}>
        <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm">
          What came back goes into the job's work in process and waits for its QC: the step takes it only once QC accepts it. QC sends rejected pieces back to the job worker.
        </Box>
        <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={4}>
          {out !== null && (
            <FormControl isInvalid={tooMany}><FormLabel {...label}>{`${unit} that came back (of ${formatNumber(out)} out)`}</FormLabel>
              <Input type="number" min={0} {...field} value={head.received} onChange={(e) => setReceived(e.target.value)} aria-label="Came back" /></FormControl>
          )}
          <FormControl><FormLabel {...label}>The job worker's challan / bill</FormLabel><Input {...field} value={head.supplierDocNo} onChange={(e) => setHead((h) => ({ ...h, supplierDocNo: e.target.value }))} aria-label="Their document" /></FormControl>
          <FormControl><FormLabel {...label}>Inward date</FormLabel><Input type="date" {...field} value={head.inwardDate} onChange={(e) => setHead((h) => ({ ...h, inwardDate: e.target.value }))} aria-label="Inward date" /></FormControl>
        </Grid>
        <ErpGrid testId="inward-lines" rows={challan.lines} rowKey={(l) => l.lineNo} columns={[
          { key: "item", label: "Sent", render: (l) => <><Text fontSize="sm">{`${l.itemName}${l.batch ? ` (${l.batch})` : ""}`}</Text><Text fontSize="xs" color="fg.subtle">{`${l.source === "store" ? "Store material" : "The job's work"} · ${formatNumber(l.outstanding)} ${l.uom} still there`}</Text></> },
          { key: "back", label: "Came back", isNumeric: true, render: (l) => <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={rows[l.lineNo]?.back ?? ""} aria-label={`${l.source === "store" ? "Back to store" : "Back"} ${l.itemName}`} onChange={(e) => set(l.lineNo, "back", e.target.value)} /> },
          { key: "used", label: "Used there", isNumeric: true, render: (l) => <Input type="number" min={0} {...field} w="7rem" textAlign="right" value={rows[l.lineNo]?.used ?? ""} aria-label={`${l.source === "store" ? "Used in the work" : "Used"} ${l.itemName}`} onChange={(e) => set(l.lineNo, "used", e.target.value)} /> },
        ]} />
      </Box>
    </ErpDialog>
  );
}

/**
 * QC of an inward (owner 2026-11-26; 2026-12-04: QC judges, a Rejection Note decides): passed pieces are the step's
 * good and go on; rejected are held until a Rejection Note decides them (rework, scrap or waste). The step is closed by
 * its own Complete, once everything is back and decided
 */
export function QcDialog({ isOpen, onClose, challan, inward, onSave, busy }) {
  const [v, setV] = useState({});
  // Return QC (owner 2026-12-14, the final flow): the process's QC template, each parameter marked Pass or Defect
  const [template, setTemplate] = useState(null);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!isOpen || !inward) return;
    setV({ accepted: String(inward.received ?? ""), rejected: "0", reason: "" });
  }, [isOpen, inward]);
  const opcId = challan?.opcId && typeof challan.opcId === "object" ? challan.opcId._id ?? challan.opcId.id : challan?.opcId;
  useEffect(() => {
    if (!isOpen || !opcId) return undefined;
    let live = true;
    setTemplate(null);
    setRows([]);
    apiClient.get(`/process-quality-checks/opc/${opcId}/form`).then((res) => {
      if (!live) return;
      const f = res.data;
      if (f?.marks && f.checkList) { setTemplate(f.checkList); setRows((f.checks ?? []).map((c) => ({ parameter: c.parameter, result: undefined, note: "" }))); }
    }).catch(() => {});
    return () => { live = false; };
  }, [isOpen, opcId]);
  if (!challan || !inward) return null;
  const unit = challan.unitIn ?? "";
  const received = n(inward.received);
  const setAccepted = (x) => setV((s) => ({ ...s, accepted: x, rejected: String(Math.max(0, Math.round((received - n(x)) * 1000) / 1000)) }));
  const setRejected = (x) => setV((s) => ({ ...s, rejected: x, accepted: String(Math.max(0, Math.round((received - n(x)) * 1000) / 1000)) }));
  const rejected = n(v.rejected);
  const sum = Math.abs(n(v.accepted) + rejected - received) > 0.0005;
  const problems = [
    sum ? `Passed and failed make the ${formatNumber(received)} ${unit} that came back` : "",
    rejected > 0 && String(v.reason ?? "").trim().length < 5 ? "Say why they failed (at least 5 characters)" : "",
    ...rows.filter((r) => !["pass", "fail"].includes(r.result)).map((r) => `${r.parameter}: Pass or Defect?`),
  ];
  const save = () => onSave({ accepted: n(v.accepted), rejected, reason: v.reason, ...(template ? { checks: rows.map((r) => ({ parameter: r.parameter, result: r.result, note: r.note?.trim() || null })) } : {}) });
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="xl" testId="jw-qc-dialog" title={`Return QC: ${challan.number}`} saveLabel="Save QC" busy={busy} problems={problems} onSave={save}>
      <Box display="grid" gap={4}>
        <Text fontSize="sm" color="fg.muted">{`${formatNumber(received)} ${unit} back from ${challan.supplierName} · ${challan.operation}${template ? ` · QC template ${template.name}` : ""}`}</Text>
        {template && (
          <Box borderWidth="1px" borderColor="border.default" borderRadius="md" data-testid="jw-qc-marks">
            {rows.map((r, i) => (
              <Grid key={r.parameter} templateColumns={{ base: "1fr", md: "1fr 8rem 1fr" }} gap={3} px={3} py={2} alignItems="center" borderTopWidth={i ? "1px" : 0} borderColor="border.default">
                <Text fontSize="sm">{r.parameter}</Text>
                <Select size="sm" value={r.result || ""} aria-label={`${r.parameter}: Pass or Defect`} data-testid={`jw-qc-mark-${i}`}
                  color={r.result === "fail" ? "indicator.red.fg" : undefined} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, result: e.target.value || undefined } : x)))}>
                  <option value="">Mark…</option><option value="pass">Pass</option><option value="fail">Defect</option>
                </Select>
                <Input size="sm" value={r.note || ""} maxLength={300} placeholder="Note" aria-label={`${r.parameter} note`} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
              </Grid>
            ))}
          </Box>
        )}
        <Grid templateColumns={{ base: "1fr", md: "repeat(2, 1fr)" }} gap={4}>
          <FormControl><FormLabel {...label}>{`Passed (${unit})`}</FormLabel><Input type="number" min={0} {...field} value={v.accepted ?? ""} onChange={(e) => setAccepted(e.target.value)} aria-label="Accepted" data-testid="jw-qc-passed" /></FormControl>
          <FormControl><FormLabel {...label}>{`Failed (${unit})`}</FormLabel><Input type="number" min={0} {...field} value={v.rejected ?? ""} onChange={(e) => setRejected(e.target.value)} aria-label="Rejected" data-testid="jw-qc-rejected" /></FormControl>
        </Grid>
        {rejected > 0 && (
          <FormControl><FormLabel {...label}>Why failed</FormLabel><Textarea {...field} rows={2} value={v.reason} onChange={(e) => setV((s) => ({ ...s, reason: e.target.value }))} aria-label="Why failed" placeholder="e.g. glue marks on the flap" /></FormControl>
        )}
      </Box>
    </ErpDialog>
  );
}
