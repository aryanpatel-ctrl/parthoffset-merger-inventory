/**
 * Purchase return emails on the company letterhead (owner's design 2026-10-28): the return notice with the choice link,
 * the debit note, the replacement reminder, and the buyer's alert when the supplier decides.
 * The supplier's name and our company come from the return's own copies (supplierOf / companyOf, passed in as
 * supplierName / company; the layout's header and footer too), so an email sent later says what the return says;
 * without them: the current settings.
 */
const L = require('../../../core/utils/emailLetterhead');
const { escapeHtml, company } = require('./rfqEmail.templates');
const { supplierOf } = require('./partySnapshot');

const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const day = (v) => (v ? DAY.format(new Date(v)) : '-');
const inr = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (v, unit) => `${Number(v || 0).toLocaleString('en-IN')} ${unit || ''}`.trim();

const REASONS = {
  gsm_not_matching: 'GSM not matching',
  size_incorrect: 'Size incorrect',
  physical_damage: 'Physical damage',
  wrong_shade: 'Wrong shade',
  moisture_high: 'Moisture too high',
  poor_surface: 'Poor surface',
  wrong_brand: 'Wrong brand',
  expired: 'Expired',
  quantity_mismatch: 'Quantity mismatch',
  other: 'Other',
};
const reasonText = (item) => [REASONS[item.rejectionReasonCode], item.rejectionReason].filter(Boolean).join(': ') || '-';

const num = (v) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PERSONAL = 'This link is issued to your company only. Please do not forward this email.';

/** SUPPLIER (as the return has it) / RETURN FROM (us) */
const returnParties = (pr, supplierName, c) => L.parties(
  { title: 'Supplier', name: supplierName, lines: L.addressLines(supplierOf(pr) || {}) },
  { title: 'Return from', name: c.name, lines: [c.address] }
);

/** SR. / ITEM / REJECTED / REASON / VALUE (₹, before GST) */
const itemsTable = (pr) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52, hide: true }, { label: 'Item description' }, { label: 'Rejected', align: 'right', width: 100 }, { label: 'Reason', hide: true }, { label: 'Value (₹)', align: 'right', width: 110 }],
  (pr.items || []).map((item, i) => [
    String(i + 1),
    `<span style="font-weight:500;">${escapeHtml(item.itemName)}</span>${item.specification ? `<br><span style="font-size:12px;color:${L.colors.soft};">${escapeHtml(item.specification)}</span>` : ''}<br><span style="font-size:12px;color:${L.colors.soft};">@ ${escapeHtml(inr(item.rate))} · GST ${escapeHtml(item.gstPercent ?? 0)}%</span>`,
    `<span style="font-weight:500;">${escapeHtml(qty(item.returnQty, item.unit))}</span>`,
    `<span style="color:${L.colors.red};">${escapeHtml(reasonText(item))}</span>`,
    `<span style="font-weight:600;">${escapeHtml(num(item.amount))}</span>`,
  ])
);

const totals = (pr) => L.totals([
  ['Value of goods', inr(pr.subtotal)],
  ...(pr.isInterState || pr.igstAmount > 0 ? [['IGST', inr(pr.igstAmount)]] : [['CGST', inr(pr.cgstAmount)], ['SGST', inr(pr.sgstAmount)]]),
], ['Total', inr(pr.totalAmount)]);

const textItems = (pr) => (pr.items || []).map((i, n) => `${n + 1}. ${i.itemName}: ${qty(i.returnQty, i.unit)} rejected (${reasonText(i)}), value ${inr(i.amount)}`).join('\n');

/** The return notice: what was rejected and why; the supplier chooses replacement or debit note */
const returnNotice = ({ pr, supplierName, url, buyer, note, company: c = company() }) => {
  const subject = `Goods rejected: Purchase Return ${pr.returnNumber} (PO ${pr.purchaseOrder?.poNumber || ''}) from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Goods against PO ${pr.purchaseOrder?.poNumber || '-'} did not pass our quality check - please choose replacement or debit note`,
    company: c,
    heading: 'Purchase Return',
    meta: [['Return No.', pr.returnNumber], ['Date', day(pr.returnDate || new Date())]],
    footerNote: PERSONAL,
    body: [
      returnParties(pr, supplierName, c),
      L.facts([{ label: 'PO No.', value: pr.purchaseOrder?.poNumber || '' }, { label: 'Goods receipt', value: pr.grn?.grnNumber || '' }, { label: 'Return value', value: inr(pr.totalAmount), alert: true }]),
      L.intro(supplierName, `Part of your delivery against purchase order ${L.b(pr.purchaseOrder?.poNumber || '-')} did not pass our quality check. The goods below will be returned to you.`),
      note ? L.note('Note', escapeHtml(note)) : '',
      itemsTable(pr),
      totals(pr),
      L.note('Please tell us how you will settle this', `Send ${L.b('replacement')} goods (with the date we can expect them), or accept a ${L.b('debit note')} for ${escapeHtml(inr(pr.totalAmount))}. Choose on the page linked below.`),
      L.button(url, 'Choose Replacement or Debit Note'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nPart of your delivery against PO ${pr.purchaseOrder?.poNumber || '-'} did not pass our quality check (return ${pr.returnNumber}).\n\n${textItems(pr)}\n\nTotal: ${inr(pr.totalAmount)}\n${note ? `Note: ${note}\n` : ''}\nChoose replacement or debit note: ${url}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** Reminder: the replacement is due / late */
const replacementReminder = ({ pr, supplierName, url, buyer, company: c = company() }) => {
  const late = pr.decision?.promisedDate && new Date(pr.decision.promisedDate) < new Date();
  const subject = `${late ? 'Overdue' : 'Reminder'}: replacement for ${pr.returnNumber}`;
  const remaining = Math.max(0, (pr.replacement?.expectedQty || 0) - (pr.replacement?.receivedQty || 0));
  const html = L.page({
    title: subject,
    preheader: `Replacement goods for ${pr.returnNumber} were promised by ${day(pr.decision?.promisedDate)}`,
    company: c,
    heading: late ? 'Replacement Overdue' : 'Replacement Reminder',
    meta: [['Return No.', pr.returnNumber], ['Date', day(new Date())]],
    footerNote: PERSONAL,
    body: [
      returnParties(pr, supplierName, c),
      L.facts([{ label: 'Return No.', value: pr.returnNumber }, { label: 'Promised by', value: day(pr.decision?.promisedDate), alert: !!late }, { label: 'Still to come', value: String(remaining) }]),
      L.intro(supplierName, `You agreed to send replacement goods for return ${L.b(pr.returnNumber)} by ${L.b(day(pr.decision?.promisedDate))}. ${late ? 'We have not received them yet.' : 'This is a friendly reminder.'}`),
      itemsTable(pr),
      L.button(url, 'Open the Return'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nReplacement goods for return ${pr.returnNumber} were promised by ${day(pr.decision?.promisedDate)}. ${late ? 'We have not received them yet.' : 'This is a reminder.'}\n\n${textItems(pr)}\n\nDetails: ${url}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** The debit note itself */
const debitNoteNotice = ({ pr, dn, supplierName, buyer, company: c = company() }) => {
  const subject = `Debit Note ${dn.debitNoteNumber} for ${inr(dn.totalAmount)} (return ${pr.returnNumber}) from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Debit Note ${dn.debitNoteNumber} for ${inr(dn.totalAmount)} against return ${pr.returnNumber}`,
    company: c,
    heading: 'Debit Note',
    meta: [['Debit Note No.', dn.debitNoteNumber], ['Date', day(dn.debitNoteDate)]],
    footerNote: 'Please do not forward this email.',
    body: [
      returnParties(pr, supplierName, c),
      L.facts([{ label: 'Return No.', value: pr.returnNumber }, { label: 'PO No.', value: pr.purchaseOrder?.poNumber || '' }, { label: 'Debit note amount', value: inr(dn.totalAmount), alert: true }]),
      L.intro(supplierName, `As agreed for return ${L.b(pr.returnNumber)}, we have raised the debit note below. Please issue a matching credit note; we will adjust it against your next invoice or payment.`),
      itemsTable(pr),
      totals(pr),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nDebit Note ${dn.debitNoteNumber} for ${inr(dn.totalAmount)} (return ${pr.returnNumber}).\n\n${textItems(pr)}\n\nPlease issue a matching credit note.\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** Internal alert: the supplier decided */
const buyerDecisionAlert = ({ pr, supplierName, adminUrl, company: c = company() }) => {
  const d = pr.decision || {};
  const what = d.type === 'replacement' ? `will send replacement goods by ${day(d.promisedDate)}` : `accepted a debit note for ${inr(pr.totalAmount)}`;
  const subject = `${supplierName} ${d.type === 'replacement' ? 'will replace' : 'chose a debit note for'} ${pr.returnNumber}`;
  const html = L.page({
    title: subject,
    preheader: subject,
    company: c,
    heading: 'Supplier Decision',
    meta: [['Return No.', pr.returnNumber], ['Received', day(d.at || new Date())]],
    footerNote: `Internal notification. Not for distribution outside ${c.name}.`,
    body: [
      L.intro('', `${L.b(supplierName)}${d.byName ? ` (${escapeHtml(d.byName)})` : ''} ${escapeHtml(what)}.`),
      L.summary('Decision summary', [
        { label: 'Supplier', value: supplierName },
        { label: 'Return No.', value: pr.returnNumber },
        { label: 'PO No.', value: pr.purchaseOrder?.poNumber || '' },
        { label: 'Decision', value: d.type === 'replacement' ? 'Replacement' : 'Debit note', tone: d.type === 'replacement' ? 'good' : 'bad' },
        { label: 'Remarks', value: d.remarks || '' },
      ]),
      d.type === 'debit_note' ? L.note('Next step', 'The debit note is raised and an urgent requisition was created to buy the quantity from another supplier.') : '',
      adminUrl ? L.button(adminUrl, 'Open the Return', { showLink: false }) : '',
      L.closing('This is an internal notification generated by the purchase system.'),
    ].join(''),
  });
  const text = `${supplierName} ${what} (${pr.returnNumber}).${d.remarks ? `\nRemarks: ${d.remarks}` : ''}${adminUrl ? `\n\nOpen: ${adminUrl}` : ''}`;
  return { subject, html, text };
};

module.exports = { returnNotice, replacementReminder, debitNoteNotice, buyerDecisionAlert, REASONS, reasonText };
