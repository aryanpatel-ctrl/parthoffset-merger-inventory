/**
 * Form kit (owner 2026-11-10): every flow form ends in the same Save bar.
 *
 *   FormBar          sticky Cancel / Save at the bottom right; unsaved-changes guard; mod+S; the problems listed and
 *                    the first one focused after a refused Save
 *   firstError.js    errorMessages(errors), focusFirstError(root)                                        pure-ish
 *   ../doc/useLeaveGuard  the guard and the save key, shared with DocPage
 */
export { default as FormBar } from "./FormBar";
export * from "./firstError";
export { useLeaveGuard, useSaveKey } from "../doc/useLeaveGuard";
