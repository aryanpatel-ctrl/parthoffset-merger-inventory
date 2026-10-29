/**
 * Data hooks on top of TanStack Query.
 *
 *   useListQuery(qk.inventory.po, purchaseOrderService.getAll, params)    a list page
 *   useStatsQuery(qk.inventory.po, purchaseOrderService.getStats)         KPI cards
 *   useDocQuery(qk.inventory.po, purchaseOrderService.getById, id)        one document
 *   useFormDocQuery({ entity: qk.inventory.po, id, fetchFn, setFormData, fieldMap, ... })
 *       drop-in for hooks/useFormData: loads through the cache, fills the form
 *   useDocMutation(fn, { entity, id, invalidate: "po" })                  an action on a document (a duplicate
 *                                                                          call while the first runs is ignored)
 *   useDocLoadProblem(qk.inventory.po.detail(id))                         null | "notFound" | "error"
 *   useInvalidate()                                                       invalidate("po") after a list action
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import apiClient from "../client";
import { buildQueryParams } from "../endpoints";
import { normalizeApiResponse } from "../../utils/apiHelpers";
import { transformFormData } from "../../hooks/useFormData";
import { STALE } from "./queryClient";
import { invalidateRelated } from "./invalidation";
import { humanizeServerMessage } from "../../shared/doc/docNames.js";

/** Entity key helpers (qk.inventory.po) or a plain key prefix array */
const listKeyOf = (entityOrKey, params) =>
  Array.isArray(entityOrKey) ? [...entityOrKey, params ?? {}] : entityOrKey.list(params);

/**
 * A list (paged / filtered). Previous data stays on screen while the next page / search loads.
 * @param {Object|Array} entity - qk.inventory.po, or a key prefix
 * @param {Function|String} fetcher - (params, { signal }) => Promise<body>, or a GET endpoint
 * @param {Object} params - query params (part of the key)
 * @param {Object} [options] - extra useQuery options
 */
export const useListQuery = (entity, fetcher, params, options = {}) =>
  useQuery({
    queryKey: listKeyOf(entity, params),
    queryFn: ({ signal }) =>
      typeof fetcher === "string"
        ? apiClient.get(`${fetcher}${buildQueryParams(params || {})}`, { signal })
        : fetcher(params, { signal }),
    placeholderData: keepPreviousData,
    staleTime: STALE.list,
    refetchOnWindowFocus: true,
    ...options,
  });

/**
 * KPI / stats block of a list page. Errors are silent (the cards just stay empty, as before).
 * @returns {{ data: Object|null, isLoading: boolean }}
 */
export const useStatsQuery = (entity, fetchFn, { key, ...options } = {}) => {
  const query = useQuery({
    queryKey: key || entity.stats(),
    queryFn: ({ signal }) => fetchFn({ signal }),
    select: (response) => (response?.status && response.data ? response.data : null),
    staleTime: STALE.list,
    refetchOnWindowFocus: true,
    meta: { silent: true },
    ...options,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, query };
};

/**
 * A refusal naming an internal model ("PurchaseOrder not found", "MaterialRequisition not found") in words
 * ("Purchase Order not found"): what every page that shows the server's message puts on screen
 */
const humanizeError = (error) => {
  if (!error || typeof error !== "object") return error;
  const message = humanizeServerMessage(error.message);
  if (message !== error.message) error.message = message;
  if (error.data && typeof error.data === "object" && typeof error.data.message === "string") {
    error.data = { ...error.data, message: humanizeServerMessage(error.data.message) };
  }
  return error;
};

/** Fetch one document and unwrap the {status, message, data} body. Throws when there is no document. */
const fetchDoc = async (fetchById, id, signal) => {
  let response;
  try {
    response = await fetchById(id, { signal });
  } catch (error) {
    throw humanizeError(error);
  }
  const doc = normalizeApiResponse(response, null);
  if (!doc) {
    const error = new Error("No data found");
    error.status = 404;
    throw error;
  }
  return doc;
};

/**
 * One document by id (raw API document, cached under entity.detail(id)).
 * @param {Object} entity - qk.inventory.po
 * @param {Function} fetchById - service.getById (id, { signal })
 * @param {String} id
 */
export const useDocQuery = (entity, fetchById, id, { enabled = true, ...options } = {}) =>
  useQuery({
    staleTime: STALE.doc,
    ...options,
    queryKey: entity.detail(id),
    queryFn: ({ signal }) => fetchDoc(fetchById, id, signal),
    enabled: !!id && enabled,
  });

/**
 * Drop-in replacement for hooks/useFormData that loads through the query cache.
 * Same options and return value ({ refetch, dataLoaded, isLoading }) plus `entity`, `onDoc` and
 * `data` (raw doc).
 *
 * fetchFn must be the plain service.getById: the cache is shared by every screen showing that
 * document, so side effects (keeping the raw document for display...) go in onDoc(raw), which
 * runs before setFormData each time the form is filled.
 *
 * - Opening a record seen recently fills the form at once from the cache, then refreshes quietly.
 * - When the cached document changes (an action invalidated it, another screen refetched it) the
 *   form is filled again; an unchanged refetch (same data) leaves the form alone.
 * - refetch() always refills the form (e.g. to discard edits), like useFormData.
 * - setLoading(true) only while there is nothing to show yet.
 */
export const useFormDocQuery = (options) => {
  const {
    entity,
    id,
    fetchFn,
    setFormData,
    setLoading,
    setInitialData,
    onError,
    onSuccess,
    onDoc,
    fieldMap = {},
    enabled = true,
    // (doc) => ms | false: refresh the document every ms while it returns a number (e.g. messages still sending)
    refreshWhile = null,
  } = options;

  const active = !!id && !!fetchFn && enabled;
  const query = useQuery({
    queryKey: entity.detail(id),
    queryFn: ({ signal }) => fetchDoc(fetchFn, id, signal),
    enabled: active,
    staleTime: STALE.doc,
    refetchInterval: refreshWhile ? (q) => (q.state.data ? refreshWhile(q.state.data) || false : false) : false,
    // The form reports its own load errors through onError
    meta: { silent: !!onError },
  });

  // Callbacks change every render in most forms: read the latest through a ref
  const cb = useRef({});
  cb.current = { setFormData, setLoading, setInitialData, onError, onSuccess, onDoc, fieldMap };

  const [dataLoaded, setDataLoaded] = useState(false);
  const applied = useRef({ id: null, data: undefined, result: null });
  const loadingShown = useRef(false);

  const endLoading = () => {
    if (loadingShown.current) {
      loadingShown.current = false;
      cb.current.setLoading?.(false);
    }
  };

  const apply = useCallback(
    async (raw) => {
      applied.current = { id, data: raw, result: applied.current.result };
      cb.current.onDoc?.(raw);
      const transformed = transformFormData(raw, cb.current.fieldMap);
      applied.current.result = transformed;
      // Support async setFormData callbacks (await handles both sync and async)
      await cb.current.setFormData?.(transformed);
      cb.current.setInitialData?.(transformed);
      setDataLoaded(true);
      endLoading();
      cb.current.onSuccess?.(transformed);
      return transformed;
    },
    [id]
  );

  // New id: nothing applied yet
  useEffect(() => {
    if (applied.current.id !== id) {
      applied.current = { id: null, data: undefined, result: null };
      setDataLoaded(false);
    }
  }, [id]);

  // Loading indicator only while there is no data to show
  const waiting = active && query.data === undefined && !query.isError;
  useEffect(() => {
    if (waiting && !loadingShown.current) {
      loadingShown.current = true;
      cb.current.setLoading?.(true);
    }
  }, [waiting]);

  // Fill the form whenever the cached document is a different one from what the form holds
  useEffect(() => {
    if (!active || query.data === undefined) return;
    if (applied.current.id === id && applied.current.data === query.data) return;
    apply(query.data);
  }, [active, id, query.data, apply]);

  // Load errors go to the form's own handler (as with useFormData)
  useEffect(() => {
    if (!query.error || !active) return;
    endLoading();
    const error = query.error;
    cb.current.onError?.(error?.message || error?.data?.message || "Failed to load data");
  }, [query.error, query.errorUpdatedAt, active]);

  const refetchQuery = query.refetch;
  const refetch = useCallback(async () => {
    if (!active) return null;
    const before = applied.current.data;
    const result = await refetchQuery();
    if (!result.data) return null;
    // The effect already applied this exact answer
    if (applied.current.data === result.data && before !== result.data) return applied.current.result;
    return apply(result.data);
  }, [active, refetchQuery, apply]);

  return {
    refetch,
    dataLoaded,
    isLoading: !dataLoaded && !!id,
    data: query.data,
    query,
  };
};

/**
 * Copy what an action returned onto the cached document, without losing populated references:
 * plain values (status, dates, numbers, text) are taken from the response; objects / arrays keep the
 * cached (populated) version until the detail refetch that follows brings the full document.
 */
const mergeReturnedDoc = (cached, returned) => {
  if (!cached || typeof cached !== "object") return cached;
  const next = { ...cached };
  Object.keys(returned).forEach((key) => {
    const value = returned[key];
    const isPlain = value === null || typeof value !== "object" || value instanceof Date;
    const cachedIsObject = cached[key] !== null && typeof cached[key] === "object";
    if (isPlain && !(cachedIsObject && typeof value === "string")) next[key] = value;
    else if (cached[key] === undefined) next[key] = value;
  });
  return next;
};

/** Write an action's returned document into its cached detail (only if that detail is cached) */
export const writeDocToCache = (queryClient, entity, response, id) => {
  const doc = response?.data;
  if (!entity || !doc || typeof doc !== "object" || Array.isArray(doc) || !doc._id) return;
  if (id && String(doc._id) !== String(id)) return;
  queryClient.setQueryData(entity.detail(doc._id), (cached) => (cached ? mergeReturnedDoc(cached, doc) : cached));
};

// ---------------------------------------------------------------- duplicate calls (double click)
const fnIds = new WeakMap();
let nextFnId = 0;
const fnKeyOf = (fn) => {
  if (!fnIds.has(fn)) fnIds.set(fn, ++nextFnId);
  return `fn#${fnIds.get(fn)}`;
};
const UNKEYABLE = new Error("unkeyable");
/**
 * The identity of a call: functions by identity, plain data by value. null = never treated as a duplicate (a
 * file upload, a value that cannot be compared)
 */
const callKeyOf = (args) => {
  try {
    return JSON.stringify(args, (_, value) => {
      if (typeof value === "function") return fnKeyOf(value);
      if ((typeof FormData !== "undefined" && value instanceof FormData) || (typeof Blob !== "undefined" && value instanceof Blob)) throw UNKEYABLE;
      return value === undefined ? "__undefined__" : value;
    });
  } catch {
    return null;
  }
};
/** The answer to an ignored duplicate: a promise that never settles (no then / catch / finally of the caller runs) */
const IGNORED = () => new Promise(() => {});

// Refused by the server for the document's state (400 / 404 / 409 / 422); 401 signs out, 403 is the user's rights
const REFUSALS_THAT_RELOAD = [400, 404, 409, 422];

/**
 * An action on a document (save / submit / approve / post / QC ...).
 * On success: the returned document is written into the cache, the related keys are invalidated
 * and - when `id` is given - the call resolves after that document has been refetched, so the
 * screen shows the new state (like the old `await refetch()`). On a refusal the same reload runs
 * before the error reaches the caller (the page catches up with a change made elsewhere).
 *
 * Errors are thrown to the caller, which keeps its own toast (set toastError for the global one).
 *
 * @param {Function} mutationFn - (...args) => Promise<body>; e.g. purchaseOrderService.approve
 * @param {Object} opts
 * @param {Object} opts.entity - qk.inventory.po (whose document this is)
 * @param {String} opts.id - the document id (detail to write + refetch)
 * @param {String|Array} opts.invalidate - "po" (see RELATED) or keys
 * @param {Boolean} opts.writeDoc - write the returned document into the cache (default true)
 * @returns mutation + run(...args) (resolves with the API body, throws on error)
 */
export const useDocMutation = (mutationFn, opts = {}) => {
  const queryClient = useQueryClient();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const mutation = useMutation({
    mutationFn: (args) => mutationFn(...args),
    meta: { toastError: !!opts.toastError },
    onSuccess: async (response) => {
      const { entity, id, invalidate, writeDoc = true } = optsRef.current;
      if (writeDoc) writeDocToCache(queryClient, entity, response, id);
      invalidateRelated(queryClient, invalidate);
      if (entity && id) {
        // Wait for this document's fresh copy (reuses the refetch the invalidation started)
        await queryClient
          .refetchQueries({ queryKey: entity.detail(id), exact: true, type: "active" }, { cancelRefetch: false })
          .catch(() => {});
      }
    },
    // A refusal often means the document moved on in another tab / by someone else (sent, selected, already in
    // an RFQ): reload it and the lists, so the page shows the real state and the refused buttons go. An
    // unchanged document refetches to the same data, which leaves the form (and what the user typed) alone.
    onError: async (error) => {
      if (!REFUSALS_THAT_RELOAD.includes(error?.status)) return;
      const { entity, id, invalidate } = optsRef.current;
      invalidateRelated(queryClient, invalidate);
      if (entity && id) {
        await queryClient
          .refetchQueries({ queryKey: entity.detail(id), exact: true, type: "active" }, { cancelRefetch: false })
          .catch(() => {});
      }
    },
  });

  // Double click / a burst of clicks in the same instant: the same call (same function, same arguments) while
  // the first is still running is ignored here, synchronously, before any request goes out. The ignored call's
  // promise never settles, so the page shows no second success or error toast (the first call's outcome is
  // the one the user sees); a different call (another line, other figures) runs as usual
  const inFlight = useRef(new Map());
  const { mutateAsync } = mutation;
  const run = useCallback((...args) => {
    const key = callKeyOf(args);
    if (key !== null && inFlight.current.has(key)) return IGNORED();
    const promise = mutateAsync(args);
    if (key !== null) {
      inFlight.current.set(key, promise);
      const clear = () => {
        if (inFlight.current.get(key) === promise) inFlight.current.delete(key);
      };
      promise.then(clear, clear);
    }
    return promise;
  }, [mutateAsync]);
  return { ...mutation, run };
};

/**
 * Generic action runner for a document: one hook per form, any service call.
 *   const act = useDocActions(qk.inventory.po, id, "po");
 *   await act(purchaseOrderService.approve, id, data);
 */
export const useDocActions = (entity, id, invalidate) => {
  const queryClient = useQueryClient();
  const { run } = useDocMutation((fn, ...args) => fn(...args), { entity, id, invalidate });
  // Optimistic concurrency (#63): a save of a document the form loaded carries the version it loaded (`__v` from
  // the cached document, which is what the form shows), so the server refuses to overwrite someone else's change
  return useCallback((fn, docId, payload, ...rest) => {
    const isPlain = payload && typeof payload === "object" && !Array.isArray(payload) && !(payload instanceof FormData);
    if (entity && docId && isPlain && payload.__v === undefined) {
      const cached = queryClient.getQueryData(entity.detail(docId));
      if (cached && Number.isInteger(cached.__v)) return run(fn, docId, { ...payload, __v: cached.__v }, ...rest);
    }
    return run(fn, docId, payload, ...rest);
  }, [entity, queryClient, run]);
};

/**
 * Whether the document behind a query key could not be loaded, read from the query cache (no fetch of its own:
 * the page's own query loads it). For a route guard / an edit form that must not show an empty "New …" form
 * for an unknown id:
 *   const problem = useDocLoadProblem(qk.inventory.gateEntry.detail(id));   // null | "notFound" | "error"
 * "notFound": 404, a malformed id (400) or an answer without a document; "error": any other failure. Only a
 * first load counts: a background refresh that fails while the document is shown changes nothing here.
 * @returns {{ problem: null|"notFound"|"error", error: Error|null }}
 */
export const useDocLoadProblem = (queryKey) => {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const hash = queryKey ? JSON.stringify(queryKey) : "";
  const keyRef = useRef(queryKey);
  keyRef.current = queryKey;
  const subscribe = useCallback((onChange) => cache.subscribe(onChange), [cache]);
  const getState = useCallback(
    () => (hash ? cache.find({ queryKey: keyRef.current, exact: true })?.state ?? null : null),
    [cache, hash]
  );
  const state = useSyncExternalStore(subscribe, getState);
  if (!state) return { problem: null, error: null };
  // A refresh that failed while the document is on screen (state.data kept) is not a missing document
  if (state.status === "error" && state.data === undefined) {
    const error = state.error;
    return { problem: [400, 404].includes(error?.status) ? "notFound" : "error", error };
  }
  if (state.status === "success" && state.data == null) return { problem: "notFound", error: null };
  return { problem: null, error: null };
};

/**
 * Invalidate after an action done outside a form (list row buttons, dialogs).
 *   const invalidate = useInvalidate();
 *   invalidate("po");                 // RELATED.po
 *   invalidate([qk.inventory.po.all]) // explicit keys
 */
export const useInvalidate = () => {
  const queryClient = useQueryClient();
  return useCallback((what) => invalidateRelated(queryClient, what), [queryClient]);
};
