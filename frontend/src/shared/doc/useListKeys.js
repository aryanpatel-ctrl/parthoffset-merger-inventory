import { useEffect, useRef } from "react";

/** Typing in a box, or a dialog / menu open: the list's keys are left to it */
const busyTarget = (el) => {
  if (!el || el === document.body) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
  return !!el.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']");
};
const dialogOpen = () => !!document.querySelector("[role='dialog'][aria-modal='true'], [role='alertdialog']");

/**
 * Keyboard on a list (ERP deep dive 2026-12-22 §10.3 rule 7; owner 2026-12-22: Tally's speed): ↓ / ↑ move a highlighted
 * row, Enter opens it (its View, as the Actions menu would, else its first link, else the row itself), Ctrl/⌘+B makes a new one (ERPNext's key for
 * New). Read from the table on the page, so every list on ListingLayout has it without its own code. The row keeps
 * aria-selected and data-active while highlighted
 */
export default function useListKeys(containerRef, { onCreate } = {}) {
  const active = useRef(-1);
  const create = useRef(onCreate);
  create.current = onCreate;

  useEffect(() => {
    const rowsOf = () => [...(containerRef.current?.querySelectorAll("tbody tr") ?? [])].filter((r) => r.querySelectorAll("td").length > 1);
    const mark = (rows, i) => {
      rows.forEach((r, k) => {
        if (k === i) { r.setAttribute("data-active", "true"); r.setAttribute("aria-selected", "true"); r.style.outline = "2px solid var(--chakra-colors-blue-400)"; r.style.outlineOffset = "-2px"; }
        else if (r.hasAttribute("data-active")) { r.removeAttribute("data-active"); r.removeAttribute("aria-selected"); r.style.outline = ""; r.style.outlineOffset = ""; }
      });
      rows[i]?.scrollIntoView({ block: "nearest" });
    };
    const open = (row) => {
      // The table's own View first (TableComponent answers "list-open"), else a link, a View button, the row
      if (!row.dispatchEvent(new CustomEvent("list-open", { bubbles: true, cancelable: true }))) return;
      const target = row.querySelector("a[href]") ?? [...row.querySelectorAll("button")].find((b) => /^view\b/i.test((b.getAttribute("aria-label") || b.textContent || "").trim()));
      (target ?? row).click();
    };
    const onKey = (e) => {
      if (busyTarget(e.target) || dialogOpen()) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        if (!create.current) return;
        e.preventDefault();
        create.current();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
      const rows = rowsOf();
      if (!rows.length) return;
      if (e.key === "Enter") {
        if (active.current < 0 || !rows[active.current]) return;
        e.preventDefault();
        open(rows[active.current]);
        return;
      }
      e.preventDefault();
      const next = e.key === "ArrowDown" ? Math.min(rows.length - 1, active.current + 1) : Math.max(0, active.current - 1);
      active.current = next;
      mark(rows, next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [containerRef]);
}
