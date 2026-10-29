/**
 * WhatsApp message templates for suppliers. Meta approves each template once; the ERP then fills in the
 * numbered values ({{1}}, {{2}}...) for every message.
 *
 * `definitions()` is what gets submitted to Meta (scripts/whatsapp-templates.js). The link buttons have a
 * fixed start (the public address, PUBLIC_APP_URL) and the supplier's private token as the changing end, so
 * the templates must be submitted again if the public address changes.
 */
const { company } = require('./rfqEmail.templates');
const { companyOf } = require('./partySnapshot');

const NAMES = {
  rfqRequest: 'rfq_request',
  rfqReminder: 'rfq_reminder',
  rfqDeadline: 'rfq_deadline_changed',
  rfqWithdrawn: 'rfq_withdrawn',
  poOrder: 'po_order',
  poRevised: 'po_revised',
  poCancelled: 'po_cancelled',
  poOnHold: 'po_on_hold',
  poHoldReminder: 'po_hold_reminder',
  poResumed: 'po_resumed',
  poDeliveryReminder: 'po_delivery_reminder',
};

const publicBase = () => (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
const DAY_TIME = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const when = (v) => (v ? `${DAY_TIME.format(new Date(v))} IST` : '-');
const day = (v) => (v ? DAY.format(new Date(v)) : '-');
const inr = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "ZTEST 300 GSM: 1,000 Sheets; Art Card: 500 Kg" (short enough for a message) */
const itemSummary = (items = []) => {
  const parts = items.slice(0, 4).map((i) => `${i.itemName}: ${Number(i.quantity).toLocaleString('en-IN')} ${i.unit}`);
  if (items.length > 4) parts.push(`and ${items.length - 4} more`);
  return parts.join('; ') || '-';
};

/** The private token at the end of a supplier link (the template button adds it to the fixed start) */
const tokenOf = (url) => String(url || '').split('/').filter(Boolean).pop() || '';

// ------------------------------------------------------------------ what is sent

const rfqRequest = ({ rfq, supplierName, url }) => ({
  template: NAMES.rfqRequest,
  bodyParams: [supplierName, company().name, rfq.rfqNumber, itemSummary(rfq.items), when(rfq.validUntil)],
  buttonParam: tokenOf(url),
});

const rfqReminder = ({ rfq, supplierName, url }) => ({
  template: NAMES.rfqReminder,
  bodyParams: [supplierName, rfq.rfqNumber, when(rfq.validUntil)],
  buttonParam: tokenOf(url),
});

const rfqDeadline = ({ rfq, supplierName, url, reason }) => ({
  template: NAMES.rfqDeadline,
  bodyParams: [supplierName, rfq.rfqNumber, when(rfq.validUntil), reason || 'No other changes'],
  buttonParam: tokenOf(url),
});

const rfqWithdrawn = ({ rfq, supplierName, reason }) => ({
  template: NAMES.rfqWithdrawn,
  bodyParams: [supplierName, rfq.rfqNumber, reason || 'No action is needed from you'],
});

const poOrder = ({ po, supplierName, url, note }) => ({
  template: NAMES.poOrder,
  bodyParams: [
    supplierName,
    po.poNumber,
    // Our company as the PO has it (its copy taken at submit, point-in-time rule 2026-10-24)
    companyOf(po).name,
    inr(po.totalAmount),
    day(po.expectedDeliveryDate),
    note ? `Message from the buyer: ${note}` : `Please quote ${po.poNumber} on your invoice and delivery challan.`,
  ],
  buttonParam: tokenOf(url),
});

const poRevised = ({ po, supplierName, url, previousTotal, note }) => ({
  template: NAMES.poRevised,
  bodyParams: [
    supplierName,
    po.poNumber,
    String(po.revision),
    previousTotal != null ? inr(previousTotal) : '-',
    po.revisionReason || (note ? `Message from the buyer: ${note}` : '-'),
    inr(po.totalAmount),
    day(po.expectedDeliveryDate),
  ],
  buttonParam: tokenOf(url),
});

const poCancelled = ({ po, supplierName, reason }) => ({
  template: NAMES.poCancelled,
  bodyParams: [supplierName, po.poNumber, companyOf(po).name, reason || '-'],
});

/** PO put on hold / still on hold / resumed (the reason for the hold is internal and not sent) */
/** Overdue PO: goods still due after the delivery date (user decision 2026-10-24) */
const poDeliveryReminder = ({ po, supplierName, dueDate }) => ({
  template: NAMES.poDeliveryReminder,
  bodyParams: [supplierName, po.poNumber, companyOf(po).name, day(dueDate)],
});

const poHoldNotice = ({ po, supplierName, kind, since }) => ({
  template: { held: NAMES.poOnHold, reminder: NAMES.poHoldReminder, resumed: NAMES.poResumed }[kind],
  bodyParams: kind === 'reminder' ? [supplierName, po.poNumber, companyOf(po).name, day(since)] : [supplierName, po.poNumber, companyOf(po).name],
});

// ------------------------------------------------------------------ what is submitted to Meta

const body = (text, example) => ({ type: 'BODY', text, example: { body_text: [example] } });
const urlButton = (label, path) => ({
  type: 'BUTTONS',
  buttons: [{ type: 'URL', text: label, url: `${publicBase()}/${path}/{{1}}`, example: [`${publicBase()}/${path}/Abc123exampleToken`] }],
});
const FOOTER = { type: 'FOOTER', text: 'Purchase team' };

/**
 * Template definitions for Meta. `documentHandle` is a sample PDF handle (needed for templates that attach
 * the PO PDF); it comes from Meta's upload API, see scripts/whatsapp-templates.js.
 */
const definitions = ({ documentHandle } = {}) => {
  const language = (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en').trim();
  const c = company().name;
  const docHeader = { type: 'HEADER', format: 'DOCUMENT', example: { header_handle: [documentHandle] } };
  const base = { language, category: 'UTILITY' };
  return [
    {
      ...base,
      name: NAMES.rfqRequest,
      components: [
        body('Dear {{1}},\n\n{{2}} requests your quotation for RFQ {{3}}.\nItems: {{4}}\n\nPlease submit it before {{5}}. If you cannot supply these items, you can tell us on the same page.\n\nThank you.',
          ['Shree Papers', c, 'RFQ-2026-0007', 'Art Card 300 GSM: 1,000 Sheets', '16 Oct 2026, 6:00 pm IST']),
        FOOTER,
        urlButton('Submit quotation', 'vendor-quote'),
      ],
    },
    {
      ...base,
      name: NAMES.rfqReminder,
      components: [
        body('Dear {{1}},\n\nThis is a reminder that we have not yet received your quotation for RFQ {{2}}.\n\nPlease submit it before {{3}}. Thank you.',
          ['Shree Papers', 'RFQ-2026-0007', '16 Oct 2026, 6:00 pm IST']),
        FOOTER,
        urlButton('Submit quotation', 'vendor-quote'),
      ],
    },
    {
      ...base,
      name: NAMES.rfqDeadline,
      components: [
        body('Dear {{1}},\n\nThe quotation deadline for RFQ {{2}} has changed. New deadline: {{3}}.\nNote: {{4}}\n\nThank you.',
          ['Shree Papers', 'RFQ-2026-0007', '18 Oct 2026, 6:00 pm IST', 'More time for the holidays']),
        FOOTER,
        urlButton('Open quotation page', 'vendor-quote'),
      ],
    },
    {
      ...base,
      name: NAMES.rfqWithdrawn,
      components: [
        body('Dear {{1}},\n\nWe no longer need your quotation for RFQ {{2}}. Please disregard our earlier request.\nNote: {{3}}\n\nThank you for your time.',
          ['Shree Papers', 'RFQ-2026-0007', 'Sent to the wrong supplier']),
        FOOTER,
      ],
    },
    {
      ...base,
      name: NAMES.poOrder,
      components: [
        docHeader,
        body('Dear {{1}},\n\nPlease find attached purchase order {{2}} from {{3}}.\nTotal: {{4}}\nDeliver by: {{5}}\n\n{{6}}\n\nPlease supply as per the order. You can view it with the button below.',
          ['Shree Papers', 'PO-2026-0005', c, '₹3,580.00', '21 Oct 2026', 'Please quote PO-2026-0005 on your invoice and delivery challan.']),
        FOOTER,
        urlButton('View order', 'vendor-po'),
      ],
    },
    {
      ...base,
      name: NAMES.poRevised,
      components: [
        docHeader,
        body('Dear {{1}},\n\nPurchase order {{2}} has been revised (revision {{3}}). It replaces the earlier version (total {{4}}).\nChange: {{5}}\nNew total: {{6}}\nDeliver by: {{7}}\n\nPlease supply as per this version. You can view it with the button below.',
          ['Shree Papers', 'PO-2026-0005', '1', '₹3,300.00', 'Supplier revised the rate to 2.75 per sheet', '₹3,580.00', '21 Oct 2026']),
        FOOTER,
        urlButton('View order', 'vendor-po'),
      ],
    },
    {
      ...base,
      name: NAMES.poCancelled,
      components: [
        body('Dear {{1}},\n\nPurchase order {{2}} from {{3}} has been cancelled. Please do not dispatch these items.\nReason: {{4}}\n\nIf goods are already on the way, please contact us.',
          ['Shree Papers', 'PO-2026-0005', c, 'Customer order cancelled']),
        FOOTER,
      ],
    },
    {
      ...base,
      name: NAMES.poOnHold,
      components: [
        body('Dear {{1}},\n\nPurchase order {{2}} from {{3}} is on hold for now. Please do not dispatch these items until we tell you to go ahead.\n\nIf goods are already on the way, please contact us.',
          ['Shree Papers', 'PO-2026-0005', c]),
        FOOTER,
      ],
    },
    {
      ...base,
      name: NAMES.poHoldReminder,
      components: [
        body('Dear {{1}},\n\nA reminder: purchase order {{2}} from {{3}} is still on hold (since {{4}}). Please do not dispatch these items until we tell you to go ahead.',
          ['Shree Papers', 'PO-2026-0005', c, '22 Oct 2026']),
        FOOTER,
      ],
    },
    {
      ...base,
      name: NAMES.poResumed,
      components: [
        body('Dear {{1}},\n\nPurchase order {{2}} from {{3}} is no longer on hold. Please go ahead with it as agreed.',
          ['Shree Papers', 'PO-2026-0005', c]),
        FOOTER,
      ],
    },
    {
      ...base,
      name: NAMES.poDeliveryReminder,
      components: [
        body('Dear {{1}},\n\nA reminder: purchase order {{2}} from {{3}} was due on {{4}} and the goods have not reached us yet. Please send them, or tell us the new delivery date.',
          ['Shree Papers', 'PO-2026-0005', c, '22 Oct 2026']),
        FOOTER,
      ],
    },
  ];
};

module.exports = {
  NAMES,
  publicBase,
  itemSummary,
  tokenOf,
  rfqRequest,
  rfqReminder,
  rfqDeadline,
  rfqWithdrawn,
  poOrder,
  poRevised,
  poCancelled,
  poHoldNotice,
  poDeliveryReminder,
  definitions,
};
