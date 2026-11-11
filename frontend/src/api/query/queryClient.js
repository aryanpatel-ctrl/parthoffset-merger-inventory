/**
 * The app's single QueryClient (TanStack Query) + its defaults.
 *
 * It is a module singleton so code outside React (e.g. the dropdown cache in
 * hooks/useDropdownData.jsx) shares the same cache as the hooks.
 */

import { QueryClient, QueryCache, MutationCache, isCancelledError } from "@tanstack/react-query";
import { serverMessageOf } from "../httpErrors.js";

/** How long data counts as fresh (no refetch on mount while fresh) */
export const STALE = {
  list: 30 * 1000,
  doc: 30 * 1000,
  master: 60 * 1000,
  dropdown: 5 * 60 * 1000,
};

/** True for a request cancelled by us (page left, newer search): never shown as an error */
export const isAbortError = (error) =>
  !!error && (error.name === "AbortError" || isCancelledError(error));

/** The message the server sent ({status, message, data} body on error.data), else the JS message */
export const getErrorMessage = (error, fallback = "Something went wrong") => {
  if (!error) return fallback;
  const body = error.data;
  // A validation refusal ("Validation failed" + errors[]): the first field message
  const fromBody = serverMessageOf(body);
  if (fromBody) return fromBody;
  return error.message || fallback;
};

// The toast lives in React (Chakra); QueryProvider registers it here
let errorNotifier = null;
export const setQueryErrorNotifier = (fn) => {
  errorNotifier = fn;
};

// The same failure from several queries at once (e.g. server down) shows one toast
let lastToast = { message: "", at: 0 };
const notifyError = (error) => {
  if (isAbortError(error) || error?.status === 401) return; // 401: the client is already redirecting
  const message = getErrorMessage(error);
  const now = Date.now();
  if (message === lastToast.message && now - lastToast.at < 3000) return;
  lastToast = { message, at: now };
  errorNotifier?.(message);
};

/** GET retry: once for network / 5xx, never for 4xx (the answer will not change) or a cancel */
const retry = (failureCount, error) => {
  if (isAbortError(error)) return false;
  if (error?.status >= 400 && error?.status < 500) return false;
  return failureCount < 1;
};

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // One error style for every query. A query that handles its own error passes meta: { silent: true }.
    onError: (error, query) => {
      if (query.meta?.silent) return;
      notifyError(error);
    },
  }),
  mutationCache: new MutationCache({
    // Forms show their own action errors; a mutation opts in with meta: { toastError: true }
    onError: (error, _vars, _ctx, mutation) => {
      if (mutation.meta?.toastError) notifyError(error);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: STALE.doc,
      gcTime: 10 * 60 * 1000,
      retry,
      // Forms must not be refreshed under the user's hands; list queries turn it on themselves
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
});

export default queryClient;

/**
 * After any change the screens make (a save, a Complete, a Release…), the order flow's lists, their counts and the home
 * page are stale (owner 2026-11-09: going back to a list showed the old status until its cache ran out). Shown ones read
 * again at once, the others when next shown. The keys are the lists' names (useListReport) and the pages' own.
 */
const CHANGED_BY_ACTIONS = new Set([
  "orders", "sob", "artworks", "job-sheets", "gang-jobs", "customer-pos", "gang-sheets",
  "dashboard-home", "home-release-signals", "job-floor", "job-floor-signals", "job-floor-finished",
]);
if (typeof window !== "undefined") {
  window.addEventListener("api:changed", () => {
    queryClient.invalidateQueries({ predicate: (q) => CHANGED_BY_ACTIONS.has(q.queryKey[0]) });
  });
}
