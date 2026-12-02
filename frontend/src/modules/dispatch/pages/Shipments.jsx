import { useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "submitted"] },
  draft: { label: "Draft", color: "#E53E3E", statuses: ["draft"] },
  submitted: { label: "Submitted", color: "#3182CE", statuses: ["submitted"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Shipments (ERPNext: Shipment, owner 2026-12-02): what went by a courier or a parcel service. The search box (number,
 * AWB, carrier, the receiver, a challan), one tab per status, the table; Create for one typed (a sample, documents); a
 * challan's Shipment… link (Dispatch) makes one from it
 */
export default function Shipments() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Shipments | Parthoffset</title></Helmet>
      <ListingLayout
        url="/shipment"
        viewurl="/dispatch/shipment"
        updateurl="/dispatch/shipment/edit"
        searchFields={["number"]}
        preFilters={{ shipmentStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Shipment", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`shp-${r.number}`}>{r.number}</Text> },
          { name: "Pickup Date", value: "pickupDate", sortValue: null, render: (r) => (r.pickupDate ? formatDate(r.pickupDate) : "-") },
          { name: "Delivery To", value: "deliveryTo", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.deliveryTo || "-"}</Text> },
          { name: "Carrier", value: "carrier", sortValue: null, render: (r) => r.carrier || "-" },
          { name: "AWB Number", value: "awbNumber", sortValue: null, render: (r) => r.awbNumber || "-" },
          { name: "Parcels", value: "parcels", sortValue: null, render: (r) => formatNumber(r.parcels ?? 0) },
          { name: "Total Weight (Kg)", value: "totalWeight", sortValue: null, render: (r) => formatNumber(r.totalWeight ?? 0) },
          { name: "Tracking Status", value: "trackingStatus", sortValue: null, render: (r) => r.trackingStatus || "-" },
          { name: "Shipment Status", value: "shipmentStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="shp-tabs" />}
        createPermission={mayWrite}
        onCreateClick={() => navigate("/admin/dispatch/shipment/new")}
        updatePermission={mayWrite}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled"}
        moduleName="shipments"
      />
    </>
  );
}
