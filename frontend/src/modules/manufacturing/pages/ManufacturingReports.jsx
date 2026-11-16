import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Input, Select, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead, ErpSidebar, IndicatorPill } from "../../../shared/erp";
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
  jobs: {
    label: "Production Jobs summary", hint: "Each job submitted in the days: what it made and what it cost", dates: true, statuses: JOB_STATUSES,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r)}`,
    figures: (d) => [["Jobs", n(d.totals.jobs)], ["Pieces to make", n(d.totals.toMake)], ["Received", n(d.totals.received)], ["Actual cost", money(d.totals.actualTotal)]],
    // ERPNext's Work Order Summary chart: the jobs by status
    chart: (d) => ({ title: "Jobs by status", bars: Object.entries(STATUS_WORDS).map(([k, [l, c]]) => ({ label: l, value: d.data.filter((r) => r.status === k).length, color: c })).filter((b) => b.value > 0) }),
    columns: [
      { key: "number", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{r.products}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "submittedAt", label: "Submitted", render: (r) => formatDate(r.submittedAt) },
      { key: "toMake", label: "To make", isNumeric: true, render: (r) => n(r.toMake) },
      { key: "received", label: "Received", isNumeric: true, render: (r) => n(r.received) },
      { key: "yieldPct", label: "Yield", isNumeric: true, render: (r) => `${r.yieldPct}%` },
      { key: "processLoss", label: "Process loss", isNumeric: true, render: (r) => (r.processLoss ? <Text as="span" color="indicator.red.fg">{n(r.processLoss)}</Text> : "") },
      { key: "age", label: "Age / lead time", isNumeric: true, render: (r) => (r.leadDays !== null && r.leadDays !== undefined ? `${days(r.leadDays)} lead` : `${days(r.ageDays)} old`) },
      { key: "qc", label: "Accepted / rejected", isNumeric: true, render: (r) => `${n(r.accepted)} / ${n(r.rejected)}` },
      { key: "plannedTotal", label: "Planned cost", isNumeric: true, render: (r) => money(r.plannedTotal) },
      { key: "actualTotal", label: "Actual cost", isNumeric: true, render: (r) => money(r.actualTotal) },
      { key: "perPiece", label: "Per piece (planned)", isNumeric: true, render: (r) => `${money(r.actualPerPiece)} (${money(r.plannedPerPiece)})` },
    ],
  },
  operations: {
    label: "Operation Card summary", hint: "Each step of the jobs submitted in the days: planned against done", dates: true,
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
    figures: (d) => [["Rows", n(d.data.length)], ["Planned value", money(d.totals.plannedValue)], ["Used value", money(d.totals.usedValue)], ["Variance", signed(d.totals.usedValue - d.totals.plannedValue, formatMoney)]],
    columns: [
      { key: "jobNumber", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.jobNumber}</Text>{r.noPlan && <Text fontSize="xs" color="fg.subtle">submitted before plans were kept</Text>}</> },
      { key: "itemName", label: "Item" },
      { key: "plannedQty", label: "Planned", isNumeric: true, render: (r) => `${n(r.plannedQty)} ${r.uom}` },
      { key: "usedQty", label: "Used", isNumeric: true, render: (r) => `${n(r.usedQty)} ${r.uom}` },
      { key: "varianceQty", label: "Variance", isNumeric: true, render: (r) => <>{signed(r.varianceQty)}{r.variancePct !== null && <Text as="span" fontSize="xs" color="fg.subtle">{` (${r.variancePct}%)`}</Text>}</> },
      { key: "plannedValue", label: "Planned value", isNumeric: true, render: (r) => money(r.plannedValue) },
      { key: "usedValue", label: "Used value", isNumeric: true, render: (r) => money(r.usedValue) },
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
    label: "Process loss", hint: "Each job submitted in the days: the pieces its last receipt found short of what it makes, and what they cost", dates: true, statuses: JOB_STATUSES,
    open: (r) => `/admin/manufacturing/jobs/${idOf(r)}`,
    figures: (d) => [["Jobs with a loss", n(d.totals.jobs)], ["Pieces lost", n(d.totals.processLoss)], ["Their value", money(d.totals.lossValue)], ["Of what was made", `${d.totals.lossPct}%`]],
    chart: (d) => ({ title: "The largest losses (pieces)", bars: [...d.data].sort((a, b) => b.processLoss - a.processLoss).slice(0, 10).map((r) => ({ label: r.number, value: r.processLoss, color: "red" })) }),
    columns: [
      { key: "number", label: "Job", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{r.products}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "toMake", label: "To make", isNumeric: true, render: (r) => n(r.toMake) },
      { key: "received", label: "Received", isNumeric: true, render: (r) => n(r.received) },
      { key: "processLoss", label: "Lost", isNumeric: true, render: (r) => `${n(r.processLoss)} (${r.lossPct}%)` },
      { key: "perPiece", label: "Cost a piece", isNumeric: true, render: (r) => money(r.perPiece) },
      { key: "lossValue", label: "Value lost", isNumeric: true, render: (r) => money(r.lossValue) },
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
  poorQuality: {
    label: "Cost of poor quality", hint: "The rework of the days: corrective and rework cards, their time and cost, and the sheets reprinted", dates: true,
    open: (r) => `/admin/manufacturing/operation-cards/${idOf(r)}`,
    figures: (d) => [["Rework cards", n(d.totals.cards)], ["Their minutes", n(d.totals.minutes)], ["Their cost", money(d.totals.cost)], ["Sheets reprinted", n(d.totals.reprintSheets)]],
    chart: (d) => ({ title: "Rework cost by operation", bars: Object.values(d.data.reduce((t, r) => { t[r.operation] = t[r.operation] ?? { label: r.operation, value: 0, color: "red" }; t[r.operation].value += r.cost; return t; }, {})) }),
    columns: [
      { key: "number", label: "Card", render: (r) => <><Text fontSize="sm" fontWeight="medium">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{`${r.jobNumber} · ${r.kind === "rework" ? "rework of rejected goods" : "corrective"}`}</Text></> },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="operationCard" doc={r} /> },
      { key: "operation", label: "Operation" },
      { key: "machineName", label: "Workstation", render: (r) => r.machineName || "—" },
      { key: "good", label: "Reworked", isNumeric: true, render: (r) => n(r.good) },
      { key: "minutes", label: "Minutes", isNumeric: true, render: (r) => n(r.minutes) },
      { key: "cost", label: "Cost", isNumeric: true, render: (r) => money(r.cost) },
      { key: "note", label: "Why", render: (r) => <Text fontSize="xs" color="fg.muted" noOfLines={2}>{r.note || ""}</Text> },
    ],
    second: {
      title: "Reprints", key: "reprints",
      columns: [
        { key: "jobNumber", label: "Job" }, { key: "at", label: "Asked", render: (r) => formatDate(r.at) },
        { key: "sheets", label: "Sheets", isNumeric: true, render: (r) => n(r.sheets) }, { key: "reason", label: "Reason" },
      ],
    },
  },
  production: {
    label: "Production analytics", hint: "Week by week or month by month: jobs submitted and completed, pieces received, lost and rejected", dates: true,
    statuses: [["monthly", "Monthly"], ["weekly", "Weekly"]],
    figures: (d) => [["Periods", n(d.data.length)], ["Jobs completed", n(d.totals.completed)], ["Pieces received", n(d.totals.received)], ["Lost", n(d.totals.processLoss)]],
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
    figures: (d) => [["Jobs", n(d.totals.jobs)], ["Lots", n(d.totals.lots)], ["Value", money(d.totals.value)]],
    columns: [
      { key: "jobNumber", label: "Job" },
      { key: "status", label: "Status", render: (r) => <IndicatorPill type="job" doc={r} /> },
      { key: "itemName", label: "Item" },
      { key: "batch", label: "Batch", render: (r) => r.batch || "—" },
      { key: "quantity", label: "Quantity", isNumeric: true, render: (r) => `${n(r.quantity)} ${r.uom}` },
      { key: "value", label: "Value", isNumeric: true, render: (r) => money(r.value) },
    ],
  },
};
const KEYS = Object.keys(REPORTS);

/**
 * Manufacturing Reports (backend/docs/manufacturing-erp-flow.md F10; ERPNext's query reports): the report on the left,
 * its filters above, its figures and its rows; a row opens its job or Operation Card. Downtime is the Downtime Analysis
 */
export default function ManufacturingReports() {
  const { report: asked } = useParams();
  const key = KEYS.includes(asked) ? asked : "jobs";
  const def = REPORTS[key];
  const navigate = useNavigate();
  const [filters, setFilters] = useState({ from: "", to: "", status: "", machineId: "" });
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState("");
  useEffect(() => { setFilters({ from: "", to: "", status: key === "production" ? "monthly" : "", machineId: "" }); setData(null); }, [key]);
  useEffect(() => {
    let live = true;
    setFailed("");
    const q = [filters.from && `from=${filters.from}`, filters.to && `to=${filters.to}`, filters.status && `status=${filters.status}`, filters.machineId && `machineId=${filters.machineId}`].filter(Boolean).join("&");
    apiClient.get(`/manufacturing-reports/${key}${q ? `?${q}` : ""}`).then((res) => {
      if (!live) return;
      setData(res.data);
      if (def.dates) setFilters((f) => (f.from && f.to ? f : { ...f, from: res.data.from, to: res.data.to }));
    }).catch((e) => live && setFailed(e?.message || "Could not read the report"));
    return () => { live = false; };
  }, [key, def.dates, filters.from, filters.to, filters.status, filters.machineId]);

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="manufacturing-reports">
      <Helmet><title>{`${def.label} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={def.label} subtitle={def.hint} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar testId="reports-sidebar" groups={[
          { label: "Reports", items: [
            ...KEYS.map((k) => ({ key: k, label: REPORTS[k].label, active: k === key, onClick: () => navigate(`/admin/manufacturing/reports/${k}`), testId: `report-${k}` })),
            { key: "downtime", label: "Downtime Analysis", to: "/admin/manufacturing/downtime-analysis" },
          ] },
        ]} />
        <Box flex="1" minW={0} w="100%">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <Grid templateColumns={{ base: "1fr 1fr", md: "10rem 10rem 12rem 14rem" }} gap={4} mb={data ? 4 : 0}>
              {def.dates && <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>From</FormLabel><Input type="date" {...field} value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} aria-label="From" /></FormControl>}
              {def.dates && <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>To</FormLabel><Input type="date" {...field} value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} aria-label="To" /></FormControl>}
              {def.statuses && <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Status</FormLabel><Select {...field} value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} aria-label="Status">
                {def.statuses.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select></FormControl>}
              {def.machines && <FormControl><FormLabel fontSize="xs" color="fg.subtle" mb={1}>Workstation</FormLabel><Select {...field} value={filters.machineId} onChange={(e) => setFilters((f) => ({ ...f, machineId: e.target.value }))} aria-label="Workstation">
                <option value="">Every workstation</option>
                {(data?.machines ?? []).map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
              </Select></FormControl>}
            </Grid>
            {data && <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={6} data-testid="report-figures">{def.figures(data).map(([l, v]) => <Figure key={l} label={l} value={v} />)}</Grid>}
          </ErpCard>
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
      </Flex>
    </Box>
  );
}
