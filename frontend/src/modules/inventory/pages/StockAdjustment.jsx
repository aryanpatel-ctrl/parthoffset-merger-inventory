import { useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router-dom";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
  Text,
  Box,
  HStack,
  Tooltip,
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  Button,
  Input,
} from "@chakra-ui/react";
import {
  FiSend,
  FiCheck,
  FiX,
  FiDatabase,
  FiXCircle,
  FiCopy,
} from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS } from "../listConfigs";
import { useInvalidate } from "../../../api/query";
import { stockAdjustmentService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { useUser } from "../../../Admin/context/UserContext";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../../hooks/useCustomToast";
// The one status pill: labels and colours from the status registry, the same as on the document page
import { StatusIndicator } from "../../../shared/doc";
import { ReasonDialog } from "../components";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { isDraftDoc, isCancelledDoc, docUrlOf } from "../utils/docLifecycle";
import { useAmend } from "../utils/useAmend";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CountRackDialog from "../pallets/CountRackDialog";
import StatusViewButtons from "../components/StatusViewButtons";
import useStatusView from "../hooks/useStatusView";

// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.adjustment;

export default function StockAdjustment() {
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  // Type and reason labels come from the server (GET /inventory/settings/enums)
  const { labelOf } = useInventoryEnums();
  const cancelRef = useRef();
  // Old links opened a popup with ?viewId=<id>: the adjustment now has its own page
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");

  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar, with their counts, kept in the URL (?view=); the chosen one again shows all
  const statusView = useStatusView("adjustment", { onChange: () => setSelectedRows([]) });
  const invalidate = useInvalidate();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Action button states
  const [actionLoading, setActionLoading] = useState(null);
  const [rejectDialogId, setRejectDialogId] = useState(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [cancelRow, setCancelRow] = useState(null);
  const [counting, setCounting] = useState(false);

  // Same permissions the server checks: submit / cancel _update, approve / reject _approve, post _post,
  // amend (a new draft) _create
  const canUpdate = hasPermission("stockAdjustment_update");
  const canApprove = hasPermission("stockAdjustment_approve");
  const canPost = hasPermission("stockAdjustment_post");
  const canAmend = hasPermission("stockAdjustment_create");
  // An adjustment the user created is approved by them only with the own right "Approve own adjustment" (by role;
  // Super Admin holds it). The approval rules say which own rights the signed-in user holds; the server checks again
  const { user, isSuperAdmin } = useUser() || {};
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    enabled: canApprove && !isSuperAdmin,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  const ownApproveBlocked = (row) => !isSuperAdmin && !!user?._id && String(row?.createdBy?._id || row?.createdBy || "") === String(user._id) && !approvalRules.data?.ownRights?.adjustment;
  const ownAdjustmentRight = approvalRules.data?.ownRightLabels?.adjustment || "Approve own adjustment";
  const { amend, amending } = useAmend({
    docType: "adjustment",
    amendFn: stockAdjustmentService.amend,
    invalidate: "adjustment",
  });

  // Action Handlers
  const handleSubmitForApproval = async (id) => {
    setActionLoading(id);
    try {
      const response = await stockAdjustmentService.submit(id);
      if (response?.status) {
        showSuccess("Submitted", "Stock Reconciliation submitted for approval");
        invalidate("adjustment");
      }
    } catch (error) {
      showError("Not submitted", error.message || "Failed to submit adjustment");
    } finally {
      setActionLoading(null);
    }
  };

  const handleApprove = async (id) => {
    setActionLoading(id);
    try {
      const response = await stockAdjustmentService.approve(id);
      if (response?.status) {
        showSuccess("Approved", "Stock Reconciliation approved");
        invalidate("adjustment");
      }
    } catch (error) {
      showError("Not approved", error.message || "Failed to approve adjustment");
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async () => {
    if (!rejectionReason.trim()) {
      showError("Reason needed", "Please provide a rejection reason");
      return;
    }
    setActionLoading(rejectDialogId);
    try {
      const response = await stockAdjustmentService.reject(rejectDialogId, { reason: rejectionReason.trim() });
      if (response?.status) {
        showSuccess("Rejected", "Stock Reconciliation rejected");
        setRejectDialogId(null);
        setRejectionReason("");
        invalidate("adjustment");
      }
    } catch (error) {
      showError("Not rejected", error.message || "Failed to reject adjustment");
    } finally {
      setActionLoading(null);
    }
  };

  const handlePostToStock = async (id) => {
    setActionLoading(id);
    try {
      const response = await stockAdjustmentService.post(id);
      if (response?.status) {
        showSuccess("Posted", "Stock Reconciliation submitted to stock");
        invalidate("adjustment");
      }
    } catch (error) {
      showError("Not posted", error.message || "Failed to post adjustment");
    } finally {
      setActionLoading(null);
    }
  };

  // Cancel a posted adjustment: its stock change is reversed (ReasonDialog shows a failure)
  const handleCancel = async (reason) => {
    setActionLoading(cancelRow._id);
    try {
      await stockAdjustmentService.cancel(cancelRow._id, { reason });
      showSuccess("Cancelled", `${cancelRow.adjustmentNumber || "Stock Reconciliation"} cancelled - its stock change was reversed`);
      setCancelRow(null);
      invalidate("adjustment");
    } finally {
      setActionLoading(null);
    }
  };

  const handleAmend = async (id) => {
    setActionLoading(id);
    try {
      await amend(id);
    } finally {
      setActionLoading(null);
    }
  };

  // Validation helper for Stock Adjustment
  const validateAdjustmentForSubmit = (row) => {
    const errors = [];
    if (!row.adjustmentType) errors.push("adjustment type");
    if (!row.reasonCode) errors.push("reason code");
    if (!row.items || row.items.length === 0) errors.push("items");
    if (!row.adjustmentDate) errors.push("adjustment date");
    return errors;
  };

  // Render extra action buttons based on status
  const renderExtraActions = (row) => {
    const buttons = [];

    // Submit for Approval - Draft only
    if (row.adjustmentStatus === "draft" && canUpdate) {
      const validationErrors = validateAdjustmentForSubmit(row);
      const canSubmit = validationErrors.length === 0;
      const tooltipLabel = canSubmit
        ? "Submit for Approval"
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
              onClick={() => canSubmit && handleSubmitForApproval(row._id)}
              isLoading={actionLoading === row._id}
              isDisabled={!canSubmit}
              size="xs"
              aria-label="Submit for Approval"
            />
          </span>
        </Tooltip>
      );
    }

    // Approve/Reject - Pending Approval only
    if (row.adjustmentStatus === "pending_approval" && canApprove) {
      buttons.push(
        <Tooltip key="approve" label={ownApproveBlocked(row) ? `You created it: only a role with '${ownAdjustmentRight}' may approve it` : "Approve Adjustment"} placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiCheck color="#38A169" />}
              onClick={() => handleApprove(row._id)}
              isDisabled={ownApproveBlocked(row)}
              isLoading={actionLoading === row._id}
              size="xs"
              aria-label="Approve"
            />
          </span>
        </Tooltip>,
        <Tooltip key="reject" label="Reject Adjustment" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiX color="#E53E3E" />}
              onClick={() => setRejectDialogId(row._id)}
              size="xs"
              aria-label="Reject"
            />
          </span>
        </Tooltip>
      );
    }

    // Post to Stock - Approved only
    if (row.adjustmentStatus === "approved" && canPost) {
      buttons.push(
        <Tooltip key="post" label="Post to Stock" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiDatabase color="#319795" />}
              onClick={() => handlePostToStock(row._id)}
              isLoading={actionLoading === row._id}
              size="xs"
              aria-label="Post to Stock"
            />
          </span>
        </Tooltip>
      );
    }

    // Cancel - Posted only (the stock change is reversed)
    if (row.adjustmentStatus === "posted" && canUpdate) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel Adjustment" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiXCircle color="#E53E3E" />}
              onClick={() => setCancelRow(row)}
              isLoading={actionLoading === row._id}
              size="xs"
              aria-label="Cancel Adjustment"
            />
          </span>
        </Tooltip>
      );
    }

    // Amend - Cancelled: a corrected draft copy
    if (isCancelledDoc(row, "adjustment") && canAmend) {
      buttons.push(
        <Tooltip key="amend" label="Amend (new draft from this one)" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiCopy color="#0073e9" />}
              onClick={() => handleAmend(row._id)}
              isLoading={actionLoading === row._id && amending}
              isDisabled={amending}
              size="xs"
              aria-label="Amend"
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
      name: "ID",
      value: "adjustmentNumber",
      render: (row) => row.adjustmentNumber || "-",
    },
    {
      name: "Type",
      value: "adjustmentType",
      render: (row) => (
        <Text fontSize="sm" maxW="150px" isTruncated>
          {labelOf("adjustmentTypes", row.adjustmentType) || "-"}
        </Text>
      ),
    },
    {
      name: "Reason",
      value: "reasonCode",
      render: (row) => (
        <Text fontSize="sm" maxW="150px" isTruncated>
          {labelOf("adjustmentReasons", row.reasonCode) || "-"}
        </Text>
      ),
    },
    {
      name: "Items",
      render: (row) => (
        <>{row.items?.length || 0} {(row.items?.length || 0) === 1 ? "item" : "items"}</>
      ),
    },
    {
      name: "Posting Date",
      value: "adjustmentDate",
      render: (row) => formatDate(row.adjustmentDate),
    },
    {
      name: "Audit Reference",
      value: ["inventoryAudit", "auditNumber"],
      render: (row) => row.inventoryAudit?.auditNumber || "-",
    },
    {
      name: "Status",
      value: "adjustmentStatus",
      render: (row) => <StatusIndicator docType="adjustment" doc={row} />,
    },
  ];

  // Old links open the list with ?viewId=<id>: the document has its own page now
  if (viewId) return <Navigate to={docUrlOf("adjustment", viewId)} replace />;

  return (
    <Box display="flex" flexDirection="column" h="100%">

      <Box flex="1" minH={0}>
        <ListingLayout
          key={statusView.activeView || "all"}
          columns={columns}
          url={statusView.url}
          preFilters={statusView.preFilters}
          extraButtons={<StatusViewButtons {...statusView} />}
          extraButtonsRight={hasPermission("stockAdjustment_create") ? <CustomButton designType={3} style={{ height: "1.75rem", fontSize: "0.75rem" }} onClick={() => setCounting(true)} data-testid="count-a-rack">Count a rack</CustomButton> : null}
          updateurl="/inventory/stock-adjustment/edit"
          createurl="/inventory/stock-adjustment/new"
          deleteurl="/inventory/adjustments"
          deleteMessage="Are you sure you want to delete this Stock Reconciliation?"
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          query={query}
          searchFields={LIST.searchFields}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={hasPermission("stockAdjustment_create")}
          updatePermission={hasPermission("stockAdjustment_update")}
          deletePermission={hasPermission("stockAdjustment_delete")}
          viewPermission={true}
          // A row opens the adjustment's own page (/admin/inventory/stock-adjustment/:id)
          viewurl="/inventory/stock-adjustment"
          showStatus={false}
          compactActions={true}
          // Only a draft can be edited or deleted (the server refuses the rest)
          disableEditCondition={(row) => !isDraftDoc(row, "adjustment") || row.adjustmentStatus !== "draft"}
          disableDeleteCondition={(row) => !isDraftDoc(row, "adjustment") || row.adjustmentStatus !== "draft"}
          renderExtraActions={renderExtraActions}
          queryKey={LIST.queryKey}
          invalidateOnChange="adjustment"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>

      {counting && <CountRackDialog onClose={() => setCounting(false)} onCounted={() => invalidate("adjustment")} />}
      <ReasonDialog
        isOpen={!!cancelRow}
        title={`Cancel ${cancelRow?.adjustmentNumber || "adjustment"}?`}
        prompt="The stock change this adjustment made is reversed (the opposite quantity is booked on every item) and the adjustment becomes read-only. Amend it afterwards to make a corrected one."
        placeholder="Why is this adjustment cancelled?"
        confirmLabel="Cancel Adjustment"
        closeLabel="Keep Adjustment"
        minLength={5}
        onConfirm={handleCancel}
        onClose={() => setCancelRow(null)}
        isLoading={!!cancelRow && actionLoading === cancelRow._id}
      />

      {/* Reject Dialog */}
      <AlertDialog
        isOpen={!!rejectDialogId}
        leastDestructiveRef={cancelRef}
        onClose={() => {
          setRejectDialogId(null);
          setRejectionReason("");
        }}
        isCentered
        size="sm"
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="sm" fontWeight="600" py={2} px={3}>
              Reject Stock Reconciliation
            </AlertDialogHeader>
            <AlertDialogBody py={2} px={3}>
              <Text fontSize="xs" mb={2}>Please provide a reason for rejection:</Text>
              <Input
                size="sm"
                placeholder="Enter rejection reason..."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
              />
            </AlertDialogBody>
            <AlertDialogFooter py={2} px={3}>
              <Button
                ref={cancelRef}
                onClick={() => {
                  setRejectDialogId(null);
                  setRejectionReason("");
                }}
                size="xs"
                variant="outline"
              >
                Cancel
              </Button>
              <Button
                colorScheme="red"
                onClick={handleReject}
                ml={2}
                size="xs"
                isLoading={actionLoading === rejectDialogId}
              >
                Reject
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </Box>
  );
}
