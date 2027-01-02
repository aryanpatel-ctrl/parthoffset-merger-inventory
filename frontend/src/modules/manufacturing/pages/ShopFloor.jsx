import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { ExpectedText } from "../components/Expected";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Box, Link, Tag, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import RowOpen from "../components/RowOpen";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { FLOOR_TABS, PRIORITY_WORDS } from "../woWords";

/**
 * The Shop Floor (the 40-page PDF pages 6, 10-11, 20, 22; owner 2026-12-25: the Schedule Board merged into it): the
 * work orders to schedule, released and running, one row each, with how many of its operations are placed, the last day
 * they run (red after the due day), how many are done and what stands now (To schedule, Running, Ready, Waiting, Done).
 * Each row opens its board: its operations as cards in sequence, each with its next button, each opening its operation.
 * The Job Sheet Preparation list's look; urgent first, then due
 */
export default function ShopFloor() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [tab, setTab] = useState("all");
  // An old link to the Schedule Board with ?wo= opens that work order's board
  const woId = params.get("wo");
  useEffect(() => { if (woId) navigate(`/admin/manufacturing/shop-floor/${woId}`, { replace: true }); }, [woId, navigate]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const loadCounts = useCallback(() => {
    apiClient.get("/shop-floor/work-orders/counts").then((res) => setCounts(res?.data || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  const tabs = Object.fromEntries(Object.entries(FLOOR_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));

  return (
    <Box data-testid="shop-floor">
      <Helmet><title>Shop Floor | Parthoffset</title></Helmet>
      <ListingLayout
        url="/shop-floor/work-orders"
        searchFields={["woNumber", "productName"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Work Order", value: "woNumber", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}`)} data-testid={`shop-floor-wo-${r.woNumber}`}>{r.woNumber}</Link> },
          { name: "Product", value: "productName", render: (r) => <Box as="span" display="inline-block" minW="140px" maxW="220px" whiteSpace="normal">{r.productName || "-"}</Box> },
          { name: "Priority", value: "priority", render: (r) => PRIORITY_WORDS[r.priority] || r.priority },
          { name: "Due", value: "dueDate", render: (r) => (r.dueDate ? formatDate(r.dueDate) : "-") },
          { name: "Placed", value: "placed", render: (r) => <span data-testid="sb-row-placed">{`${r.placed} of ${r.operations}`}</span> },
          { name: "Ends", value: "ends", render: (r) => (r.ends ? <Text as="span" color={r.dueDate && r.ends > String(r.dueDate).slice(0, 10) ? "red.600" : "green.700"}>{formatDate(r.ends)}</Text> : "-") },
          { name: "Operations done", value: "done", render: (r) => `${r.done} of ${r.operations}` },
          { name: "Will give (pcs)", value: "forecast", sortValue: null, render: (r) => <ExpectedText forecast={r.forecast} /> },
          { name: "Now", value: "tab", render: (r) => <Tag size="sm" variant="solid" bg={FLOOR_TABS[r.tab]?.color} color="white" whiteSpace="nowrap" data-state={r.tab}>{FLOOR_TABS[r.tab]?.label || r.tab}</Tag> },
          { name: "Operations now", value: "now", render: (r) => <Text as="span" display="inline-block" minW="160px" maxW="320px" whiteSpace="normal">{r.now}</Text> },
        ]}
        extraButtons={(
          <>
            <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="shop-floor-tabs" />
            <CustomButton onClick={() => navigate("/admin/manufacturing/shop-floor/machines")} style={{ height: "1.5rem", fontSize: "0.75rem" }} data-testid="shop-floor-machines">By machine</CustomButton>
          </>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={(r) => <RowOpen onOpen={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}`)} label="Open board" testId={`shop-floor-open-${r.woNumber}`} />}
        moduleName="shopFloor"
      />
    </Box>
  );
}
