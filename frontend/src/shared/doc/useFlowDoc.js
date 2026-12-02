/**
 * One way to read a document page and one way to run its actions (owner 2026-11-09: the same 15–40 lines were copied
 * into every document page, each a little different).
 *
 *   useFlowDoc(path, { also })  the document and the page's other reads, side by side, cached under ["doc", path]:
 *                               Back and a hop along the flow show at once while it is checked again. A read in
 *                               `also` that fails is null (the page still shows its document); the document's own
 *                               failure is `error` (DocNotFound shows it)
 *   useDocAction()              { busy, act(work, done, failed, { handle }) }: one action at a time, its outcome in plain words
 *                               (done: "WO-12 started" under the title "Done", or { title, message }),
 *                               the server's reason when it is refused; after it, every document read again (an action
 *                               on one changes others: an Order's Complete makes its SOB) and the lists marked stale
 *   messageOf(err, fallback)    the server's words for a refusal, else the fallback
 */
import { useCallback, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import apiClient from "../../api/client";
import { getErrorMessage } from "../../api/query/queryClient";
import { useCustomToast } from "../../hooks/useCustomToast";

const FRESH = 10_000;
export const DOC_KEY = "doc";

const readOf = (path, optional) => async () => {
  try {
    return (await apiClient.get(path))?.data ?? null;
  } catch (err) {
    if (optional) return null;
    throw err;
  }
};

export function useFlowDoc(path, { also = [], enabled = true } = {}) {
  // silent: a page that can't be read shows DocNotFound, not a toast as well
  const main = useQuery({ queryKey: [DOC_KEY, path], queryFn: readOf(path, false), staleTime: FRESH, retry: false, enabled: enabled && !!path, meta: { silent: true } });
  const extras = useQueries({
    queries: also.map((p) => ({ queryKey: [DOC_KEY, p], queryFn: readOf(p, true), staleTime: FRESH, retry: false, enabled: enabled && !!p })),
  });
  const reload = useCallback(() => Promise.all([main.refetch(), ...extras.map((q) => q.refetch())]), [main, extras]);
  return {
    doc: main.data ?? null,
    extra: extras.map((q) => q.data ?? null),
    isLoading: main.isLoading,
    error: main.error ?? null,
    reload,
  };
}

export const messageOf = (err, fallback) => getErrorMessage(err, fallback);

export function useDocAction() {
  const queryClient = useQueryClient();
  const { showSuccess, showError } = useCustomToast();
  const [busy, setBusy] = useState(false);
  /** Runs work(); says `done` when it went, or `failed` with the server's reason; the result, or null when refused */
  // handle(err): a refusal the page answers itself (it asks a reason and sends again): true, and no message is shown.
  // rethrow: the refusal is thrown, not shown: a dialog (ReasonDialog) shows it and keeps what was typed
  // Every toast has a title and a message (owner): `done` is { title, message }, or the words of what happened under
  // the title "Done"; a refusal with no reason of the server's says to try again
  const act = useCallback(async (work, done, failed = "Not done", { handle, rethrow } = {}) => {
    setBusy(true);
    try {
      const out = await work();
      if (done && typeof done === "object") showSuccess(done.title || "Done", done.message || "");
      else if (done) showSuccess("Done", done);
      // Every document page read again: the one shown at once, the others when next opened
      await queryClient.invalidateQueries({ queryKey: [DOC_KEY] });
      return out ?? true;
    } catch (err) {
      if (rethrow) throw err;
      if (!handle?.(err)) {
        const reason = messageOf(err, "");
        showError(failed, reason && reason !== failed ? reason : "Something went wrong. Please try again.");
      }
      return null;
    } finally {
      setBusy(false);
    }
  }, [queryClient, showSuccess, showError]);
  return { busy, act };
}
