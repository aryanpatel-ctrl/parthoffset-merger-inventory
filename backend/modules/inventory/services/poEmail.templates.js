/**
 * Purchase Order emails on the company letterhead (owner's design 2026-10-28): order to the supplier, cancellation
 * notice, hold notices and the delivery reminder. No confirmation is asked (owner decision 2026-10-28): the supplier
 * supplies as per the order.
 *
 * Our company and the supplier as the PO has them (point-in-time rule 2026-10-24): the copies taken when the PO was
 * submitted, so an email about the PO (sent again, cancelled, on hold, reminder) names the parties the order was placed
 * with; current settings only for a PO made before the copies existed.
 */
const L = require('../../../core/utils/emailLetterhead');
const { escapeHtml } = require('./rfqEmail.templates');
const { PAYMENT_TERMS } = require('./poPdf.service');
const { companyOf, supplierOf } = require('./partySnapshot');

const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const day = (v) => (v ? DAY.format(new Date(v)) : '-');
const inr = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const poMeta = (po, rev) => [['PO No.', po.poNumber], ...(rev ? [['Revision', String(rev)]] : []), ['Date', day(po.submittedAt || po.createdAt || new Date())]];
/** SUPPLIER (as the PO has it) / DELIVER TO (us, at the PO's delivery address) */
const poParties = (po, supplierName) => {
  const c = companyOf(po);
  const s = supplierOf(po) || {};
  return L.parties(
    { title: 'Supplier', name: supplierName || s.name, lines: L.addressLines({ ...s, address: po.supplierAddress || s.address, gstNo: po.supplierGstNo || s.gstNo }) },
    { title: 'Deliver to', name: c.name, lines: [po.deliveryAddress || c.address] }
  );
};

/** SR. / ITEM DESCRIPTION / QTY / RATE / GST / AMOUNT (before GST, so the lines add up to the taxable value) */
const linesTable = (po) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52, hide: true }, { label: 'Item description' }, { label: 'Qty', align: 'right', width: 90 }, { label: 'Rate (₹)', align: 'right', width: 90 }, { label: 'GST', align: 'center', width: 60, hide: true }, { label: 'Amount (₹)', align: 'right', width: 110 }],
  (po.items || []).map((item, i) => [
    String(i + 1),
    `<span style="font-weight:500;">${escapeHtml(item.itemName)}</span>${item.specification ? `<br><span style="font-size:12px;color:${L.colors.soft};">${escapeHtml(item.specification)}</span>` : ''}`,
    `<span style="font-weight:500;">${escapeHtml(Number(item.quantity).toLocaleString('en-IN'))}</span> <span style="color:${L.colors.muted};">${escapeHtml(item.unit)}</span>`,
    escapeHtml(num(item.rate)),
    `${escapeHtml(item.gstPercent ?? 0)}%`,
    `<span style="font-weight:600;">${escapeHtml(num(item.taxableAmount != null ? item.taxableAmount : item.amount))}</span>`,
  ])
);

const totalsBlock = (po) => L.totals([
  ['Taxable value', inr(po.taxableAmount)],
  ...(po.isInterState || po.igstAmount > 0 ? [['IGST', inr(po.igstAmount)]] : [['CGST', inr(po.cgstAmount)], ['SGST', inr(po.sgstAmount)]]),
  ...(po.freightCharges > 0 ? [['Freight', inr(po.freightCharges)]] : []),
  ...(po.packingCharges > 0 ? [['Packing', inr(po.packingCharges)]] : []),
  ...(po.otherCharges > 0 ? [['Other charges', inr(po.otherCharges)]] : []),
], ['Grand total', inr(po.totalAmount)]);

/** The order itself (PDF attached) */
const poOrder = ({ po, supplierName, url, buyer, resend = false, note, previousTotal }) => {
  const c = companyOf(po);
  const rev = po.revision > 0 ? po.revision : 0;
  const label = rev ? `${po.poNumber} (Revision ${rev})` : po.poNumber;
  const subject = `${resend ? 'Reminder: ' : ''}${rev ? 'Revised ' : ''}Purchase Order ${label} from ${c.name}`;
  const deliverBy = day(po.expectedDeliveryDate);
  const terms = PAYMENT_TERMS[po.paymentTerms] || po.paymentTerms || '';
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.poNumber} - total ${inr(po.totalAmount)} - please supply by ${deliverBy}`,
    company: c,
    heading: 'Purchase Order',
    meta: poMeta(po, rev),
    footerNote: 'This link is issued to your company only. Please do not forward this email.',
    body: [
      poParties(po, supplierName),
      L.facts([
        { label: 'Requested by', value: buyer?.name || '' },
        { label: 'Payment terms', value: terms },
        { label: 'Deliver by', value: deliverBy },
        { label: 'PO total', value: inr(po.totalAmount) },
      ]),
      L.intro(supplierName, `${resend ? 'As a reminder, please' : 'Please'} supply the items below as per our purchase order. The PO is also attached to this email as a PDF.`),
      rev ? L.note(`Revised order (Revision ${rev})`, `This order replaces the earlier version of ${escapeHtml(po.poNumber)}${previousTotal != null ? ` (total ${escapeHtml(inr(previousTotal))})` : ''}.${po.revisionReason ? `<br>Change: ${escapeHtml(po.revisionReason)}` : ''}<br>${L.b('Please supply as per this version.')}`) : '',
      note ? L.note(`Message from ${buyer?.name || 'the buyer'}`, escapeHtml(note)) : '',
      linesTable(po),
      totalsBlock(po),
      po.specialInstructions ? L.note('Special instructions', escapeHtml(po.specialInstructions)) : '',
      L.note('Instructions', `Please supply by ${L.b(deliverBy)}. If you cannot, please call us so that we can plan. Quote ${L.b(po.poNumber)} on your invoice and delivery challan.`),
      L.button(url, 'View Order'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = [
    `Dear ${supplierName},`,
    '',
    `${rev ? 'Revised ' : ''}Purchase Order ${label} from ${c.name} (PDF attached).`,
    rev ? `This revision replaces the earlier version${previousTotal != null ? ` (total ${inr(previousTotal)})` : ''}.${po.revisionReason ? ` Change: ${po.revisionReason}` : ''} Please supply as per this version.` : null,
    note ? `Message from ${buyer?.name || 'the buyer'}: ${note}` : null,
    `Deliver by: ${deliverBy}`,
    '',
    ...(po.items || []).map((i, n) => `${n + 1}. ${i.itemName}: ${i.quantity} ${i.unit} x ${inr(i.rate)} (GST ${i.gstPercent ?? 0}%) = ${inr(i.amount)}`),
    '',
    `Grand total: ${inr(po.totalAmount)}`,
    terms ? `Payment terms: ${terms}` : '',
    '',
    `View the order: ${url}`,
    `Please supply by ${deliverBy}. Quote ${po.poNumber} on your invoice and delivery challan.`,
    '',
    `Regards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`,
  ].filter((l) => l !== null).join('\n');
  return { subject, html, text };
};

/** The PO was cancelled after it had been sent */
const poCancelled = ({ po, supplierName, reason, buyer }) => {
  const c = companyOf(po);
  const subject = `Cancelled: Purchase Order ${po.poNumber} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.poNumber} has been cancelled - please do not dispatch`,
    company: c,
    heading: 'Purchase Order Cancelled',
    meta: [['PO No.', po.poNumber], ['Date', day(new Date())]],
    footerNote: 'Please do not forward this email.',
    body: [
      poParties(po, supplierName),
      L.facts([{ label: 'PO No.', value: po.poNumber }, { label: 'PO total', value: inr(po.totalAmount) }, { label: 'Status', value: 'Cancelled', alert: true }]),
      L.intro(supplierName, `Purchase Order ${L.b(po.poNumber)} has been ${L.b('cancelled')}. Please do not dispatch these items.`),
      reason ? L.note('Reason', escapeHtml(reason)) : '',
      L.paragraph('If the goods are already on the way, please contact us so that we can arrange their return or adjustment.'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nPurchase Order ${po.poNumber} has been cancelled. Please do not dispatch these items.${reason ? `\nReason: ${reason}` : ''}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/**
 * A PO the supplier has was put on hold / is still on hold (reminder) / was resumed. The reason for the hold is
 * internal (e.g. the client's payment) and is not sent.
 */
const HOLD_TEXT = {
  held: { heading: 'Purchase Order On Hold', subject: 'On hold', status: 'On hold', line: (n) => `Purchase Order ${n} is ${L.b('on hold')} for now. Please do not dispatch these items until we tell you to go ahead.`, plain: (n) => `Purchase Order ${n} is on hold for now. Please do not dispatch these items until we tell you to go ahead.` },
  reminder: { heading: 'Purchase Order Still On Hold', subject: 'Still on hold', status: 'On hold', line: (n) => `A reminder: Purchase Order ${n} is still ${L.b('on hold')}. Please do not dispatch these items until we tell you to go ahead.`, plain: (n) => `A reminder: Purchase Order ${n} is still on hold. Please do not dispatch these items until we tell you to go ahead.` },
  resumed: { heading: 'Purchase Order Resumed', subject: 'Resumed', status: 'Open', line: (n) => `Purchase Order ${n} is ${L.b('no longer on hold')}. Please go ahead with it as agreed.`, plain: (n) => `Purchase Order ${n} is no longer on hold. Please go ahead with it as agreed.` },
};
const poHoldNotice = ({ po, supplierName, kind, since, buyer }) => {
  const c = companyOf(po);
  const t = HOLD_TEXT[kind];
  const sinceText = kind === 'reminder' && since ? day(since) : null;
  const subject = `${t.subject}: Purchase Order ${po.poNumber} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: t.plain(po.poNumber),
    company: c,
    heading: t.heading,
    meta: [['PO No.', po.poNumber], ['Date', day(new Date())]],
    footerNote: 'Please do not forward this email.',
    body: [
      poParties(po, supplierName),
      L.facts([{ label: 'PO No.', value: po.poNumber }, { label: 'Status', value: t.status, alert: kind !== 'resumed' }, { label: 'On hold since', value: sinceText || '' }]),
      L.intro(supplierName, t.line(L.b(po.poNumber))),
      kind !== 'resumed' ? L.paragraph('If the goods are already on the way, please contact us.') : '',
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\n${t.plain(po.poNumber)}${sinceText ? `\nOn hold since: ${sinceText}` : ''}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** Delivery reminder (user decision 2026-10-24): the PO's delivery date has passed and goods are still due */
const poDeliveryReminder = ({ po, supplierName, dueDate, daysLate, pending = [], note, buyer }) => {
  const c = companyOf(po);
  const dueText = day(dueDate);
  const lines = pending.slice(0, 8);
  const subject = `Delivery reminder: Purchase Order ${po.poNumber} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.poNumber} was due on ${dueText} - items not received yet`,
    company: c,
    heading: 'Delivery Reminder',
    meta: [['PO No.', po.poNumber], ['Date', day(new Date())]],
    footerNote: 'Please do not forward this email.',
    body: [
      poParties(po, supplierName),
      L.facts([{ label: 'PO No.', value: po.poNumber }, { label: 'Was due on', value: dueText, alert: true }, { label: 'Days late', value: daysLate ? String(daysLate) : '' }]),
      L.intro(supplierName, `Purchase Order ${L.b(po.poNumber)} was due on ${L.b(dueText)}${daysLate ? ` (${daysLate} day${daysLate === 1 ? '' : 's'} ago)` : ''} and the items below have not reached us yet. Please send them, or tell us the new delivery date.`),
      lines.length ? L.table(
        [{ label: 'Item description' }, { label: 'Still to come', align: 'right', width: 140 }],
        lines.map((l) => [`<span style="font-weight:500;">${escapeHtml(l.itemName)}</span>`, `${escapeHtml(Number(l.qty).toLocaleString('en-IN'))} <span style="color:${L.colors.muted};">${escapeHtml(l.unit || '')}</span>`])
      ) : '',
      note ? L.note(`Message from ${buyer?.name || 'the buyer'}`, escapeHtml(note)) : '',
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const plainLines = lines.map((l) => `${l.itemName}: ${Number(l.qty).toLocaleString('en-IN')} ${l.unit || ''}`.trim());
  const text = `Dear ${supplierName},\n\nPurchase Order ${po.poNumber} was due on ${dueText}${daysLate ? ` (${daysLate} day${daysLate === 1 ? '' : 's'} ago)` : ''} and these items have not reached us yet. Please send them, or tell us the new delivery date.\n${plainLines.map((l) => `- ${l}`).join('\n')}${note ? `\n\n${note}` : ''}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

module.exports = { poOrder, poCancelled, poHoldNotice, poDeliveryReminder };
