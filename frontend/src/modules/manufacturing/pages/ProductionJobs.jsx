import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import { ListReport, ListStatus, useListReport } from "../../../shared/list";
import { formatNumber } from "../../../shared/doc/format.js";

const PATH = "/production-jobs";
const TABS = [
  { key: "open", label: "To submit", query: "status=open", count: (c) => c?.open, tone: "gray" },
  { key: "not_started", label: "Not started", query: "status=not_started", count: (c) => c?.not_started, tone: "blue" },
  { key: "in_process", label: "In process", query: "status=in_process", count: (c) => c?.in_process, tone: "yellow" },
  { key: "stopped", label: "Stopped", query: "status=stopped", count: (c) => c?.stopped, tone: "red" },
  { key: "all", label: "All", query: "", count: (c) => c?.all, tone: "blue" },
];
const tabOf = (asked) => (TABS.some((t) => t.key === asked) ? asked : "open");

/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list): the Job Cards by what they
 * are doing in production, each opening its own page. Open ones wait to be submitted
 */
export default function ProductionJobs() {
  const navigate = useNavigate();
  const report = useListReport({ name: "production-jobs", path: PATH, countsPath: `${PATH}/counts`, tabs: TABS, tabOf, limit: 25, initial: "open" });
  const columns = [
    { key: "number", header: "Job", render: (r) => <Text fontWeight="medium">{r.number}</Text> },
    { key: "customers", header: "Customer", render: (r) => r.customers.join(", ") },
    { key: "products", header: "Product", render: (r) => r.products.join(", ") },
    { key: "pieces", header: "Pieces", isNumeric: true, render: (r) => formatNumber(r.pieces) },
    { key: "sheets", header: "Good sheets", isNumeric: true, render: (r) => formatNumber(r.sheets) },
    { key: "press", header: "Press", render: (r) => r.press || "" },
    { key: "steps", header: "Operation Cards", isNumeric: true, render: (r) => (r.steps ? formatNumber(r.steps) : "") },
    { key: "status", header: "Status", render: (r) => <ListStatus type="job" doc={r} /> },
  ];
  return (
    <>
      <Helmet><title>Production Jobs | Parthoffset</title></Helmet>
      <ListReport
        report={report} testId="production-jobs" tabs={TABS} tabsLabel="Production jobs by status"
        search={{ placeholder: "Search job, customer, product or SOB", label: "Search production jobs" }}
        columns={columns} rowTestId={(r) => `job-${r.number}`} onRowClick={(r) => navigate(`/admin/manufacturing/jobs/${r._id}`)}
        empty={(q) => (q ? `No production job matches "${q}"` : "No job here. A Job Card with its MR made shows under To submit")}
      />
    </>
  );
}
