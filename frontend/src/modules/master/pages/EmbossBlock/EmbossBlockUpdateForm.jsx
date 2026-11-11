import { embossBlockService, vendorService } from "../../../../api/services";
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
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomClientModel from "../../../../shared/components/modals/CustomClientModel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomVendorModel from "../../../../shared/components/modals/CustomVendorModel";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, positiveInteger } from "../../../../utils/validationRules";

export default function EmbossBlockUpdateForm({ id: propId, isReadOnly = false, onClose }) {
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

  const [addedVendors, setVendors] = useState(null);
  const { clients = [] } = dropdowns;
  const vendors = addedVendors ?? dropdowns.vendors ?? [];
  const [isClientOpen, setIsClientOpen] = useState(false);
  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [clientMenuOpen, setClientMenuOpen] = useState(false);
  const [clientSearch, setClientSearch] = useState("");
  const clientSearchRef = useRef(null);
  const clientItemRefs = useRef([]);
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const itemRefs = useRef([]);
  const [embossBlock, setEmbossBlock] = useState({
    status: "1"
  });
  const [initialEmbossBlock, setInitialEmbossBlock] = useState(null);

  const filteredVendors = vendors.filter((v) =>
    (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );
  const filteredClients = clients.filter((c) =>
    (c.clientName || "").toLowerCase().includes(clientSearch.toLowerCase())
  );

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => { searchInputRef.current?.focus(); }, 0);
    }
  }, [vendorMenuOpen]);

  useEffect(() => {
    if (clientMenuOpen) {
      setTimeout(() => { clientSearchRef.current?.focus(); }, 0);
    }
  }, [clientMenuOpen]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: embossBlockService.getById,
    setFormData: (data) => {
      const updated = {
        ...data,
        vendorName: data.vendorName && typeof data.vendorName === "object" ? data.vendorName._id : data.vendorName,
        vendorLabel: data.vendorName?.vendorName || "",
        clientName: data.clientName && typeof data.clientName === "object" ? data.clientName._id : data.clientName,
        clientLabel: data.clientName?.clientName || ""
      };
      setEmbossBlock(cloneDeep(updated));
      setInitialEmbossBlock(cloneDeep(updated));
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
      ref: [required("Ref. is required.")],
      remark: [required("Remark is required.")],
      status: [required("Status is required.")],
    },
    data: embossBlock,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(embossBlock, initialEmbossBlock) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: embossBlockService.create,
    // Other forms' cached EmbossBlock dropdowns are refreshed after a save
    invalidates: "/emboss-block",
    updateFn: embossBlockService.update,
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

  const handleSubmit = () => submit(embossBlock);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Emboss Block | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.clientName}>
              <CustomFormLabel>Client Name</CustomFormLabel>
              <Menu
                isOpen={clientMenuOpen}
                onClose={() => { setClientMenuOpen(false); setClientSearch(""); }}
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
                  _disabled={{ opacity: 1, color: "black", bg: "gray.50", cursor: "not-allowed", borderColor: "#e2e8f0" }}
                  rightIcon={<ChevronDownIcon color="gray.500" />}
                  onClick={() => !isReadOnly && setClientMenuOpen((p) => !p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setClientMenuOpen(true); }
                  }}
                  borderRadius="md"
                  size="xs"
                  border={mergedErrors.clientName ? "1px solid red" : "1px solid #e2e8f0"}
                  boxShadow={mergedErrors.clientName ? "0px 0px 0px 1px #E53E3E" : ""}
                  h="1.5rem"
                  textAlign="left"
                  justifyContent="flex-start"
                  fontWeight="normal"
                  fontSize="0.75rem"
                  color={embossBlock.clientName ? "black" : "gray.400"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {clients.find((o) => o._id === embossBlock.clientName)?.clientName ||
                      embossBlock.clientLabel ||
                      "Select Client Name"}
                  </Text>
                </MenuButton>
                <Portal>
                  <MenuList p={2} zIndex={1600} maxH="300px" overflowY="auto" minW="260px"
                    sx={{ "&::-webkit-scrollbar": { width: "4px" }, "&::-webkit-scrollbar-thumb": { background: "#CBD5E0", borderRadius: "10px" } }}
                  >
                    {dropdownsLoading ? (
                      <Flex justify="center" align="center" py={4}>
                        <Spinner size="xs" color="#275B9B" me={2} />
                        <Text fontSize="xs" color="gray.500">Loading...</Text>
                      </Flex>
                    ) : (
                      <>
                    <Input
                      ref={clientSearchRef}
                      placeholder="Search client..."
                      size="xs" mb={2} borderRadius="md"
                      value={clientSearch}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setClientSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowDown") {
                          e.preventDefault(); e.stopPropagation();
                          if (filteredClients.length > 0) clientItemRefs.current[0]?.focus();
                        } else if (e.key === "Enter") {
                          if (filteredClients.length > 0) {
                            setEmbossBlock({ ...embossBlock, clientName: filteredClients[0]._id });
                            setClientMenuOpen(false); setClientSearch("");
                          }
                        }
                      }}
                    />
                    {filteredClients.length === 0 && clientSearch && (
                      <Box p={2}><Text fontSize="xs" color="gray.500">No clients found</Text></Box>
                    )}
                    {filteredClients.map((c, index) => (
                      <MenuItem
                        key={c._id}
                        ref={(el) => (clientItemRefs.current[index] = el)}
                        fontSize="xs" borderRadius="sm"
                        bg={c._id === embossBlock.clientName ? "blue.50" : undefined}
                        fontWeight={c._id === embossBlock.clientName ? "semibold" : "normal"}
                        color={c._id === embossBlock.clientName ? "blue.700" : "inherit"}
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => { setEmbossBlock({ ...embossBlock, clientName: c._id }); setClientMenuOpen(false); setClientSearch(""); }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setEmbossBlock({ ...embossBlock, clientName: c._id });
                            setClientMenuOpen(false); setClientSearch("");
                          }
                          else if (e.key === "ArrowDown") { e.preventDefault(); if (index < filteredClients.length - 1) clientItemRefs.current[index + 1]?.focus(); }
                          else if (e.key === "ArrowUp") { e.preventDefault(); if (index === 0) clientSearchRef.current?.focus(); else clientItemRefs.current[index - 1]?.focus(); }
                        }}
                      >
                        {c.clientName}
                      </MenuItem>
                    ))}
                      </>
                    )}
                  </MenuList>
                </Portal>
              </Menu>
              {mergedErrors.clientName && (<FormErrorMessage>{mergedErrors.clientName}</FormErrorMessage>)}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.toolCode}>
              <CustomFormLabel>Tool Code</CustomFormLabel>
              <CustomInput
                placeholder="Enter Tool Code"
                value={embossBlock.toolCode}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    toolCode: e.target.value,
                  })
                }
                collection={"embossBlock"}
                validationField={"toolCode"}
                validationValue={embossBlock.toolCode}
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
                value={embossBlock.toolName}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    toolName: e.target.value,
                  })
                }
                collection={"embossBlock"}
                validationField={"toolName"}
                validationValue={embossBlock.toolName}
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
                value={embossBlock.artWorkNumber || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => setEmbossBlock({ ...embossBlock, artWorkNumber: e.target.value })}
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
                  color={embossBlock.vendorName ? "black" : "gray.400"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {vendors.find((o) => o._id === embossBlock.vendorName)?.vendorName ||
                      embossBlock.vendorLabel ||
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
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          e.stopPropagation();
                          if (filteredVendors.length > 0) {
                            itemRefs.current[0]?.focus();
                          }
                        } else if (e.key === "Enter") {
                          if (filteredVendors.length > 0) {
                            setEmbossBlock({ ...embossBlock, vendorName: filteredVendors[0]._id });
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
                        bg={v._id === embossBlock.vendorName ? "blue.50" : undefined}
                        fontWeight={v._id === embossBlock.vendorName ? "semibold" : "normal"}
                        color={v._id === embossBlock.vendorName ? "blue.700" : "inherit"}
                        _hover={{ bg: "#275B9B", color: "white" }}
                        _focus={{ bg: "#275B9B", color: "white" }}
                        onClick={() => {
                          setEmbossBlock({ ...embossBlock, vendorName: v._id });
                          setVendorMenuOpen(false);
                          setVendorSearch("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setEmbossBlock({ ...embossBlock, vendorName: v._id });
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
                try {
                  const response = await vendorService.getAll();
                  if (response.status === true) {
                    const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
                    setVendors(Array.isArray(respData) ? respData : []);
                  }
                } catch (error) {
                  console.error("Error fetching vendors after success:", error);
                }
                setIsVendorOpen(false);
              }}
            />
            <FormControl isRequired isInvalid={mergedErrors.totalUps}>
              <CustomFormLabel>Total Ups</CustomFormLabel>
              <CustomInput
                placeholder="Enter Total Ups"
                value={embossBlock.totalUps}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    totalUps: e.target.value.replace(/[^0-9]/g, ""),
                  })
                }
                collection={"embossBlock"}
                validationField={"totalUps"}
                validationValue={embossBlock.totalUps}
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
                value={embossBlock.jobCardNo}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    jobCardNo: e.target.value,
                  })
                }
                collection={"embossBlock"}
                validationField={"jobCardNo"}
                validationValue={embossBlock.jobCardNo}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.jobCardNo && (
                <FormErrorMessage>{mergedErrors.jobCardNo}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.ref}>
              <CustomFormLabel>Ref.</CustomFormLabel>
              <CustomInput
                placeholder="Enter Ref."
                value={embossBlock.ref}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    ref: e.target.value,
                  })
                }
                collection={"embossBlock"}
                validationField={"ref"}
                validationValue={embossBlock.ref}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.ref && (
                <FormErrorMessage>{mergedErrors.ref}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.remark}>
              <CustomFormLabel>Remark</CustomFormLabel>
              <CustomInput
                placeholder="Enter Remark"
                value={embossBlock.remark}
                isReadOnly={isReadOnly}
                onChange={(e) =>
                  setEmbossBlock({
                    ...embossBlock,
                    remark: e.target.value,
                  })
                }
                collection={"embossBlock"}
                validationField={"remark"}
                validationValue={embossBlock.remark}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.remark && (
                <FormErrorMessage>{mergedErrors.remark}</FormErrorMessage>
              )}
            </FormControl>
            <StatusSelect
              formData={embossBlock}
              setFormData={setEmbossBlock}
              errors={mergedErrors}
              isReadOnly={isReadOnly}
            />
            {id && (
              <CreatedInfoFields
                createdAt={embossBlock.createdAt}
                createdBy={embossBlock.createdBy}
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
                {id ? "Update Emboss Block" : "Create Emboss Block +"}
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
