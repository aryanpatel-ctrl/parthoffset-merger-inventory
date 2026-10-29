/**
 * DocumentHistorySection - Full-width horizontal status timeline
 * Clean timeline showing document workflow history with connected events
 */
import React from "react";
import { Box, Flex, Text, Icon, Circle } from "@chakra-ui/react";
import { FiCheck, FiClock, FiX, FiSend, FiAlertCircle } from "react-icons/fi";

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

// Timeline event type configurations
const EVENT_TYPES = {
  created: { icon: FiCheck, color: "#0d9488", bgColor: "#ccfbf1" },
  submitted: { icon: FiSend, color: "#0d9488", bgColor: "#ccfbf1" },
  under_review: { icon: FiClock, color: "#f59e0b", bgColor: "#fef3c7" },
  approved: { icon: FiCheck, color: "#10b981", bgColor: "#d1fae5" },
  rejected: { icon: FiX, color: "#ef4444", bgColor: "#fee2e2" },
  cancelled: { icon: FiX, color: "#ef4444", bgColor: "#fee2e2" },
  pending: { icon: FiClock, color: "#94a3b8", bgColor: "#f1f5f9" },
  fulfilled: { icon: FiCheck, color: "#10b981", bgColor: "#d1fae5" },
  partially_fulfilled: { icon: FiAlertCircle, color: "#f59e0b", bgColor: "#fef3c7" },
};

/**
 * Generate timeline events from document audit trail
 */
const generateEventsFromDocument = (doc, docType = "mr") => {
  if (!doc) return [];

  const events = [];

  // Created event
  if (doc.createdAt) {
    events.push({
      type: "created",
      title: "Document Created",
      subtitle: "Draft",
      timestamp: doc.createdAt,
      user: doc.createdBy?.name || doc.requestedBy?.name || "System",
    });
  }

  // Submitted event
  if (doc.submittedAt) {
    events.push({
      type: "submitted",
      title: "Submitted",
      subtitle: "For Approval",
      timestamp: doc.submittedAt,
      user: doc.requestedBy?.name || doc.createdBy?.name,
    });
  }

  // Approved event
  if (doc.approvedAt) {
    events.push({
      type: "approved",
      title: "Approved",
      subtitle: doc.approvedBy?.name ? `by ${doc.approvedBy.name}` : "",
      timestamp: doc.approvedAt,
      user: doc.approvedBy?.name,
      comment: doc.approvalRemarks,
    });
  }

  // Rejected event
  if (doc.rejectedAt) {
    events.push({
      type: "rejected",
      title: "Rejected",
      subtitle: doc.rejectedBy?.name ? `by ${doc.rejectedBy.name}` : "",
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
          title: "Sent",
          subtitle: "To Supplier",
          timestamp: doc.sentAt,
          user: doc.sentBy?.name,
        });
      }
      if (doc.acknowledgedAt) {
        events.push({
          type: "approved",
          title: "Acknowledged",
          subtitle: "By Supplier",
          timestamp: doc.acknowledgedAt,
        });
      }
      break;

    case "rfq":
      if (doc.sentAt) {
        events.push({
          type: "submitted",
          title: "Sent",
          subtitle: `To ${doc.suppliers?.length || 0} Suppliers`,
          timestamp: doc.sentAt,
          user: doc.sentBy?.name,
        });
      }
      if (doc.supplierSelectedAt || doc.vendorSelectedAt) {
        events.push({
          type: "approved",
          title: "Supplier Selected",
          subtitle: doc.selectedSupplier?.supplierName || doc.selectedVendor?.name || "",
          timestamp: doc.supplierSelectedAt || doc.vendorSelectedAt,
          comment: doc.selectionReason,
        });
      }
      break;

    case "grn":
      if (doc.qcCompletedAt) {
        events.push({
          type: doc.qcStatus === "rejected" ? "rejected" : "approved",
          title: "QC Complete",
          subtitle: doc.qcStatus === "rejected" ? "Rejected" : "Passed",
          timestamp: doc.qcCompletedAt,
          user: doc.qcInspector?.name,
          comment: doc.qcRemarks,
        });
      }
      if (doc.stockUpdatedAt) {
        events.push({
          type: "fulfilled",
          title: "Stock Updated",
          subtitle: "Ledger Synced",
          timestamp: doc.stockUpdatedAt,
        });
      }
      break;

    case "issue":
      if (doc.issuedAt) {
        events.push({
          type: "fulfilled",
          title: "Issued",
          subtitle: "Material Dispatched",
          timestamp: doc.issuedAt,
          user: doc.issuedBy?.name,
        });
      }
      if (doc.returnedAt) {
        events.push({
          type: "submitted",
          title: "Returned",
          subtitle: "Material Back",
          timestamp: doc.returnedAt,
          comment: doc.returnRemarks,
        });
      }
      break;

    default:
      break;
  }

  // Current status if pending
  const statusField = {
    mr: doc.mrStatus,
    po: doc.poStatus,
    rfq: doc.rfqStatus,
    grn: doc.grnStatus,
    issue: doc.issueStatus,
  }[docType];

  if (statusField === "pending_approval" && !doc.approvedAt && !doc.rejectedAt) {
    events.push({
      type: "pending",
      title: "Awaiting",
      subtitle: "Approval",
      timestamp: new Date(),
      comment: "Assigned to approver",
      isCurrent: true,
    });
  }

  return events;
};

/**
 * DocumentHistorySection Component
 */
const DocumentHistorySection = ({ document, docType = "mr", timelineDocument = null }) => {
  if (!document) return null;

  const timelineDoc = timelineDocument || document;
  const events = generateEventsFromDocument(timelineDoc, docType);

  if (events.length === 0) {
    return (
      <Box
        bg="white"
        borderRadius="xl"
        border="1px solid"
        borderColor="gray.200"
        p={6}
        textAlign="center"
      >
        <Text fontSize="sm" color="gray.500">No timeline events available</Text>
      </Box>
    );
  }

  return (
    <Box
      bg="white"
      borderRadius="xl"
      border="1px solid"
      borderColor="gray.200"
      overflow="hidden"
    >
      {/* Header */}
      <Box
        bg="linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)"
        borderBottom="1px solid"
        borderBottomColor="gray.200"
        px={6}
        py={3}
      >
        <Text
          fontSize="xs"
          fontWeight="700"
          textTransform="uppercase"
          letterSpacing="1px"
          color="gray.600"
        >
          Status Timeline
        </Text>
      </Box>

      {/* Timeline Container */}
      <Box px={6} py={8}>
        {/* Timeline Track with Events */}
        <Flex position="relative" align="flex-start" justify="space-between" w="100%">
          {/* Connecting Line - spans full width behind all events */}
          <Box
            position="absolute"
            top="16px"
            left="16px"
            right="16px"
            h="3px"
            bg="gray.100"
            borderRadius="full"
            zIndex={0}
          />

          {/* Completed Line - shows progress */}
          <Box
            position="absolute"
            top="16px"
            left="16px"
            h="3px"
            bg="teal.400"
            borderRadius="full"
            zIndex={1}
            style={{
              width: events.length > 1
                ? `calc(${((events.filter(e => !e.isCurrent).length - 1) / (events.length - 1)) * 100}% - 32px)`
                : "0"
            }}
          />

          {/* Events */}
          {events.map((event, index) => {
            const config = EVENT_TYPES[event.type] || EVENT_TYPES.pending;
            const isCurrent = event.isCurrent || event.type === "pending";

            return (
              <Flex
                key={index}
                direction="column"
                align="center"
                flex="1"
                position="relative"
                zIndex={2}
                minW="0"
              >
                {/* Icon Circle */}
                <Circle
                  size="34px"
                  bg={isCurrent ? "white" : config.bgColor}
                  color={config.color}
                  border="3px solid"
                  borderColor={isCurrent ? "gray.300" : config.color}
                  boxShadow={isCurrent ? "none" : "0 2px 8px rgba(0,0,0,0.12)"}
                  mb={3}
                >
                  <Icon as={config.icon} boxSize="14px" />
                </Circle>

                {/* Event Info */}
                <Text
                  fontSize="sm"
                  fontWeight="700"
                  color={isCurrent ? "gray.400" : "gray.800"}
                  textAlign="center"
                  lineHeight="1.3"
                >
                  {event.title}
                </Text>

                {event.subtitle && (
                  <Text
                    fontSize="xs"
                    color={isCurrent ? "gray.400" : "gray.500"}
                    textAlign="center"
                    mt="2px"
                  >
                    {event.subtitle}
                  </Text>
                )}

                <Text
                  fontSize="xs"
                  color="gray.400"
                  textAlign="center"
                  mt={2}
                >
                  {formatDateTime(event.timestamp)}
                </Text>

                {event.user && (
                  <Text
                    fontSize="xs"
                    color="teal.600"
                    textAlign="center"
                    fontWeight="500"
                  >
                    {event.user}
                  </Text>
                )}

                {/* Comment Box */}
                {event.comment && (
                  <Box
                    bg="gray.50"
                    borderRadius="md"
                    px={3}
                    py={2}
                    mt={2}
                    maxW="140px"
                    borderLeft="3px solid"
                    borderLeftColor="teal.400"
                  >
                    <Text
                      fontSize="xs"
                      color="gray.600"
                      textAlign="left"
                      noOfLines={2}
                    >
                      {event.comment}
                    </Text>
                  </Box>
                )}
              </Flex>
            );
          })}
        </Flex>
      </Box>
    </Box>
  );
};

export default DocumentHistorySection;
