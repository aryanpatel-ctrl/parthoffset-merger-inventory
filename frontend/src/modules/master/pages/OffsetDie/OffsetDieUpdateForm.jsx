import { offsetDieService, clientService, vendorService } from "../../../../api/services";
import { useEffect, useState, useRef } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  Portal,
  Text,
  Box,
  Spinner,
  Flex,
} from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";
import { CustomFormLabel, CustomSelect, CustomInput, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import CustomClientModel from "../../../../shared/components/modals/CustomClientModel";
import CustomVendorModel from "../../../../shared/components/modals/CustomVendorModel";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, positiveInteger } from "../../../../utils/validationRules";

export default function OffsetDieUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  // Fetch dropdowns using centralized hook without stale cache
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns(
    {
      clients: { endpoint: "/client", params: { status: "all", limit: 10000 } },
      vendors: { endpoint: "/vendor", params: { limit: 500 } },
    },
    { useCache: false }
  );

  const [addedClients, setClients] = useState(null);
  const [addedVendors, setVendors] = useState(null);
  const clients = addedClients ?? dropdowns.clients ?? [];
  const vendors = addedVendors ?? dropdowns.vendors ?? [];
  const [isClientOpen, setIsClientOpen] = useState(false);
  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const vendorMenuButtonRef = useRef(null);
  const itemRefs = useRef([]);
  const [offsetDie, setOffsetDie] = useState({
    status: "1",
  });
  const [initialOffsetDie, setInitialOffsetDie] = useState(null);

  const filteredVendors = vendors.filter((v) =>
    (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
  }, [vendorMenuOpen]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: offsetDieService.getById,
    setFormData: (data) => {
      const updated = {
        ...data,
        vendorName: data.vendorName && typeof data.vendorName === "object" ? data.vendorName._id : data.vendorName,
        vendorLabel: data.vendorName?.vendorName || "",
        clientName: data.clientName && typeof data.clientName === "object" ? data.clientName._id : data.clientName,
        clientLabel: data.clientName?.clientName || ""
      };
      setOffsetDie(cloneDeep(updated));
      setInitialOffsetDie(cloneDeep(updated));
    },
    enabled: !!id,
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      clientName: [required("Client Name is required.")],
      toolCode: [required("Tool Code is required.")],
      toolName: [required("Tool Name is required.")],
      vendorName: [required("Vendor Name is required.")],
      totalUps: [required("Total Ups is required."), positiveInteger("Total Ups must be a positive whole number.")],
      jobCardNo: [required("Job Card No is required.")],
      dieType: [required("Die Type is required.")],
      remark: [required("Remark is required.")],
      status: [required("Status is required.")],
    },
    data: offsetDie,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(offsetDie, initialOffsetDie) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: offsetDieService.create,
    // Other forms' cached OffsetDie dropdowns are refreshed after a save
    invalidates: "/offset-die",
    updateFn: offsetDieService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      status: Number(data.status),
      totalUps: data.totalUps, // Keep as String (backend model expects String)
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(offsetDie);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Offset Die | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.clientName}>
              <CustomFormLabel>Client Name</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Client Name"
                value={offsetDie.clientName || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === "__add_new__") {
                    setIsClientOpen(true);
                  } else {
                    setOffsetDie({
                      ...offsetDie,
                      clientName: value,
                    });
                  }
                }}
              >
                <option value="__add_new__">➕ Add New Client Name</option>

                {clients?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.clientName}
                  </option>
                ))}
              </CustomSelect>
              {mergedErrors.clientName && (
                <FormErrorMessage>{mergedErrors.clientName}</FormErrorMessage>
              )}
            </FormControl>
            <CustomClientModel
              isOpen={isClientOpen}
              onClose={() => setIsClientOpen(false)}
              onSuccess={async () => {
                const response = await clientService.getAll();
                if (response.status === true) {
                  const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
                  setClients(Array.isArray(respData) ? respData : []);
                }
                setIsClientOpen(false);
              }}
            />
            <FormControl isRequired isInvalid={mergedErrors.toolCode}>
              <CustomFormLabel>Tool Code</CustomFormLabel>
              <CustomInput
                placeholder="Enter Tool Code"
                value={offsetDie.toolCode}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    toolCode: e.target.value,
                  })
                }
                collection={"offsetDie"}
                validationField={"toolCode"}
                validationValue={offsetDie.toolCode}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.toolCode && (
                <FormErrorMessage>{mergedErrors.toolCode}</FormErrorMessage>
              )}
            </FormControl>{" "}
            <FormControl isRequired isInvalid={mergedErrors.toolName}>
              <CustomFormLabel>Tool Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Tool Name"
                value={offsetDie.toolName}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    toolName: e.target.value,
                  })
                }
                collection={"offsetDie"}
                validationField={"toolName"}
                validationValue={offsetDie.toolName}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.toolName && (
                <FormErrorMessage>{mergedErrors.toolName}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Design Number</CustomFormLabel>
              <CustomInput
                placeholder="Enter Design Number"
                value={offsetDie.artWorkNumber || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setOffsetDie({ ...offsetDie, artWorkNumber: e.target.value })}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.vendorName}>
              <CustomFormLabel>Vendor Name</CustomFormLabel>
              <Menu
                isOpen={vendorMenuOpen}
                onClose={() => {
                  setVendorMenuOpen(false);
                  setVendorSearch("");
                }}
                isLazy
                matchWidth
              >
                <MenuButton
                  ref={vendorMenuButtonRef}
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
                  rightIcon={<ChevronDownIcon color="gray.500" />}
                  onClick={() => !isReadOnly && setVendorMenuOpen((p) => !p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setVendorMenuOpen(true);
                    }
                  }}
                  borderRadius="md"
                  size="xs"
                  border={mergedErrors.vendorName ? "1px solid red" : "1px solid #e2e8f0"}
                  boxShadow={mergedErrors.vendorName ? "0px 0px 0px 1px #E53E3E" : ""}
                  h="1.5rem"
                  textAlign="left"
                  justifyContent="flex-start"
                  fontWeight="normal"
                  fontSize="0.75rem"
                  color={offsetDie.vendorName ? "black" : "gray.400"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {vendors.find((o) => o._id === offsetDie.vendorName)?.vendorName ||
                      offsetDie.vendorLabel ||
                      "Select Vendor Name"}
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
                      placeholder="Search vendor..."
                      size="xs"
                      mb={2}
                      borderRadius="md"
                      value={vendorSearch}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setVendorSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Tab") {
                          vendorMenuButtonRef.current?.focus();
                          setVendorMenuOpen(false);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          e.stopPropagation();
                          if (filteredVendors.length > 0) {
                            itemRefs.current[0]?.focus();
                          }
                        } else if (e.key === "Enter") {
                          if (filteredVendors.length > 0) {
                            setOffsetDie({ ...offsetDie, vendorName: filteredVendors[0]._id });
                            setVendorMenuOpen(false);
                            setVendorSearch("");
                          }
                        }
                      }}
                    />
                    <MenuItem
                      fontSize="xs"
                      color="blue.500"
                      fontWeight="medium"
                      _hover={{ bg: "#275B9B", color: "white" }}
                      _focus={{ bg: "#275B9B", color: "white" }}
                      onClick={() => {
                        setVendorMenuOpen(false);
                        setIsVendorOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setVendorMenuOpen(false);
                          setIsVendorOpen(true);
                        }
                      }}
                    >
                      ➕ Add New Vendor Name
                    </MenuItem>
                    {filteredVendors.length === 0 && vendorSearch && (
                      <Box p={2}>
                        <Text fontSize="xs" color="gray.500">No vendors found</Text>
                      </Box>
                    )}
                    {filteredVendors.map((v, index) => (
                      <MenuItem
                        key={v._id}
                        ref={(el) => (itemRefs.current[index] = el)}
                        fontSize="xs"
                        borderRadius="sm"
                        bg={v._id === offsetDie.vendorName ? "blue.50" : undefined}
                        fontWeight={v._id === offsetDie.vendorName ? "semibold" : "normal"}
                        color={v._id === offsetDie.vendorName ? "blue.700" : "inherit"}
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => {
                          setOffsetDie({ ...offsetDie, vendorName: v._id });
                          setVendorMenuOpen(false);
                          setVendorSearch("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setOffsetDie({ ...offsetDie, vendorName: v._id });
                            setVendorMenuOpen(false);
                            setVendorSearch("");
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            if (index < filteredVendors.length - 1) {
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
                        {v.vendorName}
                      </MenuItem>
                    ))}
                      </>
                    )}
                  </MenuList>
                </Portal>
              </Menu>
              {mergedErrors.vendorName && (
                <FormErrorMessage>{mergedErrors.vendorName}</FormErrorMessage>
              )}
            </FormControl>
            <CustomVendorModel
              isOpen={isVendorOpen}
              onClose={() => setIsVendorOpen(false)}
              onSuccess={async () => {
                const response = await vendorService.getAll();
                if (response.status === true) {
                  const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
                  setVendors(Array.isArray(respData) ? respData : []);
                }
                setIsVendorOpen(false);
              }}
            />
            <FormControl isRequired isInvalid={mergedErrors.totalUps}>
              <CustomFormLabel>Total Ups</CustomFormLabel>
              <CustomInput
                placeholder="Enter Total Ups"
                value={offsetDie.totalUps}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    totalUps: e.target.value.replace(/[^0-9]/g, ""),
                  })
                }
                collection={"offsetDie"}
                validationField={"totalUps"}
                validationValue={offsetDie.totalUps}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.totalUps && (
                <FormErrorMessage>{mergedErrors.totalUps}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.jobCardNo}>
              <CustomFormLabel>Job Card No</CustomFormLabel>
              <CustomInput
                placeholder="Enter Job Card No"
                value={offsetDie.jobCardNo}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    jobCardNo: e.target.value,
                  })
                }
                collection={"offsetDie"}
                validationField={"jobCardNo"}
                validationValue={offsetDie.jobCardNo}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.jobCardNo && (
                <FormErrorMessage>{mergedErrors.jobCardNo}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.dieType}>
              <CustomFormLabel>Die Type</CustomFormLabel>
              <CustomInput
                placeholder="Enter Die Type"
                value={offsetDie.dieType}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    dieType: e.target.value,
                  })
                }
                collection={"offsetDie"}
                validationField={"dieType"}
                validationValue={offsetDie.dieType}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.dieType && (
                <FormErrorMessage>{mergedErrors.dieType}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.remark}>
              <CustomFormLabel>Remark</CustomFormLabel>
              <CustomInput
                placeholder="Enter Remark"
                value={offsetDie.remark}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setOffsetDie({
                    ...offsetDie,
                    remark: e.target.value,
                  })
                }
                collection={"offsetDie"}
                validationField={"remark"}
                validationValue={offsetDie.remark}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.remark && (
                <FormErrorMessage>{mergedErrors.remark}</FormErrorMessage>
              )}
            </FormControl>
            <StatusSelect
              formData={offsetDie}
              setFormData={setOffsetDie}
              errors={mergedErrors}
              isReadOnly={isReadOnly}
            />
            {id && (
              <CreatedInfoFields
                createdAt={offsetDie.createdAt}
                createdBy={offsetDie.createdBy}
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
                {id ? "Update Offset Die" : "Create Offset Die +"}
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
