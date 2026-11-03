import { paperService } from "../../../../api/services";
import { useEffect, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, HStack, Button } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomSelect, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, minLength, lettersOnly, alphanumeric, number, custom, noSpecialChars } from "../../../../utils/validationRules";

/**
 * The sheet size's unit (owner 2026-11-03: some papers come in cm): the size is typed and shown in it, with the other
 * unit in brackets ("23.00 (584.20 mm)", "58.42 (23.00 in)"); the master keeps inches, which the other screens read
 */
const sizeUnitOf = (p) => (p?.sizeUnit === "cm" ? "cm" : "inch");
const sizeText = (n, unit) => (unit === "cm" ? `${n.toFixed(2)} (${(n / 2.54).toFixed(2)} in)` : `${n.toFixed(2)} (${(n * 25.4).toFixed(2)} mm)`);
const convertSize = (value, from, to) => {
  const n = parseFloat(String(value ?? "").split("(")[0]);
  if (isNaN(n) || from === to) return value;
  return sizeText(from === "inch" ? n * 2.54 : n / 2.54, to);
};
/** A paper as the form shows it: a cm paper's sizes (kept in inches) in cm */
const asShown = (data) => (sizeUnitOf(data) === "cm"
  ? { ...data, sizeWidth: convertSize(data.sizeWidth, "inch", "cm"), sizeLength: convertSize(data.sizeLength, "inch", "cm") }
  : data);

/**
 * Paper master form (create / update / view).
 * Also used as a quick-add popup from other screens (e.g. Material Requisition) through PaperFormModal:
 * when `onSaved` is given the form always creates a new paper, then calls onSaved(createdPaper)
 * instead of navigating, and Cancel calls `onCancel`.
 */
export default function PaperUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The list's View popup also passes onSaved (to reload the list), together with the paper's id: that is
  // viewing a paper, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /material-requisition/edit/:id)
  const id = isQuickAdd ? null : stateId;
  const [paper, setPaper] = useState(() => ({
    status: "1",
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [initialPaper, setInitialPaper] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: paperService.getById,
    setFormData: (data) => {
      setPaper(cloneDeep(asShown(data)));
      setInitialPaper(cloneDeep(asShown(data)));
    },
    enabled: !!id,
  });

  // Custom validator for numeric fields with inch/mm format
  const numericWithFormat = (maxDigits, fieldLabel) => custom((value) => {
    const numPart = value?.includes("(") ? value.split("(")[0].trim() : value;
    if (!numPart) return `${fieldLabel} is required.`;
    if (isNaN(numPart)) return "Only numbers allowed";
    if (String(numPart).length > maxDigits) return `Maximum ${maxDigits} digits allowed`;
    return null;
  });

  // Custom validator for decimal numbers
  const decimalNumber = (maxDigits, fieldLabel) => custom((value) => {
    if (!value) return `${fieldLabel} is required.`;
    if (!/^\d+(\.\d+)?$/.test(value)) return "Only numbers allowed";
    if (String(value).length > maxDigits) return `Maximum ${maxDigits} digits allowed`;
    return null;
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      quality: [required("Quality is required."), maxLength(50), noSpecialChars("Only alphanumeric and spaces allowed")],
      gsm: [required("GSM is required."), number("Only numbers allowed"), maxLength(3, "Maximum 3 digits allowed")],
      mill: [required("Mill is required."), maxLength(50), noSpecialChars("Only alphanumeric and spaces allowed")],
      finish: [required("Finish is required."), maxLength(50), noSpecialChars("Only alphanumeric and spaces allowed")],
      sizeWidth: [numericWithFormat(10, "Size Width")],
      sizeLength: [numericWithFormat(10, "Size Length")],
      caliper: [maxLength(50), noSpecialChars("Only alphanumeric and spaces allowed")],
      packing: [required("Packing is required."), maxLength(50), noSpecialChars("Only alphanumeric and spaces allowed")],
      unitPerPacking: [required("Unit Per Packing is required."), maxLength(7, "Maximum 7 digits allowed")],
      purchaseRate: [required("Purchase Rate is required."), number("Only numbers allowed"), maxLength(9, "Maximum 9 digits allowed")],
      purchaseRateUom: [required("Choose the unit the purchase rate is for.")],
      rateToCharge: [decimalNumber(9, "Rate To Charge")],
      otherStockCode: [required("Other Stock Code is required.")],
      // The item's reorder level (the one place for its minimum): optional, as a reorder point is
      reOrderQty: [number("Only numbers allowed")],
      isStandardPaper: [required("Is Standard Paper is required.")],
      minimumStockLevel: [number("Only numbers allowed")],
      productGroupName: [required("Product Group Name is required.")],
      status: [required("Status is required.")],
    },
    data: paper,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(paper, initialPaper) : true;

  const handleBlur = (field) => {
    const n = parseFloat(paper[field]);
    if (!isNaN(n)) {
      setPaper((prev) => ({
        ...prev,
        [field]: sizeText(n, sizeUnitOf(prev)),
      }));
    }
  };
  const sizeUnit = sizeUnitOf(paper);
  const sizeLabel = sizeUnit === "cm" ? "cm" : "Inch";
  // Another unit chosen: the sizes typed so far are converted, the sheet stays the same size
  const changeSizeUnit = (to) => setPaper((prev) => ({
    ...prev,
    sizeUnit: to,
    sizeWidth: convertSize(prev.sizeWidth, sizeUnitOf(prev), to),
    sizeLength: convertSize(prev.sizeLength, sizeUnitOf(prev), to),
  }));

  const handleFocus = (field) => {
    const value = paper[field];
    if (value?.includes("(")) {
      const inchOnly = value.split("(")[0].trim();
      setPaper((prev) => ({
        ...prev,
        [field]: inchOnly,
      }));
    }
  };

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: paperService.create,
    // Other forms' cached Paper dropdowns are refreshed after a save
    invalidates: "/paper",
    updateFn: paperService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      // The older free-text "rate type" keeps the same unit, for screens that still read it (letters, digits and
      // spaces only, the team's rule for that field: a purchase unit like "Box-100" is saved there as "Box 100")
      purchaseRateType: String(data.purchaseRateUom || data.purchaseRateType || "").replace(/[^a-zA-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim(),
      status: data.status !== undefined && data.status !== "" ? Number(data.status) : 1,
      gsm: data.gsm ? Number(data.gsm) : null,
      sizeUnit: sizeUnitOf(data),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      if (isQuickAdd) {
        onSaved(res?.data?.data || res?.data);
        return;
      }
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(paper);

  // Units the purchase rate may be for: the stock unit, the purchase units listed above, and Kg (by weight)
  const purchaseUnitNames = (paper.purchaseUoms || []).map((r) => r.uom).filter(Boolean);
  const rateUnitOptions = [...new Set([paper.stockUom || "Sheets", ...purchaseUnitNames, "Kg"])];
  // An older free-text rate type that names one of these units ("Per Kg") is taken over once
  useEffect(() => {
    if (paper.purchaseRateUom || !paper.purchaseRateType) return;
    const text = String(paper.purchaseRateType).replace(/^\s*(per|\/)\s*/i, "").trim().toLowerCase();
    const hit = rateUnitOptions.find((u) => u.toLowerCase() === text || u.toLowerCase().replace(/s$/, "") === text.replace(/s$/, ""));
    if (hit) setPaper((prev) => ({ ...prev, purchaseRateUom: hit }));
  }, [paper.purchaseRateType, paper.purchaseRateUom]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleCancel = () => (isQuickAdd ? onCancel?.() : navigate(-1));

  return (
    <>
      {!isQuickAdd && (
        <Helmet>
          <title>{`${isReadOnly ? "View" : id ? "Update" : "Create"} Paper | Parthoffset`}</title>
        </Helmet>
      )}
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.quality}>
              <CustomFormLabel>Quality</CustomFormLabel>
              <CustomInput
                placeholder="Enter Quality"
                value={paper.quality}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                  if (val.length <= 50) {
                    setPaper({
                      ...paper,
                      quality: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"quality"}
                validationValue={paper.quality}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.quality && (
                <FormErrorMessage>{mergedErrors.quality}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.gsm}>
              <CustomFormLabel>GSM</CustomFormLabel>
              <CustomInput
                placeholder="Enter GSM"
                type="number"
                value={paper.gsm}
                isReadOnly={isReadOnly}
                onKeyDown={(e) => {
                  if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, "");
                  if (val.length <= 3) {
                    setPaper({
                      ...paper,
                      gsm: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"gsm"}
                validationValue={paper.gsm}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.gsm && <FormErrorMessage>{mergedErrors.gsm}</FormErrorMessage>}
            </FormControl>
            <FormControl>
              <CustomFormLabel>HSN Code</CustomFormLabel>
              <CustomInput
                placeholder="e.g. 48109200"
                value={paper.hsnCode || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9]/g, "");
                  if (raw.length <= 8) setPaper({ ...paper, hsnCode: raw });
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            {/* Units (#36): stock is kept in one unit; purchase units carry their factor to it */}
            <FormControl>
              <CustomFormLabel>Stock Unit</CustomFormLabel>
              <CustomInput
                placeholder="Sheets (default)"
                value={paper.stockUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setPaper({ ...paper, stockUom: e.target.value })}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }}>
              <CustomFormLabel>Purchase Units (1 unit = factor × stock unit)</CustomFormLabel>
              {(paper.purchaseUoms || []).map((row, idx) => (
                <HStack key={idx} spacing={2} mb={1}>
                  <CustomInput
                    placeholder="Unit, e.g. Ream"
                    value={row.uom || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setPaper({ ...paper, purchaseUoms: paper.purchaseUoms.map((r, k) => (k === idx ? { ...r, uom: e.target.value } : r)) })}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  <CustomInput
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Factor, e.g. 500"
                    value={row.conversionFactor ?? ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setPaper({ ...paper, purchaseUoms: paper.purchaseUoms.map((r, k) => (k === idx ? { ...r, conversionFactor: e.target.value === "" ? "" : Number(e.target.value) } : r)) })}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  {!isReadOnly && (
                    <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setPaper({ ...paper, purchaseUoms: paper.purchaseUoms.filter((_, k) => k !== idx) })}>Remove</Button>
                  )}
                </HStack>
              ))}
              {!isReadOnly && (
                <Button size="xs" variant="outline" onClick={() => setPaper({ ...paper, purchaseUoms: [...(paper.purchaseUoms || []), { uom: "", conversionFactor: "" }] })}>Add purchase unit</Button>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.mill}>
              <CustomFormLabel>Mill</CustomFormLabel>
              <CustomInput
                placeholder="Enter Mill"
                value={paper.mill}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                  if (val.length <= 50) {
                    setPaper({
                      ...paper,
                      mill: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"mill"}
                validationValue={paper.mill}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.mill && (
                <FormErrorMessage>{mergedErrors.mill}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.finish}>
              <CustomFormLabel>Finish</CustomFormLabel>
              <CustomInput
                placeholder="Enter Finish"
                value={paper.finish}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                  if (val.length <= 50) {
                    setPaper({
                      ...paper,
                      finish: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"finish"}
                validationValue={paper.finish}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.finish && (
                <FormErrorMessage>{mergedErrors.finish}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Size Unit</CustomFormLabel>
              <CustomSelect value={sizeUnit} isReadOnly={isReadOnly} onChange={(e) => changeSizeUnit(e.target.value)}>
                <option value="inch">Inch</option>
                <option value="cm">cm</option>
              </CustomSelect>
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.sizeWidth}>
              <CustomFormLabel>Size Width (In {sizeLabel})</CustomFormLabel>
              <CustomInput
                placeholder={`Enter Size Width (In ${sizeLabel})`}
                value={paper.sizeWidth}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const rawVal = e.target.value.includes("(") ? e.target.value.split("(")[0].trim() : e.target.value;
                  const val = rawVal.replace(/[^0-9.]/g, "");
                  if (val.length <= 10) {
                    setPaper({
                      ...paper,
                      sizeWidth: val,
                    });
                  }
                }}
                onBlur={() => handleBlur("sizeWidth")}
                onFocus={() => handleFocus("sizeWidth")}
                collection={"paper"}
                validationField={"sizeWidth"}
                validationValue={paper.sizeWidth}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.sizeWidth && (
                <FormErrorMessage>{mergedErrors.sizeWidth}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.sizeLength}>
              <CustomFormLabel>Size Length (In {sizeLabel})</CustomFormLabel>
              <CustomInput
                placeholder={`Enter Size Length (In ${sizeLabel})`}
                value={paper.sizeLength}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const rawVal = e.target.value.includes("(") ? e.target.value.split("(")[0].trim() : e.target.value;
                  const val = rawVal.replace(/[^0-9.]/g, "");
                  if (val.length <= 10) {
                    setPaper({
                      ...paper,
                      sizeLength: val,
                    });
                  }
                }}
                onBlur={() => handleBlur("sizeLength")}
                onFocus={() => handleFocus("sizeLength")}
                collection={"paper"}
                validationField={"sizeLength"}
                validationValue={paper.sizeLength}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.sizeLength && (
                <FormErrorMessage>{mergedErrors.sizeLength}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.caliper}>
              <CustomFormLabel>Caliper</CustomFormLabel>
              <CustomInput
                placeholder="Enter Caliper"
                value={paper.caliper}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                  if (val.length <= 50) {
                    setPaper({
                      ...paper,
                      caliper: val,
                    });
                  }
                }}
                collection={"paper"}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.caliper && (
                <FormErrorMessage>{mergedErrors.caliper}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.packing}>
              <CustomFormLabel>Packing</CustomFormLabel>
              <CustomInput
                placeholder="Enter Packing"
                value={paper.packing}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                  if (val.length <= 50) {
                    setPaper({
                      ...paper,
                      packing: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"packing"}
                validationValue={paper.packing}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.packing && (
                <FormErrorMessage>{mergedErrors.packing}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.unitPerPacking}>
              <CustomFormLabel>Unit Per Packing</CustomFormLabel>
              <CustomInput
                placeholder="Enter Unit Per Packing"
                value={
                  paper.unitPerPacking
                    ? Number(paper.unitPerPacking).toLocaleString("en-IN")
                    : ""
                }
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  // Remove commas before updating state
                  const raw = e.target.value.replace(/,/g, "");
                  // Allow only digits
                  if (!/^\d*$/.test(raw)) return;

                  setPaper({
                    ...paper,
                    unitPerPacking: raw.slice(0, 7),
                  });
                }}
                collection={"paper"}
                validationField={"unitPerPacking"}
                validationValue={paper.unitPerPacking}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.unitPerPacking && (
                <FormErrorMessage>{mergedErrors.unitPerPacking}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.purchaseRate}>
              <CustomFormLabel>Purchase Rate</CustomFormLabel>
              <CustomInput
                placeholder="Enter Purchase Rate"
                value={paper.purchaseRate}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  setPaper({
                    ...paper,
                    purchaseRate: val,
                  })
                }
                }
                collection={"paper"}
                validationField={"purchaseRate"}
                validationValue={paper.purchaseRate}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.purchaseRate && (
                <FormErrorMessage>{mergedErrors.purchaseRate}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.purchaseRateUom}>
              {/* The unit the purchase rate is for: one of this paper's own units. A PO made from an MR uses this
                  unit (locked) and this rate; quantities convert through the factors above */}
              <CustomFormLabel>Purchase Rate per</CustomFormLabel>
              <CustomSelect
                placeholder="Select unit"
                value={paper.purchaseRateUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setPaper({ ...paper, purchaseRateUom: e.target.value })}
              >
                {rateUnitOptions.map((u) => <option key={u} value={u}>{u}{u === "Kg" && !purchaseUnitNames.includes("Kg") ? " (by weight: GSM × size)" : ""}</option>)}
              </CustomSelect>
              {mergedErrors.purchaseRateUom && (
                <FormErrorMessage>{mergedErrors.purchaseRateUom}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.rateToCharge}>
              <CustomFormLabel>Rate To Charge</CustomFormLabel>
              <CustomInput
                placeholder="Enter Rate To Charge"
                value={paper.rateToCharge}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 9) {
                    setPaper({
                      ...paper,
                      rateToCharge: val,
                    });
                  }
                }}
                collection={"paper"}
                validationField={"rateToCharge"}
                validationValue={paper.rateToCharge}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.rateToCharge && (
                <FormErrorMessage>{mergedErrors.rateToCharge}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.otherStockCode}>
              <CustomFormLabel>Other Stock Code</CustomFormLabel>
              <CustomInput
                placeholder="Enter Other Stock Code"
                value={paper.otherStockCode}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setPaper({
                    ...paper,
                    otherStockCode: e.target.value,
                  })
                }
                collection={"paper"}
                validationField={"otherStockCode"}
                validationValue={paper.otherStockCode}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.otherStockCode && (
                <FormErrorMessage>{mergedErrors.otherStockCode}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.reOrderQty}>
              <CustomFormLabel>Re Order Qty</CustomFormLabel>
              <CustomInput
                placeholder="Enter Re Order Qty"
                value={
                  paper.reOrderQty
                    ? Number(paper.reOrderQty).toLocaleString("en-IN")
                    : ""
                }
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  // Remove commas before updating state
                  const raw = e.target.value.replace(/,/g, "");
                  // Allow only digits
                  if (!/^\d*$/.test(raw)) return;

                  setPaper({
                    ...paper,
                    reOrderQty: raw,
                  });
                }}
                collection={"paper"}
                validationField={"reOrderQty"}
                validationValue={paper.reOrderQty}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.reOrderQty && (
                <FormErrorMessage>{mergedErrors.reOrderQty}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.isStandardPaper}>
              <CustomFormLabel>Is Standard Paper</CustomFormLabel>
              <CustomSelect
                placeholder="Select"
                value={paper.isStandardPaper || ""}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setPaper({
                    ...paper,
                    isStandardPaper: e.target.value,
                  })
                }
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value="Yes">Yes</option>
                <option value="No">No</option>
              </CustomSelect>
              {mergedErrors.isStandardPaper && (
                <FormErrorMessage>{mergedErrors.isStandardPaper}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.minimumStockLevel}>
              <CustomFormLabel>Minimum Stock Level</CustomFormLabel>
              <CustomInput
                placeholder="Enter Minimum Stock Level"
                value={
                  paper.minimumStockLevel
                    ? Number(paper.minimumStockLevel).toLocaleString("en-IN")
                    : ""
                }
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  // Remove commas before updating state
                  const raw = e.target.value.replace(/,/g, "");
                  // Allow only digits
                  if (!/^\d*$/.test(raw)) return;
                  setPaper({
                    ...paper,
                    minimumStockLevel: raw,
                  });
                }}
                collection={"paper"}
                validationField={"minimumStockLevel"}
                validationValue={paper.minimumStockLevel}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.minimumStockLevel && (
                <FormErrorMessage>{mergedErrors.minimumStockLevel}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.productGroupName}>
              <CustomFormLabel>Product Group Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Product Group Name"
                value={paper.productGroupName}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setPaper({
                    ...paper,
                    productGroupName: e.target.value,
                  })
                }
                collection={"paper"}
                validationField={"productGroupName"}
                validationValue={paper.productGroupName}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.productGroupName && (
                <FormErrorMessage>{mergedErrors.productGroupName}</FormErrorMessage>
              )}
            </FormControl>
            <StatusSelect
              formData={paper}
              setFormData={setPaper}
              errors={mergedErrors}
              isReadOnly={isReadOnly}
            />
            {id && (
              <CreatedInfoFields
                createdAt={paper.createdAt}
                createdBy={paper.createdBy}
              />
            )}
          </SimpleGrid>
        </SectionLayout>
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Paper" : "Create Paper +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={handleCancel}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton
              designType={3}
              onClick={onClose}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>
    </>
  );
}
