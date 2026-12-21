import { useEffect, useState } from "react";
import apiClient from "../../../api/client";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { QcDialog } from "./JobWorkDialogs";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";

/**
 * Quality check of job work (owner 2026-12-04: the receipt only counts what came back; QC decides pass or reject).
 * Given a challan (and its inward, else the first waiting), it opens the one QC form of job work: passed pieces are the
 * step's good, rejected go back for rework or are waste. Used on the Subcontracting Order, the Operation Card and the
 * Job work QC list, so it is the same form everywhere
 */
export default function JobWorkQc({ challanId, inwardNo, onClose, onDone }) {
  const [challan, setChallan] = useState(null);
  const { busy, act } = useDocAction();
  useEffect(() => {
    if (!challanId) { setChallan(null); return; }
    apiClient.get(`/job-work/${idOf(challanId)}`).then((res) => setChallan(res.data ?? null)).catch(() => setChallan(null));
  }, [challanId]);
  const waiting = (challan?.inwards ?? []).filter((w) => !w.cancelledAt && w.qcStatus === "pending");
  const inward = waiting.find((w) => !inwardNo || w.inwardNo === inwardNo) ?? null;
  const save = async (body) => {
    const done = await act(() => apiClient.post(`/job-work/${idOf(challan)}/inwards/${inward.inwardNo}/qc`, body),
      { title: "QC saved", message: `${challan.number}: ${body.accepted} passed${body.rejected > 0 ? `, ${body.rejected} failed: decide rework, scrap or waste on its Rejection Note` : ""}` }, "Not saved");
    if (done) { onDone?.(); onClose(); }
  };
  return <QcDialog isOpen={!!challanId && !!inward} onClose={onClose} challan={challan} inward={inward} onSave={save} busy={busy} />;
}
