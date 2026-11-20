/**
 * Moves keyboard focus to the next (or previous) field after an element, the way the Tab key would.
 *
 * A dropdown's list is drawn apart from the form (in a portal) and Chakra's menu blocks the Tab key while it is open
 * (Menu: `Tab: preventDefault`). So a dropdown that is open and gets a Tab has to close itself and send focus on by
 * hand: this finds where. It follows the page's own order, skips what Tab skips (disabled, tabindex -1, hidden, a
 * list's own options), keeps to the open dialog when the field is in one, and visits a group of radio buttons once
 * (its checked one), as the browser does.
 */

const TABBABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

const isVisible = (el) => el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== "hidden";

/** Can Tab land on it? */
const isTabbable = (el) => {
  if (el.disabled) return false;
  const tabindex = el.getAttribute("tabindex");
  if (tabindex !== null && Number(tabindex) < 0) return false;
  if (el.tagName === "INPUT" && el.type === "hidden") return false;
  if (el.closest('[hidden], [inert], [aria-hidden="true"], [role="menu"]')) return false;
  return isVisible(el);
};

/** The fields Tab visits inside `root`, in page order (one stop for a radio group: its checked button, else the first) */
export const tabbablesIn = (root) => {
  const all = [...root.querySelectorAll(TABBABLE)].filter(isTabbable);
  const groups = new Map();
  for (const el of all) {
    if (el.tagName === "INPUT" && el.type === "radio" && el.name) {
      const group = groups.get(el.name) ?? [];
      group.push(el);
      groups.set(el.name, group);
    }
  }
  return all.filter((el) => {
    if (!(el.tagName === "INPUT" && el.type === "radio" && el.name)) return true;
    const group = groups.get(el.name);
    const stop = group.find((r) => r.checked) ?? group[0];
    return el === stop;
  });
};

/**
 * Focus the field after (or, `backwards`, before) `from`. Returns true when focus moved to another field; false when
 * there is none (the last field of the page or dialog): `from` itself is then focused, so focus is never lost.
 */
export const focusNeighbour = (from, backwards = false) => {
  if (!from) return false;
  const root = from.closest('[role="dialog"], [role="alertdialog"]') || document.body;
  const stops = tabbablesIn(root);
  const at = stops.indexOf(from);
  const next = at === -1 ? null : stops[at + (backwards ? -1 : 1)];
  if (next) {
    next.focus();
    return true;
  }
  from.focus();
  return false;
};
