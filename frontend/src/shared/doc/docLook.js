import { createContext, useContext } from "react";

/**
 * Which look a document page has: "erp" (ERPNext's desk, copied exactly: shared/erp/ErpFormPage.jsx) or the older
 * page look. The page's parts (fields, sections, items grid, status pill) read it, so one page moves to the ERPNext
 * look without changing the others (owner 2026-11-16: one page at a time, the Review page first)
 */
export const DocLookContext = createContext("default");
export const useDocLook = () => useContext(DocLookContext);
export const useErpLook = () => useContext(DocLookContext) === "erp";
