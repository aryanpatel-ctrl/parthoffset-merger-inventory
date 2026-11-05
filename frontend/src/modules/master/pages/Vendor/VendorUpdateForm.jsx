import {
  FormControl,
  FormErrorMessage,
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
import { BiRefresh, BiCheck } from "react-icons/bi";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomCombobox from "../../../../shared/components/forms/CustomCombobox";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { vendorService, locationService, gstService, machineService } from "../../../../api/services";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup, matchStateName } from "../../../../hooks/usePincodeLookup";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
import { CreatedInfoFields } from "../../../../shared/components/forms";



// Helper to check if country is India
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";

export default function VendorUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const [vendor, setVendor] = useState({
    status: "1",
    country: { name: "India", iso2: "IN" },
  });
  const [initialVendor, setInitialVendor] = useState(null);
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [machines, setMachines] = useState([]);

  // GST Verification states
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(id ? true : false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const { isPincodeLoading, isManualFallback, setManualFallback, handlePincodeChange } = usePincodeLookup();
  const [pincodeHelpMessage, setPincodeHelpMessage] = useState("");

  const fetchCaptcha = async () => {
    try {
      setIsCaptchaLoading(true);
      setCaptchaInput("");
      const res = await gstService.getCaptcha();
      if (res.status && res.data?.image) {
        setCaptchaData(res.data);
      }
    } catch (error) {
      console.error("Error fetching captcha:", error);
    } finally {
      setIsCaptchaLoading(false);
    }
  };

  useEffect(() => {
    if (!id && !isDetailsVisible) {
      fetchCaptcha();
    }
  }, [id, isDetailsVisible]);

  const handleVerifyGST = async () => {
    if (!vendor.gstNo || vendor.gstNo.length !== 15) {
      setErrors((prev) => ({ ...prev, gstNo: "Please enter a valid 15-digit GST No." }));
      return;
    }
    if (!captchaInput) {
      setErrors((prev) => ({ ...prev, captchaInput: "Please enter captcha" }));
      return;
    }
    if (!captchaData?.sessionId) {
      showError("Error", "Captcha session expired. Please refresh.");
      fetchCaptcha();
      return;
    }

    setIsVerifying(true);
    try {
      const res = await gstService.getGSTDetails({
        sessionId: captchaData.sessionId,
        gstin: vendor.gstNo,
        captcha: captchaInput,
      });

      const serverData = res.data;
      if (res.status && serverData) {
        const gstData = serverData.data || serverData;
        const hasData = gstData.lgnm || gstData.legalName || gstData.legal_name || gstData.gstin;

        if (!hasData) {
          const errorMsg = gstData.message || gstData.error || gstData.error_msg || gstData.status_msg;
          showError("Verification Failed", errorMsg || "Invalid GST No. or Captcha.");
          fetchCaptcha();
          return;
        }

        // Construct address
        let address = gstData.pradr?.adr || gstData.pradr?.addr?.adr || "";
        if (!address && (gstData.pradr?.addr || gstData.pradr)) {
          const addr = gstData.pradr?.addr || gstData.pradr;
          const { bnm, flno, st, loc, bno, adr, dst, city, stcd, pncd } = addr;
          address = [flno, bno, bnm, st, loc, dst, city, stcd, pncd].filter(Boolean).join(", ");
        }

        // Pincode extraction
        let detectedPincode = gstData.pradr?.pncd || gstData.pradr?.addr?.pncd || "";
        const pincodeRegex = /\b\d{6}\b/;
        const match = address.match(pincodeRegex);
        if (match) {
          detectedPincode = match[0];
          address = address.replace(pincodeRegex, "").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
        }

        let targetState = null;
        let targetCity = null;
        let targetDist = gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || "";

        if (pincodeRegex.test(detectedPincode)) {
          try {
            const pinRes = await locationService.getPincodeDetails(detectedPincode);
            if (pinRes.status && pinRes.data && pinRes.data.found) {
              const pinData = pinRes.data;
              let currentStates = states;
              if (!currentStates || currentStates.length === 0) {
                const statesRes = await locationService.getStates("IN");
                if (statesRes.status && Array.isArray(statesRes.data)) {
                  currentStates = statesRes.data;
                  setStates(currentStates);
                }
              }
              if (pinData.state && currentStates.length > 0) {
                const matchedPinState = matchStateName(currentStates, pinData.state);
                if (matchedPinState) targetState = matchedPinState;
              }
              if (pinData.district) targetDist = pinData.district;
              if (Array.isArray(pinData.cities)) {
                setCities(pinData.cities);
                const cityFromApi = (gstData.pradr?.addr?.city || gstData.pradr?.city || "").toLowerCase().trim();
                const districtFromApi = (targetDist || "").toLowerCase().trim();
                const fullAddressLower = address.toLowerCase();

                targetCity = pinData.cities.find(c => {
                  const cityName = String(c.name || c.id || "").toLowerCase().trim();
                  return cityName === cityFromApi || cityName === districtFromApi;
                });
                if (!targetCity) {
                  targetCity = pinData.cities.find(c => {
                    const cityName = String(c.name || c.id || "").toLowerCase().trim();
                    return (cityFromApi && cityFromApi.includes(cityName)) ||
                      (districtFromApi && districtFromApi.includes(cityName)) ||
                      cityName.includes(cityFromApi || "___") ||
                      cityName.includes(districtFromApi || "___");
                  });
                }
                if (!targetCity) {
                  targetCity = pinData.cities.find(c => {
                    const cityName = String(c.name || c.id || "").toLowerCase().trim();
                    return cityName.length > 3 && fullAddressLower.includes(cityName);
                  });
                }
                if (!targetCity && pinData.cities.length > 0) {
                  targetCity = pinData.cities[0];
                }
              }
              setManualFallback("vendor", false);
              setPincodeHelpMessage("");
            } else {
              setManualFallback("vendor", true);
              setPincodeHelpMessage("Pincode not found — please select State and enter City manually.");
            }
          } catch (pinErr) {
            setManualFallback("vendor", true);
          }
        }

        setVendor((prev) => ({
          ...prev,
          vendorName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.vendorName,
          mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
          officeAddress: address || prev.officeAddress,
          dist: targetDist || prev.dist,
          pincode: detectedPincode || prev.pincode,
          state: targetState || prev.state,
          city: targetCity || prev.city,
          pan: vendor.gstNo.substring(2, 12),
        }));

        setCaptchaData(null);
        setCaptchaInput("");
        showSuccess("Verified", "GST Verified Successfully!");
        setIsGstVerified(true);
        setIsDetailsVisible(true);
      } else {
        showError("Error", serverData?.message || res.message || "Invalid Captcha or GST No.");
        fetchCaptcha();
      }
    } catch (error) {
      console.error("Error verifying GST:", error);
      showError("Error", "An error occurred during verification.");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSkip = () => {
    setIsDetailsVisible(true);
    setCaptchaData(null);
    setCaptchaInput("");
  };

  useEffect(() => {
    const fetchMachines = async () => {
      try {
        /* Fetch active machines from Machine master */
        const response = await machineService.getAll({ status: 1, limit: 1000 });
        if (response.status === true) {
          const list = response.data?.data || response.data || [];
          setMachines(list);
        }
      } catch (error) {
        console.error("Error fetching machines:", error);
      }
    };
    fetchMachines();
  }, []);

  useEffect(() => {
    const getAllCountries = async () => {
      try {
        const response = await locationService.getCountries();
        if (response.status === true) {
          const list = response.data || [];
          setCountries(list);
          if (!id) {
            const india = list.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
            setVendor((prev) => ({
              ...prev,
              country: prev.country?.iso2 ? prev.country : india,
            }));
          }
        }
      } catch (error) {
        console.error("Error fetching countries:", error);
      }
    };
    getAllCountries();
  }, [id]);

  useEffect(() => {
    const getAllStatesByCountry = async () => {
      try {
        if (!vendor.country?.iso2) {
          setStates([]);
          setCities([]);
          return;
        }
        setStates([]); // Clear states
        if (!isIndia(vendor.country)) {
          setCities([]); // Clear cities for non-India
        }
        const response = await locationService.getStates(vendor.country.iso2);
        if (response.status === true) {
          setStates(response.data || []);
        } else {
          setStates([]);
        }
      } catch (error) {
        console.error("Error fetching states:", error);
        setStates([]);
      }
    };

    getAllStatesByCountry();
  }, [vendor.country?.iso2]);

  useEffect(() => {
    const getAllCitiesByState = async () => {
      try {
        // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
        if (isIndia(vendor.country)) {
          return;
        }
        if (!vendor.country?.iso2 || !vendor.state?.iso2) {
          setCities([]);
          return;
        }
        setCities([]); // Clear cities
        const response = await locationService.getCities(
          vendor.country.iso2,
          vendor.state.iso2
        );
        if (response.status === true) {
          setCities(response.data || []);
        } else {
          setCities([]);
        }
      } catch (error) {
        console.error("Error fetching cities:", error);
        setCities([]);
      }
    };

    getAllCitiesByState();
  }, [vendor.country?.iso2, vendor.state?.iso2]);

  // Edit mode: fetch pincode cities for existing Indian records while preserving saved city
  useEffect(() => {
    if (id && isIndia(vendor.country) && /^\d{6}$/.test(String(vendor.pincode || "").trim())) {
      const pin = String(vendor.pincode).trim();
      handlePincodeChange(pin, states, {
        key: "vendor",
        savedCity: vendor.city,
        onClear: () => {}, // In edit mode initial load, do not clear
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && states.length === 0) {
            setStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setCities(fetchedCities);
          }
        },
      });
    }
  }, [id, vendor.country?.iso2, initialVendor?._id]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: (docId) => vendorService.getById(docId, { needsLoader: false }),
    setFormData: (data) => {
      const normalizedData = {
        ...data,
        machineId: data.machineId?._id || data.machineId || "",
      };
      setVendor(cloneDeep(normalizedData));
      setInitialVendor(cloneDeep(normalizedData));
    },
    enabled: !!id,
  });

  useEffect(() => {
    if (!id && !vendor.vendorCode) {
      vendorService.getNextCode().then((res) => {
        if (res?.data?.vendorCode) {
          setVendor((prev) => ({ ...prev, vendorCode: res.data.vendorCode }));
        }
      }).catch((err) => console.error("Error fetching next vendor ID:", err));
    }
  }, [id]);

  const validate = () => {
    let newErrors = {};

    // Regex patterns
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex =
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+!-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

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

    if (vendorCode && !/^PARV\d{4}$/.test(vendorCode)) {
      newErrors.vendorCode = "Format must be PARVXXXX (e.g. PARV0001).";
    }

    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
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
     if (!nameRegex.test(concernPersonName)) {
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
    return newErrors;
  };

  const isDirty = id ? !isEqual(vendor, initialVendor) : true;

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

  // Use centralized form submit hook
  const { submit } = useFormSubmit({
    createFn: vendorService.create,
    // Other forms' cached Vendor dropdowns are refreshed after a save
    invalidates: "/vendor",
    updateFn: vendorService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const cleanData = { ...data };
      delete cleanData._id;
      delete cleanData.id;
      delete cleanData.createdAt;
      delete cleanData.updatedAt;
      delete cleanData.__v;

      if (cleanData.createdBy && typeof cleanData.createdBy === 'object') {
        cleanData.createdBy = cleanData.createdBy._id || cleanData.createdBy.id;
      }
      if (cleanData.updatedBy && typeof cleanData.updatedBy === 'object') {
        cleanData.updatedBy = cleanData.updatedBy._id || cleanData.updatedBy.id;
      }
      if (cleanData.machineId && typeof cleanData.machineId === 'object') {
        cleanData.machineId = cleanData.machineId._id || cleanData.machineId.id;
      }

      if (!cleanData.machineId || cleanData.machineId === "" || (typeof cleanData.machineId === "string" && !/^[a-f\d]{24}$/i.test(cleanData.machineId.trim()))) {
        delete cleanData.machineId;
      }

      if (!cleanData.country || typeof cleanData.country !== 'object') cleanData.country = cleanData.country || null;
      if (!cleanData.state || typeof cleanData.state !== 'object') cleanData.state = cleanData.state || null;
      if (!cleanData.city || typeof cleanData.city !== 'object') cleanData.city = cleanData.city || null;

      return {
        ...cleanData,
        status: Number(cleanData.status),
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate("/admin/vendor");
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(vendor);
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Vendor | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
            <FormControl isInvalid={errors.gstNo}>
              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">GST No</CustomFormLabel>
              <Flex h={{ md: "3.5rem" }} align="center">
                <Box position="relative" w="100%">
                  <CustomInput
                    placeholder="Enter GST No"
                  value={vendor.gstNo}
                  isReadOnly={isReadOnly}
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
                    if (!captchaData && !isReadOnly && !id && !isDetailsVisible) {
                      fetchCaptcha();
                    }
                  }}
                  collection={"vendor"}
                  validationField={"gstNo"}
                  validationValue={vendor.gstNo}
                  objectId={id}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {errors.gstNo && (
                  <Text color="red" fontSize="12px" position="absolute" top="100%" left="0" mt="2px">
                    {errors.gstNo}
                  </Text>
                )}
                </Box>
              </Flex>
            </FormControl>

            {/* Own grid cells and wrapping, so the captcha, Verify and Skip never run off the form */}
            {!isDetailsVisible && !id && (
              <FormControl isInvalid={errors.captchaInput} gridColumn={{ md: "1 / -1" }}>
                <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Captcha</CustomFormLabel>
                <Flex align="center" gap={2} wrap="wrap" minH={{ md: "3.5rem" }}>
                  <Box bg="white" p={1} borderRadius="md" border="1px solid #E2E8F0" minW="130px" h="3.2rem" display="flex" alignItems="center" justifyContent="center">
                    {isCaptchaLoading ? (
                      <Spinner size="sm" color="blue.500" />
                    ) : captchaData?.image ? (
                      <Image src={captchaData.image} alt="captcha" h="3rem" w="auto" />
                    ) : (
                      <Text fontSize="xs" color="gray.500">No Captcha</Text>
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
                    placeholder="Auto-generated (e.g. PARV0001)"
                    value={vendor.vendorCode}
                    isReadOnly={true}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setVendor({
                        ...vendor,
                        vendorCode: val,
                      });
                      if (errors.vendorCode) setErrors({ ...errors, vendorCode: "" });
                    }}
                    collection={"vendor"}
                    validationField={"vendorCode"}
                    validationValue={vendor.vendorCode}
                    objectId={id}
                    maxLength={8}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.vendorCode && (
                    <FormErrorMessage>{errors.vendorCode}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.vendorName}>
                  <CustomFormLabel>Vendor Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Vendor Name"
                    value={vendor.vendorName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setVendor({
                          ...vendor,
                          vendorName: val,
                        });
                      }
                    }}
                    collection={"vendor"}
                    validationField={"vendorName"}
                    validationValue={vendor.vendorName}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.vendorName && (
                    <FormErrorMessage>{errors.vendorName}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.mailingName}>
                  <CustomFormLabel>Mailing Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Mailing Name"
                    value={vendor.mailingName}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        mailingName: e.target.value,
                      })
                    }
                    collection={"vendor"}
                    validationField={"mailingName"}
                    validationValue={vendor.mailingName}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.mailingName && (
                    <FormErrorMessage>{errors.mailingName}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.phoneNo}>
                  <CustomFormLabel>Phone No.</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Phone No."
                    value={vendor.phoneNo}
                    isReadOnly={isReadOnly}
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
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.phoneNo && (
                    <FormErrorMessage>{errors.phoneNo}</FormErrorMessage>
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
                    as="textarea"
                    value={vendor.officeAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        officeAddress: e.target.value,
                      })
                    }
                    isAddress={true}
                    collection={"vendor"}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.officeAddress && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.officeAddress}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Factory Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Factory Address"
                    as="textarea"
                    value={vendor.factoryAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        factoryAddress: e.target.value,
                      })
                    }
                    isAddress={true}
                    collection={"vendor"}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                </FormControl>
                <FormControl isInvalid={errors.address}>
                  <CustomFormLabel>Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Address"
                    as="textarea"
                    value={vendor.address}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        address: e.target.value,
                      })
                    }
                    isAddress={true}
                    collection={"vendor"}
                    validationField={"address"}
                    validationValue={vendor.address}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.address && (
                    <FormErrorMessage>{errors.address}</FormErrorMessage>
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
                    isReadOnly={isReadOnly}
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
                    <FormErrorMessage>{errors.country}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.pincode}>
                  <CustomFormLabel>Pincode</CustomFormLabel>
                  <InputGroup>
                    <CustomInput
                      placeholder="Enter Pincode"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={vendor.pincode || ""}
                      isReadOnly={isReadOnly}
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
                          onSuccess: ({ state, district, statesList, cities: fetchedCities }) => {
                            setPincodeHelpMessage("");
                            const indiaCountry = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                            if (statesList && statesList.length > 0 && states.length === 0) {
                              setStates(statesList);
                            }
                            setCities(fetchedCities || []);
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
                          onNotFound: ({ message, statesList }) => {
                            setPincodeHelpMessage(message);
                            if (statesList && statesList.length > 0 && states.length === 0) {
                              setStates(statesList);
                            }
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
                      objectId={id}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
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
                    <FormErrorMessage>{errors.pincode}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.state}>
                  <CustomFormLabel>State</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select State"
                    value={vendor.state?.iso2 || ""}
                    isReadOnly={isReadOnly}
                    isDisabled={!vendor.country || isReadOnly}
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
                    <FormErrorMessage>{errors.state}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.city}>
                  <CustomFormLabel>City</CustomFormLabel>
                  <CustomCombobox
                    placeholder="Select or enter City"
                    value={vendor.city?.name || (typeof vendor.city === "string" ? vendor.city : (vendor.city?.id || ""))}
                    options={cities || []}
                    isReadOnly={isReadOnly}
                    isDisabled={!vendor.state || isReadOnly}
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
                    <FormErrorMessage>{errors.city}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.email}>
                  <CustomFormLabel>Email</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Email"
                    type="email"
                    value={vendor.email}
                    isReadOnly={isReadOnly}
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
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.email && (
                    <FormErrorMessage>{errors.email}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.website}>
                  <CustomFormLabel>Website</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Website (e.g., https://example.com)"
                    type="url"
                    value={vendor.website}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        website: e.target.value,
                      })
                    }
                    collection={"vendor"}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.website && (
                    <FormErrorMessage>{errors.website}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.pan}>
                  <CustomFormLabel>PAN</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter PAN"
                    value={vendor.pan}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        pan: e.target.value,
                      })
                    }
                    collection={"vendor"}
                    validationField={"pan"}
                    validationValue={vendor.pan}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.pan && (
                    <FormErrorMessage>{errors.pan}</FormErrorMessage>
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setVendor({
                        ...vendor,
                        concernPersonName: e.target.value,
                      });
                      if (errors.concernPersonName) {
                        setErrors({ ...errors, concernPersonName: "" });
                      }
                    }}
                    collection={"vendor"}
                    validationField={"concernPersonName"}
                    validationValue={vendor.concernPersonName}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonName && (
                    <FormErrorMessage>
                      {errors.concernPersonName}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.concernPersonPhoneNo}>
                  <CustomFormLabel>Concern Person Phone No</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Concern Person Phone No"
                    value={vendor.concernPersonPhoneNo}
                    isReadOnly={isReadOnly}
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
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonPhoneNo && (
                    <FormErrorMessage>
                      {errors.concernPersonPhoneNo}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.concernPersonEmail}>
                  <CustomFormLabel>Concern Person Email</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Concern Person Email"
                    type="email"
                    value={vendor.concernPersonEmail}
                    isReadOnly={isReadOnly}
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
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonEmail && (
                    <FormErrorMessage>{errors.concernPersonEmail}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.paymentTerms}>
                  <CustomFormLabel>Payment Terms</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Payment Terms"
                    value={vendor.paymentTerms}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setVendor({
                        ...vendor,
                        paymentTerms: e.target.value,
                      })
                    }
                    collection={"vendor"}
                    validationField={"paymentTerms"}
                    validationValue={vendor.paymentTerms}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.paymentTerms && (
                    <FormErrorMessage>{errors.paymentTerms}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.machineId}>
                  <CustomFormLabel>Machine</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Machine"
                    value={vendor.machineId || ""}
                    isReadOnly={isReadOnly}
                    isDisabled={isReadOnly}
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
                    <FormErrorMessage>{errors.machineId}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Job Worker</CustomFormLabel>
                  <CustomSelect
                    value={vendor.jobWorker ? "yes" : "no"}
                    isReadOnly={isReadOnly}
                    isDisabled={isReadOnly}
                    onChange={(e) => setVendor({ ...vendor, jobWorker: e.target.value === "yes" })}
                  >
                    <option value="no">No</option>
                    <option value="yes">Yes: does job steps at their works</option>
                  </CustomSelect>
                </FormControl>
                <StatusSelect
                  formData={vendor}
                  setFormData={setVendor}
                  errors={errors}
                  isReadOnly={isReadOnly}
                />
                {id && (
                  <CreatedInfoFields
                    createdAt={vendor.createdAt}
                    createdBy={vendor.createdBy}
                    colSpan={2}
                  />
                )}
              </SimpleGrid>
            </SectionLayout>
          </>
        )}
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={id ? !isDirty : false}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Vendor" : "Create Vendor +"}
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
