import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, ButtonGroup, Flex, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs, registryTabs } from "../components/JobSheetParts";
import WorkOrderGantt from "../components/WorkOrderGantt";
import { PriorityBadge } from "../components/PriorityParts";

/**
 * The tabs (owner 2026-11-17: what a Work Order needs, one per status, no status dropdown), in the order of the work;
 * each status in the words and colour of the Work Order page's pill (statusRegistry "job")
 */
const TABS = registryTabs("job", ["open", "not_started", "in_process", "stopped", "completed", "closed", "cancelled"]);
/** Nothing is left to do on a completed, closed or cancelled job: its row is only viewed */
const DONE = ["completed", "closed", "cancelled"];
/** It ends after its delivery day (ERPNext: Planned End Date later than Expected Delivery Date) */
const late = (r) => !!r.plannedEndDate && !!r.expectedDeliveryDate && String(r.plannedEndDate).slice(0, 10) > String(r.expectedDeliveryDate).slice(0, 10);

/**
 * 1 Work Orders (owner 2026-11-17: the same list as Job Sheet Preparation): the search box, one tab per status, the table, and each row's Actions: View (the job, read only) and Edit (the job with its
 * next-step button on top). Edit is greyed out once the job is completed or closed
 */
export default function ProductionJobs() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  // ERPNext's Work Order views: the list, or the Gantt of the open ones by their planned dates
  const [view, setView] = useState("list");
  const views = (
    <ButtonGroup size="xs" isAttached variant="outline" data-testid="jobs-view">
      <Button onClick={() => setView("list")} isActive={view === "list"}>List</Button>
      <Button onClick={() => setView("gantt")} isActive={view === "gantt"}>Gantt</Button>
    </ButtonGroup>
  );

  if (view === "gantt") {
    return (
      <>
        <Helmet><title>Work Orders | Parthoffset</title></Helmet>
        <Box px={{ base: 3, md: 5 }} py={4}>
          <Box mb={3}>{views}</Box>
          <WorkOrderGantt />
        </Box>
      </>
    );
  }

  return (
    <>
      <Helmet><title>Work Orders | Parthoffset</title></Helmet>
      <ListingLayout
        url="/production-jobs"
        viewurl="/manufacturing/jobs"
        updateurl="/manufacturing/jobs/edit"
        searchFields={["number"]}
        preFilters={{ jobStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Job Card No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`job-${r.number}`}>{r.number}</Text> },
          // Its priority on the floor (owner 2026-12-02): sorts Urgent, High, Normal, Low
          { name: "Priority", value: "priority", render: (r) => <PriorityBadge priority={r.priority ?? "normal"} showNormal testId={`job-priority-${r.number}`} /> },
          { name: "Customer", value: "customer", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{(r.customers ?? []).join(", ") || "-"}</Text> },
          { name: "Product", value: "product", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{(r.products ?? []).join(", ") || "-"}</Text> },
          { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
          { name: "Produced", value: "produced", sortValue: null, render: (r) => (r.produced ? formatNumber(r.produced) : "-") },
          { name: "Press", value: "press", render: (r) => r.press || "-" },
          { name: "Operation Cards", value: "steps", sortValue: null, render: (r) => (r.steps ? formatNumber(r.steps) : "-") },
          { name: "Job Status", value: "jobStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
          // ERPNext's Work Order list: Planned Start Date, Planned End Date, Expected Delivery Date (orange when it ends late)
          { name: "Planned Start Date", value: "plannedStartDate", render: (r) => (r.plannedStartDate ? formatDateTime(r.plannedStartDate) : "-") },
          { name: "Planned End Date", value: "plannedEndDate", render: (r) => (r.plannedEndDate ? <Text as="span" color={late(r) ? "indicator.orange.fg" : undefined}>{formatDateTime(r.plannedEndDate)}</Text> : "-") },
          { name: "Expected Delivery Date", value: "expectedDeliveryDate", sortValue: null, render: (r) => (r.expectedDeliveryDate ? formatDate(r.expectedDeliveryDate) : "-") },
          { name: "Made", value: "createdAt", render: (r) => (r.createdAt ? formatDate(r.createdAt) : "-") },
        ]}
        extraButtons={<Flex gap={2} align="center" wrap="wrap"><StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="jobs-tabs" />{views}</Flex>}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => DONE.includes(r.status)}
        moduleName="productionJobs"
      />
    </>
  );
}
