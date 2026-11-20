import { useState } from "react";
import { Helmet } from "react-helmet";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** One tab per status (owner 2026-11-17: the tabs a Downtime Entry needs, no status dropdown), in the order of the work */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["running", "ended"] },
  running: { label: "Down now", color: "#805AD5", statuses: ["running"] },
  ended: { label: "Ended", color: "#1BC5BD", statuses: ["ended"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const when = (local) => (local ? local.replace("T", " ") : "");

/**
 * Downtime Entries (backend/docs/manufacturing-erp-flow.md F9; owner 2026-11-17: as Work Orders, the Job Sheet
 * Preparation list): each time a machine stopped and why. The search box, one tab per status, the table, and each row's
 * Actions: View (the entry, read only) and Edit (the entry with its next step on top: End now while the machine is down).
 * Edit is greyed out once it is cancelled. Create: a new entry (one also comes from an Operation Card's Create ▾)
 */
export default function DowntimeEntries() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Downtime Entries | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}/downtime-entries`}
        viewurl="/manufacturing/downtime"
        updateurl="/manufacturing/downtime/edit"
        createurl="/manufacturing/downtime/new"
        searchFields={["number"]}
        preFilters={{ downtimeStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Entry No", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`dte-${r.number}`}>{r.number}</Text> },
          { name: "Workstation", value: "machineName", sortValue: "machine", render: (r) => r.machineName || "-" },
          { name: "Stop Reason", value: "reason", render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.reason || "-"}</Text> },
          { name: "From", value: "from", sortValue: "fromAt", render: (r) => <Text as="span" whiteSpace="nowrap">{when(r.from) || "-"}</Text> },
          { name: "To", value: "to", sortValue: "toAt", render: (r) => (r.to ? <Text as="span" whiteSpace="nowrap">{when(r.to)}</Text> : <Text as="span" color="indicator.orange.fg">still down</Text>) },
          { name: "Minutes", value: "minutes", render: (r) => <Text as="span" whiteSpace="nowrap">{hm(r.minutes ?? 0)}</Text> },
          { name: "Job / Card", value: "opcNumber", sortValue: null, render: (r) => (r.opcNumber ? [r.jobNumber, r.opcNumber].filter(Boolean).join(" · ") : "-") },
          { name: "Downtime Status", value: "downtimeStatus", sortValue: "status", render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="dte-tabs" />}
        createPermission={hasPermission("jobcardgenerate_update")}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled"}
        moduleName="downtimeEntries"
      />
    </>
  );
}
