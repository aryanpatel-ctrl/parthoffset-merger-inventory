import apiClient from "../../api/client";

const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/**
 * Prints one document as a paper that travels with the goods (a challan, a receipt): its heading and number with a QR
 * of the number (scanned, it opens the document), its facts ([name, value]), its tables ({ title, head, rows }) and the
 * lines to sign. Opens the browser's print window
 */
export async function printPaper({ heading, number, facts = [], tables = [], signs = [], note }) {
  const res = await apiClient.post("/scan/pictures", { codes: [number] });
  const qr = res?.data?.[number] || "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(number)}</title><style>
    *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;margin:12mm;color:#000;font-size:12px}
    .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}
    h1{font-size:20px;margin:0 0 4px} .no{font-size:15px;font-weight:700;font-family:monospace;letter-spacing:1px} .top img{width:96px;height:96px}
    .facts{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px;margin-bottom:12px} .facts b{font-weight:600}
    h2{font-size:13px;margin:12px 0 4px} table{width:100%;border-collapse:collapse} th,td{border:1px solid #000;padding:4px 6px;text-align:left;vertical-align:top} th{background:#eee}
    .note{margin-top:10px} .signs{display:flex;gap:24px;margin-top:48px} .signs div{flex:1;border-top:1px solid #000;padding-top:4px;text-align:center}
    @media print{body{margin:8mm}}
  </style></head><body>
  <div class="top"><div><h1>${esc(heading)}</h1><div class="no">${esc(number)}</div></div>${qr ? `<img src="${qr}" alt="">` : ""}</div>
  <div class="facts">${facts.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `<span><b>${esc(k)}:</b> ${esc(v)}</span>`).join("")}</div>
  ${tables.filter((t) => t.rows?.length).map((t) => `<h2>${esc(t.title)}</h2><table><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`).join("")}
  ${note ? `<div class="note"><b>Note:</b> ${esc(note)}</div>` : ""}
  ${signs.length ? `<div class="signs">${signs.map((s) => `<div>${esc(s)}</div>`).join("")}</div>` : ""}
  <script>window.onload=function(){setTimeout(function(){window.print()},150)}</script></body></html>`;
  const win = window.open("", "_blank", "width=820,height=900");
  if (!win) throw new Error("The browser stopped the print window: allow pop-ups for this site");
  win.document.open();
  win.document.write(html);
  win.document.close();
}
