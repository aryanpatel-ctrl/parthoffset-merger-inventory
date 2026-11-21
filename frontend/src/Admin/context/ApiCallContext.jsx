import React, { createContext, useCallback, useContext, useMemo } from "react";
import {
  Alert,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Box,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../hooks/useCustomToast";
import { useLoaderActions } from "./LaderContext";
import { errorMessageFor, isNetworkError, NETWORK_ERROR_MESSAGE } from "../../api/httpErrors";

// Create the context
const ApiCallContext = createContext(undefined);

export const ApiCallProvider = ({ children }) => {
  // Actions only: this provider (and every useApiCall consumer) must not re-render when the loader toggles
  const { toggleLoading } = useLoaderActions();
  const toast = useToast();

  // Stable across renders so pages can safely list callApi in effect dependencies
  const callApi = useCallback(async ({
    url,
    method = "GET",
    body = null,
    contentType = "application/json",
    showSuccessToast = true,
    showErrorToast = true,
    needsAuthorization = true,
    needsLoader = true,
  }) => {
    if (needsLoader) {
      toggleLoading(true);
    }
    try {
      // Read token fresh on each call
      const currentToken = localStorage.getItem("admin_accessToken");
      const headers = {
        Authorization: `Bearer ${currentToken}`,
      };

      if (contentType) {
        headers["Content-Type"] = contentType;
      }
      let finalBody = body;
      let logBody = body;

      if (body && typeof body === "string" && contentType === "application/json") {
        try {
          const parsedBody = JSON.parse(body);
          if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
            const cleaned = Object.fromEntries(
              Object.entries(parsedBody).map(([key, value]) => [
                key,
                value === "" ? null : value,
              ])
            );
            finalBody = JSON.stringify(cleaned);
            logBody = cleaned;
          } else {
            logBody = parsedBody;
          }
        } catch (e) {
          // Keep original body
        }
      }

      // Prepare request options
      const options = {
        method,
        headers,
        body: finalBody,
      };

      // Helper function to perform fetch with 1 auto-retry for GET on network errors
      const executeFetch = async (retryCount = 0) => {
        try {
          return await fetch(url, options);
        } catch (fetchErr) {
          // If network error (e.g. server restart / momentary disconnect) and method is GET, retry once.
          // Only GET: a body-less POST / PUT can be an action (send, approve, post to stock) that must not run twice
          if (retryCount < 1 && method.toUpperCase() === "GET") {
            await new Promise((resolve) => setTimeout(resolve, 600));
            return await executeFetch(retryCount + 1);
          }
          throw fetchErr;
        }
      };

      // Perform the fetch call
      const response = await executeFetch();

      // Check if response is JSON
      const contentTypeHeader = response.headers.get("content-type");
      const isJson = !!contentTypeHeader && contentTypeHeader.includes("application/json");
      let data;

      if (isJson) {
        data = await response.json();
      } else {
        // Handle non-JSON response (e.g. "Route Not Found")
        const text = await response.text();
        data = { message: response.ok ? text || "Non-JSON response received from server." : "" };
      }

      // Handle non-2xx responses
      if (!response.ok) {
        if (response.status === 401) {
          if (!url.includes("/auth/login")) {
            localStorage.removeItem("admin_accessToken");
            toast({
              title: "Session Expired",
              description: "Please sign in again.",
              status: "warning",
              duration: 3000,
              isClosable: true,
            });
            setTimeout(() => {
              window.location.href = "/admin/sign-in";
            }, 1500);
            throw new Error("Session expired. Redirecting...");
          }
        }

        // Same wording for 403 / 404 / 5xx as the API client (the server's own message wins)
        throw new Error(errorMessageFor(response.status, data));
      }

      // Show success toast if enabled
      if (showSuccessToast) {
        toast({
          position: "top-right",
          duration: 3000,
          isClosable: true,
          render: () => (
            <Alert
              status="success"
              bg="#1BC5BD"
              borderRadius="md"
              color="white"
              variant="solid"
              padding={1}
              paddingLeft={2}
            >
              <AlertIcon />
              <Box>
                <AlertTitle>Success</AlertTitle>
                <AlertDescription>{data.message || ""}</AlertDescription>
              </Box>
            </Alert>
          ),
        });
      }

      return { data, status: true };
    } catch (error) {
      // A network failure (server restart, connection dropped) gets one friendly wording, the same as the API client
      const rawMessage = error.message || "An error occurred.";
      const errorMessage =
        isNetworkError(error) || rawMessage.includes("Failed to fetch") || rawMessage.includes("NetworkError")
          ? NETWORK_ERROR_MESSAGE
          : rawMessage;

      if (showErrorToast) {
        toast({
          position: "top-right",
          duration: 3000,
          isClosable: true,
          render: () => (
            <Alert
              status="error"
              bg="#3F4254"
              borderRadius="md"
              color="white"
              variant="solid"
              padding={1}
              paddingLeft={2}
            >
              <AlertIcon />
              <Box>
                <AlertTitle>Failed</AlertTitle>
                <AlertDescription>
                  {errorMessage || "Something went wrong."}
                </AlertDescription>
              </Box>
            </Alert>
          ),
        });
      }

      console.error("API Error:", errorMessage);

      return { data: null, status: false, message: errorMessage };
    } finally {
      if (needsLoader) {
        toggleLoading(false);
      }
    }
  }, [toggleLoading, toast]);

  const value = useMemo(() => ({ callApi }), [callApi]);

  return (
    <ApiCallContext.Provider value={value}>
      {children}
    </ApiCallContext.Provider>
  );
};

// Custom hook to use the ApiCallContext
export const useApiCall = () => {
  const context = useContext(ApiCallContext);
  if (!context) {
    throw new Error("useApiCall must be used within an ApiCallProvider");
  }
  return context;
};
