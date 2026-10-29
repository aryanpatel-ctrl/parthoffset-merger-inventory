/**
 * How a PO was made, in words, for the PO list, the PO page and its side panel (owner request 2026-10-28: the list
 * showed "-" for a PO bought from an earlier RFQ's quote).
 *
 * The server stores it when the PO is created (po.source, point in time):
 *   rfq             from this RFQ's selected quotation        po.linkedRfq
 *   old_quote       an earlier RFQ's quotation reused          po.source.rfq + po.sourceQuote (re-order after a debit
 *                   note, or an order increase: po.source.reason). linkedRfq stays empty: it drives that RFQ's awards.
 *   rate_contract   Create PO on the RFQ list, rate contract   po.source.ref = contract number
 *   last_purchase   Create PO, the supplier last bought from   po.source.ref = that PO's number
 *   supplier_master Create PO, a supplier set up for the item
 *   manual          a PO made by hand
 * An older PO (before 2026-10-28, not backfilled) has no source: its linkedRfq / sourceQuote still tell most of it.
 */
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;

const REASONS = { debit_note: "re-order after a debit note", order_increase: "order increase" };

/**
 * @returns {{ kind: string, label: string, short: string, note?: string, rfq: { id: string, number: string } | null, earlier: boolean }}
 *   label: the full sentence (hover / PDF-like); short: the list cell (the RFQ number when there is one); note: how an
 *   earlier RFQ's quote was reused; rfq: the RFQ to link to (this one or the earlier one)
 */
export const poSourceOf = (po) => {
  const source = po?.source || {};
  const quote = po?.sourceQuote && typeof po.sourceQuote === "object" ? po.sourceQuote : null;
  const linked = po?.linkedRfq && typeof po.linkedRfq === "object" ? po.linkedRfq : null;
  const kind = source.kind || (idOf(po?.linkedRfq) ? "rfq" : idOf(po?.sourceQuote) ? "old_quote" : "");

  if (kind === "rfq") {
    const number = linked?.rfqNumber || "";
    return { kind, label: number ? `From ${number}` : "From an RFQ", short: number || "RFQ", rfq: idOf(po.linkedRfq) ? { id: idOf(po.linkedRfq), number } : null, earlier: false };
  }
  if (kind === "old_quote") {
    const earlier = source.rfq && typeof source.rfq === "object" ? source.rfq : quote?.vendorRFQ && typeof quote.vendorRFQ === "object" ? quote.vendorRFQ : null;
    const number = earlier?.rfqNumber || "";
    const why = REASONS[source.reason] ? ` · ${REASONS[source.reason]}` : "";
    const q = quote?.quoteNumber ? `quote ${quote.quoteNumber} reused` : "its quote reused";
    return {
      kind,
      // The RFQ number itself (owner 2026-10-28: not the words "Earlier RFQ"); how it was reused is the hint
      label: `${number || "RFQ"} (${q}${why})`,
      note: `${q}${why}`,
      short: number || "RFQ (quote reused)",
      rfq: idOf(earlier) ? { id: idOf(earlier), number } : null,
      earlier: true,
    };
  }
  if (kind === "rate_contract") return { kind, label: `No RFQ · rate contract${source.ref ? ` ${source.ref}` : ""}`, short: source.ref ? `Rate contract ${source.ref}` : "Rate contract", rfq: null, earlier: false };
  if (kind === "last_purchase") return { kind, label: `No RFQ · supplier of the last purchase${source.ref ? ` (${source.ref})` : ""}`, short: "No RFQ · last purchase", rfq: null, earlier: false };
  if (kind === "supplier_master") return { kind, label: "No RFQ · supplier set up for the item in the supplier master", short: "No RFQ · supplier master", rfq: null, earlier: false };
  if (kind === "manual") return { kind, label: "No RFQ · made by hand", short: "No RFQ (manual)", rfq: null, earlier: false };
  return { kind: "", label: "", short: "No RFQ", rfq: null, earlier: false };
};
