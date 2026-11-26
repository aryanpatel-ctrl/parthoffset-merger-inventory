/**
 * The Job Card printed (owner 2026-11-23: its page merged into Production Planning, which opens this in a tab of its
 * own): the Job Card's own print layout, read only, printed once it is read.
 */
import JobCardForm from "./JobCardGenerateForm";

export default function JobCardPrint() {
  return <JobCardForm isReadOnly triggerPrint />;
}
