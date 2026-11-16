import React, { useCallback, useEffect, useRef } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { MasterLayout } from "./layouts/MasterLayout";
import { useUser } from "./context/UserContext";
import GlobalLoadingOverlay from "./components/GlobalLoadingOverlay";
import { STORAGE_KEYS } from "../config/constants";
import { authService } from "../api/services";

const USER_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export default function App() {
  const token = localStorage.getItem("admin_accessToken");
  const navigate = useNavigate();
  const { user, updateUser, startImpersonation, isImpersonating } = useUser();

  // Rehydrate impersonation state from localStorage after a page reload
  useEffect(() => {
    const originalToken = localStorage.getItem("admin_accessToken_original");
    const adminUserRaw = localStorage.getItem("admin_impersonation_admin");
    if (originalToken && adminUserRaw && !isImpersonating) {
      try {
        const adminUser = JSON.parse(adminUserRaw);
        startImpersonation(
          localStorage.getItem("admin_accessToken"),
          null,
          adminUser,
          true
        );
      } catch (e) {
        localStorage.removeItem("admin_accessToken_original");
        localStorage.removeItem("admin_impersonation_admin");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Current user + permissions: fetched once on mount, again when the user is cleared while a token
  // is still present (exit impersonation), and on window focus at most every few minutes (picks up
  // permission changes made by an admin). It used to run on every route change.
  const inFlightRef = useRef(false);
  const lastFetchedAtRef = useRef(0);
  // useNavigate's function changes on every route change (declarative router); keep the
  // refresh callback stable so it doesn't re-subscribe or re-run on navigation
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const refreshCurrentUser = useCallback(async () => {
    // Always read the token fresh — avoids using a stale closure value.
    const currentToken = localStorage.getItem("admin_accessToken");
    if (!currentToken) {
      if (!window.location.pathname.includes("/sign-in")) {
        navigateRef.current("/admin/sign-in", { replace: true });
      }
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const response = await authService.getCurrentUser();
      // The user document may come as response.data or response.data.data (TEAM)
      const currentUser = response?.data?.data || response?.data;
      if (response && response.status && currentUser) {
        lastFetchedAtRef.current = Date.now();
        updateUser(currentUser);
        // Who is signed in, for the sign-in-again dialog of an ended session (api/query/SignInAgainDialog.jsx)
        localStorage.setItem(STORAGE_KEYS.USER_DATA, JSON.stringify({ _id: currentUser._id, userName: currentUser.userName, name: currentUser.name }));
        // Clear the exit-impersonation flag on successful auth
        localStorage.removeItem("admin_just_exited_impersonation");
      } else {
        // If we just exited impersonation, the token swap is still propagating —
        // don't log the admin out; retry shortly instead.
        const justExited = localStorage.getItem("admin_just_exited_impersonation");
        if (!justExited) {
          localStorage.removeItem("admin_accessToken");
          navigateRef.current("/admin/sign-in", { replace: true });
        } else {
          setTimeout(() => refreshRef.current?.(), 1500);
        }
      }
    } catch (error) {
      console.error("Auth error:", error);
    } finally {
      inFlightRef.current = false;
    }
  }, [updateUser]);
  const refreshRef = useRef(refreshCurrentUser);
  refreshRef.current = refreshCurrentUser;

  // Mount, and whenever the user is reset to null (exit impersonation / sign-out of an impersonated session)
  const hasUser = !!user;
  useEffect(() => {
    if (!hasUser) refreshCurrentUser();
  }, [hasUser, refreshCurrentUser]);

  // Window focus: re-check at most every USER_REFRESH_INTERVAL_MS
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastFetchedAtRef.current >= USER_REFRESH_INTERVAL_MS) {
        refreshCurrentUser();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshCurrentUser]);

  return (
    <>
      {/* Only this small component re-renders when a request starts/finishes */}
      <GlobalLoadingOverlay />
      <Routes>
        <Route
          path="*"
          element={
            token ? (
              <MasterLayout />
            ) : (
              <Navigate to="/admin/sign-in" replace />
            )
          }
        />
      </Routes>
    </>
  );
}
