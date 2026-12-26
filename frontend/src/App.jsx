import { Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import AppRoutes from "./App.Routes";
import { default as AdminApp } from "./Admin/App.jsx";
// Auth pages (and the public artwork approval page) are lazy-loaded like every other page.
// MasterContextProvider wraps the whole app once, in main.jsx.
import {
  Signin,
  ForgotPassword,
  ResetPassword,
  ArtWorkApprovalPage,
  SupplierQuotePage,
  SupplierPoPage,
  VendorStepPage,
  OperatorPage,
  FullPageLoader,
} from "./Admin/utils/lazyLoad.jsx";
import ErrorBoundary from "./components/feedback/ErrorBoundary";
import { NavigationPendingProvider } from "./Admin/navigation/NavigationPending";

// No useLocation here: App does not re-render on every navigation (the routes below match by
// themselves; pages read the location where they need it)
function App() {
  // Root boundary: anything outside a page (shell, auth pages) shows "Something went wrong" with
  // Reload instead of a white screen. Admin pages have their own boundary inside MasterLayout.
  return (
    <ErrorBoundary fullPage>
    <NavigationPendingProvider>
    {/* One Suspense for the lazy auth pages; admin pages have their own inside MasterLayout */}
    <Suspense fallback={<FullPageLoader />}>
    <Routes>
      <Route path="/admin/sign-in" element={<Signin />} />
      <Route path="/admin/forgotpassword" element={<ForgotPassword />} />
      <Route
        path="/admin/resetpassword/:token"
        element={<ResetPassword />}
      />
      <Route
        path="/admin/production/art-work/preview/:id"
        element={<ArtWorkApprovalPage />}
      />
      <Route
        path="/admin/*"
        element={<AdminApp />}
      />
      <Route
        path="/public/art-work/approval/:id"
        element={<ArtWorkApprovalPage />}
      />
      {/* The supplier's quote page: the RFQ email / WhatsApp link opens it directly, no sign-in */}
      <Route path="/public/supplier-quote/:company/:token" element={<SupplierQuotePage />} />
      {/* The same page at the address the approved WhatsApp button opens (…/vendor-quote/<company>/<token>) */}
      <Route path="/vendor-quote/:company/:token" element={<SupplierQuotePage />} />
      {/* The supplier's PO page: the PO email / WhatsApp / copied link opens it directly, no sign-in (2026-11-28: it was missing) */}
      <Route path="/public/purchase-order/:company/:token" element={<SupplierPoPage />} />
      {/* The same page at the address the WhatsApp PO message opens (…/vendor-po/<company>/<token>) */}
      <Route path="/vendor-po/:company/:token" element={<SupplierPoPage />} />
      {/* The tooling vendor's page for a plate, die drawing, foils or emboss step: the "Send to vendor" email's link (2026-12-24: it was missing) */}
      <Route path="/public/process-step/:company/:token" element={<VendorStepPage />} />
      {/* A factory operator's one personal link (owner 2026-12-26): the job they have now, Start / Pause / Finish / Help, no sign-in */}
      <Route path="/operator/:company/:token" element={<OperatorPage />} />
      <Route path="*" element={<AppRoutes />} />
    </Routes>
    </Suspense>
    </NavigationPendingProvider>
    </ErrorBoundary>
  );
}

export default App;
