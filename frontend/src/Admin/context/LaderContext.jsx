import React, { createContext, useState, useContext, useCallback, useMemo } from "react";

/**
 * Global "request in flight" loader.
 *
 * - The state is a counter, so with several concurrent requests the overlay stays up until the
 *   last one finishes (a boolean was cleared by whichever request finished first).
 * - State and actions live in separate contexts: callers that only start/stop the loader
 *   (ApiCallContext) never re-render when it toggles; only the overlay subscribes to the state.
 */
const LoaderStateContext = createContext(false);
const LoaderActionsContext = createContext(null);

export const LoaderProvider = ({ children }) => {
	const [pending, setPending] = useState(0);

	// toggleLoading(true) = one more request in flight, toggleLoading(false) = one finished
	const toggleLoading = useCallback((value) => {
		setPending((count) => (value ? count + 1 : Math.max(0, count - 1)));
	}, []);

	const actions = useMemo(() => ({ toggleLoading }), [toggleLoading]);
	const isLoading = pending > 0;

	return (
		<LoaderActionsContext.Provider value={actions}>
			<LoaderStateContext.Provider value={isLoading}>{children}</LoaderStateContext.Provider>
		</LoaderActionsContext.Provider>
	);
};

// Only the start/stop functions (does not re-render when loading changes)
export const useLoaderActions = () => useContext(LoaderActionsContext);

// Only the loading flag
export const useIsLoading = () => useContext(LoaderStateContext);

// Back-compatible hook: { isLoading, toggleLoading } (re-renders on every loading change)
export const useLoader = () => {
	const isLoading = useContext(LoaderStateContext);
	const actions = useContext(LoaderActionsContext);
	return useMemo(() => ({ isLoading, ...actions }), [isLoading, actions]);
};
