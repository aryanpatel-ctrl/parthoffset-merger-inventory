import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
  Box,
  HStack,
  Tooltip,
} from "@chakra-ui/react";
import {
  FiFileText,
  FiEdit3,
  FiCheckCircle,
  FiClock,
  FiRotateCcw,
  FiCalendar,
  FiCheck,
  FiXCircle,
} from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS } from "../listConfigs";
import { qk, useInvalidate, useStatsQuery } from "../../../api/query";
import { materialIssueService } from "../../../api/services/inventoryModule.service";
import { KPIGrid, ReasonDialog } from "../components";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";
import { isDraftDoc, docUrlOf } from "../utils/docLifecycle";
import { StatusIndicator } from "../../../shared/doc";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../../hooks/useCustomToast";

const serverUrl = import.meta.env.VITE_SERVER_URL;
// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.issue;

// KPI color mapping for Material Issue statuses
const ISSUE_KPI_CONFIG = {
  total: { label: "Total Issues", colorScheme: "blue", icon: FiFileText },
  draft: { label: "Draft", colorScheme: "gray", icon: FiEdit3 },
  issued: { label: "Issued", colorScheme: "green", icon: FiCheckCircle },
  pendingReturn: { label: "Pending Return", colorScheme: "warn", icon: FiClock },
  returned: { label: "Returned", colorScheme: "teal", icon: FiRotateCcw },
  todayCount: { label: "Today's Issues", colorScheme: "purple", icon: FiCalendar },
};

export default function MaterialIssue() {
  const { hasPermission } = usePermission();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");
  const { showSuccess, showError } = useCustomToast();

  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("issue", { onChange: () => setSelectedRows([]) });
  const invalidate = useInvalidate();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Action button states
  const [actionLoading, setActionLoading] = useState(null);
  const [cancelRow, setCancelRow] = useState(null);
  // Edit / delete need materialIssue_update; confirm and return need materialIssue_issue; cancel needs materialIssue_cancel
  const canUpdate = hasPermission("materialIssue_update");
  const canIssue = hasPermission("materialIssue_issue");
  const canCancel = hasPermission("materialIssue_cancel");

  // KPI Stats
  const { data: kpiStats, isLoading: kpiLoading } = useStatsQuery(qk.inventory.issue, materialIssueService.getStats);

  // Build KPI data array
  const kpiData = kpiStats
    ? [
        { key: "total", ...ISSUE_KPI_CONFIG.total, value: kpiStats.total || 0 },
        { key: "draft", ...ISSUE_KPI_CONFIG.draft, value: kpiStats.draft || 0 },
        { key: "issued", ...ISSUE_KPI_CONFIG.issued, value: kpiStats.issued || 0 },
        { key: "pendingReturn", ...ISSUE_KPI_CONFIG.pendingReturn, value: kpiStats.pendingReturn || 0 },
        { key: "returned", ...ISSUE_KPI_CONFIG.returned, value: kpiStats.returned || 0 },
        { key: "todayCount", ...ISSUE_KPI_CONFIG.todayCount, value: kpiStats.todayCount || 0 },
      ]
    : [];

  // Action Handlers
  const handleConfirmIssue = async (id) => {
    setActionLoading(id);
    try {
      const response = await materialIssueService.confirmIssue(id);
      if (response?.status) {
        showSuccess("Success", "Material issued successfully");
        invalidate("issue");
      }
    } catch (error) {
      showError("Error", error?.data?.errors?.[0] || error.message || "Failed to confirm issue");
    } finally {
      setActionLoading(null);
    }
  };

  // Cancel an issued issue: the issued material goes back into stock (ReasonDialog shows a failure)
  const handleCancelIssue = async (reason) => {
    setActionLoading(cancelRow._id);
    try {
      await materialIssueService.cancel(cancelRow._id, { reason });
      showSuccess("Cancelled", `${cancelRow.issueNumber || "Issue"} cancelled - the material is back in stock`);
      setCancelRow(null);
      invalidate("issue");
    } finally {
      setActionLoading(null);
    }
  };

  // Validation helper for Material Issue
  const validateIssueForConfirm = (row) => {
    const errors = [];
    if (!row.materialRequisition && !row.jobCard) errors.push("MR or Job Card");
    if (!row.items || row.items.length === 0) errors.push("items");
    else if (!row.items.some(i => (i.issuedQuantity || i.issuedQty) > 0)) errors.push("item quantities");
    if (!row.issueDate) errors.push("issue date");
    return errors;
  };

  // Render extra action buttons based on status
  const renderExtraActions = (row) => {
    const buttons = [];

    // Confirm Issue - Draft only
    if (row.issueStatus === "draft" && canIssue) {
      const validationErrors = validateIssueForConfirm(row);
      const canConfirm = validationErrors.length === 0;
      const tooltipLabel = canConfirm
        ? "Confirm Issue"
        : `Save first - Missing: ${validationErrors.join(", ")}`;

      buttons.push(
        <Tooltip
          key="confirm"
          label={tooltipLabel}
          placement="top"
        >
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiCheck color={canConfirm ? "#38A169" : "#A0AEC0"} />}
              onClick={() => canConfirm && handleConfirmIssue(row._id)}
              isLoading={actionLoading === row._id}
              isDisabled={!canConfirm}
              size="xs"
              aria-label="Confirm Issue"
            />
          </span>
        </Tooltip>
      );
    }

    // Record Return - while something issued is still out (navigate to return form)
    if (["issued", "partially_returned"].includes(row.issueStatus) && canIssue) {
      buttons.push(
        <Tooltip key="return" label="Record Return" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiRotateCcw color="#319795" />}
              onClick={() => navigate(`/admin/inventory/material-issue/return/${row._id}`)}
              size="xs"
              aria-label="Record Return"
            />
          </span>
        </Tooltip>
      );
    }

    // Cancel Issue - issued, nothing returned yet (the material goes back into stock)
    if (row.issueStatus === "issued" && canCancel) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel Issue" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiXCircle color="#E53E3E" />}
              onClick={() => setCancelRow(row)}
              isLoading={actionLoading === row._id}
              size="xs"
              aria-label="Cancel Issue"
            />
          </span>
        </Tooltip>
      );
    }

    return buttons.length > 0 ? <HStack spacing={1}>{buttons}</HStack> : null;
  };

  // Column definitions
  const columns = [
    {
      name: "Issue Number",
      value: "issueNumber",
      render: (row) => row.issueNumber || "-",
    },
    {
      name: "Job Card",
      value: ["jobCard", "jobCardNo", "jobCardNo"],
      render: (row) => row.jobCard?.jobCardNo?.jobCardNo || "-",
    },
    {
      name: "MR Reference",
      value: ["materialRequisition", "requisitionNo"],
      render: (row) => row.materialRequisition?.requisitionNo || "-",
    },
    {
      name: "Issue Date",
      value: "issueDate",
      render: (row) => formatDate(row.issueDate),
    },
    {
      name: "Issued To",
      value: ["issuedTo", "name"],
      render: (row) => row.issuedTo?.name || row.issuedTo?.username || "-",
    },
    {
      name: "Items",
      render: (row) => (
        <Badge colorScheme="blue">{row.items?.length || 0} items</Badge>
      ),
    },
    {
      name: "Status",
      value: "issueStatus",
      // The one status pill: label and colour from the status registry (same words as the document page)
      render: (row) => <StatusIndicator docType="issue" doc={row} />,
    },
  ];

  // Old links open the list with ?viewId=<id>: the document has its own page now
  if (viewId) return <Navigate to={docUrlOf("issue", viewId)} replace />;

  return (
    <Box display="flex" flexDirection="column" h="100%">

      {/* KPI Cards */}
      <Box flexShrink={0} mb={2}>
        <KPIGrid kpis={kpiData} loading={kpiLoading} />
      </Box>

      <Box flex="1" minH={0}>
        <ListingLayout
        key={statusView.activeView || "all"}
        columns={columns}
        url={statusView.url}
        preFilters={statusView.preFilters}
        extraButtons={<StatusViewButtons {...statusView} />}
        updateurl="/inventory/material-issue/edit"
        createurl="/inventory/material-issue/new"
        deleteurl={`${serverUrl}/inventory/material-issue`}
        deleteMessage="Are you sure you want to delete this Material Issue?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        query={query}
        searchFields={LIST.searchFields}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={hasPermission("materialIssue_create")}
        updatePermission={hasPermission("materialIssue_update")}
        // No materialIssue_delete permission: the server's DELETE checks materialIssue_update
        deletePermission={canUpdate}
        viewPermission={true}
        // Rows open the document page (UI standard: one URL per document)
        viewurl="/inventory/material-issue"
        showStatus={false}
        compactActions={true}
        // Only a draft can be edited or deleted (the server refuses the rest); once issued, the stock movements stay on record
        disableEditCondition={(row) => !isDraftDoc(row, "issue") || row.issueStatus !== "draft"}
        disableDeleteCondition={(row) => !isDraftDoc(row, "issue") || row.issueStatus !== "draft"}
        renderExtraActions={renderExtraActions}
        queryKey={LIST.queryKey}
        invalidateOnChange="issue"
        moduleName={LIST.moduleName}
        urlState
      />
      </Box>

      <ReasonDialog
        isOpen={!!cancelRow}
        title={`Cancel ${cancelRow?.issueNumber || "issue"}?`}
        prompt="Everything issued on this document goes back into stock and the issue becomes read-only. This cannot be undone."
        placeholder="Why is this issue cancelled?"
        confirmLabel="Cancel Issue"
        closeLabel="Keep Issue"
        minLength={5}
        onConfirm={handleCancelIssue}
        onClose={() => setCancelRow(null)}
        isLoading={!!cancelRow && actionLoading === cancelRow._id}
      />
    </Box>
  );
}
