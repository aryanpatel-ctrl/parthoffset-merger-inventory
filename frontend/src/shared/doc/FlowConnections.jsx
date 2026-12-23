import ConnectionsPanel from "./ConnectionsPanel";
import { docPageOf, docTypeName, DOC_TYPE_ORDER } from "./docPages";
import { useDocTrail } from "../../modules/order/components/DocTrail";
import { statusText } from "./timelineWords";

/** Internal documents no one opens from a page (the stock ledger's postings: the item's stock page shows them) */
const INTERNAL = ["MATDOC"];
/** A status in words, its short names kept as they are written (Qc done → QC done, Sent for po → Sent for PO) */
const statusWords = (s) => statusText(s).replace(/\b(qc|po|mr|rfq|grn|wip|fg)\b/gi, (m) => m.toUpperCase());

/**
 * One flow pattern on every page (ERP deep dive 2026-12-22 §10.3 rule 4; owner 2026-12-22: PO, RFQ and Review get the
 * right panel like every other page): the documents linked to this one, read from its links (document_links, the
 * same trail as its activity), each kind once with its count, in the flow's order: ERPNext's Connections, read from
 * the links, not typed per page.
 *  - what it was made from: of each kind only the nearest (the PO's RFQ, not every MR of the job above it)
 *  - what was made from it: every document up to three steps down
 * Cancelled documents and the ledger's own postings are left out. `skip`: kinds the page already shows elsewhere
 */
export default function FlowConnections({ id, skip = [] }) {
  const { trail } = useDocTrail(id);
  const flow = (trail?.flow ?? []).filter((d) => d.status !== "cancelled" && !skip.includes(d.docType) && !INTERNAL.includes(d.docType));
  const nearestUp = new Map();
  for (const d of flow.filter((x) => x.depth < 0)) {
    const had = nearestUp.get(d.docType);
    if (!had || d.depth > had.depth) nearestUp.set(d.docType, d);
  }
  const shown = flow.filter((d) => (d.depth < 0 ? nearestUp.get(d.docType)?.depth === d.depth : d.depth <= 3));
  const order = (t) => { const i = DOC_TYPE_ORDER.indexOf(t); return i < 0 ? 999 : i; };
  const items = [...new Set(shown.map((d) => d.docType))].sort((a, b) => order(a) - order(b)).map((type) => {
    const mine = [...new Map(shown.filter((d) => d.docType === type).map((d) => [d._id ?? d.id, d])).values()];
    return {
      label: docTypeName(type), count: mine.length,
      docs: mine.map((d) => ({ label: d.label || d.number || "Draft", to: docPageOf(type, d._id ?? d.id) ?? undefined, status: statusWords(d.status) })),
    };
  });
  if (!trail || !items.length) return null;
  return <div data-testid="flow-connections"><ConnectionsPanel variant="side" groups={[{ label: "Connections", items }]} /></div>;
}
