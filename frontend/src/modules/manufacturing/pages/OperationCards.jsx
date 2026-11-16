import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Text } from "@chakra-ui/react";
import { useListReport } from "../../../shared/list";
import { formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpPageHead, IndicatorPill } from "../../../shared/erp";
import ErpList from "../../../shared/erp/ErpList";

const PATH = "/operation-cards";
const TABS = [
  { key: "open", label: "Open", query: "status=open", count: (c) => c?.open },
  { key: "work_in_progress", label: "Work in progress", query: "status=work_in_progress", count: (c) => c?.work_in_progress },
  { key: "on_hold", label: "On hold", query: "status=on_hold", count: (c) => c?.on_hold },
  { key: "completed", label: "Completed", query: "status=completed", count: (c) => c?.completed },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "all");
const LIMIT = 25;
/** A booking's time, short: 16 Nov, 08:00 */
const when = (at) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Operation Cards (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card list view): every step of the jobs in
 * production. On the left the status and each workstation with its open cards; on the right the list card. A row opens
 * the card's page
 */
export default function OperationCards() {
  const navigate = useNavigate();
  const report = useListReport({ name: "operation-cards", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, filters: ["machineId", "fromDate", "toDate"], limit: LIMIT, initial: "all" });
  const machines = (report.response?.machines ?? []).map((m) => [m._id, `${m.name} (${m.n})`]);
  const columns = [
    { key: "number", label: "Operation Card", sort: "number", render: (r) => <><Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text><Text fontSize="xs" color="fg.subtle">{`${r.jobNumber} · step ${r.seq}`}</Text></> },
    { key: "status", label: "Status", sort: "status", render: (r) => <IndicatorPill type="operationCard" doc={r} /> },
    { key: "label", label: "Operation" },
    { key: "machine", label: "Workstation", sort: "machine", render: (r) => r.machineName || <Text as="span" color="fg.subtle">—</Text> },
    { key: "booked", label: "Booked", sort: "plannedStart", cell: { fontSize: "xs", color: "fg.muted", whiteSpace: "nowrap" }, render: (r) => (r.plannedStart ? `${when(r.plannedStart)} – ${when(r.plannedEnd)}` : <Text as="span" color="fg.subtle">Not booked</Text>) },
    { key: "plannedIn", label: "For quantity", numeric: true, render: (r) => `${formatNumber(r.plannedIn)} ${r.unitIn}` },
    { key: "good", label: "Good", numeric: true, render: (r) => (r.good ? formatNumber(r.good) : "") },
    { key: "waste", label: "Waste", numeric: true, render: (r) => (r.waste ? formatNumber(r.waste) : "") },
    { key: "createdAt", label: "Made", sort: "createdAt", cell: { fontSize: "xs", color: "fg.subtle", whiteSpace: "nowrap" }, render: (r) => (r.createdAt ? timeAgo(r.createdAt, { mini: true }) : "") },
  ];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="operation-cards-list">
      <Helmet><title>Operation Cards | Parthoffset</title></Helmet>
      <ErpPageHead title="Operation Cards" subtitle="Each step of every job in production: what it may take, what it gave, what it wasted" more={[{ label: "Production Jobs", onClick: () => navigate("/admin/manufacturing/jobs") }, { label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpList report={report} tabs={TABS} columns={columns} testId="opc-list" statusTestId="opc-status-filter" tabPrefix="opc-status-" dates
          filters={[{ key: "machineId", label: "Workstation", placeholder: "Every workstation", options: machines }]}
          search="Card, job or operation" searchLabel="Search operation cards" exportName="OperationCards.xlsx"
          rowTestId={(r) => `opc-row-${r.number}`} onRow={(r) => navigate(`/admin/manufacturing/operation-cards/${r._id}`)}
          empty={(asked) => (asked ? `No Operation Card matches "${asked}"` : "No Operation Card here. A job submitted to production makes one for each of its steps.")} />
      </Flex>
    </Box>
  );
}
