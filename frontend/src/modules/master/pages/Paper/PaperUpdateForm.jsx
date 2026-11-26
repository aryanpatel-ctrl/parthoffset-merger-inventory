import { paperService } from "../../../../api/services";
import apiClient from "../../../../api/client";
import { spellingClash } from "./paperSpelling";
import { useMasterData } from "../../../../Admin/context/MasterDataContext";
import { useEffect, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, FormHelperText, SimpleGrid, HStack, Button } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomSelect, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, custom, noEmoji } from "../../../../utils/validationRules";

// The units the server keeps stock and purchases in (the stock unit and a purchase unit are one of these)
const UNITS = ["Sheets", "Ream", "Kg", "g", "Ltr", "ml", "Nos", "Pcs", "Box", "Pkt", "Roll", "Mtr", "Sqm", "Set"];
const unitOptions = (current) => (current && !UNITS.some((u) => u.toLowerCase() === String(current).toLowerCase()) ? [...UNITS, current] : UNITS);
// The server's largest sheet side: 200 inches
const MAX_SIDE_INCH = 200;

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
  // The same quality spelt another way splits one paper in reports and planning: said, never refused
  const [sameAs, setSameAs] = useState(null);
  // Its Paper Type (owner 2026-11-22): the order's paper type, from Master › Paper Type; the quality is its brand or grade
  const paperTypes = (useMasterData().get("paperTypes") || []).filter((t) => t?.name);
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

  // A size side (typed in the paper's unit; may also show "23.00 (584.20 mm)"): a number above 0, at most 200 inches
  const sizeRule = (label) => custom((value) => {
    const text = String(value ?? "").split("(")[0].trim();
    if (!text) return `${label} is required.`;
    if (!/^\d+(\.\d+)?$/.test(text)) return `${label} must be a number.`;
    const n = Number(text);
    if (n <= 0) return `${label} must be more than 0.`;
    const cm = sizeUnitOf(paper) === "cm";
    const inches = cm ? n / 2.54 : n;
    if (inches > MAX_SIDE_INCH) return `${label} can be at most ${cm ? `${(MAX_SIDE_INCH * 2.54).toFixed(0)} cm` : `${MAX_SIDE_INCH} inches`}.`;
    return null;
  });
  const textRule = (max = 100) => [maxLength(max, `Maximum ${max} characters allowed.`), noEmoji("Emojis are not allowed.")];
  // Re-order level and minimum stock: a number of 0 or more
  const levelRule = (label) => custom((value) => {
    const text = String(value ?? "").trim();
    if (!text) return null;
    return /^\d{1,9}$/.test(text) ? null : `${label} must be a whole number of 0 or more.`;
  });

  // Centralized validation using useFormValidation hook
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      // Only what the master needs and keeps: the rest is optional, so a paper moved from the old app can be saved
      // A new paper says its type; one moved from the old app without it still saves (it is asked for, below)
      ...(id ? {} : { paperType: [required("Paper Type is required.")] }),
      quality: [required("Quality is required."), ...textRule(100)],
      gsm: [
        required("GSM is required."),
        custom((value) => {
          const text = String(value ?? "").trim();
          if (!text) return null;
          return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 2000 ? null : "GSM must be a whole number from 1 to 2000.";
        }),
      ],
      hsnCode: [custom((value) => (!value || /^\d{4}(\d{2}(\d{2})?)?$/.test(String(value)) ? null : "HSN Code is 4, 6 or 8 digits."))],
      mill: textRule(100),
      finish: textRule(100),
      sizeWidth: [sizeRule("Size Width")],
      sizeLength: [sizeRule("Size Length")],
      caliper: textRule(100),
      packing: textRule(100),
      unitPerPacking: [maxLength(7, "Maximum 7 digits allowed.")],
      purchaseRate: [custom((value) => {
        const text = String(value ?? "").trim();
        if (!text) return null;
        if (!/^\d+(\.\d+)?$/.test(text)) return "Purchase Rate must be a number of 0 or more.";
        return Number(text) >= 1e10 ? "Purchase Rate is too large." : null;
      })],
      // The item's reorder level (the one place for its minimum): optional, as a reorder point is
      reOrderQty: [levelRule("Re Order Qty")],
      minimumStockLevel: [levelRule("Minimum Stock Level")],
      // The purchase units: each a unit of the list (not the stock unit, not twice) with a factor above 0
      purchaseUoms: [custom((rows) => {
        const stock = String(paper.stockUom || "Sheets").toLowerCase();
        const seen = new Set();
        for (const row of rows || []) {
          const unit = String(row?.uom || "").trim().toLowerCase();
          if (!unit) return "Choose the unit of each purchase unit row, or remove the row.";
          if (unit === stock) return `${row.uom} is the stock unit: it needs no conversion.`;
          if (seen.has(unit)) return "A purchase unit is listed twice.";
          seen.add(unit);
          const factor = Number(row?.conversionFactor);
          if (!(factor > 0)) return `1 ${row.uom} must be more than 0 ${paper.stockUom || "Sheets"}: give its factor.`;
        }
        return null;
      })],
      // Priced per Kg: Kg is one of the paper's own units when it has purchase units (the server refuses a rate unit it does not hold)
      purchaseRateUom: [custom((value) => {
        const names = (paper.purchaseUoms || []).map((r) => String(r.uom || "").toLowerCase()).filter(Boolean);
        return value === "Kg" && names.length && !names.includes("kg") && String(paper.stockUom || "Sheets").toLowerCase() !== "kg"
          ? "Add Kg to the purchase units (with its factor) to price per Kg." : null;
      })],
    },
    data: paper,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(paper, initialPaper) : true;

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (field) => {
    clearError(field);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));
  };
  const setField = (field, value) => {
    setPaper((prev) => ({ ...prev, [field]: value }));
    clearField(field);
  };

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
    transformData: (data) => {
      const trim = (v) => (typeof v === "string" ? v.trim() : v);
      // The older free-text "rate type" is not kept by the server: not sent
      const { purchaseRateType: _rateType, ...rest } = data; // eslint-disable-line no-unused-vars
      return {
        ...rest,
        quality: trim(data.quality),
        mill: trim(data.mill),
        finish: trim(data.finish),
        caliper: trim(data.caliper),
        packing: trim(data.packing),
        status: data.status !== undefined && data.status !== "" ? Number(data.status) : 1,
        gsm: data.gsm ? Number(data.gsm) : null,
        sizeUnit: sizeUnitOf(data),
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      if (isQuickAdd) {
        onSaved(res?.data?.data || res?.data);
        return;
      }
      navigate(-1);
    },
    onError: (msg) => {
      // A refusal that belongs to one box is shown under it, not as a toast
      const text = String(msg || "");
      const own = [
        [/HSN code/i, "hsnCode"],
        [/gsm/i, "gsm"],
        [/widthIn|width/i, "sizeWidth"],
        [/lengthIn|length/i, "sizeLength"],
        [/stock unit stays/i, "stockUom"],
        [/rate.s unit/i, "purchaseRateUom"],
        [/Unknown unit|purchase unit|needs no conversion|listed twice|must be more than/i, "purchaseUoms"],
        [/Rate must/i, "purchaseRate"],
        [/Minimum stock level/i, "minimumStockLevel"],
        [/quality/i, "quality"],
      ].find(([re]) => re.test(text));
      if (own) {
        setErrors((prev) => ({ ...prev, [own[1]]: text }));
        return;
      }
      showError("Error", text);
    },
  });

  const handleSubmit = () => submit({ ...paper, paperType: (paper.paperType && (paper.paperType._id || paper.paperType)) || null });

  // Units the purchase rate may be for: the stock unit, the purchase units listed above, and Kg (by weight)
  const purchaseUnitNames = (paper.purchaseUoms || []).map((r) => r.uom).filter(Boolean);
  const rateUnitOptions = [...new Set([paper.stockUom || "Sheets", ...purchaseUnitNames, "Kg"])];
  useEffect(() => {
    const typed = paper.quality?.trim();
    if (!typed) { setSameAs(null); return undefined; }
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.get(`/paper?search=${encodeURIComponent(typed.split(/\s+/)[0])}&limit=100`);
        const rows = res.data?.data || res.data || [];
        setSameAs(spellingClash(typed, rows.map((r) => r.quality)));
      } catch {
        setSameAs(null);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [paper.quality]);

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
            <FormControl isRequired={!id} isInvalid={mergedErrors.paperType} data-testid="paper-type">
              <CustomFormLabel>Paper Type</CustomFormLabel>
              <CustomSelect
                placeholder="Select Paper Type"
                aria-label="Paper Type"
                value={(paper.paperType && (paper.paperType._id || paper.paperType)) || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setPaper((prev) => ({ ...prev, paperType: e.target.value }))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {paperTypes
                  .filter((t) => Number(t.status ?? 1) === 1 || String(t._id) === String(paper.paperType?._id || paper.paperType))
                  .map((t) => <option key={t._id} value={t._id}>{t.name}{t.uncoated ? " (uncoated)" : ""}</option>)}
              </CustomSelect>
              {mergedErrors.paperType && <FormErrorMessage>{mergedErrors.paperType}</FormErrorMessage>}
              {id && !paper.paperType && !isReadOnly && (
                <FormHelperText color="orange.600" fontSize="xs">Choose its Paper Type: the Job Sheet checks it against the order's</FormHelperText>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.quality}>
              <CustomFormLabel>Quality</CustomFormLabel>
              <CustomInput
                placeholder="Enter Quality"
                value={paper.quality}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("quality", e.target.value.slice(0, 100))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.quality && (
                <FormErrorMessage>{mergedErrors.quality}</FormErrorMessage>
              )}
              {sameAs && !isReadOnly && (
                <FormHelperText color="orange.600" fontSize="xs" data-testid="quality-spelling">
                  Saved already as {sameAs}. Use that spelling if it is the same paper.
                </FormHelperText>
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
                onChange={(e) => setField("gsm", e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.gsm && <FormErrorMessage>{mergedErrors.gsm}</FormErrorMessage>}
            </FormControl>
            <FormControl isInvalid={mergedErrors.hsnCode}>
              <CustomFormLabel>HSN Code</CustomFormLabel>
              <CustomInput
                placeholder="e.g. 48109200"
                value={paper.hsnCode || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("hsnCode", e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.hsnCode && <FormErrorMessage>{mergedErrors.hsnCode}</FormErrorMessage>}
            </FormControl>
            {/* Units (#36): stock is kept in one unit; purchase units carry their factor to it */}
            <FormControl isInvalid={mergedErrors.stockUom}>
              <CustomFormLabel>Stock Unit</CustomFormLabel>
              <CustomSelect
                placeholder="Sheets (default)"
                value={paper.stockUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => { setField("stockUom", e.target.value); clearField("purchaseUoms"); }}
              >
                {unitOptions(paper.stockUom).map((u) => <option key={u} value={u}>{u}</option>)}
              </CustomSelect>
              {mergedErrors.stockUom && <FormErrorMessage>{mergedErrors.stockUom}</FormErrorMessage>}
            </FormControl>
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }} isInvalid={mergedErrors.purchaseUoms}>
              <CustomFormLabel>Purchase Units (1 unit = factor × stock unit)</CustomFormLabel>
              {(paper.purchaseUoms || []).map((row, idx) => (
                <HStack key={idx} spacing={2} mb={1}>
                  <CustomSelect
                    placeholder="Unit, e.g. Ream"
                    value={row.uom || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("purchaseUoms", paper.purchaseUoms.map((r, k) => (k === idx ? { ...r, uom: e.target.value } : r)))}
                    w="140px"
                  >
                    {unitOptions(row.uom).map((u) => <option key={u} value={u}>{u}</option>)}
                  </CustomSelect>
                  <CustomInput
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Factor, e.g. 500"
                    value={row.conversionFactor ?? ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("purchaseUoms", paper.purchaseUoms.map((r, k) => (k === idx ? { ...r, conversionFactor: e.target.value === "" ? "" : Number(e.target.value) } : r)))}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  {!isReadOnly && (
                    <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setField("purchaseUoms", paper.purchaseUoms.filter((_, k) => k !== idx))}>Remove</Button>
                  )}
                </HStack>
              ))}
              {!isReadOnly && (
                <Button size="xs" variant="outline" onClick={() => setField("purchaseUoms", [...(paper.purchaseUoms || []), { uom: "", conversionFactor: "" }])}>Add purchase unit</Button>
              )}
              {mergedErrors.purchaseUoms && <FormErrorMessage>{mergedErrors.purchaseUoms}</FormErrorMessage>}
            </FormControl>
            <FormControl isInvalid={mergedErrors.mill}>
              <CustomFormLabel>Mill</CustomFormLabel>
              <CustomInput
                placeholder="Enter Mill"
                value={paper.mill}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("mill", e.target.value.slice(0, 100))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.mill && (
                <FormErrorMessage>{mergedErrors.mill}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.finish}>
              <CustomFormLabel>Finish</CustomFormLabel>
              <CustomInput
                placeholder="Enter Finish"
                value={paper.finish}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("finish", e.target.value.slice(0, 100))}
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
                  const val = rawVal.replace(/[^0-9.]/g, "").slice(0, 10);
                  // A second dot is not a number: the keystroke is ignored
                  if (val.split(".").length > 2) return;
                  setField("sizeWidth", val);
                }}
                onBlur={() => handleBlur("sizeWidth")}
                onFocus={() => handleFocus("sizeWidth")}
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
                  const val = rawVal.replace(/[^0-9.]/g, "").slice(0, 10);
                  // A second dot is not a number: the keystroke is ignored
                  if (val.split(".").length > 2) return;
                  setField("sizeLength", val);
                }}
                onBlur={() => handleBlur("sizeLength")}
                onFocus={() => handleFocus("sizeLength")}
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
                onChange={(e) => setField("caliper", e.target.value.slice(0, 100))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.caliper && (
                <FormErrorMessage>{mergedErrors.caliper}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.packing}>
              <CustomFormLabel>Packing</CustomFormLabel>
              <CustomInput
                placeholder="Enter Packing"
                value={paper.packing}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("packing", e.target.value.slice(0, 100))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.packing && (
                <FormErrorMessage>{mergedErrors.packing}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.unitPerPacking}>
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

                  setField("unitPerPacking", raw.slice(0, 7));
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.unitPerPacking && (
                <FormErrorMessage>{mergedErrors.unitPerPacking}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.purchaseRate}>
              <CustomFormLabel>Purchase Rate</CustomFormLabel>
              <CustomInput
                placeholder="Enter Purchase Rate"
                value={paper.purchaseRate}
                isReadOnly={isReadOnly}
                onChange={(e) => { const val = e.target.value.replace(/[^0-9.]/g, "").slice(0, 14); if (val.split(".").length <= 2) setField("purchaseRate", val); }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.purchaseRate && (
                <FormErrorMessage>{mergedErrors.purchaseRate}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.purchaseRateUom}>
              {/* The unit the purchase rate is for: one of this paper's own units. A PO made from an MR uses this
                  unit (locked) and this rate; quantities convert through the factors above */}
              <CustomFormLabel>Purchase Rate per</CustomFormLabel>
              <CustomSelect
                placeholder="Select unit"
                value={paper.purchaseRateUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("purchaseRateUom", e.target.value)}
              >
                {rateUnitOptions.map((u) => <option key={u} value={u}>{u}{u === "Kg" && !purchaseUnitNames.includes("Kg") ? " (by weight: GSM × size)" : ""}</option>)}
              </CustomSelect>
              {mergedErrors.purchaseRateUom && (
                <FormErrorMessage>{mergedErrors.purchaseRateUom}</FormErrorMessage>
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

                  setField("reOrderQty", raw.slice(0, 9));
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.reOrderQty && (
                <FormErrorMessage>{mergedErrors.reOrderQty}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.isStandardPaper}>
              <CustomFormLabel>Is Standard Paper</CustomFormLabel>
              <CustomSelect
                placeholder="Select"
                value={paper.isStandardPaper || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("isStandardPaper", e.target.value)}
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
                  setField("minimumStockLevel", raw.slice(0, 9));
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.minimumStockLevel && (
                <FormErrorMessage>{mergedErrors.minimumStockLevel}</FormErrorMessage>
              )}
            </FormControl>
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
