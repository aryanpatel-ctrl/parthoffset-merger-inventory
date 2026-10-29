import { useState } from "react";
import { Helmet } from "react-helmet";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
  Text,
} from "@chakra-ui/react";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import JobWorkChallanForm from "./JobWorkChallanForm";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Challan Status Badge (matches backend CHALLAN_STATUS)
const ChallanStatusBadge = ({ status }) => {
  const statusConfig = {
    draft: { colorScheme: "gray", label: "Draft" },
    sent: { colorScheme: "blue", label: "Sent" },
    acknowledged: { colorScheme: "cyan", label: "Acknowledged" },
    in_process: { colorScheme: "purple", label: "In Progress" },
    ready: { colorScheme: "orange", label: "Ready" },
    received: { colorScheme: "green", label: "Received" },
    closed: { colorScheme: "teal", label: "Closed" },
    cancelled: { colorScheme: "red", label: "Cancelled" },
  };

  const config = statusConfig[status] || { colorScheme: "gray", label: status };

  return (
    <Badge colorScheme={config.colorScheme} fontSize="xs" px={2} py={1} borderRadius="md">
      {config.label}
    </Badge>
  );
};

export default function JobWorkOutward() {
  const { hasPermission } = usePermission();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Column definitions
  const columns = [
    {
      name: "Challan Number",
      value: "challanNumber",
      render: (row) => row.challanNumber || "-",
    },
    {
      name: "Job Card",
      value: ["jobCard", "jobCardNo", "jobCardNo"],
      render: (row) => row.jobCard?.jobCardNo?.jobCardNo || "-",
    },
    {
      name: "Vendor",
      value: ["vendor", "vendorName"],
      render: (row) => row.vendor?.vendorName || "-",
    },
    {
      name: "Process",
      value: "processType",
      render: (row) => (
        <Badge colorScheme="purple">{row.processType || "-"}</Badge>
      ),
    },
    {
      name: "Items",
      render: (row) => (
        <Badge colorScheme="blue">{row.items?.length || 0} items</Badge>
      ),
    },
    {
      name: "Challan Date",
      value: "challanDate",
      render: (row) => formatDate(row.challanDate),
    },
    {
      name: "Due Date",
      value: "expectedReturnDate",
      render: (row) => formatDate(row.expectedReturnDate),
    },
    {
      name: "Wastage %",
      value: "wastagePercent",
      render: (row) => (
        <Text fontSize="xs">{row.wastagePercent ? `${row.wastagePercent}%` : "-"}</Text>
      ),
    },
    {
      name: "Status",
      value: "challanStatus",
      render: (row) => <ChallanStatusBadge status={row.challanStatus} />,
    },
  ];

  return (
    <>
      <Helmet>
        <title>Job Work Outward | Parthoffset</title>
      </Helmet>

      <ListingLayout
        columns={columns}
        url={`${serverUrl}/manufacturing/job-work?challanType=outward`}
        updateurl="/manufacturing/job-work-outward/edit"
        createurl="/manufacturing/job-work-outward/create"
        deleteurl={`${serverUrl}/manufacturing/job-work`}
        deleteMessage="Are you sure you want to delete this Outward Challan?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["challanNumber", "processType", "remarks"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={hasPermission("jobWork_create")}
        updatePermission={hasPermission("jobWork_update")}
        deletePermission={hasPermission("jobWork_update")}
        viewPermission={true}
        ViewComponent={JobWorkChallanForm}
        showStatus={false}
        compactActions={true}
        disableEditCondition={(row) => row.challanStatus !== "draft"}
        disableDeleteCondition={(row) => row.challanStatus !== "draft"}
        moduleName="jobWorkChallan"
      />
    </>
  );
}
