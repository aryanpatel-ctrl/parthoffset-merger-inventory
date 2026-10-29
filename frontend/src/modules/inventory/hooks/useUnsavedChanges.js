import { useMemo } from "react";
import { hasUnsavedChanges } from "../utils/unsavedChanges.js";

/**
 * true when the form differs from the snapshot it was loaded with (JSON of the relevant fields).
 *
 *   const [snapshot, setSnapshot] = useState(null);
 *   useFormDocQuery({ ..., setFormData, setInitialData: setSnapshot });   // the snapshot follows every (re)load
 *   const isDirty = useUnsavedChanges(formData, snapshot, pickEditable);
 *
 * @param {*} current - form state now
 * @param {*} snapshot - form state as loaded (null: nothing loaded -> false)
 * @param {Function} [pick] - (form) => the fields that count; keep it stable (module scope or useCallback)
 */
export default function useUnsavedChanges(current, snapshot, pick) {
  return useMemo(() => hasUnsavedChanges(current, snapshot, pick), [current, snapshot, pick]);
}
