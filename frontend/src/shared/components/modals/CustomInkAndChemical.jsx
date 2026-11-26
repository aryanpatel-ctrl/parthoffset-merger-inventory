import { inkAndChemicalService, supplierService } from "../../../api/services";
import { useEffect, useState, useRef } from "react";
import useInventoryEnums from "../../../modules/inventory/hooks/useInventoryEnums";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  FormControl,
  FormErrorMessage,
  Modal,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  Box,
  Flex,
  Text,
  VStack,
  Portal,
} from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";
import StatusSelect from "../../../Admin/components/StatusSelect";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSupplierModel from "./CustomSupplierModel";
import CustomSelect from "../forms/CustomSelect";
import DropdownEmpty from "../forms/DropdownEmpty";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../forms/CustomButton";
import { useTheme } from "../../../Admin/context/ThemeContext";

const InlineSearchSelect = ({
  options,
  value,
  onChange,
  placeholder,
  isReadOnly,
  onAddNew,
  addNewLabel,
  isInvalid,
  populatedLabel,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const { getStyles } = useTheme();
  const initialFocusRef = useRef(null);
  const menuButtonRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        if (initialFocusRef.current) {
          initialFocusRef.current.focus();
        }
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  const filteredOptions = (options || []).filter((opt) => {
    if (!searchTerm || !searchTerm.trim()) return true;
    const searchWords = searchTerm.toLowerCase().replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const labelNorm = String(opt?.label || "").toLowerCase().replace(/\s+/g, " ");
    return searchWords.every((word) => labelNorm.includes(word));
  });

  const selectedOption = options?.find((opt) => opt.value === value);

  return (
    <Menu
      isOpen={isOpen}
      onOpen={() => setIsOpen(true)}
      onClose={() => {
        setIsOpen(false);
        setSearchTerm("");
      }}
      initialFocusRef={initialFocusRef}
      matchWidth={true}
      gutter={0}
      closeOnSelect={true}
    >
      <MenuButton
        ref={menuButtonRef}
        as={Button}
        onClick={() => {
          if (!isReadOnly) setIsOpen(!isOpen);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!isReadOnly) setIsOpen(true);
          }
        }}
        isDisabled={isReadOnly}
        width="100%"
        height="1.5rem"
        fontSize="0.75rem"
        fontWeight="normal"
        px={2}
        variant="outline"
        borderColor={isInvalid ? "red.500" : "#e2e8f0"}
        _hover={{ borderColor: "#275B9B" }}
        _active={{ bg: "transparent" }}
        bg={isReadOnly ? "gray.50" : "transparent"}
        color={selectedOption ? "black" : "#485153ff"}
        position="relative"
      >
        <Flex align="center" width="100%" pr={6}>
          <Text isTruncated>
            {selectedOption ? selectedOption.label : (value && populatedLabel ? populatedLabel : placeholder)}
          </Text>
        </Flex>
        <Box
          position="absolute"
          right="0.5rem"
          top="50%"
          transform="translateY(-50%)"
          pointerEvents="none"
          display="flex"
          alignItems="center"
          justifyContent="center"
          opacity={0.7}
        >
          <ChevronDownIcon fontSize="18px" />
        </Box>
      </MenuButton>
      <Portal>
        <MenuList
          minW="unset"
          width="100%"
          p={0}
          m={0}
          zIndex={2000}
          maxH="200px"
          overflowY="auto"
          boxShadow="0 4px 12px rgba(0,0,0,0.1)"
          border="1px solid"
          borderColor="gray.200"
          onWheel={(e) => e.stopPropagation()}
          sx={{
            "&::-webkit-scrollbar": { width: "4px" },
            "&::-webkit-scrollbar-track": { background: "transparent" },
            "&::-webkit-scrollbar-thumb": { background: "#CBD5E0", borderRadius: "10px" },
            scrollbarWidth: "thin",
            scrollbarColor: "#CBD5E0 transparent"
          }}
        >
          <Box position="sticky" top="0" bg="white" zIndex={2} p={2} borderBottom="1px solid" borderColor="gray.50">
            <Input
              ref={initialFocusRef}
              placeholder="Search..."
              size="xs"
              h="28px"
              fontSize="0.75rem"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              borderColor="gray.200"
              focusBorderColor="#275B9B"
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  menuButtonRef.current?.focus();
                setIsOpen(false);
                }
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  const items = e.currentTarget
                    .closest("[role='menu']")
                    ?.querySelectorAll("[role='menuitem']");
                  if (items && items.length > 0) {
                    const idx = e.key === "ArrowDown" ? 0 : items.length - 1;
                    items[idx]?.focus();
                  }
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (filteredOptions.length > 0) {
                    onChange(filteredOptions[0].value);
                    setIsOpen(false);
                  }
                }
              }}
            />
          </Box>
          <Box width="100%" py={1}>
            {onAddNew && !isReadOnly && (
              <MenuItem
                _hover={{ bg: "#f7fafc", color: "#275B9B" }}
                _focus={{ bg: "#f7fafc", color: "#275B9B" }}
                _active={{ bg: "#f7fafc", color: "#275B9B" }}
                onClick={() => {
                  onAddNew();
                  setIsOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onAddNew();
                    setIsOpen(false);
                  }
                }}
                onKeyDownCapture={(e) => {
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    e.stopPropagation();
                    initialFocusRef.current?.focus();
                  }
                }}
                fontSize="0.75rem"
                color="#275B9B"
                fontWeight="semibold"
              >
                + {addNewLabel}
              </MenuItem>
            )}
            {filteredOptions.length > 0 ? (
              filteredOptions.map((opt, idx) => (
                <MenuItem
                  key={opt.value}
                  onClick={() => {
                    onChange(opt.value);
                    setIsOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onChange(opt.value);
                      setIsOpen(false);
                    }
                  }}
                  onKeyDownCapture={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onChange(opt.value);
                      setIsOpen(false);
                    }
                    if (e.key === "ArrowUp") {
                      const isFirst = onAddNew && !isReadOnly ? false : idx === 0;
                      if (isFirst) {
                        e.preventDefault();
                        e.stopPropagation();
                        initialFocusRef.current?.focus();
                      }
                    }
                  }}
                  fontSize="0.75rem"
                  bg={value === opt.value ? "#275B9B" : "transparent"}
                  color={value === opt.value ? "white" : "inherit"}
                  fontWeight={value === opt.value ? "bold" : "normal"}
                  _hover={{ bg: "#275B9B !important", color: "white !important" }}
                  _focus={{ bg: "#275B9B !important", color: "white !important" }}
                  _active={{ bg: "#275B9B !important", color: "white !important" }}
                >
                  {opt.label}
                </MenuItem>
              ))
            ) : (
              <DropdownEmpty />
            )}
          </Box>
        </MenuList>
      </Portal>
    </Menu>
  );
};

export default function CustomInkAndChemical({ isOpen, onClose, onSuccess, initialName = "" }) {
  const { unitOptions: inkUnitOptions } = useInventoryEnums();
  const { showSuccess, showError } = useCustomToast();
  const initialInkAndChemical = {
    supplierLabel: "",
    status: "1",
  };
  const [inkAndChemical, setInkAndChemical] = useState(initialInkAndChemical);
  const [isSupplierOpen, setIsSupplierOpen] = useState(false);
  const [suppliers, setSuppliers] = useState([]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    const getAllSupplier = async () => {
      const response = await supplierService.getAll({ status: 1, limit: 500 });
      if (response.status == true) {
        setSuppliers(response.data.data || response.data || []);
      }
    };
    getAllSupplier();
  }, []);

  // Pre-fill Material Name with what the user typed in the dropdown search
  useEffect(() => {
    if (isOpen && initialName) {
      setInkAndChemical((prev) => (prev.materialName ? prev : { ...prev, materialName: initialName.slice(0, 50) }));
    }
  }, [isOpen, initialName]);

  const validate = () => {
    let newErrors = {};
    const alphabeticRegex = /^[a-zA-Z\s]+$/;
    const alphanumericRegex = /^[a-zA-Z0-9\s]+$/;
    // Allow digits and any number of decimal places
    const numericDecimalRegex = /^\d+(\.\d+)?$/;

    // Material Name - Min: 3, Max: 25, Alphanumeric
    if (!inkAndChemical.materialName) {
      newErrors.materialName = "Material Name is required.";
    } else if (inkAndChemical.materialName.length < 3) {
      newErrors.materialName = "Minimum 3 characters required.";
    } else if (inkAndChemical.materialName.length > 50) {
      newErrors.materialName = "Maximum 50 characters allowed.";
    }

    // Material Group Name - Min: 3, Max: 25, Alphabetic
    if (!inkAndChemical.materialGroupName) {
      newErrors.materialGroupName = "Material Group Name is required.";
    } else if (inkAndChemical.materialGroupName.length < 3) {
      newErrors.materialGroupName = "Minimum 3 characters required.";
    } else if (inkAndChemical.materialGroupName.length > 50) {
      newErrors.materialGroupName = "Maximum 50 characters allowed.";
    }

    // Material Quality - Min: 1, Max: 25, Alphanumeric
    if (!inkAndChemical.materialQuality) {
      newErrors.materialQuality = "Material Quality is required.";
    } else if (!alphanumericRegex.test(inkAndChemical.materialQuality)) {
      newErrors.materialQuality = "Only letters and numbers allowed.";
    } else if (inkAndChemical.materialQuality.length > 25) {
      newErrors.materialQuality = "Maximum 25 characters allowed.";
    }

    // Packing - Min: 1, Max: 6, Numeric
    if (!inkAndChemical.packing) {
      newErrors.packing = "Packing is required.";
    }

    if (!inkAndChemical.unitSymbol) {
      newErrors.unitSymbol = "Unit Symbol is required.";
    }

    if (!inkAndChemical.supplierName) {
      newErrors.supplierName = "Supplier Name is required.";
    }

    // Density - Min: 1, Max: 6, Numeric (2 decimals)
    if (!inkAndChemical.density) {
      newErrors.density = "Density is required.";
    }

    // Item Code - Min: 3, Max: 20, Alphanumeric
    if (!inkAndChemical.itemCode) {
      newErrors.itemCode = "Item Code is required.";
    } else if (!alphanumericRegex.test(inkAndChemical.itemCode)) {
      newErrors.itemCode = "Only letters and numbers allowed.";
    } else if (inkAndChemical.itemCode.length < 3) {
      newErrors.itemCode = "Minimum 3 characters required.";
    } else if (inkAndChemical.itemCode.length > 20) {
      newErrors.itemCode = "Maximum 20 characters allowed.";
    }

    // Purchase Rate - Numeric
    if (!inkAndChemical.purchaseRate) {
      newErrors.purchaseRate = "Purchase Rate is required.";
    } else if (!numericDecimalRegex.test(inkAndChemical.purchaseRate)) {
      newErrors.purchaseRate = "Enter a valid number.";
    } else if (inkAndChemical.purchaseRate.replace(".", "").length > 10) {
      newErrors.purchaseRate = "Maximum 10 digits allowed.";
    }

    // Purchase Unit - Numeric
    if (!inkAndChemical.purchaseUnit) {
      newErrors.purchaseUnit = "Purchase Unit is required.";
    } else if (!numericDecimalRegex.test(inkAndChemical.purchaseUnit)) {
      newErrors.purchaseUnit = "Enter a valid number.";
    } else if (inkAndChemical.purchaseUnit.replace(".", "").length > 9) {
      newErrors.purchaseUnit = "Maximum 9 digits allowed.";
    }

    // Estimated Rate - Numeric
    if (!inkAndChemical.estimatedRate) {
      newErrors.estimatedRate = "Estimated Rate is required.";
    } else if (!numericDecimalRegex.test(inkAndChemical.estimatedRate)) {
      newErrors.estimatedRate = "Enter a valid number.";
    } else if (inkAndChemical.estimatedRate.replace(".", "").length > 10) {
      newErrors.estimatedRate = "Maximum 10 digits allowed.";
    }

    // Re-Order Quantity - Numeric, optional (the item's reorder level: the one place for its minimum)
    if (inkAndChemical.reOrderQuantity && !numericDecimalRegex.test(inkAndChemical.reOrderQuantity)) {
      newErrors.reOrderQuantity = "Enter a valid number.";
    } else if (inkAndChemical.reOrderQuantity && inkAndChemical.reOrderQuantity.replace(".", "").length > 7) {
      newErrors.reOrderQuantity = "Maximum 7 digits allowed.";
    }

    // Minimum Stock Level - Numeric, optional
    if (inkAndChemical.minimumStockLevel && !numericDecimalRegex.test(inkAndChemical.minimumStockLevel)) {
      newErrors.minimumStockLevel = "Enter a valid number.";
    } else if (inkAndChemical.minimumStockLevel && inkAndChemical.minimumStockLevel.replace(".", "").length > 7) {
      newErrors.minimumStockLevel = "Maximum 7 digits allowed.";
    }

    // Product Group Name - Min: 3, Max: 25, Alphanumeric
    if (!inkAndChemical.productGroupName) {
      newErrors.productGroupName = "Product Group Name is required.";
    } else if (!alphanumericRegex.test(inkAndChemical.productGroupName)) {
      newErrors.productGroupName = "Only letters and numbers allowed.";
    } else if (inkAndChemical.productGroupName.length < 3) {
      newErrors.productGroupName = "Minimum 3 characters required.";
    } else if (inkAndChemical.productGroupName.length > 25) {
      newErrors.productGroupName = "Maximum 25 characters allowed.";
    }

    // Other Stock Code - Min: 3, Max: 20, Alphanumeric
    // Other Stock Code - Optional, but validated if present
    if (inkAndChemical.otherStockCode) {
      if (!alphanumericRegex.test(inkAndChemical.otherStockCode)) {
        newErrors.otherStockCode = "Only letters and numbers allowed.";
      } else if (inkAndChemical.otherStockCode.length < 3) {
        newErrors.otherStockCode = "Minimum 3 characters required.";
      } else if (inkAndChemical.otherStockCode.length > 20) {
        newErrors.otherStockCode = "Maximum 20 characters allowed.";
      }
    }



    if (!inkAndChemical.status) {
      newErrors.status = "Status is required.";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleClose = () => {
    setInkAndChemical(initialInkAndChemical);
    setErrors({});
    onClose();
  };

  const create = async () => {
    if (!validate()) return;

    const payload = {
      ...inkAndChemical,
      status: Number(inkAndChemical.status),
    };

    try {
      const response = await inkAndChemicalService.create(payload);
      if (response.status == true) {
        showSuccess("Ink and Chemical created successfully");
        setInkAndChemical(initialInkAndChemical);
        setErrors({});
        // Pass the created record so callers can select it
        onSuccess(response?.data);
      }
    } catch (error) {
      showError(error?.message || "Failed to create Ink and Chemical");
    }
  };
  return (
    <>
      <Modal isOpen={isOpen} onClose={handleClose} size="5xl" isCentered={true} closeOnOverlayClick={false}>
        <ModalOverlay />
        <ModalContent p={0} top={0} maxH="90vh">
          <ModalHeader fontSize="sm" py={2}>Add New Ink And Chemical</ModalHeader>
          <FormLayout>
            <SectionLayout>
              <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                <FormControl isRequired isInvalid={errors.materialName}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Material Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Material Name"
                    value={inkAndChemical.materialName}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          materialName: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"materialName"}
                    validationValue={inkAndChemical.materialName}
                  />
                  {errors.materialName && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.materialName}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.materialGroupName}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Material Group Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Material Group Name"
                    value={inkAndChemical.materialGroupName}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          materialGroupName: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"materialGroupName"}
                    validationValue={inkAndChemical.materialGroupName}
                  />
                  {errors.materialGroupName && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.materialGroupName}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.materialQuality}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Material Quality</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Material Quality"
                    value={inkAndChemical.materialQuality}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                      if (val.length <= 25) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          materialQuality: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"materialQuality"}
                    validationValue={inkAndChemical.materialQuality}
                  />
                  {errors.materialQuality && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.materialQuality}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.packing}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Packing</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Packing"
                    value={inkAndChemical.packing}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          packing: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"packing"}
                    validationValue={inkAndChemical.packing}
                  />
                  {errors.packing && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.packing}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.unitSymbol}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Unit Symbol</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Unit Symbol"
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} value={inkAndChemical.unitSymbol || ""}
                    onChange={(e) =>
                      setInkAndChemical({
                        ...inkAndChemical,
                        unitSymbol: e.target.value,
                      })
                    }
                  >
                    {/* Owner 2026-11-21: the units the server keeps an ink in, never a typed list */}
                    {inkUnitOptions("ink", inkAndChemical.unitSymbol).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                  </CustomSelect>
                  {errors.unitSymbol && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.unitSymbol}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.supplierName}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Supplier Name</CustomFormLabel>
                  <InlineSearchSelect
                    placeholder="Select Supplier Name"
                    value={inkAndChemical.supplierName || ""}
                    options={suppliers?.map((o) => ({ label: o.supplierName, value: o._id })) || []}
                    onChange={(value) => {
                      setInkAndChemical({
                        ...inkAndChemical,
                        supplierName: value,
                      });
                    }}
                    onAddNew={() => setIsSupplierOpen(true)}
                    addNewLabel="Add New Supplier Name"
                    isInvalid={!!errors.supplierName}
                  />
                  {errors.supplierName && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.supplierName}</FormErrorMessage>
                  )}
                </FormControl>
                <CustomSupplierModel
                  isOpen={isSupplierOpen}
                  onClose={() => setIsSupplierOpen(false)}
                  initialValues={{ itemTypes: ["ink"] }}
                  onSuccess={async () => {
                    const response = await supplierService.getAll({ status: 1, limit: 500 });
                    if (response.status === true) {
                      setSuppliers(response.data.data || response.data || []);
                    }
                    setIsSupplierOpen(false); // Close modal after refresh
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
                <FormControl isRequired isInvalid={errors.density}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Density</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Density"
                    value={inkAndChemical.density}
                    onChange={(e) => {
                      const val = e.target.value;
                      setInkAndChemical({
                        ...inkAndChemical,
                        density: val,
                      });
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"density"}
                    validationValue={inkAndChemical.density}
                  />
                  {errors.density && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.density}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.itemCode}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Item Code</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Item Code"
                    value={inkAndChemical.itemCode}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                      if (val.length <= 20) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          itemCode: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"itemCode"}
                    validationValue={inkAndChemical.itemCode}
                  />
                  {errors.itemCode && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.itemCode}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.purchaseRate}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Purchase Rate</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Purchase Rate"
                    value={inkAndChemical.purchaseRate}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.replace(".", "").length <= 10) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          purchaseRate: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"purchaseRate"}
                    validationValue={inkAndChemical.purchaseRate}
                  />
                  {errors.purchaseRate && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.purchaseRate}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.purchaseUnit}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Purchase Unit</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Purchase Unit"
                    value={inkAndChemical.purchaseUnit}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.replace(".", "").length <= 9) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          purchaseUnit: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"purchaseUnit"}
                    validationValue={inkAndChemical.purchaseUnit}
                  />
                  {errors.purchaseUnit && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.purchaseUnit}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.estimatedRate}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Estimated Rate</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Estimated Rate"
                    value={inkAndChemical.estimatedRate}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.replace(".", "").length <= 10) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          estimatedRate: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"estimatedRate"}
                    validationValue={inkAndChemical.estimatedRate}
                  />
                  {errors.estimatedRate && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.estimatedRate}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.reOrderQuantity}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Reorder Quantity</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Reorder Quantity"
                    value={inkAndChemical.reOrderQuantity}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9]/g, "");
                      if (val.length <= 7) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          reOrderQuantity: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"reOrderQuantity"}
                    validationValue={inkAndChemical.reOrderQuantity}
                  />
                  {errors.reOrderQuantity && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.reOrderQuantity}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.minimumStockLevel}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Minimum Stock Level</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Minimum Stock Level"
                    value={inkAndChemical.minimumStockLevel}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.replace(".", "").length <= 7) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          minimumStockLevel: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"minimumStockLevel"}
                    validationValue={inkAndChemical.minimumStockLevel}
                  />
                  {errors.minimumStockLevel && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.minimumStockLevel}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.productGroupName}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Product Group Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Product Group Name"
                    value={inkAndChemical.productGroupName}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                      if (val.length <= 50) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          productGroupName: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"productGroupName"}
                    validationValue={inkAndChemical.productGroupName}
                  />
                  {errors.productGroupName && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.productGroupName}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.otherStockCode}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Other Stock Code</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Other Stock Code"
                    value={inkAndChemical.otherStockCode || ""}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                      if (val.length <= 20) {
                        setInkAndChemical({
                          ...inkAndChemical,
                          otherStockCode: val,
                        });
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }} collection={"inkAndChemical"}
                    validationField={"otherStockCode"}
                    validationValue={inkAndChemical.otherStockCode}
                  />
                  {errors.otherStockCode && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.otherStockCode}</FormErrorMessage>
                  )}
                </FormControl>
                <StatusSelect
                  formData={inkAndChemical}
                  setFormData={setInkAndChemical}
                  errors={errors}
                />
              </SimpleGrid>
            </SectionLayout>
            <ButtonsLayout>
              <CustomButton onClick={create} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                Create Ink And Chemical
              </CustomButton>
              <CustomButton
                variant="outline"
                onClick={handleClose}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </ButtonsLayout>
          </FormLayout>
        </ModalContent>
      </Modal>
    </>
  );
}
