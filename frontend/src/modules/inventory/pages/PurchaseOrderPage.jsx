import { useMemo, useState, useRef } from "react";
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
  Textarea,
  FormControl,
  FormErrorMessage,
} from "@chakra-ui/react";
import { FiPackage, FiXCircle, FiCopy, FiSlash } from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import { StatusIndicator, indicatorForStatus } from "../../../shared/doc";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, PO_VIEWS, poViewOf, supplierNameOf } from "../listConfigs";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { qk, useInvalidate, useStatsQuery } from "../../../api/query";
// The popup form is code-split: the list opens without downloading it (it is preloaded once the list is idle)
import { purchaseOrderService } from "../../../api/services/inventoryModule.service";
import { ShortCloseDialog } from "../components";
import { isCancelledDoc, isDraftDoc, isPoOpenForReceipt, docUrlOf, poLabelOf } from "../utils/docLifecycle";
import { useAmend } from "../utils/useAmend";
import { openQtyOf } from "../utils/poCalc";
import { poSourceOf } from "../utils/poSource";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import useGrnDraft from "../hooks/useGrnDraft";
import { useCustomToast } from "../../../hooks/useCustomToast";

const serverUrl = import.meta.env.VITE_SERVER_URL;
// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.po;


// A PO can be cancelled until goods are received
const CANCELLABLE = ["draft", "pending_approval", "approved", "sent_to_vendor", "acknowledged", "supplier_rejected"];

// The one status pill, from the status registry (labels and colours are never typed here)
const POStatusBadge = ({ status, response, revision, onHold }) => {
  // On hold (e.g. the client's payment is pending): shown instead of the status underneath
  if (onHold && !["cancelled", "received", "closed"].includes(status)) return <StatusIndicator indicator={indicatorForStatus("po", "on_hold")} />;
  // POs saved before the "Rejected by Supplier" status existed
  const base = indicatorForStatus("po", status === "sent_to_vendor" && response === "declined" ? "supplier_rejected" : status);
  if (!base) return null;
  // A revision being prepared for a PO the supplier already has
  const revising = revision > 0 && ["draft", "pending_approval", "approved"].includes(status);
  const indicator = revising ? { ...base, label: `Revision ${revision}: ${base.label}`, color: "orange" } : base;
  return <StatusIndicator indicator={indicator} />;
};

export default function PurchaseOrderPage() {
  const { hasPermission } = usePermission();
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");
  const { showSuccess } = useCustomToast();

  const [selectedRows, setSelectedRows] = useState([]);
  const invalidate = useInvalidate();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Action button states
  const [actionLoading, setActionLoading] = useState(null);
  // Cancel PO (reason required)
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState("");
  const cancelDialogRef = useRef();

  // KPI Stats
  const { data: kpiStats } = useStatsQuery(qk.inventory.po, purchaseOrderService.getStats);

  // Filter buttons after the search bar, kept in the URL (?view=) so Back / reload keeps the chosen one
  const [listParams, setListParams] = useListSearchParams();
  const activeView = poViewOf(listParams);
  const viewFilter = useMemo(() => PO_VIEWS.find((v) => v.key === activeView)?.filter || {}, [activeView]);
  const changeView = (view) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    // The chosen button again (or the Total card): back to every PO
    if (!view || view === activeView) next.set("view", "all"); else next.set("view", view);
    next.delete("page");
    setListParams(next, { replace: true });
  };
  const viewCounts = kpiStats?.views || {};

  const closeCancelDialog = () => {
    if (actionLoading) return;
    setCancelTarget(null);
    setCancelReason("");
    setCancelError("");
  };

  const handleCancelPO = async () => {
    const reason = cancelReason.trim();
    if (reason.length < 5) {
      setCancelError("Please give a reason (at least 5 characters)");
      return;
    }
    setActionLoading(cancelTarget._id);
    try {
      const response = await purchaseOrderService.cancel(cancelTarget._id, { reason });
      if (response?.status) {
        showSuccess("PO Cancelled", `${poLabelOf(cancelTarget)} cancelled. Its quantities are free to order again.`);
        setCancelTarget(null);
        setCancelReason("");
        invalidate("po");
      }
    } catch (error) {
      setCancelError(error.message || "Failed to cancel PO");
    } finally {
      setActionLoading(null);
    }
  };

  // Short close (partially received) and Amend (cancelled)
  const [shortCloseTarget, setShortCloseTarget] = useState(null);
  const [shortClosing, setShortClosing] = useState(false);
  const handleShortClose = async (payload) => {
    setShortClosing(true);
    try {
      const response = await purchaseOrderService.shortClose(shortCloseTarget._id, payload);
      showSuccess("PO closed short", response?.message || `${poLabelOf(shortCloseTarget)}: the open quantity is no longer expected`);
      setShortCloseTarget(null);
      invalidate("po");
    } finally {
      setShortClosing(false);
    }
  };
  const { amend, amending } = useAmend({ docType: "po", amendFn: purchaseOrderService.amend, invalidate: "po" });

  // Row actions: only shortcuts with the same rule and permission as the PO page. Submit, approve / reject and
  // send happen on the PO page (approval with the approval reason and limits in front of the approver).
  // Create GRN: the draft is made at once and opens (owner 2026-11-16)
  const grnDraft = useGrnDraft();
  const renderExtraActions = (row) => {
    const buttons = [];

    // Create GRN - exactly when the PO page offers it: goods can be received now, and the user may make GRNs.
    // (List rows carry no revision history, so a PO whose revision is being prepared shows it on its page only.)
    if (isPoOpenForReceipt(row) && hasPermission("grn_create")) {
      buttons.push(
        <Tooltip key="grn" label="Create GRN" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiPackage color="#319795" />}
              onClick={() => grnDraft.start(row._id)}
              isLoading={grnDraft.busyPo === row._id}
              size="xs"
              aria-label="Create GRN"
            />
          </span>
        </Tooltip>
      );
    }

    // Cancel - until goods are received (quantities go back to the requisition)
    if (CANCELLABLE.includes(row.poStatus) && hasPermission("purchaseOrder_cancel")) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel PO" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiXCircle color="#E53E3E" />}
              onClick={() => setCancelTarget(row)}
              size="xs"
              aria-label="Cancel PO"
            />
          </span>
        </Tooltip>
      );
    }

    // Short close - partially received, the supplier will not deliver the rest
    if (row.poStatus === "partially_received" && hasPermission("purchaseOrder_approve") && (row.items || []).some((line) => openQtyOf(line) > 0)) {
      buttons.push(
        <Tooltip key="short-close" label="Short close (rest will not be delivered)" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiSlash color="#DD6B20" />}
              onClick={() => setShortCloseTarget(row)}
              size="xs"
              aria-label="Short close"
            />
          </span>
        </Tooltip>
      );
    }

    // Amend - cancelled: a corrected draft copy to order again. Only a PO cancelled after it had its number: a draft
    // cancelled before it was submitted has nothing to amend (the server refuses; a new PO is made instead)
    if (isCancelledDoc(row, "po") && row.poNumber && hasPermission("purchaseOrder_create")) {
      buttons.push(
        <Tooltip key="amend" label="Amend (new draft from this PO)" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiCopy color="#3182CE" />}
              onClick={() => amend(row._id)}
              isLoading={amending}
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
      name: "PO Number",
      value: "poNumber",
      render: (row) => (row.poNumber ? `${row.poNumber}${row.revision > 0 ? ` · Rev ${row.revision}` : ""}` : "Draft PO"),
    },
    {
      name: "Supplier",
      value: ["supplier", "supplierName"],
      render: (row) => supplierNameOf(row) || "-",
    },
    {
      name: "Supplier GST",
      value: "supplierGstNo",
      // The GSTIN the PO holds (the server fills it from the master only for a PO made before the copies existed)
      render: (row) => row.supplierGstNo || "-",
    },
    {
      name: "MR Reference",
      value: ["materialRequisition", "requisitionNo"],
      render: (row) => row.materialRequisition?.requisitionNo || row.materialRequisition?.mrNumber || "-",
    },
    {
      // The RFQ it was bought on, or how it was made without one (an earlier RFQ's quote, a rate contract, ...)
      name: "RFQ / Source",
      value: ["linkedRfq", "rfqNumber"],
      render: (row) => {
        const src = poSourceOf(row);
        return <Text as="span" title={src.label || undefined} color={src.rfq ? undefined : "fg.muted"}>{src.short}</Text>;
      },
    },
    {
      name: "Items",
      render: (row) => (
        <Badge colorScheme="blue">{row.items?.length || 0} items</Badge>
      ),
    },
    {
      name: "Total Amount",
      value: "totalAmount",
      render: (row) => (
        <Text fontWeight="medium">
          {(row.totalAmount || row.grandTotal || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
        </Text>
      ),
    },
    {
      name: "Status",
      value: "poStatus",
      render: (row) => <POStatusBadge status={row.poStatus} response={row.supplierResponse?.status} revision={row.revision} onHold={row.hold?.active} />,
    },
    {
      name: "Expected Date",
      value: "expectedDeliveryDate",
      render: (row) => formatDate(row.expectedDeliveryDate),
    },
  ];

  // Old links open the list with ?viewId=<id>: the document has its own page now
  if (viewId) return <Navigate to={docUrlOf("po", viewId)} replace />;

  return (
    <Box display="flex" flexDirection="column" h="100%">


      <Box flex="1" minH={0}>
        <ListingLayout
        key={activeView || "all"}
        columns={columns}
        preFilters={viewFilter}
        // One button per status right after the search bar, with its count; the chosen one clicked again shows all
        extraButtons={(
          <HStack spacing={1.5} flexWrap="wrap" rowGap={1.5} minW={0} role="group" aria-label="PO status">
            {PO_VIEWS.map((view) => (
              <Button
                key={view.key}
                size="xs"
                colorScheme="blue"
                variant={activeView === view.key ? "solid" : "outline"}
                aria-pressed={activeView === view.key}
                onClick={() => changeView(view.key)}
              >
                {view.label}
                {kpiStats ? ` (${viewCounts[view.count] || 0})` : ""}
              </Button>
            ))}
          </HStack>
        )}
        url={LIST.url(activeView)}
        updateurl="/inventory/purchase-order/edit"
        createurl="/inventory/purchase-order/new"
        deleteurl={`${serverUrl}/inventory/purchase-order`}
        deleteMessage="Are you sure you want to delete this Purchase Order?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        query={query}
        searchFields={LIST.searchFields}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={hasPermission("purchaseOrder_create")}
        updatePermission={hasPermission("purchaseOrder_update")}
        deletePermission={hasPermission("purchaseOrder_delete")}
        viewPermission={true}
        viewurl="/inventory/purchase-order"
        showStatus={false}
        compactActions={true}
        // The pencil opens the PO page in edit mode (user decision 2026-10-23: draft → Save / Send; sent → Hold / Revise);
        // greyed out once cancelled or done
        disableEditCondition={(row) => ["cancelled", "received", "closed"].includes(row.poStatus)}
        disableDeleteCondition={(row) => row.poStatus !== "draft" || row.revision > 0 || !isDraftDoc(row, "po")}
        renderExtraActions={renderExtraActions}
        queryKey={LIST.queryKey}
        invalidateOnChange="po"
        moduleName={LIST.moduleName}
        urlState
      />
      </Box>

      {/* Cancel PO dialog */}
      <AlertDialog isOpen={!!cancelTarget} leastDestructiveRef={cancelDialogRef} onClose={closeCancelDialog} isCentered size="md">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="md" fontWeight="600">Cancel {poLabelOf(cancelTarget)}?</AlertDialogHeader>
            <AlertDialogBody>
              <Text fontSize="sm" color="gray.600" mb={3}>
                The order is cancelled and its quantities go back to the requisition, so they can be ordered again. This cannot be undone.
              </Text>
              <FormControl isInvalid={!!cancelError}>
                <Textarea
                  size="sm"
                  rows={3}
                  maxLength={500}
                  placeholder="Reason for cancelling (e.g. supplier cannot deliver on time)"
                  value={cancelReason}
                  onChange={(e) => { setCancelReason(e.target.value); setCancelError(""); }}
                />
                <FormErrorMessage>{cancelError}</FormErrorMessage>
              </FormControl>
            </AlertDialogBody>
            <AlertDialogFooter gap={2}>
              <Button ref={cancelDialogRef} size="sm" variant="ghost" onClick={closeCancelDialog} isDisabled={!!actionLoading}>Keep PO</Button>
              <Button size="sm" colorScheme="red" onClick={handleCancelPO} isLoading={!!cancelTarget && actionLoading === cancelTarget._id}>Cancel PO</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>

      {/* Short close a partially received PO */}
      <ShortCloseDialog
        isOpen={!!shortCloseTarget}
        po={shortCloseTarget}
        onClose={() => setShortCloseTarget(null)}
        onConfirm={handleShortClose}
        isLoading={shortClosing}
      />
    </Box>
  );
}
