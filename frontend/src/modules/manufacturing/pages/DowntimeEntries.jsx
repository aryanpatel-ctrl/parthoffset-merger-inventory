import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Text } from "@chakra-ui/react";
import { useListReport } from "../../../shared/list";
import { usePermission } from "../../../hooks/usePermission";
import { ErpPageHead, IndicatorPill } from "../../../shared/erp";
import ErpList from "../../../shared/erp/ErpList";

const PATH = "/downtime-entries";
const TABS = [
  { key: "running", label: "Down now", query: "status=running", count: (c) => c?.running },
  { key: "ended", label: "Ended", query: "status=ended", count: (c) => c?.ended },
  { key: "cancelled", label: "Cancelled", query: "status=cancelled", count: (c) => c?.cancelled },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const when = (local) => (local ? local.replace("T", " ") : "");
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "all");
const LIMIT = 25;

/**
 * Downtime Entries (backend/docs/manufacturing-erp-flow.md F9; ERPNext: the Downtime Entry list view): each time a
 * machine stopped and why. On the left the status and each workstation with what is down now; on the right the list
 * card. A row opens the entry; New Downtime Entry enters one
 */
export default function DowntimeEntries() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const report = useListReport({ name: "downtime-entries", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, filters: ["machineId", "fromDate", "toDate"], limit: LIMIT, initial: "all" });
  const machines = (report.response?.machines ?? []).map((m) => [m._id, `${m.name} (${m.n})`]);
  const columns = [
    { key: "number", label: "Downtime Entry", sort: "number", render: (r) => <><Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text>{r.opcNumber && <Text fontSize="xs" color="fg.subtle">{r.opcNumber}</Text>}</> },
    { key: "status", label: "Status", render: (r) => <IndicatorPill type="downtime" doc={r} /> },
    { key: "machineName", label: "Workstation", sort: "machine" },
    { key: "reason", label: "Stop reason", sort: "reason" },
    { key: "from", label: "From", sort: "fromAt", cell: { whiteSpace: "nowrap" }, render: (r) => when(r.from) },
    { key: "to", label: "To", cell: { whiteSpace: "nowrap" }, render: (r) => (r.to ? when(r.to) : <Text as="span" color="indicator.orange.fg">still down</Text>) },
    { key: "minutes", label: "Downtime", sort: "minutes", numeric: true, cell: { whiteSpace: "nowrap" }, render: (r) => hm(r.minutes) },
    { key: "operatorName", label: "Operator", render: (r) => r.operatorName || <Text as="span" color="fg.subtle">—</Text> },
  ];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="downtime-list">
      <Helmet><title>Downtime Entries | Parthoffset</title></Helmet>
      <ErpPageHead title="Downtime Entries" subtitle="Each time a machine stopped, and why"
        primary={hasPermission("jobcardgenerate_update") ? { label: "New Downtime Entry", onClick: () => navigate("/admin/manufacturing/downtime/new") } : undefined}
        more={[{ label: "Downtime Analysis", onClick: () => navigate("/admin/manufacturing/downtime-analysis") }, { label: "Operation Cards", onClick: () => navigate("/admin/manufacturing/operation-cards") }, { label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpList report={report} tabs={TABS} columns={columns} testId="dte-list" statusTestId="dte-status-filter" tabPrefix="dte-status-" dates
          filters={[{ key: "machineId", label: "Workstation", placeholder: "Every workstation", options: machines }]}
          search="Entry, machine, reason or note" searchLabel="Search downtime entries" exportName="DowntimeEntries.xlsx"
          rowTestId={(r) => `dte-row-${r.number}`} onRow={(r) => navigate(`/admin/manufacturing/downtime/${r._id}`)}
          empty={(asked) => (asked ? `No downtime entry matches "${asked}"` : "No downtime here. A machine that stops gets an entry from its Operation Card or here.")} />
      </Flex>
    </Box>
  );
}
