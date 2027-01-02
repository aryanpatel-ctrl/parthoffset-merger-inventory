import { FiBriefcase, FiCheckSquare, FiClipboard, FiClock, FiShield, FiColumns, FiLayers, FiPackage, FiPieChart, FiRefreshCw, FiTool, FiTrash2, FiTruck, FiXCircle } from "react-icons/fi";

/**
 * The Manufacturing menu (owner 2026-12-24): every screen of the Job Sheet → Shop Floor flow, in the flow's order
 * (Job_Sheet_to_Shop_Floor_Flow.pdf). One list feeds the sidebar and the routes, so a page built later only needs
 * `built: true` and its own route; until then its link opens the Coming soon page with what it will do.
 *
 *   icon   its picture in the sidebar, a different one for each page
 *   slug   the link under /manufacturing/ (a built page keeps its own link)
 *   step   the flow step it belongs to, as the coming-soon page shows it
 *   does   one line: what the page will do
 */
export const MANUFACTURING_STEPS = [
  { name: "Job Plans", icon: FiClipboard, link: "/job-plan", built: true, step: 1, does: "The route, materials and tools of a Job Sheet, frozen before production." },
  { name: "Work Orders", icon: FiBriefcase, link: "/work-order", built: true, step: 2, does: "One work order a frozen Job Plan, with one process order a route step and one material request." },
  { name: "Tooling Requests", icon: FiTool, link: "/work-order/tooling-requests", built: true, step: 2, does: "Plates and dies the work order needs that are not ready yet." },
  // The Schedule Board is merged into the Shop Floor (owner 2026-12-25): one board from placing to finished
  { name: "Shop Floor", icon: FiColumns, link: "/manufacturing/shop-floor", built: true, step: 3, does: "Each work order's operations in sequence: place on a machine and shift, release, ask for material, then start, record and finish." },
  { name: "Work in Process", icon: FiLayers, link: "/manufacturing/wip", built: true, step: 3, does: "What lies between the steps now: waiting before each process, with QC, at each job worker." },
  { name: "Material Issue", icon: FiPackage, link: "/manufacturing/material-issue", built: true, step: 4, does: "The store issues the reserved material of a released work order to the floor." },
  { name: "In-process QC", icon: FiCheckSquare, link: "/manufacturing/in-process-qc", built: true, step: 6, does: "Check each operation's output before it moves to the next step." },
  { name: "Job Work", icon: FiTruck, link: "/manufacturing/job-work", built: true, step: 7, does: "Operations sent to a job worker: the challan out and the receipt back." },
  { name: "CAPA", icon: FiShield, link: "/manufacturing/capa", built: true, step: 6, does: "Corrective and preventive action on a QC rejection or a complaint: cause, actions, owner, due, checked." },
  { name: "Downtime", icon: FiClock, link: "/manufacturing/downtime", built: true, step: 8, does: "Why a machine stopped, how long, and what it held up." },
  { name: "Planned Maintenance", icon: FiTool, link: "/manufacturing/maintenance", built: true, step: 8, does: "The time a machine is kept free for its maintenance: no card is placed on it then." },
  { name: "Rejected Goods", icon: FiXCircle, link: "/manufacturing/rejected-goods", built: true, step: 9, does: "Finished pieces a customer sent back or Final QC rejected: good again, rework or scrap." },
  { name: "Reusable Waste", icon: FiRefreshCw, link: "/manufacturing/reusable-waste", built: true, step: 9, does: "Waste sheets still good for a machine's setting: what each process made, what Make Readies used, what is there now." },
  { name: "Scrap Yard", icon: FiTrash2, link: "/manufacturing/scrap", built: true, step: 9, does: "Scrap as stock: declared by weight into the scrap yard, what is in it now, and its sales." },
  { name: "Time and Waste", icon: FiPieChart, link: "/manufacturing/time-report", built: true, step: 9, does: "Make Ready, Production and waiting time, setup sheets, sorting and scrap, by process, machine and operator." },
];

export const manufacturingLink = (s) => s.link || `/manufacturing/${s.slug}`;

export const comingSoonStep = (slug) => MANUFACTURING_STEPS.find((s) => s.slug === slug && !s.built);
