import React, { createContext, useCallback, useContext, useMemo } from "react";
import { useCustomToast } from "../../hooks/useCustomToast";
import { useLoaderActions } from "./LaderContext";
import { errorMessageFor, isNetworkError, NETWORK_ERROR_MESSAGE } from "../../api/httpErrors";
import { onSessionEnded } from "../../api/client";
import { toApiUrl } from "../../config/constants";

// An ended session is the sign-in dialog's (or the sign-in page's) to say, not a second toast
const SESSION_ENDED = "Session ended";

// Create the context
const ApiCallContext = createContext(undefined);

export const ApiCallProvider = ({ children }) => {
  // Actions only: this provider (and every useApiCall consumer) must not re-render when the loader toggles
  const { toggleLoading } = useLoaderActions();
  const { showSuccess, showError } = useCustomToast();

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
      // A path ("/supplier") goes to the API on the host the app was opened on (a LAN address too)
      const target = toApiUrl(url);
      const executeFetch = async (retryCount = 0) => {
        try {
          return await fetch(target, options);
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
        // The same as the API client: sign in again over the page, so what is typed on it is kept
        if (response.status === 401 && !url.includes("/auth/login")) {
          onSessionEnded();
          throw new Error(SESSION_ENDED);
        }

        // Same wording for 403 / 404 / 5xx as the API client (the server's own message wins)
        throw new Error(errorMessageFor(response.status, data));
      }

      // Show success toast if enabled
      // The app's one toast (title and message; the server's words, else plain ones)
      if (showSuccessToast) {
        showSuccess("Success", (typeof data?.message === "string" && data.message) || "The change is saved.");
      }

      return { data, status: true };
    } catch (error) {
      // A network failure (server restart, connection dropped) gets one friendly wording, the same as the API client
      const rawMessage = error.message || "An error occurred.";
      const errorMessage =
        isNetworkError(error) || rawMessage.includes("Failed to fetch") || rawMessage.includes("NetworkError")
          ? NETWORK_ERROR_MESSAGE
          : rawMessage;

      // 10 s and closable, as every error toast
      if (showErrorToast && rawMessage !== SESSION_ENDED) {
        showError("Failed", errorMessage || "Something went wrong. Please try again.");
      }

      console.error("API Error:", errorMessage);

      return { data: null, status: false, message: errorMessage };
    } finally {
      if (needsLoader) {
        toggleLoading(false);
      }
    }
  }, [toggleLoading, showSuccess, showError]);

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
