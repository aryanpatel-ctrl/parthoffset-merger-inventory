import React, { createContext, useContext, useState, useCallback, useMemo } from "react";
import { FRONTEND_PERMISSION_MAP } from "../../config/permissions";

// The user document is plain JSON from the API, so comparing its serialised form is enough
// (and keeps lodash out of the entry chunk)
const sameUser = (a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

// Same permissions in any order -> keep the previous array so consumers don't re-render
const samePermissions = (a, b) => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((p) => set.has(p));
};

// Create a context to store the user document
const UserContext = createContext();

const LEGACY_PERMISSION_BASE_MAP = {
  art_work: "artWork",
  art_work_report: "artWorkReport",
  audit_logs: "deletelogs",
  category_paper_type: "category",
  coating_plate: "coatingPlate",
  coating_plate_report: "coatingPlateReport",
  die_drawing: "dieDrawing",
  die_drawing_report: "dieDrawingReport",
  emboss_block: "embossBlock",
  foils_blocks: "foilsBlock",
  goods_receipt_grn: "grn",
  ink_and_chemical: "inkAndChemical",
  inventory_dashboard: "inventoryDashboard",
  inventory_tracking: "inventoryStock",
  job_card: "jobcardgenerate",
  job_card_scheduling: "jobcardgenerate",
  job_sheet_preparation: "jobSheetPreparation",
  job_work_inward: "jobWorkInward",
  job_work_outward: "jobWorkOutward",
  material_issue: "materialIssue",
  material_requisition: "materialRequisition",
  offset_die: "offsetDie",
  order_received: "orderReceived",
  paper_type: "paperType",
  papertype: "paperType",
  pending_qty_report: "pendingQtyReportUpdated",
  printing_plate: "printingPlate",
  printing_plate_report: "printingPlateReport",
  purchase_order: "purchaseOrder",
  sales_order_booking: "salesOrderBooking",
  sales_order_booking_report: "salesOrderBookingReport",
  vendor_rfq: "vendorRFQ",
};

const PERMISSION_ACTIONS = ["read", "create", "update", "delete", "approve", "adjust", "post", "receive", "close"];

const toCamelCase = (value = "") =>
  value.replace(/_([a-z])/g, (_, char) => char.toUpperCase());

const getLegacyPermissionVariants = (permission) => {
  if (typeof permission !== "string" || !permission.includes("_")) return [];

  const parts = permission.split("_");
  const action = parts[parts.length - 1];
  if (!PERMISSION_ACTIONS.includes(action)) return [];

  const legacyBase = parts.slice(0, -1).join("_").toLowerCase();
  const canonicalBase = LEGACY_PERMISSION_BASE_MAP[legacyBase] || toCamelCase(legacyBase);
  const variants = new Set([`${canonicalBase}_${action}`]);

  if (canonicalBase === "orderReceived") {
    variants.add(`orderreceivedreport_${action}`);
  }

  if (canonicalBase === "deletelogs") {
    variants.add(`deleteLogs_${action}`);
  }

  if (canonicalBase === "pendingQtyReportUpdated") {
    variants.add(`pendingQty_${action}`);
  }

  return Array.from(variants);
};

const buildNormalizedPermissionList = (rawPermissions = []) => {
  const normalized = new Set();

  Object.entries(FRONTEND_PERMISSION_MAP).forEach(([frontendPermission, canonicalPermission]) => {
    if (rawPermissions.includes(frontendPermission) || rawPermissions.includes(canonicalPermission)) {
      normalized.add(frontendPermission);
      normalized.add(canonicalPermission);
    }
  });

  rawPermissions.forEach((perm) => {
    if (typeof perm === "string") {
      normalized.add(perm);
      const lower = perm.toLowerCase().trim();
      if (lower === "papertype" || lower === "paper_type") {
        [
          "paperType", "paperType_read", "paperType_create", "paperType_update", "paperType_delete",
          "papertype", "papertype_read", "papertype_create", "papertype_update", "papertype_delete",
          "Papertype", "Papertype_read", "Papertype_create", "Papertype_update", "Papertype_delete",
        ].forEach((p) => normalized.add(p));
      } else if (lower.startsWith("papertype_") || lower.startsWith("paper_type_")) {
        const action = lower.split("_").pop();
        [
          `paperType_${action}`,
          `papertype_${action}`,
          `Papertype_${action}`,
          `paper_type_${action}`,
        ].forEach((p) => normalized.add(p));
      }
      if (!perm.includes("_")) {
        normalized.add(`${perm}_read`);
      }
      getLegacyPermissionVariants(perm).forEach((variant) => normalized.add(variant));
    }
  });

  return Array.from(normalized);
};

// Custom hook to access the user document from the context
export const useUser = () => useContext(UserContext);

// Provider component to wrap the application and provide the user document
export const UserProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [permission, setPermission] = useState(null);

  // Impersonation state ─────────────────────────────────────────────────────
  // Stores { adminToken, adminUser } while impersonating; null otherwise.
  const [impersonationMeta, setImpersonationMeta] = useState(null);

  const updateUser = useCallback((newUser) => {
    // The current-user refresh returns the same document most of the time: keep the old
    // reference when nothing changed so the whole app doesn't re-render
    setUser((prev) => (sameUser(prev, newUser) ? prev : newUser));

    // Preferred path: backend already provides a flattened, effective permission list.
    // Using this avoids UI issues when roles are not populated on some responses.
    if (newUser && Array.isArray(newUser.permissions)) {
      const normalizedPermissions = buildNormalizedPermissionList(newUser.permissions.filter((p) => typeof p === "string"));
      setPermission((prev) => (samePermissions(prev, normalizedPermissions) ? prev : normalizedPermissions));
      return;
    }

    if (newUser && newUser.roles && Array.isArray(newUser.roles)) {
      // Extract all permission strings from all roles
      let allPermissions = new Set();

      // 1. Gather from roles
      newUser.roles.forEach((role) => {
        // Handle case where role is a string (ID) and not populated
        if (typeof role === "string") {
          console.warn(`[UserContext] Warning: Role ID ${role} is NOT populated. Permissions from this role will be missing in UI.`);
          return;
        }

        if (role && role.permissions && Array.isArray(role.permissions)) {
          role.permissions.forEach((perm) => {
            if (typeof perm === "string") {
              allPermissions.add(perm);
            }
          });
        }
      });

      // 2. Add extra user-specific permissions
      if (newUser.extraPermissions && Array.isArray(newUser.extraPermissions)) {
        newUser.extraPermissions.forEach((perm) => {
          if (typeof perm === "string") {
            allPermissions.add(perm);
          }
        });
      }

      // 3. Remove revoked permissions
      if (newUser.revokedPermissions && Array.isArray(newUser.revokedPermissions)) {
        newUser.revokedPermissions.forEach((perm) => {
          if (typeof perm === "string") {
            allPermissions.delete(perm);
          }
        });
      }

      // Convert Set to array
      const uniquePermissions = buildNormalizedPermissionList(Array.from(allPermissions));
      setPermission((prev) => (samePermissions(prev, uniquePermissions) ? prev : uniquePermissions));
    }
  }, []);

  // Wipe user + permissions back to null (used when exiting impersonation
  // so that AdminProtectedRoute waits for a fresh CURRENTUSER fetch rather
  // than immediately evaluating stale, impersonated permissions).
  const resetUser = useCallback(() => {
    setUser(null);
    setPermission(null);
  }, []);

  /**
   * Switch into an impersonated session.
   * Saves the original admin token to localStorage under "admin_accessToken_original"
   * and replaces the active token with the impersonation token.
   *
   * @param {string}  impersonationToken  - The new JWT for the target user
   * @param {object}  impersonatedUser    - Target user data (may be null during rehydration)
   * @param {object}  adminUser           - { _id, name } of the requesting admin
   * @param {boolean} skipTokenSwap       - Pass true when rehydrating from localStorage on reload
   */
  const startImpersonation = useCallback(
    (impersonationToken, impersonatedUser, adminUser, skipTokenSwap = false) => {
      if (!skipTokenSwap) {
        // 1. Persist original admin token so we can restore it later
        const originalToken = localStorage.getItem("admin_accessToken");
        localStorage.setItem("admin_accessToken_original", originalToken);
        localStorage.setItem("admin_impersonation_admin", JSON.stringify(adminUser));

        // 2. Swap active token
        localStorage.setItem("admin_accessToken", impersonationToken);
      }

      // 3. Store meta for the banner
      setImpersonationMeta({ adminUser });

      // 4. Update user context only if we have the user data
      if (impersonatedUser) {
        updateUser(impersonatedUser);
      }
    },
    [updateUser]
  );

  /**
   * Exit impersonation and restore the original admin session.
   * @param {function} [navigateFn] - optional react-router navigate fn; if
   *   provided we do a client-side navigation instead of a full reload.
   */
  const exitImpersonation = useCallback((navigateFn) => {
    const originalToken = localStorage.getItem("admin_accessToken_original");

    // 1. Restore original admin token
    if (originalToken) {
      localStorage.setItem("admin_accessToken", originalToken);
    }

    // 2. Clean up impersonation keys
    localStorage.removeItem("admin_accessToken_original");
    localStorage.removeItem("admin_impersonation_admin");

    // 3. Mark that we just exited impersonation so App.jsx doesn't
    //    accidentally clear localStorage if CURRENTUSER hasn't resolved yet.
    localStorage.setItem("admin_just_exited_impersonation", "1");

    // 4. Reset user + permissions to null so AdminProtectedRoute shows a
    //    spinner instead of evaluating the impersonated user's stale permissions.
    setImpersonationMeta(null);
    setUser(null);
    setPermission(null);

    // 5. Navigate back to the Users list
    if (typeof navigateFn === "function") {
      navigateFn("/admin/user", { replace: true });
    } else {
      window.location.href = "/admin/user";
    }
  }, []);

  // Owner 2026-11-21: the server says who is Super Admin (its system role), never a role name typed here
  const isSuperAdmin = useMemo(() => !!user?.isSuperAdmin || !!user?.roles?.some((role) => typeof role === "object" && role?.isSuperAdmin), [user]);

  const isImpersonating = !!impersonationMeta;

  // Built once per permission change: O(1) lookups for routes / sidebar instead of scanning the array.
  // permissionSet is exact-case; lowerPermissionSet is for case-insensitive module checks.
  const permissionSet = useMemo(() => new Set(permission || []), [permission]);
  const lowerPermissionSet = useMemo(
    () => new Set((permission || []).map((p) => p.toLowerCase())),
    [permission]
  );

  const value = useMemo(
    () => ({
      user,
      updateUser,
      resetUser,
      permission,
      permissionSet,
      lowerPermissionSet,
      isSuperAdmin,
      isImpersonating,
      impersonationMeta,
      startImpersonation,
      exitImpersonation,
    }),
    [user, updateUser, resetUser, permission, permissionSet, lowerPermissionSet, isSuperAdmin, isImpersonating, impersonationMeta, startImpersonation, exitImpersonation]
  );

  return (
    <UserContext.Provider value={value}>
      {children}
    </UserContext.Provider>
  );
};
