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
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  VStack,
  Checkbox,
} from "@chakra-ui/react";
import { BiRefresh, BiCheck } from "react-icons/bi";
import { supplierService, locationService, gstService } from "../../../../api/services";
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

// Item types options for supplier
const ITEM_TYPE_OPTIONS = [
  { key: "paper", label: "Paper" },
  { key: "ink", label: "Ink & Chemicals" },
  { key: "films", label: "Films" },
  { key: "packing", label: "Packing Material" },
  { key: "other", label: "Other" },
];

/**
 * Supplier master form (create / update / view).
 * Also used as a quick-add popup from other screens (Vendor RFQ, Purchase Order, Ink & Chemical) through
 * SupplierFormModal: when `onSaved` is given the form always creates a new supplier, then calls
 * onSaved(createdSupplier) instead of navigating, and Cancel calls `onCancel`.
 */
export default function SupplierUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The list's View popup also passes onSaved (to reload the list), together with the supplier's id: that is
  // viewing a supplier, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /vendor-rfq/edit/:id)
  const id = isQuickAdd ? null : stateId;
  const [supplier, setSupplier] = useState(() => ({
    status: "1",
    country: { name: "India", iso2: "IN" },
    itemTypes: [],
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [initialSupplier, setInitialSupplier] = useState(null);
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(id ? true : false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const { isPincodeLoading, isManualFallback, setManualFallback, handlePincodeChange } = usePincodeLookup();
  const [pincodeHelpMessage, setPincodeHelpMessage] = useState("");
  const [duplicateWarnings, setDuplicateWarnings] = useState(null); // possible duplicates to confirm
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);

  useEffect(() => {
    const getAllCountries = async () => {
      try {
        const response = await locationService.getCountries();
        if (response.status === true) {
          const list = response.data || [];
          setCountries(list);
          if (!id) {
            const india = list.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
            setSupplier((prev) => ({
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
        if (!supplier.country?.iso2) {
          setStates([]);
          setCities([]);
          return;
        }
        setStates([]); // Clear states
        if (!isIndia(supplier.country)) {
          setCities([]); // Clear cities for non-India
        }
        const response = await locationService.getStates(supplier.country.iso2);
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
  }, [supplier.country?.iso2]);

  useEffect(() => {
    const getAllCitiesByState = async () => {
      try {
        // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
        if (isIndia(supplier.country)) {
          return;
        }
        if (!supplier.country?.iso2 || !supplier.state?.iso2) {
          setCities([]);
          return;
        }
        setCities([]); // Clear cities
        const response = await locationService.getCities(supplier.country.iso2, supplier.state.iso2);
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
  }, [supplier.country?.iso2, supplier.state?.iso2]);

  // Edit mode: fetch pincode cities for existing Indian records while preserving saved city
  useEffect(() => {
    if (id && isIndia(supplier.country) && /^\d{6}$/.test(String(supplier.pincode || "").trim())) {
      const pin = String(supplier.pincode).trim();
      handlePincodeChange(pin, states, {
        key: "supplier",
        savedCity: supplier.city,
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
  }, [id, supplier.country?.iso2, initialSupplier?._id]);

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
    if (!supplier.gstNo || supplier.gstNo.length !== 15) {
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
        gstin: supplier.gstNo,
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
              setManualFallback("supplier", false);
              setPincodeHelpMessage("");
            } else {
              setManualFallback("supplier", true);
              setPincodeHelpMessage("Pincode not found — please select State and enter City manually.");
            }
          } catch (pinErr) {
            setManualFallback("supplier", true);
          }
        }

        setSupplier((prev) => ({
          ...prev,
          supplierName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.supplierName,
          mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
          officeAddress: address || prev.officeAddress,
          dist: targetDist || prev.dist,
          pincode: detectedPincode || prev.pincode,
          state: targetState || prev.state,
          city: targetCity || prev.city,
          pan: supplier.gstNo.substring(2, 12),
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

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: (docId) => supplierService.getById(docId, { needsLoader: false }),
    setFormData: (data) => {
      setSupplier(cloneDeep(data));
      setInitialSupplier(cloneDeep(data));
    },
    enabled: !!id,
  });

  useEffect(() => {
    if (!id && !supplier.supplierCode) {
      supplierService.getNextCode().then((res) => {
        if (res?.data?.supplierCode) {
          setSupplier((prev) => ({ ...prev, supplierCode: res.data.supplierCode }));
        }
      }).catch((err) => console.error("Error fetching next supplier ID:", err));
    }
  }, [id]);

  const validate = () => {
    let newErrors = {};

    // Regex patterns
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex =
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{3,}$/;

    const waDigits = String(supplier.whatsappNumber || "").replace(/\D/g, "");
    if (supplier.whatsappNumber && !(waDigits.length === 10 || (waDigits.length >= 11 && waDigits.length <= 15))) {
      newErrors.whatsappNumber = "Enter a valid WhatsApp number, e.g. +91 98250 12345.";
    } else if (supplier.whatsappConsent?.given && !waDigits) {
      newErrors.whatsappNumber = "Enter the WhatsApp number the supplier agreed to.";
    }
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;

    const supplierCode = String(supplier.supplierCode || "").trim();
    // PARS0001 for a material supplier, PARV0001 for a tooling / job-work vendor (the old app's two series, both kept)
    if (supplierCode && !/^PAR[SV]\d{4}$/.test(supplierCode)) {
      newErrors.supplierCode = "Format must be PARSXXXX or PARVXXXX (e.g. PARS0001).";
    }
    if (!supplier.supplierName) {
      newErrors.supplierName = "Supplier Name is required.";
    } else if (supplier.supplierName.length < 1) {
      newErrors.supplierName = "Minimum 1 character required.";
    } else if (supplier.supplierName.length > 50) {
      newErrors.supplierName = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(supplier.supplierName)) {
      newErrors.supplierName = "Emojis are not allowed.";
    }
    if (!supplier.mailingName) {
      newErrors.mailingName = "Mailing Name is required.";
    }

    if (!supplier.phoneNo) {
      newErrors.phoneNo = "Phone No. is required.";
    }

    if (!supplier.officeAddress) {
      newErrors.officeAddress = "Office Address is required.";
    }

    if (!supplier.country) {
      newErrors.country = "Country is required.";
    }
    if (!supplier.state) {
      newErrors.state = "State is required.";
    }
    // City and Pincode only required for India
    if (isIndia(supplier.country)) {
      if (!supplier.city) {
        newErrors.city = "City is required.";
      }
      if (!supplier.pincode) {
        newErrors.pincode = "Pincode is required.";
      } else if (!/^\d{6}$/.test(supplier.pincode)) {
        newErrors.pincode = "Pincode must be exactly 6 digits.";
      }
    }

    // PAN is optional, but if provided must be valid
    if (supplier.pan && !panRegex.test(supplier.pan)) {
      newErrors.pan = "Invalid PAN format (e.g., ABCDE1234F).";
    }

    // GST is optional, but if provided must be valid
    if (supplier.gstNo) {
      if (supplier.gstNo.length !== 15) {
        newErrors.gstNo = "GST No must be exactly 15 characters.";
      } else if (!gstRegex.test(supplier.gstNo)) {
        newErrors.gstNo = "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
      }
    }

    // A person's name as the factory writes it: "Mr. Dhaval, & Mr. Sumit", "Viren(shrenik)" (2026-11-18: the old rule
    // refused every name with "Mr.", so a supplier could not be saved as it stands); no digits
    const nameRegex = /^[a-zA-Z\s.,&()'/-]*$/;
    if (!String(supplier.concernPersonName || "").trim()) {
      newErrors.concernPersonName = "Concern Person Name is required.";
    } else if (!nameRegex.test(supplier.concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name takes letters and . , & ( ) ' / - only.";
    }

    if (!supplier.concernPersonPhoneNo) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    }

    // Payment terms: a number of days ("90", as the suppliers have them) or words of 3 to 50 characters ("Net 30")
    const terms = String(supplier.paymentTerms ?? "").trim();
    if (!terms) {
      newErrors.paymentTerms = "Payment Terms is required.";
    } else if (!/^\d{1,3}$/.test(terms) && terms.length < 3) {
      newErrors.paymentTerms = "Give the days (e.g. 90) or the terms in words (e.g. Net 30).";
    } else if (terms.length > 50) {
      newErrors.paymentTerms = "Maximum 50 characters allowed";
    }

    // Email validation (required & valid format)
    if (!supplier.email) {
      newErrors.email = "Email is required.";
    } else if (!emailRegex.test(supplier.email)) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (!supplier.concernPersonEmail) {
      newErrors.concernPersonEmail = "Concern Person Email is required.";
    } else if (!emailRegex.test(supplier.concernPersonEmail)) {
      newErrors.concernPersonEmail = "Please enter a valid email address.";
    }

    // Website validation - (optional) - must be valid URL
    const website = String(supplier.website || "").trim();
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

    // Item type validation (required - one supplier handles one item type)
    if (!supplier.itemTypes || supplier.itemTypes.length === 0) {
      newErrors.itemType = "Item Type is required.";
    }

    if (!supplier.status) {
      newErrors.status = "Status is required.";
    }

    setErrors(newErrors);
    return newErrors;
  };

  const isDirty = id ? !isEqual(supplier, initialSupplier) : true;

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

    setSupplier((prev) => ({
      ...prev,
      ...updates,
    }));
  };

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: supplierService.create,
    // Other forms' cached Supplier dropdowns are refreshed after a save
    invalidates: "/supplier",
    updateFn: supplierService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      const code = res?.data?.supplierCode;
      showSuccess("Success", code ? `${id ? "Supplier updated" : "Supplier created"} · Code ${code}` : msg);
      if (isQuickAdd) {
        onSaved(res?.data?.data || res?.data);
        return;
      }
      navigate("/admin/supplier");
    },
    onError: (msg) => showError("Error", msg),
  });

  // Same GST No as another supplier blocks the save; same PAN / similar name / phone / email asks first
  const handleSubmit = async () => {
    if (Object.keys(validate()).length > 0) {
      submit(supplier); // shows the validation messages
      return;
    }
    setCheckingDuplicates(true);
    let result = null;
    try {
      const res = await supplierService.checkDuplicates({
        excludeId: id || undefined,
        supplierName: supplier.supplierName,
        gstNo: supplier.gstNo,
        pan: supplier.pan,
        phoneNo: supplier.phoneNo,
        concernPersonPhoneNo: supplier.concernPersonPhoneNo,
        email: supplier.email,
        concernPersonEmail: supplier.concernPersonEmail,
      });
      result = res?.data || null;
    } catch {
      result = null; // the server checks the GST No again when saving
    } finally {
      setCheckingDuplicates(false);
    }
    // A GST No shared before is allowed while it is not changed (the server applies the same rule)
    const gstChanged = !id || String(supplier.gstNo || "").toUpperCase() !== String(initialSupplier?.gstNo || "").toUpperCase();
    const blocking = gstChanged ? result?.blocking || [] : [];
    if (blocking.length) {
      const s = blocking[0].supplier;
      const message = `GST No already used by ${s.supplierName}${s.supplierCode ? ` (${s.supplierCode})` : ""}. Edit that supplier instead.`;
      setErrors((prev) => ({ ...prev, gstNo: message }));
      showError("Duplicate supplier", message);
      return;
    }
    const warnings = [...(result?.warnings || []), ...(gstChanged ? [] : (result?.blocking || []))];
    if (warnings.length) {
      setDuplicateWarnings(warnings);
      return;
    }
    submit(supplier);
  };

  const confirmDespiteDuplicates = () => {
    setDuplicateWarnings(null);
    submit(supplier);
  };
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Supplier | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
            {/* How GST applies to purchases from this supplier (R2, #15): composition / unregistered suppliers charge no GST */}
            <FormControl>
              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">GST Registration</CustomFormLabel>
              <Flex h={{ md: "3.5rem" }} align="center">
                <CustomSelect
                  value={supplier.gstRegistrationType || "registered"}
                  isDisabled={isReadOnly}
                  onChange={(e) => setSupplier((prev) => ({ ...prev, gstRegistrationType: e.target.value }))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  <option value="registered">Registered (regular)</option>
                  <option value="composition">Composition (no GST charged)</option>
                  <option value="unregistered">Unregistered (no GST charged)</option>
                  <option value="sez">SEZ unit (IGST)</option>
                  <option value="overseas">Overseas (import)</option>
                </CustomSelect>
              </Flex>
            </FormControl>
            <FormControl isInvalid={errors.gstNo}>
              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">GST No</CustomFormLabel>
              <Flex h={{ md: "3.5rem" }} align="center">
                <Box position="relative" w="100%">
                  <CustomInput
                    placeholder="Enter GST No"
                  value={supplier.gstNo}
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
                      setSupplier((prev) => ({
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
                  collection={"supplier"}
                  validationField={"gstNo"}
                  validationValue={supplier.gstNo}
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
                <FormControl isRequired isInvalid={errors.supplierCode}>
                  <CustomFormLabel>Supplier ID</CustomFormLabel>
                  <CustomInput
                    placeholder="Auto-generated (e.g. PARS0001)"
                    value={supplier.supplierCode}
                    isReadOnly={true}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setSupplier({
                        ...supplier,
                        supplierCode: val,
                      });
                      if (errors.supplierCode) setErrors({ ...errors, supplierCode: "" });
                    }}
                    collection={"supplier"}
                    validationField={"supplierCode"}
                    validationValue={supplier.supplierCode}
                    objectId={id}
                    maxLength={8}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.supplierCode && (
                    <FormErrorMessage>{errors.supplierCode}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.supplierName}>
                  <CustomFormLabel>Supplier Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Supplier Name"
                    value={supplier.supplierName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setSupplier({
                          ...supplier,
                          supplierName: val,
                        });
                      }
                    }}
                    collection={"supplier"}
                    validationField={"supplierName"}
                    validationValue={supplier.supplierName}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.supplierName && (
                    <FormErrorMessage>{errors.supplierName}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.mailingName}>
                  <CustomFormLabel>Mailing Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Mailing Name"
                    value={supplier.mailingName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setSupplier({
                          ...supplier,
                          mailingName: val,
                        });
                      }
                    }}
                    collection={"supplier"}
                    validationField={"mailingName"}
                    validationValue={supplier.mailingName}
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
                    type="text"
                    value={supplier.phoneNo || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15);
                      setSupplier({
                        ...supplier,
                        phoneNo: val,
                      });
                    }}
                    collection={"supplier"}
                    validationField={"phoneNo"}
                    validationValue={supplier.phoneNo}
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
              <SimpleGrid columns={{ base: 1, md: 3 }} mt={4} spacing={4} w="100%">
                <FormControl isRequired isInvalid={errors.officeAddress}>
                  <CustomFormLabel>Office Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Office Address"
                    as="textarea"
                    value={supplier.officeAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 100) {
                        setSupplier({
                          ...supplier,
                          officeAddress: val,
                        });
                      }
                    }}
                    isAddress={true}
                    collection={"supplier"}
                    validationField={"officeAddress"}
                    validationValue={supplier.officeAddress}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.officeAddress && (
                    <FormErrorMessage>{errors.officeAddress}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Factory Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Factory Address"
                    as="textarea"
                    value={supplier.factoryAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 100) {
                        setSupplier({
                          ...supplier,
                          factoryAddress: val,
                        });
                      }
                    }}
                    isAddress={true}
                    collection={"supplier"}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Address"
                    as="textarea"
                    value={supplier.address}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 100) {
                        setSupplier({
                          ...supplier,
                          address: val,
                        });
                      }
                    }}
                    isAddress={true}
                    collection={"supplier"}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                </FormControl>
              </SimpleGrid>
            </SectionLayout>
            <SectionLayout>
              <SimpleGrid columns={{ base: 1, md: 4 }} mt={4} spacing={4} w="100%">
                <FormControl isRequired isInvalid={errors.country}>
                  <CustomFormLabel>Country</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Country"
                    value={supplier.country?.iso2 || ""}
                    isReadOnly={isReadOnly}
                    isSearchable
                    onChange={(e) => {
                      const selected = countries.find(
                        (c) => c.iso2 === e.target.value
                      ) || (supplier.country?.iso2 === e.target.value ? supplier.country : null);
                      handleChange("country", selected);
                    }}
                  >
                    {/* The saved country shows while the list loads (an outside service) or if it cannot be loaded */}
                    {supplier.country?.iso2 && !countries.some((c) => c.iso2 === supplier.country.iso2) && (
                      <option value={supplier.country.iso2}>{supplier.country.name}</option>
                    )}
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
                <FormControl isRequired={isIndia(supplier.country)} isInvalid={errors.pincode}>
                  <CustomFormLabel>Pincode</CustomFormLabel>
                  <InputGroup>
                    <CustomInput
                      placeholder="Enter Pincode"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={supplier.pincode || ""}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const value = e.target.value.replace(/\D/g, "").slice(0, 6);
                        setSupplier((prev) => ({
                          ...prev,
                          pincode: value,
                        }));
                        if (errors.pincode) {
                          setErrors((prev) => ({ ...prev, pincode: "" }));
                        }

                        handlePincodeChange(value, states, {
                          key: "supplier",
                          onClear: () => {
                            setSupplier((prev) => ({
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
                            setSupplier((prev) => ({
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
                      collection={"supplier"}
                      validationField={"pincode"}
                      validationValue={supplier.pincode}
                      objectId={id}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                    {isPincodeLoading("supplier") && (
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
                    value={supplier.state?.iso2 || ""}
                    isReadOnly={isReadOnly}
                    isDisabled={!supplier.country || isReadOnly}
                    isSearchable
                    onChange={(e) => {
                      const selected = states.find(
                        (s) => s.iso2 === e.target.value
                      ) || (supplier.state?.iso2 === e.target.value ? supplier.state : null);
                      handleChange("state", selected);
                    }}
                  >
                    {supplier.state?.iso2 && !states.some((s) => s.iso2 === supplier.state.iso2) && (
                      <option value={supplier.state.iso2}>{supplier.state.name}</option>
                    )}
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
                <FormControl isRequired={isIndia(supplier.country)} isInvalid={errors.city}>
                  <CustomFormLabel>City</CustomFormLabel>
                  <CustomCombobox
                    placeholder="Select or enter City"
                    value={supplier.city?.name || (typeof supplier.city === "string" ? supplier.city : (supplier.city?.id || ""))}
                    options={cities || []}
                    isReadOnly={isReadOnly}
                    isDisabled={!supplier.state || isReadOnly}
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
                    value={supplier.email}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setSupplier({
                        ...supplier,
                        email: e.target.value,
                      });
                      if (errors.email) {
                        setErrors({ ...errors, email: "" });
                      }
                    }}
                    collection={"supplier"}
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
                    value={supplier.website}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setSupplier({
                        ...supplier,
                        website: e.target.value,
                      })
                    }
                    collection={"supplier"}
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
                    value={supplier.pan}
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setSupplier({
                        ...supplier,
                        pan: e.target.value,
                      })
                    }
                    collection={"supplier"}
                    validationField={"pan"}
                    validationValue={supplier.pan}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.pan && <FormErrorMessage>{errors.pan}</FormErrorMessage>}
                </FormControl>
                <FormControl isRequired isInvalid={errors.concernPersonName}>
                  <CustomFormLabel>Concern Person Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Concern Person Name"
                    value={supplier.concernPersonName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                      if (val.length <= 50) {
                        setSupplier({
                          ...supplier,
                          concernPersonName: val,
                        });
                        if (errors.concernPersonName) {
                          setErrors({ ...errors, concernPersonName: "" });
                        }
                      }
                    }}
                    collection={"supplier"}
                    validationField={"concernPersonName"}
                    validationValue={supplier.concernPersonName}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonName && (
                    <FormErrorMessage>{errors.concernPersonName}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.concernPersonPhoneNo}>
                  <CustomFormLabel>Concern Person Phone No</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Concern Person Phone No"
                    type="text"
                    value={supplier.concernPersonPhoneNo || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15);
                      setSupplier({
                        ...supplier,
                        concernPersonPhoneNo: val,
                      });
                      if (errors.concernPersonPhoneNo) {
                        setErrors({ ...errors, concernPersonPhoneNo: "" });
                      }
                    }}
                    collection={"supplier"}
                    validationField={"concernPersonPhoneNo"}
                    validationValue={supplier.concernPersonPhoneNo}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonPhoneNo && (
                    <FormErrorMessage>
                      {errors.concernPersonPhoneNo}
                    </FormErrorMessage>
                  )}
                </FormControl>
                 <FormControl isRequired isInvalid={errors.concernPersonEmail}>
                  <CustomFormLabel>Concern Person Email</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Concern Person Email"
                    type="email"
                    value={supplier.concernPersonEmail}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setSupplier({
                        ...supplier,
                        concernPersonEmail: e.target.value,
                      });
                      if (errors.concernPersonEmail) {
                        setErrors({ ...errors, concernPersonEmail: "" });
                      }
                    }}
                    collection={"supplier"}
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
                    value={supplier.paymentTerms}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                      if (val.length <= 50) {
                        setSupplier({
                          ...supplier,
                          paymentTerms: val,
                        });
                      }
                    }}
                    collection={"supplier"}
                    validationField={"paymentTerms"}
                    validationValue={supplier.paymentTerms}
                    objectId={id}
                    maxLength={50}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.paymentTerms && (
                    <FormErrorMessage>{errors.paymentTerms}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.whatsappNumber}>
                  <CustomFormLabel>WhatsApp Number</CustomFormLabel>
                  <CustomInput
                    placeholder="e.g. +91 98250 12345"
                    value={supplier.whatsappNumber || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setSupplier({ ...supplier, whatsappNumber: e.target.value.replace(/[^\d+\s-]/g, "").slice(0, 20) })}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.whatsappNumber ? (
                    <FormErrorMessage>{errors.whatsappNumber}</FormErrorMessage>
                  ) : (
                    <Text fontSize="10px" color="gray.500" mt={0.5}>For RFQs and POs on WhatsApp. 10-digit numbers get +91.</Text>
                  )}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>WhatsApp messages</CustomFormLabel>
                  <Checkbox
                    size="sm"
                    isChecked={!!supplier.whatsappConsent?.given}
                    isDisabled={isReadOnly}
                    onChange={(e) => setSupplier({ ...supplier, whatsappConsent: { ...(supplier.whatsappConsent || {}), given: e.target.checked } })}
                  >
                    <Text fontSize="xs">The supplier agreed to receive RFQs and POs on WhatsApp</Text>
                  </Checkbox>
                  {supplier.whatsappConsent?.given && supplier.whatsappConsent?.at && (
                    <Text fontSize="10px" color="gray.500" mt={0.5}>
                      Recorded {new Date(supplier.whatsappConsent.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                    </Text>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.itemType}>
                  <CustomFormLabel>Item Type Supplied</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Item Type"
                    value={supplier.itemTypes?.[0] || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setSupplier({
                        ...supplier,
                        itemTypes: e.target.value ? [e.target.value] : [],
                      });
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {ITEM_TYPE_OPTIONS.map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.label}
                      </option>
                    ))}
                  </CustomSelect>
                  {errors.itemType && (
                    <FormErrorMessage>{errors.itemType}</FormErrorMessage>
                  )}
                </FormControl>
                <StatusSelect
                  formData={supplier}
                  setFormData={setSupplier}
                  errors={errors}
                  isReadOnly={isReadOnly}
                />
                {id && (
                  <CreatedInfoFields
                    createdAt={supplier.createdAt}
                    createdBy={supplier.createdBy}
                    colSpan={2}
                  />
                )}
              </SimpleGrid>
            </SectionLayout>
            <ButtonsLayout>
              {!isReadOnly ? (
                <>
                  <CustomButton
                    onClick={handleSubmit}
                    isLoading={loading || checkingDuplicates}
                    isDisabled={id ? !isDirty : false}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {id ? "Update Supplier" : "Create Supplier +"}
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
          </>
        )}
      </FormLayout>

      {/* Possible duplicate supplier: confirm before saving */}
      <Modal isOpen={!!duplicateWarnings} onClose={() => setDuplicateWarnings(null)} isCentered size="lg">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">This supplier may already exist</ModalHeader>
          <ModalBody>
            <Text fontSize="sm" mb={3}>
              These suppliers look similar. Check that you are not adding the same supplier twice.
            </Text>
            <VStack align="stretch" spacing={2}>
              {(duplicateWarnings || []).map((w) => (
                <Box key={w.supplier._id} borderWidth="1px" borderColor="orange.200" bg="orange.50" borderRadius="md" px={3} py={2}>
                  <Text fontSize="sm" fontWeight="600">
                    {w.supplier.supplierName}
                    {w.supplier.supplierCode ? ` (${w.supplier.supplierCode})` : ""}
                  </Text>
                  <Text fontSize="xs" color="orange.700">{w.reason}</Text>
                </Box>
              ))}
            </VStack>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setDuplicateWarnings(null)}>Go back</Button>
            <Button size="sm" colorScheme="orange" onClick={confirmDespiteDuplicates}>
              {id ? "Save anyway" : "Create anyway"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
