import { useState } from "react";
import { Navigate, useSearchParams, useNavigate } from "react-router-dom";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
  Box,
  HStack,
  Tooltip,
} from "@chakra-ui/react";
import { FiXCircle, FiSend, FiShield, FiRotateCcw } from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import CustomButton from "../../../shared/components/forms/CustomButton";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, supplierNameOf } from "../listConfigs";
import { useInvalidate } from "../../../api/query";
import { grnService } from "../../../api/services/inventoryModule.service";
import { ReasonDialog } from "../components";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";
import { docstatusOf, docUrlOf, DOCSTATUS } from "../utils/docLifecycle";
import { StatusIndicator } from "../../../shared/doc";
import useAmend from "../utils/useAmend";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../../hooks/useCustomToast";

// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.grn;


export default function GoodsReceiptNote() {
  const { hasPermission } = usePermission();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();

  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("grn", { onChange: () => setSelectedRows([]) });
  const invalidate = useInvalidate();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Check if coming from PO
  const poId = searchParams.get("poId");
  const viewId = searchParams.get("viewId");

  // Action button states
  const [actionLoading, setActionLoading] = useState(null);
  // GRN being cancelled (reason dialog)
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  // Cancelled GRN -> new draft copy (opens it)
  const { amend, amending } = useAmend({ docType: "grn", amendFn: grnService.amend, invalidate: "grn" });

  const canUpdate = hasPermission("grn_update");



  // Action Handlers
  const handleSubmitForQC = async (id) => {
    setActionLoading(id);
    try {
      const response = await grnService.submitQC(id);
      if (response?.status) {
        showSuccess("Sent to Quality Check", "The GRN is waiting for the inspection");
        invalidate("grn");
      }
    } catch (error) {
      showError("Not submitted for QC", error.message || "Failed to submit for QC");
    } finally {
      setActionLoading(null);
    }
  };

  // Cancel with a reason; throws so the dialog shows the error
  const handleCancelGRN = async (reason) => {
    setCancelling(true);
    try {
      const response = await grnService.cancel(cancelTarget._id, { reason });
      if (response && response.status === false) throw new Error(response.message || "Failed to cancel GRN");
      showSuccess("GRN cancelled", `${cancelTarget.grnNumber} cancelled`);
      invalidate("grn");
      setCancelTarget(null);
    } finally {
      setCancelling(false);
    }
  };

  // Validation helper for GRN
  const validateGRNForSubmit = (row) => {
    const errors = [];
    if (!row.purchaseOrder) errors.push("purchase order");
    if (!row.items || row.items.length === 0) errors.push("items");
    if (!row.receiptDate) errors.push("receipt date");
    return errors;
  };

  // Render extra action buttons based on status
  const renderExtraActions = (row) => {
    const buttons = [];

    const docstatus = docstatusOf(row, "grn");

    // Send to QC - Draft only
    if (row.grnStatus === "draft" && canUpdate) {
      const validationErrors = validateGRNForSubmit(row);
      const canSubmit = validationErrors.length === 0;
      const tooltipLabel = canSubmit
        ? "Send to QC"
        : `Save first - Missing: ${validationErrors.join(", ")}`;

      buttons.push(
        <Tooltip
          key="submit"
          label={tooltipLabel}
          placement="top"
        >
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiSend color={canSubmit ? "#0073e9" : "#A0AEC0"} />}
              onClick={() => canSubmit && handleSubmitForQC(row._id)}
              isLoading={actionLoading === row._id}
              isDisabled={!canSubmit}
              size="xs"
              aria-label="Send to QC"
            />
          </span>
        </Tooltip>
      );
    }

    // Sent to QC and not posted yet: the inspection, Skip / Reset QC and posting happen in Quality Check
    if (["pending_qc", "qc_passed", "qc_failed"].includes(row.grnStatus) && !row.postedToInventory) {
      buttons.push(
        <Tooltip key="qc" label="Open Quality Check" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiShield color="#9857FF" />}
              onClick={() => navigate(`/admin/inventory/quality-check/${row._id}`)}
              size="xs"
              aria-label="Open Quality Check"
            />
          </span>
        </Tooltip>
      );
    }

    // Cancel - after the draft stage, as on the GRN page and the server: a posted GRN takes its stock back out,
    // so it also needs grn_post
    const canCancelRow = docstatus !== DOCSTATUS.CANCELLED
      && (row.grnStatus === "posted" ? canUpdate && hasPermission("grn_post") : ["pending_qc", "qc_passed", "qc_failed"].includes(row.grnStatus) && canUpdate);
    if (canCancelRow) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel GRN" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiXCircle color="#E53E3E" />}
              onClick={() => setCancelTarget(row)}
              size="xs"
              aria-label="Cancel GRN"
            />
          </span>
        </Tooltip>
      );
    }

    // Amend - cancelled GRN -> new draft copy
    if (docstatus === DOCSTATUS.CANCELLED && hasPermission("grn_create")) {
      buttons.push(
        <Tooltip key="amend" label="Amend (new draft copy)" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiRotateCcw color="#0073e9" />}
              onClick={() => amend(row._id)}
              isLoading={amending}
              size="xs"
              aria-label="Amend GRN"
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
      name: "GRN Number",
      value: "grnNumber",
      render: (row) => row.grnNumber || "-",
    },
    {
      name: "PO Reference",
      value: ["purchaseOrder", "poNumber"],
      render: (row) => row.purchaseOrder?.poNumber || "-",
    },
    {
      name: "Supplier",
      value: ["supplier", "supplierName"],
      render: (row) => supplierNameOf(row) || "-",
    },
    {
      name: "Receipt Date",
      value: "receiptDate",
      render: (row) => formatDate(row.receiptDate),
    },
    {
      name: "Items",
      render: (row) => (
        <>{row.items?.length || 0} {(row.items?.length || 0) === 1 ? "item" : "items"}</>
      ),
    },
    {
      name: "Status",
      value: "grnStatus",
      // The one status pill: label and colour from the status registry (same words as the GRN page)
      render: (row) => <StatusIndicator docType="grn" doc={row} />,
    },
  ];

  // Old links open the list with ?viewId=<id>: the document has its own page now
  if (viewId) return <Navigate to={docUrlOf("grn", viewId)} replace />;

  return (
    <Box display="flex" flexDirection="column" h="100%">


      <Box flex="1" minH={0}>
        <ListingLayout
          key={statusView.activeView || "all"}
          columns={columns}
          url={statusView.url}
          preFilters={statusView.preFilters}
          extraButtons={<StatusViewButtons {...statusView} />}
          extraButtonsRight={<CustomButton designType={3} style={{ height: "1.75rem", fontSize: "0.75rem" }} onClick={() => navigate("/admin/inventory/customer-paper")} data-testid="customer-paper-open">Customer&apos;s Paper</CustomButton>}
          updateurl="/inventory/grn/edit"
          createurl={poId ? `/inventory/grn/new?poId=${poId}` : "/inventory/grn/new"}
          deleteurl="/inventory/grn"
          deleteMessage="Are you sure you want to delete this GRN?"
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          query={query}
          searchFields={LIST.searchFields}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={hasPermission("grn_create")}
          // Editing / deleting a draft GRN is the receiver's job: grn_update AND grn_create (grn.routes receiverRight)
          updatePermission={hasPermission("grn_update") && hasPermission("grn_create")}
          deletePermission={hasPermission("grn_update") && hasPermission("grn_create")}
          viewPermission={true}
          // A row opens the GRN's own page (UI standard: one URL per document)
          viewurl="/inventory/grn"
          showStatus={false}
          compactActions={true}
          disableEditCondition={(row) => docstatusOf(row, "grn") !== DOCSTATUS.DRAFT || ["posted", "cancelled"].includes(row.grnStatus)}
          // Only a draft can be deleted (later stages are cancelled instead)
          disableDeleteCondition={(row) => docstatusOf(row, "grn") !== DOCSTATUS.DRAFT || row.grnStatus !== "draft"}
          renderExtraActions={renderExtraActions}
          queryKey={LIST.queryKey}
          invalidateOnChange="grn"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>

      {/* Cancel GRN dialog */}
      <ReasonDialog
        isOpen={!!cancelTarget}
        title={`Cancel ${cancelTarget?.grnNumber || "GRN"}?`}
        prompt={
          cancelTarget?.grnStatus === "posted"
            ? "The stock received by this GRN is taken back out and the PO's received quantities go back, so the goods can be received again. This cannot be undone."
            : "Nothing was added to stock yet. The GRN is closed and its quantities can be received on a new GRN. This cannot be undone."
        }
        placeholder="Reason for cancelling (at least 5 characters)"
        confirmLabel="Cancel GRN"
        closeLabel="Keep GRN"
        minLength={5}
        onConfirm={handleCancelGRN}
        onClose={() => setCancelTarget(null)}
        isLoading={cancelling}
      />
    </Box>
  );
}
