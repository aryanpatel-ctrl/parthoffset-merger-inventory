/**
 * Email content for supplier RFQ communication.
 * Every email has an HTML version (inline styles only, so it renders in Gmail / Outlook)
 * and a plain-text version.
 *
 * Company details come from .env (all optional):
 *   COMPANY_NAME, COMPANY_ADDRESS, COMPANY_PHONE, COMPANY_GSTIN
 */

const { paymentTermsLabel } = require('./enums');
const L = require('../../../core/utils/emailLetterhead');

const company = () => L.companyFromEnv();

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const IST_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const formatDeadline = (date) => (date ? `${IST_DATE_TIME.format(new Date(date))} IST` : '-');

const itemSpec = (item) => {
  const parts = [];
  if (item.requestedGsm) parts.push(`${item.requestedGsm} GSM`);
  if (item.requestedSizeLength && item.requestedSizeWidth) parts.push(`${item.requestedSizeWidth} x ${item.requestedSizeLength}`);
  if (item.specification) parts.push(item.specification);
  return parts.join(' · ');
};

const textItems = (items = []) =>
  items
    .map((item, i) => `${i + 1}. ${item.itemName}${itemSpec(item) ? ` (${itemSpec(item)})` : ''}: ${item.quantity} ${item.unit}`)
    .join('\n');

const contactLine = (buyer) =>
  buyer?.name ? `For questions contact ${buyer.name}${buyer.email ? ` (${buyer.email})` : ''}.` : '';

// ------------------------------------------------------------------ letterhead (owner's design, 2026-10-28)

const DAY_ONLY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const dayOf = (date) => (date ? DAY_ONLY.format(new Date(date)) : '');
const PERSONAL = 'This link is issued to your company only. Please do not forward this email.';

/** RFQ number and date in the letterhead */
const rfqMeta = (rfq) => [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(rfq.rfqDate || rfq.createdAt || new Date())]];
/** VENDOR (the supplier as the RFQ went to it) / DELIVER TO (us) */
const rfqParties = (c, supplierName, supplier) => L.parties(
  { title: 'Vendor', name: supplierName, lines: L.addressLines(supplier || {}) },
  { title: 'Deliver to', name: c.name, lines: [c.address] }
);
const rfqTerms = (rfq, buyer, deadline) => L.facts([
  { label: 'Requested by', value: buyer?.name || '' },
  { label: 'Payment terms', value: paymentTermsLabel(rfq.paymentTerms) },
  { label: 'Required delivery', value: dayOf(rfq.expectedDeliveryDate) },
  { label: 'Quotation due by', value: deadline, alert: true },
]);
/** SR. / ITEM DESCRIPTION / SPECIFICATION / QTY / UOM, and the number of lines */
const rfqItems = (items = []) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52 }, { label: 'Item description' }, { label: 'Specification', width: '26%', hide: true }, { label: 'Qty', align: 'right', width: 90 }, { label: 'UOM', align: 'center', width: 80 }],
  items.map((item, i) => [
    `<span style="color:${L.colors.muted};">${i + 1}</span>`,
    `<span style="font-weight:500;">${escapeHtml(item.itemName)}</span>`,
    `<span style="color:${L.colors.muted};">${escapeHtml(itemSpec(item) || '-')}</span>`,
    `<span style="font-weight:500;">${escapeHtml(Number(item.quantity).toLocaleString('en-IN'))}</span>`,
    `<span style="color:${L.colors.muted};">${escapeHtml(item.unit)}</span>`,
  ]),
  { totalLabel: 'Total line items', total: String(items.length) }
);
const rfqExtras = (rfq) => [
  rfq.deliveryTerms ? L.note('Delivery terms', escapeHtml(rfq.deliveryTerms)) : '',
  rfq.specialInstructions ? L.note('Instructions from the buyer', escapeHtml(rfq.specialInstructions)) : '',
].join('');

/** First RFQ email */
const rfqInvitation = ({ rfq, supplierName, url, buyer, supplier }) => {
  const c = company();
  const subject = `Request for Quotation ${rfq.rfqNumber} from ${c.name}`;
  const deadline = formatDeadline(rfq.validUntil);
  const items = rfq.items || [];
  const html = L.page({
    title: `Request for Quotation ${rfq.rfqNumber}`,
    preheader: `${rfq.rfqNumber} - ${items.length} item${items.length === 1 ? '' : 's'} - quotation required by ${deadline}`,
    company: c,
    heading: 'Request for Quotation',
    meta: rfqMeta(rfq),
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplierName, supplier),
      rfqTerms(rfq, buyer, deadline),
      L.intro(supplierName, 'Please quote your best rates for the items listed below. The quotation must be submitted online before the due date and time shown above.'),
      rfqItems(items),
      rfqExtras(rfq),
      L.note('Instructions for vendor', `1. Use the link below to open your quotation page.<br>
          2. Enter item rates, GST and delivery time, and attach your own quotation if you have one. Please quote on the payment terms shown above.<br>
          3. You may revise the quotation until the due date and time. If you are unable to supply these items, you can decline on the same page.`),
      L.button(url, 'Submit Quotation'),
      L.signOff({ buyer, company: c, about: 'this request' }),
    ].join(''),
  });
  const text = [
    `Dear ${supplierName},`,
    '',
    `${c.name} invites you to quote for RFQ ${rfq.rfqNumber}. Please submit before ${deadline}.`,
    rfq.paymentTerms ? `Payment terms: ${paymentTermsLabel(rfq.paymentTerms)} (please quote on these terms)` : null,
    '',
    textItems(rfq.items),
    '',
    `Submit your quotation: ${url}`,
    '',
    contactLine(buyer),
    '',
    `Regards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`,
  ].filter((l) => l !== null).join('\n');
  return { subject, html, text };
};

/** Reminder for a supplier that has not responded yet */
const rfqReminder = ({ rfq, supplierName, url, buyer, supplier }) => {
  const c = company();
  const deadline = formatDeadline(rfq.validUntil);
  const subject = `Reminder: quotation for ${rfq.rfqNumber} due ${deadline}`;
  const html = L.page({
    title: `Reminder: quotation for ${rfq.rfqNumber}`,
    preheader: `Reminder - we have not yet received your quotation for ${rfq.rfqNumber}`,
    company: c,
    heading: 'Quotation Reminder',
    meta: [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(new Date())]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplierName, supplier),
      rfqTerms(rfq, buyer, deadline),
      L.intro(supplierName, `This is a reminder that we have not yet received your quotation for ${L.b(rfq.rfqNumber)}. Please submit it before the due date shown above.`),
      rfqItems(rfq.items),
      L.note('Note', 'If you are unable to supply these items, please let us know on the same quotation page so that we can plan accordingly.'),
      L.button(url, 'Submit Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nReminder: we have not yet received your quotation for ${rfq.rfqNumber}. Deadline: ${deadline}.\n\n${textItems(rfq.items)}\n\nSubmit your quotation: ${url}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** Deadline moved */
const rfqDeadlineChanged = ({ rfq, supplierName, url, buyer, reason, supplier }) => {
  const c = company();
  const deadline = formatDeadline(rfq.validUntil);
  const subject = `New deadline for ${rfq.rfqNumber}: ${deadline}`;
  const previous = (rfq.deadlineHistory || []).slice(-1)[0]?.from;
  const html = L.page({
    title: `New deadline for ${rfq.rfqNumber}`,
    preheader: `The quotation deadline for ${rfq.rfqNumber} is now ${deadline}`,
    company: c,
    heading: 'Deadline Revised',
    meta: [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(new Date())]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplierName, supplier),
      L.facts([{ label: 'Previous deadline', value: previous ? formatDeadline(previous) : '' }, { label: 'New deadline', value: deadline, alert: true }]),
      L.intro(supplierName, `The deadline for submitting your quotation against ${L.b(rfq.rfqNumber)} has been revised. The new due date and time are shown above. Any quotation you have already submitted remains valid, and you may still revise it.`),
      reason ? L.note('Reason for change', escapeHtml(reason)) : '',
      L.button(url, 'Open Quotation Page'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nThe quotation deadline for ${rfq.rfqNumber} is now ${deadline}.${reason ? `\nNote: ${reason}` : ''}\n\nQuotation page: ${url}\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** The buyer no longer needs a quotation from this supplier */
const rfqWithdrawn = ({ rfq, supplierName, buyer, reason, supplier }) => {
  const c = company();
  const subject = `${rfq.rfqNumber}: quotation no longer needed`;
  const html = L.page({
    title: `${rfq.rfqNumber}: quotation no longer needed`,
    preheader: `${rfq.rfqNumber} - quotation no longer needed, no action required`,
    company: c,
    heading: 'RFQ Withdrawn',
    meta: [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(new Date())]],
    footerNote: `This is an automated notice from the ${c.name} purchase system.`,
    body: [
      rfqParties(c, supplierName, supplier),
      L.facts([{ label: 'RFQ No.', value: rfq.rfqNumber }, { label: 'Status', value: 'Withdrawn', alert: true }]),
      L.intro(supplierName, `We no longer need your quotation for ${L.b(rfq.rfqNumber)}. Please disregard our earlier request. ${L.b('No action is required from you.')}`),
      reason ? L.note('Reason', escapeHtml(reason)) : '',
      L.paragraph('Thank you for your time. We look forward to working with you on our future requirements.'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},\n\nWe no longer need your quotation for ${rfq.rfqNumber}. Please disregard our earlier request; no action is needed from you.${reason ? `\nNote: ${reason}` : ''}\n\nThank you for your time.\n\nRegards,\n${buyer?.name || 'Purchase Team'}\n${c.name}`;
  return { subject, html, text };
};

/** Buyer asks the supplier to keep its (expired or expiring) quotation valid for longer */
const rfqExtensionRequest = ({ rfq, supplierName, url, buyer, reason, quoteNumber, validUntil, supplier }) => {
  const c = company();
  const subject = `${rfq.rfqNumber}: please extend the validity of your quotation ${quoteNumber || ''}`.trim();
  const html = L.page({
    title: subject,
    preheader: `Please extend the validity of your quotation for ${rfq.rfqNumber}`,
    company: c,
    heading: 'Validity Extension',
    meta: [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(new Date())]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplierName, supplier),
      L.facts([{ label: 'RFQ No.', value: rfq.rfqNumber }, { label: 'Your quotation', value: quoteNumber || '' }, { label: 'Valid until', value: validUntil ? formatDeadline(validUntil) : '', alert: true }]),
      L.intro(supplierName, `We would like to order against your quotation ${quoteNumber ? `${L.b(quoteNumber)} ` : ''}for ${L.b(rfq.rfqNumber)}. Could you keep the same rates and terms for a little longer?`),
      reason ? L.note('Note', escapeHtml(reason)) : '',
      L.note('What to do', `Open your quotation page and press ${L.b('Extend validity')} with the new date. If your rates have changed, please tell us and we will reopen the quotation for revision.`),
      L.button(url, 'Open My Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},

Your quotation ${quoteNumber || ''} for ${rfq.rfqNumber}${validUntil ? ` was valid until ${formatDeadline(validUntil)}` : ''}. We would like to order against it. Could you keep the same rates and terms for a little longer?${reason ? `

${reason}` : ''}

Open your quotation page and press "Extend validity" with the new date: ${url}
If your rates have changed, please tell us and we will reopen the quotation for revision.

${c.name}`;
  return { subject, html, text };
};

/** Buyer reopened the supplier's quotation so it can be revised (new rates / validity) */
const rfqRevisionReopened = ({ rfq, supplierName, url, buyer, reason, until, supplier }) => {
  const c = company();
  const subject = `${rfq.rfqNumber}: your quotation is open for revision until ${formatDeadline(until)}`;
  const html = L.page({
    title: subject,
    preheader: `Your quotation for ${rfq.rfqNumber} is open for revision until ${formatDeadline(until)}`,
    company: c,
    heading: 'Quotation Reopened',
    meta: [['RFQ No.', rfq.rfqNumber], ['Date', dayOf(new Date())]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplierName, supplier),
      L.facts([{ label: 'RFQ No.', value: rfq.rfqNumber }, { label: 'Revise by', value: formatDeadline(until), alert: true }]),
      L.intro(supplierName, `We have reopened your quotation for ${L.b(rfq.rfqNumber)}. You can submit a revised quotation (new rates or validity) until the date shown above.`),
      reason ? L.note('Reason', escapeHtml(reason)) : '',
      rfqItems(rfq.items),
      L.button(url, 'Revise My Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplierName},

We have reopened your quotation for ${rfq.rfqNumber}. You can submit a revised quotation (new rates or validity) until ${formatDeadline(until)}.${reason ? `
Reason: ${reason}` : ''}

${textItems(rfq.items)}

Revise it here: ${url}

${c.name}`;
  return { subject, html, text };
};

/** Internal alert to the buyer when a supplier submits, revises, extends or declines */
const buyerResponseAlert = ({ rfq, supplierName, action, total, adminUrl, reason }) => {
  const c = company();
  const what = action === 'declined' ? 'declined to quote' : action === 'revised' ? 'revised its quotation' : action === 'extended' ? 'extended the validity of its quotation' : 'submitted a quotation';
  const subject = `${supplierName} ${what} for ${rfq.rfqNumber}`;
  const amount = total != null ? `₹${Number(total).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
  const response = action === 'declined' ? 'Declined' : action === 'revised' ? 'Revised' : action === 'extended' ? 'Validity extended' : 'Submitted';
  const html = L.page({
    title: subject,
    preheader: `${subject}${amount ? ` - ${amount}` : ''}`,
    company: c,
    heading: 'Supplier Response',
    meta: [['RFQ No.', rfq.rfqNumber], ['Received', formatDeadline(new Date())]],
    footerNote: `Internal notification. Not for distribution outside ${c.name}.`,
    body: [
      L.intro('', `${L.b(supplierName)} ${escapeHtml(what)} for ${L.b(rfq.rfqNumber)}.`),
      L.summary('Response summary', [
        { label: 'Supplier', value: supplierName },
        { label: 'RFQ No.', value: rfq.rfqNumber },
        { label: 'Response', value: response, tone: action === 'declined' ? 'bad' : 'good' },
        { label: 'Quoted total', value: amount },
        { label: 'Reason', value: reason || '' },
      ]),
      amount ? L.note('Note', 'The quoted total includes GST and the charges entered by the supplier. Open the RFQ to compare it with the other quotations.') : '',
      adminUrl ? L.button(adminUrl, 'Open RFQ', { showLink: false }) : '',
      L.closing('This is an internal notification generated by the purchase system.'),
    ].join(''),
  });
  const text = `${supplierName} ${what} for ${rfq.rfqNumber}.${amount ? `\nTotal: ${amount}` : ''}${reason ? `\nReason: ${reason}` : ''}${adminUrl ? `\n\nOpen: ${adminUrl}` : ''}\n\n${c.name}`;
  return { subject, html, text };
};

module.exports = {
  escapeHtml,
  rfqInvitation,
  rfqReminder,
  rfqDeadlineChanged,
  rfqWithdrawn,
  rfqExtensionRequest,
  rfqRevisionReopened,
  buyerResponseAlert,
  formatDeadline,
  company,
};
