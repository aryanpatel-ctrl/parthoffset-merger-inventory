import apiClient from "../../api/client";

const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/**
 * Prints labels with a QR code each (the code in words under it, for a typed lookup): `labels` are
 * { code, title, lines: [] }; `heading` and `facts` ([name, value]) make a job ticket's top. The QR pictures come from
 * the backend (scan/pictures), which records the print: a label printed again says so. Opens the browser's print window; the paper size is the printer's own
 */
export async function printLabels({ title, heading, facts = [], labels, big = false }) {
  const res = await apiClient.post("/scan/pictures", { codes: labels.map((l) => l.code), print: title });
  const { pictures = {}, prints = {} } = res?.data || {};
  const size = big ? 150 : 110;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;margin:12mm;color:#000}
    h1{font-size:18px;margin:0 0 6px} .facts{display:flex;flex-wrap:wrap;gap:4px 24px;font-size:12px;margin-bottom:12px}
    .facts b{font-weight:600} .grid{display:flex;flex-wrap:wrap;gap:8px}
    .label{border:1px solid #000;border-radius:4px;padding:8px;display:flex;gap:10px;align-items:center;width:${big ? "100%" : "calc(50% - 4px)"};break-inside:avoid}
    .label img{width:${size}px;height:${size}px;flex-shrink:0} .t{font-size:14px;font-weight:700} .l{font-size:12px;margin-top:2px}
    .c{font-family:monospace;font-size:13px;margin-top:6px;letter-spacing:1px}
    @media print{body{margin:8mm}}
  </style></head><body>
  ${heading ? `<h1>${esc(heading)}</h1>` : ""}
  ${facts.length ? `<div class="facts">${facts.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `<span><b>${esc(k)}:</b> ${esc(v)}</span>`).join("")}</div>` : ""}
  <div class="grid">${labels.map((l) => `<div class="label"><img src="${pictures[l.code] || ""}" alt=""><div><div class="t">${esc(l.title)}</div>${(l.lines || []).filter(Boolean).map((x) => `<div class="l">${esc(x)}</div>`).join("")}<div class="c">${esc(l.code)}</div>${prints[l.code] > 1 ? `<div class="l">Reprint ${prints[l.code] - 1}</div>` : ""}</div></div>`).join("")}</div>
  <script>window.onload=function(){setTimeout(function(){window.print()},150)}</script></body></html>`;
  const win = window.open("", "_blank", "width=820,height=900");
  if (!win) throw new Error("The browser stopped the print window: allow pop-ups for this site");
  win.document.open();
  win.document.write(html);
  win.document.close();
}
