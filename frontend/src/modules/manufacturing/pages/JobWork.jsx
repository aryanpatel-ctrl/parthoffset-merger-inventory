import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, Link, Tag } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import RowOpen from "../components/RowOpen";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { JWO_TABS, jwoColour } from "../woWords";

const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/**
 * Job Work (manufacturing step 10; the 40-page PDF pages 13-14): the job work orders, each an operation's input at a job
 * worker on a challan. Tabs Draft / Challan / Inward Receipt / Closed / Cancelled (owner 2026-12-25); what was sent, what came back good and as
 * waste, what is still outside, and the day it is due back (overdue in red). A job work order is made from its
 * operation (a card placed outside) or from the machine's breakdown entry. The Job Sheet Preparation list's look
 */
export default function JobWork() {
  const navigate = useNavigate();
  const [tab, setTab] = useState("challan");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const loadCounts = useCallback(() => {
    apiClient.get("/job-work?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  const tabs = Object.fromEntries(Object.entries(JWO_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));

  return (
    <Box data-testid="job-work">
      <Helmet><title>Job Work | Parthoffset</title></Helmet>
      <ListingLayout
        url="/job-work"
        searchFields={["number"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Job Work Order", value: "number", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/manufacturing/job-work/view/${r._id ?? r.id}`)}>{r.number || "Draft"}</Link> },
          { name: "Challan", value: "challanNumber", sortValue: null, render: (r) => r.challanNumber || "-" },
          { name: "Work Order", value: "woNumber", render: (r) => <Link color="blue.500" onClick={() => navigate(`/admin/work-order/view/${r.woId}`)}>{r.woNumber}</Link> },
          { name: "Product", value: "productName", render: (r) => r.productName || "-" },
          { name: "Step", value: "seq", render: (r) => `${r.seq} ${r.operation}` },
          { name: "Job worker", value: "jobWorker", render: (r) => r.supplierName || r.jobWorker || "-" },
          { name: "From", value: "source", render: (r) => (r.source === "downtime" ? "Machine down" : "Plan") },
          { name: "Sent", value: "quantity", render: (r) => `${n(r.quantity)} ${r.inUnit}` },
          { name: "Back good / sorting / waste", value: "good", render: (r) => `${n(r.good)} / ${n(r.sorting)} / ${n(r.waste)} ${r.outUnit}` },
          { name: "Outside", value: "outside", render: (r) => (r.status === "sent" ? `${n(r.outside)} ${r.inUnit}` : "-") },
          { name: "Due back", value: "expectedReturn", render: (r) => <Box as="span" color={r.overdue ? "red.600" : undefined} fontWeight={r.overdue ? "semibold" : undefined}>{formatDate(r.expectedReturn)}{r.overdue ? " (late)" : ""}</Box> },
          { name: "Status", value: "status", render: (r) => <Tag size="sm" variant="solid" bg={jwoColour(r.tab || r.status)} color="white" whiteSpace="nowrap">{JWO_TABS[r.tab]?.label || r.statusWord}</Tag> },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="jwo-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={(r) => <RowOpen onOpen={() => navigate(`/admin/manufacturing/job-work/view/${r._id ?? r.id}`)} />}
        moduleName="jobWork"
      />
    </Box>
  );
}
