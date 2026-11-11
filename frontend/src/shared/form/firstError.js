/**
 * A form's problems, for its Save bar (owner 2026-11-10: on Save, the first error is focused and every error listed).
 *
 *   errorMessages(errors)    every message of an errors object, nested ones too ({ batches: [{ qty: "…" }] }), once each
 *   focusFirstError(root)    the first field shown in error, in page order: scrolled to and focused. A field is in error
 *                            when it is aria-invalid (Chakra's FormControl isInvalid) or sits beside an error message.
 *                            Returns false when no field shows one (the bar's list is then the only place it is said)
 */
export function errorMessages(errors) {
  const out = [];
  const walk = (v) => {
    if (!v) return;
    if (typeof v === "string") {
      const t = v.trim();
      if (t && !out.includes(t)) out.push(t);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(errors);
  return out;
}

const FOCUSABLE = "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])";
const MARKED = "[aria-invalid='true'], .chakra-form__error-message, [data-field-error]";

export function focusFirstError(root = document) {
  const marked = root.querySelector(MARKED);
  if (!marked) return false;
  // A message: the field of its FormControl (role=group), else the nearest field before it
  const holder = marked.matches("[aria-invalid='true']") ? null : (marked.closest("[role=group]") || marked.parentElement);
  const field = holder ? holder.querySelector(FOCUSABLE) : marked;
  const target = field || marked;
  target.scrollIntoView?.({ block: "center", behavior: "smooth" });
  if (field) field.focus?.({ preventScroll: true });
  return true;
}
