import { lazy, Suspense, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Input, Select, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, IndicatorPill } from "../../../shared/erp";
import { usePermission } from "../../../hooks/usePermission";
import ReportChart from "../components/ReportChart";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const n = (v) => (v === null || v === undefined ? "—" : formatNumber(v));
const money = (v) => (v === null || v === undefined ? "—" : formatMoney(v));
const signed = (v, fmt = formatNumber) => (v ? <Text as="span" color={v > 0 ? "indicator.red.fg" : "indicator.green.fg"}>{`${v > 0 ? "+" : "−"}${fmt(Math.abs(v))}`}</Text> : <Text as="span" color="fg.subtle">0</Text>);
const idOf = (x) => x?._id ?? x?.id ?? x;
const STATUS_WORDS = { not_started: ["Not started", "red"], in_process: ["In process", "orange"], stopped: ["Stopped", "red"], completed: ["Completed", "green"], closed: ["Closed", "gray"] };
const days = (v) => (v === null || v === undefined ? "—" : `${formatNumber(v)} ${v === 1 ? "day" : "days"}`);
const JOB_STATUSES = [["", "Every status"], ["not_started", "Not started"], ["in_process", "In process"], ["stopped", "Stopped"], ["completed", "Completed"], ["closed", "Closed"]];

/** One figure of the report's head */
function Figure({ label, value, testId }) {
  return <Box data-testid={testId}><Text fontSize="xs" color="fg.subtle">{label}</Text><Text fontSize="lg" fontWeight="semibold" color="fg.heading">{value}</Text></Box>;
}

/**
 * The reports (ERPNext's manufacturing reports): each its columns, its head figures, whether it has dates and statuses,
 * and the page a row opens
 */
const REPORTS = {
  // ERPNext's Production Planning Report (BUILD-PLAN Phase 4): per Work Order, each raw material needed against what is
  // held for it, in stock and on its way; a job short of a material shows red
  "production-planning": {
    label: "Production Planning Report", hint: "Each job in production: its raw materials needed, held, allotted and arriving",
    endpoint: "/inventory/material-planning/production-planning-report",
    shape: (raw) => ({ data: (raw.jobs ?? []).flatMap((j) => j.materials.length ? j.materials.map((m, i) => ({ ...m, _id: `${j.id}-${m.itemId}`, jobId: j.id, number: i === 0 ? j.number : "", itemName: i === 0 ? j.itemName : "", orderQty: i === 0 ? j.orderQty : null, deliveryDate: i === 0 ? j.deliveryDate : null })) : [{ _id: j.id, jobId: j.id, number: j.number, itemName: j.itemName, orderQty: j.orderQty, deliveryDate: j.deliveryDate, rawMaterialName: "No material", requiredQty: 0, allottedQty: 0, arrivalQuantity: 0 }]) }),
    open: (r) => `/admin/manufacturing/jobs/${r.jobId}`,
    figures: (d) => [["Rows", n(d.data.length)], ["Short", n(d.data.filter((r) => r.short).length)]],
    columns: [
      { key: "number", label: "Work Order", render: (r) => <Text as="span" fontWeight="medium">{r.number}</Text> },
      { key: "itemName", label: "Item", render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.itemName}</Text> },
      { key: "orderQty", label: "Qty to Produce", isNumeric: true, render: (r) => (r.orderQty === null ? "" : n(r.orderQty)) },
      { key: "deliveryDate", label: "Delivery Date", render: (r) => (r.deliveryDate ? formatDate(r.deliveryDate) : "") },
      { key: "rawMaterialName", label: "Raw Material", render: (r) => <Text as="span" color={r.short ? "indicator.red.fg" : undefined}>{`${r.rawMaterialCode ? `${r.rawMaterialCode} ` : ""}${r.rawMaterialName}`}</Text> },
      { key: "warehouse", label: "Warehouse" },
      { key: "requiredQty", label: "Required Qty", isNumeric: true, render: (r) => `${n(r.requiredQty)} ${r.uom ?? ""}` },
      { key: "allottedQty", label: "Allotted Qty", isNumeric: true, render: (r) => n(r.allottedQty) },
      { key: "expectedArrivalDate", label: "Expected Arrival Date", render: (r) => (r.expectedArrivalDate ? formatDate(r.expectedArrivalDate) : "") },
      { key: "arrivalQuantity", label: "Arrival Quantity", isNumeric: true, render: (r) => n(r.arrivalQuantity) },
    ],
  },
  // ERPNext's Work Order Stock Report: per open Work Order, how many of its required items are in stock (held for it or
  // free in its plant), how much of it can be made from that stock now, and whether it is ready to build. ERPNext reads
  // the BOM; ours reads each job's own material (its MRs)
  "work-order-stock": {
    label: "Work Order Stock Report", hint: "Each job in production: its required items in stock, what it can make now, ready to build or not",
    endpoint: "/inventory/material-planning/production-planning-report",
    shape: (raw) => ({ data: (raw.jobs ?? []).map((j) => {
      const inStock = j.materials.filter((m) => !m.short).length;
      // What the stock covers: the least share of any material's need (all of it when nothing is needed)
      const share = j.materials.length ? Math.min(...j.materials.map((m) => (m.requiredQty > 0 ? Math.min(1, m.allottedQty / m.requiredQty) : 1))) : 1;
      return { _id: j.id, jobId: j.id, number: j.number, status: j.status, itemName: j.itemName, warehouse: j.warehouse, qty: j.orderQty, reqItems: j.materials.length, inStock, buildableQty: Math.floor(j.orderQty * share), ready: inStock === j.materials.length };
    }) }),
    open: (r) => `/admin/manufacturing/jobs/${r.jobId}`,
    figures: (d) => [["Work Orders", n(d.data.length)], ["Ready to Build", n(d.data.filter((r) => r.ready).length)], ["Not ready", n(d.data.filter((r) => !r.ready).length)]],
    columns: [
      { key: "number", label: "Work Order", render: (r) => <Text as="span" fontWeight="medium">{r.number}</Text> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "itemName", label: "Item", render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{r.itemName}</Text> },
      { key: "warehouse", label: "Source Warehouse" },
      { key: "qty", label: "Qty to Produce", isNumeric: true, render: (r) => n(r.qty) },
      { key: "reqItems", label: "Required Items", isNumeric: true, render: (r) => n(r.reqItems) },
      { key: "inStock", label: "In Stock", isNumeric: true, render: (r) => n(r.inStock) },
      { key: "buildableQty", label: "Buildable Qty", isNumeric: true, render: (r) => n(r.buildableQty) },
      { key: "ready", label: "Ready to Build", render: (r) => <Text as="span" fontWeight="medium" color={r.ready ? "indicator.green.fg" : "indicator.red.fg"}>{r.ready ? "Y" : "N"}</Text> },
    ],
  },
  jobs: {
    label: "Work Order Summary", hint: "Each Work Order submitted in the days: planned and actual dates, what it made, its age", dates: true, statuses: JOB_STATUSES,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r)}`,
    figures: (d) => [["Work Orders", n(d.totals.jobs)], ["Qty to Manufacture", n(d.totals.toMake)], ["Produced Qty", n(d.totals.received)], ["Overdue", n(d.data.filter((r) => r.overdue).length)]],
    // ERPNext's Work Order Summary chart: the jobs by status
    chart: (d) => ({ title: "Jobs by status", bars: Object.entries(STATUS_WORDS).map(([k, [l, c]]) => ({ label: l, value: d.data.filter((r) => r.status === k).length, color: c })).filter((b) => b.value > 0) }),
    columns: [
      { key: "number", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{r.products}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "plannedStartDate", label: "Planned Start Date", render: (r) => (r.plannedStartDate ? formatDate(r.plannedStartDate) : "") },
      { key: "plannedEndDate", label: "Planned End Date", render: (r) => (r.plannedEndDate ? <Text as="span" color={r.overdue ? "indicator.red.fg" : undefined}>{formatDate(r.plannedEndDate)}</Text> : "") },
      { key: "actualStartDate", label: "Actual Start Date", render: (r) => (r.actualStartDate ? formatDate(r.actualStartDate) : "") },
      { key: "actualEndDate", label: "Actual End Date", render: (r) => (r.actualEndDate ? formatDate(r.actualEndDate) : "") },
      { key: "toMake", label: "To make", isNumeric: true, render: (r) => n(r.toMake) },
      { key: "received", label: "Received", isNumeric: true, render: (r) => n(r.received) },
      { key: "yieldPct", label: "Yield", isNumeric: true, render: (r) => `${r.yieldPct}%` },
      { key: "processLoss", label: "Process loss", isNumeric: true, render: (r) => (r.processLoss ? <Text as="span" color="indicator.red.fg">{n(r.processLoss)}</Text> : "") },
      { key: "age", label: "Age / lead time", isNumeric: true, render: (r) => (r.leadDays !== null && r.leadDays !== undefined ? `${days(r.leadDays)} lead` : `${days(r.ageDays)} old`) },
      { key: "qc", label: "Accepted / rejected", isNumeric: true, render: (r) => `${n(r.accepted)} / ${n(r.rejected)}` },
    ],
  },
  operations: {
    label: "Job Card Summary", hint: "Each step of the jobs submitted in the days: planned against done", dates: true,
    statuses: [["", "Every status"], ["open", "Open"], ["work_in_progress", "Work in progress"], ["on_hold", "On hold"], ["completed", "Completed"]], machines: true,
    open: (r) => `/admin/manufacturing/operation-cards/${idOf(r)}`,
    // ERPNext's Job Card Summary chart: per workstation, the minutes entered against planned
    chart: (d) => ({ title: "Minutes by workstation (entered, then planned still to come)", unit: " min", bars: Object.values(d.data.reduce((t, r) => {
      const k = r.machineName || "Outside / no machine";
      t[k] = t[k] ?? { label: k, done: 0, planned: 0 };
      t[k].done += r.minutes; t[k].planned += r.plannedMinutes;
      return t;
    }, {})).map((x) => ({ label: x.label, parts: [{ label: "Entered", value: x.done, color: "green" }, { label: "Planned, not yet", value: Math.max(0, x.planned - x.done), color: "gray" }] })) }),
    figures: (d) => [["Operation Cards", n(d.totals.cards)], ["Completed", n(d.totals.completed)], ["Planned minutes", n(d.totals.plannedMinutes)], ["Minutes entered", n(d.totals.minutes)]],
    columns: [
      { key: "number", label: "Operation Card", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{`${r.jobNumber} · step ${r.seq}`}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="operationCard" doc={r} /> },
      { key: "operation", label: "Operation" },
      { key: "machineName", label: "Workstation", render: (r) => r.machineName || "—" },
      { key: "plannedIn", label: "For quantity", isNumeric: true, render: (r) => `${n(r.plannedIn)} ${r.unitIn}` },
      { key: "good", label: "Good", isNumeric: true, render: (r) => n(r.good) },
      { key: "waste", label: "Waste (allowed)", isNumeric: true, render: (r) => `${n(r.waste)} (${n(r.allowance)})` },
      { key: "minutes", label: "Minutes (planned)", isNumeric: true, render: (r) => `${n(r.minutes)} (${n(r.plannedMinutes)})` },
    ],
  },
  waste: {
    label: "Waste vs allowance", hint: "The steps entered in the days, by workstation and operation: their waste against what they were allowed", dates: true, machines: true,
    chart: (d) => ({ title: "Waste against its allowance", bars: d.data.map((r) => ({ label: `${r.machineName} · ${r.operation}`, parts: [{ label: "Within the allowance", value: Math.min(r.waste, r.allowance), color: "yellow" }, { label: "Over it", value: r.overAllowance, color: "red" }] })) }),
    figures: (d) => [["Rows", n(d.data.length)], ["Waste", n(d.data.reduce((t, r) => t + r.waste, 0))], ["Allowed", n(d.data.reduce((t, r) => t + r.allowance, 0))], ["Over the allowance", n(d.data.reduce((t, r) => t + r.overAllowance, 0))]],
    columns: [
      { key: "machineName", label: "Workstation" },
      { key: "operation", label: "Operation" },
      { key: "cards", label: "Operation Cards", isNumeric: true, render: (r) => n(r.cards) },
      { key: "good", label: "Good", isNumeric: true, render: (r) => `${n(r.good)} ${r.unit}` },
      { key: "waste", label: "Waste", isNumeric: true, render: (r) => `${n(r.waste)} (${r.wastePct}%)` },
      { key: "allowance", label: "Allowed", isNumeric: true, render: (r) => `${n(r.allowance)} (${r.allowancePct}%)` },
      { key: "over", label: "Over", isNumeric: true, render: (r) => (r.overAllowance ? <Text as="span" color="indicator.red.fg">{n(r.overAllowance)}</Text> : "") },
      { key: "cardsOver", label: "Cards over", isNumeric: true, render: (r) => (r.cardsOver ? n(r.cardsOver) : "") },
    ],
  },
  material: {
    label: "Material planned vs used", hint: "Per job submitted in the days and item: what its submit planned and what it used", dates: true, statuses: JOB_STATUSES,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r.jobId)}`,
    figures: (d) => [["Rows", n(d.data.length)]],
    columns: [
      { key: "jobNumber", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.jobNumber}</Text>{r.noPlan && <Text fontSize="xs" color="fg.subtle">submitted before plans were kept</Text>}</> },
      { key: "itemName", label: "Item" },
      { key: "plannedQty", label: "Planned", isNumeric: true, render: (r) => `${n(r.plannedQty)} ${r.uom}` },
      { key: "usedQty", label: "Used", isNumeric: true, render: (r) => `${n(r.usedQty)} ${r.uom}` },
      { key: "varianceQty", label: "Variance", isNumeric: true, render: (r) => <>{signed(r.varianceQty)}{r.variancePct !== null && <Text as="span" fontSize="xs" color="fg.subtle">{` (${r.variancePct}%)`}</Text>}</> },
    ],
  },
  itc04: {
    label: "ITC-04 (job work)", hint: "Goods sent to job workers and received back in the days (GST ITC-04: the job worker's GSTIN, the challan, HSN, quantity, value)", dates: true,
    figures: (d) => [["Challans", n(d.totals.challans)], ["Value sent", money(d.totals.value)], ["Inwards", n(d.totals.inwards)]],
    columns: [
      { key: "challan", label: "Challan", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.challan}</Text><Text fontSize="xs" color="fg.subtle">{formatDate(r.challanDate)}</Text></> },
      { key: "jobWorker", label: "Job worker", render: (r) => <><Text fontSize="sm">{r.jobWorker}</Text><Text fontSize="xs" color="fg.subtle">{r.gstin || "unregistered"}{r.state ? ` · ${r.state}` : ""}</Text></> },
      { key: "item", label: "Description" }, { key: "hsn", label: "HSN", render: (r) => r.hsn || "—" },
      { key: "quantity", label: "Quantity", isNumeric: true, render: (r) => `${n(r.quantity)} ${r.uom}` },
      { key: "value", label: "Taxable value", isNumeric: true, render: (r) => money(r.value) },
    ],
    second: {
      title: "Received back", key: "received",
      columns: [
        { key: "challan", label: "Original challan", render: (r) => `${r.challan} · ${formatDate(r.challanDate)}` },
        { key: "jobWorker", label: "Job worker", render: (r) => `${r.jobWorker}${r.gstin ? ` · ${r.gstin}` : ""}` },
        { key: "inwardDate", label: "Received", render: (r) => `${formatDate(r.inwardDate)}${r.supplierDocNo ? ` · ${r.supplierDocNo}` : ""}` },
        { key: "item", label: "Item" },
        { key: "back", label: "Came back", isNumeric: true, render: (r) => `${n(r.back)} ${r.uom}` },
        { key: "used", label: "Used up there", isNumeric: true, render: (r) => `${n(r.used)} ${r.uom}` },
      ],
    },
  },
  loss: {
    label: "Process loss", hint: "Each job submitted in the days: the pieces its last receipt found short of what it makes", dates: true, statuses: JOB_STATUSES,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r)}`,
    figures: (d) => [["Jobs with a loss", n(d.totals.jobs)], ["Pieces lost", n(d.totals.processLoss)], ["Of what was made", `${d.totals.lossPct}%`]],
    chart: (d) => ({ title: "The largest losses (pieces)", bars: [...d.data].sort((a, b) => b.processLoss - a.processLoss).slice(0, 10).map((r) => ({ label: r.number, value: r.processLoss, color: "red" })) }),
    columns: [
      { key: "number", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{r.products}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "toMake", label: "To make", isNumeric: true, render: (r) => n(r.toMake) },
      { key: "received", label: "Received", isNumeric: true, render: (r) => n(r.received) },
      { key: "processLoss", label: "Lost", isNumeric: true, render: (r) => `${n(r.processLoss)} (${r.lossPct}%)` },
      { key: "waste", label: "Steps' waste", isNumeric: true, render: (r) => n(r.waste) },
    ],
  },
  qc: {
    label: "QC summary", hint: "The FG Quality Checks of the days: what was accepted and rejected, and the in-process checks", dates: true,
    open: (r) => `/admin/manufacturing/quality/${idOf(r)}`,
    figures: (d) => [["Checks", n(d.totals.checks)], ["Pieces inspected", n(d.totals.quantity)], ["Rejected", n(d.totals.rejected)], ["Rejection rate", `${d.totals.rejectionPct}%`]],
    chart: (d) => ({ title: "Accepted and rejected", bars: [
      { label: "Final checks (pieces)", parts: [{ label: "Accepted", value: d.totals.accepted, color: "green" }, { label: "Rejected", value: d.totals.rejected, color: "red" }] },
      { label: "In-process checks", parts: [{ label: "Accepted", value: d.totals.inProcess.accepted, color: "green" }, { label: "Rejected", value: d.totals.inProcess.rejected, color: "red" }] },
    ] }),
    columns: [
      { key: "number", label: "Check", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{`${r.receiptNumber} · ${r.jobNumber}`}</Text></> },
      { key: "date", label: "Date", render: (r) => formatDate(r.inspectionDate) },
      { key: "inspector", label: "Inspected by", render: (r) => r.inspector || "—" },
      { key: "quantity", label: "Inspected", isNumeric: true, render: (r) => n(r.quantity) },
      { key: "accepted", label: "Accepted", isNumeric: true, render: (r) => n(r.accepted) },
      { key: "rejected", label: "Rejected", isNumeric: true, render: (r) => (r.rejected ? <Text as="span" color="indicator.red.fg">{`${n(r.rejected)} (${r.rejectionPct}%)`}</Text> : "0") },
    ],
  },
  production: {
    label: "Production Analytics", hint: "Week by week or month by month: Work Orders submitted and completed, pieces received, lost and rejected; and the Work Orders by status now", dates: true,
    statuses: [["monthly", "Monthly"], ["weekly", "Weekly"]],
    // ERPNext's second table: Not Started, Overdue, Pending, Completed, Closed, Stopped
    figures: (d) => [...(d.statuses ?? []).map((x) => [x.label, n(x.count)]), ["Pieces received", n(d.totals.received)], ["Lost", n(d.totals.processLoss)]],
    chart: (d) => ({ title: "Pieces received", bars: d.data.map((r) => ({ label: r.period, parts: [{ label: "Received", value: r.received, color: "green" }, { label: "Lost", value: r.processLoss, color: "red" }] })) }),
    columns: [
      { key: "period", label: "Period" },
      { key: "submitted", label: "Jobs submitted", isNumeric: true, render: (r) => n(r.submitted) },
      { key: "completed", label: "Jobs completed", isNumeric: true, render: (r) => n(r.completed) },
      { key: "received", label: "Pieces received", isNumeric: true, render: (r) => n(r.received) },
      { key: "processLoss", label: "Lost", isNumeric: true, render: (r) => n(r.processLoss) },
      { key: "rejected", label: "Rejected at QC", isNumeric: true, render: (r) => n(r.rejected) },
    ],
  },
  wip: {
    label: "WIP by job", hint: "What each job's work in process holds now", dates: false,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r.jobId)}`,
    figures: (d) => [["Jobs", n(d.totals.jobs)], ["Lots", n(d.totals.lots)]],
    columns: [
      { key: "jobNumber", label: "Job" },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "itemName", label: "Item" },
      { key: "batch", label: "Batch", render: (r) => r.batch || "—" },
      { key: "quantity", label: "Quantity", isNumeric: true, render: (r) => `${n(r.quantity)} ${r.uom}` },
    ],
  },
};
const KEYS = Object.keys(REPORTS);

/**
 * The pages that are reports too (owner 2026-12-02: the Planning folder and the close-out list live here), each shown
 * whole under the picker; their rights as their own routes
 */
const PAGES = {
  "machine-planning": { label: "Machine Planning", Component: lazy(() => import("./MachinePlanning")) },
  "material-planning": { label: "Material Requirements Planning", Component: lazy(() => import("./MaterialRequirementsPlanning")), right: "materialRequisition_read" },
  downtime: { label: "Downtime Analysis", Component: lazy(() => import("./DowntimeAnalysis")) },
  "components-to-return": { label: "Components to Return", Component: lazy(() => import("./Leftovers")) },
};
/** The picker's groups, in the order of the work (ERPNext's Manufacturing workspace › Reports) */
const GROUPS = [
  ["Planning", ["machine-planning", "material-planning", "production-planning", "work-order-stock"]],
  ["Production", ["jobs", "operations", "production", "wip", "material"]],
  ["Waste and quality", ["waste", "loss", "qc", "downtime"]],
  ["Subcontracting and close-out", ["itc04", "components-to-return"]],
];
const labelOf = (k) => REPORTS[k]?.label ?? PAGES[k]?.label ?? k;

/**
 * Manufacturing Reports (backend/docs/manufacturing-erp-flow.md F10; ERPNext's query reports). Owner 2026-12-02: the whole
 * width; on top the Report picker (grouped) with the report's own filters beside it, then its figures, chart and rows; a
 * row opens its job or Operation Card. Machine Planning, Material Requirements Planning, Downtime Analysis and Components
 * to Return are picked here too and shown whole
 */
export default function ManufacturingReports() {
  const { report: asked } = useParams();
  const { hasPermission } = usePermission();
  const allowed = (k) => !PAGES[k]?.right || hasPermission(PAGES[k].right);
  const key = (KEYS.includes(asked) || (PAGES[asked] && allowed(asked))) ? asked : "jobs";
  const page = PAGES[key];
  const def = REPORTS[key] ?? REPORTS.jobs;
  const navigate = useNavigate();
  const [filters, setFilters] = useState({ from: "", to: "", status: "", machineId: "" });
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState("");
  useEffect(() => { setFilters({ from: "", to: "", status: key === "production" ? "monthly" : "", machineId: "" }); setData(null); }, [key]);
  useEffect(() => {
    if (page) return undefined;
    let live = true;
    setFailed("");
    const q = [filters.from && `from=${filters.from}`, filters.to && `to=${filters.to}`, filters.status && `status=${filters.status}`, filters.machineId && `machineId=${filters.machineId}`].filter(Boolean).join("&");
    apiClient.get(`${def.endpoint ?? `/manufacturing-reports/${key}`}${q ? `?${q}` : ""}`).then((res) => {
      if (!live) return;
      setData(def.shape ? def.shape(res.data) : res.data);
      if (def.dates) setFilters((f) => (f.from && f.to ? f : { ...f, from: res.data.from, to: res.data.to }));
    }).catch((e) => live && setFailed(e?.message || "Could not read the report"));
    return () => { live = false; };
  }, [key, page, def.dates, filters.from, filters.to, filters.status, filters.machineId]);

  const picker = (
    <FormControl w={{ base: "100%", md: "22rem" }}>
      <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Report</FormLabel>
      <Select {...field} value={key} onChange={(e) => navigate(`/admin/manufacturing/reports/${e.target.value}`)} aria-label="Report" data-testid="report-picker" fontWeight="medium">
        {GROUPS.map(([group, keys]) => (
          <optgroup key={group} label={group}>
            {keys.filter(allowed).map((k) => <option key={k} value={k}>{labelOf(k)}</option>)}
          </optgroup>
        ))}
      </Select>
    </FormControl>
  );

  return (
    <Box bg="bg.subtle" minH="100%" w="100%" data-testid="manufacturing-reports">
      <Helmet><title>{`${labelOf(key)} | Parthoffset`}</title></Helmet>
      <Box px={{ base: 3, md: 5 }} pt={4}>
        <ErpCard p={{ base: 3, md: 4 }}>
          <Flex gap={4} wrap="wrap" align="flex-end">
            {picker}
            {!page && def.dates && <FormControl w="10rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>From</FormLabel><Input type="date" {...field} value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} aria-label="From" /></FormControl>}
            {!page && def.dates && <FormControl w="10rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>To</FormLabel><Input type="date" {...field} value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} aria-label="To" /></FormControl>}
            {!page && def.statuses && <FormControl w="12rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Status</FormLabel><Select {...field} value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} aria-label="Status">
              {def.statuses.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select></FormControl>}
            {!page && def.machines && <FormControl w="14rem"><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Workstation</FormLabel><Select {...field} value={filters.machineId} onChange={(e) => setFilters((f) => ({ ...f, machineId: e.target.value }))} aria-label="Workstation">
              <option value="">Every workstation</option>
              {(data?.machines ?? []).map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
            </Select></FormControl>}
            {!page && <Text fontSize="sm" color="fg.subtle" flex="1" minW="14rem" pb={2}>{def.hint}</Text>}
          </Flex>
        </ErpCard>
      </Box>
      {page ? (
        <Suspense fallback={<Box px={5} py={4}><Skeleton h="240px" /></Box>}><page.Component /></Suspense>
      ) : (
        <Box px={{ base: 3, md: 5 }} py={4}>
          {data && (
            <ErpCard mb={4} p={{ base: 3, md: 5 }}>
              <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(auto-fit, minmax(10rem, 1fr))" }} gap={6} data-testid="report-figures">{def.figures(data).map(([l, v]) => <Figure key={l} label={l} value={v} />)}</Grid>
            </ErpCard>
          )}
          <ErpCard>
            {failed && <Text px={5} py={4} fontSize="sm" color="indicator.red.fg">{failed}</Text>}
            {!data && !failed && <Box px={5} py={4}><Skeleton h="80px" /></Box>}
            {data && (
              <Box px={{ base: 3, md: 5 }} py={4}>
                {def.chart && data.data.length > 0 && (() => { const c = def.chart(data); return <ReportChart testId={`report-${key}-chart`} title={c.title} bars={c.bars} unit={c.unit} />; })()}
                <ErpGrid testId={`report-${key}-rows`} rows={data.data} rowKey={(r, i) => `${idOf(r) ?? ""}-${i}`} onRowClick={def.open ? (r) => navigate(def.open(r)) : undefined}
                  empty={def.dates ? "Nothing in these days" : "Nothing in any job's work in process"} columns={def.columns} />
                {def.second && (
                  <Box mt={6}>
                    <Text fontSize="sm" fontWeight="semibold" color="fg.heading" mb={2}>{def.second.title}</Text>
                    <ErpGrid testId={`report-${key}-${def.second.key}`} rows={data[def.second.key] ?? []} rowKey={(r, i) => `${def.second.key}-${i}`} empty="Nothing in these days" columns={def.second.columns} />
                  </Box>
                )}
              </Box>
            )}
          </ErpCard>
        </Box>
      )}
    </Box>
  );
}
