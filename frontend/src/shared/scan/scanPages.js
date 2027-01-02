import { docPageOf, docTypeName } from "../doc/docPages";

/**
 * Where a scanned code opens (the backend's scan answer, one match): a document on its own page, a work order's
 * operation on its Shop Floor page, a tool on the Tools list searched to it, an item on its stock page, a machine on
 * its form. null: it has no page of its own
 */
export const pageOfMatch = (m) => {
  if (!m) return null;
  if (m.kind === "operation") return { to: `/admin/manufacturing/shop-floor/${m.woId}/${m.seq}` };
  if (m.kind === "tool") return { to: "/admin/tools", state: { q: m.code } };
  if (m.kind === "machine") return { to: `/admin/machine/update/${m._id}` };
  if (m.kind === "item") return { to: `/admin/inventory/stock/item/${m.itemType}/${m._id}` };
  // A finished goods receipt is read on its Work Order
  if (m.docType === "FGR" && m.woId) return { to: `/admin/work-order/view/${m.woId}` };
  const to = docPageOf(m.docType, m._id);
  return to ? { to } : null;
};

/** A match in words: "Work Order WO-2026-0128" */
export const wordsOfMatch = (m) => (m.kind === "document" ? `${docTypeName(m.docType)} ${m.code}` : m.label);

/** The matches that open somewhere */
export const openable = (matches) => (matches || []).filter((m) => pageOfMatch(m));
