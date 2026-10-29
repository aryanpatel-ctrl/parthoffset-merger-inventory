/**
 * The company letterhead every email uses (owner's design, 2026-10-28): a blue top rule, the logo with the company's
 * address / phone / email / GSTIN, the document title with its number and date, then boxes and tables with grey
 * headers, a blue button, the buyer's sign-off and a grey footer. Poppins where the mail app loads it, else
 * Helvetica / Arial. Inline styles (Gmail / Outlook); on a phone the boxes stack and the terms become label / value
 * pairs.
 *
 *   page({ title, preheader, company, heading, meta, body, footerNote })   the whole email
 *   parties(left, right)            VENDOR / DELIVER TO boxes          { title, name, lines: [] }
 *   facts(rows)                     terms table (phone: label / value) [{ label, value, alert }]
 *   intro(name, html)               "Dear …," and the opening text
 *   paragraph(html), note(title, html), summary(title, rows), table(columns, rows, { totalLabel, total }),
 *   totals(rows, grand), button(url, label, { showLink }), signOff({ buyer, company, about })
 * Values are escaped by the builders; html arguments are the caller's (already escaped) markup.
 */

const C = {
  brand: '#275B9B', text: '#1A202C', muted: '#4C585B', soft: '#718096', border: '#B8C2D1', head: '#E8ECF2',
  sub: '#F1F4F9', rule: '#D0D7E2', red: '#B42318', green: '#1F7A4D',
};
const FONT = "'Poppins',Helvetica,Arial,sans-serif";

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');
const b = (text) => `<b style="font-weight:600;color:${C.text};">${esc(text)}</b>`;

/** Our company from .env (COMPANY_NAME / ADDRESS / PHONE / EMAIL / GSTIN; all optional) when a document has no copy */
const companyFromEnv = () => ({
  name: process.env.COMPANY_NAME || process.env.MAIL_FROM_NAME || 'ParthOffset',
  address: process.env.COMPANY_ADDRESS || '',
  phone: process.env.COMPANY_PHONE || '',
  email: process.env.COMPANY_EMAIL || '',
  gstin: process.env.COMPANY_GSTIN || '',
});

/** The logo email apps load (served by the API: /email-assets); EMAIL_LOGO_URL overrides it */
const logoUrl = () => {
  if (process.env.EMAIL_LOGO_URL) return process.env.EMAIL_LOGO_URL;
  const base = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  return base ? `${base}/email-assets/parthoffset-logo.png` : '';
};

const HEAD = (title) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600&display=swap" rel="stylesheet">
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

const cell = 'border:1px solid ' + C.border;
const th = (label, { align = 'left', width, last = false, hide = false } = {}) => `<th align="${align}"${hide ? ' class="hide-m"' : ''}${width ? ` width="${width}"` : ''} style="padding:9px 14px;color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.08em;${last ? '' : `border-right:1px solid ${C.border};`}">${esc(String(label).toUpperCase())}</th>`;

/** Letterhead: logo + our details on the left, the title with its number / date on the right */
const letterhead = (company, heading, meta = []) => {
  const c = company || {};
  const logo = logoUrl();
  const brand = logo
    ? `<img src="${esc(logo)}" width="190" alt="${esc(c.name || 'Company')}" style="display:block;border:0;width:190px;height:auto;">`
    : `<div style="font-size:20px;font-weight:600;color:${C.brand};">${esc(c.name || '')}</div>`;
  const site = process.env.COMPANY_WEBSITE ? `<a href="${esc(process.env.COMPANY_WEBSITE)}" target="_blank">${brand}</a>` : brand;
  const lines = [
    c.address ? esc(c.address) : '',
    [c.phone ? `Tel: ${esc(c.phone)}` : '', c.email ? esc(c.email) : ''].filter(Boolean).join(' &nbsp;|&nbsp; '),
    c.gstin ? `GSTIN: ${esc(c.gstin)}` : '',
  ].filter(Boolean).join('<br>');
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

/**
 * The whole email
 * @param {{ title: string, preheader?: string, company: object, heading: string, meta?: Array<[string,string]>,
 *   body: string, footerNote?: string }} o
 */
const page = ({ title, preheader = '', company, heading, meta = [], body, footerNote = '' }) => {
  const c = company || {};
  const foot = [esc(c.name || ''), c.address ? esc(c.address) : '', c.gstin ? `GSTIN ${esc(c.gstin)}` : ''].filter(Boolean).join(' &nbsp;|&nbsp; ');
  return `${HEAD(title)}
<body style="margin:0;padding:0;background:#ffffff;color:${C.text};-webkit-font-smoothing:antialiased;">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#ffffff;font-size:1px;line-height:1px;">${esc(preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
  <tr><td style="background:${C.brand};height:5px;line-height:5px;font-size:0;">&nbsp;</td></tr>
  ${letterhead(c, heading, meta)}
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

/** A row of the email body with the usual side padding */
const row = (html, { top = 18, bottom = 0 } = {}) => `<tr><td class="px" style="padding:${top}px 48px ${bottom}px;">${html}</td></tr>`;

const box = ({ title, name, lines = [] }) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
              <tr><td style="background:${C.head};color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.1em;padding:8px 14px;border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>
              <tr><td style="padding:12px 14px;font-size:13px;line-height:1.7;color:${C.text};"><b style="font-weight:600;">${esc(name || '')}</b>${lines.filter(Boolean).map((l) => `<br><span style="color:${C.muted};">${esc(l)}</span>`).join('')}</td></tr>
            </table>`;

/** Two boxes side by side (VENDOR / DELIVER TO, SUPPLIER / DELIVER TO) */
const parties = (left, right) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td class="stack" valign="top" width="49%">${box(left)}</td>
          <td class="stack" width="2%" style="font-size:0;line-height:0;">&nbsp;</td>
          <td class="stack gap" valign="top" width="49%">${right ? box(right) : ''}</td>
        </tr>
      </table>`, { top: 26 });

/** Terms in one row of columns (phone: label / value pairs); alert: the value in red (a deadline) */
const facts = (rows) => {
  const list = rows.filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '');
  if (!list.length) return '';
  const value = (r, last, phone) => `<td style="padding:${phone ? '9px 12px' : '11px 14px'};font-size:13px;color:${r.alert ? C.red : C.text};${r.alert ? 'font-weight:600;' : ''}${last || phone ? '' : `border-right:1px solid ${C.border};`}${phone && !last ? `border-bottom:1px solid ${C.border};` : ''}">${esc(r.value)}</td>`;
  return row(`<table role="presentation" class="terms" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
        <tr style="background:${C.head};">${list.map((r, i) => th(r.label, { last: i === list.length - 1 })).join('')}</tr>
        <tr>${list.map((r, i) => value(r, i === list.length - 1, false)).join('')}</tr>
      </table>
      <table role="presentation" class="terms-m" width="100%" cellpadding="0" cellspacing="0" style="display:none;mso-hide:all;max-height:0;overflow:hidden;${cell};border-collapse:collapse;font-size:13px;line-height:1.5;">${list.map((r, i) => `<tr><td width="42%" style="padding:9px 12px;background:${C.head};color:${C.text};font-size:11.5px;font-weight:600;letter-spacing:.06em;border-right:1px solid ${C.border};${i < list.length - 1 ? `border-bottom:1px solid ${C.border};` : ''}">${esc(String(r.label).toUpperCase())}</td>${value(r, i === list.length - 1, true)}</tr>`).join('')}</table>`);
};

/** "Dear …," and the opening text (html) */
const intro = (name, html) => `<tr><td class="px" style="padding:24px 48px 14px;font-size:14px;line-height:1.7;color:${C.muted};">${name ? `Dear ${b(name)},<br>` : ''}${html}</td></tr>`;

const paragraph = (html) => `<tr><td class="px" style="padding:22px 48px 0;font-size:14px;line-height:1.7;color:${C.muted};">${html}</td></tr>`;

/** A titled box of text (INSTRUCTIONS, NOTE, REASON …) */
const note = (title, html) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;">
        <tr><td style="background:${C.sub};padding:8px 14px;font-size:11.5px;font-weight:600;letter-spacing:.08em;color:${C.text};border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>
        <tr><td style="padding:12px 14px;font-size:13px;line-height:1.75;color:${C.muted};">${html}</td></tr>
      </table>`);

/** Label / value table under a title (RESPONSE SUMMARY, SIGN-IN CREDENTIALS …); tone: 'good' | 'bad' colours a value */
const summary = (title, rows) => row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;"><tr><td colspan="2" style="background:${C.head};padding:8px 14px;font-size:11.5px;font-weight:600;letter-spacing:.08em;color:${C.text};border-bottom:1px solid ${C.border};">${esc(String(title).toUpperCase())}</td></tr>${rows.filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '').map((r) => `<tr><td width="34%" style="padding:10px 14px;background:${C.sub};color:${C.muted};font-size:12.5px;font-weight:500;border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(r.label)}</td><td style="padding:10px 14px;font-size:13px;color:${r.tone === 'good' ? C.green : r.tone === 'bad' ? C.red : C.text};${r.tone ? 'font-weight:600;' : ''}border-top:1px solid ${C.border};">${esc(r.value)}</td></tr>`).join('')}</table>`);

/**
 * Item table. columns: [{ label, align, width, hide }] (hide: not on a phone); rows: arrays of cell html (escaped by
 * the caller); totalLabel / total: a closing row ("TOTAL LINE ITEMS 6")
 */
const table = (columns, rows, { totalLabel, total } = {}) => {
  const n = columns.length;
  const body = rows.map((cells) => `<tr>${cells.map((html, i) => `<td align="${columns[i].align || 'left'}"${columns[i].hide ? ' class="hide-m"' : ''} style="padding:10px 14px;color:${C.text};border-top:1px solid ${C.border};${i < n - 1 ? `border-right:1px solid ${C.border};` : ''}">${html}</td>`).join('')}</tr>`).join('');
  const closing = totalLabel ? `<tr style="background:${C.sub};"><td colspan="${n - 2}" align="right" class="hide-m" style="padding:9px 14px;font-size:12px;font-weight:600;letter-spacing:.06em;color:${C.muted};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(String(totalLabel).toUpperCase())}</td><td colspan="2" align="left" style="padding:9px 14px;font-weight:600;color:${C.text};border-top:1px solid ${C.border};">${esc(total)}</td></tr>` : '';
  return row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;font-size:13px;">
        <tr style="background:${C.head};">${columns.map((c, i) => th(c.label, { align: c.align || 'left', width: c.width, last: i === n - 1, hide: c.hide })).join('')}</tr>
        ${body}${closing}
      </table>`, { top: 14 });
};

/** Money totals on the right (Taxable value, CGST …, GRAND TOTAL) */
const totals = (rows, grand) => row(`<table role="presentation" align="right" width="320" class="meta" cellpadding="0" cellspacing="0" style="${cell};border-collapse:collapse;font-size:13px;">
        ${rows.map(([label, value]) => `<tr><td style="padding:8px 14px;color:${C.text};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(label)}</td><td align="right" style="padding:8px 14px;color:${C.text};border-top:1px solid ${C.border};white-space:nowrap;">${esc(value)}</td></tr>`).join('')}
        ${grand ? `<tr><td style="padding:8px 14px;background:${C.head};font-weight:600;color:${C.text};border-top:1px solid ${C.border};border-right:1px solid ${C.border};">${esc(String(grand[0]).toUpperCase())}</td><td align="right" style="padding:8px 14px;background:${C.head};font-weight:600;color:${C.text};border-top:1px solid ${C.border};white-space:nowrap;">${esc(grand[1])}</td></tr>` : ''}
      </table>`, { top: 14 }) + '<tr><td style="font-size:0;line-height:0;height:14px;clear:both;">&nbsp;</td></tr>';

/** The blue button; showLink: the address under it for mail apps that block buttons */
const button = (url, label, { showLink = true } = {}) => row(`<table role="presentation" class="btn" cellpadding="0" cellspacing="0">
        <tr><td style="background:${C.brand};border-radius:3px;">
          <a href="${esc(url)}" target="_blank" style="display:inline-block;padding:13px 34px;font-size:14px;font-weight:600;letter-spacing:.04em;color:#ffffff;">${esc(label)}</a>
        </td></tr>
      </table>${showLink ? `
      <div style="margin-top:12px;font-size:11.5px;line-height:1.6;color:${C.soft};">
        If the button does not open, copy this link into your browser:<br>
        <a href="${esc(url)}" style="color:${C.brand};word-break:break-all;">${esc(url)}</a>
      </div>` : ''}`, { top: 26 });

/** "For any query … contact <buyer> at <email> or <phone>. Regards, <buyer>, Purchase Department, <company>" */
const signOff = ({ buyer, company, about = '' } = {}) => {
  const c = company || {};
  const name = buyer?.name || 'Purchase Team';
  const email = buyer?.email || c.email || '';
  const reach = [email ? `<a href="mailto:${esc(email)}" style="color:${C.brand};">${esc(email)}</a>` : '', c.phone ? esc(c.phone) : ''].filter(Boolean).join(' or ');
  const query = reach ? `For any query${about ? ` regarding ${esc(about)}` : ''}, contact ${esc(name)} at ${reach}.<br><br>` : '';
  return `<tr><td class="px" style="padding:26px 48px 30px;font-size:13px;line-height:1.7;color:${C.muted};">${query}Regards,<br>${b(name)}<br>Purchase Department, ${esc(c.name || '')}</td></tr>`;
};

/** A closing line for internal / account emails (no buyer sign-off) */
const closing = (html) => `<tr><td class="px" style="padding:26px 48px 30px;font-size:13px;line-height:1.7;color:${C.muted};">${html}</td></tr>`;

/** Supplier / party address lines from a supplier copy (partySnapshot) or a supplier master record */
const addressLines = (s = {}) => {
  const place = [typeof s.city === 'object' ? s.city?.name : s.city, typeof s.state === 'object' ? s.state?.name : s.state, s.pincode].filter(Boolean).join(', ');
  return [s.address || s.officeAddress || '', place, s.gstNo ? `GSTIN: ${s.gstNo}` : ''].filter(Boolean);
};

module.exports = { page, parties, facts, intro, paragraph, note, summary, table, totals, button, signOff, closing, addressLines, esc, b, colors: C, logoUrl, companyFromEnv };
