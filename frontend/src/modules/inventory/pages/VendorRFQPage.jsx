import { useEffect, useState } from "react";
import { Link as RouterLink, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import {
  Badge,
  Button,
  HStack,
  VStack,
  Text,
  Box,
  Tooltip,
  Link,
} from "@chakra-ui/react";
import { FiXCircle } from "react-icons/fi";
import { usePermission } from "../../../hooks/usePermission";
import useInventoryEnums from "../hooks/useInventoryEnums";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { INVENTORY_LISTS, rfqViewsFor, rfqViewOf } from "../listConfigs";
import useQuotationReviewOn from "../hooks/useQuotationReviewOn";
import { getErrorMessage, qk, useInvalidate, useStatsQuery } from "../../../api/query";
import { materialRequisitionService, vendorRFQService } from "../../../api/services/inventoryModule.service";
import { ReasonDialog } from "../components";
import OldQuotesPoDialog from "../components/OldQuotesPoDialog";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { StatusIndicator } from "../../../shared/doc";
import { docUrlOf, isDraftDoc, isRfqCancellable, RFQ_CANCEL_REASON_MIN, poLabelOf } from "../utils/docLifecycle";
import { CS_STATUS_LABEL, isRfqLockedByReview, isRfqSentForReview } from "../utils/quotationReview.js";

const serverUrl = import.meta.env.VITE_SERVER_URL;
// List endpoint, search fields and cache key, shared with the sidebar prefetch
const LIST = INVENTORY_LISTS.rfq;


// List-only row: an approved MR that has no RFQ yet (not an RFQ status, so not in the registry)
const WAITING_INDICATOR = { label: "Waiting to buy", color: "orange", key: "waiting_for_rfq" };

// List views (one button per RFQ status after the search bar; none chosen = all): RFQ_VIEWS in ../listConfigs

const isWaitingRow = (row) => row.rowType === "mr_waiting";
// Item types as RFQs group them ("chemical" is the Ink & chemicals master)
const itemTypeKeyOf = (type) => (String(type || "").toLowerCase() === "chemical" ? "ink" : String(type || "").toLowerCase() || "other");

export default function VendorRFQPage() {
  const { hasPermission } = usePermission();
  const { labelOf } = useInventoryEnums();
  const navigate = useNavigate();
  const { showSuccess } = useCustomToast();

  // The view is part of the URL (?view=po), so Back / reload / reopening keeps it
  const [searchParams, setSearchParams] = useListSearchParams();
  const activeView = rfqViewOf(searchParams);
  // Quotation Review on: the RFQ's views end at "Sent for Quotation Review" (no Selected / Sent for PO, no PO column)
  const reviewOn = useQuotationReviewOn();
  const views = rfqViewsFor(reviewOn);
  const viewShown = views.some((v) => v.key === activeView);
  // Old links open the list with ?viewId=<id>: the document has its own page now
  const [routeParams] = useSearchParams();
  const viewId = routeParams.get("viewId");
  const [selectedRows, setSelectedRows] = useState([]);
  const invalidate = useInvalidate();

  // "Create PO" on a waiting row (user decision 2026-10-25): opens the draft PO the server would make, NOT saved yet;
  // it is created only when Confirm is clicked there (a stray click creates nothing)
  const createDraftPo = (row) => {
    const type = row.itemType ? `&itemType=${encodeURIComponent(row.itemType)}` : "";
    navigate(`/admin/inventory/purchase-order/new-from-mr?mr=${row.materialRequisition._id}${type}`);
  };
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Cancel RFQ dialog (same rule and reason length as the RFQ page)
  const [cancelTarget, setCancelTarget] = useState(null);
  // Re-order row: "Create PO" from the old RFQ's other quotes (dialog) instead of a new RFQ
  const [oldQuotesFor, setOldQuotesFor] = useState(null);
  // Send back to Review (a "Waiting to buy" row): the approver decides again, with the buyer's reason
  const [sendBackFor, setSendBackFor] = useState(null);
  const [sendingBack, setSendingBack] = useState(false);
  const handleSendBack = async (reason) => {
    setSendingBack(true);
    try {
      const res = await materialRequisitionService.sendBack(sendBackFor.materialRequisition._id, { itemType: sendBackFor.itemType || undefined, reason });
      showSuccess("Sent back to Review", res?.message || "The approver decides it again");
      setSendBackFor(null);
      invalidate("rfq");
      invalidate("mr");
    } catch (err) {
      // Shown in the dialog (e.g. "… is in RFQ-2026-0003. Cancel that first")
      throw new Error(getErrorMessage(err, "Could not send it back"));
    } finally {
      setSendingBack(false);
    }
  };
  const [cancelling, setCancelling] = useState(false);

  // Switching views starts from page 1 (the list keeps its page in the URL)
  const changeView = (view) => {
    setSelectedRows([]);
    const next = new URLSearchParams(window.location.search);
    // Always written, also for the default view: a bare URL means "reopen the remembered view" (listUrlMemory)
    next.set("view", view);
    next.delete("page");
    setSearchParams(next, { replace: true });
  };
  // A remembered view of the other Quotation Review setting (e.g. ?view=sent_for_po while it is on): the whole list
  useEffect(() => {
    if (!viewShown) changeView("all");
  }, [viewShown]); // eslint-disable-line react-hooks/exhaustive-deps

  // Errors are thrown back to the dialog so they show there and it stays open
  const handleCancelRfq = async (reason) => {
    setCancelling(true);
    try {
      const response = await vendorRFQService.cancel(cancelTarget._id, { reason });
      if (response?.status) {
        showSuccess("RFQ Cancelled", `${cancelTarget.rfqNumber} cancelled. Its quantities can be requested again.`);
        setCancelTarget(null);
        invalidate("rfq");
      }
    } finally {
      setCancelling(false);
    }
  };

  // Row actions on the RFQ list: Cancel only. Quotes, supplier selection and Create PO are on the RFQ page
  // (Create PO there also checks substitutes and expired quotations)
  const renderExtraActions = (row) => {
    // Waiting MR row: ask suppliers (Create RFQ) or order straight away (Create PO). A debit-note re-order orders from
    // the old RFQ's other quotes; any other MR opens the PO form filled from it
    if (isWaitingRow(row)) {
      const mrId = row.materialRequisition._id;
      // The row is one item type of the MR: its RFQ and its direct PO are for that type only
      const typeParam = row.itemType ? `&itemType=${row.itemType}` : "";
      return (
        <HStack spacing={1}>
          {hasPermission("vendorRFQ_create") && (
            <Button size="xs" h="22px" px={2} fontSize="11px" colorScheme="orange" onClick={() => navigate(`/admin/inventory/vendor-rfq/new?mrId=${mrId}${typeParam}`)}>
              Create RFQ
            </Button>
          )}
          {hasPermission("purchaseOrder_create") && (
            <Button
              size="xs"
              h="22px"
              px={2}
              fontSize="11px"
              variant="outline"
              colorScheme="blue"
              // A debit-note re-order or an order increase: the earlier quotes first (user decision 2026-10-23); any
              // other MR: the draft PO shown unsaved, created on Confirm
              onClick={() => (row.reorderOf?.rfq || row.orderIncreaseOf?.rfq ? setOldQuotesFor(row) : createDraftPo(row))}
            >
              Create PO
            </Button>
          )}
          {hasPermission("vendorRFQ_create") && (
            <Button size="xs" h="22px" px={2} fontSize="11px" variant="ghost" colorScheme="red" onClick={() => setSendBackFor(row)}>
              Send back
            </Button>
          )}
        </HStack>
      );
    }

    const buttons = [];

    // Held by its Quotation Review (pending review / supplier selected): the server refuses the cancel
    if (isRfqCancellable(row) && hasPermission("vendorRFQ_cancel") && !isRfqLockedByReview(row)) {
      buttons.push(
        <Tooltip key="cancel" label="Cancel RFQ">
          <span>
            <CustomIconButton
              designType={1}
              icon={<FiXCircle color="#E53E3E" />}
              onClick={() => setCancelTarget(row)}
              aria-label="Cancel RFQ"
              size="xs"
            />
          </span>
        </Tooltip>
      );
    }

    return buttons.length ? <HStack spacing={1}>{buttons}</HStack> : null;
  };

  // KPI stats + the number of approved MRs still waiting for an RFQ (cached; refreshed when RFQs / MRs change)
  const { data: kpiBundle } = useStatsQuery(qk.inventory.rfq, LIST.stats.fetch, { key: LIST.stats.key });
  const kpiStats = kpiBundle?.stats || null;
  const waitingCount = kpiBundle?.waiting || 0;
  // Rows in each view (the waiting rows are part of Open and All too)
  const countOf = kpiStats
    ? Object.fromEntries(views.map((v) => [v.key, v.key === "all" ? waitingCount + (kpiStats.total || 0) : v.key === "waiting" ? waitingCount : kpiStats[reviewOn && v.reviewCount ? v.reviewCount : v.count] || 0]))
    : {};


  // RFQ list columns
  const columns = [
    {
      name: "RFQ Number",
      value: "rfqNumber",
      render: (row) => {
        if (!isWaitingRow(row)) return row.rfqNumber || "-";
        // A debit-note re-order belongs to the old RFQ: its runner-up quotes are offered again on the new one
        const from = row.reorderOf;
        if (from?.rfq) {
          return (
            <Box maxW="230px" whiteSpace="normal">
              <Text color="orange.600" fontWeight="medium">
                Re-order · from{" "}
                <Link as={RouterLink} to={docUrlOf("rfq", from.rfq._id)} color="brand.500" textDecoration="underline" onClick={(e) => e.stopPropagation()}>
                  {from.rfq.rfqNumber}
                </Link>
              </Text>
              {from.debitNote && <Text fontSize="xs" color="gray.500">debit note {from.debitNote.debitNoteNumber}{from.purchaseOrder ? ` on ${from.purchaseOrder.poNumber}` : ""}</Text>}
            </Box>
          );
        }
        // An order increase: bought on the main MR's RFQ quotes (every supplier, by rate)
        const grew = row.orderIncreaseOf;
        if (grew?.rfq) {
          return (
            <Box maxW="230px" whiteSpace="normal">
              <Text color="blue.600" fontWeight="medium">
                Order increase · from{" "}
                <Link as={RouterLink} to={docUrlOf("rfq", grew.rfq._id)} color="brand.500" textDecoration="underline" onClick={(e) => e.stopPropagation()}>
                  {grew.rfq.rfqNumber}
                </Link>
              </Text>
              {grew.orderIncrease && <Text fontSize="xs" color="gray.500">{Number(grew.orderIncrease.from).toLocaleString("en-IN")} → {Number(grew.orderIncrease.to).toLocaleString("en-IN")} ({grew.orderIncrease.sobNo})</Text>}
            </Box>
          );
        }
        return <Text color="gray.400" whiteSpace="normal" maxW="64px" lineHeight="short">Not created yet</Text>;
      },
    },
    {
      name: "MR No.",
      value: ["materialRequisition", "requisitionNo"],
      render: (row) => (
        <Box>
          <Text>{row.materialRequisition?.requisitionNo || "-"}</Text>
          {isWaitingRow(row) && row.reorderOf?.mr && <Text fontSize="xs" color="gray.500">re-order of {row.reorderOf.mr.requisitionNo}</Text>}
          {isWaitingRow(row) && row.orderIncreaseOf?.mr && <Text fontSize="xs" color="gray.500">more for {row.orderIncreaseOf.mr.requisitionNo}</Text>}
        </Box>
      ),
    },
    {
      // One RFQ per item type: the type of the waiting row, or of the RFQ (an older RFQ may hold several)
      name: "Item type",
      render: (row) => {
        const types = [...new Set((row.items || []).map((i) => itemTypeKeyOf(i.itemType)))];
        const text = isWaitingRow(row) ? row.itemTypeLabel || "-" : types.map((t) => labelOf("itemTypes", t)).join(", ");
        // May wrap ("Ink & / chemicals") so the list fits a laptop screen
        return <Text whiteSpace="normal" maxW="80px" lineHeight="short">{text}</Text>;
      },
    },
    {
      name: "Items",
      // A waiting row is one item type of an MR: how many of its lines are still to request; an RFQ: its lines
      render: (row) => (isWaitingRow(row) ? (
        <Box>
          <Badge colorScheme="orange" textTransform="none">{row.itemsToRfq} of {row.totalItems} to buy</Badge>
          {/* The same item waiting on other MRs: one RFQ buys it for all (owner 2026-11-11), each part keeping its job */}
          {(row.alsoOn || []).map((a) => (
            <Text key={a.itemName + a.mrs.join()} fontSize="10px" color="purple.600" whiteSpace="normal" maxW="220px" data-testid="also-on">
              {`${a.itemName} also on ${a.mrs.join(", ")}: ${a.count} MRs · ${a.total.toLocaleString("en-IN")} ${a.unit} in all. Add them in Create RFQ to buy together`}
            </Text>
          ))}
        </Box>
      ) : (
        <Badge colorScheme="blue" textTransform="none">{row.items?.length || 0} item{(row.items?.length || 0) === 1 ? "" : "s"}</Badge>
      )),
    },
    {
      name: "Suppliers",
      render: (row) => {
        if (isWaitingRow(row)) return "-";
        const active = (row.suppliers || []).filter((s) => s.responseStatus !== "withdrawn");
        const quotes = active.filter((s) => s.quoteReceived).length;
        return (
          <HStack spacing={1} rowGap={0.5} flexWrap="wrap">
            <Text>{active.length} supplier{active.length === 1 ? "" : "s"}</Text>
            {quotes > 0 && (
              <Badge colorScheme="green" textTransform="none">
                {quotes} quote{quotes === 1 ? "" : "s"}
              </Badge>
            )}
          </HStack>
        );
      },
    },
    {
      name: "Deadline",
      value: "validUntil",
      render: (row) => {
        if (isWaitingRow(row)) return "-";
        const deadline = row.validUntil ? new Date(row.validUntil) : null;
        const isExpired = deadline && deadline < new Date();
        return (
          <Text color={isExpired ? "red.500" : undefined}>
            {formatDate(row.validUntil)}
          </Text>
        );
      },
    },
    {
      name: "Status",
      value: "rfqStatus",
      render: (row) =>
        isWaitingRow(row) ? (
          <Tooltip
            hasArrow
            label={`MR approved${row.approvedBy?.name ? ` by ${row.approvedBy.name}` : ""}${row.approvedAt ? ` on ${formatDate(row.approvedAt)}` : ""}${row.hasOpenRfq ? ". Part of it is already in an RFQ" : ""}`}
          >
            <span><StatusIndicator indicator={WAITING_INDICATOR} /></span>
          </Tooltip>
        ) : reviewOn && row.quotationReview?.csNumber && (isRfqSentForReview(row) || row.quotationReview.status === "returned") ? (
          // Sent for Quotation Review: only where it went (the review's own progress is on its page); sent back: the
          // buyer's again
          <Box>
            <StatusIndicator docType="rfq" doc={row} maxW="220px" />
            <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">{row.quotationReview.csNumber}{row.quotationReview.status === "returned" ? " · sent back to you" : ""}</Text>
          </Box>
        ) : !reviewOn && row.quotationReview?.csNumber && !["cancelled"].includes(row.quotationReview.status) ? (
          <Box>
            <StatusIndicator docType="rfq" doc={row} />
            <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">{row.quotationReview.csNumber} · {CS_STATUS_LABEL[row.quotationReview.status] || row.quotationReview.status}</Text>
          </Box>
        ) : (
          <StatusIndicator docType="rfq" doc={row} />
        ),
    },
    // Quotation Review on: the PO is the review's, not the RFQ's (no PO column)
    !reviewOn && {
      name: "PO",
      // The PO itself lives on the Purchase Order page
      render: (row) => {
        // One PO per awarded supplier (#13); older RFQs have only purchaseOrder
        const pos = (row.purchaseOrders?.length ? row.purchaseOrders : [row.purchaseOrder]).filter((p) => p?._id);
        if (!pos.length) return "-";
        return (
          <VStack align="start" spacing={0.5} minW="96px">
            {pos.map((p) => (
              <Button key={p._id} variant="link" size="xs" colorScheme="teal" whiteSpace="nowrap" onClick={() => navigate(docUrlOf("po", p._id))}>
                {poLabelOf(p)}
              </Button>
            ))}
          </VStack>
        );
      },
    },
  ].filter(Boolean);

  if (viewId) return <Navigate to={docUrlOf("rfq", viewId)} replace />;

  return (
    <Box display="flex" flexDirection="column" h="100%">



      <Box flex="1" minH={0}>
        <ListingLayout
          key={activeView}
          columns={columns}
          url={LIST.url(searchParams)}
          // One button per status right after the search bar, with its count; the chosen one clicked again shows all
          extraButtons={(
            <HStack spacing={1.5} flexWrap="wrap" rowGap={1.5} minW={0} role="group" aria-label="RFQ status">
              {views.filter((view) => !view.noButton).map((view) => (
                <Button
                  key={view.key}
                  size="xs"
                  colorScheme="blue"
                  variant={activeView === view.key ? "solid" : "outline"}
                  aria-pressed={activeView === view.key}
                  onClick={() => changeView(activeView === view.key ? "all" : view.key)}
                >
                  {view.label}
                  {countOf[view.key] !== undefined ? ` (${countOf[view.key]})` : ""}
                </Button>
              ))}
            </HStack>
          )}
          updateurl="/inventory/vendor-rfq/edit"
          createurl="/inventory/vendor-rfq/new"
          deleteurl={`${serverUrl}/inventory/rfq`}
          deleteMessage="Are you sure you want to delete this RFQ?"
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          query={query}
          searchFields={LIST.searchFields}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={hasPermission("vendorRFQ_create")}
          updatePermission={hasPermission("vendorRFQ_update")}
          deletePermission={hasPermission("vendorRFQ_delete")}
          viewPermission={true}
          viewurl="/inventory/vendor-rfq"
          // Newest first by default: RFQs by when they were made, waiting MRs by when they were approved
          defaultSort="-createdAt"
          showStatus={false}
          compactActions={true}
          // The pencil on every RFQ (user decision 2026-10-23): a draft opens the form, a sent / awarded one opens its
          // page in edit mode; greyed out once cancelled or its PO is created
          disableEditCondition={(row) => ["cancelled", "po_generated"].includes(row.rfqStatus) || (reviewOn && isRfqSentForReview(row))}
          // Only a draft (docstatus 0) can be deleted; a sent RFQ is cancelled instead
          disableDeleteCondition={(row) => !isDraftDoc(row, "rfq")}
          hideDeleteCondition={(row) => !isDraftDoc(row, "rfq")}
          hideRowActionsCondition={isWaitingRow}
          renderExtraActions={renderExtraActions}
          queryKey={LIST.queryKey}
          invalidateOnChange="rfq"
          moduleName={LIST.moduleName}
          urlState
        />
      </Box>

      {/* Cancel RFQ: the same dialog and reason rule as the RFQ page */}
      <OldQuotesPoDialog
        mrId={oldQuotesFor?.materialRequisition?._id}
        isOpen={!!oldQuotesFor}
        onClose={() => setOldQuotesFor(null)}
        onCreateRfq={() => navigate(`/admin/inventory/vendor-rfq/new?mrId=${oldQuotesFor.materialRequisition._id}`)}
        onCreated={(po) => {
          setOldQuotesFor(null);
          showSuccess("Draft PO created", "A draft PO was made from the earlier quote. Check it and submit it (the PO number comes then).");
          invalidate("rfq");
          if (po?._id) navigate(docUrlOf("po", po._id));
        }}
      />
      <ReasonDialog
        isOpen={!!sendBackFor}
        title={`Send ${sendBackFor?.materialRequisition?.requisitionNo || "this MR"}${sendBackFor?.itemTypeLabel ? ` (${sendBackFor.itemTypeLabel})` : ""} back to Review?`}
        prompt="The approver decides these items again (approve, approve less, hold or reject). Only possible while they are in no RFQ or PO."
        placeholder="Why? e.g. price doubled, please confirm the quantity"
        confirmLabel="Send back"
        closeLabel="Keep"
        colorScheme="red"
        minLength={5}
        isLoading={sendingBack}
        onConfirm={handleSendBack}
        onClose={() => !sendingBack && setSendBackFor(null)}
      />
      <ReasonDialog
        isOpen={!!cancelTarget}
        title={`Cancel ${cancelTarget?.rfqNumber || "this RFQ"}?`}
        prompt="This cannot be undone. The suppliers' quotation links stop working and the quantities go back to the requisition so a new RFQ can be raised."
        placeholder="Reason"
        confirmLabel="Cancel document"
        closeLabel="Keep"
        colorScheme="red"
        minLength={RFQ_CANCEL_REASON_MIN}
        isLoading={cancelling}
        onConfirm={handleCancelRfq}
        onClose={() => !cancelling && setCancelTarget(null)}
      />
    </Box>
  );
}
