/**
 * A QC check point as the QC box asks and reads it (dynamic QC, 0368): a measured point has its limits, the target
 * aimed at, the instrument it is read with and how many samples are read (several readings typed with commas between)
 */

/** The readings typed for a measured point: "0.8, 1.2 1.6" → [0.8, 1.2, 1.6] */
export const readingsOf = (v) => String(v ?? "").split(/[\s,;]+/).filter((x) => x !== "").map(Number);

const samplesOf = (p) => Math.max(1, Number(p.samples) || 1);

/** What the point asks, in words */
export const asksOf = (p) => {
  if (!p.numeric) return p.expected ? `Pass or Fail (${p.expected})` : "Pass or Fail";
  const limits = [p.min !== null && p.min !== undefined && `min ${p.min}`, p.max !== null && p.max !== undefined && `max ${p.max}`].filter(Boolean).join(", ");
  const more = [p.target !== null && p.target !== undefined && `target ${p.target}`, samplesOf(p) > 1 && `${samplesOf(p)} samples`, p.instrument && `by ${p.instrument}`].filter(Boolean).join(", ");
  return `${limits || "Measured"}${p.unit ? ` ${p.unit}` : ""}${more ? ` · ${more}` : ""}`;
};

/** Not filled yet: empty, or not as many readings as its samples, or a reading that is not a number */
export const pointEmpty = (p, v) => {
  if (v === "" || v === undefined || v === null) return true;
  if (!p.numeric) return false;
  const r = readingsOf(v);
  return r.length !== samplesOf(p) || r.some((x) => !Number.isFinite(x));
};

/** Filled and failed: Fail, or any reading outside the limits */
export const pointFails = (p, v) => {
  if (!p.numeric) return v === "Fail";
  if (pointEmpty(p, v)) return false;
  return readingsOf(v).some((x) => (p.min !== null && p.min !== undefined && x < p.min) || (p.max !== null && p.max !== undefined && x > p.max));
};

export const manySamples = (p) => p.numeric && samplesOf(p) > 1;

/** A point as a QC record kept it: "Delta-E: 0.8, 1.2, 1.6 dE (avg 1.2, target 1, Spectrophotometer) ✗" */
export const markWords = (m) => {
  const more = [m.readings?.length > 1 && m.average !== null && m.average !== undefined && `avg ${m.average}`, m.target !== null && m.target !== undefined && `target ${m.target}`, m.instrument].filter(Boolean).join(", ");
  return `${m.parameter}: ${m.value}${m.unit ? ` ${m.unit}` : ""}${more ? ` (${more})` : ""}${m.pass ? "" : " ✗"}`;
};

/** A photo made small on the screen (1280 px JPEG), as the operator's phone does */
export const shrinkPhoto = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new window.Image();
  img.onload = () => {
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k));
    c.height = Math.max(1, Math.round(img.height * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    resolve(c.toDataURL("image/jpeg", 0.7));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file is not a picture")); };
  img.src = url;
});
