import { useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import {
  Box,
  Button,
  HStack,
  Select,
  Text,
  Tooltip,
} from "@chakra-ui/react";
import { FiSend, FiPackage, FiRotateCcw, FiXCircle, FiLock, FiUnlock, FiCopy } from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, MR_VIEWS, mrViewOf } from "../listConfigs";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { getErrorMessage, qk, useInvalidate, useStatsQuery } from "../../../api/query";
import { materialRequisitionService, reorderService } from "../../../api/services/inventoryModule.service";
import LowStockList from "../components/reorder/LowStockList";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { getSobNumbers, mrItemsAsAsked } from "../utils/materialRequisition";
import { DOCSTATUS, docstatusOf, docUrlOf, isMrCancellable, RFQ_CANCEL_REASON_MIN } from "../utils/docLifecycle";
import { ReasonDialog } from "../components";
import { StatusIndicator, urgencyOf, plural, mrPageIndicator } from "../../../shared/doc";
import StatusTabs from "../../../shared/list/StatusTabs";

// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.mr;
// ERPNext's Material Request status words, as the server works them out from the stored progress (backend
// mr-status-word.ts MR_STATUS_WORDS); the list's Status filter sends one as filter.statusWord
const MR_STATUS_WORDS = [
  "Draft", "Pending Approval", "In Review", "Rejected", "Sent Back", "Pending", "Partially Ordered", "Ordered", "Partially Received", "Received",
  "Partially Issued", "Issued", "Stopped", "Cancelled",
];

// Urgency as text (not a pill): Normal plain, High orange, Critical red
const UrgencyText = ({ urgency }) => {
  const u = urgencyOf(urgency);
  return <Text as="span" color={u.color ? `indicator.${u.color}.fg` : "fg.muted"}>{u.label}</Text>;
};

export default function MaterialRequisition() {
  const { hasPermission } = usePermission();
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  // Old links opened a popup with ?viewId=<id>: the MR now has its own page
  const [searchParams] = useSearchParams();
  const viewId = searchParams.get("viewId");

  const [selectedRows, setSelectedRows] = useState([]);
  // Status buttons after the search bar (All / Draft / Submitted for approval / Rejected / Cancelled), kept in the
  // URL (?view=) so Back / reload / reopening keeps the chosen one
  const [listParams, setListParams] = useListSearchParams();
  const activeView = mrViewOf(listParams);
  // One MR list (owner 2026-11-11): every MR made here and every Job Card's MR. Purchase Requisitions made before
  // (the removed Material Planning page) stay reachable by their old link (?kind=prq)
  const kind = listParams.get("kind") === "prq" ? "prq" : "mr";
  // The Low stock list (owner 2026-11-11): what is bought for stock, shown on this page (?view=low), for whoever reads stock
  // The server sends the stock right as inventoryStock_read (rights-map), never stock_read
  const mayLow = hasPermission("inventoryStock_read");
  const lowOpen = mayLow && listParams.get("view") === "low";
  const [lowCount, setLowCount] = useState(null);
  useEffect(() => {
    if (!mayLow) return undefined;
    let live = true;
    reorderService.getCount().then((res) => { if (live) setLowCount(Number((res?.data ?? res)?.total) || 0); }).catch(() => {});
    return () => { live = false; };
  }, [mayLow, lowOpen]);
  const openLow = (open) => {
    const next = new URLSearchParams(window.location.search);
    if (open) next.set("view", "low"); else next.delete("view");
    next.delete("page");
    setListParams(next, { replace: true });
  };
  // The Status filter (ERPNext's words: Pending, Partially Ordered, Received …), kept in the URL (?word=) like the view
  const statusWord = MR_STATUS_WORDS.includes(listParams.get("word")) ? listParams.get("word") : "";
  const viewFilter = useMemo(() => ({
    ...(MR_VIEWS.find((v) => v.key === activeView)?.filter || {}),
    ...(statusWord ? { statusWord: { $in: [statusWord] } } : {}),
  }), [activeView, statusWord]);
  const changeWord = (word) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    if (word) next.set("word", word); else next.delete("word");
    next.delete("page");
    setListParams(next, { replace: true });
  };
  const changeView = (view) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    // The chosen button again: back to every MR
    if (view === activeView) next.set("view", "all"); else next.set("view", view);
    next.delete("page");
    setListParams(next, { replace: true });
  };
  const invalidate = useInvalidate();
  // Close / Re-open dialogs, Amend
  const [closeTarget, setCloseTarget] = useState(null);
  const [reopenTarget, setReopenTarget] = useState(null);
  const [rowBusy, setRowBusy] = useState(false);
  const runRow = async (fn, success) => {
    setRowBusy(true);
    try {
      const res = await fn();
      showSuccess(...success(res));
      invalidate("mr");
      invalidate("rfq");
    } catch (err) {
      throw new Error(getErrorMessage(err, "Something went wrong"));
    } finally {
      setRowBusy(false);
    }
  };
  const handleClose = (reason) => runRow(() => materialRequisitionService.close(closeTarget._id, { reason }), () => ["MR closed", `${closeTarget.requisitionNo}: nothing more is bought for it`]).then(() => setCloseTarget(null));
  const handleReopen = () => runRow(() => materialRequisitionService.reopen(reopenTarget._id), () => ["MR re-opened", `${reopenTarget.requisitionNo} is open again: what is left can be bought`]).then(() => setReopenTarget(null));
  const handleAmend = async (row) => {
    setActionLoading(`amend-${row._id}`);
    try {
      const res = await materialRequisitionService.amend(row._id);
      const copy = res?.data || {};
      showSuccess("Amendment made", `${copy.requisitionNo || "A draft copy"} of ${row.requisitionNo}: correct it and submit it for approval`);
      invalidate("mr");
      if (copy._id) navigate(`${docUrlOf("mr", copy._id)}?edit=1`);
    } catch (err) {
      showError("Not amended", getErrorMessage(err, "Could not amend the MR"));
    } finally {
      setActionLoading(null);
    }
  };

  // Cancel MR dialog (reason required)
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const handleCancelMr = async (reason) => {
    setCancelling(true);
    try {
      await materialRequisitionService.cancel(cancelTarget._id, { reason });
      showSuccess("MR cancelled", `${cancelTarget.requisitionNo} was cancelled`);
      setCancelTarget(null);
      invalidate("mr");
      invalidate("rfq");
    } catch (err) {
      // Shown in the dialog (e.g. "… is already being purchased. Cancel RFQ-2026-0003 first.")
      throw new Error(getErrorMessage(err, "Could not cancel the MR"));
    } finally {
      setCancelling(false);
    }
  };
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Action button states
  const [actionLoading, setActionLoading] = useState(null);

  // KPI Stats State
  const { data: kpiStats } = useStatsQuery(qk.inventory.mr, (options) => materialRequisitionService.getStats(options, kind), { key: [...qk.inventory.mr.stats(), kind] });


  // Action Handlers
  const handleSubmitForApproval = async (row) => {
    const id = row._id;
    setActionLoading(id);
    try {
      // The client throws on a refusal: reaching here means the MR was submitted (the success toast no longer depends on the response's shape)
      await materialRequisitionService.submit(id);
      showSuccess("Submitted", `${row.requisitionNo || "The MR"} was sent for approval`);
      invalidate("mr");
    } catch (error) {
      showError("Not submitted", getErrorMessage(error, "Could not submit the MR"));
    } finally {
      setActionLoading(null);
    }
  };

  // Validation helper for MR
  const validateMRForSubmit = (row) => {
    const errors = [];
    if (!row.items || row.items.length === 0) errors.push("items");
    if (!row.requestingDepartment && !row.department) errors.push("department");
    if (!row.requiredDate) errors.push("required date");
    if (!row.urgencyLevel) errors.push("urgency level");
    return errors;
  };

  // Render extra action buttons based on status
  const renderExtraActions = (row) => {
    const buttons = [];

    // Submit for Approval - Draft only, for who may change MRs (the server's rule)
    if (row.mrStatus === "draft" && hasPermission("materialRequisition_update")) {
      const validationErrors = validateMRForSubmit(row);
      const canSubmit = validationErrors.length === 0;
      const tooltipLabel = canSubmit
        ? "Submit for approval"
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
              icon={<FiSend color={canSubmit ? "#3182CE" : "#A0AEC0"} />}
              onClick={() => canSubmit && handleSubmitForApproval(row)}
              isLoading={actionLoading === row._id}
              isDisabled={!canSubmit}
              size="xs"
              aria-label="Submit for approval"
            />
          </span>
        </Tooltip>
      );
    }

    // Rejected: revise the same MR and resubmit it (opens the edit form with the rejection reason)
    if (row.mrStatus === "rejected" && hasPermission("materialRequisition_update")) {
      buttons.push(
        <Tooltip key="revise" label={row.rejectionReason ? `Revise and resubmit · Rejected: ${row.rejectionReason}` : "Revise and resubmit"} placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiRotateCcw color="#DD6B20" />}
              onClick={() => navigate(`${docUrlOf("mr", row._id)}?edit=1`)}
              size="xs"
              aria-label="Revise and resubmit"
            />
          </span>
        </Tooltip>
      );
    }

    // Create Material Issue - approved Job Card MR whose remaining quantity is in stock (same permission as the MR page)
    if (row.rfqSummary?.readyForIssue && hasPermission("materialIssue_create")) {
      buttons.push(
        <Tooltip key="issue" label="Create material issue" placement="top">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiPackage color="#319795" />}
              onClick={() => navigate(`/admin/inventory/material-issue/create?mrId=${row._id}`)}
              size="xs"
              aria-label="Create material issue"
            />
          </span>
        </Tooltip>
      );
    }

    // Close (stop buying what is left) / Re-open (undo the close) / Amend (a cancelled MR's corrected draft copy): on the
    // list, like Cancel MR (the MR page does nothing by hand once submitted). The server's rules decide; refusals are
    // shown in the dialog / a toast, naming what to do first
    if (["approved", "partially_fulfilled"].includes(row.mrStatus) && row.approvedAt !== null && hasPermission("materialRequisition_update")) {
      buttons.push(
        <Tooltip key="close" label="Close MR (stop buying what is left)" placement="top">
          <span><CustomIconButton designType={1} icon={<FiLock color="#805AD5" />} onClick={() => setCloseTarget(row)} size="xs" aria-label="Close MR" /></span>
        </Tooltip>
      );
    }
    if (row.mrStatus === "closed" && hasPermission("materialRequisition_update")) {
      buttons.push(
        <Tooltip key="reopen" label={row.closeReason ? `Re-open MR · Closed: ${row.closeReason}` : "Re-open MR"} placement="top">
          <span><CustomIconButton designType={1} icon={<FiUnlock color="#2F855A" />} onClick={() => setReopenTarget(row)} size="xs" aria-label="Re-open MR" /></span>
        </Tooltip>
      );
    }
    if (row.mrStatus === "cancelled" && hasPermission("materialRequisition_create")) {
      buttons.push(
        <Tooltip key="amend" label="Amend: a corrected draft copy of this cancelled MR" placement="top">
          <span><CustomIconButton designType={1} icon={<FiCopy color="#3182CE" />} onClick={() => handleAmend(row)} isLoading={actionLoading === `amend-${row._id}`} size="xs" aria-label="Amend MR" /></span>
        </Tooltip>
      );
    }

    // Cancel MR (a submitted MR; a draft is deleted instead): only on the list, like Cancel RFQ / Cancel PO. The server
    // refuses while an RFQ or PO is open on it, naming them
    if (isMrCancellable(row) && hasPermission("materialRequisition_cancel")) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel MR" placement="top">
          <span>
            <CustomIconButton designType={1} icon={<FiXCircle color="#E53E3E" />} onClick={() => setCancelTarget(row)} size="xs" aria-label="Cancel MR" />
          </span>
        </Tooltip>
      );
    }

    return buttons.length > 0 ? <HStack spacing={1}>{buttons}</HStack> : null;
  };

  // Once submitted the MR side does nothing by hand (user decision 2026-10-22): Edit and Delete only on a draft or a
  // rejected MR (sent back to be fixed); Inventory › Review takes a submitted MR from there
  const mrSideOpen = (row) => docstatusOf(row, "mr") === DOCSTATUS.DRAFT && ["draft", "rejected"].includes(row.mrStatus);
  const isEditDisabled = (row) => !mrSideOpen(row);
  const isDeleteDisabled = (row) => !mrSideOpen(row);

  // Column definitions
  const columns = [
    {
      name: "MR number",
      value: "requisitionNo",
      render: (row) => row.requisitionNo || row.mrNumber || "-",
    },
    {
      name: "Job Card",
      value: ["jobCard", "jobCardNo", "jobCardNo"],
      render: (row) => row.jobCard?.jobCardNo?.jobCardNo || "-",
    },
    {
      name: "SOB No.",
      // SOB numbers come from the linked Job Card's artworks
      render: (row) => getSobNumbers(row),
    },
    {
      name: "Department",
      value: "requestingDepartment",
      // The Department master's name (owner 2026-11-21), else the saved text (older Job Card MRs: "Production")
      render: (row) => row.department?.name || row.requestingDepartment || "-",
    },
    {
      name: "Customer",
      value: "customerName",
      render: (row) => {
        // Try multiple sources for customer name
        // 1. Direct customerName on MR
        // 2. From JobCardGenerate.artWorkDetails[0].clientName
        // 3. From JobSheetPreparation.artWorkDetails[0].clientName (via nested populate)
        return row.customerName
          || row.jobCard?.artWorkDetails?.[0]?.clientName
          || row.jobCard?.jobCardNo?.artWorkDetails?.[0]?.clientName
          || "-";
      },
    },
    {
      name: "Items",
      // As asked (a substitute accepted later on the buying side is not another item of the MR)
      render: (row) => plural(mrItemsAsAsked(row.items).length, "item"),
    },
    {
      name: "Urgency",
      value: "urgencyLevel",
      render: (row) => <UrgencyText urgency={row.urgencyLevel || "normal"} />,
    },
    {
      name: "Status",
      value: "mrStatus",
      // The MR's own words, as on the MR page: Draft / Submitted for approval / Rejected / Cancelled
      render: (row) => <StatusIndicator docType="mr" doc={row} indicator={mrPageIndicator(row)} maxW="none" />,
    },
    {
      name: "Required by",
      value: "requiredDate",
      render: (row) => formatDate(row.requiredDate),
    },
  ];


  if (viewId) return <Navigate to={docUrlOf("mr", viewId)} replace />;
  if (lowOpen) return <LowStockList onBack={() => openLow(false)} />;

  return (
    <Box display="flex" flexDirection="column" h="100%">


      <Box flex="1" minH={0}>
        <ListingLayout
        key={`${kind}-${activeView || "all"}-${statusWord}`}
        columns={columns}
        preFilters={viewFilter}
        extraButtons={(
          <HStack spacing={2} flexWrap="wrap">
          <StatusTabs label="MR status" docType="mr" value={activeView} onChange={changeView}
            tabs={MR_VIEWS.map((view) => ({ key: view.key, label: view.label, status: view.status, count: kpiStats?.[view.count] }))} />
          <Select size="xs" h="1.6rem" fontSize="11px" w="160px" value={statusWord} onChange={(e) => changeWord(e.target.value)}
            aria-label="Status" data-testid="mr-status-word" borderColor={statusWord ? "blue.400" : undefined}>
            <option value="">Status: any</option>
            {MR_STATUS_WORDS.map((w) => <option key={w} value={w}>{w}</option>)}
          </Select>
          {mayLow && (
            <Button size="xs" h="1.6rem" fontSize="11px" variant="outline" borderColor="#DD6B20" color="#DD6B20" data-testid="open-low-stock" onClick={() => openLow(true)}>
              {`Low stock${lowCount !== null ? ` (${lowCount})` : ""}`}
            </Button>
          )}
          </HStack>
        )}
        url={LIST.url(kind)}
        // View opens the MR's own page read-only; Edit (draft / rejected) opens it in edit mode (/edit/:id -> ?edit=1)
        viewurl="/inventory/material-requisition"
        updateurl="/inventory/material-requisition/edit"
        createurl="/inventory/material-requisition/new"
        deleteurl="/inventory/material-requisition"
        deleteMessage="Are you sure you want to delete this Material Requisition?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        query={query}
        searchFields={LIST.searchFields}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        // One MR page (owner 2026-11-11): an MR for stock is made here; a Job Card's MR by its Create MR, extra material
        // for a job from its Job Card
        createPermission={hasPermission("materialRequisition_create")}
        updatePermission={hasPermission("materialRequisition_update")}
        deletePermission={hasPermission("materialRequisition_delete")}
        viewPermission={true}
        showStatus={false}
        compactActions={true}
        disableEditCondition={isEditDisabled}
        disableDeleteCondition={isDeleteDisabled}
        renderExtraActions={renderExtraActions}
        queryKey={LIST.queryKey}
        invalidateOnChange="mr"
        moduleName={LIST.moduleName}
        urlState
      />
      </Box>

      <ReasonDialog
        isOpen={!!closeTarget}
        title={`Close ${closeTarget?.requisitionNo || "this MR"}?`}
        prompt="Nothing more is bought for it: what is left to buy is dropped. POs already with the supplier stay and can still be received. Not possible while an RFQ or a draft PO is open on it. You can re-open it later."
        placeholder="Reason, e.g. the job needs no more paper"
        confirmLabel="Close MR"
        closeLabel="Keep open"
        colorScheme="purple"
        minLength={RFQ_CANCEL_REASON_MIN}
        isLoading={rowBusy}
        onConfirm={handleClose}
        onClose={() => !rowBusy && setCloseTarget(null)}
      />
      <ReasonDialog
        isOpen={!!reopenTarget}
        title={`Re-open ${reopenTarget?.requisitionNo || "this MR"}?`}
        prompt={`It is open again: what is left can be sent for RFQ and bought.${reopenTarget?.closeReason ? ` It was closed because: ${reopenTarget.closeReason}` : ""}`}
        placeholder="Note (optional)"
        confirmLabel="Re-open MR"
        closeLabel="Keep closed"
        colorScheme="green"
        minLength={0}
        isLoading={rowBusy}
        onConfirm={handleReopen}
        onClose={() => !rowBusy && setReopenTarget(null)}
      />
      <ReasonDialog
        isOpen={!!cancelTarget}
        title={`Cancel ${cancelTarget?.requisitionNo || "this MR"}?`}
        prompt="Nothing more is bought for it. Only possible while no RFQ or PO is open on it (cancel those first). It stays in the list as Cancelled."
        placeholder="Reason, e.g. job dropped by the client"
        confirmLabel="Cancel MR"
        closeLabel="Keep"
        colorScheme="red"
        minLength={RFQ_CANCEL_REASON_MIN}
        isLoading={cancelling}
        onConfirm={handleCancelMr}
        onClose={() => !cancelling && setCancelTarget(null)}
      />
    </Box>
  );
}
