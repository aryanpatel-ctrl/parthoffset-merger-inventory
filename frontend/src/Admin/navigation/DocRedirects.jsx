import { Navigate, useLocation, useParams } from "react-router-dom";

/**
 * Old URLs of a doctype that moved to its document page (UI standard: one URL per document):
 *   <base>/create   -> <base>/new        (query kept, e.g. ?jobCardId=)
 *   <base>/edit/:id -> <base>/:id
 * Used by the route registry (inventoryDoc with docPage: true). `?viewId=` on the list is redirected by the list page.
 */
/** A page that moved: its old address goes to its new one (the search kept) */
export const redirectTo = (to) => {
  function RedirectTo() {
    const { search } = useLocation();
    return <Navigate to={`/admin${to}${search}`} replace />;
  }
  return RedirectTo;
};

export const redirectToNew = (base) => {
  function RedirectToNew() {
    const { search } = useLocation();
    return <Navigate to={`/admin${base}/new${search}`} replace />;
  }
  return RedirectToNew;
};

export const redirectToDoc = (base) => {
  function RedirectToDoc() {
    const { id } = useParams();
    const { search } = useLocation();
    return <Navigate to={`/admin${base}/${id}${search}`} replace />;
  }
  return RedirectToDoc;
};

/**
 * <base>/edit/:id -> <base>/:id?edit=1: a doctype whose document page edits in place (Purchase Order) opens
 * straight in edit mode from the old edit links (list pencil, Amend, supplier panel); other query params are kept
 */
export const redirectToDocEdit = (base) => {
  function RedirectToDocEdit() {
    const { id } = useParams();
    const { search } = useLocation();
    const params = new URLSearchParams(search);
    params.set("edit", "1");
    return <Navigate to={`/admin${base}/${id}?${params}`} replace />;
  }
  return RedirectToDocEdit;
};
