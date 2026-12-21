/**
 * A step's three statuses (owner 2026-12-14, the final flow: "production, QC approval and transfer are separate
 * events"), in the document's words. Rules only, no database.
 *
 * - Production: Released (its job not started yet), Waiting for Input (nothing to take), Ready, In Progress, Paused,
 *   Execution Completed (its final entry), Closed (its job closed), Cancelled.
 * - QC: Not Required (its process asks none; an outside step's is its return QC, on its inwards), Pending (made, none of
 *   it inspected yet), Partially Approved (some inspected, more waiting), On Hold, Rework Required / Rejected (QC's
 *   rework or rejected wait for a Rejection Note), Approved. Null before it made anything.
 * - Transfer (the final flow only; null for the job's last step, whose pieces go to the Production Receipt, and before a
 *   step at a job worker, whose challan moves its work): In Transit, Available for Transfer, Partially Transferred,
 *   Fully Transferred (completed, all sent), Received (all sent so far, received), Not Available.
 */
export type ProductionStatus = 'Released' | 'Waiting for Input' | 'Ready' | 'In Progress' | 'Paused' | 'Execution Completed' | 'Closed' | 'Cancelled';
export type QcStatus = 'Not Required' | 'Pending' | 'Partially Approved' | 'On Hold' | 'Rework Required' | 'Rejected' | 'Approved';
export type TransferStatus = 'Not Available' | 'Available for Transfer' | 'Partially Transferred' | 'In Transit' | 'Received' | 'Fully Transferred';

export interface StatusFacts {
  cardStatus: string; jobStatus: string; available: number; firstStep: boolean;
  checkRequired: boolean; made: number; accepted: number; rejected: number; toInspect: number; onHold: number; rejectedWaiting: number; reworkWaiting: number;
  flow: boolean; hasNext: boolean; nextOutside: boolean; final: boolean; transferable: number; transferredOut: number; inTransitOut: number;
}

export const productionStatusOf = (f: StatusFacts): ProductionStatus => {
  if (f.cardStatus === 'cancelled') return 'Cancelled';
  if (f.cardStatus === 'completed') return f.jobStatus === 'closed' ? 'Closed' : 'Execution Completed';
  if (f.cardStatus === 'on_hold') return 'Paused';
  if (f.cardStatus === 'work_in_progress') return 'In Progress';
  if (f.jobStatus === 'not_started' || f.jobStatus === 'open') return 'Released';
  return f.available > 0 ? 'Ready' : 'Waiting for Input';
};

export const qcStatusOf = (f: StatusFacts): QcStatus | null => {
  if (!f.checkRequired) return 'Not Required';
  if (f.made <= 0) return null;
  const inspected = f.accepted + f.rejected;
  if (f.toInspect > 0) return inspected > 0 ? 'Partially Approved' : 'Pending';
  if (f.onHold > 0) return 'On Hold';
  if (f.reworkWaiting > 0) return 'Rework Required';
  if (f.rejectedWaiting > 0) return 'Rejected';
  return f.accepted > 0 ? 'Approved' : 'Rejected';
};

export const transferStatusOf = (f: StatusFacts): TransferStatus | null => {
  if (!f.flow || !f.hasNext || f.nextOutside) return null;
  if (f.inTransitOut > 0) return 'In Transit';
  if (f.transferable > 0) return f.transferredOut > 0 ? 'Partially Transferred' : 'Available for Transfer';
  if (f.transferredOut > 0) return f.final ? 'Fully Transferred' : 'Received';
  return 'Not Available';
};

export const statusesOf = (f: StatusFacts) => ({ production: productionStatusOf(f), qc: qcStatusOf(f), transfer: transferStatusOf(f) });
