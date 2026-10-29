/**
 * StatusTimeline - Vertical timeline showing document history
 * Shows chronological status changes with timestamps, users, and comments
 */
import React from "react";
import { Box, VStack, HStack, Circle, Text, Icon, Flex } from "@chakra-ui/react";
import { FiCheck, FiClock, FiX, FiArrowRight, FiAlertCircle } from "react-icons/fi";

// Timeline event type configurations
const EVENT_TYPES = {
  created: { icon: FiCheck, color: "#0d9488", bgColor: "#ccfbf1", label: "Created" },
  submitted: { icon: FiArrowRight, color: "#0d9488", bgColor: "#ccfbf1", label: "Submitted" },
  under_review: { icon: FiClock, color: "#f59e0b", bgColor: "#fef3c7", label: "Under Review" },
  approved: { icon: FiCheck, color: "#10b981", bgColor: "#d1fae5", label: "Approved" },
  rejected: { icon: FiX, color: "#ef4444", bgColor: "#fee2e2", label: "Rejected" },
  cancelled: { icon: FiX, color: "#ef4444", bgColor: "#fee2e2", label: "Cancelled" },
  pending: { icon: FiClock, color: "#8898aa", bgColor: "#f0f4f8", label: "Pending" },
  fulfilled: { icon: FiCheck, color: "#10b981", bgColor: "#d1fae5", label: "Fulfilled" },
  partially_fulfilled: { icon: FiAlertCircle, color: "#f59e0b", bgColor: "#fef3c7", label: "Partially Fulfilled" },
};

/**
 * Format date for display
 */
const formatDateTime = (date) => {
  if (!date) return "";
  const d = new Date(date);
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/**
 * StatusTimeline Component
 * @param {Array} events - Array of timeline events (optional)
 * @param {Object} document - The document being tracked (MR, PO, etc.)
 * @param {string} docType - Document type: "mr" | "po" | "rfq" | "grn" | "issue"
 */
const StatusTimeline = ({ events = [], document = null, docType = "mr" }) => {
  // Generate events from document if no explicit events provided
  const timelineEvents = events.length > 0 ? events : generateEventsFromDocument(document, docType);

  if (timelineEvents.length === 0) {
    return (
      <Box p={4} textAlign="center" color="gray.500" fontSize="sm">
        No timeline events available
      </Box>
    );
  }

  return (
    <Box>
      <Text
        fontSize="xs"
        fontWeight="700"
        textTransform="uppercase"
        letterSpacing="0.5px"
        color="gray.500"
        mb={3}
      >
        Status Timeline
      </Text>
      <VStack align="stretch" spacing={0}>
        {timelineEvents.map((event, index) => {
          const config = EVENT_TYPES[event.type] || EVENT_TYPES.pending;
          const isLast = index === timelineEvents.length - 1;

          return (
            <Flex key={index} gap={3} mb={isLast ? 0 : 3}>
              {/* Left: Icon and connecting line */}
              <VStack spacing={0} align="center" w="28px" flexShrink={0}>
                <Circle
                  size="28px"
                  bg={config.bgColor}
                  color={config.color}
                >
                  <Icon as={config.icon} boxSize="14px" />
                </Circle>
                {!isLast && (
                  <Box
                    flex="1"
                    w="2px"
                    bg="gray.200"
                    mt={1}
                    minH="20px"
                  />
                )}
              </VStack>

              {/* Right: Content */}
              <Box flex="1" pt="2px" pb={isLast ? 0 : 2}>
                <Text fontSize="sm" fontWeight="700" color="gray.800">
                  {event.title || config.label}
                </Text>
                <Text fontSize="xs" color="gray.500" mt="2px">
                  {formatDateTime(event.timestamp)}
                  {event.user && ` · ${event.user}`}
                </Text>
                {event.comment && (
                  <Box
                    bg="gray.50"
                    borderRadius="md"
                    p={2}
                    mt={2}
                    borderLeft="3px solid"
                    borderLeftColor="teal.400"
                    fontSize="xs"
                    color="gray.600"
                  >
                    {event.comment}
                  </Box>
                )}
              </Box>
            </Flex>
          );
        })}
      </VStack>
    </Box>
  );
};

/**
 * Generate timeline events from document audit trail
 * @param {Object} doc - The document
 * @param {string} docType - Document type: "mr" | "po" | "rfq" | "grn" | "issue"
 */
const generateEventsFromDocument = (doc, docType = "mr") => {
  if (!doc) return [];

  const events = [];

  // Created event (common for all)
  if (doc.createdAt) {
    events.push({
      type: "created",
      title: "Document Created (Draft)",
      timestamp: doc.createdAt,
      user: doc.createdBy?.name || doc.requestedBy?.name || "System",
    });
  }

  // Submitted event
  if (doc.submittedAt) {
    events.push({
      type: "submitted",
      title: "Submitted for Approval",
      timestamp: doc.submittedAt,
      user: doc.requestedBy?.name || doc.createdBy?.name,
    });
  }

  // Approved event
  if (doc.approvedAt) {
    events.push({
      type: "approved",
      title: `Approved${doc.approvedBy?.name ? ` by ${doc.approvedBy.name}` : ""}`,
      timestamp: doc.approvedAt,
      user: doc.approvedBy?.name,
      comment: doc.approvalRemarks,
    });
  }

  // Rejected event
  if (doc.rejectedAt) {
    events.push({
      type: "rejected",
      title: `Rejected${doc.rejectedBy?.name ? ` by ${doc.rejectedBy.name}` : ""}`,
      timestamp: doc.rejectedAt,
      user: doc.rejectedBy?.name,
      comment: doc.rejectionReason,
    });
  }

  // Document-type specific events
  switch (docType) {
    case "po":
      if (doc.sentAt) {
        events.push({
          type: "submitted",
          title: "Sent to Supplier",
          timestamp: doc.sentAt,
          user: doc.sentBy?.name,
        });
      }
      if (doc.acknowledgedAt) {
        events.push({
          type: "approved",
          title: "Acknowledged by Supplier",
          timestamp: doc.acknowledgedAt,
        });
      }
      break;

    case "rfq":
      if (doc.sentAt) {
        events.push({
          type: "submitted",
          title: `Sent to ${doc.suppliers?.length || 0} Suppliers`,
          timestamp: doc.sentAt,
          user: doc.sentBy?.name,
        });
      }
      if (doc.supplierSelectedAt || doc.vendorSelectedAt) {
        events.push({
          type: "approved",
          title: `Supplier Selected: ${doc.selectedSupplier?.supplierName || doc.selectedVendor?.name || ""}`,
          timestamp: doc.supplierSelectedAt || doc.vendorSelectedAt,
          comment: doc.selectionReason,
        });
      }
      break;

    case "grn":
      if (doc.qcCompletedAt) {
        events.push({
          type: doc.qcStatus === "rejected" ? "rejected" : "approved",
          title: `QC ${doc.qcStatus === "rejected" ? "Rejected" : "Completed"}`,
          timestamp: doc.qcCompletedAt,
          user: doc.qcInspector?.name,
          comment: doc.qcRemarks,
        });
      }
      if (doc.stockUpdatedAt) {
        events.push({
          type: "fulfilled",
          title: "Stock Ledger Updated",
          timestamp: doc.stockUpdatedAt,
        });
      }
      break;

    case "issue":
      if (doc.issuedAt) {
        events.push({
          type: "fulfilled",
          title: "Material Issued",
          timestamp: doc.issuedAt,
          user: doc.issuedBy?.name,
        });
      }
      if (doc.returnedAt) {
        events.push({
          type: "submitted",
          title: "Material Returned",
          timestamp: doc.returnedAt,
          comment: doc.returnRemarks,
        });
      }
      break;

    default:
      break;
  }

  // Get current status field based on doc type
  const statusField = {
    mr: doc.mrStatus,
    po: doc.poStatus,
    rfq: doc.rfqStatus,
    grn: doc.grnStatus,
    issue: doc.issueStatus,
  }[docType];

  // Current status if pending
  if (statusField === "pending_approval" && !doc.approvedAt && !doc.rejectedAt) {
    events.push({
      type: "pending",
      title: "Awaiting Approval",
      timestamp: new Date(),
      comment: "Assigned to approver · Notified via email & in-app",
    });
  }

  return events;
};

export default StatusTimeline;
