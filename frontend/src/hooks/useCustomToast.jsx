/**
 * Custom Toast Hook
 * Provides consistent toast styling across the entire application
 * Matches the styling used in ApiCallContext for uniformity
 */

import {
  Alert,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Box,
  useToast,
} from "@chakra-ui/react";

// Toast color configurations matching ApiCallContext
// The theme's status colours (owner 2026-11-09): green done, red refused, amber warning, blue information
const TOAST_COLORS = {
  success: "#16794c",
  error: "#b52a2a",
  warning: "#ab6e05",
  info: "#0070cc",
};
// An error stays long enough to be read, and can be closed (Fiori: a refusal is never a passing note)
const DURATIONS = { error: 10000, warning: 8000 };

/**
 * Custom toast hook that provides consistent styling
 * @returns {Object} Toast utility functions
 */
export const useCustomToast = () => {
  const toast = useToast();

  /**
   * Show a styled toast notification
   * @param {Object} options - Toast options
   * @param {string} options.title - Toast title
   * @param {string} options.description - Toast description
   * @param {string} options.status - Toast status: 'success' | 'error' | 'warning' | 'info'
   * @param {number} options.duration - Duration in ms (default: 3000)
   * @param {boolean} options.isClosable - Can close toast (default: true)
   * @param {string} options.position - Toast position (default: 'top-right')
   */
  const showToast = ({
    title,
    description,
    status = "success",
    duration,
    isClosable = true,
    // Bottom centre (Fiori), clear of the page's header actions
    position = "bottom",
  }) => {
    const bgColor = TOAST_COLORS[status] || TOAST_COLORS.info;

    toast({
      position,
      duration: duration === undefined ? (status in DURATIONS ? DURATIONS[status] : 4000) : duration,
      isClosable,
      render: () => (
        <Alert
          status={status}
          bg={bgColor}
          borderRadius="md"
          color="white"
          variant="solid"
          padding={2}
          paddingLeft={3}
          boxShadow="lg"
        >
          <AlertIcon color="white" />
          <Box>
            <AlertTitle fontSize="sm" fontWeight="600">{title}</AlertTitle>
            {description && (
              <AlertDescription fontSize="xs">{description}</AlertDescription>
            )}
          </Box>
        </Alert>
      ),
    });
  };

  // Convenience methods
  const showSuccess = (title, description) => {
    showToast({ title, description, status: "success" });
  };

  const showError = (title, description) => {
    showToast({ title, description, status: "error" });
  };

  const showWarning = (title, description) => {
    showToast({ title, description, status: "warning" });
  };

  const showInfo = (title, description) => {
    showToast({ title, description, status: "info" });
  };

  return {
    showToast,
    showSuccess,
    showError,
    showWarning,
    showInfo,
    // Also expose the raw toast for compatibility
    toast,
  };
};

export default useCustomToast;
