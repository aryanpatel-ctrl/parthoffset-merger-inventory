/**
 * The Manufacturing part of the sidebar, in the owner's final form (2026-11-17): the stages of the work in their order,
 * numbered (ERPNext: Work Order → issue material → shop floor → finish → close). The documents keep the factory's
 * names (Job Card, Operation Card).
 *   Home                    every job by its stage, with its next step
 *   1 Production Planning   each job's operations, machines, operators and tools; its MR (owner 2026-11-19)
 *   2 Work Orders           every Job Card from submit to close
 *   3 Issue Material        the jobs whose material the store still has to send
 *   4 Shop Floor            the jobs on the floor: each job's operations, their machine console, downtime, job work
 *   Subcontracting          outside work as ERPNext's: Order, Transfer Material, Receipt (owner 2026-12-02)
 *   5 Finish & Quality      the receipts of finished pieces and their checks
 *   Reports                 one page, the report picked on top (Machine and Material Planning among them)
 * Owner 2026-12-02, as ERPNext: no Close-out section (Return Components is the Work Order's button; finished goods and
 * scrap are under Stock); the Setup folder is hidden
 * Each link is shown only when the user holds the permission its route needs (inventoryMenu.js permittedItems).
 */
import {
  FiActivity, FiAlertTriangle, FiCalendar, FiCheckSquare, FiClipboard, FiCornerDownLeft, FiFileText, FiHome, FiLayers, FiPackage, FiSettings, FiTool, FiTrash2, FiTruck,
} from "react-icons/fi";
import { MdPrecisionManufacturing } from "react-icons/md";
import { permittedItems } from "./inventoryMenu";

export const MANUFACTURING_SECTION = {
  name: "Manufacturing",
  icon: MdPrecisionManufacturing,
  items: [
    { link: "/manufacturing/home", name: "Home", icon: FiHome },
    // Owner 2026-11-19: Job Card Scheduling became Production Planning, the first stage (the job's operations, machines,
    // operators and tools; its MR made there)
    { link: "/manufacturing/production-planning", name: "1 Production Planning", icon: FiClipboard },
    { link: "/manufacturing/jobs", name: "2 Work Orders", icon: FiActivity },
    { link: "/inventory/material-issue", name: "3 Issue Material", icon: FiTruck },
    // Owner 2026-11-21: one page, no folder: the jobs on the floor, each job's operations and their machine console (its
    // Downtime list is a button on it; job work is the Subcontracting folder below; the Machine Screen is off the menu for now)
    { link: "/manufacturing/shop-floor", name: "4 Shop Floor", icon: FiTool },
    // Owner 2026-12-14 (the final flow): each step's output waits for QC (IPQC Requests), then goes on (WIP Transfers)
    { link: "/manufacturing/ipqc-requests", name: "IPQC Requests", icon: FiCheckSquare },
    { link: "/manufacturing/wip-transfers", name: "WIP Transfers", icon: FiTruck },
    // ERPNext's Plant Floor (Phase 2): every workstation's status (Production, Idle, Off, Problem, Maintenance, Setup)
    { link: "/manufacturing/machines", name: "Plant Floor", icon: FiLayers },
    // Owner 2026-12-02: outside work as ERPNext's subcontracting, in the order of the work (short names: the folder says
    // Subcontracting; Transfer Material is ERPNext's button that makes the Send to Subcontractor challan)
    {
      folder: "Subcontracting",
      icon: FiTruck,
      items: [
        { link: "/manufacturing/subcontracting-order", name: "Order", icon: FiClipboard },
        { link: "/manufacturing/job-work", name: "Transfer Material", icon: FiTruck },
        { link: "/manufacturing/subcontracting-receipt", name: "Receipt", icon: FiPackage },
        // Owner 2026-12-13: what a job worker lost (a receipt's Short), claimed and settled
        { link: "/manufacturing/loss-claim", name: "Loss Claims", icon: FiAlertTriangle },
      ],
    },
    {
      folder: "5 Finish & Quality",
      icon: FiCheckSquare,
      items: [
        { link: "/manufacturing/receipts", name: "Production Receipts", icon: FiPackage },
        { link: "/manufacturing/quality", name: "FG Quality Checks", icon: FiCheckSquare },
        // Owner 2026-12-04: what came back from job workers waits here for its Quality check (the receipt only counts)
        { link: "/manufacturing/job-work-qc", name: "Job Work QC", icon: FiCheckSquare },
        // Owner 2026-12-04: what QC rejected, decided as rework, scrap or waste
        { link: "/manufacturing/rejection-note", name: "Rejection Notes", icon: FiCornerDownLeft },
      ],
    },
    // Owner 2026-12-02: one Reports page, its report picked at the top (Machine Planning and Material Planning among them)
    { link: "/manufacturing/reports", name: "Reports", icon: FiFileText },
    // Owner 2026-12-02: the Setup folder (Process Route, Shifts, Reasons, QC Check Lists) is hidden from the sidebar;
    // its pages stay at their addresses
  ],
};

/** The section for the sidebar, or none when the user may open none of its pages */
export const manufacturingSections = ({ permissionSet, isSuperAdmin }) => {
  const subComponents = permittedItems(MANUFACTURING_SECTION.items, permissionSet, isSuperAdmin);
  return subComponents.length ? [{ name: MANUFACTURING_SECTION.name, icon: MANUFACTURING_SECTION.icon, link: "/admin", subComponents }] : [];
};
