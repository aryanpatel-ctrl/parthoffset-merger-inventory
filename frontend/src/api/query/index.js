/**
 * Data layer (TanStack Query). See hooks.js for the hooks, keys.js for the key factory and
 * invalidation.js for what each document change invalidates.
 */
export { queryClient, STALE, getErrorMessage, isAbortError } from "./queryClient";
export { qk } from "./keys";
export { RELATED, invalidateRelated } from "./invalidation";
export {
  useListQuery,
  useStatsQuery,
  useDocQuery,
  useFormDocQuery,
  useDocMutation,
  useDocActions,
  useInvalidate,
  writeDocToCache,
} from "./hooks";
export { default as QueryProvider } from "./QueryProvider";
