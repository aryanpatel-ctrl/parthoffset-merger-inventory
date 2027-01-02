import { useSyncExternalStore } from "react";
import apiClient, { isUnanswered, newSaveKey } from "../../api/client";
import { getErrorMessage } from "../../api/query";
import { STORAGE_KEYS } from "../../config/constants";
import { seal, unseal } from "./sealed";

/**
 * Pallets scanned to move while there is no internet (owner 2027-01-01): kept on this computer, each person's own and sealed, and
 * sent in the order they were scanned once the server answers again. Each goes with one key, so one sent twice is done
 * once. Nothing is shown as done before the server says so; one the server refuses stays with its reason
 */
const CHANGED = "scan-queue:changed";
const whoAmI = () => { try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.USER_DATA) || "null")?._id ?? null; } catch { return null; } };
const placeOf = (who) => `scan-moves:${who}`;

let cached = { who: null, text: null, rows: [] };
const NONE = [];
/** What waits, as last read (useMoves keeps it fresh) */
export const readMoves = () => (cached.who === whoAmI() ? cached.rows : NONE);
/** Read again where another tab, or another person signed in, may have changed it */
const refresh = async () => {
  const who = whoAmI();
  const text = (who && localStorage.getItem(placeOf(who))) || "";
  if (who === cached.who && text === cached.text) return undefined;
  let rows = [];
  // A list kept before it was sealed is plain text: read once more, sealed at its next change
  try { rows = text ? JSON.parse(text.startsWith("[") ? text : await unseal(who, text)) : []; } catch { /* unreadable: as none */ }
  // Changed while it was read: what is there now
  if (who !== whoAmI() || ((who && localStorage.getItem(placeOf(who))) || "") !== text) return refresh();
  cached = { who, text, rows: Array.isArray(rows) ? rows : [] };
  window.dispatchEvent(new Event(CHANGED));
  return undefined;
};
/** One change at a time over all tabs, on what is there now */
const alone = (work) => (navigator.locks ? navigator.locks.request("scan-moves", work) : work());
const change = (next) => alone(async () => {
  const who = whoAmI();
  if (!who) throw new Error("Sign in again");
  await refresh();
  const rows = next(readMoves());
  const text = rows.length ? await seal(who, JSON.stringify(rows)) : "";
  if (text) localStorage.setItem(placeOf(who), text); else localStorage.removeItem(placeOf(who));
  cached = { who, text, rows };
  window.dispatchEvent(new Event(CHANGED));
});
const patch = (key, more) => change((rows) => rows.map((r) => (r.key === key ? { ...r, ...more } : r)));
export const dropMove = (key) => change((rows) => rows.filter((r) => r.key !== key));

const bodyOf = ({ code, to, quantity, from, scannedAt }) => ({ code, to, quantity: quantity || null, from: from || null, scannedAt });
const post = (m) => apiClient.post("/inventory-desk/store/scan-move", bodyOf(m), { headers: { "Idempotency-Key": m.key } });
const MANY = "It is in more than one place: scan it again and choose which";

/**
 * One scan: { done, text } moved; { choose } it is in several places; { kept: true } no answer, or others wait before it:
 * it waits in the queue. Throws the server's refusal
 */
export async function moveScanned({ code, to, quantity, from }) {
  const m = { key: newSaveKey(), code, to, quantity, from, scannedAt: new Date().toISOString() };
  const keep = async () => { await change((rows) => [...rows, { ...m, state: "waiting" }]); return { kept: true }; };
  await refresh();
  if (navigator.onLine === false || readMoves().some((r) => r.state === "waiting")) { const kept = await keep(); sendMoves(); return kept; }
  try {
    return (await post(m)).data;
  } catch (e) {
    if (isUnanswered(e)) return keep();
    throw e;
  }
}

let sending = false;
/** The waiting ones sent, the first first; stops where the server does not answer (or the session ended) */
export async function sendMoves() {
  if (sending || navigator.onLine === false) return;
  sending = true;
  const who = whoAmI();
  try {
    for (;;) {
      await refresh();
      const m = whoAmI() === who ? readMoves().find((r) => r.state === "waiting") : null;
      if (!m) return;
      try {
        const res = await post(m);
        if (res.data?.choose) await patch(m.key, { state: "refused", why: MANY });
        else await dropMove(m.key);
      } catch (e) {
        if (isUnanswered(e) || e.status === 401 || e.status === 429 || e.status >= 500) return;
        await patch(m.key, { state: "refused", why: getErrorMessage(e, "Refused") });
      }
    }
  } finally {
    sending = false;
  }
}

const listen = (on) => {
  window.addEventListener(CHANGED, on);
  window.addEventListener("storage", refresh);
  refresh();
  return () => { window.removeEventListener(CHANGED, on); window.removeEventListener("storage", refresh); };
};
export const useMoves = () => useSyncExternalStore(listen, readMoves);

const listenLine = (on) => {
  window.addEventListener("online", on);
  window.addEventListener("offline", on);
  return () => { window.removeEventListener("online", on); window.removeEventListener("offline", on); };
};
export const useOnline = () => useSyncExternalStore(listenLine, () => navigator.onLine !== false);
