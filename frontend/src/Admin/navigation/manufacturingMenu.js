/**
 * The Manufacturing part of the sidebar, in the owner's final form (2026-11-17): the stages of the work in their order,
 * numbered (ERPNext: Work Order → issue material → shop floor → finish → close). The documents keep the factory's
 * names (Job Card, Operation Card).
 *   Home                    every job by its stage, with its next step
 *   1 Production Planning   each job's operations, machines, operators and tools; its MR (owner 2026-11-19)
 *   2 Work Orders           every Job Card from submit to close
 *   3 Issue Material        the jobs whose material the store still has to send
 *   4 Shop Floor            each step's card, the machines' screens, the floor, stops, work sent outside
 *   5 Finish & Quality      the receipts of finished pieces and their checks
 *   6 Close-out             leftovers to send back, the scrap yard
 *   Machine Planning, Reports, Setup (machines and what manufacturing runs on; was under Master and Settings)
 * Each link is shown only when the user holds the permission its route needs (inventoryMenu.js permittedItems).
 */
import {
  FiActivity, FiCalendar, FiCheckSquare, FiClipboard, FiCornerDownLeft, FiFileText, FiHome, FiLayers, FiMonitor, FiPackage, FiSettings, FiSlash, FiTool, FiTrash2, FiTruck,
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
    {
      folder: "4 Shop Floor",
      icon: FiTool,
      items: [
        { link: "/manufacturing/operation-cards", name: "Operation Cards", icon: FiClipboard },
        { link: "/manufacturing/machines", name: "Machine Screen", icon: FiMonitor },
        { link: "/manufacturing/downtime", name: "Downtime", icon: FiSlash },
        { link: "/manufacturing/job-work", name: "Job Work", icon: FiCornerDownLeft },
      ],
    },
    {
      folder: "5 Finish & Quality",
      icon: FiCheckSquare,
      items: [
        { link: "/manufacturing/receipts", name: "Production Receipts", icon: FiPackage },
        { link: "/manufacturing/quality", name: "FG Quality Checks", icon: FiCheckSquare },
      ],
    },
    {
      folder: "6 Close-out",
      icon: FiTrash2,
      items: [
        { link: "/manufacturing/leftovers", name: "Leftovers to Return", icon: FiCornerDownLeft },
        { link: "/manufacturing/scrap", name: "Scrap Yard", icon: FiTrash2 },
      ],
    },
    { link: "/manufacturing/planning", name: "Machine Planning", icon: FiCalendar },
    // Its page lists every report, Downtime Analysis among them
    { link: "/manufacturing/reports", name: "Reports", icon: FiFileText },
    {
      folder: "Setup",
      icon: FiSettings,
      // Owner 2026-11-19: the masters (Machines, Process Master, Tools, Employees) are in Master; here only what
      // manufacturing runs by: each category's process route, the shifts, the reasons, the QC check lists
      items: [
        { link: "/routings", name: "Process Route", icon: FiLayers },
        { link: "/shifts", name: "Shifts", icon: FiCalendar },
        { link: "/reasons", name: "Reasons", icon: FiClipboard },
        { link: "/manufacturing/qc-check-lists", name: "QC Check Lists", icon: FiCheckSquare },
      ],
    },
  ],
};

/** The section for the sidebar, or none when the user may open none of its pages */
export const manufacturingSections = ({ permissionSet, isSuperAdmin }) => {
  const subComponents = permittedItems(MANUFACTURING_SECTION.items, permissionSet, isSuperAdmin);
  return subComponents.length ? [{ name: MANUFACTURING_SECTION.name, icon: MANUFACTURING_SECTION.icon, link: "/admin", subComponents }] : [];
};
