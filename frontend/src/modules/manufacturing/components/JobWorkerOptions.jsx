const idOf = (x) => x?._id ?? x?.id;
const line = (w) => <option key={idOf(w)} value={idOf(w)}>{w.name}{w.planned ? " (the card's)" : ""}</option>;

/**
 * A job worker list's options (owner 2026-12-27: any process may go to any job worker): those the master names for the
 * process first, then all the others
 */
export default function JobWorkerOptions({ workers, label }) {
  const named = workers.filter((w) => w.does);
  const others = workers.filter((w) => !w.does);
  if (!named.length || !others.length) return workers.map(line);
  return (
    <>
      <optgroup label={`For ${label}`}>{named.map(line)}</optgroup>
      <optgroup label="Other job workers">{others.map(line)}</optgroup>
    </>
  );
}
