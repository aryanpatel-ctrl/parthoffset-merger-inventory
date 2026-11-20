import { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import FinishDialog from "../components/FinishDialog";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";
import { jobId, useBoard } from "./useBoard";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpGrid, ErpPageHead } from "../../../shared/erp";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** One tab per status (owner 2026-11-17: the tabs a Production Receipt needs, no status dropdown), each in its colour */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["posted", "cancelled"] },
  posted: { label: "Posted", color: "#1BC5BD", statuses: ["posted"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * 4 Production Receipts (owner 2026-11-17: step 4, Finish; ERPNext: the Manufacture entries). On top, the jobs whose pieces
 * can be received now (in process, a step has given something), each with its one button, Receive pieces: the step's
 * next action; the receipt then waits on FG Quality Checks. Under it, the receipts made as Work Orders' list (the Job
 * Sheet Preparation list): the search box, one tab per status, the table, each row's Actions: View (the receipt, read
 * only) and Edit (its Quality Check and Cancel); Edit is greyed out once it is cancelled or inspected (as its page)
 */
export default function ProductionReceipts() {
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("jobcardgenerate_update");
  const board = useBoard();
  const ready = board.jobs.filter((j) => j.canFinish);
  const [finishing, setFinishing] = useState(null);
  const { busy, act } = useDocAction();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  // Bumped once pieces are received: the list reads again
  const [reload, setReload] = useState(0);
  const receive = async (body) => {
    const done = await act(() => apiClient.post(`/production-jobs/${jobId(finishing)}/finish`, body), "Pieces received: they wait on FG Quality Checks", "Not received");
    if (done) { setFinishing(null); board.reload(); setReload((n) => n + 1); }
  };
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="production-receipts">
      <Helmet><title>Production Receipts | Parthoffset</title></Helmet>
      <ErpPageHead title="Production Receipts" subtitle="Receive each job's finished pieces; they then wait for their quality check" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        <ErpCard p={4} mb={4}>
          <Text fontSize="sm" fontWeight="semibold" mb={2}>{`Ready to receive (${ready.length})`}</Text>
          <ErpGrid testId="receive-ready" rows={ready} rowKey={jobId} rowTestId={(j) => `receive-job-${j.number}`} empty="No job has pieces to receive now" columns={[
            { key: "number", label: "Job", render: (j) => <><Text fontSize="sm" fontWeight="semibold" color="fg.heading">{j.number}</Text><Text fontSize="xs" color="fg.subtle" noOfLines={1}>{j.customers.join(", ")}</Text></> },
            { key: "products", label: "Product", render: (j) => <Text noOfLines={1} maxW="18rem">{j.products.join(", ")}</Text> },
            { key: "steps", label: "Steps done", isNumeric: true, render: (j) => `${j.stepsDone} of ${j.steps}` },
            { key: "produced", label: "Received", isNumeric: true, render: (j) => `${formatNumber(j.produced)} of ${formatNumber(j.pieces)}` },
            { key: "act", label: "", render: (j) => mayChange && <Button size="xs" variant="primary" onClick={() => setFinishing(j)} data-testid={`receive-${j.number}`}>Receive pieces</Button> },
          ]} />
        </ErpCard>
      </Box>
      <Box data-testid="receipts-list">
        <ListingLayout
          url={`${serverUrl}/production-jobs/receipts`}
          viewurl="/manufacturing/receipts"
          updateurl="/manufacturing/receipts/edit"
          searchFields={["number"]}
          preFilters={{ receiptStatus: { $in: TABS[tab].statuses } }}
          query={query}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          status="all"
          reload={reload}
          columns={[
            { name: "Receipt No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`receipt-${r.number}`}>{r.number}</Text> },
            { name: "Job Card No", value: "jobNumber", render: (r) => r.jobNumber || "-" },
            { name: "Received", value: "receiptDate", render: (r) => (r.receiptDate ? formatDate(r.receiptDate) : "-") },
            { name: "Pieces", value: "pieces", sortValue: null, render: (r) => formatNumber(r.pieces) },
            { name: "Process Loss", value: "processLoss", sortValue: null, render: (r) => (r.processLoss ? formatNumber(r.processLoss) : "-") },
            { name: "Final / Rework", value: "kind", sortValue: null, render: (r) => [r.final ? "Final" : null, r.rework ? "Rework" : null].filter(Boolean).join(" · ") || "-" },
            { name: "Receipt Status", value: "receiptStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
          ]}
          extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="receipts-tabs" />}
          createPermission={false}
          updatePermission={mayChange}
          deletePermission={false}
          viewPermission
          disableEditCondition={(r) => r.status === "cancelled" || !!r.inspected}
          moduleName="productionReceipts"
        />
      </Box>
      <FinishDialog isOpen={!!finishing} onClose={() => setFinishing(null)} job={finishing} onSave={receive} busy={busy} />
    </Box>
  );
}
