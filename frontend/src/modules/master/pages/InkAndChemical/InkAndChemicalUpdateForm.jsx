import { inkAndChemicalService } from "../../../../api/services";
import { useEffect, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, Button, HStack } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomButton, CustomSelect, CreatedInfoFields } from "../../../../shared/components/forms";
import { STOCK_SECTIONS } from "../../../inventory/stockSections";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, custom, noEmoji } from "../../../../utils/validationRules";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import { HsnSelect, ItemGroupSelect, PurchaseUnitSelect, TaxesGrid, taxesBody, taxesFrom } from "../../components/ItemMasterFields";


/**
 * Ink & Chemical master form (create / update / view).
 * Also the quick-add popup of other screens (SOB, MR, Job Card) through InkAndChemicalFormModal: when `onSaved`
 * is given without an id the form always creates a new item, then calls onSaved(createdItem) instead of
 * navigating, and Cancel calls `onCancel`.
 */
export default function InkAndChemicalUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The units: Master › Units (owner 2026-11-22: the form offered Liter and Gram, which the server refuses); an older
  // record's spelling (Liter, Gram, ML) is shown as the unit it is another spelling of
  const { unitOptions, unitOf, fromServer } = useInventoryEnums();
  const withUnitsShown = (data) => (data ? {
    ...data,
    unitSymbol: data.unitSymbol ? unitOf(data.unitSymbol) : data.unitSymbol,
    stockUom: data.stockUom ? unitOf(data.stockUom) : data.stockUom,
  } : data);
  // The list's View popup also passes onSaved (to reload the list), together with the item's id: that is
  // viewing an item, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /sales-order-booking/edit/:id)
  const id = isQuickAdd ? null : stateId;


  const [inkAndChemical, setInkAndChemical] = useState(() => ({
    status: "1",
    stockSection: "floor",
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [initialInkAndChemical, setInitialInkAndChemical] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: inkAndChemicalService.getById,
    setFormData: (data) => {
      const shown = withUnitsShown(data);
      setInkAndChemical(cloneDeep(shown));
      setInitialInkAndChemical(cloneDeep(shown));
    },
    enabled: !!id,
  });

  // An item read before the units master's spellings arrived: its older spelling shown as its unit once they are in
  useEffect(() => {
    if (!fromServer || !initialInkAndChemical) return;
    const keepIfSame = (v) => { const n = withUnitsShown(v); return isEqual(n, v) ? v : n; };
    setInitialInkAndChemical(keepIfSame);
    setInkAndChemical(keepIfSame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromServer, unitOf, initialInkAndChemical]);

  const textRule = (max = 100) => [maxLength(max, `Maximum ${max} characters allowed.`), noEmoji("Emojis are not allowed.")];
  // A number of 0 or more, up to the given decimals (a blank box is fine)
  const numberRule = (label, decimals, maxInt = 9) => custom((value) => {
    const text = String(value ?? "").trim();
    if (!text) return null;
    if (!new RegExp(`^\\d{1,${maxInt}}(\\.\\d{1,${decimals}})?$`).test(text)) return `${label} must be a number of 0 or more${decimals ? `, up to ${decimals} decimals` : ""}.`;
    return null;
  });

  // Centralized validation using useFormValidation hook
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      // Only what the master needs and keeps: the rest is optional, so an ink moved from the old app can be saved
      materialName: [required("Material Name is required."), ...textRule(100)],
      materialQuality: textRule(100),
      hsnCode: [custom((value) => (!value || /^\d{4}(\d{2}(\d{2})?)?$/.test(String(value)) ? null : "HSN Code is 4, 6 or 8 digits."))],
      packing: textRule(100),
      unitSymbol: [required("Unit Symbol is required.")],
      density: [numberRule("Density", 4, 5)],
      // The item's code is the server's to give when none is typed (INK00001 …); a typed one: capital letters, digits, / _ or -
      itemCode: [custom((value) => {
        const text = String(value ?? "").trim();
        if (!text || id) return null;
        return /^[A-Z0-9][A-Z0-9/_-]{0,29}$/.test(text.toUpperCase()) ? null : "Item Code: capital letters, digits, / _ or - (up to 30 characters).";
      })],
      purchaseRate: [numberRule("Purchase Rate", 4, 9)],
      // reOrderQuantity and minimumStockLevel: the item's reorder level (the one place for its minimum), optional
      reOrderQuantity: [numberRule("Reorder Quantity", 0, 9)],
      minimumStockLevel: [numberRule("Minimum Stock Level", 3, 9)],
      // The purchase units: each a unit of the list (not the stock unit, not twice) with a factor above 0
      purchaseUoms: [custom((rows) => {
        const stock = String(inkAndChemical.stockUom || inkAndChemical.unitSymbol || "Kg").toLowerCase();
        const seen = new Set();
        for (const row of rows || []) {
          const unit = String(row?.uom || "").trim().toLowerCase();
          if (!unit) return "Choose the unit of each purchase unit row, or remove the row.";
          if (unit === stock) return `${row.uom} is the stock unit: it needs no conversion.`;
          if (seen.has(unit)) return "A purchase unit is listed twice.";
          seen.add(unit);
          if (!(Number(row?.conversionFactor) > 0)) return `1 ${row.uom} must be more than 0 ${inkAndChemical.stockUom || inkAndChemical.unitSymbol || "Kg"}: give its factor.`;
        }
        return null;
      })],
    },
    data: inkAndChemical,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(inkAndChemical, initialInkAndChemical) : true;

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (field) => {
    clearError(field);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));
  };
  const setField = (field, value) => {
    setInkAndChemical((prev) => ({ ...prev, [field]: value }));
    clearField(field);
  };

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: inkAndChemicalService.create,
    // Other forms' cached InkAndChemical dropdowns are refreshed after a save
    invalidates: "/ink-and-chemical",
    updateFn: inkAndChemicalService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const trim = (v) => (typeof v === "string" ? v.trim() : v);
      const payload = {
        ...data,
        materialName: trim(data.materialName),
        materialQuality: trim(data.materialQuality),
        packing: trim(data.packing),
        status: Number(data.status),
        // Its taxes rows (ERPNext Item.taxes: an Item Tax Template from a date)
        taxes: taxesBody(taxesFrom(data.taxes)),
      };
      // No code typed: the server gives the next one (a code cannot change once given)
      if (!trim(data.itemCode)) delete payload.itemCode;
      return payload;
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
        [/Item code/i, "itemCode"],
        [/HSN code/i, "hsnCode"],
        [/Item group/i, "itemGroup"],
        [/bought in/i, "purchaseUom"],
        [/Unknown unit/i, "unitSymbol"],
        [/stock unit stays/i, "unitSymbol"],
        [/rate.s unit/i, "purchaseRateUom"],
        [/purchase unit|needs no conversion|listed twice|must be more than/i, "purchaseUoms"],
        [/Rate must/i, "purchaseRate"],
        [/Minimum stock level/i, "minimumStockLevel"],
        [/needs a name|name is at most/i, "materialName"],
      ].find(([re]) => re.test(text));
      if (own) {
        setErrors((prev) => ({ ...prev, [own[1]]: text }));
        return;
      }
      showError("Error", text);
    },
  });

  const handleSubmit = () => submit(inkAndChemical);



  return (
    <>
      {!isQuickAdd && (
        <Helmet>
          <title>
            {isReadOnly ? "View" : id ? "Update" : "Create"} Ink And Chemical | Parthoffset
          </title>
        </Helmet>
      )}
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.materialName}>
              <CustomFormLabel>Material Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Material Name"
                value={inkAndChemical.materialName}
                isReadOnly={isReadOnly}
                maxLength={100}
                onChange={(e) => setField("materialName", e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.materialName && (
                <FormErrorMessage>{mergedErrors.materialName}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isInvalid={mergedErrors.materialQuality}>
              <CustomFormLabel>Material Quality</CustomFormLabel>
              <CustomInput
                placeholder="Enter Material Quality"
                value={inkAndChemical.materialQuality || ""}
                isReadOnly={isReadOnly}
                maxLength={100}
                onChange={(e) => setField("materialQuality", e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.materialQuality && (
                <FormErrorMessage>{mergedErrors.materialQuality}</FormErrorMessage>
              )}
            </FormControl>
            {/* Master › GST HSN Code, Item Group and the item's taxes (report 2026-12-01) */}
            <HsnSelect value={inkAndChemical.hsnCode} isReadOnly={isReadOnly} error={mergedErrors.hsnCode} onChange={(v) => setField("hsnCode", v)} />
            <ItemGroupSelect
              itemType="ink"
              value={inkAndChemical.itemGroup}
              isReadOnly={isReadOnly}
              error={mergedErrors.itemGroup}
              onChange={(v, group) => {
                setField("itemGroup", v);
                if (!id && !inkAndChemical.hsnCode && group?.hsnCode) setInkAndChemical((prev) => ({ ...prev, hsnCode: group.hsnCode }));
              }}
            />
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }}>
              <TaxesGrid value={taxesFrom(inkAndChemical.taxes)} isReadOnly={isReadOnly} onChange={(rows) => setField("taxes", rows)} />
            </FormControl>
            {/* Units (#36): stock is kept in one unit; purchase units carry their factor to it */}
            <FormControl>
              <CustomFormLabel>Stock Unit</CustomFormLabel>
              <CustomSelect
                placeholder="Same as unit symbol (e.g. Kg)"
                aria-label="Stock Unit"
                value={inkAndChemical.stockUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => { setField("stockUom", e.target.value); clearField("purchaseUoms"); }}
              >
                {unitOptions("ink", inkAndChemical.stockUom).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }} isInvalid={mergedErrors.purchaseUoms}>
              <CustomFormLabel>Purchase Units (1 unit = factor × stock unit)</CustomFormLabel>
              {(inkAndChemical.purchaseUoms || []).map((row, idx) => (
                <HStack key={idx} spacing={2} mb={1}>
                  <CustomSelect
                    placeholder="Unit, e.g. Pkt"
                    aria-label="Purchase unit"
                    value={row.uom || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("purchaseUoms", inkAndChemical.purchaseUoms.map((r, k) => (k === idx ? { ...r, uom: e.target.value } : r)))}
                    w="140px"
                  >
                    {unitOptions("other", row.uom).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                  </CustomSelect>
                  <CustomInput
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Factor, e.g. 20"
                    value={row.conversionFactor ?? ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("purchaseUoms", inkAndChemical.purchaseUoms.map((r, k) => (k === idx ? { ...r, conversionFactor: e.target.value === "" ? "" : Number(e.target.value) } : r)))}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  {!isReadOnly && (
                    <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setField("purchaseUoms", inkAndChemical.purchaseUoms.filter((_, k) => k !== idx))}>Remove</Button>
                  )}
                </HStack>
              ))}
              {!isReadOnly && (
                <Button size="xs" variant="outline" onClick={() => setField("purchaseUoms", [...(inkAndChemical.purchaseUoms || []), { uom: "", conversionFactor: "" }])}>Add purchase unit</Button>
              )}
              {mergedErrors.purchaseUoms && <FormErrorMessage>{mergedErrors.purchaseUoms}</FormErrorMessage>}
            </FormControl>
            <FormControl isInvalid={mergedErrors.packing}>
              <CustomFormLabel>Packing</CustomFormLabel>
              <CustomInput
                placeholder="What one pack holds, e.g. 20"
                value={inkAndChemical.packing}
                isReadOnly={isReadOnly}
                maxLength={100}
                onChange={(e) => setField("packing", e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.packing && (
                <FormErrorMessage>{mergedErrors.packing}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.unitSymbol}>
              <CustomFormLabel>Unit Symbol</CustomFormLabel>
              <CustomSelect
                placeholder="Select Unit Symbol"
                value={inkAndChemical.unitSymbol || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("unitSymbol", e.target.value)}
              >
                {/* The units an ink & chemical is kept in: the server's (owner 2026-11-22: never typed here) */}
                {unitOptions("ink", inkAndChemical.unitSymbol).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </CustomSelect>
              {mergedErrors.unitSymbol && (
                <FormErrorMessage>{mergedErrors.unitSymbol}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Inventory</CustomFormLabel>
              <CustomSelect
                value={inkAndChemical.stockSection || "floor"}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("stockSection", e.target.value)}
              >
                {STOCK_SECTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl isInvalid={mergedErrors.density}>
              <CustomFormLabel>Density</CustomFormLabel>
              <CustomInput
                placeholder="Enter Density"
                value={inkAndChemical.density}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "").slice(0, 10);
                  // A second dot is not a number: the keystroke is ignored
                  if (val.split(".").length <= 2) setField("density", val);
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.density && (
                <FormErrorMessage>{mergedErrors.density}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.itemCode}>
              <CustomFormLabel>Item Code</CustomFormLabel>
              <CustomInput
                placeholder={id ? "" : "Left blank: the next code"}
                value={inkAndChemical.itemCode}
                isReadOnly={isReadOnly || !!id}
                maxLength={30}
                onChange={(e) => setField("itemCode", e.target.value.toUpperCase())}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.itemCode && (
                <FormErrorMessage>{mergedErrors.itemCode}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.purchaseRate}>
              <CustomFormLabel>Purchase Rate</CustomFormLabel>
              <CustomInput
                placeholder="Enter Purchase Rate"
                value={inkAndChemical.purchaseRate}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "").slice(0, 14);
                  if (val.split(".").length <= 2) setField("purchaseRate", val);
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.purchaseRate && (
                <FormErrorMessage>{mergedErrors.purchaseRate}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              {/* The unit the purchase rate is for (the stock unit or a purchase unit above). A PO made from an MR
                  uses this unit (locked) and this rate; empty = the stock unit */}
              <CustomFormLabel>Purchase Rate per</CustomFormLabel>
              <CustomSelect
                placeholder="Stock unit"
                value={inkAndChemical.purchaseRateUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("purchaseRateUom", e.target.value)}
              >
                {[...new Set([inkAndChemical.stockUom || inkAndChemical.unitSymbol || "", ...(inkAndChemical.purchaseUoms || []).map((r) => r.uom).filter(Boolean)])]
                  .map((u) => <option key={u} value={u}>{u}</option>)}
              </CustomSelect>
            </FormControl>
            {/* The unit it is bought in (report 2026-12-01): RFQ, PO and MR lines start in it */}
            <PurchaseUnitSelect
              stockUom={inkAndChemical.stockUom || inkAndChemical.unitSymbol || ""}
              purchaseUnits={(inkAndChemical.purchaseUoms || []).map((r) => r.uom).filter(Boolean)}
              value={inkAndChemical.purchaseUom}
              isReadOnly={isReadOnly}
              error={mergedErrors.purchaseUom}
              onChange={(v) => setField("purchaseUom", v)}
            />
            {/* ERPNext's Over Delivery/Receipt Allowance (%) of the item (report 2026-12-01 item 20): empty takes the plant's */}
            <FormControl>
              <CustomFormLabel>Over Delivery/Receipt Allowance (%)</CustomFormLabel>
              <CustomInput
                type="number"
                min="0"
                placeholder="Plant's setting"
                value={inkAndChemical.overDeliveryReceiptAllowance ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("overDeliveryReceiptAllowance", e.target.value === "" ? null : e.target.value)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl isInvalid={mergedErrors.reOrderQuantity}>
              <CustomFormLabel>Reorder Quantity</CustomFormLabel>
              <CustomInput
                placeholder="Enter Reorder Quantity"
                value={inkAndChemical.reOrderQuantity || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setField("reOrderQuantity", e.target.value.replace(/[^0-9]/g, "").slice(0, 9))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.reOrderQuantity && (
                <FormErrorMessage>{mergedErrors.reOrderQuantity}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.minimumStockLevel}>
              <CustomFormLabel>Minimum Stock Level</CustomFormLabel>
              <CustomInput
                placeholder="Enter Minimum Stock Level"
                value={inkAndChemical.minimumStockLevel}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "").slice(0, 13);
                  if (val.split(".").length <= 2) setField("minimumStockLevel", val);
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.minimumStockLevel && (
                <FormErrorMessage>{mergedErrors.minimumStockLevel}</FormErrorMessage>
              )}
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={inkAndChemical.createdAt}
                createdBy={inkAndChemical.createdBy}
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
                {id ? "Update Ink And Chemical" : "Create Ink And Chemical +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => (isQuickAdd ? onCancel?.() : navigate(-1))}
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
