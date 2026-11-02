// The Designer dropdown's value for a saved Foils / Emboss entry

const idOf = (value) => (value && typeof value === "object" ? value._id || value.id : value);

/**
 * The user id the Designer dropdown shows for an entry: the server stores the designer's id in designerId and its NAME in
 * designerName (it swaps the id the form sent for the name), and the dropdown's values are user ids. So: designerName
 * when it already is a designer's id, else designerId, else the designer whose name it holds; "" when none matches.
 * (Reported 2026-11-02: the Foils Edit form cleared the saved designer, finding no user whose id was a name.)
 */
export const designerOptionId = ({ designerName, designerId } = {}, users = []) => {
  const isUser = (value) => Boolean(value) && users.some((u) => String(u._id) === String(value));
  const saved = idOf(designerName);
  if (isUser(saved)) return String(saved);
  const savedId = idOf(designerId);
  if (isUser(savedId)) return String(savedId);
  const byName = saved && users.find((u) => u.name === saved || u.userName === saved);
  return byName ? String(byName._id) : "";
};
