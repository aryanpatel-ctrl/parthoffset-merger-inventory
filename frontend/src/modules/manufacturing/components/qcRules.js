/** QC readings judged in the browser as the server judges them (backend domain/qc-readings.ts) */
const words = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** A row's result as the server judges it (backend domain/qc-readings.ts): numbers within min and max, a text as expected */
export const judgeRow = (r) => {
  if (r.manual) return r.result || "pass";
  if (r.numeric) {
    const got = (r.readings ?? []).filter((x) => x !== "" && x !== null && x !== undefined && Number.isFinite(Number(x))).map(Number);
    if (!got.length) return "fail";
    return got.every((x) => (r.min === null || r.min === undefined || x >= r.min) && (r.max === null || r.max === undefined || x <= r.max)) ? "pass" : "fail";
  }
  if (!r.expected) return r.result || "pass";
  return words(r.value) === words(r.expected) ? "pass" : "fail";
};

/** The rows as the server takes them */
export const readingsBody = (rows) => rows.map((r) => ({ parameter: r.parameter, readings: r.numeric ? (r.readings ?? []).filter((x) => x !== "") : undefined, value: r.value ?? null, manual: !!r.manual, result: r.result, note: r.note || null }));


/** The checks by hand still unmarked (owner 2026-11-26: never a Pass nobody gave) */
export const unmarkedOf = (rows) => (rows ?? []).filter((r) => r.manual && !r.result).map((r) => r.parameter);
