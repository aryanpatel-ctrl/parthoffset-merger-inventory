// The supplier's copy: one line per item at one rate, as the PO PDF (backend mergedForSupplier, owner 2026-11-11). The PO
// keeps a line per job's MR line inside; the split is shown under the merged line
export const mergedForSupplier = (items = []) => {
  const out = [];
  for (const l of items) {
    const key = [l.item, l.itemName, l.unit, l.rate, l.gstPercent, l.discountPercent ?? 0].join("|");
    const same = out.find((o) => o.key === key);
    if (!same) { out.push({ ...l, key, parts: [Number(l.quantity) || 0] }); continue; }
    same.quantity = Math.round(((Number(same.quantity) || 0) + (Number(l.quantity) || 0)) * 1e6) / 1e6;
    same.amount = Math.round(((Number(same.amount) || 0) + (Number(l.amount) || 0)) * 100) / 100;
    same.hsnCode = same.hsnCode || l.hsnCode;
    same.parts.push(Number(l.quantity) || 0);
  }
  return out;
};

