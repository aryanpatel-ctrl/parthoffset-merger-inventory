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
const TOAST_COLORS = {
  success: "#1BC5BD", // Teal green
  error: "#3F4254",   // Dark gray
  warning: "#FFA800", // Orange
  info: "#8950FC",    // Purple
};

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
    duration = 3000,
    isClosable = true,
    position = "top-right",
  }) => {
    const bgColor = TOAST_COLORS[status] || TOAST_COLORS.info;

    toast({
      position,
      duration,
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
