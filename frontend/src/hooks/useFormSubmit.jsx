import { useCallback, useEffect, useRef } from "react";
import { clearDropdownCache, invalidateDropdown } from "./useDropdownData";

// Error keys that are not a form field: list-level / form-level problems no field shows inline
const NON_FIELD_ERROR_KEYS = ["_form", "_toast", "_error", "nonFieldError", "general", "items"];

/** The first form-level (non-field) message of an errors object, or ""; `shown`: keys the form shows itself */
const nonFieldErrorMessage = (errorsObj, shown = []) => {
  if (!errorsObj || typeof errorsObj !== "object") return "";
  const key = NON_FIELD_ERROR_KEYS.find((k) => !shown.includes(k) && typeof errorsObj[k] === "string" && errorsObj[k]);
  return key ? errorsObj[key] : "";
};

/**
 * Extract and format backend validation errors
 * @param {Object} response - Backend response with errorFields or errors
 * @returns {{ fieldErrors: Object, displayMessage: string }}
 */
const extractBackendErrors = (response) => {
  const fieldErrors = {};
  let displayMessage = "";

  // Duplicate key (Mongo E11000 / keyValue): "<Field> already exists." on that field (TEAM)
  const formatFieldLabel = (field) =>
    String(field || "")
      .replace(/([A-Z])/g, " $1")
      .replace(/[_-]+/g, " ")
      .trim()
      .replace(/^./, (s) => s.toUpperCase());

  const buildDuplicateMessage = (field) => {
    const normalizedField = String(field || "");
    if (!normalizedField) return "This value already exists.";

    if (normalizedField === "permissionValue" || normalizedField === "permissionName") {
      return "Permission already exists.";
    }

    if (normalizedField === "roleName") {
      return "Role name already exists.";
    }

    return `${formatFieldLabel(normalizedField)} already exists.`;
  };

  const extractDuplicateField = (message) => {
    if (typeof message !== "string") return "";

    const match = message.match(/dup key:\s*\{\s*([^:]+):/i);
    return match?.[1]?.replace(/['"]/g, "").trim() || "";
  };

  const duplicateField =
    response?.keyValue && typeof response.keyValue === "object"
      ? Object.keys(response.keyValue)[0]
      : extractDuplicateField(response?.message || response?.error || "");

  if (duplicateField || response?.code === 11000 || /duplicate key/i.test(response?.message || "")) {
    const friendlyField =
      duplicateField === "permissionValue" ? "permissionName" : duplicateField;
    const duplicateMessage = buildDuplicateMessage(duplicateField || friendlyField);

    if (friendlyField) {
      fieldErrors[friendlyField] = duplicateMessage;
    }
    displayMessage = duplicateMessage;
  }

  // Some endpoints send per-field problems as `details` ([{field|path, message}] or {field: message})
  const details = response?.details;
  if (Array.isArray(details)) {
    details.forEach((d) => {
      const field = d?.field || (Array.isArray(d?.path) ? d.path.join(".") : d?.path);
      if (field && d?.message) fieldErrors[String(field).replace(/['"]/g, "")] = String(d.message).replace(/['"]/g, "");
    });
  } else if (details && typeof details === "object") {
    Object.entries(details).forEach(([field, msg]) => {
      if (typeof msg === "string") fieldErrors[field] = msg.replace(/['"]/g, "");
    });
  }

  // Handle errorFields array: [{field: "frontPages", message: "..."}, ...]
  if (Array.isArray(response?.errorFields)) {
    response.errorFields.forEach((err) => {
      if (err.field && err.message) {
        // Clean up field name (remove quotes) and use as key
        const fieldName = err.field.replace(/['"]/g, "");
        fieldErrors[fieldName] = err.message.replace(/['"]/g, "");
      }
    });
    // Use first error as display message
    if (response.errorFields.length > 0) {
      const firstErr = response.errorFields[0];
      const fieldLabel = firstErr.field?.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());
      displayMessage = firstErr.message?.replace(/['"]/g, "") || `${fieldLabel} is invalid`;
    }
  }

  // Handle errors array: ["error1", "error2", ...] (or [{message}])
  if (!displayMessage && Array.isArray(response?.errors) && response.errors.length > 0) {
    const first = response.errors[0];
    const text = typeof first === "string" ? first : first?.message;
    displayMessage = text ? String(text).replace(/['"]/g, "") : "Validation failed";
  }

  // A single "... already exists" message naming a code or name: shown on that field (TEAM). Other "already
  // exists" messages (e.g. "A draft MR already exists for this job card") stay a message (toast)
  if (
    Object.keys(fieldErrors).length === 0 &&
    typeof response?.message === "string" &&
    /already exist/i.test(response.message) &&
    /\b(code|name)\b/i.test(response.message)
  ) {
    const isCode = /code/i.test(response.message);
    const fieldName = isCode ? "code" : "name";
    fieldErrors[fieldName] = response.message;
    displayMessage = response.message;
  }

  if (!displayMessage && Object.keys(fieldErrors).length > 0) {
    displayMessage = Object.values(fieldErrors)[0];
  }

  return { fieldErrors, displayMessage };
};

/**
 * Hook for handling form submission with validation
 * Centralizes create/update logic across all forms
 *
 * @param {Object} options
 * @param {Function} options.createFn - Create API function (data) => Promise
 * @param {Function} options.updateFn - Update API function (id, data) => Promise
 * @param {Function} options.submitFn - Submit for approval function (id) => Promise (for 2-step submission)
 * @param {Function} options.validate - Validation function (formData) => errors object
 * @param {Function} options.transformData - Transform form data before submit (formData, mode) => payload
 * @param {String} options.id - Document ID (for update mode)
 * @param {Function} options.setSubmitting - Submitting state setter
 * @param {Function} options.setErrors - Errors state setter
 * @param {Function} options.onSuccess - Success callback (response, message, mode) => void
 * @param {Function} options.onError - Error callback (message) => void
 * @param {String} options.successMessage - Custom success message (optional)
 * @param {String} options.errorMessage - Custom error message (optional)
 * @param {Function} options.onCreated - Called with the new id when a 2-step submit created the record
 *   but the follow-up submit call failed (e.g. navigate to the edit URL). The hook itself also
 *   switches to update mode for that id, so a retry never creates a duplicate.
 * @param {String|String[]} options.invalidates - master list endpoint(s) (e.g. "/supplier") whose cached
 *   dropdowns are dropped after a successful save, so other forms show the new / changed record
 *
 * @returns {Object} { submit, submitDraft, submitForApproval, isUpdate }
 *
 * @example
 * // Basic usage
 * const { submit, submitDraft } = useFormSubmit({
 *   createFn: purchaseOrderService.create,
 *   updateFn: purchaseOrderService.update,
 *   id,
 *   setSubmitting: setSaving,
 *   setErrors,
 *   validate: (data) => {
 *     const errors = {};
 *     if (!data.vendor) errors.vendor = "Vendor is required";
 *     return errors;
 *   },
 *   transformData: (data, mode) => ({
 *     ...data,
 *     status: mode === "draft" ? "draft" : "pending",
 *   }),
 *   onSuccess: (res, msg) => {
 *     showSuccess("Success", msg);
 *     navigate("/admin/inventory/purchase-order");
 *   },
 *   onError: (msg) => showError("Error", msg),
 * });
 *
 * @example
 * // 2-step submission (save then submit for approval)
 * const { submitDraft, submitForApproval } = useFormSubmit({
 *   createFn: materialRequisitionService.create,
 *   updateFn: materialRequisitionService.update,
 *   submitFn: materialRequisitionService.submit, // Called after save when mode="submit"
 *   id,
 *   // ...
 * });
 */
export const useFormSubmit = (options) => {
  const {
    createFn,
    updateFn,
    submitFn, // For 2-step submission (save then submit for approval)
    validate,
    transformData,
    id,
    setSubmitting,
    setErrors,
    onSuccess,
    onError,
    successMessage,
    errorMessage = "Failed to save",
    onCreated,
    invalidates,
    // Form-level keys the form shows on the page itself (an "items" alert above its lines): no toast for them as well
    inline = [],
  } = options;

  // Saved: cached dropdown lists of this master are out of date
  const invalidatesKey = [].concat(invalidates || []).join("|");
  // The form-level keys the form shows itself, as one value (a new array each render keeps the same key)
  const inlineKey = [].concat(inline || []).join("|");
  const invalidateSaved = useCallback(() => {
    invalidatesKey.split("|").filter(Boolean).forEach((endpoint) => invalidateDropdown(endpoint));
  }, [invalidatesKey]);

  // Guards against double submit (double click / Enter + click) while a request is in flight
  const inFlightRef = useRef(false);
  // Set when create succeeded but the follow-up submit failed: later attempts update this record
  const createdIdRef = useRef(null);
  useEffect(() => {
    createdIdRef.current = null;
  }, [id]);

  // Determine if this is an update operation
  const isUpdate = !!id;

  /**
   * Field errors the form shows inline under its fields get no toast as well (TEAM: no duplicate message).
   * A toast is still shown when the form cannot show them: no setErrors, or a nested / list path
   * ("items.0.quantity") that no field displays.
   */
  const shownInline = useCallback(
    (fieldErrors) =>
      typeof setErrors === "function" &&
      Object.keys(fieldErrors || {}).length > 0 &&
      Object.keys(fieldErrors).every((key) => !/[.[]/.test(key) && !NON_FIELD_ERROR_KEYS.includes(key)),
    [setErrors]
  );

  /**
   * Main submit function
   * @param {Object} formData - Form data to submit
   * @param {String} mode - Submit mode: "submit", "draft", "approve", etc.
   * @returns {Promise<Object>} - { success: boolean, data?: any, errors?: object, message?: string }
   */
  const submit = useCallback(async (formData, mode = "submit") => {
    if (inFlightRef.current) {
      return { success: false, message: "Already saving", inProgress: true };
    }

    // Clear previous errors
    setErrors?.({});

    // Run validation if provided
    if (validate) {
      const validationErrors = validate(formData, mode);
      if (validationErrors && Object.keys(validationErrors).length > 0) {
        // Always keep inline field errors; field-level validation gets no toast (TEAM, user request).
        // A form-level problem (items / general ...) that no field shows still gets one.
        setErrors?.(validationErrors);
        const formLevel = nonFieldErrorMessage(validationErrors, inlineKey.split("|"));
        if (formLevel) onError?.(formLevel);
        return { success: false, errors: validationErrors };
      }
    }

    // Set submitting state
    inFlightRef.current = true;
    setSubmitting?.(true);

    // The record this attempt saves: the form's id, or the one created by an earlier attempt
    const targetId = id || createdIdRef.current;
    const updating = !!targetId;

    try {
      // Transform data if transformer provided
      const payload = transformData ? transformData(formData, mode) : formData;

      // Call appropriate API based on create/update
      const response = updating
        ? await updateFn?.(targetId, payload)
        : await createFn?.(payload);

      // Handle save response
      if (response?.status === true || response?.status === 200 || response?.data) {
        // Cached dropdown lists: the masters this form names (invalidates), else all of them (TEAM)
        if (invalidatesKey) invalidateSaved();
        else clearDropdownCache();
        // For 2-step submission: if mode is "submit" and submitFn is provided, call it
        if (mode === "submit" && submitFn) {
          const savedId = response.data?.data?._id || response.data?._id || targetId;
          let submitResponse;
          try {
            submitResponse = await submitFn(savedId);
          } catch (submitError) {
            // Saved, but not submitted: stay on the saved record so a retry doesn't create a duplicate
            if (!updating && savedId) {
              createdIdRef.current = savedId;
              onCreated?.(savedId);
            }
            throw submitError;
          }

          if (submitResponse?.status === true || submitResponse?.status === 200 || submitResponse?.data) {
            const message = successMessage || "Submitted for approval successfully";
            onSuccess?.(submitResponse, message, mode);
            return { success: true, data: submitResponse.data || submitResponse };
          } else {
            if (!updating && savedId) {
              createdIdRef.current = savedId;
              onCreated?.(savedId);
            }
            const message = submitResponse?.message || "Failed to submit for approval";
            onError?.(message);
            return { success: false, message };
          }
        }

        // Standard success (draft or no submitFn)
        const message = successMessage ||
          (mode === "draft" ? "Saved as draft" : (updating ? "Updated successfully" : "Created successfully"));
        onSuccess?.(response, message, mode);
        return { success: true, data: response.data || response };
      } else {
        // API returned but with error status
        // Handle backend validation errors
        const backendErrors = extractBackendErrors(response);
        const hasFieldErrors =
          backendErrors.fieldErrors && Object.keys(backendErrors.fieldErrors).length > 0;
        if (hasFieldErrors) {
          setErrors?.(backendErrors.fieldErrors);
        }
        const message = backendErrors.displayMessage || response?.message || errorMessage;
        // Inline-only when the form shows these field errors (no duplicate toast)
        if (!hasFieldErrors || !shownInline(backendErrors.fieldErrors)) onError?.(message);
        return { success: false, message, errors: backendErrors.fieldErrors };
      }
    } catch (error) {
      // Handle exception. The API client (api/client.js) puts the response body on error.data;
      // error.response.data is kept for axios-style errors.
      const errorData = error?.data || error?.response?.data || error;
      const backendErrors = extractBackendErrors(typeof errorData === "object" ? errorData : {});
      const hasFieldErrors =
        backendErrors.fieldErrors && Object.keys(backendErrors.fieldErrors).length > 0;
      if (hasFieldErrors) {
        setErrors?.(backendErrors.fieldErrors);
      }
      const message =
        backendErrors.displayMessage ||
        (typeof errorData === "object" ? errorData?.message : null) ||
        error?.message ||
        errorMessage;
      // Inline-only when the form shows these field errors (no duplicate toast)
      if (!hasFieldErrors || !shownInline(backendErrors.fieldErrors)) onError?.(message);
      return { success: false, error, message, errors: backendErrors.fieldErrors };
    } finally {
      inFlightRef.current = false;
      setSubmitting?.(false);
    }
  }, [id, createFn, updateFn, submitFn, validate, transformData, setSubmitting, setErrors, onSuccess, onError, onCreated, successMessage, errorMessage, invalidateSaved, invalidatesKey, shownInline, inlineKey]);

  /**
   * Submit as draft
   */
  const submitDraft = useCallback((formData) => {
    return submit(formData, "draft");
  }, [submit]);

  /**
   * Submit for approval/review
   */
  const submitForApproval = useCallback((formData) => {
    return submit(formData, "submit");
  }, [submit]);

  /**
   * Submit with custom mode
   */
  const submitWithMode = useCallback((formData, customMode) => {
    return submit(formData, customMode);
  }, [submit]);

  return {
    submit,
    submitDraft,
    submitForApproval,
    submitWithMode,
    isUpdate,
  };
};

export default useFormSubmit;
