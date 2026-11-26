import React, { useState, useEffect, useRef } from "react";
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  AlertDialogCloseButton,
  Button,
  Text,
  Box,
  VStack,
  HStack,
  Checkbox,
  Radio,
  RadioGroup,
  Input,
  FormControl,
  FormLabel,
  FormErrorMessage,
} from "@chakra-ui/react";

import { formatDateForDisplay } from "../../../utils/dateHelpers";
import useReasons from "../../../hooks/useReasons";
import { companyTimeZone } from "../../../utils/companyTime";


// Helper to get Today in IST (Asia/Kolkata) as YYYY-MM-DD
export const getTodayISTString = () => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: companyTimeZone() }).format(new Date());
  } catch (e) {
    const d = new Date();
    return d.toISOString().split("T")[0];
  }
};

// Helper to format ISO YYYY-MM-DD string to standard ERP display format DD/MM/YYYY
const formatDisplayDate = (dateStr) => {
  if (!dateStr) return "";
  if (typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split("-");
    return `${d}/${m}/${y}`;
  }
  return formatDateForDisplay(dateStr);
};

export default function RateGsmChangeReasonModal({
  isOpen,
  onClose,
  onConfirm,
  type = "rate", // "rate" | "gsm"
  lockEffectiveDateToToday = true,
  title,
}) {
  const isRate = type === "rate";
  // The reasons: Master › Reasons › Rate change / GSM change (owner 2026-11-21: never a list typed here); one that needs a
  // note ("Other") is sent as "<words>: <note>", as the server reads it
  const rate = useReasons("rate_change");
  const gsm = useReasons("gsm_change");
  const RATE_REASONS = rate.options.map((o) => o.label);
  const GSM_REASONS = gsm.options.map((o) => o.label);
  const needsNote = (reason) => !!(isRate ? rate : gsm).find(reason)?.needsNote;
  const modalTitle = title || (isRate ? "Reason for Rate Change" : "Reason for GSM Change");
  
  const [selectedReasons, setSelectedReasons] = useState([]); // for rate (multi)
  const [selectedGsmReason, setSelectedGsmReason] = useState(""); // for gsm (single)
  const [otherReason, setOtherReason] = useState("");
  const [otherReasonError, setOtherReasonError] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(getTodayISTString());
  
  const cancelRef = useRef();

  useEffect(() => {
    if (isOpen) {
      setSelectedReasons([]);
      setSelectedGsmReason("");
      setOtherReason("");
      setOtherReasonError("");
      setEffectiveDate(getTodayISTString());
    }
  }, [isOpen, type]);

  const handleToggleRateReason = (reason) => {
    setSelectedReasons((prev) => {
      const isSelected = prev.includes(reason);
      if (isSelected) {
        if (needsNote(reason)) {
          setOtherReason("");
          setOtherReasonError("");
        }
        return prev.filter((r) => r !== reason);
      } else {
        return [...prev, reason];
      }
    });
  };

  const handleGsmReasonChange = (val) => {
    setSelectedGsmReason(val);
    if (!needsNote(val)) {
      setOtherReason("");
      setOtherReasonError("");
    }
  };

  const handleConfirm = () => {
    let finalReasonStr = "";

    if (isRate) {
      if (selectedReasons.length === 0) return;
      if (selectedReasons.some(needsNote)) {
        const trimmedOther = otherReason.trim();
        if (!trimmedOther) {
          setOtherReasonError("Other reason description is required.");
          return;
        }
      }
      const parts = selectedReasons.map((r) =>
        needsNote(r) ? `${r}: ${otherReason.trim()}` : r
      );
      finalReasonStr = parts.join(", ");
    } else {
      if (!selectedGsmReason) return;
      if (needsNote(selectedGsmReason)) {
        const trimmedOther = otherReason.trim();
        if (!trimmedOther) {
          setOtherReasonError("Other reason description is required.");
          return;
        }
        finalReasonStr = `${selectedGsmReason}: ${trimmedOther}`;
      } else {
        finalReasonStr = selectedGsmReason;
      }
    }

    onConfirm({
      reason: finalReasonStr,
      effectiveDate: effectiveDate || getTodayISTString(),
    });
  };

  const isOtherActive = isRate
    ? selectedReasons.some(needsNote)
    : needsNote(selectedGsmReason);

  const isConfirmDisabled = isRate
    ? selectedReasons.length === 0 || (selectedReasons.some(needsNote) && !otherReason.trim())
    : !selectedGsmReason || (needsNote(selectedGsmReason) && !otherReason.trim());

  return (
    <AlertDialog
      isOpen={isOpen}
      leastDestructiveRef={cancelRef}
      onClose={onClose}
      isCentered
      closeOnOverlayClick={false}
      closeOnEsc={false}
    >
      <AlertDialogOverlay bg="blackAlpha.600">
        <AlertDialogContent borderRadius="md" maxW="480px">
          <AlertDialogHeader fontSize="md" fontWeight="bold" pt={4} pb={2} color="#275B9B" borderBottom="1px solid #E2E8F0">
            {modalTitle}
          </AlertDialogHeader>
          <AlertDialogCloseButton onClick={onClose} />

          <AlertDialogBody py={4}>
            <VStack spacing={4} align="stretch">
              {/* Effective Date */}
              <FormControl isRequired>
                <FormLabel fontSize="xs" fontWeight="bold" mb={1} color="gray.700">
                  Effective Date
                </FormLabel>
                <Input
                  type={lockEffectiveDateToToday ? "text" : "date"}
                  size="sm"
                  borderRadius="md"
                  value={lockEffectiveDateToToday ? formatDisplayDate(effectiveDate) : effectiveDate}
                  isReadOnly={lockEffectiveDateToToday}
                  bg={lockEffectiveDateToToday ? "gray.50" : "white"}
                  cursor={lockEffectiveDateToToday ? "not-allowed" : "text"}
                  onChange={(e) => {
                    if (!lockEffectiveDateToToday) {
                      setEffectiveDate(e.target.value);
                    }
                  }}
                />
              </FormControl>

              {/* Reason Selection */}
              <FormControl isRequired isInvalid={!!otherReasonError}>
                <FormLabel fontSize="xs" fontWeight="bold" mb={2} color="gray.700">
                  {isRate ? "Select Reason(s) (Multi-Select)" : "Select Reason (Single-Select)"}
                </FormLabel>

                {isRate ? (
                  <VStack align="start" spacing={2} pl={1}>
                    {RATE_REASONS.map((reason) => (
                      <Checkbox
                        key={reason}
                        size="sm"
                        colorScheme="blue"
                        isChecked={selectedReasons.includes(reason)}
                        onChange={() => handleToggleRateReason(reason)}
                      >
                        <Text fontSize="xs">{reason}</Text>
                      </Checkbox>
                    ))}
                  </VStack>
                ) : (
                  <RadioGroup value={selectedGsmReason} onChange={handleGsmReasonChange}>
                    <VStack align="start" spacing={2} pl={1}>
                      {GSM_REASONS.map((reason) => (
                        <Radio key={reason} value={reason} size="sm" colorScheme="blue">
                          <Text fontSize="xs">{reason}</Text>
                        </Radio>
                      ))}
                    </VStack>
                  </RadioGroup>
                )}

                {/* Other Reason Open Input */}
                {isOtherActive && (
                  <Box mt={3} pt={2} borderTop="1px dashed #E2E8F0">
                    <FormLabel fontSize="xs" fontWeight="semibold" mb={1} color="gray.600">
                      Specify Other Reason <Text as="span" color="red.500"></Text>
                    </FormLabel>
                    <Input
                      placeholder="Enter specific reason..."
                      size="sm"
                      borderRadius="md"
                      value={otherReason}
                      onChange={(e) => {
                        setOtherReason(e.target.value);
                        if (otherReasonError && e.target.value.trim()) {
                          setOtherReasonError("");
                        }
                      }}
                      autoFocus
                    />
                    {otherReasonError && (
                      <FormErrorMessage fontSize="11px" mt={1}>
                        {otherReasonError}
                      </FormErrorMessage>
                    )}
                  </Box>
                )}
              </FormControl>
            </VStack>
          </AlertDialogBody>

          <AlertDialogFooter pt={2} pb={4} borderTop="1px solid #E2E8F0">
            <HStack spacing={3}>
              <Button
                ref={cancelRef}
                size="sm"
                variant="outline"
                onClick={onClose}
                fontSize="xs"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                bg="#275B9B"
                color="white"
                _hover={{ bg: "#1e477a" }}
                onClick={handleConfirm}
                isDisabled={isConfirmDisabled}
                fontSize="xs"
              >
                Confirm Reason
              </Button>
            </HStack>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
