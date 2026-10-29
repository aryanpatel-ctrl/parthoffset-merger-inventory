/**
 * Scroll positions kept for the session (in memory), per page URL (pathname + search).
 *
 *   useScrollMemory(ref, key, { restore })   saves the box's scrollTop while the user scrolls and
 *                                            puts it back when `restore` says so
 */

import { useEffect, useLayoutEffect, useRef } from "react";

const positions = new Map();
const MAX_ENTRIES = 200;

export const saveScroll = (key, top) => {
  if (!key) return;
  positions.delete(key);
  positions.set(key, top);
  if (positions.size > MAX_ENTRIES) positions.delete(positions.keys().next().value);
};

export const savedScroll = (key) => (key ? positions.get(key) : undefined);

/**
 * Put a box back at `top`. The content may still be loading (rows, a lazy page), so keep trying
 * for a few frames until the box is tall enough; stop as soon as the user scrolls themselves.
 * @returns cancel function
 */
export const restoreScroll = (el, top, maxFrames = 40) => {
  if (!el || top == null) return () => {};
  let frame = 0;
  let raf = 0;
  let cancelled = false;
  const stop = () => {
    cancelled = true;
    cancelAnimationFrame(raf);
    el.removeEventListener("wheel", stop);
    el.removeEventListener("touchstart", stop);
    el.removeEventListener("keydown", stop);
  };
  el.addEventListener("wheel", stop, { passive: true });
  el.addEventListener("touchstart", stop, { passive: true });
  el.addEventListener("keydown", stop);
  const apply = () => {
    if (cancelled) return;
    el.scrollTop = top;
    if (Math.abs(el.scrollTop - top) > 2 && frame++ < maxFrames) raf = requestAnimationFrame(apply);
    else stop();
  };
  apply();
  return stop;
};

/**
 * Remember a scroll box's position under `key`.
 * @param {React.RefObject<HTMLElement>} ref - the scrolling element
 * @param {string} key - what the position belongs to (e.g. pathname + search)
 * @param {Object} opts
 * @param {(key, prevKey) => "restore" | "top" | "keep"} opts.onKeyChange - what to do when the key
 *   changes (and on mount, with prevKey null): restore the saved position, go to the top, or leave it
 * @param {boolean} opts.ready - content is on screen (restore waits for it)
 */
export const useScrollMemory = (ref, key, { onKeyChange, ready = true } = {}) => {
  const keyRef = useRef(key);
  keyRef.current = key;

  // Save while scrolling (a detached element reads 0, so saving on unmount would be wrong)
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => saveScroll(keyRef.current, el.scrollTop));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", onScroll);
    };
  }, [ref]);

  const handledRef = useRef(undefined); // the key whose position was already decided
  const prevKeyRef = useRef(null);
  const onKeyChangeRef = useRef(onKeyChange);
  onKeyChangeRef.current = onKeyChange;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !ready || handledRef.current === key) return undefined;
    const prevKey = prevKeyRef.current;
    handledRef.current = key;
    prevKeyRef.current = key;
    const action = onKeyChangeRef.current ? onKeyChangeRef.current(key, prevKey) : "restore";
    if (action === "top") {
      el.scrollTop = 0;
      return undefined;
    }
    if (action === "keep") {
      saveScroll(key, el.scrollTop);
      return undefined;
    }
    const saved = savedScroll(key);
    return saved == null ? undefined : restoreScroll(el, saved);
  }, [ref, key, ready]);
};
