import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs, registryTabs } from "../components/JobSheetParts";

/** The tabs: the jobs whose material came (after Issue Material), those stopped, those done */
const TABS = {
  in_process: { label: "On the floor", color: "#805AD5", statuses: ["in_process"] },
  // Owner 2026-11-21: the jobs with a step waiting for its in-process quality check (or rejected), for the QC person
  waiting_qc: { label: "Waiting for QC", color: "#DD6B20", statuses: ["in_process"], waitingQc: true },
  stopped: { label: "Stopped", color: "#E53E3E", statuses: ["stopped"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
};
// A job's status badge in the words and colour of the Work Order page's pill (statusRegistry "job")
const STATUS = registryTabs("job", ["in_process", "stopped", "completed"]);
/** Where the job is now, coloured by its step's state */
const NOW_COLOR = { running: "orange.600", started: "blue.600", ready: "blue.600", on_hold: "blue.600", qc: "orange.500", qc_rejected: "red.600", waiting: "gray.500", done: "green.600" };

/** Its operations done of its operations, a small bar */
export function Progress({ done, total, testId = "job-progress" }) {
  if (!total) return "-";
  const pct = Math.round((done / total) * 100);
  return (
    <HStack spacing={2} minW="7rem" data-testid={testId}>
      <Box flex="1" h="6px" bg="gray.100" borderRadius="full" overflow="hidden"><Box h="100%" w={`${pct}%`} bg={done === total ? "green.400" : "blue.400"} /></Box>
      <Text as="span" fontSize="xs" color="fg.muted" whiteSpace="nowrap">{`${done} of ${total}`}</Text>
    </HStack>
  );
}

/**
 * 4 Shop Floor (owner 2026-11-21: one page after Issue Material, no folder): the jobs on the floor, each with its
 * operations done and where it is now (the step running, or the next and what it waits for). View opens the job's floor
 * page: its operations in the planned order, the unlocked ones opening their machine console. Its Downtime and Job Work
 * lists are a button away
 */
export default function ShopFloor() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("in_process");

  return (
    <>
      <Helmet><title>Shop Floor | Parthoffset</title></Helmet>
      <ListingLayout
        url="/production-jobs"
        viewurl="/manufacturing/shop-floor"
        searchFields={["number"]}
        preFilters={{ jobStatus: { $in: TABS[tab].statuses }, ...(TABS[tab].waitingQc ? { waitingQc: { $eq: true } } : {}) }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Job Card No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`floor-job-${r.number}`}>{r.number}</Text> },
          { name: "Customer", value: "customer", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{(r.customers ?? []).join(", ") || "-"}</Text> },
          { name: "Product", value: "product", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{(r.products ?? []).join(", ") || "-"}</Text> },
          { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
          { name: "Progress", value: "progress", sortValue: null, render: (r) => <Progress done={r.stepsDone ?? 0} total={r.stepsTotal ?? 0} /> },
          { name: "Now at", value: "nowAt", sortValue: null, render: (r) => (r.nowAt ? <Text as="span" fontSize="sm" noOfLines={1} maxW="18rem" title={r.nowAt} color={NOW_COLOR[r.nowState] ?? "fg.muted"} data-testid="job-now-at">{r.nowAt}</Text> : "-") },
          { name: "Status", value: "jobStatus", sortValue: "status", render: (r) => <StatusBadge tabs={STATUS} status={r.status} /> },
          { name: "Made", value: "createdAt", render: (r) => (r.createdAt ? formatDate(r.createdAt) : "-") },
        ]}
        extraButtons={
          <HStack spacing={2}>
            <StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="floor-tabs" />
            <Button size="xs" variant="outline" h="26px" onClick={() => navigate("/admin/manufacturing/downtime")}>Downtime</Button>
          </HStack>
        }
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission
        moduleName="shopFloor"
      />
    </>
  );
}
