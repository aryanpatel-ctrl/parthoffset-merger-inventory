import { useCallback } from "react";
import { useApiCall } from "../Admin/context/ApiCallContext";
import urlCreator from "../styles/urlCreator";

/**
 * Ask the server whether a value is already used (the same check a box makes when it is left, see CustomInput's
 * collection / validationField props), so a form can refuse it on Save before anything is sent.
 *
 * const isTaken = useDuplicateCheck();
 * if (await isTaken("department", "name", name, id)) setErrors({ name: "This department already exists." });
 *
 * Resolves false when the server cannot be asked (the server still refuses a real duplicate on save).
 */
export const useDuplicateCheck = () => {
  const { callApi } = useApiCall();
  return useCallback(async (collection, field, value, objectId) => {
    const text = String(value ?? "").trim();
    if (!text) return false;
    const res = await callApi({
      url: urlCreator(["custom-api", "existingField"]),
      method: "POST",
      body: JSON.stringify({ collection, field, value: text, objectId }),
      showSuccessToast: false,
      showErrorToast: false,
      needsLoader: false,
    });
    return Boolean(res?.status && res.data?.status === false);
  }, [callApi]);
};

export default useDuplicateCheck;
