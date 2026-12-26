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
  HStack,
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
import { useSearchParams } from "react-router-dom";
import { SUPPLIES } from "./supplies";
import { Helmet } from "react-helmet";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomCombobox from "../../../../shared/components/forms/CustomCombobox";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup, matchStateName } from "../../../../hooks/usePincodeLookup";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import useItemMasterOptions from "../../hooks/useItemMasterOptions";
import AddressContactsSection from "../../components/AddressContacts";
import WhatsAppGroupSelect from "../../components/WhatsAppGroupSelect";
import { EMOJI, EMAIL, PHONE, PHONE_MESSAGE, PERSON_NAME, PINCODE, PINCODE_MESSAGE, WHATSAPP_GROUP_ID, WHATSAPP_GROUP_MESSAGE, gstPanIssues } from "../../../../utils/partyValidation";



// GST registration types that must have a GST No: the server's list (enums gstNeededFor); this one until it answers
const GST_REQUIRED_FALLBACK = ["registered", "composition", "sez"];

// Helper to check if country is India
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";


/**
 * Supplier master form (create / update / view).
 * Also used as a quick-add popup from other screens (Vendor RFQ, Purchase Order, Ink & Chemical) through
 * SupplierFormModal: when `onSaved` is given the form always creates a new supplier, then calls
 * onSaved(createdSupplier) instead of navigating, and Cancel calls `onCancel`.
 */
export default function SupplierUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The item types a supplier supplies: the server's list (owner 2026-11-22: never typed here)
  const { options: enumOptions } = useInventoryEnums();
  const { options: buyingLists } = useItemMasterOptions("priceLists", "buying");
  const suppliesMaterial = (supplier) => (supplier.roles ?? ["material"]).includes("material");
  const ITEM_TYPE_OPTIONS = enumOptions("itemTypes").map((t) => ({ key: t.value, label: t.label }));
  const gstNeededFor = enumOptions("gstNeededFor");
  const GST_REQUIRED = gstNeededFor.length ? gstNeededFor : GST_REQUIRED_FALLBACK;
  // Payment terms from the server; one typed before the list (e.g. "90") is kept so the form never shows blank
  const termsOptions = (current) => {
    const list = enumOptions("paymentTerms");
    return current && !list.some((t) => t.value === current) ? [{ value: current, label: `${current} (typed earlier)` }, ...list] : list;
  };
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
  // A new one supplies what the list's tab was on (?role=tooling / job_work), else material
  const [searchParams] = useSearchParams();
  const roleAsked = searchParams.get("role");
  const [supplier, setSupplier] = useState(() => ({
    status: "1",
    country: { name: "India", iso2: "IN" },
    itemTypes: [],
    roles: SUPPLIES.some((r) => r.key === roleAsked) ? [roleAsked] : ["material"],
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [initialSupplier, setInitialSupplier] = useState(null);
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  // The server has no GST portal lookup: the details show at once, no captcha step (as the Client form)
  const [isDetailsVisible, setIsDetailsVisible] = useState(true);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const { isPincodeLoading, setManualFallback, handlePincodeChange } = usePincodeLookup();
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

  // The server keeps the country by name and gives its code (iso2) for India only: a saved Overseas supplier's country
  // (e.g. United States) is matched to the list by name, so the box shows it and its states can be loaded
  useEffect(() => {
    const saved = supplier.country;
    if (!countries.length || !saved?.name || saved.iso2) return;
    const match = countries.find((c) => String(c.name).toLowerCase() === String(saved.name).toLowerCase());
    if (!match) return;
    const country = { name: match.name, iso2: match.iso2 };
    setSupplier((prev) => ({ ...prev, country }));
    // The match is not a change by the person: the saved copy gets it too, so Update stays disabled until a real edit
    setInitialSupplier((prev) => (prev && prev.country?.name === saved.name && !prev.country?.iso2 ? { ...prev, country } : prev));
  }, [countries, supplier.country]);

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

  // The Concern Person and the Office / Factory Address are the primary contact's and the first addresses': read again
  // after the Contacts or Addresses section changes them (unsaved edits of the other fields stay)
  const LINKED = ["concernPersonName", "concernPersonPhoneNo", "concernPersonEmail", "address", "officeAddress", "factoryAddress"];
  const refreshLinkedFields = () => supplierService.getById(id, { needsLoader: false }).then((res) => {
    const data = res?.data;
    if (!data) return;
    const pick = (prev) => ({ ...prev, ...Object.fromEntries(LINKED.filter((k) => k in data).map((k) => [k, data[k] ?? ""])) });
    setSupplier(pick);
    setInitialSupplier((prev) => (prev ? pick(prev) : prev));
  }).catch(() => {});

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

    const text = (value) => String(value ?? "").trim();

    // Phone: the server's rule (6 to 20 characters; digits, spaces, -, a leading +)
    const phoneIssue = (value) => (PHONE.test(text(value)) ? "" : PHONE_MESSAGE);

    const waDigits = String(supplier.whatsappNumber || "").replace(/\D/g, "");
    if (supplier.whatsappNumber && !(waDigits.length === 10 || (waDigits.length >= 11 && waDigits.length <= 15)) || (supplier.whatsappNumber && !/^\+?[0-9][0-9 -]*$/.test(text(supplier.whatsappNumber)))) {
      newErrors.whatsappNumber = "Enter a valid WhatsApp number, e.g. +91 98250 12345.";
    } else if (supplier.whatsappConsent?.given && !waDigits && !text(supplier.whatsappGroupId)) {
      newErrors.whatsappNumber = "Enter the WhatsApp number or group the supplier agreed to.";
    }
    if (text(supplier.whatsappGroupId) && !WHATSAPP_GROUP_ID.test(text(supplier.whatsappGroupId))) newErrors.whatsappGroupId = WHATSAPP_GROUP_MESSAGE;

    const name = text(supplier.supplierName);
    if (!name) {
      newErrors.supplierName = "Supplier Name is required.";
    } else if (name.length > 50) {
      newErrors.supplierName = "Maximum 50 characters allowed.";
    } else if (EMOJI.test(name)) {
      newErrors.supplierName = "Emojis are not allowed.";
    }
    const mailing = text(supplier.mailingName);
    if (!mailing) {
      newErrors.mailingName = "Mailing Name is required.";
    } else if (EMOJI.test(mailing)) {
      newErrors.mailingName = "Emojis are not allowed.";
    }

    if (!text(supplier.phoneNo)) {
      newErrors.phoneNo = "Phone No. is required.";
    } else if (phoneIssue(supplier.phoneNo)) {
      newErrors.phoneNo = phoneIssue(supplier.phoneNo);
    }

    if (!text(supplier.officeAddress)) {
      newErrors.officeAddress = "Office Address is required.";
    } else if (EMOJI.test(supplier.officeAddress)) {
      newErrors.officeAddress = "Emojis are not allowed.";
    }
    if (EMOJI.test(supplier.factoryAddress || "")) {
      newErrors.factoryAddress = "Emojis are not allowed.";
    }

    if (!supplier.country) {
      newErrors.country = "Country is required.";
    }
    // State, City and Pincode are required for India only (other countries may leave them empty)
    if (!supplier.state && isIndia(supplier.country)) {
      newErrors.state = "State is required.";
    }
    // City and Pincode only required for India
    if (isIndia(supplier.country)) {
      if (!supplier.city) {
        newErrors.city = "City is required.";
      }
      if (!supplier.pincode) {
        newErrors.pincode = "Pincode is required.";
      } else if (!PINCODE.test(supplier.pincode)) {
        newErrors.pincode = PINCODE_MESSAGE;
      }
    }

    // PAN and GST No: format, the GST's last character, and the PAN must be the one inside the GST No
    const gst = text(supplier.gstNo).toUpperCase();
    const issues = gstPanIssues(supplier.gstNo, supplier.pan);
    if (issues.pan) newErrors.pan = issues.pan;

    // GST No: a registered, composition or SEZ supplier must have one; an unregistered or overseas supplier must not
    const registration = supplier.gstRegistrationType || "registered";
    if (gst) {
      if (issues.gstNo) {
        newErrors.gstNo = issues.gstNo;
      } else if (!GST_REQUIRED.includes(registration)) {
        newErrors.gstNo = "An unregistered or overseas supplier has no GST No: remove it or change the GST Registration.";
      }
    } else if (GST_REQUIRED.includes(registration)) {
      newErrors.gstNo = "GST No is required for this GST Registration. Choose Unregistered if the supplier has none.";
    }

    // A person's name as the factory writes it: "Mr. Dhaval, & Mr. Sumit", "Viren(shrenik)"; no digits
    if (!text(supplier.concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name is required.";
    } else if (!PERSON_NAME.test(supplier.concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name takes letters and . , & ( ) ' / - only.";
    }

    if (!text(supplier.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    } else if (phoneIssue(supplier.concernPersonPhoneNo)) {
      newErrors.concernPersonPhoneNo = phoneIssue(supplier.concernPersonPhoneNo);
    }

    // Payment terms: chosen from the server's list (a draft PO takes only those)
    if (!text(supplier.paymentTerms)) {
      newErrors.paymentTerms = "Payment Terms is required.";
    }

    // Email validation (required & valid format)
    if (!text(supplier.email)) {
      newErrors.email = "Email is required.";
    } else if (!EMAIL.test(text(supplier.email))) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (!text(supplier.concernPersonEmail)) {
      newErrors.concernPersonEmail = "Concern Person Email is required.";
    } else if (!EMAIL.test(text(supplier.concernPersonEmail))) {
      newErrors.concernPersonEmail = "Please enter a valid email address.";
    }

    // Website validation - (optional) - must be valid URL
    const website = text(supplier.website);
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

    // What it supplies (owner 2026-12-13: one Supplier screen for material, tooling and job work): at least one
    if (!(supplier.roles ?? []).length) newErrors.roles = "Tick what the supplier supplies.";
    // Item type validation (a material supplier: one supplier handles one item type)
    if (suppliesMaterial(supplier) && (!supplier.itemTypes || supplier.itemTypes.length === 0)) {
      newErrors.itemType = "Item Type is required.";
    }

    setErrors(newErrors);
    return newErrors;
  };

  const isDirty = id ? !isEqual(supplier, initialSupplier) : true;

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

    setSupplier((prev) => ({
      ...prev,
      ...updates,
    }));
    clearError(name);
  };

  // Set one box and clear its red message (the person is correcting it)
  const setField = (name, value) => {
    setSupplier((prev) => ({ ...prev, [name]: value }));
    clearError(name);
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
    transformData: (data) => {
      // The server keeps names, not the places' codes; Office Address is the address (the separate "Address" is gone)
      const { address: _address, dist: _dist, ...rest } = data; 
      const trim = (v) => (typeof v === "string" ? v.trim() : v);
      return {
        ...rest,
        supplierName: trim(data.supplierName),
        mailingName: trim(data.mailingName),
        officeAddress: trim(data.officeAddress),
        factoryAddress: trim(data.factoryAddress),
        phoneNo: trim(data.phoneNo),
        concernPersonName: trim(data.concernPersonName),
        concernPersonPhoneNo: trim(data.concernPersonPhoneNo),
        paymentTerms: trim(data.paymentTerms),
        website: trim(data.website),
        email: String(data.email || "").trim().toLowerCase(),
        concernPersonEmail: String(data.concernPersonEmail || "").trim().toLowerCase(),
        gstNo: String(data.gstNo || "").trim().toUpperCase(),
        pan: String(data.pan || "").trim().toUpperCase(),
        status: Number(data.status),
      };
    },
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
                  onChange={(e) => { setField("gstRegistrationType", e.target.value); clearError("gstNo"); }}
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
                  <CustomFormLabel>Supplier ID</CustomFormLabel>
                  <CustomInput
                    placeholder="Auto-generated (e.g. PARS0001)"
                    value={supplier.supplierCode}
                    isReadOnly={true}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>
                <FormControl isRequired isInvalid={errors.supplierName}>
                  <CustomFormLabel>Supplier Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Supplier Name"
                    value={supplier.supplierName}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("supplierName", e.target.value)}
                    maxLength={50}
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
                    type="text"
                    value={supplier.phoneNo || ""}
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
              <SimpleGrid columns={{ base: 1, md: 3 }} mt={4} spacing={4} w="100%">
                <FormControl isRequired isInvalid={errors.officeAddress}>
                  <CustomFormLabel>Office Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Office Address"
                    as="textarea"
                    value={supplier.officeAddress}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("officeAddress", e.target.value.slice(0, 100))}
                    isAddress={true}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                  />
                  {errors.officeAddress && (
                    <FormErrorMessage>{errors.officeAddress}</FormErrorMessage>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.factoryAddress}>
                  <CustomFormLabel>Factory Address</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Factory Address"
                    as="textarea"
                    value={supplier.factoryAddress}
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
                <FormControl isRequired={isIndia(supplier.country)} isInvalid={errors.state}>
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
                    isDisabled={(!supplier.state && isIndia(supplier.country)) || isReadOnly}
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
                    value={supplier.website}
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
                    value={supplier.pan}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("pan", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))}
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
                    onChange={(e) => setField("concernPersonName", e.target.value.slice(0, 50))}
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
                    onChange={(e) => setField("concernPersonPhoneNo", e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 20))}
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
                    value={supplier.paymentTerms || ""}
                    isDisabled={isReadOnly}
                    onChange={(e) => setField("paymentTerms", e.target.value)}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {termsOptions(supplier.paymentTerms).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </CustomSelect>
                  {/* Its schedule in words (Payment Terms Template) */}
                  {enumOptions("paymentTerms").find((t) => t.value === supplier.paymentTerms)?.scheduleWords && (
                    <Text fontSize="xs" color="gray.600" mt={0.5}>{enumOptions("paymentTerms").find((t) => t.value === supplier.paymentTerms).scheduleWords}</Text>
                  )}
                  {errors.paymentTerms && (
                    <FormErrorMessage>{errors.paymentTerms}</FormErrorMessage>
                  )}
                </FormControl>
                {/* Its Default Price List (ERPNext's Supplier: a buying list its PO rates start from) */}
                <FormControl>
                  <CustomFormLabel>Default Price List</CustomFormLabel>
                  <CustomSelect
                    placeholder="None (the item group's, else the buying setting's)"
                    aria-label="Default Price List"
                    value={supplier.defaultPriceListId || ""}
                    isDisabled={isReadOnly}
                    onChange={(e) => setField("defaultPriceListId", e.target.value || "")}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {supplier.defaultPriceListId && !buyingLists.some((l) => l._id === supplier.defaultPriceListId) && <option value={supplier.defaultPriceListId}>Disabled price list (kept)</option>}
                    {buyingLists.map((l) => <option key={l._id} value={l._id}>{l.priceListName}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl isInvalid={errors.whatsappNumber}>
                  <CustomFormLabel>WhatsApp Number</CustomFormLabel>
                  <CustomInput
                    placeholder="e.g. +91 98250 12345"
                    value={supplier.whatsappNumber || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setField("whatsappNumber", e.target.value.replace(/[^\d+\s-]/g, "").slice(0, 20))}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.whatsappNumber ? (
                    <FormErrorMessage>{errors.whatsappNumber}</FormErrorMessage>
                  ) : (
                    <Text fontSize="10px" color="gray.500" mt={0.5}>For RFQs and POs on WhatsApp. 10-digit numbers get +91.</Text>
                  )}
                </FormControl>
                <FormControl isInvalid={errors.whatsappGroupId}>
                  <CustomFormLabel>WhatsApp Group</CustomFormLabel>
                  <WhatsAppGroupSelect
                    value={supplier.whatsappGroupId || ""}
                    isReadOnly={isReadOnly}
                    onChange={(id) => setField("whatsappGroupId", id)}
                    hint="With a group, RFQs and POs go to the group, not the number."
                  />
                  {errors.whatsappGroupId && <FormErrorMessage>{errors.whatsappGroupId}</FormErrorMessage>}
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
                <FormControl isRequired isInvalid={errors.roles} data-testid="supplier-roles">
                  <CustomFormLabel>Supplies</CustomFormLabel>
                  <HStack spacing={4} wrap="wrap">
                    {SUPPLIES.map((r) => (
                      <Checkbox
                        key={r.key}
                        size="sm"
                        isChecked={(supplier.roles ?? []).includes(r.key)}
                        isDisabled={isReadOnly}
                        onChange={(e) => {
                          const now = supplier.roles ?? [];
                          setField("roles", e.target.checked ? SUPPLIES.map((x) => x.key).filter((k) => k === r.key || now.includes(k)) : now.filter((k) => k !== r.key));
                          clearError("roles");
                        }}
                      >
                        <Text fontSize="xs">{r.label}</Text>
                      </Checkbox>
                    ))}
                  </HStack>
                  {errors.roles && <FormErrorMessage>{errors.roles}</FormErrorMessage>}
                </FormControl>
                <FormControl isRequired={suppliesMaterial(supplier)} isInvalid={errors.itemType}>
                  <CustomFormLabel>Item Type Supplied</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Item Type"
                    value={supplier.itemTypes?.[0] || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setField("itemTypes", e.target.value ? [e.target.value] : []);
                      clearError("itemType");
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
                {id && (
                  <CreatedInfoFields
                    createdAt={supplier.createdAt}
                    createdBy={supplier.createdBy}
                    colSpan={2}
                  />
                )}
              </SimpleGrid>
            </SectionLayout>
            {/* Its people and addresses (report 2026-12-01: ERPNext's Contact and Address); a saved supplier only */}
            {id && !isQuickAdd && (
              <>
                <AddressContactsSection kind="supplier" partyId={id} canEdit={!isReadOnly} onChanged={refreshLinkedFields} />
              </>
            )}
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
