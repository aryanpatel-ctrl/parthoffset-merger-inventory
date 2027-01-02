import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, Flex, Link, Tag, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { WIP_TABS } from "../woWords";

const n = (v) => Number(v ?? 0).toLocaleString("en-IN");

/** One group of totals: its heading and a tile a name (a process or a job worker) */
function Totals({ title, rows, colour, onPick, testId }) {
  if (!rows?.length) return null;
  return (
    <Box data-testid={testId}>
      <Text fontSize="0.7rem" fontWeight="bold" color="gray.600" mb={1}>{title}</Text>
      <Flex gap={2} wrap="wrap">
        {rows.map((r) => (
          <Box key={`${r.name}-${r.unit}`} bg="white" borderRadius="md" px={3} py={2} borderLeft={`4px solid ${colour}`} cursor="pointer" onClick={() => onPick(r.name)} minW="150px">
            <Text fontSize="0.7rem" color="gray.500" noOfLines={1} title={r.name}>{r.name}</Text>
            <Text fontSize="1.05rem" fontWeight="bold" lineHeight="1.3">{n(r.quantity)} <Text as="span" fontSize="0.7rem" fontWeight="normal">{r.unit}</Text></Text>
            <Text fontSize="0.65rem" color="gray.500">{r.jobs} job{r.jobs > 1 ? "s" : ""}</Text>
          </Box>
        ))}
      </Flex>
    </Box>
  );
}

/**
 * Work in Process (Architecture Flow V3.1: the process-wise WIP ledger and the vendor WIP ledger). On top, how much
 * lies waiting before each process, how much is with QC and how much each job worker holds; a tile searches the list
 * for it. Under it one row an operation of an open job with what lies after it now and where. Read from the floor's own
 * records, so there is nothing to enter here: a row opens its operation
 */
export default function Wip() {
  const navigate = useNavigate();
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [head, setHead] = useState(null);
  const load = useCallback(() => { apiClient.get("/wip?limit=1").then((res) => setHead(res.data)).catch(() => setHead({ counts: {} })); }, []);
  useEffect(() => { load(); }, [load]);
  const tabs = Object.fromEntries(Object.entries(WIP_TABS).map(([k, t]) => [k, { ...t, label: head?.counts?.[k] === undefined ? t.label : `${t.label} (${head.counts[k]})` }]));
  const pick = (to) => (name) => { setTab(to); setQuery(name); };

  return (
    <Box data-testid="wip">
      <Helmet><title>Work in Process | Parthoffset</title></Helmet>
      <Flex gap={6} px={4} pt={3} pb={1} wrap="wrap">
        <Totals title="Waiting before" rows={head?.byProcess} colour="#275B9B" onPick={pick("passed")} testId="wip-by-process" />
        <Totals title="With QC, rework or rejected at" rows={head?.withQc} colour="#8950FC" onPick={pick("all")} testId="wip-with-qc" />
        <Totals title="At job workers" rows={head?.byJobWorker} colour="#FFA800" onPick={pick("outside")} testId="wip-by-job-worker" />
        {head && !head.counts?.all && <Box bg="white" borderRadius="md" px={4} py={2} fontSize="0.8rem" color="gray.500">Nothing lies between the steps now</Box>}
      </Flex>
      <ListingLayout
        url="/wip"
        searchFields={["woNumber"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Work Order", value: "woNumber", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}`)}>{r.woNumber}</Link> },
          { name: "Product", value: "productName", render: (r) => <Box as="span" display="inline-block" minW="140px" maxW="240px" whiteSpace="normal">{r.productName || "-"}</Box> },
          { name: "After", value: "after", render: (r) => <Link color="blue.500" onClick={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}/${r.seq}`)}>{r.after}</Link> },
          { name: "Quantity", value: "quantity", render: (r) => <Text as="span" fontWeight="bold">{n(r.quantity)} {r.unit}</Text> },
          { name: "Where", value: "stateWord", render: (r) => <Tag size="sm" variant="solid" bg={WIP_TABS[r.state]?.color} color="white" whiteSpace="nowrap" data-state={r.state}>{r.stateWord}</Tag> },
          { name: "Waits for", value: "waitsFor", render: (r) => (r.state === "outside" ? r.jobWorker : r.state === "passed" ? r.waitsFor : "QC") },
          { name: "Challan", value: "jobWorkNumber", render: (r) => (r.jobWorkNumber ? <Link color="blue.500" onClick={() => navigate(`/admin/manufacturing/job-work/view/${r.jobWorkId}`)}>{r.jobWorkNumber}</Link> : "-") },
          { name: "Back by", value: "expectedReturn", render: (r) => (r.expectedReturn ? <Text as="span" color={r.overdue ? "red.500" : undefined} fontWeight={r.overdue ? "bold" : undefined}>{formatDate(r.expectedReturn)}</Text> : "-") },
          { name: "Job due", value: "dueDate", render: (r) => (r.dueDate ? formatDate(r.dueDate) : "-") },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="wip-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        actionsShow={false}
        moduleName="wip"
      />
    </Box>
  );
}
