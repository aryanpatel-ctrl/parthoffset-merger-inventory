import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** The tabs: the jobs whose material came (after 3 Issue Material), those stopped, those done */
const TABS = {
  in_process: { label: "On the floor", color: "#805AD5", statuses: ["in_process"] },
  // Owner 2026-11-21: the jobs with a step waiting for its in-process quality check (or rejected), for the QC person
  waiting_qc: { label: "Waiting for QC", color: "#DD6B20", statuses: ["in_process"], waitingQc: true },
  stopped: { label: "Stopped", color: "#E53E3E", statuses: ["stopped"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
};
const STATUS = { in_process: ["In process", "#805AD5"], stopped: ["Stopped", "#E53E3E"], completed: ["Completed", "#1BC5BD"] };
/** Where the job is now, coloured by its step's state */
const NOW_COLOR = { running: "orange.600", started: "blue.600", ready: "blue.600", on_hold: "red.600", qc: "orange.500", qc_rejected: "red.600", waiting: "gray.500", done: "green.600" };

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
        url={`${serverUrl}/production-jobs`}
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
          { name: "Status", value: "jobStatus", sortValue: "status", render: (r) => {
            const [label, color] = STATUS[r.status] ?? [r.status, "#718096"];
            return <Box as="span" display="inline-block" bg={color} color="white" fontSize="xs" fontWeight="600" px={2.5} py={0.5} borderRadius="md" whiteSpace="nowrap">{label}</Box>;
          } },
          { name: "Made", value: "createdAt", render: (r) => (r.createdAt ? formatDate(r.createdAt) : "-") },
        ]}
        extraButtons={
          <HStack spacing={2}>
            <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="floor-tabs">
              {Object.entries(TABS).map(([key, t]) => (
                <Button key={key} size="xs" variant="ghost" borderRadius="sm" bg={tab === key ? t.color : "transparent"} color={tab === key ? "white" : t.color}
                  onClick={() => setTab(key)} _hover={{ bg: tab === key ? t.color : "gray.100" }} fontWeight="700" px={2.5} h="22px" fontSize="11px" aria-pressed={tab === key}>
                  {t.label}
                </Button>
              ))}
            </HStack>
            <Button size="xs" variant="outline" h="26px" onClick={() => navigate("/admin/manufacturing/downtime")}>Downtime</Button>
            <Button size="xs" variant="outline" h="26px" onClick={() => navigate("/admin/manufacturing/job-work")}>Job Work</Button>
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
