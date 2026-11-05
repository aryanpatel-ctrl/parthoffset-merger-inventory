import { inkAndChemicalService } from "../../../../api/services";
import { useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, Button, HStack } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomButton, CustomSelect, CreatedInfoFields } from "../../../../shared/components/forms";
import { STOCK_SECTIONS } from "../../../inventory/stockSections";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, custom } from "../../../../utils/validationRules";

export default function InkAndChemicalUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });


  const [inkAndChemical, setInkAndChemical] = useState({
    status: "1",
    stockSection: "floor",
  });
  const [initialInkAndChemical, setInitialInkAndChemical] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: inkAndChemicalService.getById,
    setFormData: (data) => {
      setInkAndChemical(cloneDeep(data));
      setInitialInkAndChemical(cloneDeep(data));
    },
    enabled: !!id,
  });

  // Custom validator for decimal numbers
  const decimalNumber = (maxDigits) => custom((value) => {
    if (!value) return null; // Optional field
    if (!/^\d+(\.\d+)?$/.test(value)) return "Only numbers allowed";
    if (String(value).length > maxDigits) return `Maximum ${maxDigits} digits allowed`;
    return null;
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      // Only what the master needs and keeps: the rest is optional, so an ink moved from the old app can be saved
      materialName: [required("Material Name is required.")],
      materialQuality: [maxLength(25)],
      unitSymbol: [required("Unit Symbol is required.")],
      density: [decimalNumber(9)],
      itemCode: [required("Item Code is required.")],
      // reOrderQuantity and minimumStockLevel: the item's reorder level (the one place for its minimum), optional
      status: [required("Status is required.")],
    },
    data: inkAndChemical,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(inkAndChemical, initialInkAndChemical) : true;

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
    transformData: (data) => ({
      ...data,
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(inkAndChemical);



  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Ink And Chemical | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.materialName}>
              <CustomFormLabel>Material Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Material Name"
                value={inkAndChemical.materialName}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 50) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      materialName: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"materialName"}
                validationValue={inkAndChemical.materialName}
                objectId={id}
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
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                  if (raw.length <= 25) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      materialQuality: raw,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"materialQuality"}
                validationValue={inkAndChemical.materialQuality}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.materialQuality && (
                <FormErrorMessage>{mergedErrors.materialQuality}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>HSN Code</CustomFormLabel>
              <CustomInput
                placeholder="e.g. 32151190"
                value={inkAndChemical.hsnCode || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9]/g, "");
                  if (raw.length <= 8) setInkAndChemical({ ...inkAndChemical, hsnCode: raw });
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            {/* Units (#36): stock is kept in one unit; purchase units carry their factor to it */}
            <FormControl>
              <CustomFormLabel>Stock Unit</CustomFormLabel>
              <CustomInput
                placeholder="Same as unit symbol (e.g. Kg)"
                value={inkAndChemical.stockUom || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setInkAndChemical({ ...inkAndChemical, stockUom: e.target.value })}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl gridColumn={{ base: "span 1", md: "span 2" }}>
              <CustomFormLabel>Purchase Units (1 unit = factor × stock unit)</CustomFormLabel>
              {(inkAndChemical.purchaseUoms || []).map((row, idx) => (
                <HStack key={idx} spacing={2} mb={1}>
                  <CustomInput
                    placeholder="Unit, e.g. Ream"
                    value={row.uom || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setInkAndChemical({ ...inkAndChemical, purchaseUoms: inkAndChemical.purchaseUoms.map((r, k) => (k === idx ? { ...r, uom: e.target.value } : r)) })}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  <CustomInput
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Factor, e.g. 500"
                    value={row.conversionFactor ?? ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setInkAndChemical({ ...inkAndChemical, purchaseUoms: inkAndChemical.purchaseUoms.map((r, k) => (k === idx ? { ...r, conversionFactor: e.target.value === "" ? "" : Number(e.target.value) } : r)) })}
                    style={{ height: "1.5rem", fontSize: "0.75rem", width: "140px" }}
                  />
                  {!isReadOnly && (
                    <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setInkAndChemical({ ...inkAndChemical, purchaseUoms: inkAndChemical.purchaseUoms.filter((_, k) => k !== idx) })}>Remove</Button>
                  )}
                </HStack>
              ))}
              {!isReadOnly && (
                <Button size="xs" variant="outline" onClick={() => setInkAndChemical({ ...inkAndChemical, purchaseUoms: [...(inkAndChemical.purchaseUoms || []), { uom: "", conversionFactor: "" }] })}>Add purchase unit</Button>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.packing}>
              <CustomFormLabel>Packing</CustomFormLabel>
              <CustomInput
                placeholder="Enter Packing"
                value={inkAndChemical.packing}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 50) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      packing: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"packing"}
                validationValue={inkAndChemical.packing}
                objectId={id}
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
                onChange={(e) =>
                  setInkAndChemical({
                    ...inkAndChemical,
                    unitSymbol: e.target.value,
                  })
                }
              >




                <option value="Kg">Kg</option>
                <option value="Liter">Liter</option>
                <option value="Nos">Nos</option>
                <option value="Gram">Gram</option>
                <option value="ML">ML</option>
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
                onChange={(e) => setInkAndChemical({ ...inkAndChemical, stockSection: e.target.value })}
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
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 9) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      density: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"density"}
                validationValue={inkAndChemical.density}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.density && (
                <FormErrorMessage>{mergedErrors.density}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.itemCode}>
              <CustomFormLabel>Item Code</CustomFormLabel>
              <CustomInput
                placeholder="Enter Item Code"
                value={inkAndChemical.itemCode}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setInkAndChemical({
                    ...inkAndChemical,
                    itemCode: e.target.value,
                  })
                }
                collection={"inkAndChemical"}
                validationField={"itemCode"}
                validationValue={inkAndChemical.itemCode}
                objectId={id}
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
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.replace(".", "").length <= 10) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      purchaseRate: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"purchaseRate"}
                validationValue={inkAndChemical.purchaseRate}
                objectId={id}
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
                onChange={(e) => setInkAndChemical({ ...inkAndChemical, purchaseRateUom: e.target.value })}
              >
                {[...new Set([inkAndChemical.stockUom || inkAndChemical.unitSymbol || "Kg", ...(inkAndChemical.purchaseUoms || []).map((r) => r.uom).filter(Boolean)])]
                  .map((u) => <option key={u} value={u}>{u}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl isInvalid={mergedErrors.reOrderQuantity}>
              <CustomFormLabel>Reorder Quantity</CustomFormLabel>
              <CustomInput
                placeholder="Enter Reorder Quantity"
                value={inkAndChemical.reOrderQuantity || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, "");
                  if (val.length <= 7) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      reOrderQuantity: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"reOrderQuantity"}
                validationValue={inkAndChemical.reOrderQuantity}
                objectId={id}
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
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.replace(".", "").length <= 7) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      minimumStockLevel: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"minimumStockLevel"}
                validationValue={inkAndChemical.minimumStockLevel}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.minimumStockLevel && (
                <FormErrorMessage>{mergedErrors.minimumStockLevel}</FormErrorMessage>
              )}
            </FormControl>
            <StatusSelect
              formData={inkAndChemical}
              setFormData={setInkAndChemical}
              errors={mergedErrors}
              isReadOnly={isReadOnly}
            />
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
                onClick={() => navigate(-1)}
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
