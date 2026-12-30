import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, Link, Tag } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import RowOpen from "../components/RowOpen";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { PRIORITY_WORDS, QC_TABS, qcTabColour } from "../woWords";

const n = (v) => Number(v || 0).toLocaleString("en-IN");

/**
 * In-process QC (manufacturing step 9; the 40-page PDF pages 11-12, 32): QC's queue across the work orders on the floor.
 * Each run's first sheet waiting for QC, and each lot (an output entry) waiting, held, in rework or rejected waiting for
 * QC's decision (owner 2026-12-26: sorted, used as is, reworked or scrapped); done once accounted for. Each row opens its operation on the Shop Floor, where QC fills the form. The Job Sheet Preparation list's look;
 * urgent first, then due
 */
export default function InProcessQc() {
  const navigate = useNavigate();
  const [tab, setTab] = useState("waiting");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const loadCounts = useCallback(() => {
    apiClient.get("/shop-floor/qc-queue?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  const tabs = Object.fromEntries(Object.entries(QC_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));

  return (
    <Box data-testid="in-process-qc">
      <Helmet><title>In-process QC | Parthoffset</title></Helmet>
      <ListingLayout
        url="/shop-floor/qc-queue"
        searchFields={["woNumber"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Work Order", value: "woNumber", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/work-order/view/${r.woId}`)}>{r.woNumber}</Link> },
          { name: "Product", value: "productName", render: (r) => r.productName || "-" },
          { name: "Priority", value: "priority", render: (r) => PRIORITY_WORDS[r.priority] || r.priority },
          { name: "Due", value: "dueDate", render: (r) => (r.dueDate ? formatDate(r.dueDate) : "-") },
          { name: "Step", value: "seq", render: (r) => `${r.seq} ${r.label}` },
          { name: "Check", value: "what", render: (r) => r.what },
          { name: "To check", value: "good", render: (r) => (r.entryNo || r.good ? n(r.good) : "-") },
          { name: "Accepted / held / rework / rejected / scrapped", value: "accepted", render: (r) => (r.entryNo || r.good ? `${n(r.accepted)} / ${n(r.held)} / ${n(r.rework)} / ${n(r.rejected)} / ${n(r.scrapped)}` : "-") },
          { name: "Now", value: "word", render: (r) => <Tag size="sm" variant="solid" bg={qcTabColour(r.tab)} color="white" whiteSpace="nowrap" data-state={r.tab}>{r.word}</Tag> },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="qc-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={(r) => <RowOpen onOpen={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}/${r.seq}`)} label="Open operation" testId={`qc-open-${r.seq}-${r.entryNo ?? "first"}`} />}
        moduleName="inProcessQc"
      />
    </Box>
  );
}
