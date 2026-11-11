const plain = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, "");

/** A paper quality already saved that differs from the typed one only by case or spaces (Cart Lumina, CART LUMINA), else null */
export const spellingClash = (typed, saved) => {
  const wanted = plain(typed);
  if (!wanted) return null;
  const given = String(typed).trim();
  if (saved.includes(given)) return null;
  return saved.find((q) => plain(q) === wanted) ?? null;
};
