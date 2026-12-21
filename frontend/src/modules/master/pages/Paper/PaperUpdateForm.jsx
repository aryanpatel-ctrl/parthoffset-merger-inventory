import { paperService } from "../../../../api/services";
import { useMasterData } from "../../../../Admin/context/MasterDataContext";
import { useEffect, useState } from "react";
import apiClient from "../../../../api/client";
import useAttributeValues from "../ItemTemplates/useAttributeValues";
import { HsnSelect, ItemGroupSelect, PurchaseUnitSelect, TaxesGrid, taxesBody, taxesFrom } from "../../components/ItemMasterFields";
import PaperVariants from "./PaperVariants";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { Box, Flex, FormControl, FormErrorMessage, FormHelperText, GridItem, SimpleGrid, HStack, Button, Text } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomSelect, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, custom, noEmoji } from "../../../../utils/validationRules";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import { useFormDefaults } from "../../../../hooks/useFormDefaults";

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
/** A heading across the form's grid: the fields under it belong together (owner 2026-12-02: the paper page was one long list) */
const FormSection = ({ title, hint }) => (
  <GridItem colSpan={{ base: 1, md: 4 }} pt={1}>
    <Flex align="baseline" gap={2} borderBottom="1px solid" borderColor="gray.200" pb={1}>
      <Text fontSize="sm" fontWeight="600" color="gray.800">{title}</Text>
      {hint && <Text fontSize="xs" color="gray.500">{hint}</Text>}
    </Flex>
  </GridItem>
);

export default function PaperUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The list's View popup also passes onSaved (to reload the list), together with the paper's id: that is
  // viewing a paper, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  // The units the server keeps stock and purchases in (its list, as Ink & Chemical reads it)
  const { unitOptions } = useInventoryEnums();
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /material-requisition/edit/:id)
  const id = isQuickAdd ? null : stateId;
  // Paper Type is asked on a new paper always, and on an edited one too where the factory says (setting, on unless off)
  const formDefaults = useFormDefaults();
  const needsType = !id || formDefaults?.paperNeedsType !== false;
  // Its Paper Type (owner 2026-11-22): the order's paper type, from Master › Paper Type; the quality is its brand or grade
  const paperTypes = (useMasterData().get("paperTypes") || []).filter((t) => t?.name);
  const [paper, setPaper] = useState(() => ({
    status: "1",
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [initialPaper, setInitialPaper] = useState(null);
  // Its template (ERPNext: a paper is a variant of its family's template): the active templates for the box, and the
  // chosen one's quality, GSM and mill, which the paper takes (none chosen: a new family, from Master › Item Attribute)
  const qualityValues = useAttributeValues("quality");
  const millValues = useAttributeValues("mill");
  const [templates, setTemplates] = useState([]);
  const [chosen, setChosen] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get("/inventory/item-templates?page=1&limit=500").then((res) => { if (live) setTemplates(res?.data?.data || []); }).catch(() => { if (live) setTemplates([]); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    let live = true;
    if (!paper.template) { setChosen(null); return undefined; }
    apiClient.get(`/inventory/item-templates/${paper.template}`).then((res) => { if (live) setChosen(res?.data || null); }).catch(() => { if (live) setChosen(null); });
    return () => { live = false; };
  }, [paper.template]);
  // A template chosen here (not the one the paper has): the paper shows its quality, GSM and mill
  const chooseTemplate = async (templateId) => {
    setPaper((prev) => ({ ...prev, template: templateId }));
    if (!templateId) return;
    try {
      const t = (await apiClient.get(`/inventory/item-templates/${templateId}`))?.data;
      const words = t?.attributes || {};
      const valueOf = (field) => (t?.attributeRows || []).find((r) => r.paperField === field)?.valueId || null;
      setPaper((prev) => ({ ...prev, quality: words.quality ?? "", gsm: words.gsm ?? "", mill: words.mill ?? "", paperQuality: valueOf("quality"), paperMill: valueOf("mill") }));
      ["paperQuality", "gsm", "paperMill"].forEach((f) => clearField(f));
    } catch (err) {
      showError("Template not read", err.response?.data?.message || err.message || "Could not read the template");
    }
  };
  const fromTemplate = !!paper.template;
  const listedTemplates = paper.template && !templates.some((t) => t._id === paper.template) && chosen ? [{ _id: chosen._id, name: chosen.name }, ...templates] : templates;

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: paperService.getById,
    setFormData: (data) => {
      // Its template (ERPNext variant_of): the family it is a size of
      const shown = { ...asShown(data), template: data.variantOf || "" };
      setPaper(cloneDeep(shown));
      setInitialPaper(cloneDeep(shown));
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
      // A new paper says its type; an edited one too unless the factory turned it off (it says whether the paper is coated)
      ...(needsType ? { paperType: [required("Paper Type is required.")] } : {}),
      // Chosen from Master › Paper Quality (report 2026-12-01); a paper read before it was linked still has its words
      paperQuality: [custom((value) => (value || String(paper.quality ?? "").trim() ? null : "Quality is required."))],
      gsm: [
        required("GSM is required."),
        custom((value) => {
          const text = String(value ?? "").trim();
          if (!text) return null;
          return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 2000 ? null : "GSM must be a whole number from 1 to 2000.";
        }),
      ],
      hsnCode: [custom((value) => (!value || /^\d{4}(\d{2}(\d{2})?)?$/.test(String(value)) ? null : "HSN Code is 4, 6 or 8 digits."))],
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
        // Its template (sent only when one is chosen: none, the template of its quality, GSM and mill)
        template: data.template || undefined,
        quality: trim(data.quality),
        mill: trim(data.mill),
        finish: trim(data.finish),
        caliper: trim(data.caliper),
        packing: trim(data.packing),
        status: data.status !== undefined && data.status !== "" ? Number(data.status) : 1,
        gsm: data.gsm ? Number(data.gsm) : null,
        sizeUnit: sizeUnitOf(data),
        // Its taxes rows (ERPNext Item.taxes: an Item Tax Template from a date)
        taxes: taxesBody(taxesFrom(data.taxes)),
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
        [/Paper quality/i, "paperQuality"],
        [/Paper mill/i, "paperMill"],
        [/Item group/i, "itemGroup"],
        [/bought in/i, "purchaseUom"],
        [/gsm/i, "gsm"],
        [/widthIn|width/i, "sizeWidth"],
        [/lengthIn|length/i, "sizeLength"],
        [/stock unit stays/i, "stockUom"],
        [/rate.s unit/i, "purchaseRateUom"],
        [/Unknown unit|purchase unit|needs no conversion|listed twice|must be more than/i, "purchaseUoms"],
        [/Rate must/i, "purchaseRate"],
        [/Minimum stock level/i, "minimumStockLevel"],
        [/quality/i, "paperQuality"],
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
          {/* The form, then its other sizes under it (owner 2026-12-02: side by side, the long size list pushed the form down) */}
          <Box w="100%">
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormSection title="Paper" hint="What the paper is: its type, quality, GSM and mill" />
            <FormControl isRequired={needsType} isInvalid={mergedErrors.paperType} data-testid="paper-type">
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
            {/* ERPNext's variants (report 2026-12-01): the paper is a size of its template (quality × GSM × mill) */}
            <FormControl data-testid="paper-template">
              <CustomFormLabel>Template</CustomFormLabel>
              <CustomSelect
                aria-label="Template"
                value={paper.template || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => chooseTemplate(e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value="">New template (choose quality, GSM, mill)</option>
                {listedTemplates.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
              </CustomSelect>
              <FormHelperText fontSize="xs">{fromTemplate ? "Its quality, GSM and mill are the template's" : "The template of this quality, GSM and mill is found or made"}</FormHelperText>
            </FormControl>
            {/* Master › Item Attribute › Paper Quality (one spelling each) */}
            <FormControl isRequired isInvalid={mergedErrors.paperQuality} data-testid="paper-quality">
              <CustomFormLabel>Paper Quality</CustomFormLabel>
              <CustomSelect
                placeholder="Select Paper Quality"
                aria-label="Paper Quality"
                value={paper.paperQuality || ""}
                isReadOnly={isReadOnly || fromTemplate}
                onChange={(e) => {
                  const v = qualityValues.find((o) => o._id === e.target.value);
                  setPaper((prev) => ({ ...prev, paperQuality: e.target.value || null, quality: v?.attributeValue ?? "" }));
                  clearField("paperQuality");
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {paper.paperQuality && !qualityValues.some((o) => o._id === paper.paperQuality) && <option value={paper.paperQuality}>{paper.quality}</option>}
                {qualityValues.map((o) => <option key={o._id} value={o._id}>{o.attributeValue}</option>)}
              </CustomSelect>
              {mergedErrors.paperQuality && <FormErrorMessage>{mergedErrors.paperQuality}</FormErrorMessage>}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.gsm}>
              <CustomFormLabel>GSM</CustomFormLabel>
              <CustomInput
                placeholder="Enter GSM"
                type="number"
                value={paper.gsm}
                isReadOnly={isReadOnly || fromTemplate}
                onKeyDown={(e) => {
                  if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => setField("gsm", e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.gsm && <FormErrorMessage>{mergedErrors.gsm}</FormErrorMessage>}
            </FormControl>
            {/* Master › Item Attribute › Paper Mill; no mill is a choice */}
            <FormControl isInvalid={mergedErrors.paperMill} data-testid="paper-mill">
              <CustomFormLabel>Paper Mill</CustomFormLabel>
              <CustomSelect
                aria-label="Paper Mill"
                value={paper.paperMill || ""}
                isReadOnly={isReadOnly || fromTemplate}
                onChange={(e) => {
                  const v = millValues.find((o) => o._id === e.target.value);
                  setPaper((prev) => ({ ...prev, paperMill: e.target.value || null, mill: v?.attributeValue ?? "" }));
                  clearField("paperMill");
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value="">No mill</option>
                {paper.paperMill && !millValues.some((o) => o._id === paper.paperMill) && <option value={paper.paperMill}>{paper.mill}</option>}
                {millValues.map((o) => <option key={o._id} value={o._id}>{o.attributeValue}</option>)}
              </CustomSelect>
              {mergedErrors.paperMill && <FormErrorMessage>{mergedErrors.paperMill}</FormErrorMessage>}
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
            <FormSection title="Size and packing" hint="One sheet's size, its thickness and how it is packed" />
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
            <FormSection title="Stock and buying" hint="The unit it is kept in, the units it is bought in, its rate and stock levels" />
            {/* Units (#36): stock is kept in one unit; purchase units carry their factor to it */}
            <FormControl isInvalid={mergedErrors.stockUom}>
              <CustomFormLabel>Stock Unit</CustomFormLabel>
              <CustomSelect
                placeholder="Sheets (default)"
                value={paper.stockUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => { setField("stockUom", e.target.value); clearField("purchaseUoms"); }}
              >
                {unitOptions("paper", paper.stockUom).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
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
                    {unitOptions("other", row.uom).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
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
            {/* The unit it is bought in (report 2026-12-01): RFQ, PO and MR lines start in it */}
            <PurchaseUnitSelect
              stockUom={paper.stockUom || "Sheets"}
              purchaseUnits={purchaseUnitNames}
              value={paper.purchaseUom}
              isReadOnly={isReadOnly}
              error={mergedErrors.purchaseUom}
              onChange={(v) => setField("purchaseUom", v)}
            />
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
            {/* ERPNext's Over Delivery/Receipt Allowance (%) of the item (report 2026-12-01 item 20): empty takes the plant's */}
            <FormControl>
              <CustomFormLabel>Over Delivery/Receipt Allowance (%)</CustomFormLabel>
              <CustomInput
                type="number"
                min="0"
                placeholder="Plant's setting"
                value={paper.overDeliveryReceiptAllowance ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("overDeliveryReceiptAllowance", e.target.value === "" ? null : e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormSection title="Tax" hint="The GST a purchase line of it takes" />
            {/* Master › HSN Codes (report 2026-12-01): a purchase line's GST starts from the code's rate */}
            <HsnSelect value={paper.hsnCode} isReadOnly={isReadOnly} error={mergedErrors.hsnCode} onChange={(v) => setField("hsnCode", v)} />
            <ItemGroupSelect
              itemType="paper"
              value={paper.itemGroup}
              isReadOnly={isReadOnly}
              error={mergedErrors.itemGroup}
              onChange={(v, group) => {
                setField("itemGroup", v);
                // A new paper with no HSN yet takes its group's
                if (!id && !paper.hsnCode && group?.hsnCode) setPaper((prev) => ({ ...prev, hsnCode: group.hsnCode }));
              }}
            />
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }}>
              <TaxesGrid value={taxesFrom(paper.taxes)} isReadOnly={isReadOnly} onChange={(rows) => setField("taxes", rows)} />
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={paper.createdAt}
                createdBy={paper.createdBy}
              />
            )}
          </SimpleGrid>
          {/* Every size of its quality, GSM and mill (report 2026-12-01: paper families) */}
          {id && <PaperVariants paperId={id} />}
          </Box>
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
