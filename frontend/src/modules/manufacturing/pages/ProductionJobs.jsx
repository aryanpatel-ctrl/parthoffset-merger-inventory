import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** The tabs (owner 2026-11-17: what a Work Order needs, one per status, no status dropdown), in the order of the work */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["open", "not_started", "in_process", "stopped", "completed", "closed", "cancelled"] },
  open: { label: "Open", color: "#EE9D01", statuses: ["open"] },
  not_started: { label: "Submitted", color: "#3182CE", statuses: ["not_started"] },
  in_process: { label: "In process", color: "#805AD5", statuses: ["in_process"] },
  stopped: { label: "Stopped", color: "#E53E3E", statuses: ["stopped"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
  closed: { label: "Closed", color: "#4A5568", statuses: ["closed"] },
  cancelled: { label: "Cancelled", color: "#A0AEC0", statuses: ["cancelled"] },
};

/** A job's status as the Job Sheet list shows its own: a solid badge in the status's colour */
function StatusBadge({ status }) {
  const t = TABS[status] ?? { label: status, color: "#718096" };
  return (
    <Box as="span" display="inline-block" bg={t.color} color="white" fontSize="xs" fontWeight="600" px={2.5} py={0.5} borderRadius="md" whiteSpace="nowrap" data-status={status}>
      {t.label}
    </Box>
  );
}
/** Nothing is left to do on a completed, closed or cancelled job: its row is only viewed */
const DONE = ["completed", "closed", "cancelled"];

/**
 * 1 Work Orders (owner 2026-11-17: the same list as Job Sheet Preparation): the search box, one tab per status, the table, and each row's Actions: View (the job, read only) and Edit (the job with its
 * next-step button on top). Edit is greyed out once the job is completed or closed
 */
export default function ProductionJobs() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Work Orders | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}/production-jobs`}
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
          { name: "Customer", value: "customer", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{(r.customers ?? []).join(", ") || "-"}</Text> },
          { name: "Product", value: "product", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{(r.products ?? []).join(", ") || "-"}</Text> },
          { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
          { name: "Produced", value: "produced", sortValue: null, render: (r) => (r.produced ? formatNumber(r.produced) : "-") },
          { name: "Press", value: "press", render: (r) => r.press || "-" },
          { name: "Operation Cards", value: "steps", sortValue: null, render: (r) => (r.steps ? formatNumber(r.steps) : "-") },
          { name: "Job Status", value: "jobStatus", sortValue: "status", render: (r) => <StatusBadge status={r.status} /> },
          { name: "Made", value: "createdAt", render: (r) => (r.createdAt ? formatDate(r.createdAt) : "-") },
        ]}
        extraButtons={
          <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="jobs-tabs">
            {Object.entries(TABS).map(([key, t]) => (
              <Button key={key} size="xs" variant="ghost" borderRadius="sm" bg={tab === key ? t.color : "transparent"} color={tab === key ? "white" : t.color}
                boxShadow={tab === key ? "xs" : "none"} onClick={() => setTab(key)} _hover={{ bg: tab === key ? t.color : "gray.100" }}
                fontWeight="700" px={2.5} h="22px" fontSize="11px" aria-pressed={tab === key}>
                {t.label}
              </Button>
            ))}
          </HStack>
        }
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
