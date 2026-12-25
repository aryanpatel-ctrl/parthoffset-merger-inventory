import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, Link, Tag, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { usePermission } from "../../../hooks/usePermission";
import { STEP_PAGES, STEP_RIGHTS, TOOL_STATE_COLOURS, TOOL_TABS } from "../woWords";

/**
 * Tooling Requests (manufacturing, PDF pages 3 and 19; owner 2026-12-24): every plate, die and block the open work
 * orders need, where each stands, and its one next action. A missing tool raises a tooling request, never an MR line:
 * our request is the Process Approval step (made as the Job Sheet's "Send to process approval"), which ends with the
 * tool in Master › Tools, inspected Ready. The list of the Job Sheet Preparation look; due first
 */
export default function ToolingRequests() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [reload, setReload] = useState(0);
  const [counts, setCounts] = useState({});
  const loadCounts = useCallback(() => {
    apiClient.get("/work-order/tooling/counts").then((res) => setCounts(res?.data || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts, reload]);
  const tabs = Object.fromEntries(Object.entries(TOOL_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));

  const raise = async (t) => {
    const done = await act(() => apiClient.post(`/job-sheet-preparation/send-to-process-approval/${t.jobSheetId}`, { processType: STEP_PAGES[t.kind] }), "Tooling request raised", "Tooling request not raised");
    if (done) setReload((n) => n + 1);
  };
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  const next = (t) => {
    if (t.state === "not_requested") {
      const why = hasPermission(`${STEP_RIGHTS[t.kind]}_create`) ? "" : `You do not have the right to make ${t.label} steps`;
      return (
        <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
          <CustomButton onClick={() => raise(t)} isLoading={busy} isDisabled={!!why} style={style} data-testid="raise-tooling-request">Raise request</CustomButton>
        </Tooltip>
      );
    }
    if (t.toolId) return <CustomButton onClick={() => navigate("/admin/tools", { state: { q: t.toolCode } })} style={style}>{t.state === "ready" ? "Open tool" : "Inspect tool"}</CustomButton>;
    return <CustomButton onClick={() => navigate(`/admin/${STEP_PAGES[t.kind]}/update/${t.stepId}`)} style={style}>Open step</CustomButton>;
  };

  return (
    <Box data-testid="tooling-requests">
      <Helmet><title>Tooling Requests | Parthoffset</title></Helmet>
      <ListingLayout
        url="/work-order/tooling"
        searchFields={["woNumber"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Work Order", value: "woNumber", render: (t) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/work-order/view/${t.woId}`)}>{t.woNumber}</Link> },
          { name: "Product", value: "productName", render: (t) => t.productName || "-" },
          { name: "Due", value: "dueDate", render: (t) => (t.dueDate ? formatDate(t.dueDate) : "-") },
          { name: "Tool", value: "label", render: (t) => t.label },
          { name: "Step / Tool No", value: "stepNumber", render: (t) => <Text as="span">{t.toolCode || t.stepNumber || "-"}</Text> },
          { name: "Where it stands", value: "word", render: (t) => <Tag size="sm" variant="solid" bg={TOOL_STATE_COLOURS[t.state] || "#6c757d"} color="white" whiteSpace="nowrap" data-state={t.state}>{t.word}</Tag> },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="tooling-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={next}
        moduleName="toolingRequests"
      />
    </Box>
  );
}
