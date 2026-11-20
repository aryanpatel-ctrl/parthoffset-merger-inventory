/**
 * App-root provider for TanStack Query. Must sit inside ChakraProvider (it shows error toasts).
 * Devtools load only in development (lazy, not part of the production bundle).
 */

import { lazy, Suspense, useEffect, useRef } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient, setQueryErrorNotifier } from "./queryClient";
import { useCustomToast } from "../../hooks/useCustomToast";
import VersionConflictDialog from "./VersionConflictDialog";
import SignInAgainDialog from "./SignInAgainDialog";

const Devtools = import.meta.env.DEV
  ? lazy(() => import("@tanstack/react-query-devtools").then((m) => ({ default: m.ReactQueryDevtools })))
  : null;

// Query errors use the app's standard toast (same look as ApiCallContext's "Failed" toast)
function QueryErrorToaster() {
  const { showError } = useCustomToast();
  const showErrorRef = useRef(showError);
  showErrorRef.current = showError;

  useEffect(() => {
    setQueryErrorNotifier((message) => showErrorRef.current("Failed", message));
    return () => setQueryErrorNotifier(null);
  }, []);

  return null;
}

export default function QueryProvider({ children }) {
  return (
    <QueryClientProvider client={queryClient}>
      <QueryErrorToaster />
      <VersionConflictDialog />
      <SignInAgainDialog />
      {children}
      {/* Never on a supplier's own page (its quote link): the developer button is ours, not theirs */}
      {Devtools && !/^\/(public|vendor-quote)\//.test(window.location.pathname) && (
        <Suspense fallback={null}>
          <Devtools initialIsOpen={false} buttonPosition="bottom-left" />
        </Suspense>
      )}
    </QueryClientProvider>
  );
}
