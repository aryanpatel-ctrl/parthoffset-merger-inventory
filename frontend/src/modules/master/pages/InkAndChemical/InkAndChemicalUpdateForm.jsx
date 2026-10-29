import { inkAndChemicalService } from "../../../../api/services";
import { useEffect, useState, useRef, useMemo } from "react";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, Menu, MenuButton, MenuList, MenuItem, Button, Input, Portal, Text, Box, Spinner, Flex, HStack } from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomButton, CustomSelect, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import CustomSupplierModel from "../../../../shared/components/modals/CustomSupplierModel";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, minLength, alphanumeric, number, custom } from "../../../../utils/validationRules";

export default function InkAndChemicalUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  // Fetch dropdowns using centralized hook
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    rawSuppliers: { endpoint: "/supplier", params: { status: 1, limit: 500 } },
  });
  const { rawSuppliers = [] } = dropdowns;

  // Track locally added suppliers
  const [addedSuppliers, setAddedSuppliers] = useState([]);
  const suppliers = useMemo(() => [...rawSuppliers, ...addedSuppliers], [rawSuppliers, addedSuppliers]);

  const [inkAndChemical, setInkAndChemical] = useState({
    status: "1",
    supplierLabel: "",
  });
  const [initialInkAndChemical, setInitialInkAndChemical] = useState(null);
  const [isSupplierOpen, setIsSupplierOpen] = useState(false);
  const [supplierMenuOpen, setSupplierMenuOpen] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState("");
  const searchInputRef = useRef(null);
  const itemRefs = useRef([]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: inkAndChemicalService.getById,
    setFormData: (data) => {
      const normalized = {
        ...data,
        supplierName: data.supplierName && typeof data.supplierName === "object" ? data.supplierName._id : data.supplierName,
        supplierLabel: data.supplierName?.supplierName || ""
      };
      setInkAndChemical(cloneDeep(normalized));
      setInitialInkAndChemical(cloneDeep(normalized));
    },
    enabled: !!id,
  });

  const filteredSuppliers = suppliers.filter((o) =>
    (o.supplierName || "").toLowerCase().includes(supplierSearch.toLowerCase())
  );

  useEffect(() => {
    if (supplierMenuOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
  }, [supplierMenuOpen]);

  // Custom validator for decimal numbers
  const decimalNumber = (maxDigits, fieldLabel) => custom((value) => {
    if (!value) return `${fieldLabel} is required.`;
    if (!/^\d+(\.\d+)?$/.test(value)) return "Only numbers allowed";
    if (String(value).length > maxDigits) return `Maximum ${maxDigits} digits allowed`;
    return null;
  });

  // Custom validator for optional alphanumeric with length constraints
  const optionalAlphanumericRange = (minLen, maxLen) => custom((value) => {
    if (!value) return null; // Optional field
    if (!/^[a-zA-Z0-9]+$/.test(value)) return "Only letters and numbers allowed.";
    if (value.length < minLen) return `Minimum ${minLen} characters required.`;
    if (value.length > maxLen) return `Maximum ${maxLen} characters allowed.`;
    return null;
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      materialName: [required("Material Name is required.")],
      materialQuality: [required("Material Quality is required."), alphanumeric("Only letters and numbers allowed."), maxLength(25)],
      packing: [required("Packing is required.")],
      unitSymbol: [required("Unit Symbol is required.")],
      supplierName: [required("Supplier Name is required.")],
      density: [decimalNumber(9, "Density")],
      itemCode: [required("Item Code is required.")],
      purchaseRate: [required("Purchase Rate is required.")],
      purchaseUnit: [required("Purchase Unit is required.")],
      estimatedRate: [required("Estimated Rate is required.")],
      reOrderQuantity: [required("ReOrder Quantity is required.")],
      minimumStockLevel: [required("Minimum Stock Level is required.")],
      productGroupName: [required("Product Group Name is required.")],
      otherStockCode: [optionalAlphanumericRange(3, 20)],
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

            <FormControl isRequired isInvalid={mergedErrors.materialQuality}>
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
            <FormControl isRequired isInvalid={mergedErrors.packing}>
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
              <CustomSelect isLoading={dropdownsLoading}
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
            <FormControl isRequired isInvalid={mergedErrors.supplierName}>
              <CustomFormLabel>Supplier Name</CustomFormLabel>
              {/* Inline searchable supplier dropdown */}
              <Menu
                isOpen={supplierMenuOpen}
                onClose={() => {
                  setSupplierMenuOpen(false);
                  setSupplierSearch("");
                }}
                isLazy
                matchWidth
              >
                <MenuButton
                  as={Button}
                  isDisabled={isReadOnly}
                  width="100%"
                  bg="transparent"
                  _hover={{ bg: "transparent" }}
                  _active={{ bg: "transparent" }}
                  _expanded={{ bg: "transparent" }}
                  _disabled={{
                    opacity: 1,
                    color: "black",
                    bg: "gray.50",
                    cursor: "not-allowed",
                    borderColor: "#e2e8f0",
                  }}
                  rightIcon={<span style={{ fontSize: "0.6rem" }}>▼</span>}
                  onClick={() => !isReadOnly && setSupplierMenuOpen((p) => !p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSupplierMenuOpen(true);
                    }
                  }}
                  borderRadius="md"
                  size="xs"
                  border={mergedErrors.supplierName ? "1px solid red" : "1px solid #e2e8f0"}
                  boxShadow={mergedErrors.supplierName ? "0px 0px 0px 1px #E53E3E" : ""}
                  h="1.5rem"
                  textAlign="left"
                  justifyContent="flex-start"
                  fontWeight="normal"
                  fontSize="0.75rem"
                  color={inkAndChemical.supplierName ? "black" : "#A0AEC0"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {suppliers.find((o) => o._id === inkAndChemical.supplierName)?.supplierName ||
                      inkAndChemical.supplierLabel ||
                      "Select Supplier Name"}
                  </Text>
                </MenuButton>
                <Portal>
                  <MenuList
                    p={2}
                    zIndex={1600}
                    maxH="300px"
                    overflowY="auto"
                    minW="260px"
                    sx={{
                      "&::-webkit-scrollbar": { width: "4px" },
                      "&::-webkit-scrollbar-thumb": {
                        background: "#CBD5E0",
                        borderRadius: "10px",
                      },
                    }}
                  >
                    {dropdownsLoading ? (
                      <Flex justify="center" align="center" py={4}>
                        <Spinner size="xs" color="#275B9B" me={2} />
                        <Text fontSize="xs" color="gray.500">Loading...</Text>
                      </Flex>
                    ) : (
                      <>
                    <Input
                      ref={searchInputRef}
                      placeholder="Search supplier..."
                      size="xs"
                      mb={2}
                      borderRadius="md"
                      value={supplierSearch}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setSupplierSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          e.stopPropagation();
                          if (filteredSuppliers.length > 0) {
                            itemRefs.current[0]?.focus();
                          }
                        } else if (e.key === "Enter") {
                          if (filteredSuppliers.length > 0) {
                            setInkAndChemical({
                              ...inkAndChemical,
                              supplierName: filteredSuppliers[0]._id,
                            });
                            setSupplierMenuOpen(false);
                            setSupplierSearch("");
                          }
                        }
                      }}
                    />
                    <MenuItem
                      fontSize="xs"
                      color="blue.500"
                      fontWeight="medium"
                      onClick={() => {
                        setSupplierMenuOpen(false);
                        setIsSupplierOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSupplierMenuOpen(false);
                          setIsSupplierOpen(true);
                        }
                      }}
                    >
                      ➕ Add New Supplier
                    </MenuItem>
                    {filteredSuppliers.length === 0 && supplierSearch && (
                      <Box p={2} textAlign="center">
                        <Text fontSize="xs" color="gray.500">
                          No results found
                        </Text>
                      </Box>
                    )}
                    {filteredSuppliers.map((o, index) => (
                      <MenuItem
                        key={o._id}
                        ref={(el) => (itemRefs.current[index] = el)}
                        fontSize="xs"
                        borderRadius="sm"
                        bg={o._id === inkAndChemical.supplierName ? "blue.50" : undefined}
                        fontWeight={o._id === inkAndChemical.supplierName ? "semibold" : "normal"}
                        color={o._id === inkAndChemical.supplierName ? "blue.700" : "inherit"}
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => {
                          setInkAndChemical({ ...inkAndChemical, supplierName: o._id });
                          setSupplierMenuOpen(false);
                          setSupplierSearch("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setInkAndChemical({ ...inkAndChemical, supplierName: o._id });
                            setSupplierMenuOpen(false);
                            setSupplierSearch("");
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            if (index < filteredSuppliers.length - 1) {
                              itemRefs.current[index + 1]?.focus();
                            }
                          } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            if (index === 0) {
                              searchInputRef.current?.focus();
                            } else {
                              itemRefs.current[index - 1]?.focus();
                            }
                          }
                        }}
                      >
                        {o.supplierName}
                      </MenuItem>
                    ))}
                      </>
                    )}
                  </MenuList>
                </Portal>
              </Menu>
              {mergedErrors.supplierName && (
                <FormErrorMessage>{mergedErrors.supplierName}</FormErrorMessage>
              )}
            </FormControl>
            <CustomSupplierModel
              isOpen={isSupplierOpen}
              onClose={() => setIsSupplierOpen(false)}
              initialValues={{ itemTypes: ["ink"] }}
              onSuccess={(newSupplier) => {
                // Add newly created supplier to local state
                if (newSupplier && newSupplier._id) {
                  setAddedSuppliers((prev) => [...prev, newSupplier]);
                }
                setIsSupplierOpen(false);
              }}
            />
            {/* <CustomModal
              isOpen={isSupplierOpen}
              onClose={() => setIsSupplierOpen(false)}
              onSubmit={async (name) => {
                try {
                  // 1. Send POST request to backend to create department
                  const response = await CREATESUPPLIER({
                    name,
                    status: 1,
                  });

                  if (response.status === true) {
                    const newSupplier = response.data.data;

                    // 2. Append the new department to local state
                    setSuppliers((prev) => [...prev, newSupplier]);

                    // 3. Close the modal
                    setIsSupplierOpen(false);
                  } else {
                    console.error("Failed to create supplier");
                  }
                } catch (error) {
                  console.error("Error adding supplier:", error);
                }
              }}
              modelName="Supplier"
              textLabel="Supplier Name"
              placeHolder="Enter Supplier Name"
            /> */}
            <FormControl isRequired isInvalid={mergedErrors.density}>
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
            <FormControl isRequired isInvalid={mergedErrors.purchaseRate}>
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
            <FormControl isRequired isInvalid={mergedErrors.purchaseUnit}>
              <CustomFormLabel>Purchase Unit</CustomFormLabel>
              <CustomInput
                placeholder="Enter Purchase Unit"
                value={inkAndChemical.purchaseUnit}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.replace(".", "").length <= 9) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      purchaseUnit: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"purchaseUnit"}
                validationValue={inkAndChemical.purchaseUnit}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.purchaseUnit && (
                <FormErrorMessage>{mergedErrors.purchaseUnit}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.estimatedRate}>
              <CustomFormLabel>Estimated Rate</CustomFormLabel>
              <CustomInput
                placeholder="Enter Estimated Rate"
                value={inkAndChemical.estimatedRate}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.replace(".", "").length <= 10) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      estimatedRate: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"estimatedRate"}
                validationValue={inkAndChemical.estimatedRate}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.estimatedRate && (
                <FormErrorMessage>{mergedErrors.estimatedRate}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.reOrderQuantity}>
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
            <FormControl isRequired isInvalid={mergedErrors.minimumStockLevel}>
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
            <FormControl isRequired isInvalid={mergedErrors.productGroupName}>
              <CustomFormLabel>Product Group Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Product Group Name"
                value={inkAndChemical.productGroupName}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setInkAndChemical({
                    ...inkAndChemical,
                    productGroupName: e.target.value,
                  })
                }
                collection={"inkAndChemical"}
                validationField={"productGroupName"}
                validationValue={inkAndChemical.productGroupName}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.productGroupName && (
                <FormErrorMessage>{mergedErrors.productGroupName}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.otherStockCode}>
              <CustomFormLabel>Other Stock Code</CustomFormLabel>
              <CustomInput
                placeholder="Enter Other Stock Code"
                value={inkAndChemical.otherStockCode || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                  if (val.length <= 20) {
                    setInkAndChemical({
                      ...inkAndChemical,
                      otherStockCode: val,
                    });
                  }
                }}
                collection={"inkAndChemical"}
                validationField={"otherStockCode"}
                validationValue={inkAndChemical.otherStockCode}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.otherStockCode && (
                <FormErrorMessage>{mergedErrors.otherStockCode}</FormErrorMessage>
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
