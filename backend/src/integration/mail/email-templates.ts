import { day, dayTime, esc, inr, num, qty } from './format';
import * as L from './letterhead';

/**
 * Every email's content: subject, HTML on the letterhead and a plain-text version. The wording is the current app's
 * (rfqEmail.templates.js, poEmail.templates.js, the ArtWork and process-approval mails) where it had one; the
 * company is always the tenant's own. Plain functions of their input (no database), so each is tested on its own.
 */

export interface EmailContent { subject: string; html: string; text: string }
export interface Ctx { company: L.Letterhead; timeZone: string }

const PERSONAL = 'This link is issued to your company only. Please do not forward this email.';
const NO_FORWARD = 'Please do not forward this email.';
const internalFooter = (c: L.Letterhead) => `Internal notification. Not for distribution outside ${c.name}.`;
const regards = (signer: string | null | undefined, c: L.Letterhead) => `Regards,\n${signer || L.wordOf(c, 'purchaseTeam')}\n${c.name}`;

// ------------------------------------------------------------------ RFQ (the current app's rfqEmail.templates.js)

export interface RfqLine { itemName: string; specification?: string | null; quantity: number; uom: string }
export interface RfqFacts { number: string; date: Date | string; quoteDeadline: string | null; paymentTermsLabel: string | null; deliveryTerms?: string | null; lines: RfqLine[] }
export interface SupplierParty { name: string; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null; gstin?: string | null }

const rfqParties = (c: L.Letterhead, supplier: SupplierParty) => L.parties(
  { title: 'Vendor', name: supplier.name, lines: L.addressLines(supplier) },
  { title: 'Deliver to', name: c.name, lines: [c.address] },
);
const rfqItems = (lines: RfqLine[]) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52 }, { label: 'Item description' }, { label: 'Specification', width: '26%', hide: true }, { label: 'Qty', align: 'right', width: 90 }, { label: 'UOM', align: 'center', width: 80 }],
  lines.map((l, i) => [
    `<span style="color:${L.COLORS.muted};">${i + 1}</span>`,
    `<span style="font-weight:500;">${esc(l.itemName)}</span>`,
    `<span style="color:${L.COLORS.muted};">${esc(l.specification || '-')}</span>`,
    `<span style="font-weight:500;">${esc(qty(l.quantity))}</span>`,
    `<span style="color:${L.COLORS.muted};">${esc(l.uom)}</span>`,
  ]),
  { totalLabel: 'Total line items', total: String(lines.length) },
);
const textItems = (lines: RfqLine[]) => lines.map((l, i) => `${i + 1}. ${l.itemName}${l.specification ? ` (${l.specification})` : ''}: ${qty(l.quantity)} ${l.uom}`).join('\n');

/** The RFQ to a supplier, with its own quote link (sent, a supplier added later, or the link sent again) */
export const rfqInvitation = (x: Ctx, { rfq, supplier, url, buyer }: { rfq: RfqFacts; supplier: SupplierParty; url: string; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const deadline = day(rfq.quoteDeadline, x.timeZone);
  const subject = `Request for Quotation ${rfq.number} from ${c.name}`;
  const n = rfq.lines.length;
  const html = L.page({
    title: `Request for Quotation ${rfq.number}`,
    preheader: `${rfq.number} - ${n} item${n === 1 ? '' : 's'} - quotation required by ${deadline}`,
    company: c,
    heading: 'Request for Quotation',
    meta: [['RFQ No.', rfq.number], ['Date', day(rfq.date, x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplier),
      L.facts([
        { label: 'Requested by', value: buyer?.name || '' },
        { label: 'Payment terms', value: rfq.paymentTermsLabel || '' },
        { label: 'Quotation due by', value: deadline, alert: true },
      ]),
      L.intro(supplier.name, 'Please quote your best rates for the items listed below. The quotation must be submitted online before the due date shown above.'),
      rfqItems(rfq.lines),
      rfq.deliveryTerms ? L.note('Delivery terms', esc(rfq.deliveryTerms)) : '',
      L.note('Instructions for vendor', `1. Use the link below to open your quotation page.<br>
          2. Enter item rates, GST and delivery time. Please quote on the payment terms shown above.<br>
          3. You may revise the quotation until the due date. If you are unable to supply these items, you can decline on the same page.`),
      L.button(url, 'Submit Quotation'),
      L.signOff({ buyer, company: c, about: 'this request' }),
    ].join(''),
  });
  const text = [
    `Dear ${supplier.name},`,
    '',
    `${c.name} invites you to quote for RFQ ${rfq.number}. Please submit before ${deadline}.`,
    rfq.paymentTermsLabel ? `Payment terms: ${rfq.paymentTermsLabel} (please quote on these terms)` : null,
    '',
    textItems(rfq.lines),
    '',
    `Submit your quotation: ${url}`,
    '',
    regards(buyer?.name, c),
  ].filter((l) => l !== null).join('\n');
  return { subject, html, text };
};

/** A supplier that has not answered yet is reminded (by hand, or the automatic one before the deadline) */
export const rfqReminder = (x: Ctx, { rfq, supplier, url, buyer }: { rfq: RfqFacts; supplier: SupplierParty; url: string; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const deadline = day(rfq.quoteDeadline, x.timeZone);
  const subject = `Reminder: quotation for ${rfq.number} due ${deadline}`;
  const html = L.page({
    title: `Reminder: quotation for ${rfq.number}`,
    preheader: `Reminder - we have not yet received your quotation for ${rfq.number}`,
    company: c,
    heading: 'Quotation Reminder',
    meta: [['RFQ No.', rfq.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplier),
      L.facts([
        { label: 'Requested by', value: buyer?.name || '' },
        { label: 'Payment terms', value: rfq.paymentTermsLabel || '' },
        { label: 'Quotation due by', value: deadline, alert: true },
      ]),
      L.intro(supplier.name, `This is a reminder that we have not yet received your quotation for ${L.b(rfq.number)}. Please submit it before the due date shown above.`),
      rfqItems(rfq.lines),
      L.note('Note', 'If you are unable to supply these items, please let us know on the same quotation page so that we can plan accordingly.'),
      L.button(url, 'Submit Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplier.name},\n\nReminder: we have not yet received your quotation for ${rfq.number}. Deadline: ${deadline}.\n\n${textItems(rfq.lines)}\n\nSubmit your quotation: ${url}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/**
 * The quote deadline moved (the current app's rfqDeadlineChanged): the previous and the new deadline, the buyer's
 * reason when given, the supplier's own live quote link
 */
export const rfqDeadlineChanged = (x: Ctx, { rfq, previous, supplier, url, buyer, reason }: { rfq: RfqFacts; previous: string | null; supplier: SupplierParty; url: string; buyer: L.Signer | null; reason: string | null }): EmailContent => {
  const c = x.company;
  const deadline = day(rfq.quoteDeadline, x.timeZone);
  const subject = `New deadline for ${rfq.number}: ${deadline}`;
  const html = L.page({
    title: `New deadline for ${rfq.number}`,
    preheader: `The quotation deadline for ${rfq.number} is now ${deadline}`,
    company: c,
    heading: 'Deadline Revised',
    meta: [['RFQ No.', rfq.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplier),
      L.facts([{ label: 'Previous deadline', value: previous ? day(previous, x.timeZone) : '' }, { label: 'New deadline', value: deadline, alert: true }]),
      L.intro(supplier.name, `The deadline for submitting your quotation against ${L.b(rfq.number)} has been revised. The new due date and time are shown above. Any quotation you have already submitted remains valid, and you may still revise it.`),
      reason ? L.note('Reason for change', esc(reason)) : '',
      L.button(url, 'Open Quotation Page'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplier.name},\n\nThe quotation deadline for ${rfq.number} is now ${deadline}.${reason ? `\nNote: ${reason}` : ''}\n\nQuotation page: ${url}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/**
 * The RFQ takes quotes again after the quotation review sent it back (the current app's rfqRevisionReopened, "Quotation
 * Reopened"): open for revision until the RFQ's deadline, with the supplier's own live link; the reviewer's remark
 * stays internal. To a supplier that never quoted (owner decision 2026-10-31): "The RFQ is open again for your
 * quotation" instead of "We have reopened your quotation"
 */
export const rfqReopened = (x: Ctx, { rfq, supplier, url, buyer, quoted = true }: { rfq: RfqFacts; supplier: SupplierParty; url: string; buyer: L.Signer | null; quoted?: boolean }): EmailContent => {
  const c = x.company;
  const until = day(rfq.quoteDeadline, x.timeZone);
  const subject = quoted ? `${rfq.number}: your quotation is open for revision until ${until}` : `${rfq.number}: the RFQ is open again for your quotation until ${until}`;
  const said = quoted
    ? (n: string) => `We have reopened your quotation for ${n}. You can submit a revised quotation (new rates or validity) until`
    : (n: string) => `The RFQ ${n} is open again for your quotation. You can submit your quotation until`;
  const html = L.page({
    title: subject,
    preheader: quoted ? `Your quotation for ${rfq.number} is open for revision until ${until}` : `${rfq.number} is open again for your quotation until ${until}`,
    company: c,
    heading: quoted ? 'Quotation Reopened' : 'RFQ Open Again',
    meta: [['RFQ No.', rfq.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplier),
      L.facts([{ label: 'RFQ No.', value: rfq.number }, { label: quoted ? 'Revise by' : 'Quote by', value: until, alert: true }]),
      L.intro(supplier.name, `${said(L.b(rfq.number))} the date shown above.`),
      rfqItems(rfq.lines),
      L.button(url, quoted ? 'Revise My Quotation' : 'Submit My Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplier.name},\n\n${said(rfq.number)} ${until}.\n\n${textItems(rfq.lines)}\n\n${quoted ? 'Revise it here' : 'Quote here'}: ${url}\n\n${c.name}`;
  return { subject, html, text };
};

/**
 * The buyer asks the supplier to keep its quotation valid longer (S5c, the current app's rfqExtensionRequest): the
 * supplier opens its quotation page and asks for the new date there (Extend validity); the buyer accepts or refuses it
 */
export const quoteExtensionAsk = (x: Ctx, { number, quoteNumber, validUntil, supplier, url, buyer, note }: { number: string; quoteNumber: string; validUntil: string | null; supplier: SupplierParty; url: string; buyer: L.Signer | null; note: string | null }): EmailContent => {
  const c = x.company;
  const subject = `${number}: please extend the validity of your quotation ${quoteNumber}`.trim();
  const until = validUntil ? day(validUntil, x.timeZone) : '';
  const html = L.page({
    title: subject,
    preheader: `Please extend the validity of your quotation for ${number}`,
    company: c,
    heading: 'Validity Extension',
    meta: [['RFQ No.', number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      rfqParties(c, supplier),
      L.facts([{ label: 'RFQ No.', value: number }, { label: 'Your quotation', value: quoteNumber }, { label: 'Valid until', value: until, alert: true }]),
      L.intro(supplier.name, `We would like to order against your quotation ${L.b(quoteNumber)} for ${L.b(number)}. Could you keep the same rates and terms for a little longer?`),
      note ? L.note('Note', esc(note)) : '',
      L.note('What to do', `Open your quotation page and press ${L.b('Extend validity')} with the new date. If your rates have changed, please tell us and we will reopen the quotation for revision.`),
      L.button(url, 'Open My Quotation'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplier.name},\n\nYour quotation ${quoteNumber} for ${number}${until ? ` was valid until ${until}` : ''}. We would like to order against it. Could you keep the same rates and terms for a little longer?${note ? `\n\n${note}` : ''}\n\nOpen your quotation page and press "Extend validity" with the new date: ${url}\nIf your rates have changed, please tell us and we will reopen the quotation for revision.\n\n${c.name}`;
  return { subject, html, text };
};

/** The buyer no longer needs a quotation from this supplier (the reason stays internal) */
export const rfqWithdrawn = (x: Ctx, { number, supplier, buyer }: { number: string; supplier: SupplierParty; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const subject = `${number}: quotation no longer needed`;
  const html = L.page({
    title: subject,
    preheader: `${number} - quotation no longer needed, no action required`,
    company: c,
    heading: 'RFQ Withdrawn',
    meta: [['RFQ No.', number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: `This is an automated notice from the ${c.name} purchase system.`,
    body: [
      rfqParties(c, supplier),
      L.facts([{ label: 'RFQ No.', value: number }, { label: 'Status', value: 'Withdrawn', alert: true }]),
      L.intro(supplier.name, `We no longer need your quotation for ${L.b(number)}. Please disregard our earlier request. ${L.b('No action is required from you.')}`),
      L.paragraph('Thank you for your time. We look forward to working with you on our future requirements.'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${supplier.name},\n\nWe no longer need your quotation for ${number}. Please disregard our earlier request; no action is needed from you.\n\nThank you for your time.\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/**
 * Internal alert to the buyer when a supplier submits, revises or declines, or asks to extend its quotation's validity
 * (the current app's alert, "extended the validity of its quotation"; on the platform the supplier asks and the buyer
 * decides: validUntil the quotation's validity now, requestedUntil the date asked)
 */
export const buyerResponseAlert = (x: Ctx, { number, supplierName, action, total, reason, quoteNumber, validUntil = null, requestedUntil = null }: {
  number: string; supplierName: string; action: 'submitted' | 'revised' | 'declined' | 'extension_requested'; total?: number | null; reason?: string | null; quoteNumber?: string | null;
  validUntil?: string | null; requestedUntil?: string | null;
}): EmailContent => {
  const c = x.company;
  const extension = action === 'extension_requested';
  const what = action === 'declined' ? 'declined to quote' : action === 'revised' ? 'revised its quotation' : extension ? 'asked to extend the validity of its quotation' : 'submitted a quotation';
  const subject = `${supplierName} ${what} for ${number}`;
  const amount = total !== null && total !== undefined ? inr(total) : '';
  const response = action === 'declined' ? 'Declined' : action === 'revised' ? 'Revised' : extension ? 'Validity extension requested' : 'Submitted';
  const html = L.page({
    title: subject,
    preheader: `${subject}${amount ? ` - ${amount}` : ''}`,
    company: c,
    heading: 'Supplier Response',
    meta: [['RFQ No.', number], ['Received', dayTime(new Date(), x.timeZone)]],
    footerNote: internalFooter(c),
    body: [
      L.intro('', `${L.b(supplierName)} ${esc(what)} for ${L.b(number)}.`),
      L.summary('Response summary', [
        { label: 'Supplier', value: supplierName },
        { label: 'RFQ No.', value: number },
        { label: 'Quotation', value: quoteNumber || '' },
        { label: 'Response', value: response, tone: action === 'declined' ? 'bad' : 'good' },
        { label: 'Quoted total', value: amount },
        { label: 'Valid until', value: validUntil ? day(validUntil, x.timeZone) : '' },
        { label: 'New date asked', value: requestedUntil ? day(requestedUntil, x.timeZone) : '' },
        { label: 'Reason', value: reason || '' },
      ]),
      amount ? L.note('Note', 'The quoted total includes GST and the charges entered by the supplier. Open the RFQ to compare it with the other quotations.') : '',
      extension ? L.note('What to do', 'Open the RFQ and accept the extension (with this date or another) or refuse it. The quotation stays valid only until its present date unless you accept.') : '',
      L.closing('This is an internal notification generated by the purchase system.'),
    ].join(''),
  });
  const dates = extension ? `${quoteNumber ? `\nQuotation: ${quoteNumber}` : ''}${validUntil ? `\nValid until: ${day(validUntil, x.timeZone)}` : ''}${requestedUntil ? `\nNew date asked: ${day(requestedUntil, x.timeZone)}` : ''}` : '';
  const text = `${supplierName} ${what} for ${number}.${amount ? `\nTotal: ${amount}` : ''}${dates}${reason ? `\nReason: ${reason}` : ''}\n\n${c.name}`;
  return { subject, html, text };
};

/**
 * A supplier wrote to our WhatsApp number about an RFQ or a PO (the current app's alertBuyer, on the letterhead): its
 * words, quoted; the ERP sends no free-form reply
 */
export const whatsappReplyAlert = (x: Ctx, { number, supplierName, name, text: said }: { number: string; supplierName: string; name: string; text: string }): EmailContent => {
  const c = x.company;
  const subject = `${supplierName} replied on WhatsApp about ${number}`;
  const body = `${supplierName} (${name}) wrote on WhatsApp about ${number}:\n\n"${said}"\n\nAnswer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.`;
  const html = L.page({
    title: subject,
    preheader: subject,
    company: c,
    heading: 'WhatsApp Reply',
    meta: [['Document', number], ['Received', dayTime(new Date(), x.timeZone)]],
    footerNote: internalFooter(c),
    body: [
      L.intro('', `${L.b(supplierName)} (${esc(name)}) wrote on WhatsApp about ${L.b(number)}:`),
      L.note('Message', esc(`"${said}"`).replace(/\n/g, '<br>')),
      L.closing('Answer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.'),
    ].join(''),
  });
  return { subject, html, text: `${body}\n\n${c.name}` };
};

// ------------------------------------------------------------------ PO (the current app's poEmail.templates.js)

export interface PoLine { itemName: string; specification?: string | null; quantity: number; uom: string; rate: number; gstPercent: number; taxableAmount: number; amount: number }
export interface PoFacts {
  number: string; sentAt: Date | string | null; deliveryDate: string | null; paymentTermsLabel: string | null; totalAmount: number; taxableAmount: number;
  cgstAmount: number; sgstAmount: number; igstAmount: number; isInterState: boolean; freightCharges: number; packingCharges: number; otherCharges: number;
  remarks?: string | null; lines: PoLine[]; supplier: SupplierParty;
}

const poParties = (c: L.Letterhead, po: PoFacts) => L.parties(
  { title: 'Supplier', name: po.supplier.name, lines: L.addressLines(po.supplier) },
  { title: 'Deliver to', name: c.name, lines: [c.address] },
);
const poLinesTable = (po: PoFacts) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52, hide: true }, { label: 'Item description' }, { label: 'Qty', align: 'right', width: 90 }, { label: 'Rate (₹)', align: 'right', width: 90 }, { label: 'GST', align: 'center', width: 60, hide: true }, { label: 'Amount (₹)', align: 'right', width: 110 }],
  po.lines.map((l, i) => [
    String(i + 1),
    `<span style="font-weight:500;">${esc(l.itemName)}</span>${l.specification ? `<br><span style="font-size:12px;color:${L.COLORS.soft};">${esc(l.specification)}</span>` : ''}`,
    `<span style="font-weight:500;">${esc(qty(l.quantity))}</span> <span style="color:${L.COLORS.muted};">${esc(l.uom)}</span>`,
    esc(num(l.rate)),
    `${esc(l.gstPercent)}%`,
    `<span style="font-weight:600;">${esc(num(l.taxableAmount))}</span>`,
  ]),
);
/** The GST lines: IGST for another state, CGST + SGST for ours */
export const gstRows = (po: Pick<PoFacts, 'isInterState' | 'igstAmount' | 'cgstAmount' | 'sgstAmount'>): [string, number][] => (po.isInterState || po.igstAmount > 0
  ? [['IGST', po.igstAmount]]
  : [['CGST', po.cgstAmount], ['SGST', po.sgstAmount]]);
const poTotals = (po: PoFacts) => L.totals([
  ['Taxable value', inr(po.taxableAmount)],
  ...gstRows(po).map(([label, v]) => [label, inr(v)] as [string, string]),
  ...(po.freightCharges > 0 ? [['Freight', inr(po.freightCharges)] as [string, string]] : []),
  ...(po.packingCharges > 0 ? [['Packing', inr(po.packingCharges)] as [string, string]] : []),
  ...(po.otherCharges > 0 ? [['Other charges', inr(po.otherCharges)] as [string, string]] : []),
], ['Grand total', inr(po.totalAmount)]);

/** The order itself (PDF attached); resend: sent again ("Reminder: …") */
export const poOrder = (x: Ctx, { po, url, buyer, resend = false, note }: { po: PoFacts; url: string | null; buyer: L.Signer | null; resend?: boolean; note?: string | null }): EmailContent => {
  const c = x.company;
  const subject = `${resend ? 'Reminder: ' : ''}Purchase Order ${po.number} from ${c.name}`;
  const deliverBy = day(po.deliveryDate, x.timeZone);
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.number} - total ${inr(po.totalAmount)} - please supply by ${deliverBy}`,
    company: c,
    heading: 'Purchase Order',
    meta: [['PO No.', po.number], ['Date', day(po.sentAt || new Date(), x.timeZone)]],
    footerNote: url ? PERSONAL : NO_FORWARD,
    body: [
      poParties(c, po),
      L.facts([
        { label: 'Requested by', value: buyer?.name || '' },
        { label: 'Payment terms', value: po.paymentTermsLabel || '' },
        { label: 'Deliver by', value: deliverBy },
        { label: 'PO total', value: inr(po.totalAmount) },
      ]),
      L.intro(po.supplier.name, `${resend ? 'As a reminder, please' : 'Please'} supply the items below as per our purchase order. The PO is also attached to this email as a PDF.`),
      note ? L.note(`Message from ${buyer?.name || 'the buyer'}`, esc(note)) : '',
      poLinesTable(po),
      poTotals(po),
      po.remarks ? L.note('Special instructions', esc(po.remarks)) : '',
      L.note('Instructions', `Please supply by ${L.b(deliverBy)}. If you cannot, please call us so that we can plan. Quote ${L.b(po.number)} on your invoice and delivery challan.`),
      url ? L.button(url, 'View Order') : '',
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = [
    `Dear ${po.supplier.name},`,
    '',
    `Purchase Order ${po.number} from ${c.name} (PDF attached).`,
    note ? `Message from ${buyer?.name || 'the buyer'}: ${note}` : null,
    `Deliver by: ${deliverBy}`,
    '',
    ...po.lines.map((l, i) => `${i + 1}. ${l.itemName}: ${qty(l.quantity)} ${l.uom} x ${inr(l.rate)} (GST ${l.gstPercent}%) = ${inr(l.amount)}`),
    '',
    `Grand total: ${inr(po.totalAmount)}`,
    po.paymentTermsLabel ? `Payment terms: ${po.paymentTermsLabel}` : '',
    '',
    url ? `View the order: ${url}` : null,
    `Please supply by ${deliverBy}. Quote ${po.number} on your invoice and delivery challan.`,
    '',
    regards(buyer?.name, c),
  ].filter((l) => l !== null).join('\n');
  return { subject, html, text };
};

/** The PO was cancelled after it had been sent */
export const poCancelled = (x: Ctx, { po, reason, buyer }: { po: PoFacts; reason: string | null; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const subject = `Cancelled: Purchase Order ${po.number} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.number} has been cancelled - please do not dispatch`,
    company: c,
    heading: 'Purchase Order Cancelled',
    meta: [['PO No.', po.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      poParties(c, po),
      L.facts([{ label: 'PO No.', value: po.number }, { label: 'PO total', value: inr(po.totalAmount) }, { label: 'Status', value: 'Cancelled', alert: true }]),
      L.intro(po.supplier.name, `Purchase Order ${L.b(po.number)} has been ${L.b('cancelled')}. Please do not dispatch these items.`),
      reason ? L.note('Reason', esc(reason)) : '',
      L.paragraph('If the goods are already on the way, please contact us so that we can arrange their return or adjustment.'),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${po.supplier.name},\n\nPurchase Order ${po.number} has been cancelled. Please do not dispatch these items.${reason ? `\nReason: ${reason}` : ''}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

export type HoldKind = 'held' | 'reminder' | 'resumed';
const HOLD_TEXT: Record<HoldKind, { heading: string; subject: string; status: string; line: (n: string) => string; plain: (n: string) => string }> = {
  held: { heading: 'Purchase Order On Hold', subject: 'On hold', status: 'On hold', line: (n) => `Purchase Order ${n} is ${L.b('on hold')} for now. Please do not dispatch these items until we tell you to go ahead.`, plain: (n) => `Purchase Order ${n} is on hold for now. Please do not dispatch these items until we tell you to go ahead.` },
  reminder: { heading: 'Purchase Order Still On Hold', subject: 'Still on hold', status: 'On hold', line: (n) => `A reminder: Purchase Order ${n} is still ${L.b('on hold')}. Please do not dispatch these items until we tell you to go ahead.`, plain: (n) => `A reminder: Purchase Order ${n} is still on hold. Please do not dispatch these items until we tell you to go ahead.` },
  resumed: { heading: 'Purchase Order Resumed', subject: 'Resumed', status: 'Open', line: (n) => `Purchase Order ${n} is ${L.b('no longer on hold')}. Please go ahead with it as agreed.`, plain: (n) => `Purchase Order ${n} is no longer on hold. Please go ahead with it as agreed.` },
};
/** A PO the supplier has was put on hold / is still on hold / was resumed (the reason for the hold is internal) */
export const poHoldNotice = (x: Ctx, { po, kind, since, buyer }: { po: PoFacts; kind: HoldKind; since?: Date | string | null; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const t = HOLD_TEXT[kind];
  const sinceText = kind === 'reminder' && since ? day(since, x.timeZone) : null;
  const subject = `${t.subject}: Purchase Order ${po.number} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: t.plain(po.number),
    company: c,
    heading: t.heading,
    meta: [['PO No.', po.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      poParties(c, po),
      L.facts([{ label: 'PO No.', value: po.number }, { label: 'Status', value: t.status, alert: kind !== 'resumed' }, { label: 'On hold since', value: sinceText || '' }]),
      L.intro(po.supplier.name, t.line(L.b(po.number))),
      kind !== 'resumed' ? L.paragraph('If the goods are already on the way, please contact us.') : '',
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${po.supplier.name},\n\n${t.plain(po.number)}${sinceText ? `\nOn hold since: ${sinceText}` : ''}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/** The PO's delivery date has passed and goods are still due; `note`: the buyer's message to the supplier */
export const poDeliveryReminder = (x: Ctx, { po, dueDate, daysLate, pending, note = null, buyer }: { po: PoFacts; dueDate: string; daysLate: number; pending: { itemName: string; quantity: number; uom: string }[]; note?: string | null; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const dueText = day(dueDate, x.timeZone);
  const lines = pending.slice(0, 8);
  const late = daysLate ? ` (${daysLate} day${daysLate === 1 ? '' : 's'} ago)` : '';
  const subject = `Delivery reminder: Purchase Order ${po.number} from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Purchase Order ${po.number} was due on ${dueText} - items not received yet`,
    company: c,
    heading: 'Delivery Reminder',
    meta: [['PO No.', po.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      poParties(c, po),
      L.facts([{ label: 'PO No.', value: po.number }, { label: 'Was due on', value: dueText, alert: true }, { label: 'Days late', value: daysLate ? String(daysLate) : '' }]),
      L.intro(po.supplier.name, `Purchase Order ${L.b(po.number)} was due on ${L.b(dueText)}${late} and the items below have not reached us yet. Please send them, or tell us the new delivery date.`),
      lines.length ? L.table(
        [{ label: 'Item description' }, { label: 'Still to come', align: 'right', width: 140 }],
        lines.map((l) => [`<span style="font-weight:500;">${esc(l.itemName)}</span>`, `${esc(qty(l.quantity))} <span style="color:${L.COLORS.muted};">${esc(l.uom)}</span>`]),
      ) : '',
      note ? L.note(`Message from ${buyer?.name || 'the buyer'}`, esc(note)) : '',
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${po.supplier.name},\n\nPurchase Order ${po.number} was due on ${dueText}${late} and these items have not reached us yet. Please send them, or tell us the new delivery date.\n${lines.map((l) => `- ${l.itemName}: ${qty(l.quantity)} ${l.uom}`).join('\n')}${note ? `\n\n${note}` : ''}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

// ------------------------------------------------------------------ ArtWork (the current app's artWork.service.js mails)

export interface ArtworkFacts { number: string; artworkNumber: string | null; productName: string; clientName: string; version: number }
const awSubject = (a: ArtworkFacts) => (a.artworkNumber ? `Artwork Approval [${a.artworkNumber}] - ${a.productName}` : `Artwork Approval Required - ${a.productName}`);
const awMeta = (a: ArtworkFacts, x: Ctx): [string, string][] => [['ArtWork', a.number], ['Version', `V${a.version}`], ['Date', day(new Date(), x.timeZone)]];
const studio = (c: L.Letterhead) => L.closing(`Best regards,<br>${L.b(`${c.name} Team`)}`);

/** The design to a recipient with its own approval link (client, artwork email or viewer) */
export const artworkLink = (x: Ctx, { aw, recipientName, url, viewer }: { aw: ArtworkFacts; recipientName: string; url: string; viewer: boolean }): EmailContent => {
  const c = x.company;
  const subject = awSubject(aw);
  const sentAt = dayTime(new Date(), x.timeZone);
  const html = L.page({
    title: subject,
    preheader: `The artwork for ${aw.productName} (version ${aw.version}) is ready for review`,
    company: c,
    heading: 'Artwork Approval Required',
    meta: awMeta(aw, x),
    footerNote: PERSONAL,
    body: [
      L.intro(recipientName, `The artwork for ${L.b(aw.productName)} is ready for review.`),
      L.summary('Revision details', [
        { label: 'Artwork No.', value: aw.artworkNumber || '' },
        { label: 'Version', value: String(aw.version) },
        { label: 'Action required', value: viewer ? 'For your information (view only)' : 'Please check the updated design and provide your approval or feedback.' },
        { label: 'Sent at', value: sentAt },
      ]),
      L.button(url, viewer ? 'View the Artwork' : 'Review & Provide Feedback'),
      viewer ? '' : L.paragraph('<i>You can draw directly on the artwork to mark any corrections.</i>'),
      studio(c),
    ].join(''),
  });
  const text = `Dear ${recipientName},\n\nThe artwork for ${aw.productName} (Version ${aw.version}) is ready for your review.\n\nPlease review and provide your feedback by opening the link below:\n${url}\n\nBest regards,\n${c.name} Team`;
  return { subject, html, text };
};

/** The internal team: the design went to the client */
export const artworkSentInternal = (x: Ctx, { aw, recipients, driveLinks }: { aw: ArtworkFacts; recipients: string[]; driveLinks: string[] }): EmailContent => {
  const c = x.company;
  const subject = awSubject(aw);
  const html = L.page({
    title: subject,
    preheader: `The artwork for ${aw.productName} has been sent to ${aw.clientName}`,
    company: c,
    heading: 'Artwork Sent to Client',
    meta: awMeta(aw, x),
    footerNote: internalFooter(c),
    body: [
      L.intro('Internal Team', `The artwork for ${L.b(aw.productName)} has been sent to the client (${L.b(aw.clientName)}) for review.`),
      L.summary('Sent', [{ label: 'Version', value: String(aw.version) }, { label: 'To', value: recipients.join(', ') }]),
      driveLinks.length ? L.note('Artwork files (view only)', driveLinks.map((l) => `<a href="${esc(l)}" style="color:${L.COLORS.brand};">${esc(l)}</a>`).join('<br>')) : '',
      L.closing('This is an automated notification.'),
    ].join(''),
  });
  const text = `Dear Internal Team,\n\nThe artwork for ${aw.productName} has been sent to the client (${aw.clientName}) for review.\n\nVersion: ${aw.version}\nTo: ${recipients.join(', ')}${driveLinks.length ? `\n\nFiles:\n${driveLinks.join('\n')}` : ''}\n\n${c.name}`;
  return { subject, html, text };
};

/** Reminder N (1 to 5) while the client has not decided */
export const artworkReminder = (x: Ctx, { aw, reminderNo, recipientName, url }: { aw: ArtworkFacts; reminderNo: number; recipientName: string; url: string }): EmailContent => {
  const c = x.company;
  const awNo = aw.artworkNumber || aw.number;
  const subject = `Reminder #${reminderNo}: Pending Approval for Artwork ${awNo} - ${aw.productName}`;
  const html = L.page({
    title: subject,
    preheader: `We have not received your decision on the artwork for ${aw.productName} yet`,
    company: c,
    heading: `Artwork Approval Reminder #${reminderNo}`,
    meta: awMeta(aw, x),
    footerNote: PERSONAL,
    body: [
      L.intro(recipientName, `This is reminder regarding the artwork approval for ${L.b(aw.productName)} (Artwork No: ${L.b(awNo)}, Version: ${L.b(`V${aw.version}`)}).<br>We have not received your decision or feedback yet. Please review the artwork and provide your feedback so we can proceed with production without delay.`),
      L.summary('Pending approval', [
        { label: 'Artwork No.', value: awNo },
        { label: 'Product', value: aw.productName },
        { label: 'Version', value: String(aw.version) },
        { label: 'Reminder sent at', value: dayTime(new Date(), x.timeZone) },
      ]),
      L.button(url, 'Review & Provide Feedback'),
      studio(c),
    ].join(''),
  });
  const text = `Dear ${recipientName},\n\nThis is reminder #${reminderNo} regarding the artwork approval for ${aw.productName} (Artwork No: ${awNo}, Version: V${aw.version}).\n\nWe have not received your decision or feedback yet. Please review the artwork and provide your feedback by opening the link below:\n${url}\n\nBest regards,\n${c.name} Team`;
  return { subject, html, text };
};

const DECISION_LABEL: Record<string, string> = { approved: 'Approve', correction_required: 'Need Correction', rejected: 'Reject' };
export const decisionLabel = (d: string) => DECISION_LABEL[d] || d;

/** The internal team: the client decided */
export const artworkDecisionInternal = (x: Ctx, { aw, decision, notes, by, signature, marks }: { aw: ArtworkFacts; decision: string; notes: string | null; by: string; signature: string | null; marks: number }): EmailContent => {
  const c = x.company;
  const subject = `Re: ${awSubject(aw)}`;
  const label = decisionLabel(decision);
  const html = L.page({
    title: subject,
    preheader: `Artwork feedback received: ${label}`,
    company: c,
    heading: 'Artwork Feedback Received',
    meta: awMeta(aw, x),
    footerNote: internalFooter(c),
    body: [
      L.intro('', `The client ${L.b(aw.clientName)} has reviewed the artwork for ${L.b(aw.productName)}.`),
      L.summary('Feedback', [
        { label: 'Decision', value: label, tone: decision === 'approved' ? 'good' : 'bad' },
        { label: 'Notes', value: notes || '' },
        { label: 'Marks on the design', value: marks ? String(marks) : '' },
        { label: 'By', value: by },
        { label: 'Authorised signature', value: signature || '' },
        { label: 'Action time', value: dayTime(new Date(), x.timeZone) },
      ]),
      L.closing('This is an automated notification.'),
    ].join(''),
  });
  const text = `Feedback Received for Artwork ${aw.artworkNumber || aw.number} - ${aw.productName} (Version ${aw.version}).\nClient Decision: ${label}${notes ? `\nNotes: ${notes}` : ''}\nClient: ${aw.clientName}\n\n${c.name} Team`;
  return { subject, html, text };
};

/** The client's own copy of the decision they sent */
export const artworkDecisionConfirmation = (x: Ctx, { aw, decision, notes, recipientName }: { aw: ArtworkFacts; decision: string; notes: string | null; recipientName: string }): EmailContent => {
  const c = x.company;
  const subject = `Re: ${awSubject(aw)}`;
  const label = decisionLabel(decision);
  const html = L.page({
    title: subject,
    preheader: 'Your feedback has been received',
    company: c,
    heading: 'Feedback Submitted',
    meta: awMeta(aw, x),
    footerNote: NO_FORWARD,
    body: [
      L.intro(recipientName, `Thank you for reviewing the artwork for ${L.b(aw.productName)}. Your feedback has been received.`),
      L.summary('Your feedback', [{ label: 'Your decision', value: label, tone: decision === 'approved' ? 'good' : 'bad' }, { label: 'Notes', value: notes || '' }]),
      L.paragraph('Our team will process your feedback shortly.'),
      studio(c),
    ].join(''),
  });
  const text = `Dear ${recipientName},\n\nThank you for reviewing the artwork for ${aw.productName}. Your feedback has been received.\n\nYour Decision: ${label}${notes ? `\nNotes: ${notes}` : ''}\n\nOur team will process your feedback shortly.\n\nBest regards,\n${c.name} Team`;
  return { subject, html, text };
};

// ------------------------------------------------------------------ process steps (the current app's process-approval mails)

export interface StepFacts { number: string; kindLabel: string; sheetNumber: string | null; products: string[]; sobNumbers: string[] }
const stepSubject = (s: StepFacts) => `${s.kindLabel} Details - ${s.sheetNumber || s.number}`;

/** The request to the vendor (or a typed address) with its tracking link */
export const processStepLink = (x: Ctx, { step, vendorName, url, fileName, requirements }: { step: StepFacts; vendorName: string; url: string; fileName: string | null; requirements: string | null }): EmailContent => {
  const c = x.company;
  const subject = stepSubject(step);
  const sob = step.sobNumbers.filter(Boolean).join(', ');
  const products = step.products.filter(Boolean).join(', ') || 'Product';
  const html = L.page({
    title: subject,
    preheader: `${step.kindLabel} details for ${products}`,
    company: c,
    heading: `${step.kindLabel} Details`,
    meta: [['Step', step.number], ['Job Sheet', step.sheetNumber || ''], ['Date', day(new Date(), x.timeZone)]],
    footerNote: PERSONAL,
    body: [
      L.intro(vendorName, `Please find the ${esc(step.kindLabel)} details for ${L.b(products)}${sob ? ` - SOB ${esc(sob)}` : ''}.`),
      requirements ? L.note('Requirements', esc(requirements).replace(/\r?\n/g, '<br>')) : '',
      L.button(url, fileName ? `Open ${fileName}` : 'Open the File'),
      L.paragraph('Use the same page to tell us when it is ready, or what needs to change.'),
      L.signOff({ company: c, department: L.wordOf(c, 'productionDepartment'), buyer: { name: `${c.name} Team` } }),
    ].join(''),
  });
  const text = `Dear ${vendorName},\n\nPlease find the ${step.kindLabel} details for ${products}${sob ? ` - SOB ${sob}` : ''}.${requirements ? `\n\nRequirements:\n${requirements}` : ''}\n\nFile link: ${url}\n\nRegards,\n${c.name} Team`;
  return { subject, html, text };
};

/** The internal team: the vendor answered */
export const processStepResponseInternal = (x: Ctx, { step, from, answer, message }: { step: StepFacts; from: string; answer: string; message: string }): EmailContent => {
  const c = x.company;
  const ready = answer === 'ready';
  const subject = `Re: ${stepSubject(step)}`;
  const html = L.page({
    title: subject,
    preheader: `${from}: ${ready ? 'Ready' : 'Needs a change'}`,
    company: c,
    heading: 'Vendor Response',
    meta: [['Step', step.number], ['Job Sheet', step.sheetNumber || ''], ['Received', dayTime(new Date(), x.timeZone)]],
    footerNote: internalFooter(c),
    body: [
      L.summary('Response', [{ label: 'From', value: from }, { label: 'Answer', value: ready ? 'Ready' : 'Needs a change', tone: ready ? 'good' : 'bad' }, { label: 'Message', value: message }]),
      L.closing('This is an automated notification.'),
    ].join(''),
  });
  const text = `${from} answered on ${step.kindLabel} ${step.number} (${step.sheetNumber || ''}): ${ready ? 'Ready' : 'Needs a change'}.\n${message}\n\n${c.name}`;
  return { subject, html, text };
};

const REVIEW_LABEL: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', correction_required: 'Corrections Required' };
/** The designer's decision on a die drawing, to the round's recipients */
export const processStepDesignerAction = (x: Ctx, { step, vendorName, decision, comments, fileUrl }: { step: StepFacts; vendorName: string; decision: string; comments: string | null; fileUrl: string | null }): EmailContent => {
  const c = x.company;
  const label = REVIEW_LABEL[decision] || decision;
  const subject = `Re: ${stepSubject(step)}`;
  const html = L.page({
    title: subject,
    preheader: `${step.kindLabel}: ${label}`,
    company: c,
    heading: `${step.kindLabel} ${label}`,
    meta: [['Step', step.number], ['Job Sheet', step.sheetNumber || ''], ['Date', day(new Date(), x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      L.intro(vendorName, `Our designer has reviewed the ${esc(step.kindLabel)} you sent: ${L.b(label)}.`),
      comments ? L.note('Comments', esc(comments).replace(/\r?\n/g, '<br>')) : '',
      fileUrl ? L.button(fileUrl, 'Open the Marked File', { showLink: true }) : '',
      L.signOff({ company: c, department: L.wordOf(c, 'productionDepartment'), buyer: { name: `${c.name} Team` } }),
    ].join(''),
  });
  const text = `Dear ${vendorName},\n\nOur designer has reviewed the ${step.kindLabel} you sent: ${label}.${comments ? `\n\nComments:\n${comments}` : ''}${fileUrl ? `\n\nFile: ${fileUrl}` : ''}\n\nRegards,\n${c.name} Team`;
  return { subject, html, text };
};

// ------------------------------------------------------------------ purchase returns (the current app's returnEmail.templates.js)

/** A return or debit note line; a debit note's charges line (the PO's freight and charges on the goods) has no quantity */
export interface ReturnLine { itemName: string; quantity: number | null; uom: string | null; reason: string; rate: number; gstPercent: number; taxableAmount: number }
export interface DebitNoteFacts {
  number: string; date: Date | string; returnNumber: string; poNumber: string | null; supplier: SupplierParty; lines: ReturnLine[];
  /** Of the taxable amount, the charges line's */
  chargesAmount?: number;
  taxableAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; isInterState: boolean; totalAmount: number;
}
const qtyOf = (l: ReturnLine) => (l.quantity === null ? '-' : `${qty(l.quantity)} ${l.uom ?? ''}`.trim());

/** SUPPLIER (as the debit note has it) / RETURN FROM (us) */
const returnParties = (c: L.Letterhead, supplier: SupplierParty) => L.parties(
  { title: 'Supplier', name: supplier.name, lines: L.addressLines(supplier) },
  { title: 'Return from', name: c.name, lines: [c.address] },
);
/** SR. / ITEM / REJECTED / REASON / VALUE (₹, before GST) */
const returnItems = (lines: ReturnLine[]) => L.table(
  [{ label: 'Sr.', align: 'center', width: 52, hide: true }, { label: 'Item description' }, { label: 'Rejected', align: 'right', width: 100 }, { label: 'Reason', hide: true }, { label: 'Value (₹)', align: 'right', width: 110 }],
  lines.map((l, i) => [
    String(i + 1),
    `<span style="font-weight:500;">${esc(l.itemName)}</span><br><span style="font-size:12px;color:${L.COLORS.soft};">@ ${esc(inr(l.rate))} · GST ${esc(l.gstPercent)}%</span>`,
    `<span style="font-weight:500;">${esc(qtyOf(l))}</span>`,
    `<span style="color:${L.COLORS.red};">${esc(l.reason)}</span>`,
    `<span style="font-weight:600;">${esc(num(l.taxableAmount))}</span>`,
  ]),
);
const returnText = (lines: ReturnLine[]) => lines.map((l, n) => (l.quantity === null
  ? `${n + 1}. ${l.itemName}: value ${inr(l.taxableAmount)}`
  : `${n + 1}. ${l.itemName}: ${qtyOf(l)} rejected (${l.reason}), value ${inr(l.taxableAmount)}`)).join('\n');
const returnTotals = (r: Pick<DebitNoteFacts, 'taxableAmount' | 'chargesAmount' | 'cgstAmount' | 'sgstAmount' | 'igstAmount' | 'isInterState' | 'totalAmount'>) => L.totals([
  ['Value of goods', inr(Math.round((r.taxableAmount - (r.chargesAmount ?? 0)) * 100) / 100)],
  ...((r.chargesAmount ?? 0) > 0 ? [['Freight and charges', inr(r.chargesAmount as number)] as [string, string]] : []),
  ...gstRows(r).map(([label, v]) => [label, inr(v)] as [string, string]),
], ['Total', inr(r.totalAmount)]);

/** A purchase return as its emails show it: each line with what is to go back, its reason and its value before GST */
export interface ReturnFacts {
  number: string; date: Date | string; poNumber: string; grnNumber: string; promisedDate: string | null; supplier: SupplierParty; lines: ReturnLine[];
  taxableAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; isInterState: boolean; totalAmount: number;
}

/**
 * The return notice to the supplier (the current app's returnNotice): what was rejected and why; it tells us
 * replacement or debit note. Without the current app's choice link: the supplier answers us and staff record its
 * choice. `note`: the sender's note, or what our review changed after the return was sent
 */
export const purchaseReturnNotice = (x: Ctx, { pr, note, buyer }: { pr: ReturnFacts; note: string | null; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const subject = `Goods rejected: Purchase Return ${pr.number} (PO ${pr.poNumber}) from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Goods against PO ${pr.poNumber} did not pass our quality check - please choose replacement or debit note`,
    company: c,
    heading: 'Purchase Return',
    meta: [['Return No.', pr.number], ['Date', day(pr.date, x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      returnParties(c, pr.supplier),
      L.facts([{ label: 'PO No.', value: pr.poNumber }, { label: 'Goods receipt', value: pr.grnNumber }, { label: 'Return value', value: inr(pr.totalAmount), alert: true }]),
      L.intro(pr.supplier.name, `Part of your delivery against purchase order ${L.b(pr.poNumber)} did not pass our quality check. The goods below will be returned to you.`),
      note ? L.note('Note', esc(note)) : '',
      returnItems(pr.lines),
      returnTotals(pr),
      L.note('Please tell us how you will settle this', `Send ${L.b('replacement')} goods (with the date we can expect them), or accept a ${L.b('debit note')} for ${esc(inr(pr.totalAmount))}. Please reply to this email with your choice.`),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${pr.supplier.name},\n\nPart of your delivery against PO ${pr.poNumber} did not pass our quality check (return ${pr.number}).\n\n${returnText(pr.lines)}\n\nTotal: ${inr(pr.totalAmount)}\n${note ? `Note: ${note}\n` : ''}\nPlease reply with your choice: replacement goods (with the date we can expect them), or a debit note.\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/**
 * The replacement reminder (the current app's replacementReminder): "Overdue" once the promised date has passed;
 * `stillToCome`: what the supplier still owes ("250 Sheets"). Without the current app's link to the return page
 */
export const replacementReminder = (x: Ctx, { pr, late, stillToCome, buyer }: { pr: ReturnFacts; late: boolean; stillToCome: string; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const promised = pr.promisedDate ? day(pr.promisedDate, x.timeZone) : null;
  const subject = `${late ? 'Overdue' : 'Reminder'}: replacement for ${pr.number}`;
  const html = L.page({
    title: subject,
    preheader: promised ? `Replacement goods for ${pr.number} were promised by ${promised}` : `Replacement goods for ${pr.number} are still to come`,
    company: c,
    heading: late ? 'Replacement Overdue' : 'Replacement Reminder',
    meta: [['Return No.', pr.number], ['Date', day(new Date(), x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      returnParties(c, pr.supplier),
      L.facts([{ label: 'Return No.', value: pr.number }, { label: 'Promised by', value: promised ?? '-', alert: late }, { label: 'Still to come', value: stillToCome }]),
      L.intro(pr.supplier.name, `You agreed to send replacement goods for return ${L.b(pr.number)}${promised ? ` by ${L.b(promised)}` : ''}. ${late ? 'We have not received them yet.' : 'This is a friendly reminder.'}`),
      returnItems(pr.lines),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${pr.supplier.name},\n\nReplacement goods for return ${pr.number} ${promised ? `were promised by ${promised}` : 'are still to come'}. ${late ? 'We have not received them yet.' : 'This is a reminder.'}\n\n${returnText(pr.lines)}\n\nStill to come: ${stillToCome}\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

/** The debit note raised for rejected goods the supplier will not replace */
export const debitNoteNotice = (x: Ctx, { dn, buyer }: { dn: DebitNoteFacts; buyer: L.Signer | null }): EmailContent => {
  const c = x.company;
  const subject = `Debit Note ${dn.number} for ${inr(dn.totalAmount)} (return ${dn.returnNumber}) from ${c.name}`;
  const html = L.page({
    title: subject,
    preheader: `Debit Note ${dn.number} for ${inr(dn.totalAmount)} against return ${dn.returnNumber}`,
    company: c,
    heading: 'Debit Note',
    meta: [['Debit Note No.', dn.number], ['Date', day(dn.date, x.timeZone)]],
    footerNote: NO_FORWARD,
    body: [
      returnParties(c, dn.supplier),
      L.facts([{ label: 'Return No.', value: dn.returnNumber }, { label: 'PO No.', value: dn.poNumber || '' }, { label: 'Debit note amount', value: inr(dn.totalAmount), alert: true }]),
      L.intro(dn.supplier.name, `As agreed for return ${L.b(dn.returnNumber)}, we have raised the debit note below. Please issue a matching credit note; we will adjust it against your next invoice or payment.`),
      returnItems(dn.lines),
      returnTotals(dn),
      L.signOff({ buyer, company: c }),
    ].join(''),
  });
  const text = `Dear ${dn.supplier.name},\n\nDebit Note ${dn.number} for ${inr(dn.totalAmount)} (return ${dn.returnNumber}).\n\n${returnText(dn.lines)}\n\nPlease issue a matching credit note.\n\n${regards(buyer?.name, c)}`;
  return { subject, html, text };
};

// ------------------------------------------------------------------ user accounts (the current app's utils/emailService.js)

/**
 * A new user's welcome (the current app's welcome email) with a "Set your password" link instead of the sign-in
 * credentials (owner decision 2026-10-30: a password is never emailed). `validFor`: how long the link works ("72 hours")
 */
export const welcome = (x: Ctx, { name, userName, url, validFor }: { name: string | null; userName: string; url: string; validFor: string }): EmailContent => {
  const c = x.company;
  const app = `${c.name} ERP`;
  const subject = `Welcome to ${app} - Set Your Password`;
  const html = L.page({
    title: subject,
    preheader: `Your ${app} account is ready`,
    company: c,
    heading: 'Account Created',
    meta: [['Account', 'New user'], ['Date', day(new Date(), x.timeZone)]],
    footerNote: 'This email contains sign-in details meant only for you.',
    body: [
      L.intro('', `Hello ${L.b(name || userName)},<br>Welcome to the ${L.b(app)} platform. Your account has been created and is ready to use. Your username is given below: set your password with the button to sign in.`),
      L.summary('Sign-in details', [{ label: 'Username', value: userName }]),
      L.note('Security', `This link works once and is valid for ${esc(validFor)}. Do not share it with anyone. If it has expired, use Forgot password on the sign-in page.`),
      L.button(url, 'Set your password'),
      L.closing(`Regards,<br>${L.b(app)}`),
    ].join(''),
  });
  const text = `Hello ${name || userName},\n\nWelcome to ${app}. Your account is ready.\n\nUsername: ${userName}\nSet your password (the link works once, valid for ${validFor}):\n${url}\n\n${app}`;
  return { subject, html, text };
};

/** The link to set a new password (the current app's reset email); `validFor`: how long it works ("1 hour") */
export const passwordReset = (x: Ctx, { name, resetUrl, validFor }: { name: string | null; resetUrl: string; validFor: string }): EmailContent => {
  const c = x.company;
  const app = `${c.name} ERP`;
  const subject = `Password Reset Request - ${app}`;
  const html = L.page({
    title: subject,
    preheader: `Reset your ${app} password (link valid for ${validFor})`,
    company: c,
    heading: 'Password Reset',
    meta: [['Account', name || ''], ['Date', day(new Date(), x.timeZone)]],
    footerNote: 'This email contains a sign-in link meant only for you.',
    body: [
      L.intro('', `Hello ${L.b(name || '')},<br>You asked to reset the password of your ${L.b(app)} account. Use the button below to set a new password.`),
      L.button(resetUrl, 'Reset Password'),
      L.note('Note', `This link is valid for ${esc(validFor)}. If you did not ask for a password reset, please ignore this email: your password stays as it is.`),
      L.closing(`Regards,<br>${L.b(app)}`),
    ].join(''),
  });
  const text = `Hello ${name || ''},\n\nYou asked to reset the password of your ${app} account. Set a new password here (valid for ${validFor}):\n${resetUrl}\n\nIf you did not ask for this, ignore this email.\n\n${app}`;
  return { subject, html, text };
};
