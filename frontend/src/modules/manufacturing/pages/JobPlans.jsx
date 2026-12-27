import { useState } from "react";
import JobTypeBadge from "../components/JobTypeBadge";
import JobWhole from "../components/JobWhole";
import RowOpen from "../components/RowOpen";
import { Helmet } from "react-helmet";
import { Box, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../../shared/list/StatusParts";
import { CALC_TABS, PLAN_TABS } from "../planWords";

/**
 * Job Plans (manufacturing step 1, owner 2026-12-24): the Job Sheet Preparation list — the search box, one tab per
 * status, the table, and each row's View (the plan's page) and Job details (the whole job's popup, as the old Job Card's
 * list had: owner 2026-12-26). A plan is made from its Job Sheet's one button, not here
 */
export default function JobPlans() {
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [whole, setWhole] = useState(null);
  return (
    <Box data-testid="job-plans">
      <Helmet><title>Job Plans | Parthoffset</title></Helmet>
      <ListingLayout
        url="/job-plan"
        searchFields={["number"]}
        preFilters={{ status: { $in: PLAN_TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Job Plan", value: "number", render: (p) => <Text as="span" fontWeight="semibold">{p.number}</Text> },
          { name: "Status", value: "status", render: (p) => <StatusBadge tabs={PLAN_TABS} status={p.status} /> },
          { name: "Job Sheet", value: "jobSheetNumber", render: (p) => p.jobSheetNumber || "-" },
          { name: "Job", value: "jobType", render: (p) => <JobTypeBadge type={p.jobType} /> },
          { name: "Customer", value: "clientName", render: (p) => p.clientName || "-" },
          { name: "Product", value: "productName", render: (p) => p.productName || "-" },
          { name: "SOB", value: "sobNumber", render: (p) => p.sobNumber || "-" },
          { name: "Category", value: "categoryName", render: (p) => p.categoryName || "-" },
          { name: "Paper Type", value: "paperTypeName", render: (p) => p.paperTypeName || "-" },
          { name: "To Make", value: "targetQty", render: (p) => Number(p.targetQty || 0).toLocaleString("en-IN") },
          { name: "Materials", value: "calcStatus", render: (p) => <StatusBadge tabs={CALC_TABS} status={p.calcStatus} /> },
          { name: "Made", value: "createdAt", render: (p) => (p.createdAt ? formatDate(p.createdAt) : "-") },
        ]}
        extraButtons={<StatusTabs tabs={PLAN_TABS} tab={tab} onTab={setTab} testId="job-plan-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission
        viewurl="/job-plan/view"
        renderExtraActions={(p) => <RowOpen onOpen={() => setWhole(`/job-plan/${p._id ?? p.id}`)} label="Job details" info testId={`job-whole-${p.number}`} />}
        extraActionsInMenu
        moduleName="jobPlans"
      />
      <JobWhole path={whole} onClose={() => setWhole(null)} />
    </Box>
  );
}
