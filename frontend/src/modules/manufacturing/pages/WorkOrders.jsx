import { useState } from "react";
import JobTypeBadge from "../components/JobTypeBadge";
import JobWhole from "../components/JobWhole";
import RowOpen from "../components/RowOpen";
import { Helmet } from "react-helmet";
import { Box, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../../shared/list/StatusParts";
import { PRIORITY_WORDS, WO_TABS } from "../woWords";

/**
 * Work Orders (manufacturing step 2, owner 2026-12-24): the Job Sheet Preparation list — the search box, one tab per
 * status, the table, and each row's View. A work order is made from its approved Job Plan's one button, not here
 */
export default function WorkOrders({ initialTab = "all" }) {
  const [tab, setTab] = useState(initialTab);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [whole, setWhole] = useState(null);
  return (
    <Box data-testid="work-orders">
      <Helmet><title>Work Orders | Parthoffset</title></Helmet>
      <ListingLayout
        url="/work-order"
        searchFields={["number"]}
        preFilters={{ status: { $in: WO_TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Work Order", value: "number", render: (w) => <Text as="span" fontWeight="semibold">{w.number}{w.makeUpOfNumber ? <Text as="span" fontWeight="normal" color="gray.600">{` (${w.sample ? "sample" : "make-up"} of ${w.makeUpOfNumber})`}</Text> : null}</Text> },
          { name: "Status", value: "status", render: (w) => <StatusBadge tabs={WO_TABS} status={w.status} label={w.stopped ? "Stopped" : undefined} /> },
          { name: "Job Plan", value: "jobPlanNumber", render: (w) => w.jobPlanNumber || "-" },
          { name: "Job", value: "jobType", render: (w) => <JobTypeBadge type={w.jobType} /> },
          { name: "Customer", value: "clientName", render: (w) => w.clientName || "-" },
          { name: "Product", value: "productName", render: (w) => w.productName || "-" },
          { name: "To Make", value: "targetQty", render: (w) => Number(w.targetQty || 0).toLocaleString("en-IN") },
          { name: "Material by", value: "needBy", render: (w) => (w.needBy ? formatDate(w.needBy) : "-") },
          { name: "Due", value: "dueDate", render: (w) => (w.dueDate ? formatDate(w.dueDate) : "-") },
          { name: "Priority", value: "priority", render: (w) => PRIORITY_WORDS[w.priority] || w.priority },
        ]}
        extraButtons={<StatusTabs tabs={WO_TABS} tab={tab} onTab={setTab} testId="work-order-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission
        viewurl="/work-order/view"
        renderExtraActions={(w) => <RowOpen onOpen={() => setWhole(`/work-order/${w._id ?? w.id}`)} label="Job details" info testId={`job-whole-${w.number}`} />}
        extraActionsInMenu
        moduleName="workOrders"
      />
      <JobWhole path={whole} onClose={() => setWhole(null)} />
    </Box>
  );
}
