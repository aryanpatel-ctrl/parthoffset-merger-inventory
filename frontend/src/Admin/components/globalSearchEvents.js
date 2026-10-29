/** Opens the global page search from anywhere: window.dispatchEvent(new Event(OPEN_GLOBAL_SEARCH)) */
export const OPEN_GLOBAL_SEARCH = "global-search:open";

/** Mac keyboards use Cmd (⌘), others Ctrl */
export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
