/**
 * Hooks Barrel Export
 * Central export for all custom hooks
 *
 * Usage: import { useAuth, useApi, usePagination, usePermission, useDebounce } from '@hooks';
 */

// Authentication hook
export { useAuth } from './useAuth';

// API hook with state management
export { useApi, useAsyncOperation } from './useApi';

// Pagination hook
export { usePagination } from './usePagination';

// Permission checking hook
export { usePermission } from './usePermission';

// Debounce hooks
export { useDebounce, useDebouncedCallback } from './useDebounce';

// Custom Toast hook
export { useCustomToast } from './useCustomToast';

// Form State hook (Phase 2)
export { useFormState } from './useFormState.jsx';

// Array Field hook (Phase 3)
export { useArrayField } from './useArrayField.jsx';

// Dropdown Data hooks (Phase 4)
export {
  useDropdownData,
  useMultipleDropdowns,
  useCommonDropdowns,
  clearDropdownCache,
  clearCacheEntry,
  clearCacheByEndpoint,
  DROPDOWN_CONFIGS,
} from './useDropdownData.jsx';

// Form Data Loading hook (Phase 5)
export { useFormData, useSimpleFormData } from './useFormData.jsx';

// Form Submit hook (Phase 6)
export { useFormSubmit } from './useFormSubmit.jsx';

// Form Validation hook (Phase 7)
export { useFormValidation } from './useFormValidation.jsx';

// GST Verification hook (Phase 8 - Component Optimization)
export { useGSTVerification } from './useGSTVerification.jsx';

// Location Cascade hook (Phase 8 - Component Optimization)
export { useLocationCascade, useMultiLocationCascade } from './useLocationCascade.jsx';

// Pincode Lookup hook (Data.gov.in / Indian Postal API)
export { usePincodeLookup } from './usePincodeLookup';

// Re-export existing context hooks for convenience
export { useUser } from '@admin/context/UserContext';
export { useApiCall } from '@admin/context/ApiCallContext';
export { useLoader } from '@admin/context/LaderContext';
export { useTheme } from '@admin/context/ThemeContext';
