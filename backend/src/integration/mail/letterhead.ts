import { esc } from './format';

/**
 * The company letterhead every email uses (the owner's design of 2026-10-28, ported from the current app's
 * emailLetterhead.js): a blue top rule, the logo with the company's address / phone / email / GSTIN, the document's
 * title with its number and date, then boxes and tables with grey headers, a blue button, the sign-off and a grey
 * footer. Inline styles (Gmail / Outlook); on a phone the boxes stack. The company is the tenant's own (its record,
 * or the copy a document froze, and its letterhead setting), never a fixed name.
 * Values are escaped by the builders; `html` arguments are the caller's (already escaped) markup.
 */

/** Our company as a message shows it */
export interface Letterhead {
  name: string;
  legalName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  website?: string | null;
  /** What the email's <img> loads: a public URL, or cid:… of the logo attached to the email; none: the name in blue */
  logoSrc?: string | null;
  /** The company's own words on documents and emails (setting documents.wording); none: the starting ones */
  wording?: Partial<DocumentWording> | null;
}

/**
 * The words documents and emails sign off and close with (owner 2026-11-22: were typed). {return} in the debit note's
 * note is the return's number, {challan} and {dueBack} in the job-work challan's its number and the day it comes back
 */
export interface DocumentWording {
  purchaseDepartment: string;
  purchaseTeam: string;
  productionDepartment: string;
  poNote: string;
  rfqNote: string;
  debitNoteNote: string;
  jobWorkNote: string;
}
export const DEFAULT_WORDING: DocumentWording = {
  purchaseDepartment: 'Purchase Department',
  purchaseTeam: 'Purchase Team',
  productionDepartment: 'Production Department',
  poNote: 'Quote our PO number on your invoice and delivery challan. Goods are accepted subject to inspection at our store.',
  rfqNote: 'Please quote your best rates for the items listed above, with GST and delivery time, on the payment terms shown, before the due date. If you are unable to supply these items, please let us know.',
  debitNoteNote: 'As agreed for return {return}, we have raised this debit note. Please issue a matching credit note; we will adjust it against your next invoice or payment.',
  jobWorkNote: 'These goods are sent to you for job work only and stay ours. Send the processed goods back, with what is left of the material and any waste, quoting challan {challan}, by {dueBack}.',
};
/** One of the company's words (its setting's, else the starting one), with {placeholders} filled */
export const wordOf = (company: Pick<Letterhead, 'wording'>, key: keyof DocumentWording, fill: Record<string, string> = {}) => {
  const said = company.wording?.[key];
  const text = typeof said === 'string' && said.trim() ? said.trim() : DEFAULT_WORDING[key];
  return text.replace(/\{(\w+)\}/g, (all, k: string) => (k in fill ? fill[k] : all));
};

export const COLORS = {
  brand: '#275B9B', text: '#1A202C', muted: '#4C585B', soft: '#718096', border: '#B8C2D1', head: '#E8ECF2',
  sub: '#F1F4F9', rule: '#D0D7E2', red: '#B42318', green: '#1F7A4D',
};
const C = COLORS;
const FONT = "'Poppins',Helvetica,Arial,sans-serif";
const cell = `border:1px solid ${C.border}`;

export const b = (text: unknown) => `<b style="font-weight:600;color:${C.text};">${esc(text)}</b>`;

const HEAD = (title: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(title)}</title>
<style>
  body, td, th, a, div, p, span, b { font-family:${FONT}; }
  body { margin:0; padding:0; }
  a { text-decoration:none; }
  .terms-m { display:none; }
  @media only screen and (max-width:700px) {
    .px { padding-left:16px !important; padding-right:16px !important; }
    .stack { display:block !important; width:100% !important; }
    .gap { padding-top:18px !important; }
    .right { text-align:left !important; }
    .meta { width:100% !important; }
    .terms { display:none !important; }
    .terms-m { display:table !important; max-height:none !important; overflow:visible !important; }
    .hide-m { display:none !important; }
    .btn a { display:block !important; text-align:center !important; }
  }
</style>
</head>`;

const th = (label: string, { align = 'left', width, last = false, hide = false }: { align?: string; width?: string | number; last?: boolean; hide?: boolean } = {}) => `<th align="${align}"${hide ? ' class="hide-m"' : ''}${width ? ` width="${width}"` : ''} style="padding:9px 14px;color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.08em;${last ? '' : `border-right:1px solid ${C.border};`}">${esc(String(label).toUpperCase())}</th>`;

/** The company's lines under its logo: address, phone | email, GSTIN */
export const companyLines = (c: Letterhead): string[] => [
  c.address || '',
  [c.phone ? `Tel: ${c.phone}` : '', c.email || ''].filter(Boolean).join('  |  '),
  c.gstin ? `GSTIN: ${c.gstin}` : '',
].filter(Boolean);

const letterhead = (c: Letterhead, heading: string, meta: [string, string][]) => {
  const brand = c.logoSrc
    ? `<img src="${esc(c.logoSrc)}" width="190" alt="${esc(c.name)}" style="display:block;border:0;width:190px;height:auto;">`
    : `<div style="font-size:20px;font-weight:600;color:${C.brand};">${esc(c.name)}</div>`;
  const site = c.website ? `<a href="${esc(c.website)}" target="_blank">${brand}</a>` : brand;
  const lines = companyLines(c).map((l) => esc(l).replace(/ {2}\| {2}/g, ' &nbsp;|&nbsp; ')).join('<br>');
  const rows = meta.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([label, value], i) => `<tr>
                <td style="padding:6px 14px;${cell};${i ? 'border-top:0;' : ''}background:${C.sub};color:${C.muted};font-weight:500;">${esc(label)}</td>
                <td style="padding:6px 14px;${cell};${i ? 'border-top:0;' : ''}color:${C.text};${i ? '' : 'font-weight:600;'}min-width:140px;">${esc(value)}</td>
              </tr>`).join('');
  return `<tr>
    <td class="px" style="padding:28px 48px 22px;border-bottom:1px solid ${C.rule};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td class="stack" valign="top" width="52%">
            ${site}
            ${lines ? `<div style="margin-top:12px;font-size:12px;line-height:1.7;color:${C.muted};">${lines}</div>` : ''}
          </td>
          <td class="stack gap right" valign="top" align="right">
            <div style="font-size:24px;font-weight:600;color:${C.brand};letter-spacing:.04em;line-height:1.2;">${esc(String(heading).toUpperCase())}</div>
            ${rows ? `<table role="presentation" class="meta" cellpadding="0" cellspacing="0" align="right" style="margin-top:14px;border-collapse:collapse;font-size:12.5px;">${rows}</table>` : ''}
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
};

/** The whole email */
export const page = ({ title, preheader = '', company, heading, meta = [], body, footerNote = '' }: {
  title: string; preheader?: string; company: Letterhead; heading: string; meta?: [string, string][]; body: string; footerNote?: string;
}): string => {
  const foot = [esc(company.legalName || company.name), company.address ? esc(company.address) : '', company.gstin ? `GSTIN ${esc(company.gstin)}` : ''].filter(Boolean).join(' &nbsp;|&nbsp; ');
  return `${HEAD(title)}
<body style="margin:0;padding:0;background:#ffffff;color:${C.text};-webkit-font-smoothing:antialiased;">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#ffffff;font-size:1px;line-height:1px;">${esc(preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
  <tr><td style="background:${C.brand};height:5px;line-height:5px;font-size:0;">&nbsp;</td></tr>
  ${letterhead(company, heading, meta)}
  ${body}
  <tr>
    <td class="px" style="background:${C.sub};border-top:1px solid ${C.rule};padding:14px 48px;font-size:11.5px;line-height:1.7;color:${C.soft};">
      ${foot}${footerNote ? `<br>${esc(footerNote)}` : ''}
    </td>
  </tr>
</table>
</body>
</html>`;
};

const row = (html: string, { top = 18, bottom = 0 } = {}) => `<tr><td class="px" style="padding:${top}px 48px ${bottom}px;">${html}</td></tr>`;

export interface Box { title: string; name: string; lines?: (string | null | undefined)[] }
const box = ({ title, name, lines = [] }: Box) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
              <tr><td style="background:${C.head};color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.1em;padding:8px 14px;border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>
              <tr><td style="padding:12px 14px;font-size:13px;line-height:1.7;color:${C.text};"><b style="font-weight:600;">${esc(name || '')}</b>${lines.filter(Boolean).map((l) => `<br><span style="color:${C.muted};">${esc(l)}</span>`).join('')}</td></tr>
            </table>`;

/** Two boxes side by side (VENDOR / DELIVER TO, SUPPLIER / DELIVER TO) */
export const parties = (left: Box, right?: Box) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td class="stack" valign="top" width="49%">${box(left)}</td>
          <td class="stack" width="2%" style="font-size:0;line-height:0;">&nbsp;</td>
          <td class="stack gap" valign="top" width="49%">${right ? box(right) : ''}</td>
        </tr>
      </table>`, { top: 26 });

export interface Fact { label: string; value: string | null | undefined; alert?: boolean }
/** Terms in one row of columns (phone: label / value pairs); alert: the value in red (a deadline) */
export const facts = (rows: Fact[]) => {
  const list = rows.filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '');
  if (!list.length) return '';
  const value = (r: Fact, last: boolean, phone: boolean) => `<td style="padding:${phone ? '9px 12px' : '11px 14px'};font-size:13px;color:${r.alert ? C.red : C.text};${r.alert ? 'font-weight:600;' : ''}${last || phone ? '' : `border-right:1px solid ${C.border};`}${phone && !last ? `border-bottom:1px solid ${C.border};` : ''}">${esc(r.value)}</td>`;
  return row(`<table role="presentation" class="terms" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
        <tr style="background:${C.head};">${list.map((r, i) => th(r.label, { last: i === list.length - 1 })).join('')}</tr>
        <tr>${list.map((r, i) => value(r, i === list.length - 1, false)).join('')}</tr>
      </table>
      <table role="presentation" class="terms-m" width="100%" cellpadding="0" cellspacing="0" style="display:none;mso-hide:all;max-height:0;overflow:hidden;${cell};border-collapse:collapse;font-size:13px;line-height:1.5;">${list.map((r, i) => `<tr><td width="42%" style="padding:9px 12px;background:${C.head};color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.06em;border-right:1px solid ${C.border};${i < list.length - 1 ? `border-bottom:1px solid ${C.border};` : ''}">${esc(String(r.label).toUpperCase())}</td>${value(r, i === list.length - 1, true)}</tr>`).join('')}</table>`);
};

/** "Dear …," and the opening text (html) */
export const intro = (name: string, html: string) => `<tr><td class="px" style="padding:24px 48px 14px;font-size:14px;line-height:1.7;color:${C.muted};">${name ? `Dear ${b(name)},<br>` : ''}${html}</td></tr>`;

export const paragraph = (html: string) => `<tr><td class="px" style="padding:22px 48px 0;font-size:14px;line-height:1.7;color:${C.muted};">${html}</td></tr>`;

/** A titled box of text (INSTRUCTIONS, NOTE, REASON …) */
export const note = (title: string, html: string) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
        <tr><td style="background:${C.sub};padding:8px 14px;font-size:11.5px;font-weight:600;letter-spacing:.08em;color:${C.text};border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>
        <tr><td style="padding:12px 14px;font-size:13px;line-height:1.75;color:${C.muted};">${html}</td></tr>
      </table>`);

export interface SummaryRow { label: string; value: string | null | undefined; tone?: 'good' | 'bad' }
/** Label / value table under a title (RESPONSE SUMMARY …); tone colours a value */
export const summary = (title: string, rows: SummaryRow[]) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;"><tr><td colspan="2" style="background:${C.head};padding:8px 14px;font-size:11.5px;font-weight:600;letter-spacing:.08em;color:${C.text};border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>${rows.filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '').map((r) => `<tr><td width="34%" style="padding:10px 14px;background:${C.sub};color:${C.muted};font-size:12.5px;font-weight:500;border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(r.label)}</td><td style="padding:10px 14px;font-size:13px;color:${r.tone === 'good' ? C.green : r.tone === 'bad' ? C.red : C.text};${r.tone ? 'font-weight:600;' : ''}border-top:1px solid ${C.border};">${esc(r.value)}</td></tr>`).join('')}</table>`);

export interface Column { label: string; align?: string; width?: string | number; hide?: boolean }
/** Item table; rows: arrays of cell html (escaped by the caller); totalLabel / total: a closing row */
export const table = (columns: Column[], rows: string[][], { totalLabel, total }: { totalLabel?: string; total?: string } = {}) => {
  const n = columns.length;
  const body = rows.map((cells) => `<tr>${cells.map((html, i) => `<td align="${columns[i].align || 'left'}"${columns[i].hide ? ' class="hide-m"' : ''} style="padding:10px 14px;color:${C.text};border-top:1px solid ${C.border};${i < n - 1 ? `border-right:1px solid ${C.border};` : ''}">${html}</td>`).join('')}</tr>`).join('');
  const closing = totalLabel ? `<tr style="background:${C.sub};"><td colspan="${n - 2}" align="right" class="hide-m" style="padding:9px 14px;font-size:12px;font-weight:600;letter-spacing:.06em;color:${C.muted};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(String(totalLabel).toUpperCase())}</td><td colspan="2" align="left" style="padding:9px 14px;font-weight:600;color:${C.text};border-top:1px solid ${C.border};">${esc(total)}</td></tr>` : '';
  return row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;font-size:13px;">
        <tr style="background:${C.head};">${columns.map((c, i) => th(c.label, { align: c.align || 'left', width: c.width, last: i === n - 1, hide: c.hide })).join('')}</tr>
        ${body}${closing}
      </table>`, { top: 14 });
};

/** Money totals on the right (Taxable value, CGST …, GRAND TOTAL) */
export const totals = (rows: [string, string][], grand?: [string, string]) => row(`<table role="presentation" align="right" width="320" class="meta" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;font-size:13px;">
        ${rows.map(([label, value]) => `<tr><td style="padding:8px 14px;color:${C.text};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(label)}</td><td align="right" style="padding:8px 14px;color:${C.text};border-top:1px solid ${C.border};white-space:nowrap;">${esc(value)}</td></tr>`).join('')}
        ${grand ? `<tr><td style="padding:8px 14px;background:${C.head};font-weight:600;color:${C.text};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(String(grand[0]).toUpperCase())}</td><td align="right" style="padding:8px 14px;background:${C.head};font-weight:600;color:${C.text};border-top:1px solid ${C.border};white-space:nowrap;">${esc(grand[1])}</td></tr>` : ''}
      </table>`, { top: 14 }) + '<tr><td style="font-size:0;line-height:0;height:14px;clear:both;">&nbsp;</td></tr>';

/** The blue button; showLink: the address under it for mail apps that block buttons */
export const button = (url: string, label: string, { showLink = true } = {}) => row(`<table role="presentation" class="btn" cellpadding="0" cellspacing="0">
        <tr><td style="background:${C.brand};border-radius:3px;">
          <a href="${esc(url)}" target="_blank" style="display:inline-block;padding:13px 34px;font-size:14px;font-weight:600;letter-spacing:.04em;color:#ffffff;">${esc(label)}</a>
        </td></tr>
      </table>${showLink ? `
      <div style="margin-top:12px;font-size:11.5px;line-height:1.6;color:${C.soft};">
        If the button does not open, copy this link into your browser:<br>
        <a href="${esc(url)}" style="color:${C.brand};word-break:break-all;">${esc(url)}</a>
      </div>` : ''}`, { top: 26 });

export interface Signer { name?: string | null; email?: string | null }
/** "For any query … contact <buyer> at <email> or <phone>. Regards, <buyer>, <department>, <company>" */
export const signOff = ({ buyer, company, about = '', department }: { buyer?: Signer | null; company: Letterhead; about?: string; department?: string }) => {
  department = department || wordOf(company, 'purchaseDepartment');
  const name = buyer?.name || wordOf(company, 'purchaseTeam');
  const email = buyer?.email || company.email || '';
  const reach = [email ? `<a href="mailto:${esc(email)}" style="color:${C.brand};">${esc(email)}</a>` : '', company.phone ? esc(company.phone) : ''].filter(Boolean).join(' or ');
  const query = reach ? `For any query${about ? ` regarding ${esc(about)}` : ''}, contact ${esc(name)} at ${reach}.<br><br>` : '';
  return `<tr><td class="px" style="padding:26px 48px 30px;font-size:13px;line-height:1.7;color:${C.muted};">${query}Regards,<br>${b(name)}<br>${esc(department)}, ${esc(company.name)}</td></tr>`;
};

/** A closing line for internal emails (no sign-off) */
export const closing = (html: string) => `<tr><td class="px" style="padding:26px 48px 30px;font-size:13px;line-height:1.7;color:${C.muted};">${html}</td></tr>`;

/** A party's address lines (the copy a document froze, or a master record) */
export const addressLines = (s: { address?: unknown; city?: unknown; state?: unknown; pincode?: unknown; gstin?: unknown } = {}): string[] => {
  const place = [s.city, s.state, s.pincode].filter((v) => typeof v === 'string' && v).join(', ');
  return [typeof s.address === 'string' ? s.address : '', place, typeof s.gstin === 'string' && s.gstin ? `GSTIN: ${s.gstin}` : ''].filter(Boolean);
};
