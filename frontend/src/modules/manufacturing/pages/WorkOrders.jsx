import { useState } from "react";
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
          { name: "Work Order", value: "number", render: (w) => <Text as="span" fontWeight="semibold">{w.number}{w.makeUpOfNumber ? <Text as="span" fontWeight="normal" color="gray.600">{` (make-up of ${w.makeUpOfNumber})`}</Text> : null}</Text> },
          { name: "Job Plan", value: "jobPlanNumber", render: (w) => w.jobPlanNumber || "-" },
          { name: "Product", value: "productName", render: (w) => w.productName || "-" },
          { name: "To Make", value: "targetQty", render: (w) => Number(w.targetQty || 0).toLocaleString("en-IN") },
          { name: "Material by", value: "needBy", render: (w) => (w.needBy ? formatDate(w.needBy) : "-") },
          { name: "Due", value: "dueDate", render: (w) => (w.dueDate ? formatDate(w.dueDate) : "-") },
          { name: "Priority", value: "priority", render: (w) => PRIORITY_WORDS[w.priority] || w.priority },
          { name: "Status", value: "status", render: (w) => <StatusBadge tabs={WO_TABS} status={w.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={WO_TABS} tab={tab} onTab={setTab} testId="work-order-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission
        viewurl="/work-order/view"
        moduleName="workOrders"
      />
    </Box>
  );
}
