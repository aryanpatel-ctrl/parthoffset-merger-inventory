import { useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Text } from "@chakra-ui/react";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../manufacturing/components/JobSheetParts";

/** One tab per status, ERPNext's words and colours (delivery_trip_list.js) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "scheduled", "in_transit", "completed"] },
  draft: { label: "Draft", color: "#E53E3E", statuses: ["draft"] },
  scheduled: { label: "Scheduled", color: "#DD6B20", statuses: ["scheduled"] },
  in_transit: { label: "In Transit", color: "#DD6B20", statuses: ["in_transit"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Delivery Trips (ERPNext: Delivery Trip, owner 2026-12-02): a vehicle and its driver leaving with stops, each a
 * customer's address and the dispatch delivered there. The search box (number, vehicle, driver, a stop's customer or
 * challan), one tab per status, the table; Create opens a new trip; each row's View and Edit (a draft; a submitted one's
 * stops are ticked Visited there)
 */
export default function DeliveryTrips() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");

  return (
    <>
      <Helmet><title>Delivery Trips | Parthoffset</title></Helmet>
      <ListingLayout
        url="/delivery-trip"
        viewurl="/dispatch/delivery-trip"
        updateurl="/dispatch/delivery-trip/edit"
        searchFields={["number"]}
        preFilters={{ tripStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Delivery Trip", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`dt-${r.number}`}>{r.number}</Text> },
          { name: "Departure Time", value: "departureTime", sortValue: null, render: (r) => (r.departureTime ? formatDateTime(r.departureTime) : "-") },
          { name: "Vehicle", value: "vehicle", sortValue: null, render: (r) => r.vehicle || "-" },
          { name: "Driver Name", value: "driverName", sortValue: null, render: (r) => r.driverName || "-" },
          { name: "Customers", value: "customers", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{(r.customers || []).join(", ") || "-"}</Text> },
          { name: "Stops", value: "stops", sortValue: null, render: (r) => `${r.visited ?? 0} of ${r.stops ?? 0} visited` },
          { name: "Distance (Km)", value: "totalDistance", sortValue: null, render: (r) => (r.totalDistance === null || r.totalDistance === undefined ? "-" : formatNumber(r.totalDistance)) },
          { name: "Trip Status", value: "tripStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="dt-tabs" />}
        createPermission={mayWrite}
        onCreateClick={() => navigate("/admin/dispatch/delivery-trip/new")}
        updatePermission={mayWrite}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === "cancelled"}
        moduleName="deliveryTrips"
      />
    </>
  );
}
