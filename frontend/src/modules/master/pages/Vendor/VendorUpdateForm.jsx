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
import { vendorService, locationService, gstService, machineService } from "../../../../api/services";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup, matchStateName } from "../../../../hooks/usePincodeLookup";
import { EMOJI, EMAIL, PHONE, PHONE_MESSAGE, PERSON_NAME, PINCODE, PINCODE_MESSAGE, gstPanIssues } from "../../../../utils/partyValidation";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import AddressContactsSection from "../../components/AddressContacts";



// Helper to check if country is India
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";

/**
 * Vendor master form (create / update / view).
 * Also the quick-add popup of other screens (die / plate / block forms) through VendorFormModal: when `onSaved`
 * is given without an id the form always creates a new vendor, then calls onSaved(createdVendor) instead of
 * navigating, and Cancel calls `onCancel`.
 */
export default function VendorUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel }) {
  const { options: enumOptions } = useInventoryEnums();
  // Payment terms from the server; one typed before the list (e.g. "90") is kept so the form never shows blank
  const termsOptions = (current) => {
    const list = enumOptions("paymentTerms");
    return current && !list.some((t) => t.value === current) ? [{ value: current, label: `${current} (typed earlier)` }, ...list] : list;
  };
  // The list's View popup also passes onSaved (to reload the list), together with the vendor's id: that is
  // viewing a vendor, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /die-drawing/edit/:id)
  const id = isQuickAdd ? null : stateId;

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
  // The server has no GST portal lookup: the details show at once, no captcha step (as the Client form)
  const [isDetailsVisible, setIsDetailsVisible] = useState(true);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const { isPincodeLoading, setManualFallback, handlePincodeChange } = usePincodeLookup();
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

  // The server keeps the country by name and gives its code (iso2) for India only: a saved overseas vendor's country
  // is matched to the list by name, so the box shows it
  useEffect(() => {
    const saved = vendor.country;
    if (!countries.length || !saved?.name || saved.iso2) return;
    const match = countries.find((c) => String(c.name).toLowerCase() === String(saved.name).toLowerCase());
    if (!match) return;
    const country = { name: match.name, iso2: match.iso2 };
    setVendor((prev) => ({ ...prev, country }));
    // Not a change by the person: the saved copy gets it too, so Update stays disabled until a real edit
    setInitialVendor((prev) => (prev && prev.country?.name === saved.name && !prev.country?.iso2 ? { ...prev, country } : prev));
  }, [countries, vendor.country]);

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

  // The Concern Person and the Office / Factory Address are the primary contact's and the first addresses': read again
  // after the Contacts or Addresses section changes them (unsaved edits of the other fields stay)
  const LINKED = ["concernPersonName", "concernPersonPhoneNo", "concernPersonEmail", "address", "officeAddress", "factoryAddress"];
  const refreshLinkedFields = () => vendorService.getById(id, { needsLoader: false }).then((res) => {
    const data = res?.data;
    if (!data) return;
    const pick = (prev) => ({ ...prev, ...Object.fromEntries(LINKED.filter((k) => k in data).map((k) => [k, data[k] ?? ""])) });
    setVendor(pick);
    setInitialVendor((prev) => (prev ? pick(prev) : prev));
  }).catch(() => {});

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

    const text = (value) => String(value ?? "").trim();
    const phoneIssue = (value) => (PHONE.test(text(value)) ? "" : PHONE_MESSAGE);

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
    // (both optional: the server makes a vendor with a GST No registered, without one unregistered)
    const issues = gstPanIssues(vendor.gstNo, vendor.pan);
    if (issues.gstNo) newErrors.gstNo = issues.gstNo;
    if (issues.pan) newErrors.pan = issues.pan;

    // A person's name as the factory writes it: letters and . , & ( ) ' / -
    if (!PERSON_NAME.test(text(vendor.concernPersonName))) {
      newErrors.concernPersonName = "Concern Person Name takes letters and . , & ( ) ' / - only.";
    }

    if (!text(vendor.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    } else if (phoneIssue(vendor.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = phoneIssue(vendor.concernPersonPhoneNo);
    }

    // Payment terms: chosen from the server's list (a draft PO takes only those)
    if (!text(vendor.paymentTerms)) {
      newErrors.paymentTerms = "Payment Terms is required.";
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
    return newErrors;
  };

  const isDirty = id ? !isEqual(vendor, initialVendor) : true;

  const clearError = (name) => setErrors((prev) => (prev[name] ? { ...prev, [name]: "" } : prev));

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

  // Set one box and clear its red message (the person is correcting it)
  const setField = (name, value) => {
    setVendor((prev) => ({ ...prev, [name]: value }));
    clearError(name);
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

      // The server keeps Office Address as the address and the places' names only
      delete cleanData.address;
      delete cleanData.dist;
      const trim = (v) => (typeof v === "string" ? v.trim() : v);
      return {
        ...cleanData,
        vendorName: trim(cleanData.vendorName),
        mailingName: trim(cleanData.mailingName),
        officeAddress: trim(cleanData.officeAddress),
        factoryAddress: trim(cleanData.factoryAddress),
        phoneNo: trim(cleanData.phoneNo),
        concernPersonName: trim(cleanData.concernPersonName),
        concernPersonPhoneNo: trim(cleanData.concernPersonPhoneNo),
        paymentTerms: trim(cleanData.paymentTerms),
        website: trim(cleanData.website),
        email: String(cleanData.email || "").trim().toLowerCase(),
        concernPersonEmail: String(cleanData.concernPersonEmail || "").trim().toLowerCase(),
        gstNo: String(cleanData.gstNo || "").trim().toUpperCase(),
        pan: String(cleanData.pan || "").trim().toUpperCase(),
        status: Number(cleanData.status),
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      if (isQuickAdd) {
        onSaved(res?.data?.data || res?.data);
        return;
      }
      navigate("/admin/vendor");
    },
    // A GST No another supplier or vendor already has is a mistake in that box: shown under it, not as a toast
    onError: (msg) => (/^GSTIN .* is already /.test(String(msg)) ? setErrors((prev) => ({ ...prev, gstNo: msg })) : showError("Error", msg)),
  });

  const handleSubmit = () => submit(vendor);
  return (
    <>
      {!isQuickAdd && (
        <Helmet>
          <title>
            {isReadOnly ? "View" : id ? "Update" : "Create"} Vendor | Parthoffset
          </title>
        </Helmet>
      )}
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
                <FormControl>
                  <CustomFormLabel>Vendor ID</CustomFormLabel>
                  <CustomInput
                    placeholder="Auto-generated"
                    value={vendor.vendorCode}
                    isReadOnly={true}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>
                <FormControl isRequired isInvalid={errors.vendorName}>
                  <CustomFormLabel>Vendor Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Vendor Name"
                    value={vendor.vendorName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("vendorName", e.target.value)}
                    maxLength={50}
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
                    onChange={(e) => setField("mailingName", e.target.value)}
                    maxLength={50}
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
                    onChange={(e) => setField("phoneNo", e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 20))}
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
                    onChange={(e) => setField("officeAddress", e.target.value.slice(0, 100))}
                    isAddress={true}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.officeAddress && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">
                      {errors.officeAddress}
                    </FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.factoryAddress}>
                  <CustomFormLabel>Factory Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Factory Address"
                    as="textarea"
                    value={vendor.factoryAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("factoryAddress", e.target.value.slice(0, 100))}
                    isAddress={true}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.factoryAddress && (
                    <FormErrorMessage>{errors.factoryAddress}</FormErrorMessage>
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
                <FormControl isRequired={isIndia(vendor.country)} isInvalid={errors.state}>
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
                    isDisabled={(!vendor.state && isIndia(vendor.country)) || isReadOnly}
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
                    onChange={(e) => setField("email", e.target.value)}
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
                    onChange={(e) => setField("website", e.target.value)}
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
                    onChange={(e) => setField("pan", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))}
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
                    onChange={(e) => setField("concernPersonName", e.target.value.slice(0, 50))}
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
                    onChange={(e) => setField("concernPersonPhoneNo", e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 20))}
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
                    onChange={(e) => setField("concernPersonEmail", e.target.value)}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.concernPersonEmail && (
                    <FormErrorMessage>{errors.concernPersonEmail}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isRequired isInvalid={errors.paymentTerms}>
                  <CustomFormLabel>Payment Terms Template</CustomFormLabel>
                  {/* The terms purchasing knows (the server's list); one typed earlier stays shown until changed */}
                  <CustomSelect
                    placeholder="Select Payment Terms Template"
                    value={vendor.paymentTerms || ""}
                    isDisabled={isReadOnly}
                    onChange={(e) => setField("paymentTerms", e.target.value)}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {termsOptions(vendor.paymentTerms).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </CustomSelect>
                  {/* Its schedule in words (Payment Terms Template) */}
                  {enumOptions("paymentTerms").find((t) => t.value === vendor.paymentTerms)?.scheduleWords && (
                    <Text fontSize="xs" color="gray.600" mt={0.5}>{enumOptions("paymentTerms").find((t) => t.value === vendor.paymentTerms).scheduleWords}</Text>
                  )}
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
                {id && (
                  <CreatedInfoFields
                    createdAt={vendor.createdAt}
                    createdBy={vendor.createdBy}
                    colSpan={2}
                  />
                )}
              </SimpleGrid>
            </SectionLayout>
            {/* Its people and addresses (report 2026-12-01: ERPNext's Contact and Address; a vendor is a supplier) */}
            {id && !isQuickAdd && (
              <>
                <AddressContactsSection kind="supplier" partyId={id} canEdit={!isReadOnly} onChanged={refreshLinkedFields} />
              </>
            )}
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
