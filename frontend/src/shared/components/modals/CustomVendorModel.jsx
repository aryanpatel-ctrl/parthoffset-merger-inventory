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
import StatusSelect from "../../../Admin/components/StatusSelect";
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

  const { isPincodeLoading, isManualFallback, setManualFallback, handlePincodeChange } = usePincodeLookup();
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

    // Regex patterns
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex =
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+!-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    // Only pictures (emoji) are refused: a curly apostrophe, a dash or an ellipsis from a phone is an ordinary character
    const emojiRegex = /\p{Extended_Pictographic}/u;

    // Safely coerce and trim all string inputs
    const vendorCode = String(vendor.vendorCode || "").trim();
    const vendorName = String(vendor.vendorName || "").trim();
    const mailingName = String(vendor.mailingName || "").trim();
    const phoneNo = String(vendor.phoneNo || "").trim();
    const officeAddress = String(vendor.officeAddress || "").trim();
    const pincode = String(vendor.pincode || "").trim();
    const pan = String(vendor.pan || "").trim();
    const gstNo = String(vendor.gstNo || "").trim();
    const concernPersonName = String(vendor.concernPersonName || "").trim();
    const concernPersonPhoneNo = String(vendor.concernPersonPhoneNo || "").trim();
    const paymentTerms = String(vendor.paymentTerms || "").trim();
    const email = String(vendor.email || "").trim();
    const concernPersonEmail = String(vendor.concernPersonEmail || "").trim();
    const website = String(vendor.website || "").trim();

    if (!vendorCode) {
      newErrors.vendorCode = "Vendor ID is required.";
    }

    // Vendor Name - Required, Min: 1, Max: 50, No Emojis
    if (!vendorName) {
      newErrors.vendorName = "Vendor Name is required.";
    } else if (vendorName.length < 1) {
      newErrors.vendorName = "Minimum 1 character required.";
    } else if (vendorName.length > 50) {
      newErrors.vendorName = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(vendorName)) {
      newErrors.vendorName = "Emojis are not allowed.";
    }

    if (!mailingName) {
      newErrors.mailingName = "Mailing Name is required.";
    }

    if (!phoneNo) {
      newErrors.phoneNo = "Phone Number is required.";
    } else if (!/^[0-9+\s]+$/.test(phoneNo)) {
      newErrors.phoneNo = "Phone Number must be numeric, '+', and spaces only.";
    } else if (phoneNo.length < 10) {
      newErrors.phoneNo = "Enter Valid Phone No.";
    }

    if (!officeAddress) {
      newErrors.officeAddress = "Office Address is required.";
    }
    if (!vendor.country) {
      newErrors.country = "Country is required.";
    }
    if (!vendor.state) {
      newErrors.state = "State is required.";
    }
    // City and Pincode only required for India
    if (isIndia(vendor.country)) {
      if (!vendor.city) {
        newErrors.city = "City is required.";
      }
      if (!pincode) {
        newErrors.pincode = "Pincode is required.";
      } else if (!/^\d{6}$/.test(pincode)) {
        newErrors.pincode = "Pincode must be exactly 6 digits.";
      }
    }

    // PAN is optional, but if provided must be valid
    if (pan && !panRegex.test(pan)) {
      newErrors.pan = "Invalid PAN format (e.g., ABCDE1234F).";
    }

    // GST is optional, but if provided must be valid
    if (gstNo) {
      if (gstNo.length !== 15) {
        newErrors.gstNo = "GST No must be exactly 15 characters.";
      } else if (!gstRegex.test(gstNo)) {
        newErrors.gstNo = "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
      }
    }

    const nameRegex = /^[a-zA-Z\s]*$/;
    if (concernPersonName && !nameRegex.test(concernPersonName)) {
      newErrors.concernPersonName =
        "Concern Person Name should not allow symbols and numbers.";
    }

    if (!concernPersonPhoneNo) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    } else if (concernPersonPhoneNo.length < 10) {
      newErrors.concernPersonPhoneNo = "Enter Valid Phone No.";
    }

    if (!paymentTerms) {
      newErrors.paymentTerms = "Payment Terms is required.";
    }

    if (!email) {
      newErrors.email = "Email is required.";
    } else if (!emailRegex.test(email)) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (concernPersonEmail && !emailRegex.test(concernPersonEmail)) {
      newErrors.concernPersonEmail = "Please enter a valid email address.";
    }

    // Website validation - (optional) - must be valid URL
    if (website) {
      if (website.length > 250) {
        newErrors.website = "URL must not exceed 250 characters.";
      } else {
        try {
          new URL(website);
        } catch {
          newErrors.website = "Enter a valid URL (e.g., https://example.com)";
        }
      }
    }

    if (!vendor.status) {
      newErrors.status = "Status is required.";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleChange = (name, value) => {
    let updates = { [name]: value };

    if (name === "country") {
      updates.state = null;
      updates.city = null;
      updates.dist = "";
      updates.pincode = "";
    } else if (name === "state") {
      updates.city = null;
      updates.dist = "";
      updates.pincode = "";
    }

    setVendor((prev) => ({
      ...prev,
      ...updates,
    }));
  };

  const create = async () => {
    if (!validate()) return;
    try {
      const response = await vendorService.create(vendor);
      if (response.status === true) {
        setVendor({ status: "1" });
        setErrors({});
        setIsDetailsVisible(false);
        onClose();
        if (onSuccess) onSuccess();
      } else {
        const errorMsg = typeof response.message === 'string' ? response.message : JSON.stringify(response.message || "Failed to create vendor.");
        showError(errorMsg);
      }
    } catch (error) {
      console.error("Error creating vendor:", error);
      showError("An error occurred while creating the vendor.");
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
                          } else {
                            updates.pan = "";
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
                      collection={"vendor"}
                      validationField={"gstNo"}
                      validationValue={vendor.gstNo}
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
                        collection={"vendor"}
                        validationField={"vendorCode"}
                        validationValue={vendor.vendorCode}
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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            vendorName: e.target.value,
                          })
                        }
                        collection={"vendor"}
                        validationField={"vendorName"}
                        validationValue={vendor.vendorName}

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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            mailingName: e.target.value,
                          })
                        }
                        collection={"vendor"}
                        validationField={"mailingName"}
                        validationValue={vendor.mailingName}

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
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9+\s]/g, "");
                          if (val.length <= 15) {
                            setVendor({
                              ...vendor,
                              phoneNo: val,
                            });
                          }
                        }}
                        collection={"vendor"}
                        validationField={"phoneNo"}
                        validationValue={vendor.phoneNo}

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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            officeAddress: e.target.value,
                          })
                        }
                        collection={"vendor"}
                      />
                      {errors.officeAddress && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeAddress}</FormErrorMessage>
                      )}
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Factory Address</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Factory Address"
                        value={vendor.factoryAddress}
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            factoryAddress: e.target.value,
                          })
                        }
                        collection={"vendor"}
                      />
                    </FormControl>
                    <FormControl isInvalid={errors.address}>
                      <CustomFormLabel>Address</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Address"
                        as="textarea"
                        value={vendor.address}
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            address: e.target.value,
                          })
                        }
                        collection={"vendor"}
                        validationField={"address"}
                        validationValue={vendor.address}
                      />
                      {errors.address && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.address}</FormErrorMessage>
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
                          collection={"vendor"}
                          validationField={"pincode"}
                          validationValue={vendor.pincode}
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
                    <FormControl isRequired isInvalid={errors.state}>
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
                        isDisabled={!vendor.state}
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
                        onChange={(e) => {
                          setVendor({
                            ...vendor,
                            email: e.target.value,
                          });
                          if (errors.email) {
                            setErrors({ ...errors, email: "" });
                          }
                        }}
                        collection={"vendor"}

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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            website: e.target.value,
                          })
                        }
                        collection={"vendor"}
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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            pan: e.target.value,
                          })
                        }
                        collection={"vendor"}
                        validationField={"pan"}
                        validationValue={vendor.pan}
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
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                          setVendor({
                            ...vendor,
                            concernPersonName: val,
                          });
                          if (errors.concernPersonName) {
                            setErrors({ ...errors, concernPersonName: "" });
                          }
                        }}
                        collection={"vendor"}
                        validationField={"concernPersonName"}
                        validationValue={vendor.concernPersonName}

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
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9+\s]/g, "");
                          if (val.length <= 15) {
                            setVendor({
                              ...vendor,
                              concernPersonPhoneNo: val,
                            });
                            if (errors.concernPersonPhoneNo) {
                              setErrors({ ...errors, concernPersonPhoneNo: "" });
                            }
                          }
                        }}
                        collection={"vendor"}
                        validationField={"concernPersonPhoneNo"}
                        validationValue={vendor.concernPersonPhoneNo}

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
                        onChange={(e) => {
                          setVendor({
                            ...vendor,
                            concernPersonEmail: e.target.value,
                          });
                          if (errors.concernPersonEmail) {
                            setErrors({ ...errors, concernPersonEmail: "" });
                          }
                        }}
                        collection={"vendor"}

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
                        onChange={(e) =>
                          setVendor({
                            ...vendor,
                            paymentTerms: e.target.value,
                          })
                        }
                        collection={"vendor"}
                        validationField={"paymentTerms"}
                        validationValue={vendor.paymentTerms}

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
                    <StatusSelect
                      formData={vendor}
                      setFormData={setVendor}
                      errors={errors}
                    />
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
