import { useState } from "react";
import { Helmet } from "react-helmet";
import { Button, HStack, Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";
import QualityHoldDialog from "../components/QualityHoldDialog";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "on_hold", "released", "rejected"] },
  draft: { label: "Draft", color: "#718096", statuses: ["draft"] },
  on_hold: { label: "On Hold", color: "#DD6B20", statuses: ["on_hold"] },
  released: { label: "Released", color: "#1BC5BD", statuses: ["released"] },
  rejected: { label: "Rejected", color: "#E53E3E", statuses: ["rejected"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Quality Holds (owner 2026-12-21, plan.txt step 25): material lots found bad and held wherever they are, until QC
 * releases or rejects them. New Quality Hold here, or Put on Quality Hold on a batch's trace
 */
export default function QualityHolds() {
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  const [making, setMaking] = useState(false);
  return (
    <>
      <Helmet><title>Quality Holds | Parthoffset</title></Helmet>
      <ListingLayout
        url="/quality-hold"
        viewurl="/inventory/quality-hold"
        updateurl="/inventory/quality-hold"
        searchFields={["number"]}
        preFilters={{ qhStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Quality Hold", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`qh-${r.number}`}>{r.number}</Text> },
          { name: "Date", value: "createdAt", sortValue: null, render: (r) => formatDate(r.createdAt) },
          { name: "Batch", value: "batch", sortValue: null, render: (r) => r.batch },
          { name: "Item", value: "itemName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{r.itemName}</Text> },
          { name: "What was found", value: "reason", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="18rem">{r.reason}</Text> },
          { name: "At jobs", value: "atJobs", sortValue: null, render: (r) => (r.totals?.atJobs ? `${formatNumber(r.totals.atJobs)} ${r.uom}` : "-") },
          { name: "Status", value: "qhStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={(
          <HStack spacing={3}>
            <StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="qh-tabs" />
            {hasPermission("grn_qc") && <Button size="sm" variant="primary" onClick={() => setMaking(true)} data-testid="qh-new-button">New Quality Hold</Button>}
          </HStack>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission
        moduleName="qualityHolds"
      />
      <QualityHoldDialog isOpen={making} onClose={() => setMaking(false)} />
    </>
  );
}
