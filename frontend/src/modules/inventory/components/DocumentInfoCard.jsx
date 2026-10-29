/**
 * DocumentInfoCard - Info card showing key document details
 * Displays MRN NO, JOB CARD, CUSTOMER, RAISED BY, SUBMITTED ON, URGENCY in a row
 */
import React from "react";
import { useNavigate } from "react-router-dom";
import { Box, Flex, Text, Badge, HStack } from "@chakra-ui/react";
import { amendedFromOf, docstatusOf, viewUrlOf } from "../utils/docLifecycle";
import { STATUS_CONFIGS } from "../utils/stepView";
import { formatMoney } from "../utils/quoteCompare";

/**
 * Urgency badge colors
 */
const URGENCY_COLORS = {
  critical: { bg: "#fee2e2", color: "#991b1b", borderColor: "#ef4444" },
  high: { bg: "#fee2e2", color: "#991b1b", borderColor: "#ef4444" },
  urgent: { bg: "#fee2e2", color: "#991b1b", borderColor: "#ef4444" },
  normal: { bg: "#fef3c7", color: "#92400e", borderColor: "#f59e0b" },
  low: { bg: "#f0f4f8", color: "#4a5568", borderColor: "#d1dae8" },
};

/**
 * Status badge colors
 */
const STATUS_COLORS = {
  draft: { bg: "#f0f4f8", color: "#4a5568" },
  in_process: { bg: "#ffedd5", color: "#9a3412" },
  pending_approval: { bg: "#fef3c7", color: "#92400e" },
  under_review: { bg: "#dbeafe", color: "#1e40af" },
  approved: { bg: "#d1fae5", color: "#065f46" },
  rejected: { bg: "#fee2e2", color: "#991b1b" },
  cancelled: { bg: "#fee2e2", color: "#991b1b" },
  partially_fulfilled: { bg: "#fef3c7", color: "#92400e" },
  fulfilled: { bg: "#d1fae5", color: "#065f46" },
  // Purchase Return statuses
  submitted: { bg: "#dbeafe", color: "#1e40af" },
  sent_to_vendor: { bg: "#c7d2fe", color: "#4338ca" },
  acknowledged: { bg: "#ddd6fe", color: "#7c3aed" },
  supplier_rejected: { bg: "#fee2e2", color: "#991b1b" },
  credit_received: { bg: "#d1fae5", color: "#065f46" },
  replacement_received: { bg: "#d1fae5", color: "#065f46" },
  replacement_pending: { bg: "#ccfbf1", color: "#115e59" },
  debit_note_raised: { bg: "#fee2e2", color: "#991b1b" },
  closed: { bg: "#d1d5db", color: "#374151" },
  // Debit Note statuses
  sent: { bg: "#dbeafe", color: "#1e40af" },
  accepted: { bg: "#c7d2fe", color: "#4338ca" },
  partially_settled: { bg: "#fef3c7", color: "#92400e" },
  settled: { bg: "#d1fae5", color: "#065f46" },
  disputed: { bg: "#fee2e2", color: "#991b1b" },
  // GRN / Material Issue / Stock Adjustment
  pending_qc: { bg: "#ffedd5", color: "#9a3412" },
  qc_passed: { bg: "#d1fae5", color: "#065f46" },
  qc_failed: { bg: "#fee2e2", color: "#991b1b" },
  posted: { bg: "#d1fae5", color: "#065f46" },
  issued: { bg: "#d1fae5", color: "#065f46" },
  partially_returned: { bg: "#fef3c7", color: "#92400e" },
  returned: { bg: "#ccfbf1", color: "#115e59" },
  // RFQ / PO
  partially_received: { bg: "#ede9fe", color: "#6d28d9" },
  received: { bg: "#ccfbf1", color: "#115e59" },
  all_received: { bg: "#d1fae5", color: "#065f46" },
  po_generated: { bg: "#d1fae5", color: "#065f46" },
};

/**
 * Format date for display
 */
const formatDate = (date) => {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/**
 * Format status label
 */
const formatStatus = (status) => {
  if (!status) return "Draft";
  return status
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
};

/**
 * The status as the step bar and lists name it ("Sent to Supplier", not "Sent To Vendor"). Purchase return
 * configs carry step wording ("Waiting for supplier"), so those fall back to the raw status.
 */
const statusLabelOf = (status, docType) => {
  const cfg = docType !== "purchaseReturn" ? (STATUS_CONFIGS[docType] || []).find((c) => c.key === status) : null;
  return cfg?.label || formatStatus(status);
};

/**
 * InfoCell - Single info cell
 */
const InfoCell = ({ label, value, isLink = false, onClick = null, children }) => (
  <Box flex="1" minW="140px" px={3} py={2} borderRight="1px solid" borderRightColor="gray.100">
    <Text
      fontSize="10px"
      fontWeight="700"
      color="gray.500"
      textTransform="uppercase"
      letterSpacing="0.4px"
      mb={1}
    >
      {label}
    </Text>
    {children || (
      <Text
        fontSize="sm"
        fontWeight="700"
        color={isLink ? "teal.600" : "gray.800"}
        cursor={isLink ? "pointer" : "default"}
        _hover={isLink ? { textDecoration: "underline" } : {}}
        onClick={onClick}
      >
        {value || "—"}
      </Text>
    )}
  </Box>
);

/**
 * DocumentInfoCard Component
 * @param {Object} document - The document (MR, PO, etc.)
 * @param {string} docType - Document type for default title: "mr" | "po" | "rfq" | "grn" | "issue"
 * @param {string} title - Custom document title (optional)
 * @param {string} status - Current status
 * @param {Array} fields - Custom fields to display (overrides defaults)
 * @param {Function} onLinkClick - Callback for linked document clicks
 * @param {string} statusLabel - Label for the status pill (default: from the status config of docType)
 * @param {string} lifecycleType - docLifecycle type for the "Amended from" link and the cancelled state
 *   (defaults to docType); pass false to hide them
 *
 * Each fact once: the title is the document number only, the status is one pill (a cancelled document shows
 * "Cancelled"), and the "<Doc> No." cell is left out because the title already carries the number.
 * @param {Function} onBeforeNavigate - Called before the "Amended from" link navigates (a popup view closes itself)
 */
const DocumentInfoCard = ({
  document = {},
  docType = "mr",
  title = "",
  status = "draft",
  statusLabel = "",
  fields = null,
  onLinkClick = null,
  lifecycleType = undefined,
  onBeforeNavigate = null,
}) => {
  const navigate = useNavigate();
  const lifeType = lifecycleType === undefined ? docType : lifecycleType;
  const docstatus = lifeType && document?._id ? docstatusOf(document, lifeType) : null;
  // One status pill: the business status, or "Cancelled" once the document is cancelled
  const shownStatus = docstatus === 2 ? "cancelled" : status;
  const statusColors = STATUS_COLORS[shownStatus] || STATUS_COLORS.draft;
  const pillLabel = docstatus === 2 ? "Cancelled" : statusLabel || statusLabelOf(status, docType);
  const amendedFrom = lifeType ? amendedFromOf(document, lifeType) : null;
  const openAmendedFrom = () => {
    onBeforeNavigate?.();
    navigate(viewUrlOf(lifeType, amendedFrom.id));
  };
  const urgencyColors = URGENCY_COLORS[document.urgencyLevel] || URGENCY_COLORS.normal;

  // Get document number based on type
  const getDocNumber = () => {
    switch (docType) {
      case "mr": return document.requisitionNo;
      case "po": return document.poNumber || "Draft PO";
      case "rfq": return document.rfqNumber;
      case "grn": return document.grnNumber;
      case "issue": return document.issueNumber;
      case "purchaseReturn": return document.returnNumber;
      case "debitNote": return document.debitNoteNumber;
      case "adjustment": return document.adjustmentNumber;
      default: return document.requisitionNo || document.poNumber || "New";
    }
  };

  // Helper to safely get job card number from nested structure
  const getJobCardNumber = (jobCard) => {
    if (!jobCard) return null;
    // Structure: jobCard (JobCardGenerate) -> jobCardNo (JobSheetPreparation) -> jobCardNo (string)
    if (typeof jobCard.jobCardNo === "object" && jobCard.jobCardNo?.jobCardNo) {
      return jobCard.jobCardNo.jobCardNo;
    }
    if (typeof jobCard.jobCardNo === "string") {
      return jobCard.jobCardNo;
    }
    return null;
  };

  // Default fields based on document type
  const getDefaultFields = () => {
    switch (docType) {
      case "mr":
        return [
          { label: "Job Card", value: getJobCardNumber(document.jobCard), isLink: !!document.jobCard },
          { label: "Customer", value: document.customerName || document.jobCard?.customerName },
          { label: "Raised By", value: document.requestedBy?.name || document.createdBy?.name },
          { label: "Required By", value: formatDate(document.requiredDate)?.split(",")[0] },
          { label: "Urgency", type: "urgency" },
        ];
      case "po":
        return [
          { label: "Supplier", value: document.supplier?.supplierName || document.vendor?.vendorName || document.supplierName, isLink: true },
          { label: "Linked MRN", value: document.materialRequisition?.requisitionNo, isLink: !!document.materialRequisition },
          { label: "Total Value", value: document.totalAmount ? formatMoney(document.totalAmount) : "—" },
          { label: "Exp. Delivery", value: formatDate(document.expectedDeliveryDate)?.split(",")[0] },
          { label: "Created By", value: document.createdBy?.name },
        ];
      case "rfq":
        return [
          { label: "Linked MRN", value: document.materialRequisition?.requisitionNo, isLink: !!document.materialRequisition },
          { label: "Suppliers", value: `${document.suppliers?.length || 0} suppliers` },
          { label: "Items", value: `${document.items?.length || 0} items` },
          { label: "Deadline", value: formatDate(document.responseDeadline)?.split(",")[0] },
          { label: "Created By", value: document.createdBy?.name },
        ];
      case "grn":
        return [
          { label: "Linked PO", value: document.purchaseOrder?.poNumber, isLink: !!document.purchaseOrder },
          { label: "Supplier", value: document.supplierName || document.purchaseOrder?.supplier?.supplierName || document.purchaseOrder?.vendor?.vendorName },
          { label: "Receipt Date", value: formatDate(document.receiptDate)?.split(",")[0] },
          { label: "QC Status", type: "qcStatus" },
          { label: "Received By", value: document.receivedBy?.name || document.createdBy?.name },
        ];
      case "issue":
        return [
          { label: "Linked MRN", value: document.materialRequisition?.requisitionNo, isLink: !!document.materialRequisition },
          { label: "Job Card", value: getJobCardNumber(document.jobCard), isLink: !!document.jobCard },
          { label: "Department", value: document.department?.name || document.departmentName },
          { label: "Issue Date", value: formatDate(document.issueDate)?.split(",")[0] },
          { label: "Issued By", value: document.issuedBy?.name || document.createdBy?.name },
        ];
      case "purchaseReturn":
        return [
          { label: "Linked GRN", value: document.grnNumber || document.grn?.grnNumber, isLink: !!document.grn },
          { label: "Supplier", value: document.supplierName || document.supplier?.supplierName },
          { label: "PO No.", value: document.poNumber || document.purchaseOrder?.poNumber },
          { label: "Return Date", value: formatDate(document.returnDate)?.split(",")[0] },
          { label: "Total Amount", value: document.totalAmount ? formatMoney(document.totalAmount) : "—" },
        ];
      case "debitNote":
        return [
          { label: "Linked PR", value: document.returnNumber || document.purchaseReturn?.returnNumber, isLink: !!document.purchaseReturn },
          { label: "Supplier", value: document.supplierName || document.supplier?.supplierName },
          { label: "DN Date", value: formatDate(document.debitNoteDate)?.split(",")[0] },
          { label: "Total", value: document.totalAmount ? formatMoney(document.totalAmount) : "—" },
          { label: "Settled", value: formatMoney(document.settledAmount) },
        ];
      default:
        return [];
    }
  };

  const docNumber = getDocNumber();
  // The number is the title: a caller's "<Doc> No." cell would only repeat it
  const displayFields = (fields || getDefaultFields()).filter(
    (f) => !(docNumber && f.value === docNumber && /\bno\.?$/i.test(String(f.label || "").trim()))
  );
  const revisionSuffix = docType === "po" && document.revision > 0 ? ` · Rev ${document.revision}` : "";

  // Render field value
  const renderFieldValue = (field) => {
    if (field.type === "urgency") {
      return (
        <Badge
          px={2}
          py={0.5}
          borderRadius="full"
          bg={urgencyColors.bg}
          color={urgencyColors.color}
          fontSize="10px"
          fontWeight="700"
          textTransform="capitalize"
        >
          {document.urgencyLevel || "Normal"}
        </Badge>
      );
    }
    if (field.type === "qcStatus") {
      const qcColors = {
        not_started: { bg: "#f0f4f8", color: "#4a5568" },
        pending: { bg: "#fef3c7", color: "#92400e" },
        pending_qc: { bg: "#ffedd5", color: "#9a3412" },
        passed: { bg: "#d1fae5", color: "#065f46" },
        accepted: { bg: "#d1fae5", color: "#065f46" },
        qc_passed: { bg: "#d1fae5", color: "#065f46" },
        failed: { bg: "#fee2e2", color: "#991b1b" },
        rejected: { bg: "#fee2e2", color: "#991b1b" },
        qc_failed: { bg: "#fee2e2", color: "#991b1b" },
        partial: { bg: "#fef3c7", color: "#92400e" },
        partially_accepted: { bg: "#fef3c7", color: "#92400e" },
      };
      const qcStyle = qcColors[document.qcStatus] || qcColors.pending;
      return (
        <Badge
          px={2}
          py={0.5}
          borderRadius="full"
          bg={qcStyle.bg}
          color={qcStyle.color}
          fontSize="10px"
          fontWeight="700"
          textTransform="capitalize"
        >
          {formatStatus(document.qcStatus || "pending")}
        </Badge>
      );
    }
    return null;
  };

  return (
    <Box
      bg="white"
      border="1px solid"
      borderColor="gray.200"
      borderRadius="lg"
      overflow="hidden"
      mb={4}
      boxShadow="sm"
    >
      {/* Header with title and status badge */}
      <HStack
        justify="space-between"
        px={4}
        py={3}
        borderBottom="1px solid"
        borderBottomColor="gray.100"
        bg="gray.50"
      >
        <Box minW={0}>
          <Text fontSize="sm" fontWeight="800" color="gray.800">
            {title || `${docNumber || "New"}${revisionSuffix}`}
          </Text>
          {amendedFrom && (
            <Text fontSize="xs" color="gray.600" mt={0.5}>
              Amended from{" "}
              <Text
                as="span"
                color="teal.600"
                fontWeight="700"
                cursor="pointer"
                _hover={{ textDecoration: "underline" }}
                onClick={openAmendedFrom}
              >
                {amendedFrom.number}
              </Text>
            </Text>
          )}
        </Box>
        <HStack spacing={2} flexShrink={0}>
          <Badge
            px={3}
            py={1}
            borderRadius="full"
            bg={statusColors.bg}
            color={statusColors.color}
            fontSize="xs"
            fontWeight="700"
          >
            {pillLabel}
          </Badge>
        </HStack>
      </HStack>

      {/* Info Row */}
      <Flex flexWrap="wrap" borderBottom="1px solid" borderBottomColor="gray.100">
        {displayFields.map((field, index) => (
          <InfoCell
            key={index}
            label={field.label}
            value={field.value || "—"}
            isLink={field.isLink}
            onClick={field.isLink ? () => onLinkClick?.(field) : null}
          >
            {field.type && renderFieldValue(field)}
          </InfoCell>
        ))}
      </Flex>
    </Box>
  );
};

export default DocumentInfoCard;
