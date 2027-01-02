import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FormControl, Select, SimpleGrid } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { ReasonDialog } from "../../../shared/doc";
import JobWorkerOptions from "./JobWorkerOptions";

const idOf = (x) => x?._id ?? x?.id;
const select = { size: "sm", fontSize: "0.8rem" };

/**
 * A job work order made (manufacturing step 10; PDF pages 13-14): for an operation placed at a job worker, or from its
 * machine's breakdown entry (downtimeId). The job worker (the card's first), how many of its input go (what is still to
 * run by default), the expected return (the card's by default), and the challan's vehicle,
 * transporter and e-way bill. Another job worker than the card's says why. Made as a draft: its page sends it
 */
export default function JobWorkDialog({ isOpen, onClose, woId, seq, downtimeId = null }) {
  const navigate = useNavigate();
  const [c, setC] = useState(null);
  const [f, setF] = useState({});
  useEffect(() => {
    if (!isOpen) return;
    apiClient.get(`/shop-floor/${woId}/${seq}`).then((res) => {
      const jw = res.data.jobWork;
      // What is here; nothing here: straight from the job worker before
      const there = (jw.away || []).reduce((t, a) => t + a.left, 0);
      const first = there > 0 && (jw.stillToRun || 0) - there <= 0 ? jw.away[0] : null;
      setC(res.data);
      setF({
        machineId: idOf(jw.workers.find((w) => w.planned || w.does)) || "", quantity: String(Math.floor(first ? Math.min(jw.stillToRun || 0, first.left) : Math.max(0, (jw.stillToRun || 0) - there))), expectedReturn: jw.planned?.returnDate || "",
        vehicle: "", transporter: "", ewayBill: "", changeReason: "", fromJwoId: first?.jwoId || "",
      });
    }).catch(() => setC(false));
  }, [isOpen, woId, seq]);
  const jw = c?.jobWork;
  const planned = jw?.workers?.find((w) => w.planned);
  // Goods still at the job worker before: here (us), or straight from there, all of what is there (owner 2027-01-01)
  const away = jw?.away || [];
  const awayAll = away.reduce((t, a) => t + a.left, 0);
  const from = (id) => setF((x) => ({ ...x, fromJwoId: id, quantity: String(Math.floor(id ? Math.min(jw.stillToRun || 0, away.find((a) => a.jwoId === id)?.left || 0) : Math.max(0, (jw.stillToRun || 0) - awayAll))) }));
  const other = !!(planned && f.machineId && f.machineId !== idOf(planned));
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <ReasonDialog
      isOpen={isOpen}
      title={c ? `Job work: ${c.op.seq} ${c.op.label}` : "Job work"}
      prompt={jw ? `${jw.stillToRun} ${c.op.inUnit} still to run${jw.outside ? `, ${jw.outside} at job workers` : ""}. Made as a draft: send it from its page.` : ""}
      placeholder="Note (optional)"
      confirmLabel="Make job work order"
      colorScheme="blue"
      minLength={0}
      validate={() => (!jw ? "Reading the operation" : !f.machineId ? "Choose the job worker" : !(Number(f.quantity) > 0) ? "How many go?" : !f.expectedReturn ? "When does it come back?" : other && f.changeReason.trim().length < 5 ? "Say why another job worker than the card's" : "")}
      onClose={onClose}
      onConfirm={async (note) => {
        const res = await apiClient.post("/job-work", {
          woId, seq: Number(seq), downtimeId, machineId: f.machineId, quantity: Number(f.quantity), expectedReturn: f.expectedReturn,
          vehicle: f.vehicle || null, transporter: f.transporter || null, ewayBill: f.ewayBill || null, note: note || null, ...((jw.away || []).length ? { fromJwoId: f.fromJwoId || null } : {}), changeReason: other ? f.changeReason : null,
        });
        onClose();
        navigate(`/admin/manufacturing/job-work/view/${idOf(res.data)}`);
      }}
    >
      {jw && (
        <SimpleGrid columns={2} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Job worker</CustomFormLabel>
            <Select {...select} value={f.machineId} onChange={set("machineId")} aria-label="Job worker" data-testid="jw-worker">
              {!f.machineId && <option value="">Choose</option>}
              <JobWorkerOptions workers={jw.workers} label={c.op.label} />
            </Select></FormControl>
          <FormControl><CustomFormLabel>{`Quantity (${c.op.inUnit})`}</CustomFormLabel><CustomInput type="number" value={f.quantity} onChange={set("quantity")} data-testid="jw-quantity" /></FormControl>
          <FormControl><CustomFormLabel>Expected back</CustomFormLabel><CustomInput type="date" value={f.expectedReturn} onChange={set("expectedReturn")} data-testid="jw-return" /></FormControl>
          {away.length > 0 && <FormControl><CustomFormLabel>Goods go from</CustomFormLabel>
            <Select {...select} value={f.fromJwoId} onChange={(e) => from(e.target.value)} aria-label="Goods go from" data-testid="jw-from">
              <option value="">Our factory</option>
              {away.map((a) => <option key={a.jwoId} value={a.jwoId}>{`${a.supplierName}: ${a.left.toLocaleString("en-IN")} there (${a.number})`}</option>)}
            </Select></FormControl>}
          {other && <FormControl gridColumn="span 2"><CustomFormLabel>Why another job worker</CustomFormLabel><CustomInput value={f.changeReason} onChange={set("changeReason")} data-testid="jw-change-reason" /></FormControl>}
          <FormControl><CustomFormLabel>Vehicle</CustomFormLabel><CustomInput value={f.vehicle} onChange={set("vehicle")} /></FormControl>
          <FormControl><CustomFormLabel>Transporter</CustomFormLabel><CustomInput value={f.transporter} onChange={set("transporter")} /></FormControl>
          <FormControl><CustomFormLabel>E-way bill</CustomFormLabel><CustomInput value={f.ewayBill} onChange={set("ewayBill")} /></FormControl>
        </SimpleGrid>
      )}
    </ReasonDialog>
  );
}
