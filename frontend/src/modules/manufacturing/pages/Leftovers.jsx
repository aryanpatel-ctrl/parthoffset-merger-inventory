import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead } from "../../../shared/erp";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";
import { jobId, jobPage, useBoard } from "./useBoard";
import useInventoryEnums from "../../inventory/hooks/useInventoryEnums";

/** The tabs (owner 2026-11-17: as Work Orders, one per status a job here can have), in the order of the work */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["completed", "closed"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
  closed: { label: "Closed", color: "#6c757d", statuses: ["closed"] },
};

/**
 * Manufacturing › 5 Close-out › Leftovers to Return (owner 2026-11-17: the step's own page, one button; ERPNext: Return
 * Components): the jobs completed or closed whose work in process still holds material, in the Job Sheet list's look
 * (one tab per status, the job's status as its badge), each with Return leftovers, which sends all of it back on the
 * issue slip it came on (to the store, or to quarantine when it is damaged). A row opens its job
 */
export default function Leftovers() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  // A return posts stock: the job's right and the store's (as a return on the Material Issue page)
  const mayChange = hasPermission("jobcardgenerate_update") && hasPermission("materialIssue_issue");
  const { jobs, failed, reload } = useBoard();
  const { act } = useDocAction();
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const [returning, setReturning] = useState(null);
  const [returnTo, setReturnTo] = useState("stock");
  // Where they go back to: Master › Reasons' words, the ones offered (as a return on the Material Issue page)
  const targets = useInventoryEnums().offered("issueReturnTargets");
  const has = (j) => !q.trim() || [j.number, ...(j.customers ?? []), ...(j.products ?? [])].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const rows = jobs.filter((j) => j.done && j.leftovers > 0 && TABS[tab].statuses.includes(j.status) && has(j));
  const send = async (reason) => {
    await act(() => apiClient.post(`/production-jobs/${jobId(returning)}/return-leftovers`, { reason, returnTo }), "Leftovers returned", "Not returned", { rethrow: true });
    setReturning(null);
    reload();
  };
  return (
    <Box bg="white" minH="100%" data-testid="leftovers">
      <Helmet><title>Components to Return | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Components to Return" subtitle="Completed and closed Work Orders with material still in their work in process (ERPNext: Return Components)" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {failed && !jobs.length && <LoadProblem what="the jobs" error={failed === true ? null : failed} onRetry={reload} />}
        <ErpCard p={4}>
          <Flex mb={3} gap={3} wrap="wrap" align="center">
            <Input size="sm" w="16rem" placeholder="Job, customer or product" aria-label="Search leftovers" value={q} onChange={(e) => setQ(e.target.value)} />
            <StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="leftover-tabs" />
          </Flex>
          <ErpGrid testId="leftover-jobs" rows={rows} rowKey={jobId} rowTestId={(j) => `leftover-${j.number}`} onRowClick={(j) => navigate(jobPage(j))} empty="Nothing to return: no finished job holds material" columns={[
            { key: "number", label: "Job Card No", render: (j) => <Text as="span" fontWeight="semibold">{j.number}</Text> },
            { key: "customers", label: "Customer", render: (j) => <Text as="span" noOfLines={1} maxW="14rem">{j.customers.join(", ") || "-"}</Text> },
            { key: "products", label: "Product", render: (j) => <Text as="span" noOfLines={1} maxW="16rem">{j.products.join(", ") || "-"}</Text> },
            { key: "pieces", label: "Pieces", isNumeric: true, render: (j) => formatNumber(j.pieces) },
            { key: "leftovers", label: "Materials left", isNumeric: true },
            { key: "jobStatus", label: "Job Status", render: (j) => <StatusBadge tabs={TABS} status={j.status} /> },
            { key: "act", label: "", render: (j) => mayChange && <Button size="xs" variant="primary" onClick={(e) => { e.stopPropagation(); setReturnTo(targets[0]?.value || "stock"); setReturning(j); }} data-testid={`return-${j.number}`}>Return Components</Button> },
          ]} />
        </ErpCard>
      </Box>
      <ReasonDialog isOpen={!!returning} title={`Return the leftovers of ${returning?.number ?? ""}?`} colorScheme="blue" confirmLabel="Return" closeLabel="Not now"
        prompt="Everything still in its work in process goes back on the issue slip it came on."
        placeholder="Why (e.g. job closed short, 40 sheets not needed)" onConfirm={send} onClose={() => setReturning(null)}>
        <FormControl mb={3} data-testid="leftovers-form">
          <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Back to</FormLabel>
          <Select size="sm" value={returnTo} onChange={(e) => setReturnTo(e.target.value)} aria-label="Back to">
            {targets.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </FormControl>
      </ReasonDialog>
    </Box>
  );
}
