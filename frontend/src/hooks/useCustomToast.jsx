/**
 * The one toast of the app (frontend/docs/ui-standard.md; Frappe: frappe.show_alert with its indicator colour):
 * bottom centre; success and information 4 s, a warning 8 s, an error 10 s; every toast can be closed.
 *
 *   showSuccess("GRN-2026-0004 saved")
 *   showError("GRN not saved", "<the server's reason>")
 *
 * The title is what happened; the description is only the reason or the next step. A title that says nothing
 * ("Success", "Error", "Failed", "Validation Error") gives way to its description, so "Error" / "<reason>" shows the
 * reason as the alert, as Frappe does.
 */
import { useMemo } from "react";
import { Alert, AlertDescription, AlertIcon, AlertTitle, Box, CloseButton, useToast } from "@chakra-ui/react";

// The theme's status colours (owner 2026-11-09): green done, red refused, amber warning, blue information
const TOAST_COLORS = {
  success: "#16794c",
  error: "#b52a2a",
  warning: "#ab6e05",
  info: "#0070cc",
};

// An error stays long enough to be read, and can be closed (Fiori: a refusal is never a passing note)
const DURATIONS = { error: 10000, warning: 8000 };

/** Titles that say nothing: their description becomes the title */
export const GENERIC_TITLES = new Set(["Success", "Error", "Failed", "Warning", "Validation Error", "Info", "Information"]);

/** The words a toast shows: a generic title gives way to its description */
export const toastWords = (title, description) => (GENERIC_TITLES.has(String(title || "").trim()) && description
  ? { title: String(description), description: undefined }
  : { title, description });

export const useCustomToast = () => {
  const toast = useToast();

  return useMemo(() => {
    /**
     * @param {string} options.title - what happened
     * @param {string} options.description - the reason or the next step
     * @param {string} options.status - success | error | warning | info
     * @param {number} options.duration - ms (default by status)
     * @param {boolean} options.isClosable - default true
     * @param {string} options.position - default bottom
     */
    const showToast = ({ title: asked, description: told, status = "success", duration, isClosable = true, position = "bottom" }) => {
      const bgColor = TOAST_COLORS[status] || TOAST_COLORS.info;
      const { title, description } = toastWords(asked, told);
      toast({
        position,
        duration: duration === undefined ? (status in DURATIONS ? DURATIONS[status] : 4000) : duration,
        isClosable,
        render: ({ onClose }) => (
          <Alert status={status} bg={bgColor} borderRadius="md" color="white" variant="solid" padding={2} paddingLeft={3} boxShadow="lg" position="relative">
            <AlertIcon color="white" />
            <Box flex="1" pr={isClosable ? 6 : 0}>
              <AlertTitle fontSize="sm" fontWeight="600">{title}</AlertTitle>
              {description && <AlertDescription fontSize="xs" display="block">{description}</AlertDescription>}
            </Box>
            {isClosable && <CloseButton size="sm" color="white" position="absolute" right={1} top={1} onClick={onClose} aria-label="Close" />}
          </Alert>
        ),
      });
    };
    return {
      showToast,
      // A success toast is at the top of the screen (owner 2026-11-20); errors and the rest stay where they were
      showSuccess: (title, description) => showToast({ title, description, status: "success", position: "top" }),
      showError: (title, description) => showToast({ title, description, status: "error" }),
      showWarning: (title, description) => showToast({ title, description, status: "warning" }),
      showInfo: (title, description) => showToast({ title, description, status: "info" }),
      // The raw toast, for the few places that update a loading toast
      toast,
    };
  }, [toast]);
};

export default useCustomToast;
