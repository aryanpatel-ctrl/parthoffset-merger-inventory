/**
 * The one toast of the app, in the original look (owner 2026-11-22, from the first version of the app: teal success,
 * dark grey error, orange warning, purple information; top right; the title in bold with the words under it; the
 * server's own message as the description):
 *
 *   showSuccess("Success", "Updated successfully")   // two lines, as the list's own messages
 *   showSuccess("GRN-2026-0004 saved")               // one line
 *   showError("GRN not saved", "<the server's reason>")
 *
 * Every page's toast, the server-call toasts of `ApiCallContext` and the raw `toast({...})` calls of the pages that
 * still make their own (through `useStyledToast`) come out in this one look. A success lasts 3 s; a warning 8 s and an
 * error 10 s, and those two can be closed.
 */
import { useMemo } from "react";
import { Alert, AlertDescription, AlertIcon, AlertTitle, Box, CloseButton, useToast } from "@chakra-ui/react";

export const TOAST_COLORS = {
  success: "#1BC5BD", // teal
  error: "#3F4254", // dark grey
  warning: "#FFA800", // orange
  info: "#8950FC", // purple
  loading: "#8950FC",
};

const DURATIONS = { error: 10000, warning: 8000 };
const POSITION = "top-right";

const ToastAlert = ({ status, title, description, closable, onClose }) => (
  <Alert status={status} bg={TOAST_COLORS[status] || TOAST_COLORS.info} borderRadius="md" color="white" variant="solid" padding={1} paddingLeft={2} position="relative">
    <AlertIcon />
    <Box flex="1" pr={closable ? 6 : 0}>
      {title && <AlertTitle>{title}</AlertTitle>}
      {description && <AlertDescription>{description}</AlertDescription>}
    </Box>
    {closable && <CloseButton size="sm" color="white" position="absolute" right={1} top={1} onClick={onClose} aria-label="Close" />}
  </Alert>
);

/**
 * A drop-in for Chakra's `useToast()` where a page makes its own `toast({ title, description, status, duration })`:
 * the same call, in the app's one look (close / update / isActive are Chakra's own)
 */
export const useStyledToast = () => {
  const toast = useToast();
  return useMemo(() => {
    const styled = (options = {}) => {
      // A page that draws its own toast (render) is left as it is
      if (options.render) return toast({ position: POSITION, ...options });
      const { status = "info", title, description, duration, isClosable = true, position, ...rest } = options;
      const closable = isClosable && (status === "error" || status === "warning");
      return toast({
        ...rest,
        position: position || POSITION,
        duration: duration === undefined ? (DURATIONS[status] ?? 3000) : duration,
        isClosable,
        render: ({ onClose }) => <ToastAlert status={status} title={title} description={description} closable={closable} onClose={onClose} />,
      });
    };
    Object.assign(styled, { close: toast.close, closeAll: toast.closeAll, update: toast.update, isActive: toast.isActive });
    return styled;
  }, [toast]);
};

export const useCustomToast = () => {
  const toast = useStyledToast();

  return useMemo(() => {
    /**
     * @param {string} options.title - what happened
     * @param {string} options.description - the reason or the server's words
     * @param {string} options.status - success | error | warning | info
     * @param {number} options.duration - ms (default by status)
     * @param {boolean} options.isClosable - default true (shown for an error and a warning)
     * @param {string} options.position - default top right
     */
    const showToast = (options) => toast({ status: "success", ...options });
    return {
      showToast,
      showSuccess: (title, description) => showToast({ title, description, status: "success" }),
      showError: (title, description) => showToast({ title, description, status: "error" }),
      showWarning: (title, description) => showToast({ title, description, status: "warning" }),
      showInfo: (title, description) => showToast({ title, description, status: "info" }),
      // The raw toast, for the few places that update a loading toast
      toast,
    };
  }, [toast]);
};

export default useCustomToast;
