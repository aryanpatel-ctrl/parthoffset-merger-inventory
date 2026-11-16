import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Text } from "@chakra-ui/react";
import { useListReport } from "../../../shared/list";
import { formatNumber, timeAgo } from "../../../shared/doc/format.js";
import { ErpPageHead, IndicatorPill } from "../../../shared/erp";
import ErpList from "../../../shared/erp/ErpList";

const PATH = "/production-jobs";
const TABS = [
  { key: "open", label: "To submit", query: "status=open", count: (c) => c?.open },
  { key: "not_started", label: "Not started", query: "status=not_started", count: (c) => c?.not_started },
  { key: "in_process", label: "In process", query: "status=in_process", count: (c) => c?.in_process },
  { key: "stopped", label: "Stopped", query: "status=stopped", count: (c) => c?.stopped },
  { key: "completed", label: "Completed", query: "status=completed", count: (c) => c?.completed },
  { key: "closed", label: "Closed", query: "status=closed", count: (c) => c?.closed },
  { key: "all", label: "All", query: "", count: (c) => c?.all },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "open");
const LIMIT = 20;
// Made between two days (the list's From / To)
const FILTERS = ["fromDate", "toDate"];

/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list view): on the left the
 * status group-by with its counts and the related lists; on the right the list card: its search and count, the rows
 * (the job and its customer, its status pill, product, pieces, press, its Operation Cards, how long ago it was made),
 * paging under it. A row opens the job's page
 */
export default function ProductionJobs() {
  const navigate = useNavigate();
  const report = useListReport({ name: "production-jobs", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, limit: LIMIT, initial: "open", filters: FILTERS });
  const columns = [
    { key: "number", label: "Job", sort: "number", render: (r) => <><Text fontSize="sm" fontWeight="semibold" color="fg.heading">{r.number}</Text><Text fontSize="xs" color="fg.subtle" noOfLines={1}>{r.customers.join(", ")}</Text></> },
    { key: "status", label: "Status", sort: "status", render: (r) => <IndicatorPill type="job" doc={r} /> },
    { key: "products", label: "Product", render: (r) => <Text noOfLines={1} maxW="18rem">{r.products.join(", ")}</Text> },
    { key: "pieces", label: "Pieces", numeric: true, render: (r) => formatNumber(r.pieces) },
    // ERPNext's list: produced against the quantity
    { key: "produced", label: "Produced", numeric: true, render: (r) => (r.produced
      ? <Box as="span" data-testid={`job-produced-${r.number}`}><Text as="span">{formatNumber(r.produced)}</Text><Text as="span" fontSize="xs" color="fg.subtle">{` · ${Math.min(100, Math.round((r.produced / Math.max(1, r.pieces)) * 100))}%`}</Text></Box>
      : <Text as="span" color="fg.subtle" data-testid={`job-produced-${r.number}`}>—</Text>) },
    { key: "press", label: "Press", sort: "press", render: (r) => r.press || <Text as="span" color="fg.subtle">—</Text> },
    { key: "steps", label: "Operation Cards", numeric: true, render: (r) => (r.steps ? formatNumber(r.steps) : "") },
    { key: "createdAt", label: "Made", sort: "createdAt", cell: { fontSize: "xs", color: "fg.subtle", whiteSpace: "nowrap" }, render: (r) => (r.createdAt ? timeAgo(r.createdAt, { mini: true }) : "") },
  ];

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="production-jobs">
      <Helmet><title>Production Jobs | Parthoffset</title></Helmet>
      <ErpPageHead title="Production Jobs" subtitle="Every Job Card from submit to close: what is running, stopped, done"
        more={[{ label: "Job Cards", onClick: () => navigate("/admin/job-card-generate") }, { label: "Material Requisitions", onClick: () => navigate("/admin/inventory/material-requisition") }, { label: "Material Issues", onClick: () => navigate("/admin/inventory/material-issue") }, { label: "Reload", onClick: report.refetch }]} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpList report={report} tabs={TABS} columns={columns} testId="jobs-list" statusTestId="jobs-status" countTestId="jobs-count" dates
          search="Job, customer, product or SOB" searchLabel="Search production jobs" exportName="ProductionJobs.xlsx"
          rowTestId={(r) => `job-${r.number}`} onRow={(r) => navigate(`/admin/manufacturing/jobs/${r._id}`)}
          empty={(asked) => (asked ? `No production job matches "${asked}"` : "No job here. A Job Card with its MR made waits under To submit.")} />
      </Flex>
    </Box>
  );
}
