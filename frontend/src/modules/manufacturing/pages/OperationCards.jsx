import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs, registryTabs } from "../components/JobSheetParts";

/** One tab per status (owner 2026-11-17: the tabs an Operation Card needs, no status dropdown), in the order of the work */
// Each status in the words and colour of the card page's pill (statusRegistry "operationCard"); All leaves cancelled out
const TABS = registryTabs("operationCard", ["open", "work_in_progress", "on_hold", "completed", "cancelled"], ["open", "work_in_progress", "on_hold", "completed"]);
/** Nothing is left to do on a cancelled card: its row is only viewed. A completed one may still have its last entry
 * reversed, a check or downtime made from it, or (a rework card) its reworked pieces received, as on its own page */
const DONE = ["cancelled"];

/**
 * 3 Shop Floor › Operation Cards (backend/docs/manufacturing-erp-flow.md F4; owner 2026-11-17: as Work Orders, the Job
 * Sheet Preparation list): every step of the jobs in production. The search box, one tab per status, the table, and each
 * row's Actions: View (the card, read only) and Edit (the card with its next-step button on top). Edit is greyed out
 * once the card is cancelled. Cards are made by their job's Send for material issue, never from here
 */
export default function OperationCards() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Operation Cards | Parthoffset</title></Helmet>
      <ListingLayout
        url="/operation-cards"
        viewurl="/manufacturing/operation-cards"
        updateurl="/manufacturing/operation-cards/edit"
        searchFields={["number"]}
        preFilters={{ opcStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Card No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`opc-row-${r.number}`}>{r.number}</Text> },
          { name: "Job Card No", value: "jobNumber", sortValue: "job", render: (r) => r.jobNumber || "-" },
          { name: "Step", value: "seq", sortValue: null, render: (r) => String(r.seq) },
          { name: "Operation", value: "label", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.label}</Text> },
          { name: "Workstation", value: "machineName", sortValue: "machine", render: (r) => r.machineName || "-" },
          // ERPNext's Job Card: Expected Start Date and Expected End Date (the card's booking on its workstation)
          { name: "Expected Start", value: "plannedStart", sortValue: "plannedStart", render: (r) => (r.plannedStart ? formatDateTime(r.plannedStart) : "-") },
          { name: "Expected End", value: "plannedEnd", sortValue: "plannedEnd", render: (r) => (r.plannedEnd ? formatDateTime(r.plannedEnd) : "-") },
          { name: "For quantity", value: "plannedIn", sortValue: null, render: (r) => `${formatNumber(r.plannedIn)} ${r.unitIn}` },
          { name: "Good", value: "good", sortValue: null, render: (r) => (r.good ? formatNumber(r.good) : "-") },
          { name: "Waste", value: "waste", sortValue: null, render: (r) => (r.waste ? formatNumber(r.waste) : "-") },
          // Owner 2026-11-19: a step not started yet starts on its own material and tools
          { name: "Can Start", value: (r) => (r.readiness ? (r.readiness.ready ? "Ready" : "Waiting") : ""), sortValue: null, render: (r) => (!r.readiness ? "-" : (
            <Text as="span" fontSize="xs" fontWeight="semibold" color={r.readiness.ready ? "green.600" : "orange.600"} title={r.readiness.waiting.join("\n")} data-testid={`opc-ready-${r.number}`}>
              {r.readiness.ready ? "Ready" : `Waiting: ${r.readiness.waiting[0]}${r.readiness.waiting.length > 1 ? ` +${r.readiness.waiting.length - 1}` : ""}`}
            </Text>
          )) },
          { name: "Card Status", value: "opcStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="opc-tabs" />}
        createPermission={false}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => DONE.includes(r.status)}
        moduleName="operationCards"
      />
    </>
  );
}
