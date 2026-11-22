import { vendorService, machineService } from "../../../api/services";
import { useEffect, useState, useCallback } from "react";
import {
  FormControl,
  FormErrorMessage,
  Modal,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Box,
  Image,
  IconButton,
  Flex,
  Spinner,
  Text,
  InputGroup,
  InputRightElement,
} from "@chakra-ui/react";
import { useCustomToast, useGSTVerification, useLocationCascade, usePincodeLookup } from "../../../hooks";
import { BiRefresh, BiCheck } from "react-icons/bi";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSelect from "../forms/CustomSelect";
import CustomCombobox from "../forms/CustomCombobox";
import { EMOJI, EMAIL, PHONE, PHONE_MESSAGE, PERSON_NAME, PINCODE, PINCODE_MESSAGE, gstPanIssues } from "../../../utils/partyValidation";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../forms/CustomButton";

// Helper to check if country is India
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";

export default function CustomVendorModel({ isOpen, onClose, onSuccess }) {
  const [vendor, setVendor] = useState({
    status: "1",
    country: { name: "India", iso2: "IN" },
  });
  const [errors, setErrors] = useState({});
  const [machines, setMachines] = useState([]);
  const [isDetailsVisible, setIsDetailsVisible] = useState(false);
  const { showSuccess, showError } = useCustomToast();

  // Location Cascading Hook (single address)
  const {
    countries,
    states,
    setStates,
    cities,
    setCities,
  } = useLocationCascade({
    selectedCountry: vendor.country,
    selectedState: vendor.state,
    onCountryChange: (country) => setVendor(prev => ({ ...prev, country, state: null, city: null })),
    onStateChange: (state) => setVendor(prev => ({ ...prev, state, city: null })),
    onCityChange: (city) => setVendor(prev => ({ ...prev, city })),
  });

  const { isPincodeLoading, setManualFallback, handlePincodeChange } = usePincodeLookup();
  const [pincodeHelpMessage, setPincodeHelpMessage] = useState("");

  // GST Verification Handler
  const handleGSTSuccess = useCallback((gstData, extractedData) => {
    const { legalName, tradeName, address, pincode, country, state, city, district, states: extractedStates, cities: extractedCities } = extractedData;

    setVendor((prev) => ({
      ...prev,
      vendorName: legalName || prev.vendorName,
      mailingName: tradeName || legalName || prev.mailingName,
      officeAddress: address || prev.officeAddress,
      dist: district || prev.dist,
      pincode: pincode || prev.pincode,
      country: country || prev.country,
      state: state || prev.state,
      city: city || prev.city,
      pan: vendor.gstNo?.substring(2, 12) || prev.pan,
    }));

    if (extractedStates && extractedStates.length > 0) {
      setStates(extractedStates);
    }
    if (extractedCities && extractedCities.length > 0) {
      setCities(extractedCities);
    }
    setManualFallback("vendor", false);
    setPincodeHelpMessage("");

    showSuccess("Verified", "GST Verified Successfully!");
    setIsDetailsVisible(true);
  }, [vendor.gstNo, showSuccess, setStates, setCities, setManualFallback]);

  // GST Verification Hook
  const {
    captchaData,
    captchaInput,
    setCaptchaInput,
    isVerifying,
    isCaptchaLoading,
    fetchCaptcha,
    verifyGST: handleVerifyGST,
    handleSkip: gstSkip,
  } = useGSTVerification({
    gstNo: vendor.gstNo,
    onSuccess: handleGSTSuccess,
    onError: (msg) => showError(msg),
    autoFillLocation: true,
    countries: countries,
  });

  const handleSkip = () => {
    gstSkip();
    setIsDetailsVisible(true);
  };

  // Fetch captcha and next auto-generated code when modal opens
  useEffect(() => {
    if (isOpen) {
      if (!vendor.vendorCode) {
        vendorService.getNextCode().then((res) => {
          const nextCode = res?.data?.data?.vendorCode || res?.data?.vendorCode;
          if (nextCode) {
            setVendor((prev) => ({ ...prev, vendorCode: nextCode }));
          }
        }).catch(() => { });
      }
      if (!isDetailsVisible) {
        fetchCaptcha();
      }
      /* Fetch active machines for the dropdown */
      machineService.getAll({ status: 1, limit: 1000 }).then((res) => {
        if (res.status === true) {
          const list = res.data?.data || res.data || [];
          setMachines(list);
        }
      }).catch((err) => console.error("Error fetching machines:", err));
    }
  }, [isOpen, isDetailsVisible, fetchCaptcha]);

  const validate = () => {
    let newErrors = {};
    const text = (value) => String(value ?? "").trim();
    const phoneIssue = (value) => (PHONE.test(text(value)) ? "" : PHONE_MESSAGE);

    if (!text(vendor.vendorCode)) {
      newErrors.vendorCode = "Vendor ID is required.";
    }

    const vendorName = text(vendor.vendorName);
    if (!vendorName) {
      newErrors.vendorName = "Vendor Name is required.";
    } else if (vendorName.length > 50) {
      newErrors.vendorName = "Maximum 50 characters allowed.";
    } else if (EMOJI.test(vendorName)) {
      newErrors.vendorName = "Emojis are not allowed.";
    }

    const mailingName = text(vendor.mailingName);
    if (!mailingName) {
      newErrors.mailingName = "Mailing Name is required.";
    } else if (EMOJI.test(mailingName)) {
      newErrors.mailingName = "Emojis are not allowed.";
    }

    if (!text(vendor.phoneNo)) {
      newErrors.phoneNo = "Phone No. is required.";
    } else if (phoneIssue(vendor.phoneNo)) {
      newErrors.phoneNo = phoneIssue(vendor.phoneNo);
    }

    if (!text(vendor.officeAddress)) {
      newErrors.officeAddress = "Office Address is required.";
    } else if (EMOJI.test(vendor.officeAddress)) {
      newErrors.officeAddress = "Emojis are not allowed.";
    }
    if (EMOJI.test(vendor.factoryAddress || "")) {
      newErrors.factoryAddress = "Emojis are not allowed.";
    }
    if (!vendor.country) {
      newErrors.country = "Country is required.";
    }
    // State, City and Pincode are required for India only (other countries may leave them empty)
    if (isIndia(vendor.country)) {
      if (!vendor.state) {
        newErrors.state = "State is required.";
      }
      if (!vendor.city) {
        newErrors.city = "City is required.";
      }
      if (!text(vendor.pincode)) {
        newErrors.pincode = "Pincode is required.";
      } else if (!PINCODE.test(text(vendor.pincode))) {
        newErrors.pincode = PINCODE_MESSAGE;
      }
    }

    // GST No and PAN: format, the GST's last character, and the PAN must be the one inside the GST No
    const issues = gstPanIssues(vendor.gstNo, vendor.pan);
    if (issues.gstNo) newErrors.gstNo = issues.gstNo;
    if (issues.pan) newErrors.pan = issues.pan;

    if (!PERSON_NAME.test(text(vendor.concernPersonName))) {
      newErrors.concernPersonName = "Concern Person Name takes letters and . , & ( ) ' / - only.";
    }

    if (!text(vendor.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    } else if (phoneIssue(vendor.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = phoneIssue(vendor.concernPersonPhoneNo);
    }

    const paymentTerms = text(vendor.paymentTerms);
    if (!paymentTerms) {
      newErrors.paymentTerms = "Payment Terms is required.";
    } else if (paymentTerms.length > 50) {
      newErrors.paymentTerms = "Maximum 50 characters allowed.";
    } else if (EMOJI.test(paymentTerms)) {
      newErrors.paymentTerms = "Emojis are not allowed.";
    }

    if (!text(vendor.email)) {
      newErrors.email = "Email is required.";
    } else if (!EMAIL.test(text(vendor.email))) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (text(vendor.concernPersonEmail) && !EMAIL.test(text(vendor.concernPersonEmail))) {
      newErrors.concernPersonEmail = "Please enter a valid email address.";
    }

    // Website validation - (optional) - must be valid URL
    const website = text(vendor.website);
    if (website) {
      if (website.length > 250) {
        newErrors.website = "URL must not exceed 250 characters.";
      } else {
        try {
          new URL(website);
        } catch {
          newErrors.website = "Enter a valid URL (e.g., https://example.com).";
        }
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const clearError = (name) => setErrors((prev) => (prev[name] ? { ...prev, [name]: "" } : prev));

  // Set one box and clear its red message (the person is correcting it)
  const setField = (name, value) => {
    setVendor((prev) => ({ ...prev, [name]: value }));
    clearError(name);
  };

  const handleChange = (name, value) => {
    let updates = { [name]: value };

    if (name === "country") {
      updates.state = null;
      updates.city = null;
      updates.dist = "";
      updates.pincode = "";
    } else if (name === "state") {
      // The pincode typed stays: a pincode the lookup does not know is typed first, then the state is chosen
      updates.city = null;
      updates.dist = "";
    }

    setVendor((prev) => ({
      ...prev,
      ...updates,
    }));
    clearError(name);
  };

  const create = async () => {
    if (!validate()) return;
    try {
      // Spaces trimmed; the server keeps Office Address as the address and the places' names only
      const { address: _address, dist: _dist, ...rest } = vendor;
      const trim = (v) => (typeof v === "string" ? v.trim() : v);
      const response = await vendorService.create({
        ...rest,
        vendorName: trim(vendor.vendorName),
        mailingName: trim(vendor.mailingName),
        officeAddress: trim(vendor.officeAddress),
        factoryAddress: trim(vendor.factoryAddress),
        phoneNo: trim(vendor.phoneNo),
        concernPersonName: trim(vendor.concernPersonName),
        concernPersonPhoneNo: trim(vendor.concernPersonPhoneNo),
        paymentTerms: trim(vendor.paymentTerms),
        website: trim(vendor.website),
        email: String(vendor.email || "").trim().toLowerCase(),
        concernPersonEmail: String(vendor.concernPersonEmail || "").trim().toLowerCase(),
        gstNo: String(vendor.gstNo || "").trim().toUpperCase(),
        pan: String(vendor.pan || "").trim().toUpperCase(),
        status: Number(vendor.status),
      });
      if (response.status === true) {
        setVendor({ status: "1" });
        setErrors({});
        setIsDetailsVisible(false);
        onClose();
        if (onSuccess) onSuccess();
      } else {
        const errorMsg = typeof response.message === 'string' ? response.message : JSON.stringify(response.message || "Failed to create vendor.");
        // A GST No another supplier or vendor already has is a mistake in that box: shown under it, not as a toast
        if (/^GSTIN .* is already /.test(errorMsg)) setErrors((prev) => ({ ...prev, gstNo: errorMsg }));
        else showError(errorMsg);
      }
    } catch (error) {
      console.error("Error creating vendor:", error);
      const message = String(error?.message || "");
      if (/^GSTIN .* is already /.test(message)) setErrors((prev) => ({ ...prev, gstNo: message }));
      else showError(message || "An error occurred while creating the vendor.");
    }
  };
  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} size="5xl" closeOnOverlayClick={false}>
        <ModalOverlay />
        <ModalContent p={0}>
          <ModalHeader fontSize={"md"}>Add New Vendor</ModalHeader>
          <FormLayout>
            <SectionLayout>
              <SimpleGrid
                columns={{ base: 1, md: 3 }}
                spacingX={4}
                spacingY={2}
                w="100%"
              >
                <FormControl isInvalid={errors.gstNo}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">
                    GST No
                  </CustomFormLabel>
                  <Flex h={{ md: "3.5rem" }} align="center">
                    <CustomInput
                      placeholder="Enter GST No"
                      value={vendor.gstNo}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        if (val.length <= 15) {
                          const updates = { gstNo: val };
                          if (val.length >= 12) {
                            updates.pan = val.substring(2, 12);
                          }
                          setVendor((prev) => ({
                            ...prev,
                            ...updates,
                          }));
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.gstNo;
                            delete next.pan;
                            return next;
                          });
                        }
                      }}
                      onFocus={() => {
                        if (!captchaData && !isDetailsVisible) {
                          fetchCaptcha();
                        }
                      }}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </Flex>
                  {errors.gstNo && (
                    <Text color="red" fontSize="12px" mt="-14px">
                      {errors.gstNo}
                    </Text>
                  )}
                </FormControl>

                {!isDetailsVisible && (
                  <FormControl isInvalid={errors.captchaInput}>
                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">
                      Captcha
                    </CustomFormLabel>
                    <Flex align="center" gap={2} h={{ md: "3.5rem" }}>
                      <Box
                        bg="white"
                        p={1}
                        borderRadius="md"
                        border="1px solid #E2E8F0"
                        minW="130px"
                        h="3.2rem"
                        display="flex"
                        alignItems="center"
                        justifyContent="center"
                      >
                        {isCaptchaLoading ? (
                          <Spinner size="sm" color="blue.500" />
                        ) : captchaData?.image ? (
                          <Image
                            src={captchaData.image}
                            alt="captcha"
                            h="3rem"
                            w="auto"
                          />
                        ) : (
                          <Text fontSize="xs" color="gray.500">
                            No Captcha
                          </Text>
                        )}
                      </Box>
                      {captchaData && (
                        <>
                          <IconButton
                            icon={<BiRefresh />}
                            size="xs"
                            onClick={fetchCaptcha}
                            aria-label="Refresh Captcha"
                            isLoading={isCaptchaLoading}
                          />
                          <Box position="relative" w="180px" minW="150px" flexShrink={0}>
                            <CustomInput
                              placeholder="Enter Captcha"
                              value={captchaInput}
                              onChange={(e) => {
                                setCaptchaInput(e.target.value.toUpperCase());
                                setErrors((prev) => {
                                  const next = { ...prev };
                                  delete next.captchaInput;
                                  return next;
                                });
                              }}
                              w="100%"
                              maxLength={6}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.captchaInput && (
                              <Text color="red" fontSize="12px" position="absolute" top="100%" left="0" mt="2px" whiteSpace="nowrap">
                                {errors.captchaInput}
                              </Text>
                            )}
                          </Box>
                          <CustomButton
                            size="xs"
                            h="1.5rem"
                            minW="80px"
                            flexShrink={0}
                            onClick={handleVerifyGST}
                            isLoading={isVerifying}
                            leftIcon={<BiCheck />}
                          >
                            Verify
                          </CustomButton>
                        </>
                      )}
                      <CustomButton
                        size="xs"
                        h="1.5rem"
                        minW="80px"
                        variant="outline"
                        onClick={handleSkip}
                      >
                        Skip
                      </CustomButton>
                    </Flex>

                  </FormControl>
                )}
              </SimpleGrid>
            </SectionLayout>

            {isDetailsVisible && (
              <>
                <SectionLayout>
                  <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
                    <FormControl isRequired isInvalid={errors.vendorCode}>
                      <CustomFormLabel>Vendor ID</CustomFormLabel>
                      <CustomInput
                        placeholder="Auto-generated Vendor ID"
                        value={vendor.vendorCode}
                        isReadOnly={true}
                        isDisabled={true}
                      />
                      {errors.vendorCode && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.vendorCode}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.vendorName}>
                      <CustomFormLabel>Vendor Name</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Vendor Name"
                        value={vendor.vendorName}
                        onChange={(e) => setField("vendorName", e.target.value)}

                      />
                      {errors.vendorName && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.vendorName}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.mailingName}>
                      <CustomFormLabel>Mailing Name</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Mailing Name"
                        value={vendor.mailingName}
                        onChange={(e) => setField("mailingName", e.target.value)}

                      />
                      {errors.mailingName && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.mailingName}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.phoneNo}>
                      <CustomFormLabel>Phone No.</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Phone No."
                        value={vendor.phoneNo}
                        onChange={(e) => setField("phoneNo", e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 20))}

                      />
                      {errors.phoneNo && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.phoneNo}</FormErrorMessage>
                      )}
                    </FormControl>
                  </SimpleGrid>
                </SectionLayout>
                <SectionLayout>
                  <SimpleGrid
                    columns={{ base: 1, md: 3 }}
                    mt={4}
                    spacing={4}
                    w="100%"
                  >
                    <FormControl isRequired isInvalid={errors.officeAddress}>
                      <CustomFormLabel>Office Address</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Office Address"
                        value={vendor.officeAddress}
                        onChange={(e) => setField("officeAddress", e.target.value.slice(0, 100))}
                      />
                      {errors.officeAddress && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeAddress}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isInvalid={errors.factoryAddress}>
                      <CustomFormLabel>Factory Address</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Factory Address"
                        value={vendor.factoryAddress}
                        onChange={(e) => setField("factoryAddress", e.target.value.slice(0, 100))}
                      />
                      {errors.factoryAddress && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryAddress}</FormErrorMessage>
                      )}
                    </FormControl>
                  </SimpleGrid>
                </SectionLayout>
                <SectionLayout>
                  <SimpleGrid
                    columns={{ base: 1, md: 4 }}
                    mt={4}
                    spacing={4}
                    w="100%"
                  >
                    <FormControl isRequired isInvalid={errors.country}>
                      <CustomFormLabel>Country</CustomFormLabel>
                      <CustomSelect
                        placeholder="Select Country"
                        value={vendor.country?.iso2 || ""}
                        isSearchable
                        onChange={(e) => {
                          const selected = countries.find(
                            (c) => c.iso2 === e.target.value
                          );
                          handleChange("country", selected || null);
                        }}
                      >
                        {countries?.map((o) => (
                          <option key={o.iso2} value={o.iso2}>
                            {o.name}
                          </option>
                        ))}
                      </CustomSelect>
                      {errors.country && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.country}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.pincode}>
                      <CustomFormLabel>Pincode</CustomFormLabel>
                      <InputGroup>
                        <CustomInput
                          placeholder="Enter Pincode"
                          value={vendor.pincode || ""}
                          onChange={(e) => {
                            const value = e.target.value.replace(/\D/g, "").slice(0, 6);
                            setVendor((prev) => ({
                              ...prev,
                              pincode: value,
                            }));
                            if (errors.pincode) {
                              setErrors((prev) => ({ ...prev, pincode: "" }));
                            }

                            handlePincodeChange(value, states, {
                              key: "vendor",
                              onClear: () => {
                                setVendor((prev) => ({
                                  ...prev,
                                  state: null,
                                  city: null,
                                  dist: "",
                                }));
                                setCities([]);
                              },
                              onSuccess: ({ state, district, cities: pincodeCities }) => {
                                setPincodeHelpMessage("");
                                const indiaCountry = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                setCities(pincodeCities || []);
                                setVendor((prev) => ({
                                  ...prev,
                                  country: prev.country || indiaCountry,
                                  state: state || prev.state,
                                  dist: district || "",
                                  city: null,
                                }));
                                if (errors.pincode) {
                                  setErrors((prev) => ({ ...prev, pincode: "" }));
                                }
                                if (errors.state) {
                                  setErrors((prev) => ({ ...prev, state: "" }));
                                }
                                if (errors.country) {
                                  setErrors((prev) => ({ ...prev, country: "" }));
                                }
                              },
                              onNotFound: ({ message }) => {
                                setPincodeHelpMessage(message);
                                setCities([]);
                              },
                              onError: (msg, { isManualFallback }) => {
                                if (!isManualFallback) {
                                  setErrors((prev) => ({ ...prev, pincode: msg }));
                                } else {
                                  setPincodeHelpMessage(msg);
                                }
                                setCities([]);
                              },
                            });
                          }}
                          maxLength={6}
                        />
                        {isPincodeLoading("vendor") && (
                          <InputRightElement h="100%" pr={2}>
                            <Spinner size="xs" color="blue.500" />
                          </InputRightElement>
                        )}
                      </InputGroup>
                      {pincodeHelpMessage && (
                        <Text fontSize="11px" color="orange.600" mt={1}>
                          {pincodeHelpMessage}
                        </Text>
                      )}
                      {errors.pincode && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.pincode}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.state}>
                      <CustomFormLabel>State</CustomFormLabel>
                      <CustomSelect
                        placeholder="Select State"
                        value={vendor.state?.iso2 || ""}
                        isDisabled={!vendor.country}
                        isSearchable
                        onChange={(e) => {
                          const selected = states.find(
                            (s) => s.iso2 === e.target.value
                          );
                          handleChange("state", selected || null);
                        }}
                      >
                        {states?.map((o) => (
                          <option key={`${o.iso2}-${o.name}`} value={o.iso2}>
                            {o.name}
                          </option>
                        ))}
                      </CustomSelect>
                      {errors.state && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.state}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.city}>
                      <CustomFormLabel>City</CustomFormLabel>
                      <CustomCombobox
                        placeholder="Select or enter City"
                        value={vendor.city?.name || (typeof vendor.city === "string" ? vendor.city : (vendor.city?.id || ""))}
                        options={cities || []}
                        isDisabled={!vendor.state && isIndia(vendor.country)}
                        onChange={(val) => {
                          if (!val) {
                            handleChange("city", null);
                            return;
                          }
                          if (typeof val === "object") {
                            handleChange("city", val);
                          } else {
                            const selectedCity = (cities || []).find(
                              (c) => String(c.id).toLowerCase() === val.toLowerCase() || (c.name || "").toLowerCase() === val.toLowerCase()
                            );
                            handleChange("city", selectedCity || { id: val, name: val });
                          }
                        }}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.city && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.city}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.email}>
                      <CustomFormLabel>Email</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Email"
                        type="email"
                        value={vendor.email}
                        onChange={(e) => setField("email", e.target.value)}

                      />
                      {errors.email && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.email}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isInvalid={errors.website}>
                      <CustomFormLabel>Website</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Website (e.g., https://example.com)"
                        type="url"
                        value={vendor.website}
                        onChange={(e) => setField("website", e.target.value)}
                      />
                      {errors.website && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.website}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isInvalid={errors.pan}>
                      <CustomFormLabel>PAN</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter PAN"
                        value={vendor.pan}
                        onChange={(e) => setField("pan", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))}
                      />
                      {errors.pan && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.pan}</FormErrorMessage>
                      )}
                    </FormControl>
                  </SimpleGrid>
                </SectionLayout>
                <SectionLayout>
                  <SimpleGrid columns={{ base: 1, md: 4 }} mt={4} spacing={4} w="100%">
                    <FormControl isInvalid={errors.concernPersonName}>
                      <CustomFormLabel>Concern Person Name</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Concern Person Name"
                        value={vendor.concernPersonName}
                        onChange={(e) => setField("concernPersonName", e.target.value.slice(0, 50))}

                      />
                      {errors.concernPersonName && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.concernPersonName}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.concernPersonPhoneNo}>
                      <CustomFormLabel>Concern Person Phone No</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Concern Person Phone No"
                        value={vendor.concernPersonPhoneNo}
                        onChange={(e) => setField("concernPersonPhoneNo", e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 20))}

                      />
                      {errors.concernPersonPhoneNo && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.concernPersonPhoneNo}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isInvalid={errors.concernPersonEmail}>
                      <CustomFormLabel>Concern Person Email</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Concern Person Email"
                        type="email"
                        value={vendor.concernPersonEmail}
                        onChange={(e) => setField("concernPersonEmail", e.target.value)}

                      />
                      {errors.concernPersonEmail && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.concernPersonEmail}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isRequired isInvalid={errors.paymentTerms}>
                      <CustomFormLabel>Payment Terms</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Payment Terms"
                        value={vendor.paymentTerms}
                        onChange={(e) => setField("paymentTerms", e.target.value)}

                      />
                      {errors.paymentTerms && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.paymentTerms}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl isInvalid={errors.machineId}>
                      <CustomFormLabel>Machine</CustomFormLabel>
                      <CustomSelect
                        placeholder="Select Machine"
                        value={vendor.machineId || ""}
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            machineId: e.target.value || "",
                          })
                        }
                      >
                        {machines?.map((m) => (
                          <option key={m._id} value={m._id}>
                            {m.machineName}
                          </option>
                        ))}
                      </CustomSelect>
                      {errors.machineId && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                          {errors.machineId}
                        </FormErrorMessage>
                      )}
                    </FormControl>
                  </SimpleGrid>
                </SectionLayout>
              </>
            )}
            <ButtonsLayout>
              <CustomButton
                onClick={create}
                size="sm"
                style={{ height: "1.75rem", fontSize: "0.75rem", minWidth: "100px" }}
              >
                Create Vendor +
              </CustomButton>
              <CustomButton
                designType={3}
                ml={3}
                onClick={onClose}
                size="sm"
                style={{ height: "1.75rem", fontSize: "0.75rem", minWidth: "80px" }}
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
