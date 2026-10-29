/**
 * "A page change is on its way" for the whole app, without changing the router.
 *
 * BrowserRouter (React Router 7) applies every navigation inside startTransition: while the next
 * page's code chunk downloads, React keeps the old page on screen and nothing tells the user the
 * click worked. The address bar, though, changes at once (history.pushState / popstate). So:
 * pending = the browser URL differs from the location React has rendered. That covers sidebar
 * links, buttons calling navigate(), breadcrumbs and Back/Forward alike.
 *
 *   <NavigationPendingProvider>   inside the router, once (App.jsx)
 *   useNavPending()               { pendingPath } — the page being opened, or null
 *   <NavProgress />               thin top bar while a navigation is pending
 */

import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import ThinProgress from "../components/ThinProgress";

const LOCATION_PUSHED = "erp:location-pushed";

// history.pushState sends no event: wrap it once so a push is seen the moment it happens.
// replaceState is left alone (lists keep their page / search in the URL with replace).
let patched = false;
const patchHistory = () => {
  if (patched || typeof window === "undefined") return;
  patched = true;
  const { history } = window;
  const pushState = history.pushState;
  history.pushState = function patchedPushState(...args) {
    const result = pushState.apply(this, args);
    window.dispatchEvent(new Event(LOCATION_PUSHED));
    return result;
  };
};

const windowPath = () => `${window.location.pathname}${window.location.search}`;

const NavPendingContext = createContext(null);

// Never leave the bar up forever (e.g. a URL change the router never renders)
const MAX_PENDING_MS = 15000;

export function NavigationPendingProvider({ children }) {
  patchHistory();
  const location = useLocation();
  const rendered = `${location.pathname}${location.search}`;
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const [pendingPath, setPendingPath] = useState(null);

  // Browser URL moved ahead of what is on screen: a navigation is in progress
  useEffect(() => {
    const check = () => {
      const target = windowPath();
      if (target !== renderedRef.current) setPendingPath(window.location.pathname);
    };
    window.addEventListener(LOCATION_PUSHED, check);
    window.addEventListener("popstate", check);
    return () => {
      window.removeEventListener(LOCATION_PUSHED, check);
      window.removeEventListener("popstate", check);
    };
  }, []);

  // The new page rendered: done (unless the user has already clicked further)
  useLayoutEffect(() => {
    setPendingPath((current) => (current && windowPath() !== rendered ? current : null));
  }, [rendered]);

  useEffect(() => {
    if (!pendingPath) return undefined;
    const t = setTimeout(() => setPendingPath(null), MAX_PENDING_MS);
    return () => clearTimeout(t);
  }, [pendingPath]);

  return <NavPendingContext.Provider value={pendingPath}>{children}</NavPendingContext.Provider>;
}

/** The pathname being opened while a navigation is pending, else null */
export const useNavPending = () => {
  const pendingPath = useContext(NavPendingContext);
  return { pendingPath: typeof pendingPath === "string" ? pendingPath : null };
};

/**
 * Thin top progress bar while a page is opening. Shown only after a short delay, so instant
 * navigations (page already loaded) do not flash it.
 */
export const NavProgress = memo(function NavProgress({ delay = 120 }) {
  const { pendingPath } = useNavPending();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!pendingPath) {
      setVisible(false);
      return undefined;
    }
    const t = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(t);
  }, [pendingPath, delay]);

  if (!visible) return null;
  return <ThinProgress position="fixed" height="3px" zIndex={2000} label="Opening page" />;
});
