/**
 * useFormState Hook
 * Centralized form state management for create/edit/view forms
 *
 * This hook provides:
 * - Route parameter extraction (id)
 * - Mode detection (create/edit/view)
 * - Loading and submitting states
 * - Error state management
 * - Toast notifications (via useCustomToast)
 * - Navigation helpers
 *
 * Usage:
 * const {
 *   id, navigate, location, searchParams,
 *   isViewMode, isEditMode, isCreateMode,
 *   loading, setLoading, submitting, setSubmitting,
 *   errors, setErrors, setError, clearError,
 *   showSuccess, showError, showWarning, showInfo, showToast
 * } = useFormState({ propId, isReadOnly });
 */

import { useState, useMemo } from "react";
import { useParams, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useCustomToast } from "./useCustomToast";

/**
 * Centralized form state management hook
 * @param {Object} options - Configuration options
 * @param {String} options.propId - ID passed as prop (for modal usage)
 * @param {Boolean} options.isReadOnly - Force read-only/view mode
 * @param {Object} options.initialErrors - Initial error state (default: {})
 * @returns {Object} Form state and utilities
 */
export const useFormState = (options = {}) => {
  const {
    propId,
    isReadOnly = false,
    initialErrors = {},
  } = options;

  // ============================================
  // Router hooks
  // ============================================
  const { id: routeId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // ============================================
  // Toast hook
  // ============================================
  const toast = useCustomToast();

  // ============================================
  // Derive ID from prop or route
  // ============================================
  const id = propId || routeId;

  // ============================================
  // Mode detection
  // Handles both URL-based detection and prop-based override
  // ============================================
  const modes = useMemo(() => {
    const pathIncludesView = location.pathname.includes("/view/");
    const pathIncludesEdit = location.pathname.includes("/edit/");

    return {
      // View mode: explicitly read-only OR URL contains /view/
      isViewMode: isReadOnly || pathIncludesView,

      // Edit mode: has ID, not read-only, URL contains /edit/ (or has ID but not view)
      // More flexible: works with both /edit/:id and /:id patterns
      isEditMode: !isReadOnly && !!id && (pathIncludesEdit || (!pathIncludesView && !!id)),

      // Create mode: no ID present
      isCreateMode: !id,
    };
  }, [id, isReadOnly, location.pathname]);

  // Recalculate isEditMode to handle the GRN pattern (where edit = has id but not view)
  const isViewMode = modes.isViewMode;
  const isEditMode = !isReadOnly && !!id && !isViewMode;
  const isCreateMode = !id;

  // ============================================
  // Loading states
  // ============================================
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Alias for backward compatibility (some forms use 'saving')
  const saving = submitting;
  const setSaving = setSubmitting;

  // ============================================
  // Error state management
  // ============================================
  const [errors, setErrors] = useState(initialErrors);

  /**
   * Set error for a specific field
   * @param {String} field - Field name
   * @param {String} message - Error message
   */
  const setError = (field, message) => {
    setErrors(prev => ({ ...prev, [field]: message }));
  };

  /**
   * Clear error for a specific field
   * @param {String} field - Field name
   */
  const clearError = (field) => {
    setErrors(prev => {
      const newErrors = { ...prev };
      delete newErrors[field];
      return newErrors;
    });
  };

  /**
   * Clear all errors
   */
  const clearAllErrors = () => setErrors({});

  /**
   * Check if there are any errors
   */
  const hasErrors = Object.keys(errors).length > 0;

  /**
   * Validate fields and set errors
   * @param {Object} validations - Object of { fieldName: errorMessage } for fields that failed
   * @returns {Boolean} True if no errors (valid)
   */
  const validateAndSetErrors = (validations) => {
    const newErrors = {};
    Object.entries(validations).forEach(([field, message]) => {
      if (message) {
        newErrors[field] = message;
      }
    });
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // ============================================
  // Return all utilities
  // ============================================
  return {
    // IDs and routing
    id,
    navigate,
    location,
    searchParams,

    // Modes
    isViewMode,
    isEditMode,
    isCreateMode,

    // Loading states
    loading,
    setLoading,
    submitting,
    setSubmitting,
    // Aliases for backward compatibility
    saving,
    setSaving,

    // Errors
    errors,
    setErrors,
    setError,
    clearError,
    clearAllErrors,
    hasErrors,
    validateAndSetErrors,

    // Toast (pass through all functions)
    toast,
    showToast: toast.showToast,
    showSuccess: toast.showSuccess,
    showError: toast.showError,
    showWarning: toast.showWarning,
    showInfo: toast.showInfo,
  };
};

export default useFormState;
