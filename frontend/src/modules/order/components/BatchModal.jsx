import React, { useState, useEffect } from "react";
import {
    Modal,
    ModalOverlay,
    ModalContent,
    ModalHeader,
    ModalCloseButton,
    ModalBody,
    Box,
    FormControl,
    FormErrorMessage,
    SimpleGrid,
    Divider,
    Text,
    Stack,
    Flex,
    Select,
    Input,
} from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomMonthYearMask from "../../../shared/components/forms/CustomMonthYearMask";
import { cleanNum } from "../../../utils/numberUtils";
import { useFormDefaults } from "../../../hooks/useFormDefaults";

// Helper: MM/YYYY to Date
const parseMonthYear = (str) => {
    if (!str || !/^\d{2}\/\d{4}$/.test(str)) return null;
    const [month, year] = str.split("/").map(Number);
    if (month < 1 || month > 12) return null;
    return new Date(year, month - 1, 1);
};

// Helper: Date to MM/YYYY
const formatMonthYear = (date) => {
    if (!date) return "";
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = date.getFullYear();
    return `${month}/${year}`;
};

// BM

// Auto-increment name logic
const incrementName = (base, index) => {
    // Regex to find trailing number
    const match = base.match(/(\d+)$/);
    if (!match) return `${base}${index + 1}`;

    const numStr = match[1];
    const num = parseInt(numStr, 10);
    const incrementedNum = num + index;
    const paddedNum = String(incrementedNum).padStart(numStr.length, "0");

    return base.slice(0, match.index) + paddedNum;
};

export default function BatchModal({
    isOpen,
    onClose,
    onConfirm,
    totalQuantity = 0,
    initialNoOfBatches = "",
    initialBaseName = "",
    initialMfgDate = "",
    initialExpDate = "",
    initialDuration = "",
    finalFocusRef,
    isManualMode = false,
    existingBatches = [],
}) {
    const [formData, setFormData] = useState({
        noOfBatches: initialNoOfBatches || "",
        batchBaseName: initialBaseName || "",
        mfgDate: initialMfgDate || "",
        expDate: initialExpDate || "",
        duration: initialDuration || "",
        customDuration: "",
    });
    const [errors, setErrors] = useState({});
  // The batch validity months offered and how far back a batch may be made: the factory's settings (owner 2026-11-22:
  // were a typed 12–36 and 3 months); until they load, only Custom and no limit
  const batchRules = useFormDefaults();
  const validityChoices = (batchRules?.batchValidityMonths ?? []).map(String);
  const mfgMonthsBack = batchRules?.batchMfgMonthsBack ?? null;

    useEffect(() => {
        if (isOpen) {
            // Calculate duration from dates if not provided
            let resolvedDuration = initialDuration || "";
            let resolvedCustomDuration = "";
            if (!resolvedDuration && initialMfgDate && initialExpDate) {
                const mfgClean = (initialMfgDate || "").replace(/ /g, "").trim();
                const expClean = (initialExpDate || "").replace(/ /g, "").trim();
                if (/^\d{2}\/\d{4}$/.test(mfgClean) && /^\d{2}\/\d{4}$/.test(expClean)) {
                    const [mM, mY] = mfgClean.split("/").map(Number);
                    const [eM, eY] = expClean.split("/").map(Number);
                    // Mfg month counts as month 1, so duration = diff + 1
                    const diff = (eY - mY) * 12 + (eM - mM) + 1;
                    if (validityChoices.includes(String(diff))) {
                        resolvedDuration = String(diff);
                    } else if (diff >= 1 && diff <= 99) {
                        resolvedDuration = "custom";
                        resolvedCustomDuration = String(diff);
                    }
                }
            } else if (initialDuration && !validityChoices.includes(String(initialDuration))) {
                resolvedDuration = "custom";
                resolvedCustomDuration = String(initialDuration);
            }
            setFormData({
                noOfBatches: initialNoOfBatches || "",
                batchBaseName: initialBaseName || "",
                mfgDate: initialMfgDate || "",
                expDate: initialExpDate || "",
                duration: resolvedDuration,
                customDuration: resolvedCustomDuration,
            });
            setErrors({});
        }
    }, [isOpen, initialNoOfBatches, initialBaseName, initialMfgDate, initialExpDate, initialDuration]);

    // Auto-fill Exp Date based on Mfg Date and Duration
    useEffect(() => {
        if (formData.mfgDate && formData.duration) {
            const mfg = parseMonthYear(formData.mfgDate);
            if (mfg) {
                let monthsToAdd = 0;
                if (formData.duration === "custom") {
                    monthsToAdd = parseInt(formData.customDuration, 10);
                } else {
                    monthsToAdd = parseInt(formData.duration, 10);
                }

                if (monthsToAdd >= 1 && monthsToAdd <= 99) {
                    const exp = new Date(mfg);
                    // Mfg month itself counts as month 1, so add (validity - 1) months
                    exp.setMonth(exp.getMonth() + monthsToAdd - 1);
                    const newExpStr = formatMonthYear(exp);
                    setFormData(prev => ({ ...prev, expDate: newExpStr }));

                    // Clear error if auto-filled
                    setErrors(prev => {
                        const next = { ...prev };
                        delete next.expDate;
                        return next;
                    });
                }
            } else {
                setFormData(prev => ({ ...prev, expDate: "" }));
            }
        } else {
            setFormData(prev => ({ ...prev, expDate: "" }));
        }
    }, [formData.mfgDate, formData.duration, formData.customDuration]);

    const handleCustomDurationChange = (val) => {
        const cleanVal = val.replace(/[^0-9]/g, "").slice(0, 2);
        let newErrors = { ...errors };
        const num = Number(cleanVal);
        if (cleanVal !== "" && (num < 1 || num > 99)) {
            newErrors.customDuration = "Must be 1-99";
        } else {
            delete newErrors.customDuration;
        }
        setErrors(newErrors);

        const newFormData = { ...formData, customDuration: cleanVal };
        if (newFormData.mfgDate && cleanVal && num >= 1 && num <= 99) {
            const mfg = parseMonthYear(newFormData.mfgDate);
            if (mfg) {
                const exp = new Date(mfg);
                exp.setMonth(exp.getMonth() + num - 1);
                newFormData.expDate = formatMonthYear(exp);
                delete newErrors.expDate;
            }
        }
        setFormData(newFormData);
    };

    const validateField = (name, value, currentFormData = formData) => {
        let newErrors = { ...errors };
        const totalQty = cleanNum(totalQuantity);
        const data = { ...currentFormData, [name]: value };

        if (name === "noOfBatches") {
            const valNum = Number(value);
            if (value !== "" && valNum > totalQty) {
                newErrors.noOfBatches = `Cannot exceed total quantity (${totalQty})`;
            } else if (!isManualMode && value !== "" && valNum <= 0) {
                newErrors.noOfBatches = "No. of Batches must be greater than 0.";
            } else {
                delete newErrors.noOfBatches;
            }
        }

        if (name === "batchBaseName") {
            // No real logical validation for base name other than being required,
            // so we just clear existing error when user types.
            if (value || isManualMode) {
                delete newErrors.batchBaseName;
            }
        }

        if (name === "mfgDate") {
            const mfgCleaned = (value || "").replace(/ /g, "").trim();
            if (mfgCleaned.length === 7 && !mfgCleaned.includes("_")) {
                if (!/^\d{2}\/\d{4}$/.test(mfgCleaned)) {
                    newErrors.mfgDate = "Enter vaild format.";
                } else {
                    const mfg = parseMonthYear(mfgCleaned);
                    if (mfg) {
                        const limitDate = new Date();
                        limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
                        limitDate.setDate(1);
                        limitDate.setHours(0, 0, 0, 0);

                        if (mfg < limitDate) {
                            newErrors.mfgDate = `MFG date should not be more than ${mfgMonthsBack} months old.`;
                        } else {
                            delete newErrors.mfgDate;
                        }
                    } else {
                        newErrors.mfgDate = "Enter vaild format.";
                    }
                }
            } else {
                // Clear the error while typing. An empty box says nothing here ("MFG Date is required." is shown when Add is pressed,
                // as for every other field); a "required" message already shown stays until the box is filled
                if (value || !/is required\.$/.test(String(newErrors.mfgDate || ""))) delete newErrors.mfgDate;
            }
        }

        if (name === "expDate") {
            const expCleaned = (value || "").replace(/ /g, "").trim();
            if (expCleaned.length === 7 && !expCleaned.includes("_")) {
                if (!/^\d{2}\/\d{4}$/.test(expCleaned)) {
                    newErrors.expDate = "Enter vaild format.";
                } else {
                    const mfg = parseMonthYear(data.mfgDate);
                    const exp = parseMonthYear(expCleaned);
                    if (mfg && exp) {
                        if (exp.getTime() === mfg.getTime()) {
                            newErrors.expDate = "Exp date cannot be the same as MFG date.";
                        } else if (exp < mfg) {
                            newErrors.expDate = "Exp date cannot be before MFG date.";
                        } else {
                            delete newErrors.expDate;
                        }
                    } else if (exp) {
                        delete newErrors.expDate;
                    }
                }
            } else {
                // Clear the error while typing. An empty box says nothing here ("EXP Date is required." is shown when Add is pressed,
                // as for every other field); a "required" message already shown stays until the box is filled
                if (value || !/is required\.$/.test(String(newErrors.expDate || ""))) delete newErrors.expDate;
            }
        }

        setErrors(newErrors);
    };

    const validate = () => {
        let newErrors = {};
        const totalQty = cleanNum(totalQuantity);

        if (!isManualMode && (!formData.noOfBatches || Number(formData.noOfBatches) <= 0)) {
            newErrors.noOfBatches = "No. of Batches is required.";
        } else if (Number(formData.noOfBatches) > totalQty) {
            newErrors.noOfBatches = `Cannot exceed total quantity (${totalQty})`;
        }

        if (!isManualMode && !formData.batchBaseName) {
            newErrors.batchBaseName = "Batch No. is required.";
        }

        const mfgCleaned = (formData.mfgDate || "").replace(/ /g, "").trim();
        if (!isManualMode && (!mfgCleaned || mfgCleaned === "/" || mfgCleaned === "")) {
            newErrors.mfgDate = "MFG Date is required.";
        } else if (mfgCleaned && mfgCleaned !== "/" && !/^\d{2}\/\d{4}$/.test(mfgCleaned)) {
            newErrors.mfgDate = "Enter vaild format.";
        } else if (mfgCleaned && mfgCleaned !== "/") {
            const mfg = parseMonthYear(mfgCleaned);
            if (mfg) {
                const limitDate = new Date();
                limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
                limitDate.setDate(1);
                limitDate.setHours(0, 0, 0, 0);

                if (mfg < limitDate) {
                    newErrors.mfgDate = `MFG date should not be more than ${mfgMonthsBack} months old.`;
                }
            }
        }

        if (formData.duration === "custom") {
            const num = Number(formData.customDuration);
            if (!formData.customDuration || formData.customDuration.trim() === "") {
                newErrors.customDuration = "Required";
            } else if (isNaN(num) || num < 1 || num > 99) {
                newErrors.customDuration = "Must be 1-99";
            }
        }

        const expCleaned = (formData.expDate || "").replace(/ /g, "").trim();
        if (!isManualMode && (!expCleaned || expCleaned === "/" || expCleaned === "")) {
            newErrors.expDate = "EXP Date is required.";
        } else if (expCleaned && expCleaned !== "/" && !/^\d{2}\/\d{4}$/.test(expCleaned)) {
            newErrors.expDate = "Enter vaild format.";
        }

        if (formData.mfgDate && formData.mfgDate !== "/" && formData.expDate && formData.expDate !== "/") {
            const mfg = parseMonthYear(formData.mfgDate);
            const exp = parseMonthYear(formData.expDate);
            if (mfg && exp) {
                if (exp.getTime() === mfg.getTime()) {
                    newErrors.expDate = "Exp date cannot be the same as MFG date.";
                } else if (exp < mfg) {
                    newErrors.expDate = "Exp date cannot be before MFG date.";
                }
            }
        }

        setErrors(newErrors);
        return Object.keys(newErrors).length === 0;
    };

    const handleGenerate = () => {
        if (validate()) {
            const count = Number(formData.noOfBatches);
            const totalQty = cleanNum(totalQuantity);

            const baseQty = Math.floor(totalQty / count);
            const remainder = totalQty % count;

            const finalDuration = formData.duration === "custom" ? (formData.customDuration || "") : (formData.duration || "");

            const generatedBatches = Array.from({ length: count }, (_, i) => {
                const existing = existingBatches?.[i];
                const resolvedBatchName = existing?.batchName && formData.batchBaseName === (initialBaseName || "")
                    ? existing.batchName
                    : (formData.batchBaseName ? incrementName(formData.batchBaseName, i) : "");

                let resolvedQty = "";
                if (isManualMode) {
                    resolvedQty = (existing && existing.qty !== undefined && existing.qty !== null && existing.qty !== "") 
                        ? existing.qty 
                        : "";
                } else {
                    if (existing && count === existingBatches.length && existing.qty !== undefined && existing.qty !== null && existing.qty !== "") {
                        resolvedQty = existing.qty;
                    } else {
                        resolvedQty = i === count - 1 ? baseQty + remainder : baseQty;
                    }
                }

                return {
                    batchName: resolvedBatchName,
                    qty: resolvedQty,
                    mfgDate: formData.mfgDate === "/" ? "" : formData.mfgDate,
                    expDate: formData.expDate === "/" ? "" : formData.expDate,
                    duration: finalDuration,
                };
            });

            onConfirm({ batches: generatedBatches, noOfBatches: count });
            onClose();
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} size="lg" isCentered closeOnOverlayClick={false} finalFocusRef={finalFocusRef}>
            <ModalOverlay />
            <ModalContent p={0}>
                <ModalHeader fontSize="sm" py={2} display="flex" justifyContent="space-between" alignItems="center">
                    <Text>Batch Details</Text>
                    <Text fontSize="xs" fontWeight="bold" color="blue.600" mr={8}>
                        Total Quantity: {cleanNum(totalQuantity).toLocaleString()}
                    </Text>
                </ModalHeader>
                <ModalCloseButton />
                <Divider />
                <ModalBody pb={3}>
                    <Box px={3} pt={2}>
                        <Stack spacing={2}>
                            {/* Row 1: no. of batch and Batches name */}
                            <SimpleGrid columns={{ base: 1, md: 2 }} spacingX={3} spacingY={2}>
                                <FormControl isRequired={!isManualMode} isInvalid={errors.noOfBatches}>
                                    <CustomFormLabel mb={1} fontWeight="bold">No. of Batches</CustomFormLabel>
                                    <CustomInput
                                        placeholder="Enter batches"
                                        type="number"
                                        value={formData.noOfBatches}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setFormData({ ...formData, noOfBatches: val });
                                            validateField("noOfBatches", val);
                                        }}
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    <FormErrorMessage fontSize="11px">{errors.noOfBatches}</FormErrorMessage>
                                </FormControl>

                                <FormControl isRequired={!isManualMode} isInvalid={errors.batchBaseName}>
                                    <CustomFormLabel mb={1} fontWeight="bold">Batch No.</CustomFormLabel>
                                    <CustomInput
                                        placeholder="Enter batch name"
                                        value={formData.batchBaseName}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setFormData({ ...formData, batchBaseName: val });
                                            validateField("batchBaseName", val);
                                        }}
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    <FormErrorMessage fontSize="11px">{errors.batchBaseName}</FormErrorMessage>
                                </FormControl>
                            </SimpleGrid>

                            {/* Row 2: mfg date and exp date */}
                            <Flex gap={4} direction={{ base: "column", md: "row" }} align="flex-start">
                                <FormControl isRequired={!isManualMode} isInvalid={errors.mfgDate} w={{ base: "100%", md: "110px" }}>
                                    <CustomFormLabel mb={1} fontWeight="bold">Mfg Date</CustomFormLabel>
                                    <CustomMonthYearMask
                                        value={formData.mfgDate}
                                        onChange={(val) => {
                                            const newFormData = { ...formData, mfgDate: val };

                                            // Calculate month difference if both dates are valid, only if duration is not selected
                                            if (!formData.duration) {
                                                const mfg = parseMonthYear(val);
                                                const exp = parseMonthYear(formData.expDate);

                                                if (mfg && exp) {
                                                    const diffMonths = (exp.getFullYear() - mfg.getFullYear()) * 12 + (exp.getMonth() - mfg.getMonth()) + 1;
                                                    const validOptions = validityChoices;

                                                    if (validOptions.includes(String(diffMonths))) {
                                                        newFormData.duration = String(diffMonths);
                                                        newFormData.customDuration = "";
                                                    } else if (diffMonths >= 1 && diffMonths <= 99) {
                                                        newFormData.duration = "custom";
                                                        newFormData.customDuration = String(diffMonths);
                                                    }
                                                }
                                            }

                                            setFormData(newFormData);
                                            validateField("mfgDate", val, newFormData);
                                            // Also re-validate expDate in case it was already filled
                                            if (newFormData.expDate) {
                                                validateField("expDate", newFormData.expDate, newFormData);
                                            }
                                        }}
                                        type="mfg"
                                        error={errors.mfgDate}
                                        hideErrorText={true}
                                        isReadOnly={false}
                                        width="100%"
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    <FormErrorMessage fontSize="11px">{errors.mfgDate}</FormErrorMessage>
                                </FormControl>

                                <FormControl w={{ base: "100%", md: "130px" }}>
                                    <CustomFormLabel mb={1} fontWeight="bold">Validity(Months)</CustomFormLabel>
                                    <Select
                                        size="xs"
                                        height="1.5rem"
                                        fontSize="0.75rem"
                                        placeholder="Select"
                                        value={formData.duration}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            const newFormData = { ...formData, duration: val };
                                            if (val !== "custom") {
                                                newFormData.customDuration = "";
                                            }
                                            setFormData(newFormData);
                                        }}
                                        borderColor="blue.400"
                                        focusBorderColor="blue.600"
                                        borderRadius="md"
                                        isDisabled={!formData.mfgDate || formData.mfgDate.includes("_") || formData.mfgDate.includes(" ") || formData.mfgDate === "" || !/^\d{2}\/\d{4}$/.test(formData.mfgDate)}
                                    >
                                        {validityChoices.map((m) => <option key={m} value={m}>{m} Months</option>)}
                                        <option value="custom">Custom</option>
                                    </Select>
                                </FormControl>

                                {formData.duration === "custom" && (
                                    <FormControl isRequired={!isManualMode} isInvalid={errors.customDuration} w={{ base: "100%", md: "90px" }}>
                                        <CustomFormLabel mb={1} fontWeight="bold">Custom</CustomFormLabel>
                                        <Input
                                            size="xs"
                                            height="1.5rem"
                                            fontSize="0.75rem"
                                            borderColor="blue.400"
                                            focusBorderColor="blue.600"
                                            borderRadius="md"
                                            value={formData.customDuration || ""}
                                            onChange={(e) => {
                                                const val = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
                                                handleCustomDurationChange(val);
                                            }}
                                            placeholder="01-99"
                                        />
                                        <FormErrorMessage fontSize="11px">{errors.customDuration}</FormErrorMessage>
                                    </FormControl>
                                )}

                                <FormControl isRequired={!isManualMode} isInvalid={errors.expDate} w={{ base: "100%", md: "110px" }}>
                                    <CustomFormLabel mb={1} fontWeight="bold">Exp Date</CustomFormLabel>
                                    <CustomMonthYearMask
                                        value={formData.expDate}
                                        onChange={(val) => {
                                            const newFormData = { ...formData, expDate: val };

                                            // Calculate month difference if both dates are valid
                                            const mfg = parseMonthYear(formData.mfgDate);
                                            const exp = parseMonthYear(val);

                                            if (mfg && exp) {
                                                // Mfg month counts as month 1, so duration = diff + 1
                                                const diffMonths = (exp.getFullYear() - mfg.getFullYear()) * 12 + (exp.getMonth() - mfg.getMonth()) + 1;
                                                const validOptions = validityChoices;

                                                if (validOptions.includes(String(diffMonths))) {
                                                    newFormData.duration = String(diffMonths);
                                                    newFormData.customDuration = "";
                                                } else if (diffMonths >= 1 && diffMonths <= 99) {
                                                    newFormData.duration = "custom";
                                                    newFormData.customDuration = String(diffMonths);
                                                } else {
                                                    newFormData.duration = "";
                                                    newFormData.customDuration = "";
                                                }
                                            } else {
                                                newFormData.duration = "";
                                                newFormData.customDuration = "";
                                            }

                                            setFormData(newFormData);
                                            validateField("expDate", val, newFormData);
                                        }}
                                        type="exp"
                                        compareDate={formData.mfgDate}
                                        error={errors.expDate}
                                        hideErrorText={true}
                                        isReadOnly={false}
                                        width="100%"
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    <FormErrorMessage fontSize="11px">{errors.expDate}</FormErrorMessage>
                                </FormControl>
                            </Flex>

                            {/* Row 3: Generate and Cancel buttons */}
                            <ButtonsLayout mt={2}>
                                <CustomButton
                                    onClick={handleGenerate}
                                    style={{ height: "1.8rem", fontSize: "0.80rem", padding: "0 1.5rem" }}
                                >
                                    Add
                                </CustomButton>
                                <CustomButton
                                    variant="outline"
                                    onClick={onClose}
                                    style={{ height: "1.8rem", fontSize: "0.80rem", padding: "0 1.5rem" }}
                                >
                                    Cancel
                                </CustomButton>
                            </ButtonsLayout>
                        </Stack>
                    </Box>
                </ModalBody>
            </ModalContent>
        </Modal>
    );
}
