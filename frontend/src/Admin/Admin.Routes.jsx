import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import "./Admin.css";

// Every page is lazy-loaded (see utils/lazyLoad.jsx) and listed once in routesRegistry.js;
// MasterLayout wraps these routes in one <Suspense> + error boundary
import { ROUTES } from "./routesRegistry";
import { useQueryClient } from "@tanstack/react-query";
import { useDocLoadProblem } from "../api/query/hooks";
import DocNotFound from "../shared/doc/DocNotFound";
import * as P from "./utils/lazyLoad.jsx";
import { ForbiddenPage, NotFoundPage } from "./utils/lazyLoad.jsx";
import { RestoreListState } from "./layouts/listUrlMemory";

import { useUser } from "./context/UserContext";
import { Center, Spinner } from "@chakra-ui/react";

// Redirects old /admin/inventory/* URLs of pages that moved to the Manufacturing module
const RedirectToManufacturing = () => {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace("/admin/inventory/", "/admin/manufacturing/") + search} replace />;
};

// A role named Admin or Super Admin (TEAM: the "ADMIN_OR_SUPER_ADMIN" routes, e.g. the product-wise progress report)
const hasAdminRole = (user) =>
  !!user?.roles?.some((role) => {
    const name = typeof role === "object" ? role?.roleName : role;
    const lower = typeof name === "string" ? name.toLowerCase().trim() : "";
    return lower === "admin" || lower === "super admin";
  });

// "materialRequisition_create" -> "create"; a permission without an action suffix ("dashboard") -> ""
const FORM_ACTIONS = ["create", "update", "edit"];
const actionOf = (p) => (typeof p === "string" && p.includes("_") ? p.slice(p.lastIndexOf("_") + 1) : "");

/**
 * May the user open a route? One permission, or a list:
 * - requireAll (registry permissionAll): ALL of them (create / edit forms: read AND create / update, so a read-only
 *   person never gets a form with Save)
 * - a list naming a create / update / edit permission (TEAM rule for forms): every action named must be held, any
 *   one of the aliases of that action is enough (["orderreceivedreport_read", "orderReceived_read",
 *   "orderreceivedreport_create", "orderReceived_create"] = a read one AND a create one)
 * - otherwise any of them (list / document pages, alias lists like ["dashboard_read", "dashboard"])
 * Special values: "SUPER_ADMIN_ONLY" (Super Admin is let through before this check) and "ADMIN_OR_SUPER_ADMIN".
 */
const hasRoutePermission = (requiredPermission, permissionSet, { requireAll = false, isAdmin = false } = {}) => {
  if (!requiredPermission) return true;
  if (requiredPermission === "SUPER_ADMIN_ONLY") return false;
  if (requiredPermission === "ADMIN_OR_SUPER_ADMIN") return isAdmin;
  if (!Array.isArray(requiredPermission)) return permissionSet.has(requiredPermission);
  if (requireAll) return requiredPermission.every((p) => permissionSet.has(p));
  if (requiredPermission.some((p) => FORM_ACTIONS.includes(actionOf(p)))) {
    const byAction = new Map();
    requiredPermission.forEach((p) => {
      const action = actionOf(p);
      if (!byAction.has(action)) byAction.set(action, []);
      byAction.get(action).push(p);
    });
    return [...byAction.values()].every((aliases) => aliases.some((p) => permissionSet.has(p)));
  }
  return requiredPermission.some((p) => permissionSet.has(p));
};

const AdminProtectedRoute = ({ element, requiredPermission, requireAll = false }) => {
  const { permission, permissionSet, isSuperAdmin, user } = useUser();

  // Still loading permissions
  if (permission === null) {
    return (
      <Center h="100%">
        <Spinner size="xl" title="Checking Permissions..." />
      </Center>
    );
  }

  // Check permission (exact match, O(1) via the Set built once in UserContext). No permission
  // listed = every signed-in user.
  const hasPermission = isSuperAdmin || hasRoutePermission(requiredPermission, permissionSet, { requireAll, isAdmin: hasAdminRole(user) });

  // Permission denied: a real 403 page (it used to jump silently to the profile)
  if (!hasPermission) return <ForbiddenPage />;

  return element;
};

// "/admin" (or "/") itself: the user's home page
const HomeRedirect = () => {
  const { permission, permissionSet, isSuperAdmin } = useUser();
  if (permission === null) {
    return (
      <Center h="100%">
        <Spinner size="xl" title="Checking Permissions..." />
      </Center>
    );
  }
  const home = isSuperAdmin || permissionSet.has("dashboard_read") || permissionSet.has("dashboard") ? "/admin/dashboard" : "/admin/profile";
  return <Navigate to={home} replace />;
};

// An edit form's route (<base>/edit/:id, <base>/return/:id) whose registry entry names the document's cache key
const isEditFormRoute = (route) => !!route.doc?.key && /\/(edit|return)\/:id$/.test(route.path) && !route.docPage;
/**
 * TEAM pages that are not in routesRegistry.js (category / paper type masters, product history, the read-only
 * "view" pages, notifications, the new reports, shipping label, dispatch) and TEAM's permission changes to
 * registry routes. Same entry shape as the registry; props are passed to the page (isReadOnly view pages).
 */
const ORDER_RECEIVED_READ = ["orderreceivedreport_read", "orderReceived_read"];
const TEAM_PERMISSION_OVERRIDES = {
  "/dashboard": ["dashboard_read", "dashboard"],
};
const TEAM_ROUTES = [
  { path: "/category", component: P.Category, permission: "category_read" },
  { path: "/category/create", component: P.CategoryUpdateForm, permission: ["category_read", "category_create"] },
  { path: "/category/update/:id", component: P.CategoryUpdateForm, permission: ["category_read", "category_update"] },

  { path: "/paper-type", component: P.PaperType, permission: ["paperType_read", "papertype_read", "Papertype", "papertype"] },
  { path: "/paper-type/create", component: P.PaperTypeUpdateForm, permission: ["paperType_read", "paperType_create"] },
  { path: "/paper-type/update/:id", component: P.PaperTypeUpdateForm, permission: ["paperType_read", "paperType_update"] },

  { path: "/product-history", component: P.ProductHistory, permission: "product_read" },

  // Read-only view pages (the form opened with isReadOnly)
  { path: "/order-received/view/:id", component: P.OrderReceivedForm, permission: ORDER_RECEIVED_READ, props: { isReadOnly: true } },
  { path: "/sales-order-booking/view/:id", component: P.SalesOrderBookingUpdateForm, permission: "salesOrderBooking_read", props: { isReadOnly: true } },
  { path: "/art-work/view/:id", component: P.ArtWorkUpdateForm, permission: "artWork_read", props: { isReadOnly: true } },
  { path: "/job-sheet-preparation/view/:id", component: P.JobSheetPreparationUpdateForm, permission: "jobSheetPreparation_read", props: { isReadOnly: true } },
  { path: "/job-card-generate/view/:id", component: P.JobCardGenerateForm, permission: "jobcardgenerate_read", props: { isReadOnly: true } },

  { path: "/notifications", component: P.Notifications, permission: ["notification_read", "notification"] },

  // Reports
  { path: "/jobcardschedullingreport", component: P.JobCardSchedullingreport, permission: ["jobcardgenerate_read", "jobcardgeneratereport_read"] },
  { path: "/detailedproductwiseprogressreport", component: P.DetailedProductWiseProgressReport, permission: "ADMIN_OR_SUPER_ADMIN" },
  { path: "/detailedproductwiseprogressreport/detail", component: P.ProductDetailReport, permission: "ADMIN_OR_SUPER_ADMIN" },
  {
    path: "/reports/cancelled-records",
    component: P.CancelledRecords,
    permission: [
      "salesOrderBookingReport_read",
      "artWorkReport_read",
      "jobSheetReport_read",
      "dieDrawingReport_read",
      "foilsReport_read",
      "embossReport_read",
      "printingPlateReport_read",
      "coatingPlateReport_read",
    ],
  },

  // Shipping label + dispatch: every signed-in user (no permission listed)
  { path: "/shipping-label", component: P.ShippingLabelListing },
  { path: "/shipping-label/create", component: P.ShippingLabelForm },
  { path: "/shipping-label/edit/:id", component: P.ShippingLabelForm },
  { path: "/shipping-label/view/:id", component: P.ShippingLabelForm, props: { isReadOnly: true } },
  { path: "/dispatch", component: P.DispatchListing },
  { path: "/dispatch/create", component: P.DispatchForm },
];

const REGISTRY_PATHS = new Set(ROUTES.map((route) => route.path));
const ALL_ROUTES = [
  ...ROUTES.map((route) =>
    TEAM_PERMISSION_OVERRIDES[route.path] ? { ...route, permission: TEAM_PERMISSION_OVERRIDES[route.path] } : route
  ),
  ...TEAM_ROUTES.filter((route) => !REGISTRY_PATHS.has(route.path)),
];

const byPath = new Map(ROUTES.map((route) => [route.path, route]));

/**
 * An edit form opened with an unknown / malformed / other-type id: "<Document> not found" with Back to the list,
 * never the empty "New …" form whose Save would update a document that does not exist. The form itself loads the
 * document (its query, same cache key as the registry's doc.key); this only reads how that load ended.
 */
const EditFormGuard = ({ route, children }) => {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const key = id ? route.doc.key(id) : null;
  const { problem, error } = useDocLoadProblem(key);
  if (!problem) return children;
  const list = byPath.get(route.parent);
  // The document's name: its document page's title ("Material Issue"), else the form's ("Edit Gate Entry")
  const name = byPath.get(`${route.parent}/:id`)?.title || String(route.title || "Document").replace(/^(Edit|New) /, "");
  return (
    <DocNotFound
      name={name}
      error={error}
      backTo={route.parent ? `/admin${route.parent}` : "/admin"}
      backLabel={list?.title ? `Back to ${list.title}` : undefined}
      // Not a not-found (server down, ...): forget the failed load and mount the form again, which reloads it
      onRetry={() => queryClient.resetQueries({ queryKey: key, exact: true })}
    />
  );
};

const routeElement = (route) => {
  const Page = route.component;
  const page = isEditFormRoute(route) ? <EditFormGuard route={route}><Page {...route.props} /></EditFormGuard> : <Page {...route.props} />;
  const guarded = route.permission === undefined
    ? page
    : <AdminProtectedRoute element={page} requiredPermission={route.permission} requireAll={!!route.permissionAll} />;
  return route.list ? <RestoreListState>{guarded}</RestoreListState> : guarded;
};

export default function AdminRoutes() {
  return (
    <Routes>
      {ALL_ROUTES.map((route) => (
        <Route key={route.path} path={route.path} element={routeElement(route)} />
      ))}

      <Route index element={<HomeRedirect />} />

      {/* Module roots and moved / retired URLs */}
      <Route path="/inventory" element={<Navigate to="/admin/inventory/dashboard" replace />} />
      <Route path="/inventory/job-work-outward/*" element={<RedirectToManufacturing />} />
      <Route path="/inventory/job-work-inward/*" element={<RedirectToManufacturing />} />
      <Route path="/inventory/tracking" element={<RedirectToManufacturing />} />
      {/* Returns / debit notes are created by the GRN quality check, not by hand */}
      <Route path="/inventory/purchase-return/create" element={<Navigate to="/admin/inventory/purchase-return" replace />} />
      <Route path="/inventory/debit-note/create" element={<Navigate to="/admin/inventory/debit-note" replace />} />
      <Route path="/manufacturing" element={<Navigate to="/admin/manufacturing/job-work-outward" replace />} />

      {/* Unknown page: a real 404 (it used to jump silently to the profile) */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
