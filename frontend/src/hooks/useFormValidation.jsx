import { useState, useCallback, useMemo } from "react";

/**
 * useFormValidation - Centralized form validation hook
 *
 * Eliminates duplicate validation code across forms by providing
 * a declarative validation rules system.
 *
 * @param {Object} options
 * @param {Object} options.rules - Validation rules object { fieldName: [rule1, rule2, ...] }
 * @param {Object} options.data - Form data object
 * @param {boolean} options.validateOnChange - Validate field on change (default: false)
 *
 * @returns {Object} {
 *   errors,           // Current errors object
 *   setErrors,        // Manual error setter
 *   validate,         // Validate all fields, returns errors object
 *   validateField,    // Validate single field, returns error message or null
 *   validateFields,   // Validate multiple fields, returns errors object
 *   clearErrors,      // Clear all errors
 *   clearError,       // Clear single field error
 *   hasError,         // Check if field has error
 *   hasErrors,        // Check if any errors exist
 *   getError,         // Get error message for field
 * }
 *
 * @example
 * // Basic usage
 * import { required, maxLength, email } from '../utils/validationRules';
 *
 * const { errors, validate, clearError } = useFormValidation({
 *   rules: {
 *     name: [required(), maxLength(50)],
 *     email: [required(), email()],
 *     phone: [required(), phone()],
 *   },
 *   data: formData,
 * });
 *
 * const handleSubmit = () => {
 *   const validationErrors = validate();
 *   if (Object.keys(validationErrors).length === 0) {
 *     // Submit form
 *   }
 * };
 *
 * @example
 * // With useFormSubmit integration
 * const { validate } = useFormValidation({ rules, data: formData });
 *
 * const { submit } = useFormSubmit({
 *   createFn: someService.create,
 *   updateFn: someService.update,
 *   id,
 *   validate: () => validate(), // Returns errors object
 *   // ...
 * });
 *
 * @example
 * // Conditional validation
 * import { required, when } from '../utils/validationRules';
 *
 * const { validate } = useFormValidation({
 *   rules: {
 *     companyName: [required()],
 *     gstNumber: [
 *       when(
 *         (data) => data.hasGst === true,
 *         required("GST number is required when GST is enabled")
 *       ),
 *       gst(),
 *     ],
 *   },
 *   data: formData,
 * });
 */
export const useFormValidation = ({ rules = {}, data = {} }) => {
  const [errors, setErrors] = useState({});

  /**
   * Validate a single field
   * @param {string} fieldName - Field name to validate
   * @param {*} value - Optional value (uses data[fieldName] if not provided)
   * @returns {string|null} - Error message or null if valid
   */
  const validateField = useCallback((fieldName, value) => {
    const fieldRules = rules[fieldName];
    if (!fieldRules || !Array.isArray(fieldRules)) return null;

    const valueToValidate = value !== undefined ? value : data[fieldName];

    for (const rule of fieldRules) {
      if (typeof rule !== "function") continue;

      // Pass both value and full form data (for conditional validation)
      const error = rule(valueToValidate, data);
      if (error) return error;
    }

    return null;
  }, [rules, data]);

  /**
   * Validate multiple specific fields
   * @param {string[]} fieldNames - Array of field names to validate
   * @returns {Object} - Errors object
   */
  const validateFields = useCallback((fieldNames) => {
    const newErrors = {};

    for (const fieldName of fieldNames) {
      const error = validateField(fieldName);
      if (error) {
        newErrors[fieldName] = error;
      }
    }

    setErrors(prev => ({ ...prev, ...newErrors }));
    return newErrors;
  }, [validateField]);

  /**
   * Validate all fields defined in rules
   * @returns {Object} - Errors object (also sets state)
   */
  const validate = useCallback(() => {
    const newErrors = {};

    Object.keys(rules).forEach(fieldName => {
      const error = validateField(fieldName);
      if (error) {
        newErrors[fieldName] = error;
      }
    });

    setErrors(newErrors);
    return newErrors; // Return for useFormSubmit compatibility
  }, [rules, validateField]);

  /**
   * Validate single field and update errors state
   * @param {string} fieldName - Field name to validate
   * @returns {boolean} - True if valid, false if error
   */
  const validateSingle = useCallback((fieldName) => {
    const error = validateField(fieldName);

    setErrors(prev => {
      if (error) {
        return { ...prev, [fieldName]: error };
      } else {
        const newErrors = { ...prev };
        delete newErrors[fieldName];
        return newErrors;
      }
    });

    return !error;
  }, [validateField]);

  /**
   * Clear all errors
   */
  const clearErrors = useCallback(() => {
    setErrors({});
  }, []);

  /**
   * Clear error for specific field
   * @param {string} fieldName - Field name to clear
   */
  const clearError = useCallback((fieldName) => {
    setErrors(prev => {
      if (!prev[fieldName]) return prev;
      const newErrors = { ...prev };
      delete newErrors[fieldName];
      return newErrors;
    });
  }, []);

  /**
   * Check if field has error
   * @param {string} fieldName - Field name to check
   * @returns {boolean}
   */
  const hasError = useCallback((fieldName) => {
    return !!errors[fieldName];
  }, [errors]);

  /**
   * Check if any errors exist
   * @returns {boolean}
   */
  const hasErrors = useMemo(() => {
    return Object.keys(errors).length > 0;
  }, [errors]);

  /**
   * Get error message for field
   * @param {string} fieldName - Field name
   * @returns {string|undefined}
   */
  const getError = useCallback((fieldName) => {
    return errors[fieldName];
  }, [errors]);

  /**
   * Get first error message (useful for toast)
   * @returns {string|undefined}
   */
  const getFirstError = useCallback(() => {
    const errorKeys = Object.keys(errors);
    return errorKeys.length > 0 ? errors[errorKeys[0]] : undefined;
  }, [errors]);

  return {
    errors,
    setErrors,
    validate,
    validateField,
    validateFields,
    validateSingle,
    clearErrors,
    clearError,
    hasError,
    hasErrors,
    getError,
    getFirstError,
  };
};

export default useFormValidation;
