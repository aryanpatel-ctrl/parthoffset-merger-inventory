import React, { useState, useEffect } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Button,
  VStack,
  HStack,
  Box,
  Text,
  FormControl,
  FormLabel,
  FormErrorMessage,
  Badge,
  Divider,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../../hooks/useCustomToast";
import { FaExclamationTriangle } from "react-icons/fa";
import CustomMultiSelect from "../../../../shared/components/forms/CustomMultiSelect";
import { artWorkService } from "../../../../api/services";
import useReasons from "../../../../hooks/useReasons";


const CancelApprovalModal = ({
  isOpen,
  onClose,
  artwork,
  onSuccess,
}) => {
  const toast = useToast();
  // Why the approval is taken back: Master › Reasons › ArtWork approval taken back (owner 2026-11-21: never typed here)
  const { options: CANCEL_REASON_OPTIONS, find } = useReasons("approval_cancel");
  const noteNeeded = (r) => !!find(r)?.needsNote;
  const [reasons, setReasons] = useState([]);
  const [otherReason, setOtherReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setReasons([]);
      setOtherReason("");
      setErrors({});
      setLoading(false);
    }
  }, [isOpen, artwork]);

  const handleReasonChange = (selected) => {
    const list = Array.isArray(selected) ? selected : [];
    // Enforce single-select behavior by selecting only the latest clicked option
    let next = [];
    if (list.length > 0) {
      const newlyAdded = list.filter((item) => !reasons.includes(item));
      next = newlyAdded.length > 0 ? [newlyAdded[newlyAdded.length - 1]] : [list[list.length - 1]];
    }
    setReasons(next);
    if (!next.some(noteNeeded)) {
      setOtherReason("");
    }
    if (errors.reasons && next.length > 0) {
      setErrors((prev) => {
        const updated = { ...prev };
        delete updated.reasons;
        return updated;
      });
    }
  };

  const handleOtherValueChange = (val) => {
    setOtherReason(val);
    if ((errors.reasons || errors.otherReason) && val.trim()) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.reasons;
        delete next.otherReason;
        return next;
      });
    }
  };

  const validate = () => {
    const newErrors = {};
    if (!reasons || reasons.length === 0) {
      newErrors.reasons = "Please select a cancellation reason.";
    } else if (reasons.some(noteNeeded) && !otherReason.trim()) {
      newErrors.otherReason = `Please enter the reason for '${reasons.find(noteNeeded)}'.`;
      newErrors.reasons = newErrors.otherReason;
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    if (!artwork?._id) return;

    setLoading(true);
    try {
      const payload = {
        reasons,
        // The server keeps `reason`: a reason needing a note keeps it ("Other: client changed the size")
        reason: reasons[0] ? (noteNeeded(reasons[0]) ? `${reasons[0]}: ${otherReason.trim()}` : reasons[0]) : "",
        otherReason: reasons.some(noteNeeded) ? otherReason.trim() : "",
        // Its code: Order Cancel (ORDER_CANCEL) cancels the ArtWork itself (Cancelled Records), as the current app
        reasonCode: find(reasons[0])?.code || "",
      };
      const cancelsArtwork = payload.reasonCode === "ORDER_CANCEL";

      const response = await artWorkService.cancelApproval(artwork._id, payload);
      const updatedArtwork = response?.data?.data || response?.data || response;

      const isPendingTarget = ["approval_pending", "approval pending"].includes(artwork?.artWorkStatus?.toLowerCase());

      toast({
        title: cancelsArtwork ? "Artwork cancelled" : "Cancellation Successful",
        description: cancelsArtwork
          ? "Artwork cancelled and moved to Cancelled Records in Reports module."
          : isPendingTarget
          ? "Artwork status has been reverted to Pending."
          : "Artwork status has been reverted to Approval Pending.",
        status: "success",
        duration: 4000,
        isClosable: true,
        position: "top-right",
      });

      if (typeof onSuccess === "function") {
        onSuccess(updatedArtwork);
      }
      onClose();
    } catch (err) {
      const errMsg =
        err?.data?.message ||
        err?.message ||
        "Failed to cancel artwork approval.";

      toast({
        title: "Cancellation Failed",
        description: errMsg,
        status: "error",
        duration: 5000,
        isClosable: true,
        position: "top-right",
      });
    } finally {
      setLoading(false);
    }
  };

  const isApprovalPendingRow = ["approval_pending", "approval pending"].includes(artwork?.artWorkStatus?.toLowerCase());
  const artWorkNo = artwork?.artWorkNo || artwork?.artWorkNumber || "-";
  const sobNo = artwork?.sobNo || artwork?.salesOrderBookingId?.sobNo || "-";
  const clientName =
    artwork?.client?.clientName ||
    artwork?.client?.name ||
    artwork?.clientName ||
    artwork?.clientLabel ||
    "-";


  return (
    <Modal isOpen={isOpen} onClose={loading ? () => {} : onClose} isCentered={false} size="md">
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
      <ModalContent borderRadius="xl" shadow="2xl" border="1px solid" borderColor="red.100" mt={{ base: "30px", md: "45px" }} mb="40px">
        <ModalHeader
          bg="red.50"
          borderBottom="1px solid"
          borderColor="red.100"
          py={2.5}
          px={4}
        >
          <HStack spacing={2} align="center">
            <Box color="red.500" fontSize="16px">
              <FaExclamationTriangle />
            </Box>
            <Text fontSize="sm" fontWeight="bold" color="red.700">
              {isApprovalPendingRow ? "Cancel Approval Request" : "Cancel Artwork Approval"}
            </Text>
          </HStack>
        </ModalHeader>
        {!loading && <ModalCloseButton top={2.5} right={3} />}

        <ModalBody py={3} px={4}>
          <VStack spacing={2.5} align="stretch">
            {/* Artwork Details Summary Card */}
            <Box
              bg="gray.50"
              p={2.5}
              borderRadius="md"
              border="1px solid"
              borderColor="gray.200"
              fontSize="11.5px"
            >
              <HStack justify="space-between" mb={1}>
                <Text color="gray.600">
                  Artwork No: <Text as="span" fontWeight="bold" color="gray.800">{artWorkNo}</Text>
                </Text>
                <Text color="gray.600">
                  SOB No: <Text as="span" fontWeight="bold" color="gray.800">{sobNo}</Text>
                </Text>
              </HStack>
              <HStack justify="space-between">
                <Text color="gray.600" isTruncated maxW="200px">
                  Client: <Text as="span" fontWeight="semibold" color="gray.800">{clientName}</Text>
                </Text>
                <HStack spacing={1}>
                  <Text color="gray.600">Status:</Text>
                  {isApprovalPendingRow ? (
                    <Badge colorScheme="purple" variant="subtle" fontSize="9.5px">
                      Approval Pending → Pending
                    </Badge>
                  ) : (
                    <Badge colorScheme="green" variant="subtle" fontSize="9.5px">
                      Approved → Approval Pending
                    </Badge>
                  )}
                </HStack>
              </HStack>
            </Box>

            {/* Reasons CustomMultiSelect (compact single-select with NVZ-style inline Other field) */}
            <FormControl isRequired isInvalid={!!errors.reasons}>
              <FormLabel fontSize="11.5px" fontWeight="bold" color="gray.700" mb={1}>
                Cancellation Reason
              </FormLabel>
              <CustomMultiSelect
                placeholder="Select Reason"
                options={CANCEL_REASON_OPTIONS}
                value={reasons}
                onChange={handleReasonChange}
                hideSelectAll={true}
                usePortal={true}
                otherValue={otherReason}
                onOtherValueChange={handleOtherValueChange}
                otherPlaceholder="Enter other cancellation reason..."
                isOtherOption={noteNeeded}
                customDisplayLabel={(val) => (noteNeeded(val) && otherReason ? `${val}: ${otherReason}` : undefined)}
                menuListProps={{ zIndex: 1600, maxH: "300px" }}
                w="100%"
                buttonProps={{
                  h: "32px",
                  fontSize: "12px",
                  borderRadius: "md",
                  borderColor: errors.reasons ? "red.400" : "#CBD5E1",
                  bg: "white",
                  _hover: { borderColor: "gray.400" },
                }}
              />
              {errors.reasons && (
                <FormErrorMessage fontSize="11px" mt={1}>
                  {errors.reasons}
                </FormErrorMessage>
              )}
            </FormControl>
          </VStack>
        </ModalBody>

        <ModalFooter bg="gray.50" borderTop="1px solid" borderColor="gray.100" py={2.5} px={4}>
          <HStack spacing={3}>
            <Button
              size="sm"
              h="32px"
              variant="outline"
              colorScheme="gray"
              onClick={onClose}
              isDisabled={loading}
              fontSize="12px"
            >
              Close
            </Button>
            <Button
              size="sm"
              h="32px"
              colorScheme="red"
              onClick={handleSubmit}
              isLoading={loading}
              loadingText="Cancelling..."
              fontSize="12px"
              fontWeight="bold"
              px={4}
            >
              Confirm Cancellation
            </Button>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default CancelApprovalModal;
