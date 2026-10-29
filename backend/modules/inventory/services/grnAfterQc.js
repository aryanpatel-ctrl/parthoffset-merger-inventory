const mongoose = require('mongoose');
const { STATUS } = require('../../../core/config/constants');
const { idOf } = require('./shared');

/**
 * What happened to a GRN's rejected goods after QC (user request 2026-10-25: whoever opens the GRN / QC page sees
 * every step, as SAP keeps the inspection lot's decision and shows the later postings). The QC result itself is never
 * changed (point-in-time rule); this is read from the purchase return(s) of the GRN each time, never stored twice.
 *
 * @param {Object} grn - the GRN (plain or document) with items
 * @returns {Promise<null|{ lines, events, summary }>} null when nothing was rejected
 *   lines: one per GRN line with something rejected: { grnItemId, index, itemName, unit, receivedQty, acceptedAtQc,
 *     rejectedAtQc, parts: [{ kind, qty, text }], text, inStockQty, open }
 *   events: timeline [{ at, by, text, doc: { id, number } }], oldest first
 */
const round6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;
const fmt = (q, unit) => `${round6(q).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit || ''}`.trim();
const nameOf = (u) => (u && typeof u === 'object' ? u.name || u.userName || '' : '') || '';

// Communication-log entries worth a line in the GRN's story (the review / retest entries come from reviewLog)
const LOG_TEXT = {
  email_sent: (e, pr) => `${pr.returnNumber} sent to the supplier${e.detail ? ` (${e.detail})` : ''}`,
  decision: (e, pr) => `Supplier's choice on ${pr.returnNumber}: ${e.detail || 'recorded'}`,
  decision_changed: (e, pr) => `Choice on ${pr.returnNumber} changed: ${e.detail || ''}`.trim(),
  goods_returned: (e, pr) => `Goods sent back to the supplier on ${pr.returnNumber}${e.detail ? ` (${e.detail})` : ''}`,
  replacement_received: (e, pr) => `Replacement received for ${pr.returnNumber}${e.detail ? ` (${e.detail})` : ''}`,
  debit_note_settled: (e, pr) => `Debit note settled for ${pr.returnNumber}${e.detail ? ` (${e.detail})` : ''}`,
  supplier_disputed: (e, pr) => `Supplier disputed ${pr.returnNumber}${e.detail ? `: ${e.detail}` : ''}`,
  dispute_resolved: (e, pr) => `Dispute on ${pr.returnNumber} resolved${e.detail ? `: ${e.detail}` : ''}`,
  cancelled: (e, pr) => `${pr.returnNumber} cancelled${e.detail ? `: ${e.detail}` : ''}`,
};
const REVIEW_TEXT = {
  accepted: (r) => `${fmt(r.qty, r.unit)} ${r.itemName} kept (use as is)`,
  retest: (r) => `${fmt(r.qty, r.unit)} ${r.itemName} sent for retest`,
  retest_passed: (r) => `Retest passed: ${fmt(r.qty, r.unit)} ${r.itemName} moved from quarantine into stock`,
  retest_failed: (r) => `Retest failed: ${fmt(r.qty, r.unit)} ${r.itemName} to be returned to the supplier`,
  scrapped: (r) => `${fmt(r.qty, r.unit)} ${r.itemName} scrapped`,
};

const afterQcOf = async (grn) => {
  const items = grn?.items || [];
  if (!items.some((l) => (Number(l.rejectedQty) || 0) > 0)) return null;
  const PurchaseReturn = mongoose.model('PurchaseReturn');
  const prs = await PurchaseReturn.find({ grn: idOf(grn._id), status: { $ne: STATUS.DELETED } })
    .select('returnNumber returnStatus items decision replacement reviewLog communicationLog createdAt createdBy closedAt disposition dispositionRemarks dispatchDate')
    .populate('reviewLog.by', 'name userName')
    .populate('communicationLog.by', 'name userName')
    .populate('createdBy', 'name userName')
    .populate('replacement.grns', 'grnNumber')
    .sort({ createdAt: 1 })
    .lean();
  const live = prs.filter((pr) => pr.returnStatus !== 'cancelled');
  // A return cancelled with its goods taken into stock ("kept", disposition hold) or scrapped: what it still held then
  // was kept / scrapped (its quantities stay as they were at the cancel)
  const cancelledAs = (disposition) => prs.filter((pr) => pr.returnStatus === 'cancelled' && pr.disposition === disposition);
  const keptOnCancel = cancelledAs('hold');
  const scrappedOnCancel = cancelledAs('scrap');

  const lines = items.map((line, index) => {
    const rejected = round6(line.rejectedQty);
    if (!(rejected > 0)) return null;
    const unit = line.unit;
    const mine = (pr) => (pr.items || []).filter((it) => (it.grnItemId && line._id && String(it.grnItemId) === String(line._id))
      || (!it.grnItemId && Number(it.grnItemIndex) === index));
    const sum = (field, from = live) => round6(from.reduce((s, pr) => s + mine(pr).reduce((t, it) => t + (Number(it[field]) || 0), 0), 0));
    const lineIds = new Set(live.flatMap((pr) => mine(pr).map((it) => String(it._id))));
    const passedRetest = round6(live.reduce((s, pr) => s + (pr.reviewLog || [])
      .filter((r) => r.action === 'retest_passed' && lineIds.has(String(r.lineId))).reduce((t, r) => t + (Number(r.qty) || 0), 0), 0));
    const kept = round6(sum('keptQty') + sum('keptQty', keptOnCancel) + sum('returnQty', keptOnCancel));
    const keptAsIs = round6(Math.max(0, kept - passedRetest));
    const retest = sum('retestQty');
    const scrapped = round6(sum('scrappedQty') + sum('scrappedQty', scrappedOnCancel) + sum('returnQty', scrappedOnCancel));
    const toReturn = sum('returnQty');
    const replaced = sum('replacedQty');
    const shortClosed = sum('shortClosedQty');
    const withReturn = live.filter((pr) => mine(pr).some((it) => (Number(it.returnQty) || 0) > 0));
    const parts = [];
    if (passedRetest > 0) parts.push({ kind: 'retest_passed', qty: passedRetest, text: `${fmt(passedRetest, unit)} passed retest (in stock)` });
    if (keptAsIs > 0) parts.push({ kind: 'kept', qty: keptAsIs, text: `${fmt(keptAsIs, unit)} kept, use as is (in stock)` });
    if (retest > 0) parts.push({ kind: 'retest', qty: retest, text: `${fmt(retest, unit)} waiting for retest`, open: true });
    if (scrapped > 0) parts.push({ kind: 'scrapped', qty: scrapped, text: `${fmt(scrapped, unit)} scrapped` });
    if (toReturn > 0) {
      const pr = withReturn[withReturn.length - 1] || {};
      const grns = (pr.replacement?.grns || []).map((g) => g?.grnNumber).filter(Boolean);
      const dispatched = !!pr.dispatchDate;
      // "returned" only once the goods went back (dispatch recorded)
      let text = `${fmt(toReturn, unit)} ${dispatched ? `returned to the supplier on ${new Date(pr.dispatchDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}` : 'to go back to the supplier'}`;
      let open = false;
      if (replaced > 0) text += `, ${fmt(replaced, unit)} replaced${grns.length ? ` (${grns.join(', ')})` : ''}`;
      // A debit note closes the PO line short by itself: said once, as "debit note"
      if (shortClosed > 0 && pr.decision?.type !== 'debit_note') text += `, ${fmt(shortClosed, unit)} not replaced (closed)`;
      const settledQty = round6(replaced + shortClosed);
      if (pr.decision?.type === 'debit_note') text += ['credit_received', 'closed'].includes(pr.returnStatus) ? ', debit note settled' : ', debit note raised';
      else if (pr.returnStatus === 'replacement_pending' || (pr.decision?.type === 'replacement' && settledQty < toReturn - 1e-9)) { text += ', replacement expected'; open = true; }
      if (['draft', 'submitted'].includes(pr.returnStatus)) { text = `${fmt(toReturn, unit)} to be returned (${pr.returnNumber} not sent yet)`; open = true; } else if (!dispatched && !['closed', 'credit_received', 'replacement_received'].includes(pr.returnStatus) && !pr.decision?.type) { text = `${fmt(toReturn, unit)} to be returned (${pr.returnNumber} sent, supplier to choose)`; open = true; }
      parts.push({ kind: 'returned', qty: toReturn, text, open });
    }
    const accounted = round6(kept + retest + scrapped + toReturn);
    if (rejected - accounted > 1e-6) parts.push({ kind: 'quarantine', qty: round6(rejected - accounted), text: `${fmt(rejected - accounted, unit)} in quarantine, waiting for review`, open: true });
    const inStockQty = round6((Number(line.acceptedQty) || 0) + kept);
    return {
      grnItemId: line._id ? String(line._id) : null,
      index,
      itemName: line.itemName,
      unit,
      receivedQty: round6(line.receivedQty),
      acceptedAtQc: round6(line.acceptedQty),
      rejectedAtQc: rejected,
      parts,
      text: parts.map((p) => p.text).join(' · '),
      inStockQty,
      open: parts.some((p) => p.open),
      returns: [...new Set(live.filter((pr) => mine(pr).length).map((pr) => pr.returnNumber))],
    };
  }).filter(Boolean);

  // The story, oldest first: each return opened, every review / retest step, what the supplier did, and the close
  const events = [];
  // The QC itself (as recorded then)
  const qcText = items.map((l) => `${fmt(l.acceptedQty, l.unit)} accepted${(Number(l.rejectedQty) || 0) > 0 ? `, ${fmt(l.rejectedQty, l.unit)} rejected${l.rejectionReasonCode ? ` (${String(l.rejectionReasonCode).replace(/_/g, ' ')})` : ''}` : ''} of ${l.itemName}`).join('; ');
  events.push({ at: grn.qcSubmittedAt || grn.qualityCheckDate, by: nameOf(grn.qualityCheckedBy), text: `QC: ${qcText}`, doc: null });
  prs.forEach((pr) => {
    const doc = { id: String(pr._id), number: pr.returnNumber };
    const rejectedText = (pr.items || []).map((it) => `${fmt(it.rejectedQty, it.unit)} ${it.itemName}`).join(', ');
    events.push({ at: pr.createdAt, by: nameOf(pr.createdBy), text: `${pr.returnNumber} opened for the rejected goods (${rejectedText}), held in quarantine`, doc });
    (pr.reviewLog || []).forEach((r) => {
      const make = REVIEW_TEXT[r.action];
      if (make) events.push({ at: r.at, by: nameOf(r.by), text: `${make(r)}${r.note ? `: "${r.note}"` : ''}`, doc });
    });
    (pr.communicationLog || []).forEach((e) => {
      const make = LOG_TEXT[e.type];
      if (make) events.push({ at: e.at, by: nameOf(e.by) || e.byName || '', text: make(e, pr), doc });
    });
    // "Nothing to return after review" is the return's own wording for kept or retested goods: said plainly here
    const closedWhy = /^Nothing to return after review/i.test(pr.dispositionRemarks || '') ? 'nothing left to return' : pr.dispositionRemarks;
    if (pr.returnStatus === 'closed' && pr.closedAt) events.push({ at: pr.closedAt, by: '', text: `${pr.returnNumber} closed${closedWhy ? `: ${closedWhy}` : ''}`, doc });
  });
  events.sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));

  // One sentence for the page's notice: what followed, and what is in stock from this receipt in the end
  const allUnits = [...new Set(items.map((l) => l.unit))];
  const received = items.reduce((s, l) => s + (Number(l.receivedQty) || 0), 0);
  const inStock = round6(items.reduce((s, l) => s + (Number(l.acceptedQty) || 0), 0) + lines.reduce((s, l) => s + (l.inStockQty - l.acceptedAtQc), 0));
  const story = lines.length === 1 && items.length === 1 ? lines[0].text : lines.map((l) => `${l.itemName}: ${l.text}`).join('; ');
  const total = allUnits.length === 1 ? ` In stock from this receipt: ${round6(inStock).toLocaleString('en-IN', { maximumFractionDigits: 3 })} of ${fmt(received, allUnits[0])}.` : '';
  const summary = `${story}.${total}`;
  // Value of the rejected goods that entered stock after QC (kept / passed a retest): their quarantine "in" rows. The
  // GRN's own stock value stays as posted (point in time); this is shown under it
  const released = await mongoose.model('InventoryTransaction').find({
    referenceType: 'GRN', referenceId: idOf(grn._id), movementType: 'from_quarantine', quantity: { $gt: 0 }, isCancelled: { $ne: true },
  }).select('itemName unit quantity value').lean();
  const releasedValue = released.length ? {
    lines: [...released.reduce((m, r) => {
      const key = `${r.itemName}|${r.unit}`;
      const cur = m.get(key) || { itemName: r.itemName, unit: r.unit, quantity: 0, value: 0 };
      cur.quantity = round6(cur.quantity + (Number(r.quantity) || 0));
      cur.value = Math.round((cur.value + Math.abs(Number(r.value) || 0)) * 100) / 100;
      return m.set(key, cur);
    }, new Map()).values()],
    total: Math.round(released.reduce((t, r) => t + Math.abs(Number(r.value) || 0), 0) * 100) / 100,
  } : null;
  return { lines, events, summary, open: lines.some((l) => l.open), releasedValue };
};

module.exports = { afterQcOf };
