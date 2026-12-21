import React, { useState, useEffect } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  Button,
  IconButton,
  FormControl,
  FormLabel,
  Input,
  Select,
  Textarea,
  VStack,
  HStack,
  Box,
  Text,
  Badge,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Divider,
} from "@chakra-ui/react";
import { BiLayer, BiRevision, BiPlus, BiTrash, BiMinus, BiEditAlt } from "react-icons/bi";
import apiClient from "../../../../../api/client";
import { getErrorMessage } from "../../../../../api/query/queryClient";
import { useCustomToast } from "../../../../../hooks/useCustomToast";
import useReasons from "../../../../../hooks/useReasons";
import { useFormDefaults } from "../../../../../hooks/useFormDefaults";
import CustomMonthYearMask from "../../../../../shared/components/forms/CustomMonthYearMask";

// Helper: MM/YYYY to Date object
const parseMonthYear = (str) => {
  if (!str || typeof str !== "string") return null;
  const cleaned = str.replace(/ /g, "").trim();
  if (!/^\d{2}\/\d{4}$/.test(cleaned)) return null;
  const [month, year] = cleaned.split("/").map(Number);
  if (month < 1 || month > 12) return null;
  return new Date(Date.UTC(year, month - 1, 1));
};

// Helper: Date or ISO string to MM/YYYY
const formatMonthYear = (dateVal) => {
  if (!dateVal) return "";
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return "";
    const month = String(d.getUTCMonth() + 1).padStart(2, "0");
    const year = d.getUTCFullYear();
    return `${month}/${year}`;
  } catch {
    return "";
  }
};

// Helper: Auto-calculate Exp Date (MM/YYYY) from Mfg Date (MM/YYYY) and Duration in Months
const calculateExpDateStr = (mfgStr, durationMonths) => {
  const mfg = parseMonthYear(mfgStr);
  const monthsToAdd = parseInt(durationMonths, 10);
  if (mfg && monthsToAdd >= 1 && monthsToAdd <= 99) {
    const exp = new Date(mfg);
    // Mfg month itself counts as month 1, so add (monthsToAdd - 1) months
    exp.setUTCMonth(exp.getUTCMonth() + monthsToAdd - 1);
    const m = String(exp.getUTCMonth() + 1).padStart(2, "0");
    const y = exp.getUTCFullYear();
    return `${m}/${y}`;
  }
  return "";
};

/** What the most a reduce can be says, in the quantity's own words (the order keeps at least 1) */
const reduceLimitMessage = (base) => (base > 1 ? `You can reduce by at most ${(base - 1).toLocaleString()} (the order keeps at least 1).` : "This order has only 1, so nothing can be reduced.");

export default function UpdateQuantityModal({ isOpen, onClose, sobData, isReadOnly = false, onSuccess }) {
  const { showSuccess, showError } = useCustomToast();

  const [updateMode, setUpdateMode] = useState("add"); // "add", "reduce", "direct"
  const [deltaQty, setDeltaQty] = useState("");
  const [deltaQtyError, setDeltaQtyError] = useState("");
  const [batchMismatchError, setBatchMismatchError] = useState("");
  const [reasonError, setReasonError] = useState("");
  const [newQuantity, setNewQuantity] = useState("");
  // Why the quantity changes: Master › Reasons › Quantity change (owner 2026-11-21: never typed here); none is picked
  // until the person chooses (Het 2026-11-21: "Select reason" first); one that needs a note ("Other") takes the text typed
  const quantityReasons = useReasons("quantity_change");
  const reasonNoteNeeded = (r) => !!quantityReasons.find(r)?.needsNote;
  const [reason, setReason] = useState("");
  const [customReason, setCustomReason] = useState("");
  const [remark, setRemark] = useState("");
  const [batches, setBatches] = useState([]);
  const [hasBatchRequired, setHasBatchRequired] = useState("no");
  const [batchErrors, setBatchErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The batch validity months offered and how far back a batch may be made: the factory's settings (owner 2026-11-22:
  // were a typed 12–36 and 3 months); until they load, only Custom and no limit. A new batch takes the first choice
  // offered (none: its validity is left to be typed)
  const batchRules = useFormDefaults();
  const validityChoices = (batchRules?.batchValidityMonths ?? []).map(String);
  const mfgMonthsBack = batchRules?.batchMfgMonthsBack ?? null;
  const defaultValidity = validityChoices[0] ?? "";
  // Over the client's credit limit (when the factory checks a larger order again): the server's words, and why it is released
  const [creditAsk, setCreditAsk] = useState(null);
  const [creditReason, setCreditReason] = useState("");

  useEffect(() => {
    if (sobData) {
      setNewQuantity(sobData.totalQuantity || "");
      setUpdateMode("add");
      setDeltaQty("");
      setReason("");
      setCustomReason("");
      setDeltaQtyError("");
      setBatchMismatchError("");
      setReasonError("");
      setBatchErrors({});
      setCreditAsk(null);
      setCreditReason("");

      const existingBatches = sobData.batches && Array.isArray(sobData.batches) ? sobData.batches : [];
      const formatted = existingBatches.map((b) => ({
        _id: b._id,
        batchName: b.batchName !== undefined && b.batchName !== null ? b.batchName : "",
        qty: b.qty || 0,
        mfgDate: formatMonthYear(b.mfgDate),
        expDate: formatMonthYear(b.expDate),
        duration: b.duration || defaultValidity,
      }));
      setBatches(formatted);
      setHasBatchRequired(formatted.length > 0 ? "yes" : "no");
    }
    // Filled when it opens, not again when the settings arrive (that would drop what is typed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sobData, isOpen]);

  const handleModeChange = (mode) => {
    setUpdateMode(mode);
    setDeltaQty("");
    setDeltaQtyError("");
    setBatchMismatchError("");
    setReasonError("");
    const baseQty = Number(sobData?.totalQuantity || 0);
    setNewQuantity(baseQty);
    if (batches.length === 1) {
      setBatches(prev => [{ ...prev[0], qty: baseQty }]);
    }
  };

  const handleDeltaChange = (val, mode) => {
    const cleanVal = val.replace(/[^0-9]/g, "");
    setDeltaQty(cleanVal);

    const baseQty = Number(sobData?.totalQuantity || 0);
    const numDelta = Number(cleanVal) || 0;

    let computed = baseQty;
    if (mode === "add") {
      computed = baseQty + numDelta;
    } else if (mode === "reduce") {
      computed = Math.max(0, baseQty - numDelta);
    }
    setNewQuantity(computed);

    if (cleanVal && numDelta > 0) {
      if (mode === "reduce" && baseQty - numDelta <= 0) {
        setDeltaQtyError(reduceLimitMessage(baseQty));
      } else if (mode === "add" && String(baseQty + numDelta).length > 8) {
        setDeltaQtyError("Total Quantity must not exceed 8 digits.");
      } else {
        setDeltaQtyError("");
      }
    } else {
      setDeltaQtyError("");
    }

    // Sync to single batch if only 1 batch exists
    if (batches.length === 1) {
      setBatches(prev => [
        { ...prev[0], qty: computed }
      ]);
    }
  };

  const handleAddBatch = () => {
    const baseQty = Number(sobData?.totalQuantity || 0);
    const numDelta = Number(deltaQty) || 0;
    const targetTotal = Number(newQuantity) || baseQty;
    const allocated = batches.reduce((acc, b) => acc + (Number(b.qty) || 0), 0);
    const unallocated = Math.max(0, targetTotal - allocated);

    // If deltaQty is entered with reduce mode, validate total
    if (deltaQty && numDelta > 0 && updateMode === "reduce" && baseQty - numDelta <= 0) {
      setDeltaQtyError("Computed total quantity must be greater than zero.");
      return;
    }

    // Require deltaQty only if no unallocated quantity is available in the current total
    if ((!deltaQty || numDelta <= 0) && unallocated <= 0) {
      setDeltaQtyError("Please enter Quantity to Add or Reduce first.");
      return;
    }
    setDeltaQtyError("");

    const nextNum = batches.length + 1;
    const newBatchName = `Batch-${nextNum < 10 ? '0' + nextNum : nextNum}`;

    // Default mfgDate, duration, expDate from previous batch if available
    const lastBatch = batches.length > 0 ? batches[batches.length - 1] : null;
    const defaultMfg = lastBatch?.mfgDate || "";
    const defaultDuration = lastBatch?.duration || defaultValidity;
    const defaultExp = lastBatch?.expDate || (defaultMfg ? calculateExpDateStr(defaultMfg, defaultDuration) : "");

    const updated = [
      ...batches,
      {
        batchName: newBatchName,
        qty: unallocated > 0 ? unallocated : "",
        mfgDate: defaultMfg,
        duration: defaultDuration,
        expDate: defaultExp
      }
    ];
    setBatches(updated);
  };

  const handleRemoveBatch = (index) => {
    const updated = batches.filter((_, i) => i !== index);
    setBatches(updated);

    const newErrors = { ...batchErrors };
    delete newErrors[index];
    setBatchErrors(newErrors);
  };

  const validateBatchRow = (b, index, currentErrors = {}) => {
    const errs = { ...(currentErrors[index] || {}) };
    const limitDate = new Date();
    limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
    limitDate.setDate(1);
    limitDate.setHours(0, 0, 0, 0);

    // Batch quantity validation
    if (b.qty === "" || b.qty === null || b.qty === undefined || Number(b.qty) <= 0) {
      errs.qty = "Qty > 0";
    } else {
      delete errs.qty;
    }

    // Mfg Date validation
    if (b.mfgDate) {
      const mfg = parseMonthYear(b.mfgDate);
      if (mfg && mfg < limitDate) {
        errs.mfgDate = `Max ${mfgMonthsBack} months old`;
      } else {
        delete errs.mfgDate;
      }
    } else {
      delete errs.mfgDate;
    }

    // Custom duration validation
    if (b.duration === "custom") {
      const valNum = Number(b.customDuration);
      if (!b.customDuration || isNaN(valNum) || valNum < 1 || valNum > 99) {
        errs.customDuration = "Enter 1-99";
      } else {
        delete errs.customDuration;
      }
    } else {
      delete errs.customDuration;
    }

    // Exp Date validation
    if (b.mfgDate && b.expDate) {
      const mfg = parseMonthYear(b.mfgDate);
      const exp = parseMonthYear(b.expDate);
      if (mfg && exp) {
        if (exp.getTime() === mfg.getTime()) {
          errs.expDate = "Cannot equal Mfg";
        } else if (exp < mfg) {
          errs.expDate = "Cannot be before Mfg";
        } else {
          delete errs.expDate;
        }
      } else {
        delete errs.expDate;
      }
    } else {
      delete errs.expDate;
    }

    return Object.keys(errs).length > 0 ? errs : null;
  };

  const handleBatchFieldChange = (index, field, value) => {
    const updated = [...batches];
    const target = { ...updated[index], [field]: value };

    if (field === "mfgDate") {
      const autoExp = calculateExpDateStr(value, target.duration || defaultValidity);
      if (autoExp) {
        target.expDate = autoExp;
      }
    } else if (field === "duration") {
      const autoExp = calculateExpDateStr(target.mfgDate, value);
      if (autoExp) {
        target.expDate = autoExp;
      }
    }

    updated[index] = target;
    setBatches(updated);

    // Validate updated row
    const rowErr = validateBatchRow(target, index, batchErrors);
    setBatchErrors((prev) => {
      const next = { ...prev };
      if (rowErr) {
        next[index] = rowErr;
      } else {
        delete next[index];
      }
      return next;
    });
  };

  const handleSubmit = async () => {
    setDeltaQtyError("");
    setBatchMismatchError("");
    setReasonError("");

    const hasDelta = deltaQty && Number(deltaQty) > 0;
    const initialBatches = sobData.batches && Array.isArray(sobData.batches) ? sobData.batches : [];

    const batchesChanged =
      batches.length !== initialBatches.length ||
      batches.some((b, i) => {
        const init = initialBatches[i];
        if (!init) return true;
        return Number(b.qty || 0) !== Number(init.qty || 0) || String(b.batchName || "") !== String(init.batchName || "");
      });

    // 1. Require quantity adjustment input (deltaQty) or batch changes
    const verb = updateMode === "add" ? "add" : "reduce";
    if (!hasDelta && !batchesChanged) {
      setDeltaQtyError(deltaQty === "" ? `Quantity to ${verb} is required.` : "Quantity must be more than 0.");
    }

    const baseQty = Number(sobData?.totalQuantity || 0);
    const finalQty = newQuantity === "" || newQuantity === null || newQuantity === undefined ? baseQty : Number(newQuantity);
    if (hasDelta && updateMode === "reduce" && baseQty - Number(deltaQty) <= 0) {
      setDeltaQtyError(reduceLimitMessage(baseQty));
    } else if (hasDelta && String(finalQty).length > 8) {
      setDeltaQtyError("Total Quantity must not exceed 8 digits.");
    }

    // 2. Reason required validation
    const finalReason = reasonNoteNeeded(reason) ? (quantityReasons.find(reason)?.code === "OTHER" ? customReason.trim() : (customReason.trim() ? `${reason}: ${customReason.trim()}` : "")) : reason;
    if (!finalReason) {
      setReasonError(reasonNoteNeeded(reason) ? "Specify the reason." : "Reason for change is required.");
    }

    // Every message above is shown together; nothing is sent while one stands
    const quantityProblem = (!hasDelta && !batchesChanged)
      || (hasDelta && updateMode === "reduce" && baseQty - Number(deltaQty) <= 0)
      || (hasDelta && String(finalQty).length > 8)
      || !finalQty || finalQty <= 0;
    if (quantityProblem || !finalReason) {
      if (finalQty <= 0 && !hasDelta && batchesChanged) setDeltaQtyError("Total quantity must be more than 0.");
      return;
    }

    // 3. Validate batch total matching if batches are enabled
    if (hasBatchRequired === "yes" && batches.length > 0) {
      const totalBatchQty = batches.reduce((acc, b) => acc + (Number(b.qty) || 0), 0);
      if (totalBatchQty !== finalQty) {
        setBatchMismatchError(`Total Quantity must be equal to the total Batch Quantity. Please adjust the batch quantities accordingly.`);
        return;
      }
    }

    // Validate all batch rows if batches are enabled
    if (hasBatchRequired === "yes" && batches.length > 0) {
      const allErrors = {};
      let hasError = false;
      batches.forEach((b, idx) => {
        const err = validateBatchRow(b, idx);
        if (err) {
          allErrors[idx] = err;
          hasError = true;
        }
      });

      if (hasError) {
        setBatchErrors(allErrors);
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const payloadBatches = batches.map((b) => ({
        ...b,
        mfgDate: b.mfgDate ? (parseMonthYear(b.mfgDate) || b.mfgDate) : null,
        expDate: b.expDate ? (parseMonthYear(b.expDate) || b.expDate) : null,
      }));

      const payload = {
        newQuantity: finalQty,
        batches: payloadBatches,
        reason: finalReason,
        remark: remark.trim(),
        ...(creditAsk ? { creditReleaseReason: creditReason.trim() } : {}),
      };

      await apiClient.put(`/sales-order-booking/${sobData._id}/update-quantity`, payload);
      showSuccess("Quantity updated", `The order now has ${Number(finalQty).toLocaleString()} pieces`);
      if (onSuccess) onSuccess();
      onClose();
    } catch (err) {
      // Over the client's credit limit: who may release it says why below, and it is sent again
      if (err?.data?.errorCode === "CREDIT_LIMIT") setCreditAsk(getErrorMessage(err, "The client is over its credit limit"));
      else showError("Quantity not updated", getErrorMessage(err, "Something went wrong. Please try again."));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!sobData) return null;
  // The batches the order is saved with (not the ones being typed)
  const savedBatchCount = Array.isArray(sobData.batches) ? sobData.batches.length : 0;

  const getProductName = (data) => {
    if (!data) return "-";
    if (typeof data.product === "object" && data.product?.productName) return data.product.productName;
    if (data.productLabel) return data.productLabel;
    if (data.productName) return data.productName;
    return "-";
  };

  const getClientName = (data) => {
    if (!data) return "-";
    if (typeof data.client === "object" && data.client?.clientName) return data.client.clientName;
    if (data.clientLabel) return data.clientLabel;
    if (data.clientName) return data.clientName;
    return "-";
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="xl" isCentered scrollBehavior="inside">
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
      <ModalContent borderRadius="xl" boxShadow="2xl" maxW="750px">
        <ModalHeader borderBottom="1px solid" borderColor="gray.100" pb={3} bg="gray.50" borderTopRadius="xl">
          <HStack spacing={2} color="#275B9B">
            <BiRevision fontSize="22px" />
            <Text fontSize="lg" fontWeight="bold">
              {isReadOnly ? "View Order Quantity Details" : "Update Order Quantity & Batches"}
            </Text>
          </HStack>
        </ModalHeader>
        <ModalCloseButton />

        <ModalBody py={4}>
          <VStack spacing={4} align="stretch">
            {/* Header Record Summary Card */}
            <Box bg="blue.50" border="1px solid" borderColor="blue.200" p={3} borderRadius="md">
              <VStack align="stretch" spacing={1}>
                <HStack justify="space-between">
                  <Text fontSize="xs" color="gray.600">SOB No:</Text>
                  <Badge colorScheme="blue" fontSize="xs">{sobData.sobNo || "-"}</Badge>
                </HStack>
                <HStack justify="space-between">
                  <Text fontSize="xs" color="gray.600">Product:</Text>
                  <Text fontSize="xs" fontWeight="bold" color="gray.800">
                    {getProductName(sobData)}
                  </Text>
                </HStack>
                <HStack justify="space-between">
                  <Text fontSize="xs" color="gray.600">Client:</Text>
                  <Text fontSize="xs" fontWeight="semibold" color="gray.700">
                    {getClientName(sobData)}
                  </Text>
                </HStack>
                <Divider my={1} />
                <HStack justify="space-between">
                  <Text fontSize="xs" color="gray.600" fontWeight="bold">Current Total Quantity:</Text>
                  <Badge colorScheme="purple" fontSize="sm" px={2} py={0.5} borderRadius="md">
                    {sobData.totalQuantity || 0} Pcs
                  </Badge>
                </HStack>
              </VStack>
            </Box>

            {/* Quantity Update Action Selector */}
            {!isReadOnly && (
              <Box bg="gray.50" border="1px solid" borderColor="gray.200" p={3} borderRadius="md">
                <FormLabel fontSize="xs" fontWeight="bold" color="gray.700" mb={2}>
                  Quantity Adjustment Option:
                </FormLabel>
                <HStack spacing={3} mb={3}>
                  <Button
                    size="sm"
                    variant={updateMode === "add" ? "solid" : "outline"}
                    colorScheme="green"
                    leftIcon={<BiPlus />}
                    onClick={() => handleModeChange("add")}
                  >
                    Add
                  </Button>
                  <Button
                    size="sm"
                    variant={updateMode === "reduce" ? "solid" : "outline"}
                    colorScheme="red"
                    leftIcon={<BiMinus />}
                    onClick={() => handleModeChange("reduce")}
                  >
                    Reduce
                  </Button>
                </HStack>

                {updateMode === "add" && (
                  <VStack align="stretch" spacing={2}>
                    <FormControl isRequired isInvalid={!!deltaQtyError}>
                      <FormLabel fontSize="xs" color="gray.600" mb={1}>
                        Quantity to Add:
                      </FormLabel>
                      <Input
                        type="number"
                        min="1"
                        size="sm"
                        fontWeight="bold"
                        borderColor={deltaQtyError ? "red.500" : "green.400"}
                        focusBorderColor={deltaQtyError ? "red.600" : "green.600"}
                        placeholder="Enter quantity to add (e.g. 1000)"
                        value={deltaQty}
                        onChange={(e) => handleDeltaChange(e.target.value, "add")}
                        onWheel={(e) => e.target.blur()}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                          }
                        }}
                      />
                      {deltaQtyError && (
                        <Text fontSize="xs" color="red.500" fontWeight="bold" mt={1}>
                          {deltaQtyError}
                        </Text>
                      )}
                    </FormControl>
                    <Box bg="green.50" p={2} borderRadius="md" border="1px solid" borderColor="green.200">
                      <Text fontSize="xs" color="green.800" fontWeight="bold">
                        {(sobData.totalQuantity || 0).toLocaleString()} + {(Number(deltaQty) || 0).toLocaleString()} = {(Number(newQuantity) || 0).toLocaleString()}
                      </Text>
                    </Box>
                  </VStack>
                )}

                {updateMode === "reduce" && (
                  <VStack align="stretch" spacing={2}>
                    <FormControl isRequired isInvalid={!!deltaQtyError}>
                      <FormLabel fontSize="xs" color="gray.600" mb={1}>
                        Quantity to Reduce:
                      </FormLabel>
                      <Input
                        type="number"
                        min="1"
                        size="sm"
                        fontWeight="bold"
                        borderColor={deltaQtyError ? "red.500" : "red.400"}
                        focusBorderColor="red.600"
                        placeholder="Enter quantity to reduce (e.g. 500)"
                        value={deltaQty}
                        onChange={(e) => handleDeltaChange(e.target.value, "reduce")}
                        onWheel={(e) => e.target.blur()}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                          }
                        }}
                      />
                      {deltaQtyError && (
                        <Text fontSize="xs" color="red.500" fontWeight="bold" mt={1}>
                          {deltaQtyError}
                        </Text>
                      )}
                    </FormControl>
                    <Box bg={Number(newQuantity) <= 0 ? "red.100" : "red.50"} p={2} borderRadius="md" border="1px solid" borderColor={Number(newQuantity) <= 0 ? "red.400" : "red.200"}>
                      <Text fontSize="xs" color={Number(newQuantity) <= 0 ? "red.900" : "red.800"} fontWeight="bold">
                        {(sobData.totalQuantity || 0).toLocaleString()} - {(Number(deltaQty) || 0).toLocaleString()} = {(Number(newQuantity) || 0).toLocaleString()}
                      </Text>
                    </Box>
                  </VStack>
                )}
              </Box>
            )}

            {/* Batch Breakdown Section with Yes/No Toggle */}
            <Box border="1px solid" borderColor={batchMismatchError ? "red.300" : "gray.200"} p={3} borderRadius="md" bg="gray.50">
              {batchMismatchError && (
                <Box bg="red.50" p={2} borderRadius="md" border="1px solid" borderColor="red.300" mb={3}>
                  <Text fontSize="xs" color="red.600" fontWeight="bold">
                    {batchMismatchError}
                  </Text>
                </Box>
              )}
              <HStack justify="space-between" align="center" mb={hasBatchRequired === "yes" ? 2 : 0}>
                <HStack spacing={1}>
                  <BiLayer color="#275B9B" />
                  <Text fontSize="xs" fontWeight="bold" color="gray.700">
                    Batch Required?
                  </Text>
                </HStack>
                {!isReadOnly && (
                  <HStack spacing={2}>
                    <Button
                      size="xs"
                      variant={hasBatchRequired === "yes" ? "solid" : "outline"}
                      colorScheme="blue"
                      onClick={() => {
                        setHasBatchRequired("yes");
                        if (batches.length === 0) {
                          setBatches([{
                            batchName: "Batch-01",
                            qty: "",
                            mfgDate: "",
                            duration: defaultValidity,
                            expDate: ""
                          }]);
                        }
                      }}
                    >
                      Yes
                    </Button>
                    {/* An order kept in several batches stays in them: each batch takes its new quantity (the server
                        refuses a new total its batches don't add up to); one batch follows the total by itself */}
                    <span title={savedBatchCount > 1 ? `This order has ${savedBatchCount} batches: give each batch its new quantity` : undefined}>
                      <Button
                        size="xs"
                        variant={hasBatchRequired === "no" ? "solid" : "outline"}
                        colorScheme="gray"
                        isDisabled={savedBatchCount > 1}
                        onClick={() => {
                          setHasBatchRequired("no");
                          setBatches([]);
                        }}
                      >
                        No
                      </Button>
                    </span>
                  </HStack>
                )}
              </HStack>

              {hasBatchRequired === "yes" && (
                <Box pt={2} borderTop="1px solid" borderColor="gray.200">
                  <HStack mb={2} justify="space-between" align="center">
                    <Text fontSize="xs" fontWeight="semibold" color="gray.600">
                      Batch Breakdown ({batches.length} {batches.length === 1 ? 'Batch' : 'Batches'})
                    </Text>
                    {!isReadOnly && (
                      <Button
                        size="xs"
                        colorScheme="blue"
                        variant="outline"
                        leftIcon={<BiPlus />}
                        onClick={handleAddBatch}
                      >
                        Add Batch
                      </Button>
                    )}
                  </HStack>

                  {/* Live Remaining Quantity Indicator (Matches Order Received Form) */}
                  {batches.length > 0 && (() => {
                    const targetTotalQty = Number(newQuantity) || Number(sobData?.totalQuantity || 0);
                    const usedBatchQty = batches.reduce((acc, b) => acc + (Number(b.qty) || 0), 0);
                    const rawRemainingQty = targetTotalQty - usedBatchQty;
                    const displayRemainingQty = Math.max(rawRemainingQty, 0);

                    return (
                      <HStack mb={2} spacing={2} align="center" flexWrap="wrap">
                        <Text
                          px={2}
                          py={0.5}
                          fontSize="xs"
                          fontWeight="bold"
                          borderRadius="md"
                          color={
                            rawRemainingQty === 0
                              ? "green.600"
                              : rawRemainingQty < 0
                                ? "red.600"
                                : "blue.600"
                          }
                          bg={
                            rawRemainingQty === 0
                              ? "green.50"
                              : rawRemainingQty < 0
                                ? "red.50"
                                : "blue.50"
                          }
                          border="1px solid"
                          borderColor={
                            rawRemainingQty === 0
                              ? "green.200"
                              : rawRemainingQty < 0
                                ? "red.200"
                                : "blue.200"
                          }
                        >
                          Remaining Quantity: {displayRemainingQty.toLocaleString("en-IN")} Pcs
                        </Text>
                        {rawRemainingQty > 0 && usedBatchQty > 0 && (
                          <Text fontSize="xs" color="blue.600" fontWeight="medium">
                            (Add remaining {rawRemainingQty.toLocaleString("en-IN")} Pcs to batches)
                          </Text>
                        )}
                        {rawRemainingQty < 0 && (
                          <Text fontSize="xs" color="red.500" fontWeight="bold">
                            (Batch qty is more than total qty! Please reduce batch qty)
                          </Text>
                        )}
                      </HStack>
                    );
                  })()}

                  {batches.length > 0 ? (
                    <Box overflowX="auto" borderRadius="md" border="1px solid" borderColor="gray.200">
                      <Table size="sm" variant="simple" bg="white">
                        <Thead bg="gray.100">
                          <Tr>
                            <Th fontSize="10px" px={2} w="115px">Batch Name</Th>
                            <Th fontSize="10px" px={2} w="105px">Qty</Th>
                            <Th fontSize="10px" px={2} w="115px">Mfg (MM/YYYY)</Th>
                            <Th fontSize="10px" px={2} w="105px">Duration</Th>
                            <Th fontSize="10px" px={2} w="115px">Exp (MM/YYYY)</Th>
                            {!isReadOnly && <Th fontSize="10px" px={2} w="40px" textAlign="center">Action</Th>}
                          </Tr>
                        </Thead>
                        <Tbody>
                          {batches.map((b, idx) => (
                            <Tr key={idx} bg={batchErrors[idx] ? "red.50" : "transparent"}>
                              <Td py={1} px={2} w="115px" verticalAlign="top">
                                <Input
                                  size="xs"
                                  w="105px"
                                  isReadOnly={isReadOnly}
                                  isDisabled={isReadOnly}
                                  borderColor="gray.300"
                                  value={b.batchName}
                                  onChange={(e) => handleBatchFieldChange(idx, "batchName", e.target.value)}
                                  placeholder=""
                                />
                              </Td>
                              <Td py={1} px={2} w="105px" verticalAlign="top">
                                <Input
                                  size="xs"
                                  w="95px"
                                  type="number"
                                  min="0"
                                  isReadOnly={isReadOnly}
                                  isDisabled={isReadOnly}
                                  onWheel={(e) => e.target.blur()}
                                  onKeyDown={(e) => {
                                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                                      e.preventDefault();
                                    }
                                  }}
                                  textAlign="left"
                                  fontWeight="bold"
                                  borderColor="#275B9B"
                                  value={b.qty}
                                  onChange={(e) => handleBatchFieldChange(idx, "qty", e.target.value)}
                                />
                              </Td>
                              <Td py={1} px={2} w="115px" verticalAlign="top">
                                <CustomMonthYearMask
                                  value={b.mfgDate || ""}
                                  onChange={(val) => handleBatchFieldChange(idx, "mfgDate", val)}
                                  type="mfg"
                                  error={batchErrors[idx]?.mfgDate || ""}
                                  isDisabled={isReadOnly}
                                  isReadOnly={isReadOnly}
                                  width="105px"
                                  hideErrorText
                                />
                                {batchErrors[idx]?.mfgDate && (
                                  <Text fontSize="9px" color="red.500" fontWeight="bold" mt={0.5}>
                                    {batchErrors[idx].mfgDate}
                                  </Text>
                                )}
                              </Td>
                              <Td py={1} px={2} w="105px" verticalAlign="top">
                                <Select
                                  size="xs"
                                  fontSize="xs"
                                  w="95px"
                                  isDisabled={isReadOnly}
                                  value={validityChoices.includes(String(b.duration)) ? b.duration : "custom"}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === "custom") {
                                      handleBatchFieldChange(idx, "duration", "custom");
                                    } else {
                                      handleBatchFieldChange(idx, "duration", val);
                                    }
                                  }}
                                  borderColor={batchErrors[idx]?.customDuration ? "red.500" : "gray.300"}
                                  borderRadius="md"
                                >
                                  {validityChoices.map((m) => <option key={m} value={m}>{m} M</option>)}
                                  <option value="custom">Custom</option>
                                </Select>
                                {(!validityChoices.includes(String(b.duration)) || b.duration === "custom") && (
                                  <Input
                                    size="xs"
                                    w="95px"
                                    mt={1}
                                    type="number"
                                    min="1"
                                    max="99"
                                    placeholder="Months"
                                    isReadOnly={isReadOnly}
                                    isDisabled={isReadOnly}
                                    value={b.customDuration || (b.duration !== "custom" && !validityChoices.includes(String(b.duration)) ? b.duration : "")}
                                    onChange={(e) => {
                                      const val = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
                                      const updated = [...batches];
                                      updated[idx] = {
                                        ...updated[idx],
                                        duration: "custom",
                                        customDuration: val
                                      };
                                      if (updated[idx].mfgDate && val && Number(val) >= 1 && Number(val) <= 99) {
                                        const autoExp = calculateExpDateStr(updated[idx].mfgDate, val);
                                        if (autoExp) updated[idx].expDate = autoExp;
                                      }
                                      setBatches(updated);
                                    }}
                                    borderColor={batchErrors[idx]?.customDuration ? "red.500" : "#275B9B"}
                                  />
                                )}
                                {batchErrors[idx]?.customDuration && (
                                  <Text fontSize="9px" color="red.500" fontWeight="bold" mt={0.5}>
                                    {batchErrors[idx].customDuration}
                                  </Text>
                                )}
                              </Td>
                              <Td py={1} px={2} w="115px" verticalAlign="top">
                                <CustomMonthYearMask
                                  value={b.expDate || ""}
                                  onChange={(val) => handleBatchFieldChange(idx, "expDate", val)}
                                  type="exp"
                                  error={batchErrors[idx]?.expDate || ""}
                                  isDisabled={isReadOnly}
                                  isReadOnly={isReadOnly}
                                  width="105px"
                                  hideErrorText
                                />
                                {batchErrors[idx]?.expDate && (
                                  <Text fontSize="9px" color="red.500" fontWeight="bold" mt={0.5}>
                                    {batchErrors[idx].expDate}
                                  </Text>
                                )}
                              </Td>
                              {!isReadOnly && (
                                <Td py={1} px={2} w="40px" textAlign="center" verticalAlign="top">
                                  <IconButton
                                    size="xs"
                                    colorScheme="red"
                                    variant="ghost"
                                    icon={<BiTrash />}
                                    onClick={() => handleRemoveBatch(idx)}
                                    aria-label="Remove batch"
                                  />
                                </Td>
                              )}
                            </Tr>
                          ))}
                        </Tbody>
                      </Table>
                    </Box>
                  ) : (
                    <Text fontSize="xs" color="gray.500" fontStyle="italic" py={1}>
                      No batch breakdown. Click "+ Add Batch" above to create batch-wise quantities.
                    </Text>
                  )}
                </Box>
              )}
            </Box>

            {/* Reason Selection */}
            <FormControl isRequired={!isReadOnly} isInvalid={!!reasonError && !reasonNoteNeeded(reason)}>
              <FormLabel fontSize="xs" fontWeight="bold" color="gray.700">
                Reason for Change
              </FormLabel>
              <Select
                size="sm"
                fontSize="xs"
                isDisabled={isReadOnly}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (e.target.value && !reasonNoteNeeded(e.target.value)) {
                    setReasonError("");
                  }
                }}
                borderRadius="md"
                borderColor={reasonError && !reasonNoteNeeded(reason) ? "red.500" : "gray.300"}
                focusBorderColor="#275B9B"
              >
                <option value="">Select reason</option>
                {quantityReasons.options.map((o) => (
                  <option key={o.code} value={o.label}>{o.needsNote ? `${o.label} (Specify below)` : o.label}</option>
                ))}
              </Select>
              {reasonError && !reasonNoteNeeded(reason) && (
                <Text fontSize="xs" color="red.500" fontWeight="bold" mt={1}>
                  {reasonError}
                </Text>
              )}
            </FormControl>

            {reasonNoteNeeded(reason) && (
              <FormControl isRequired={!isReadOnly} isInvalid={!!reasonError}>
                <FormLabel fontSize="xs" fontWeight="bold" color="gray.700">
                  Specify Reason
                </FormLabel>
                <Input
                  size="sm"
                  isReadOnly={isReadOnly}
                  isDisabled={isReadOnly}
                  placeholder="Enter reason..."
                  value={customReason}
                  onChange={(e) => {
                    setCustomReason(e.target.value);
                    if (e.target.value.trim()) {
                      setReasonError("");
                    }
                  }}
                  borderColor={reasonError ? "red.500" : "gray.300"}
                  fontSize="xs"
                />
                {reasonError && (
                  <Text fontSize="xs" color="red.500" fontWeight="bold" mt={1}>
                    {reasonError}
                  </Text>
                )}
              </FormControl>
            )}

            {/* Over the client's credit limit: released with a reason by who may (orderreceivedreport_credit) */}
            {creditAsk && (
              <FormControl isRequired>
                <FormLabel fontSize="xs" fontWeight="bold" color="gray.700">
                  Why is it released over the credit limit?
                </FormLabel>
                <Text fontSize="xs" color="red.500" mb={1}>{creditAsk}</Text>
                <Textarea
                  size="sm"
                  fontSize="xs"
                  placeholder="Why it goes ahead (at least 5 characters)"
                  aria-label="Credit release reason"
                  value={creditReason}
                  onChange={(e) => setCreditReason(e.target.value)}
                />
              </FormControl>
            )}

            {/* Remark / Note */}
            <FormControl>
              <FormLabel fontSize="xs" fontWeight="bold" color="gray.700">
                Note / Remark (Optional)
              </FormLabel>
              <Textarea
                size="sm"
                fontSize="xs"
                isReadOnly={isReadOnly}
                isDisabled={isReadOnly}
                placeholder="Add any specific comments or remarks regarding this quantity update..."
                rows={2}
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                borderRadius="md"
                focusBorderColor="#275B9B"
              />
            </FormControl>
          </VStack>
        </ModalBody>

        <ModalFooter borderTop="1px solid" borderColor="gray.100" pt={3} bg="gray.50" borderBottomRadius="xl">
          <HStack spacing={3}>
            {isReadOnly ? (
              <Button size="sm" colorScheme="blue" bg="#275B9B" _hover={{ bg: "#1E477A" }} onClick={onClose} px={6}>
                Close
              </Button>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={onClose} isDisabled={isSubmitting}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  colorScheme="blue"
                  bg="#275B9B"
                  _hover={{ bg: "#1E477A" }}
                  isLoading={isSubmitting}
                  loadingText="Updating..."
                  onClick={handleSubmit}
                  px={6}
                >
                  Update Quantity
                </Button>
              </>
            )}
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
