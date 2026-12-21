/**
 * The inventory part of the sidebar: three sections in the order the work happens.
 *   Inventory  buying (demand → order), receiving (gate → GRN); folder Quality Inspection (QC, return, debit note)
 *   Stores     what the store does with the stock (issue, move, correct)
 *   Stock      where the stock stands (balance, ledger, ageing, quarantine, ledger check)
 * Like ERPNext, the daily documents are on the list and the occasional ones sit in a folder that opens by itself
 * when one of its pages is open.
 * Job Work (outward / inward) stays in Manufacturing.
 * Each link is shown only when the user holds the permission its route needs (the same check the page makes), so
 * a visible link never opens a "forbidden" page; a section with no permitted page is not shown. Labels follow
 * the page titles in routesRegistry.js.
 */
import {
  FiAlertTriangle, FiBox, FiCheckCircle, FiCheckSquare, FiClock, FiCornerDownLeft, FiCreditCard,
  FiEdit3, FiFileText, FiLayers, FiLogIn, FiMail, FiShield, FiRepeat, FiShoppingCart, FiTruck, FiArchive, FiColumns, FiGitBranch,
} from "react-icons/fi";
import { BiPackage, BiSolidObjectsHorizontalLeft } from "react-icons/bi";
import { routeForLink } from "../routesRegistry";

export const INVENTORY_SECTIONS = [
  {
    name: "Inventory",
    icon: BiPackage,
    items: [
      { link: "/inventory/dashboard", name: "Dashboard", icon: BiSolidObjectsHorizontalLeft },
      // buying: one MR page (owner 2026-11-11), every MR, a Job Card's (its Create MR) and one made here; then its review
      { link: "/inventory/material-requisition", name: "Material Requisition (MR)", icon: FiFileText },
      { link: "/inventory/review", name: "Review", icon: FiCheckSquare },
      { link: "/inventory/vendor-rfq", name: "Vendor RFQ", icon: FiMail },
      // the reviewer compares the RFQ's quotes (frozen when sent), selects the supplier and sends for PO
      { link: "/inventory/quotation-review", name: "Quotation Review", icon: FiColumns },
      { link: "/inventory/purchase-order", name: "Purchase Order", icon: FiShoppingCart },
      // receiving
      { link: "/inventory/gate-entry", name: "Gate Entry", icon: FiLogIn },
      { link: "/inventory/grn", name: "Goods Receipt (GRN)", icon: FiBox },
      // the inspection and what follows a rejection: the return to the supplier, then a replacement or a debit note
      {
        folder: "Quality Inspection",
        icon: FiShield,
        items: [
          { link: "/inventory/quality-check", name: "Quality Check", icon: FiCheckSquare },
          { link: "/inventory/purchase-return", name: "Purchase Return", icon: FiCornerDownLeft },
          { link: "/inventory/debit-note", name: "Debit Note", icon: FiCreditCard },
        ],
      },
      // Setup (Supplier Terms: MOQ, pack size, rate contracts) is hidden from the sidebar for now (user decision
      // 2026-10-21); the page and its rules stay. To show it again add a "Setup" folder here with
      // { link: "/inventory/supplier-terms", name: "Supplier Terms" }
    ],
  },
  {
    name: "Stores",
    icon: FiArchive,
    items: [
      { link: "/inventory/stock-transfer", name: "Stock Transfer", icon: FiRepeat },
      { link: "/inventory/stock-entry", name: "Stock Entry", icon: FiLayers },
      { link: "/inventory/stock-adjustment", name: "Stock Reconciliation", icon: FiEdit3 },
    ],
  },
  {
    name: "Stock",
    icon: FiLayers,
    items: [
      { link: "/manufacturing/tracking", name: "Stock Balance", icon: FiLayers },
      { link: "/inventory/stock-projected-qty", name: "Stock Projected Qty", icon: FiLayers },
      { link: "/inventory/stock-aging", name: "Stock Aging", icon: FiClock },
      { link: "/inventory/batch-trace", name: "Batch Trace", icon: FiGitBranch },
      // Owner 2026-12-21 (plan.txt step 25): material lots found bad, held wherever they are
      { link: "/inventory/quality-hold", name: "Quality Holds", icon: FiAlertTriangle },
      { link: "/inventory/quarantine", name: "Quarantine", icon: FiAlertTriangle },
      // Owner 2026-12-02 (ERPNext: finished goods and scrap are stock in their warehouses, no Close-out section):
      // the finished goods store by order, and the scrap yard with its sales
      { link: "/manufacturing/fg-stock", name: "Finished Goods Stock", icon: FiLayers },
      { link: "/manufacturing/scrap", name: "Scrap Yard", icon: FiLayers },
      { link: "/inventory/stock-reconcile", name: "Ledger Check", icon: FiCheckCircle },
    ],
  },
];

const allowed = (permission, permissionSet, isSuperAdmin) => {
  if (isSuperAdmin || !permission) return true;
  const list = Array.isArray(permission) ? permission : [permission];
  return list.some((p) => permissionSet.has(p));
};

/**
 * @param {{ permissionSet: Set<string>, isSuperAdmin: boolean }} user
 * @returns {Array<{ name, icon, link, subComponents }>} the sections (with at least one permitted page) for the sidebar
 */
/** Links the user may open; a folder with none left is dropped */
export const permittedItems = (items, permissionSet, isSuperAdmin) => items
  .map((item) => {
    if (item.folder) {
      const children = permittedItems(item.items, permissionSet, isSuperAdmin);
      return children.length ? { name: item.folder, icon: item.icon, link: "/admin", subComponents: children } : null;
    }
    const route = routeForLink(item.link);
    return route && allowed(route.permission, permissionSet, isSuperAdmin) ? { name: item.name || route.title, icon: item.icon, link: item.link, ...(item.badge ? { badge: item.badge } : {}) } : null;
  })
  .filter(Boolean);

/**
 * @param {{ permissionSet: Set<string>, isSuperAdmin: boolean }} user
 * @returns {Array<{ name, icon, link, subComponents }>} the sections (with at least one permitted page) for the sidebar
 */
export const inventorySections = ({ permissionSet, isSuperAdmin }) => INVENTORY_SECTIONS
  .map((section) => ({ name: section.name, icon: section.icon, link: "/admin", subComponents: permittedItems(section.items, permissionSet, isSuperAdmin) }))
  .filter((section) => section.subComponents.length > 0);

const linksOf = (items) => items.flatMap((i) => (i.folder ? linksOf(i.items) : [i.link]));
export const INVENTORY_MENU_LINKS = INVENTORY_SECTIONS.flatMap((s) => linksOf(s.items));
