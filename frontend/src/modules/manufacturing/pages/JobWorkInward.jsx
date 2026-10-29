import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
} from "@chakra-ui/react";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import JobWorkChallanForm from "./JobWorkChallanForm";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Inward Status Badge (matches backend CHALLAN_STATUS)
const InwardStatusBadge = ({ status }) => {
  const statusConfig = {
    draft: { colorScheme: "gray", label: "Draft" },
    sent: { colorScheme: "blue", label: "Sent" },
    acknowledged: { colorScheme: "cyan", label: "Acknowledged" },
    in_process: { colorScheme: "purple", label: "In Process" },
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

// Quality Status Badge
const QualityStatusBadge = ({ status }) => {
  const statusConfig = {
    pending: { colorScheme: "gray", label: "Pending" },
    passed: { colorScheme: "green", label: "Passed" },
    failed: { colorScheme: "red", label: "Failed" },
    partial: { colorScheme: "orange", label: "Partial" },
  };

  const config = statusConfig[status] || { colorScheme: "gray", label: status || "-" };

  return (
    <Badge colorScheme={config.colorScheme} fontSize="xs">
      {config.label}
    </Badge>
  );
};

export default function JobWorkInward() {
  const { hasPermission } = usePermission();
  const [searchParams] = useSearchParams();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  const outwardId = searchParams.get("outwardId");

  // Column definitions
  const columns = [
    {
      name: "Inward Number",
      value: "challanNumber",
      render: (row) => row.challanNumber || "-",
    },
    {
      name: "Outward Ref",
      value: ["outwardChallanRef", "challanNumber"],
      render: (row) => row.outwardChallanRef?.challanNumber || "-",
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
      name: "Quality",
      value: "qualityStatus",
      render: (row) => <QualityStatusBadge status={row.qualityStatus} />,
    },
    {
      name: "Status",
      value: "challanStatus",
      render: (row) => <InwardStatusBadge status={row.challanStatus} />,
    },
  ];

  return (
    <>
      <Helmet>
        <title>Job Work Inward | Parthoffset</title>
      </Helmet>

      <ListingLayout
        columns={columns}
        url={`${serverUrl}/manufacturing/job-work?challanType=inward`}
        updateurl="/manufacturing/job-work-inward/edit"
        createurl={outwardId ? `/manufacturing/job-work-inward/create?outwardId=${outwardId}` : "/manufacturing/job-work-inward/create"}
        deleteurl={`${serverUrl}/manufacturing/job-work`}
        deleteMessage="Are you sure you want to delete this Inward Challan?"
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
