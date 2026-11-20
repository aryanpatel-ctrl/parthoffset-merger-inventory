import {
  Box,
  Divider,
  FormControl,
  FormErrorMessage,
  Modal,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalOverlay,
  ModalBody,
  SimpleGrid,
  Text,
  Radio,
  RadioGroup,
  Stack,
  Checkbox,
  Flex,
  Image,
  IconButton,
  Spinner,
  InputGroup,
  InputRightElement,
} from "@chakra-ui/react";
import { useCustomToast, useGSTVerification, useMultiLocationCascade, useArrayField, usePincodeLookup } from "../../../hooks";
import { BiRefresh, BiCheck } from "react-icons/bi";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import { clientService, locationService } from "../../../api/services";
import { useEffect, useState, useCallback, useRef } from "react";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSelect from "../forms/CustomSelect";
import CustomCombobox from "../forms/CustomCombobox";
import StatusSelect from "../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import { getErrorMessage } from "../../../api/query/queryClient";
import CustomButton from "../forms/CustomButton";

const initialClientState = {
  clientCode: "",
  clientName: "",
  mailingName: "",
  companyNumber: "",
  officeAddress: "",
  officeCountry: { name: "India", iso2: "IN" },
  officeState: null,
  officeCity: null,
  officeDist: "",
  officePincode: "",
  factoryAddress: "",
  factoryCountry: { name: "India", iso2: "IN" },
  factoryState: null,
  factoryCity: null,
  factoryDist: "",
  factoryPincode: "",
  email: "",
  website: "",
  pan: "",
  gstNo: "",
  concernPersonName: "",
  concernPersonPhoneNo: "",
  concernPersonEmail: "",
  officeConcernPersonName: "",
  officeConcernPersonPhoneNo: "",
  officeConcernPersonEmail: "",
  factoryConcernPersonName: "",
  factoryConcernPersonPhoneNo: "",
  factoryConcernPersonEmail: "",
  status: "1",
  isFactory: "false",
  isSameAddress: false,
  addMoreFactories: "false",
  factoryUnits: [],
};

// Empty factory unit template
const emptyFactoryUnit = {
  unitName: "",
  address: "",
  country: { name: "India", iso2: "IN" },
  state: null,
  city: null,
  dist: "",
  pincode: "",
  concernPersonName: "",
  concernPersonPhoneNo: "",
  concernPersonEmail: "",
};

export default function CustomClientModel({ isOpen, onClose, onSuccess }) {

  const [client, setClient] = useState(initialClientState);
  const [errors, setErrors] = useState({});
  const [isSameAddress, setIsSameAddress] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(false);
  const emailDuplicateCheckSeqRef = useRef(0);

  const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
  const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  const emailRegex = /^[a-zA-Z0-9._%+-]+@([a-zA-Z0-9-]+\.)+[a-zA-Z]{3,}$/;

  const validateEmail = (val) => {
    const email = String(val || "").trim();
    if (!email) return null;
    if (email.length > 254) return "Email must not exceed 254 characters.";
    if (email.includes("..")) return "Email cannot contain consecutive dots.";
    if (email.includes(".@") || email.includes("@.")) return "Email cannot have a dot next to the '@' symbol.";
    const regex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
    if (!regex.test(email)) return "Enter a valid email address (e.g., example@domain.com).";
    return null;
  };

  const validateWebsite = (val) => {
    const website = String(val || "").trim();
    if (!website) return null;
    if (website.length < 3 || website.length > 250) return "Website must be between 3 and 250 characters.";
    if (website.toLowerCase().includes("http//") || website.toLowerCase().includes("https//")) return "Enter a valid website URL (missing ':' after protocol).";
    if (website.includes("..")) return "Website URL cannot contain consecutive dots.";
    const regex = /^(?:https?:\/\/)?(?:www\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}(?:\/.*)?$/;
    if (!regex.test(website)) return "Enter a valid website URL (e.g., example.com or https://example.com).";
    return null;
  };

  const { showSuccess, showError } = useCustomToast();

  // Location Cascading Hook (handles office + factory sections)
  const locationHook = useMultiLocationCascade({
    sections: ['office', 'factory'],
    values: {
      office: { country: client.officeCountry, state: client.officeState },
      factory: { country: client.factoryCountry, state: client.factoryState },
    },
    onChange: (section, field, value) => {
      const prefix = section === 'office' ? 'office' : 'factory';
      const fieldMap = { country: 'Country', state: 'State', city: 'City' };
      handleChange(`${prefix}${fieldMap[field]}`, value);
    },
  });

  const { countries } = locationHook;
  const officeStates = locationHook.office?.states || [];
  const officeCities = locationHook.office?.cities || [];
  const factoryStates = locationHook.factory?.states || [];
  const factoryCities = locationHook.factory?.cities || [];

  const { isPincodeLoading, isManualFallback, setManualFallback, handlePincodeChange } = usePincodeLookup();
  const [pincodeHelpMessages, setPincodeHelpMessages] = useState({});

  // Factory Units Array Field Hook (max 2 additional units)
  const {
    addItem: addFactoryUnit,
    removeItem: removeFactoryUnit,
    updateItem: updateFactoryUnitField,
    updateItemFields: updateFactoryUnitFields,
    getHelpers: getFactoryUnitHelpers,
  } = useArrayField({
    setFormData: setClient,
    fieldName: "factoryUnits",
    emptyItem: emptyFactoryUnit,
    minItems: 0,
    maxItems: 2,
  });

  // State for factory unit location dropdowns (states/cities per unit)
  const [unitLocationData, setUnitLocationData] = useState([]);

  // Fetch states/cities for factory units when country/state changes
  useEffect(() => {
    const fetchUnitLocations = async () => {
      const newLocationData = await Promise.all(
        (client.factoryUnits || []).map(async (unit, index) => {
          const existing = unitLocationData[index] || { states: [], cities: [] };
          let states = existing.states;
          let cities = existing.cities;

          // Fetch states if country changed
          if (unit.country?.iso2) {
            try {
              const res = await locationService.getStates(unit.country.iso2);
              states = res.status ? res.data || [] : [];
            } catch { states = []; }
          } else {
            states = [];
          }

          // Fetch cities if state changed
          if (unit.country?.iso2 && unit.state?.iso2) {
            if (isIndia(unit.country)) {
              // For India, city dropdown is filtered by pincode (Data.gov.in)
            } else {
              try {
                const res = await locationService.getCities(unit.country.iso2, unit.state.iso2);
                cities = res.status ? res.data || [] : [];
              } catch { cities = []; }
            }
          } else {
            cities = [];
          }

          return { states, cities };
        })
      );
      setUnitLocationData(newLocationData);
    };

    if (client.factoryUnits?.length > 0) {
      fetchUnitLocations();
    }
  }, [
    client.factoryUnits?.map(u => `${u.country?.iso2}-${u.state?.iso2}`).join(",")
  ]);

  // Helper to handle factory unit field changes with cascading resets
  const handleUnitFieldChange = (index, field, value) => {
    if (field === "country") {
      // Reset state, city, dist, pincode when country changes
      updateFactoryUnitField(index, "country", value);
      updateFactoryUnitField(index, "state", null);
      updateFactoryUnitField(index, "city", null);
      updateFactoryUnitField(index, "dist", "");
      updateFactoryUnitField(index, "pincode", "");
    } else if (field === "state") {
      // Reset city, dist, pincode when state changes
      updateFactoryUnitField(index, "state", value);
      updateFactoryUnitField(index, "city", null);
      updateFactoryUnitField(index, "dist", "");
      updateFactoryUnitField(index, "pincode", "");
    } else {
      updateFactoryUnitField(index, field, value);
    }
    // Clear error
    setErrors(prev => {
      const next = { ...prev };
      delete next[`unit_${index}_${field}`];
      return next;
    });
  };

  // Add factory unit with auto-generated name
  const handleAddFactoryUnit = () => {
    const unitNumber = (client.factoryUnits?.length || 0) + 2;
    const { canAdd } = getFactoryUnitHelpers();
    if (canAdd) {
      addFactoryUnit({
        ...emptyFactoryUnit,
        unitName: `Unit ${unitNumber}`,
      });
    }
  };

  // GST Verification Handler
  const handleGSTSuccess = useCallback(async (gstData, extractedData) => {
    const { legalName, tradeName, address, pincode, country, state, city, district, states: extractedStates, cities: extractedCities } = extractedData;

    setClient((prev) => {
      const updates = {
        clientName: legalName || prev.clientName,
        mailingName: tradeName || legalName || prev.mailingName,
        officeAddress: address || prev.officeAddress,
        officeDist: district || city?.name || prev.officeDist,
        officePincode: pincode || prev.officePincode,
        officeCountry: country || prev.officeCountry,
        officeState: state || prev.officeState,
        officeCity: city || prev.officeCity,
      };
      if (gstRegex.test(client.gstNo)) {
        updates.pan = client.gstNo.substring(2, 12);
      } else {
        updates.pan = "";
      }
      return { ...prev, ...updates };
    });

    // Sync states/cities from GST auto-fill
    const statesToSet = extractedStates || extractedData.allStates;
    const citiesToSet = extractedCities || extractedData.allCities;
    if (statesToSet && statesToSet.length > 0) {
      locationHook.office?.setStates(statesToSet);
    }
    if (citiesToSet && citiesToSet.length > 0) {
      locationHook.office?.setCities(citiesToSet);
    }
    setManualFallback("office", false);
    setPincodeHelpMessages((prev) => ({ ...prev, office: "" }));

    setIsDetailsVisible(true);
  }, [client.gstNo, locationHook.office, setManualFallback]);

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
    reset: resetGST,
    errors: gstErrors,
  } = useGSTVerification({
    gstNo: client.gstNo,
    onSuccess: handleGSTSuccess,
    onError: (msg) => showError(msg),
    autoFillLocation: true,
    countries: countries,
  });

  const handleSkip = () => {
    gstSkip();
    setIsDetailsVisible(true);
    setErrors((prev) => {
      const next = { ...prev };
      delete next.gstNo;
      return next;
    });
  };

  // Fetch captcha and next auto-generated code when modal opens
  useEffect(() => {
    if (isOpen) {
      if (!client.clientCode) {
        clientService.getNextCode().then((res) => {
          const nextCode = res?.data?.data?.clientCode || res?.data?.clientCode;
          if (nextCode) {
            setClient((prev) => ({ ...prev, clientCode: nextCode }));
          }
        }).catch(() => { });
      }
      if (!isDetailsVisible) {
        fetchCaptcha();
      }
    }
  }, [isOpen, isDetailsVisible, fetchCaptcha]);

  // Reset form when modal opens
  useEffect(() => {
    if (isOpen) {
      resetForm();
    }
  }, [isOpen]);

  useEffect(() => {
    if (isSameAddress) {
      setClient((prev) => ({
        ...prev,
        factoryAddress: prev.officeAddress,
        factoryCountry: prev.officeCountry,
        factoryState: prev.officeState,
        factoryCity: prev.officeCity,
        factoryDist: prev.officeDist,
        factoryPincode: prev.officePincode,
        factoryConcernPersonName: prev.officeConcernPersonName,
        factoryConcernPersonPhoneNo: prev.officeConcernPersonPhoneNo,
        factoryConcernPersonEmail: prev.officeConcernPersonEmail,
      }));
      // Sync factory location lists from office
      locationHook.factory?.setStates(officeStates);
      locationHook.factory?.setCities(officeCities);
    }
  }, [
    isSameAddress,
    client.officeAddress,
    client.officeCountry,
    client.officeState,
    client.officeCity,
    client.officeDist,
    client.officePincode,
    client.officeConcernPersonName,
    client.officeConcernPersonPhoneNo,
    client.officeConcernPersonEmail,
    officeStates,
    officeCities,
    locationHook.factory,
  ]);

  const handleFactoryToggle = (value) => {
    handleChange("isFactory", value);
    if (value === "false") {
      setIsSameAddress(false);
      setClient((prev) => ({
        ...prev,
        isSameAddress: false,
        factoryAddress: "",
        factoryCountry: null,
        factoryState: null,
        factoryCity: null,
        factoryDist: "",
        factoryPincode: "",
        factoryConcernPersonName: "",
        factoryConcernPersonPhoneNo: "",
        factoryConcernPersonEmail: "",
        addMoreFactories: "false",
        factoryUnits: [],
      }));
      locationHook.factory?.setStates([]);
      locationHook.factory?.setCities([]);
    }
  };

  const handleSameAddressToggle = (checked) => {
    setIsSameAddress(checked);
    setClient((prev) => ({ ...prev, isSameAddress: checked }));
    if (!checked) {
      setClient((prev) => ({
        ...prev,
        factoryAddress: "",
        factoryCountry: null,
        factoryState: null,
        factoryCity: null,
        factoryDist: "",
        factoryPincode: "",
        factoryConcernPersonName: "",
        factoryConcernPersonPhoneNo: "",
        factoryConcernPersonEmail: "",
      }));
      // Clear factory location lists
      locationHook.factory?.setStates([]);
      locationHook.factory?.setCities([]);
    } else {
      // Clear factory errors if checked
      setErrors((prev) => {
        const next = { ...prev };
        delete next.factoryAddress;
        delete next.factoryCountry;
        delete next.factoryState;
        delete next.factoryCity;
        delete next.factoryDist;
        delete next.factoryPincode;
        return next;
      });
    }
  };

  const validatePincode = (fieldName, value) => {
    let error = "";
    const isPincodeIndia = fieldName === "officePincode"
      ? isIndia(client.officeCountry)
      : isIndia(client.factoryCountry);

    // Leaving the box empty says nothing: "Pincode is required." is shown when Add is pressed (validate), as for every other field
    if (!value) return;
    if (value) {
      if (isPincodeIndia) {
        if (!/^\d{6}$/.test(value)) {
          error = "Pincode must be exactly 6 digits.";
        }
      } else {
        if (!/^[a-zA-Z0-9-]+$/.test(value)) {
          error = "Pincode allows only alphanumeric characters and hyphens.";
        } else if (value.length > 15) {
          error = "Maximum 15 characters allowed.";
        }
      }
    }
    setErrors((prev) => ({ ...prev, [fieldName]: error }));
  };

  // Helper to check if country is India
  const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";

  useEffect(() => {
    if (countries?.length > 0) {
      const india = countries.find((c) => isIndia(c));
      if (india) {
        setClient((prev) => ({
          ...prev,
          officeCountry: prev.officeCountry || india,
          factoryCountry: prev.factoryCountry || india,
        }));
      }
    }
  }, [countries]);

  const hasSelectedLocation = (location) => {
    if (!location) return false;
    if (typeof location === "string") return location.trim().length > 0;
    return !!String(location.id ?? location.iso2 ?? location.name ?? "").trim();
  };

  const validate = () => {
    let newErrors = {};

    // Regex patterns
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex =
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;

    // Safely coerce and trim all string inputs
    const clientCode = String(client.clientCode || "").trim();
    const clientName = String(client.clientName || "").trim();
    const mailingName = String(client.mailingName || "").trim();
    const companyNumber = String(client.companyNumber || "").trim();
    const officeAddress = String(client.officeAddress || "").trim();
    const officeDist = String(client.officeDist || "").trim();
    const officePincode = String(client.officePincode || "").trim();
    const factoryAddress = String(client.factoryAddress || "").trim();
    const factoryDist = String(client.factoryDist || "").trim();
    const factoryPincode = String(client.factoryPincode || "").trim();
    const gstNo = String(client.gstNo || "").trim();
    const pan = String(client.pan || "").trim();
    const officeConcernPersonName = String(client.officeConcernPersonName || "").trim();
    const officeConcernPersonPhoneNo = String(client.officeConcernPersonPhoneNo || "").trim();
    const officeConcernPersonEmail = String(client.officeConcernPersonEmail || "").trim();
    const factoryConcernPersonName = String(client.factoryConcernPersonName || "").trim();
    const factoryConcernPersonPhoneNo = String(client.factoryConcernPersonPhoneNo || "").trim();
    const factoryConcernPersonEmail = String(client.factoryConcernPersonEmail || "").trim();
    const email = String(client.email || "").trim();
    const website = String(client.website || "").trim();

    // Client ID - Required
    if (!clientCode) {
      newErrors.clientCode = "Client ID is required.";
    } else if (!/^[A-Za-z0-9\s\-._/&@#()]+$/.test(clientCode)) {
      newErrors.clientCode = "Client ID allows only letters, numbers, spaces, and special characters (- . _ / & @ # ( )).";
    } else if (clientCode.length > 30) {
      newErrors.clientCode = "Maximum 30 characters allowed.";
    }

    // Client Name - Required, Max: 50, No Emojis
    if (!clientName) {
      newErrors.clientName = "Client Name is required.";
    } else if (clientName.length < 1) {
      newErrors.clientName = "Minimum 1 character required.";
    } else if (clientName.length > 50) {
      newErrors.clientName = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(clientName)) {
      newErrors.clientName = "Emojis are not allowed.";
    }

    if (!email) newErrors.email = "Email is required.";

    // Mailing Name - Required
    if (!mailingName) newErrors.mailingName = "Mailing Name is required.";

    if (!companyNumber) {
      newErrors.companyNumber = "Company phone no. is required.";
    } else if (!/^[0-9+\s]+$/.test(companyNumber)) {
      newErrors.companyNumber = "Company phone no. must be numeric, '+', and spaces only.";
    } else {
      const strippedCompanyNumber = companyNumber.replace(/\s+/g, "");
      if (strippedCompanyNumber.length > 15) {
        newErrors.companyNumber = "Maximum 15 characters allowed.";
      } else if (strippedCompanyNumber.length < 10) {
        newErrors.companyNumber = "Please enter a valid mobile number (min 10 digits).";
      }
    }

    // Office Address - Required
    if (!officeAddress) newErrors.officeAddress = "Office Address is required.";
    if (!client.officeCountry) newErrors.officeCountry = "Office Country is required.";

    // State, City, Dist, Pincode - Only required for India
    if (isIndia(client.officeCountry)) {
      if (!hasSelectedLocation(client.officeState)) newErrors.officeState = "Office State is required.";
      if (!hasSelectedLocation(client.officeCity)) newErrors.officeCity = "Office City is required.";
      if (!officeDist) newErrors.officeDist = "Office Dist is required.";
      if (!officePincode) {
        newErrors.officePincode = "Office Pincode is required.";
      } else if (!/^\d{6}$/.test(officePincode)) {
        newErrors.officePincode = "Pincode must be exactly 6 digits.";
      }
    } else if (officePincode) {
      if (!/^[a-zA-Z0-9-]+$/.test(officePincode)) {
        newErrors.officePincode = "Pincode allows only alphanumeric characters and hyphens.";
      } else if (officePincode.length > 15) {
        newErrors.officePincode = "Maximum 15 characters allowed.";
      }
    }

    // Factory Address validation (if factory exists)
    if (client.isFactory === "true") {
      if (!factoryAddress) newErrors.factoryAddress = "Factory Address is required.";
      if (!client.factoryCountry) newErrors.factoryCountry = "Factory Country is required.";

      // State, City, Dist, Pincode - Only required for India
      if (isIndia(client.factoryCountry)) {
        if (!hasSelectedLocation(client.factoryState)) newErrors.factoryState = "Factory State is required.";
        if (!hasSelectedLocation(client.factoryCity)) newErrors.factoryCity = "Factory City is required.";
        if (!factoryDist) newErrors.factoryDist = "Factory Dist is required.";
        if (!factoryPincode) {
          newErrors.factoryPincode = "Factory Pincode is required.";
        } else if (!/^\d{6}$/.test(factoryPincode)) {
          newErrors.factoryPincode = "Pincode must be exactly 6 digits.";
        }
      } else if (factoryPincode) {
        if (!/^[a-zA-Z0-9-]+$/.test(factoryPincode)) {
          newErrors.factoryPincode = "Pincode allows only alphanumeric characters and hyphens.";
        } else if (factoryPincode.length > 15) {
          newErrors.factoryPincode = "Maximum 15 characters allowed.";
        }
      }
    }

    // GST is optional and now allows unlimited length/any format

    // PAN is optional, but if provided must be valid
    if (pan && !panRegex.test(pan)) {
      newErrors.pan = "Invalid PAN format (e.g., ABCDE1234F).";
    }

    // Office Concern Person Validation
    if (!officeConcernPersonName) newErrors.officeConcernPersonName = "Concern Person Name is required.";
    if (!officeConcernPersonPhoneNo) {
      newErrors.officeConcernPersonPhoneNo = "Concern Person Phone No is required.";
    } else if (!/^[0-9+\s]+$/.test(officeConcernPersonPhoneNo)) {
      newErrors.officeConcernPersonPhoneNo = "Concern Person Phone No must be numeric, '+', and spaces only.";
    } else {
      const strippedOfficePhone = officeConcernPersonPhoneNo.replace(/\s+/g, "");
      if (strippedOfficePhone.length > 15) {
        newErrors.officeConcernPersonPhoneNo = "Maximum 15 characters allowed.";
      } else if (strippedOfficePhone.length < 10) {
        newErrors.officeConcernPersonPhoneNo = "Please enter a valid mobile number (min 10 digits).";
      }
    }

    const officeEmailErr = validateEmail(officeConcernPersonEmail);
    if (officeEmailErr) {
      newErrors.officeConcernPersonEmail = officeEmailErr;
    }

    // Factory Concern Person Validation (if factory exists)
    if (client.isFactory === "true") {
      if (!factoryConcernPersonName) newErrors.factoryConcernPersonName = "Concern Person Name is required.";
      if (!factoryConcernPersonPhoneNo) {
        newErrors.factoryConcernPersonPhoneNo = "Concern Person Phone No is required.";
      } else if (!/^[0-9+\s]+$/.test(factoryConcernPersonPhoneNo)) {
        newErrors.factoryConcernPersonPhoneNo = "Concern Person Phone No must be numeric, '+', and spaces only.";
      } else {
        const strippedFactoryPhone = factoryConcernPersonPhoneNo.replace(/\s+/g, "");
        if (strippedFactoryPhone.length > 15) {
          newErrors.factoryConcernPersonPhoneNo = "Maximum 15 characters allowed.";
        } else if (strippedFactoryPhone.length < 10) {
          newErrors.factoryConcernPersonPhoneNo = "Please enter a valid mobile number (min 10 digits).";
        }
      }

      const factoryEmailErr = validateEmail(factoryConcernPersonEmail);
      if (factoryEmailErr) {
        newErrors.factoryConcernPersonEmail = factoryEmailErr;
      }

      // Validate additional factory units (only if addMoreFactories is "true")
      if (client.addMoreFactories === "true") {
        (client.factoryUnits || []).forEach((unit, index) => {
          if (!unit.address) newErrors[`unit_${index}_address`] = "Address is required.";
          if (!unit.country) newErrors[`unit_${index}_country`] = "Country is required.";

          // State, City, Dist, Pincode - Only required for India
          if (isIndia(unit.country)) {
            if (!hasSelectedLocation(unit.state)) newErrors[`unit_${index}_state`] = "State is required.";
            if (!hasSelectedLocation(unit.city)) newErrors[`unit_${index}_city`] = "City is required.";
            if (!unit.dist) newErrors[`unit_${index}_dist`] = "Dist is required.";
            if (!unit.pincode) {
              newErrors[`unit_${index}_pincode`] = "Pincode is required.";
            } else if (!/^\d{6}$/.test(String(unit.pincode))) {
              newErrors[`unit_${index}_pincode`] = "Pincode must be exactly 6 digits.";
            }
          } else if (unit.pincode) {
            const unitPincode = String(unit.pincode || "").trim();
            if (!/^[a-zA-Z0-9-]+$/.test(unitPincode)) {
              newErrors[`unit_${index}_pincode`] = "Pincode allows only alphanumeric characters and hyphens.";
            } else if (unitPincode.length > 15) {
              newErrors[`unit_${index}_pincode`] = "Maximum 15 characters allowed.";
            }
          }

          if (!unit.concernPersonName) newErrors[`unit_${index}_concernPersonName`] = "Name is required.";
          if (!unit.concernPersonPhoneNo) {
            newErrors[`unit_${index}_concernPersonPhoneNo`] = "Concern Person Phone No is required.";
          } else if (!/^[0-9+\s]+$/.test(unit.concernPersonPhoneNo)) {
            newErrors[`unit_${index}_concernPersonPhoneNo`] = "Phone must be numeric, '+', and spaces only.";
          } else {
            const strippedUnitPhone = unit.concernPersonPhoneNo.replace(/\s+/g, "");
            if (strippedUnitPhone.length > 15) {
              newErrors[`unit_${index}_concernPersonPhoneNo`] = "Maximum 15 characters allowed.";
            } else if (strippedUnitPhone.length < 10) {
              newErrors[`unit_${index}_concernPersonPhoneNo`] = "Please enter a valid mobile number (min 10 digits).";
            }
          }
          const unitEmailErr = validateEmail(unit.concernPersonEmail);
          if (unitEmailErr) {
            newErrors[`unit_${index}_concernPersonEmail`] = unitEmailErr;
          }
        });
      }
    }

    // Email validation - Required + format
    const mainEmailErr = validateEmail(email);
    if (mainEmailErr) {
      newErrors.email = mainEmailErr;
    }

    // Website validation - (optional) - must be valid URL
    const websiteErr = validateWebsite(website);
    if (websiteErr) {
      newErrors.website = websiteErr;
    }

    if (!client.status) newErrors.status = "Status is required.";
    console.log("Validation errors:", newErrors);
    setErrors(newErrors);
    return newErrors;
  };

  const handleChange = (name, value) => {
    let updates = { [name]: value };

    // Cascading address resets
    if (name === "officeCountry") {
      updates.officeState = null;
      updates.officeCity = null;
      updates.officeDist = "";
      updates.officePincode = "";
    } else if (name === "officeState") {
      updates.officeCity = null;
      updates.officeDist = "";
      // A pincode the lookup could not find (the address is being entered by hand: "select State and enter City") stays; one that
      // filled the address no longer matches a state changed by hand
      if (!isManualFallback("office")) updates.officePincode = "";
    } else if (name === "factoryCountry") {
      updates.factoryState = null;
      updates.factoryCity = null;
      updates.factoryDist = "";
      updates.factoryPincode = "";
    } else if (name === "factoryState") {
      updates.factoryCity = null;
      updates.factoryDist = "";
      if (!isManualFallback("factory")) updates.factoryPincode = "";
    }

    // Custom logic for GST -> PAN mapping
    if (name === "gstNo") {
      const val = value.toUpperCase();
      updates.gstNo = val;
      if (isIndia(client.officeCountry)) {
        const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
        if (gstRegex.test(val)) {
          updates.pan = val.substring(2, 12);
        } else {
          updates.pan = "";
        }
      }
    }

    setClient((prev) => ({
      ...prev,
      ...updates,
    }));

    // Clear errors for modified fields. An address field that is emptied (by hand, or by the reset when the state changes) is not
    // called "required" here: that is said when Add is pressed (validate), as for every other field. A "required" message already
    // shown stays on a field that is still empty
    setErrors((prev) => {
      const next = { ...prev };

      const currentOfficeCountry = updates.officeCountry !== undefined ? updates.officeCountry : client.officeCountry;
      const currentFactoryCountry = updates.factoryCountry !== undefined ? updates.factoryCountry : client.factoryCountry;

      const isOfficeIndia = isIndia(currentOfficeCountry);
      const isFactoryIndia = isIndia(currentFactoryCountry);

      const officeLocationFields = ["officeState", "officeCity", "officeDist", "officePincode"];
      const factoryLocationFields = ["factoryState", "factoryCity", "factoryDist", "factoryPincode"];

      Object.keys(updates).forEach((key) => {
        const val = updates[key];
        const isValEmpty = val === null || val === undefined || String(val).trim() === "";

        if (isValEmpty) {
          const isLocationField = (isOfficeIndia && officeLocationFields.includes(key)) || (isFactoryIndia && factoryLocationFields.includes(key));
          if (!(isLocationField && /is required\.$/.test(String(next[key] || "")))) delete next[key];
        } else {
          delete next[key];
        }
      });
      return next;
    });

    // Handle isFactory specific error clearing
    if (name === "isFactory") {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.factoryAddress;
        delete next.factoryCountry;
        delete next.factoryState;
        delete next.factoryCity;
        delete next.factoryDist;
        delete next.factoryPincode;
        delete next.factoryConcernPersonName;
        delete next.factoryConcernPersonPhoneNo;
        delete next.factoryConcernPersonEmail;
        return next;
      });
    }
  };

  const resetForm = useCallback(() => {
    setClient(initialClientState);
    setErrors({});
    setIsSameAddress(false);
    setIsDetailsVisible(false);
    setUnitLocationData([]);
    // Reset GST verification state
    resetGST();
    // Reset the cities (they come from a pincode or are typed). The states are NOT emptied: they depend only on the country, and
    // the reset puts the country back to India, which is usually the one it already was, so nothing would fetch them again.
    // Emptying them here left the State dropdown empty every time the popup opened. Another country's states are replaced by
    // India's when the country changes back (the hook fetches them then)
    locationHook.office?.setCities([]);
    locationHook.factory?.setCities([]);
  }, [resetGST, locationHook.office, locationHook.factory]);

  const checkDuplicateEmail = async (emailValue = client.email) => {
    const emailVal = String(emailValue || "").trim();
    const checkSeq = ++emailDuplicateCheckSeqRef.current;

    // Leaving the box empty says nothing: "Email is required." is shown when Add is pressed (validate), as for every other field
    if (!emailVal) return false;

    const emailErr = validateEmail(emailVal);
    if (emailErr) {
      setErrors((prev) => ({ ...prev, email: emailErr }));
      return false;
    }

    try {
      // The clients whose email contains the typed text (the list's own search), then the exact match among them, ignoring case.
      // The list does not run a MongoDB-style filter on the email: it returned the first client whatever the email was, so every
      // new email was reported as already used as soon as one client existed
      const checkRes = await clientService.getAll({ search: emailVal, searchFields: "email", status: "all", limit: 20 });
      if (checkSeq !== emailDuplicateCheckSeqRef.current) return false;

      const found = checkRes?.data?.data?.data || checkRes?.data?.data || checkRes?.data || [];
      const existing = Array.isArray(found) ? found.filter((c) => String(c?.email || "").trim().toLowerCase() === emailVal.toLowerCase()) : [];
      if (existing.length > 0) {
        setErrors((prev) => ({ ...prev, email: "Email already exists." }));
        return true;
      }

      setErrors((prev) => {
        if (prev.email !== "Email already exists.") return prev;
        const next = { ...prev };
        delete next.email;
        return next;
      });
      return false;
    } catch (e) {
      console.warn('Email uniqueness check failed:', e);
      return false;
    }
  };

  const create = async () => {
    console.log("Create triggered with client:", client);
    const valErrors = validate();
    if (Object.keys(valErrors).length > 0) {
      console.log("Validation failed:", valErrors);
      // alert("Please fix the following errors:\n" + Object.values(valErrors).join("\n"));
      return;
    }

    const hasDuplicateEmail = await checkDuplicateEmail(client.email);
    if (hasDuplicateEmail) return;

    const payload = { ...client };
    // Removed space stripping to preserve original formatting for phone numbers
    // if (payload.companyNumber) payload.companyNumber = payload.companyNumber.replace(/\\s+/g, "");
    // if (payload.officeConcernPersonPhoneNo) payload.officeConcernPersonPhoneNo = payload.officeConcernPersonPhoneNo.replace(/\\s+/g, "");
    // if (payload.factoryConcernPersonPhoneNo) payload.factoryConcernPersonPhoneNo = payload.factoryConcernPersonPhoneNo.replace(/\\s+/g, "");
    // if (payload.factoryUnits && Array.isArray(payload.factoryUnits)) {
    //   payload.factoryUnits = payload.factoryUnits.map(unit => ({
    //     ...unit,
    //     concernPersonPhoneNo: unit.concernPersonPhoneNo ? unit.concernPersonPhoneNo.replace(/\\s+/g, "") : unit.concernPersonPhoneNo
    //   }));
    // }

    if (payload.isFactory === "false" || payload.isFactory === false || payload.isFactory === 0) {
      payload.factoryAddress = null;
      payload.factoryCountry = null;
      payload.factoryState = null;
      payload.factoryCity = null;
      payload.factoryDist = null;
      payload.factoryPincode = null;
      payload.factoryConcernPersonName = null;
      payload.factoryConcernPersonPhoneNo = null;
      payload.factoryConcernPersonEmail = null;
      payload.isSameAddress = false;
      payload.addMoreFactories = "false";
      payload.factoryUnits = [];
    }

    // Clear factory units if addMoreFactories is "false"
    if (payload.addMoreFactories !== "true") {
      payload.factoryUnits = [];
    }

    // Convert to correct types for backend validation
    // isFactory: expects string "true" or "false"
    // isSameAddress: expects boolean true or false
    payload.isFactory = payload.isFactory === "true" || payload.isFactory === true ? "true" : "false";
    payload.isSameAddress = payload.isSameAddress === "true" || payload.isSameAddress === true ? true : false;
    payload.addMoreFactories = payload.addMoreFactories === "true" ? "true" : "false";

    try {
      const response = await clientService.create(payload);
      console.log("Create Response:", response);
      if (response.status == true) {
        const createdClient = response?.data?.data || response?.data || null;
        // As the product popup says it: a success toast at the top
        showSuccess("Client created successfully");
        resetForm();
        onClose(); // Close the modal
        if (onSuccess) onSuccess(createdClient); // Allow parent to refresh/select immediately
      } else {
        const errorMsg = typeof response.message === 'string' ? response.message : JSON.stringify(response.message || "Failed to create client.");
        showError(errorMsg);
      }
    } catch (error) {
      console.error("Error creating client:", error);

      let errorMsg = error.data?.message || error.message || "An error occurred while creating the client.";

      if (error.data?.errorFields && Array.isArray(error.data.errorFields)) {
        const backendErrors = {};
        error.data.errorFields.forEach(err => {
          backendErrors[err.field] = err.message;
        });
        setErrors(prev => ({ ...prev, ...backendErrors }));
      }
      errorMsg = getErrorMessage(error, errorMsg);

      showError(errorMsg);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={() => {
          resetForm();
          onClose();
        }}
        size="5xl"
        isCentered
        closeOnOverlayClick={false}
      >
        <ModalOverlay />
        <ModalContent p={0} maxH="90vh">
          <ModalHeader fontSize="sm" py={2}>Add New Client</ModalHeader>
          <ModalCloseButton />
          <ModalBody
            pt={0}
            overflowY="auto"
            overflowX="hidden"
            onWheelCapture={(e) => {
              const container = e.currentTarget;
              container.scrollTop += e.deltaY;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                // Submit only for text/number inputs or buttons
                // Skip for Radio, Checkbox, Select (as they have custom Enter handling or don't need it)
                const target = e.target;
                const isTextInput =
                  target.tagName === "INPUT" &&
                  (target.type === "text" ||
                    target.type === "number" ||
                    target.type === "email");

                if (isTextInput) {
                  create();
                }
              }
            }}
          >
            <Box px={3} pb={4}>
              <SectionLayout>
                <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                  <FormControl isInvalid={errors.gstNo || gstErrors.gstNo}>
                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">GST No</CustomFormLabel>
                    <Flex h={{ md: "3.5rem" }} align="center">
                      <CustomInput
                        placeholder="Enter GST No"
                        value={client.gstNo}
                        isReadOnly={false}
                        autoComplete="one-time-code"
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase();
                          const updates = { gstNo: val };
                          if (val.length >= 12) {
                            updates.pan = val.substring(2, 12);
                          } else {
                            updates.pan = "";
                          }
                          setClient((prev) => ({
                            ...prev,
                            ...updates,
                          }));
                          // Clear errors for gstNo and pan
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.gstNo;
                            delete next.pan;
                            return next;
                          });
                        }}
                        onFocus={() => {
                          if (!captchaData && !isDetailsVisible) {
                            fetchCaptcha();
                          }
                        }}
                        collection={"client"}
                        validationField={"gstNo"}
                        validationValue={client.gstNo}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Flex>
                    {(errors.gstNo || gstErrors.gstNo) && (
                      <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.gstNo || gstErrors.gstNo}</FormErrorMessage>
                    )}
                  </FormControl>

                  {!isDetailsVisible && (
                    <FormControl isInvalid={errors.captchaInput || gstErrors.captchaInput}>
                      <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Captcha</CustomFormLabel>
                      <Flex align="center" gap={2} h={{ md: "3.5rem" }}>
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
                                autoComplete="one-time-code"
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
                              {(errors.captchaInput || gstErrors.captchaInput) && (
                                <Text color="red" fontSize="12px" position="absolute" top="100%" left="0" mt="2px" whiteSpace="nowrap">
                                  {errors.captchaInput || gstErrors.captchaInput}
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
                    <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                      <FormControl isRequired isInvalid={errors.clientCode}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Client ID</CustomFormLabel>
                        <CustomInput
                          placeholder="Auto-generated Client ID"
                          value={client.clientCode}
                          isReadOnly={true}
                          isDisabled={true}
                          collection={"client"}
                          validationField={"clientCode"}
                          validationValue={client.clientCode}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.clientCode && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.clientCode}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.clientName}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Client Name</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Client Name"
                          value={client.clientName}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 150) {
                              handleChange("clientName", val);
                            }
                          }}
                          maxLength={150}
                          collection={"client"}
                          validationField={"clientName"}
                          validationValue={client.clientName}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.clientName && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.clientName}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.mailingName}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Mailing Name</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Mailing Name"
                          value={client.mailingName}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 150) {
                              handleChange("mailingName", val);
                            }
                          }}
                          maxLength={150}
                          collection={"client"}
                          validationField={"mailingName"}
                          validationValue={client.mailingName}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.mailingName && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.mailingName}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.companyNumber}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Company Phone no.</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Company Phone no."
                          value={client.companyNumber || ""}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/[^0-9+\s]/g, "");
                            if (val.length <= 15) {
                              handleChange("companyNumber", val);
                            }
                          }}
                          collection={"client"}
                          validationField={"companyNumber"}
                          validationValue={client.companyNumber}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.companyNumber && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.companyNumber}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isInvalid={errors.pan}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">PAN</CustomFormLabel>
                        <CustomInput
                          placeholder="Auto-generated from GST"
                          value={client.pan}
                          isReadOnly={true}
                          autoComplete="one-time-code"
                          collection={"client"}
                          validationField={"pan"}
                          validationValue={client.pan}
                          style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f0f0f0", cursor: "not-allowed" }}
                        />
                        {errors.pan && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.pan}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.email}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Email</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Email"
                          type="email"
                          value={client.email}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            handleChange("email", e.target.value);
                          }}
                          onBlur={(e) => {
                            checkDuplicateEmail(e.target.value);
                          }}
                          collection={"client"}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.email && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.email}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isInvalid={errors.website}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Website</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Website (e.g., https://example.com)"
                          type="url"
                          value={client.website}
                          autoComplete="one-time-code"
                          onChange={(e) =>
                            handleChange("website", e.target.value)
                          }
                          collection={"client"}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.website && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.website}</FormErrorMessage>
                        )}
                      </FormControl>
                    </SimpleGrid>
                  </SectionLayout>
                  <Divider my={2} />
                  <Text w={"100%"} fontWeight={"bold"} color={"#4C585B"} mb={4}>
                    Office Address
                  </Text>
                  <SectionLayout>
                    <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                      <FormControl isRequired isInvalid={errors.officeConcernPersonName}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Name</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Concern Person Name"
                          value={client.officeConcernPersonName}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 50) {
                              handleChange("officeConcernPersonName", val);
                            }
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.officeConcernPersonName && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeConcernPersonName}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.officeConcernPersonPhoneNo}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Phone No</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Concern Person Phone No"
                          value={client.officeConcernPersonPhoneNo || ""}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/[^0-9+\s]/g, "");
                            if (val.length <= 15) {
                              handleChange("officeConcernPersonPhoneNo", val);
                            }
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.officeConcernPersonPhoneNo && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeConcernPersonPhoneNo}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isInvalid={errors.officeConcernPersonEmail}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Email</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Concern Person Email"
                          type="email"
                          value={client.officeConcernPersonEmail}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            handleChange("officeConcernPersonEmail", e.target.value);
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.officeConcernPersonEmail && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeConcernPersonEmail}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.officeAddress}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Address</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Address"
                          as="textarea"
                          value={client.officeAddress}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 500) {
                              handleChange("officeAddress", val);
                            }
                          }}
                          isAddress={true}
                          collection={"client"}
                          validationField={"officeAddress"}
                          validationValue={client.officeAddress}
                          style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                          maxLength={500}
                        />
                        {errors.officeAddress && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeAddress}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired isInvalid={errors.officeCountry}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Country</CustomFormLabel>
                        <CustomSelect
                          placeholder="Select Country"
                          value={client.officeCountry?.iso2 || ""}
                          isSearchable
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const selectedCountry = countries.find(
                              (c) => c.iso2 === e.target.value
                            );
                            handleChange("officeCountry", selectedCountry);
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        >
                          {countries.map((c) => (
                            <option key={c.iso2} value={c.iso2}>
                              {c.name}
                            </option>
                          ))}
                        </CustomSelect>
                        {errors.officeCountry && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeCountry}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired={isIndia(client.officeCountry)} isInvalid={errors.officePincode}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Pincode</CustomFormLabel>
                        <InputGroup>
                          <CustomInput
                            placeholder="Enter Pincode"
                            type="text"
                            inputMode={isIndia(client.officeCountry) ? "numeric" : "text"}
                            maxLength={isIndia(client.officeCountry) ? 6 : 15}
                            value={client.officePincode}
                            autoComplete="one-time-code"
                            onChange={(e) => {
                              const raw = e.target.value || "";
                              if (isIndia(client.officeCountry)) {
                                const value = raw.replace(/\D/g, "").slice(0, 6);
                                handleChange("officePincode", value);
                                if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));

                                handlePincodeChange(value, officeStates, {
                                  key: "office",
                                  onClear: () => {
                                    setClient((prev) => ({
                                      ...prev,
                                      officeState: null,
                                      officeCity: null,
                                      officeDist: "",
                                    }));
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities([]);
                                    }
                                  },
                                  onSuccess: ({ state, district, statesList, cities }) => {
                                    setPincodeHelpMessages((prev) => ({ ...prev, office: "" }));
                                    const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                    if (statesList && statesList.length > 0 && locationHook.office?.setStates) {
                                      locationHook.office.setStates(statesList);
                                    }
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities(cities || []);
                                    }
                                    setClient((prev) => ({
                                      ...prev,
                                      officeCountry: prev.officeCountry || india,
                                      officeState: state || prev.officeState,
                                      officeDist: district || "",
                                      officeCity: null,
                                    }));
                                    if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));
                                    if (errors.officeCountry) setErrors((prev) => ({ ...prev, officeCountry: "" }));
                                    if (errors.officeState) setErrors((prev) => ({ ...prev, officeState: "" }));
                                    if (errors.officeDist) setErrors((prev) => ({ ...prev, officeDist: "" }));
                                  },
                                  onNotFound: ({ message, statesList }) => {
                                    setPincodeHelpMessages((prev) => ({ ...prev, office: message }));
                                    if (statesList && statesList.length > 0 && locationHook.office?.setStates) {
                                      locationHook.office.setStates(statesList);
                                    }
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities([]);
                                    }
                                  },
                                  onError: (msg, { isManualFallback }) => {
                                    if (!isManualFallback) {
                                      setErrors((prev) => ({ ...prev, officePincode: msg }));
                                    } else {
                                      setPincodeHelpMessages((prev) => ({ ...prev, office: msg }));
                                    }
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities([]);
                                    }
                                  },
                                });
                              } else {
                                const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                handleChange("officePincode", value);
                              }
                            }}
                            onBlur={() => validatePincode("officePincode", client.officePincode)}
                            collection={"client"}
                            validationField={"officePincode"}
                            validationValue={client.officePincode}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          />
                          {isPincodeLoading("office") && (
                            <InputRightElement h="100%" pr={2}>
                              <Spinner size="xs" color="blue.500" />
                            </InputRightElement>
                          )}
                        </InputGroup>
                        {pincodeHelpMessages.office && (
                          <Text fontSize="11px" color="orange.600" mt={1}>
                            {pincodeHelpMessages.office}
                          </Text>
                        )}
                        {errors.officePincode && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officePincode}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired={isIndia(client.officeCountry)} isInvalid={errors.officeState}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">State</CustomFormLabel>
                        <CustomSelect
                          placeholder="Select State"
                          value={client.officeState?.iso2 || ""}
                          isDisabled={!client.officeCountry}
                          isSearchable
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const selectedState = officeStates.find(
                              (s) => s.iso2 === e.target.value
                            );
                            handleChange("officeState", selectedState);
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        >
                          {officeStates
                            .slice()
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map((s) => (
                              <option key={`${s.iso2}-${s.name}`} value={s.iso2}>
                                {s.name}
                              </option>
                            ))}
                        </CustomSelect>
                        {errors.officeState && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeState}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired={isIndia(client.officeCountry)} isInvalid={errors.officeCity}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                        <CustomCombobox
                          placeholder="Select or enter City"
                          value={client.officeCity?.name || (typeof client.officeCity === "string" ? client.officeCity : (client.officeCity?.id || ""))}
                          options={officeCities}
                          isDisabled={!client.officeState}
                          autoComplete="one-time-code"
                          onChange={(val) => {
                            if (!val) {
                              handleChange("officeCity", null);
                              return;
                            }
                            if (typeof val === "object") {
                              handleChange("officeCity", val);
                            } else {
                              const selectedCity = officeCities.find(
                                (c) => String(c.id).toLowerCase() === String(val).toLowerCase() || (c.name || "").toLowerCase() === String(val).toLowerCase()
                              );
                              handleChange("officeCity", selectedCity || { id: val, name: val });
                            }
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.officeCity && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeCity}</FormErrorMessage>
                        )}
                      </FormControl>
                      <FormControl isRequired={isIndia(client.officeCountry)} isInvalid={errors.officeDist}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Dist</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Dist"
                          value={client.officeDist}
                          autoComplete="one-time-code"
                          onChange={(e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 100) {
                              handleChange("officeDist", val);
                            }
                          }}
                          maxLength={100}
                          collection={"client"}
                          validationField={"officeDist"}
                          validationValue={client.officeDist}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.officeDist && (
                          <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeDist}</FormErrorMessage>
                        )}
                      </FormControl>
                    </SimpleGrid>
                  </SectionLayout>
                  <Divider my={2} />


                  <FormControl mb={4} isRequired>
                    <CustomFormLabel>Do you have factory?</CustomFormLabel>
                    <RadioGroup
                      onChange={(value) => handleFactoryToggle(value)}
                      value={client.isFactory}
                    >
                      <Stack direction="row">
                        <Radio
                          value="true"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleFactoryToggle("true");
                            }
                          }}
                        >
                          Yes
                        </Radio>
                        <Radio
                          value="false"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleFactoryToggle("false");
                            }
                          }}
                        >
                          No
                        </Radio>
                      </Stack>
                    </RadioGroup>
                  </FormControl>

                  {client.isFactory === "true" && (
                    <>
                      <Text w={"100%"} fontWeight={"bold"} color={"#4C585B"} mb={4}>
                        Factory Address
                      </Text>

                      <FormControl mb={4}>
                        <Checkbox
                          colorScheme="teal"
                          isChecked={isSameAddress}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              handleSameAddressToggle(!isSameAddress);
                            }
                          }}
                          onChange={(e) => {
                            handleSameAddressToggle(e.target.checked);
                          }}
                        >
                          <Text fontSize="sm" color="#4C585B">
                            Is factory address same as office address?
                          </Text>
                        </Checkbox>
                      </FormControl>
                      <SectionLayout>
                        <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                          <FormControl isRequired isInvalid={errors.factoryConcernPersonName}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Name</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Concern Person Name"
                              value={client.factoryConcernPersonName}
                              isReadOnly={isSameAddress}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                                if (val.length <= 50) {
                                  handleChange("factoryConcernPersonName", val);
                                }
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.factoryConcernPersonName && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryConcernPersonName}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired isInvalid={errors.factoryConcernPersonPhoneNo}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Phone No</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Concern Person Phone No"
                              value={client.factoryConcernPersonPhoneNo || ""}
                              isReadOnly={isSameAddress}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const val = e.target.value.replace(/[^0-9+\s]/g, "");
                                if (val.length <= 15) {
                                  handleChange("factoryConcernPersonPhoneNo", val);
                                }
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.factoryConcernPersonPhoneNo && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryConcernPersonPhoneNo}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isInvalid={errors.factoryConcernPersonEmail}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Email</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Concern Person Email"
                              type="email"
                              value={client.factoryConcernPersonEmail}
                              isReadOnly={isSameAddress}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                handleChange("factoryConcernPersonEmail", e.target.value);
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.factoryConcernPersonEmail && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryConcernPersonEmail}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired isInvalid={errors.factoryAddress}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Address</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Address"
                              as="textarea"
                              value={client.factoryAddress}
                              isReadOnly={isSameAddress}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                                if (val.length <= 500) {
                                  handleChange("factoryAddress", val);
                                }
                              }}
                              isAddress={true}
                              collection={"client"}
                              style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                              maxLength={500}
                            />
                            {errors.factoryAddress && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryAddress}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired isInvalid={errors.factoryCountry}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Country</CustomFormLabel>
                            <CustomSelect
                              placeholder="Select Country"
                              value={client.factoryCountry?.iso2 || ""}
                              isDisabled={isSameAddress}
                              isSearchable
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const selected = countries.find(
                                  (c) => c.iso2 === e.target.value
                                );
                                handleChange("factoryCountry", selected);
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            >
                              {countries.map((c) => (
                                <option key={c.iso2} value={c.iso2}>
                                  {c.name}
                                </option>
                              ))}
                            </CustomSelect>
                            {errors.factoryCountry && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryCountry}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryPincode}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Pincode</CustomFormLabel>
                            <InputGroup>
                              <CustomInput
                                placeholder="Enter Pincode"
                                type="text"
                                inputMode={isIndia(client.factoryCountry) ? "numeric" : "text"}
                                maxLength={isIndia(client.factoryCountry) ? 6 : 15}
                                value={client.factoryPincode}
                                isReadOnly={isSameAddress}
                                autoComplete="one-time-code"
                                tabIndex={isSameAddress ? -1 : 0}
                                onChange={(e) => {
                                  const raw = e.target.value || "";
                                  if (isIndia(client.factoryCountry)) {
                                    const value = raw.replace(/\D/g, "").slice(0, 6);
                                    handleChange("factoryPincode", value);
                                    if (errors.factoryPincode) setErrors((prev) => ({ ...prev, factoryPincode: "" }));

                                    handlePincodeChange(value, factoryStates, {
                                      key: "factory",
                                      onClear: () => {
                                        setClient((prev) => ({
                                          ...prev,
                                          factoryState: null,
                                          factoryCity: null,
                                          factoryDist: "",
                                        }));
                                        if (locationHook.factory?.setCities) {
                                          locationHook.factory.setCities([]);
                                        }
                                      },
                                      onSuccess: ({ state, district, statesList, cities }) => {
                                        setPincodeHelpMessages((prev) => ({ ...prev, factory: "" }));
                                        const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                        if (statesList && statesList.length > 0 && locationHook.factory?.setStates) {
                                          locationHook.factory.setStates(statesList);
                                        }
                                        if (locationHook.factory?.setCities) {
                                          locationHook.factory.setCities(cities || []);
                                        }
                                        setClient((prev) => ({
                                          ...prev,
                                          factoryCountry: prev.factoryCountry || india,
                                          factoryState: state || prev.factoryState,
                                          factoryDist: district || "",
                                          factoryCity: null,
                                        }));
                                        if (errors.factoryPincode) setErrors((prev) => ({ ...prev, factoryPincode: "" }));
                                        if (errors.factoryCountry) setErrors((prev) => ({ ...prev, factoryCountry: "" }));
                                        if (errors.factoryState) setErrors((prev) => ({ ...prev, factoryState: "" }));
                                        if (errors.factoryDist) setErrors((prev) => ({ ...prev, factoryDist: "" }));
                                      },
                                      onNotFound: ({ message, statesList }) => {
                                        setPincodeHelpMessages((prev) => ({ ...prev, factory: message }));
                                        if (statesList && statesList.length > 0 && locationHook.factory?.setStates) {
                                          locationHook.factory.setStates(statesList);
                                        }
                                        if (locationHook.factory?.setCities) {
                                          locationHook.factory.setCities([]);
                                        }
                                      },
                                      onError: (msg, { isManualFallback }) => {
                                        if (!isManualFallback) {
                                          setErrors((prev) => ({ ...prev, factoryPincode: msg }));
                                        } else {
                                          setPincodeHelpMessages((prev) => ({ ...prev, factory: msg }));
                                        }
                                        if (locationHook.factory?.setCities) {
                                          locationHook.factory.setCities([]);
                                        }
                                      },
                                    });
                                  } else {
                                    const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                    handleChange("factoryPincode", value);
                                  }
                                }}
                                onBlur={() => validatePincode("factoryPincode", client.factoryPincode)}
                                collection={"client"}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {isPincodeLoading("factory") && (
                                <InputRightElement h="100%" pr={2}>
                                  <Spinner size="xs" color="blue.500" />
                                </InputRightElement>
                              )}
                            </InputGroup>
                            {pincodeHelpMessages.factory && (
                              <Text fontSize="11px" color="orange.600" mt={1}>
                                {pincodeHelpMessages.factory}
                              </Text>
                            )}
                            {errors.factoryPincode && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryPincode}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryState}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">State</CustomFormLabel>
                            <CustomSelect
                              placeholder="Select State"
                              value={client.factoryState?.iso2 || ""}
                              isDisabled={isSameAddress || !client.factoryCountry}
                              isSearchable
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const selected = factoryStates.find(
                                  (s) => s.iso2 === e.target.value
                                );
                                handleChange("factoryState", selected);
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            >
                              {factoryStates
                                .slice()
                                .sort((a, b) => a.name.localeCompare(b.name))
                                .map((s) => (
                                  <option key={`${s.iso2}-${s.name}`} value={s.iso2}>
                                    {s.name}
                                  </option>
                                ))}
                            </CustomSelect>
                            {errors.factoryState && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryState}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryCity}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                            <CustomCombobox
                              placeholder="Select or enter City"
                              value={client.factoryCity?.name || (typeof client.factoryCity === "string" ? client.factoryCity : (client.factoryCity?.id || ""))}
                              options={factoryCities}
                              isDisabled={isSameAddress || !client.factoryState}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(val) => {
                                if (!val) {
                                  handleChange("factoryCity", null);
                                  return;
                                }
                                if (typeof val === "object") {
                                  handleChange("factoryCity", val);
                                } else {
                                  const selected = factoryCities.find(
                                    (c) => String(c.id).toLowerCase() === val.toLowerCase() || (c.name || "").toLowerCase() === val.toLowerCase()
                                  );
                                  handleChange("factoryCity", selected || { id: val, name: val });
                                }
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.factoryCity && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryCity}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryDist}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Dist</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Dist"
                              value={client.factoryDist}
                              isReadOnly={isSameAddress}
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                                if (val.length <= 100) {
                                  handleChange("factoryDist", val);
                                }
                              }}
                              maxLength={100}
                              collection={"client"}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                            {errors.factoryDist && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryDist}</FormErrorMessage>
                            )}
                          </FormControl>
                        </SimpleGrid>
                      </SectionLayout>
                      <Divider my={2} />

                      {/* Add Another Factory Address Radio */}
                      <FormControl mb={4}>
                        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">
                          Add Another Factory Address?
                        </CustomFormLabel>
                        <RadioGroup
                          onChange={(value) => {
                            setClient(prev => ({ ...prev, addMoreFactories: value }));
                            // Auto-add first unit when selecting "Yes" and no units exist
                            if (value === "true" && (!client.factoryUnits || client.factoryUnits.length === 0)) {
                              handleAddFactoryUnit();
                            }
                          }}
                          value={client.addMoreFactories}
                        >
                          <Stack direction="row">
                            <Radio value="true" size="sm">Yes</Radio>
                            <Radio value="false" size="sm">No</Radio>
                          </Stack>
                        </RadioGroup>
                      </FormControl>

                      {/* Additional Factory Units Section - Only show when addMoreFactories is "true" */}
                      {client.addMoreFactories === "true" && (
                        <Box mb={4}>
                          <Flex justify="space-between" align="center" mb={2}>
                            <Text fontWeight="bold" fontSize="0.8rem" color="#4C585B">
                              Additional Factory Units (Max 2)
                            </Text>
                            {(client.factoryUnits?.length || 0) < 2 && (
                              <CustomButton size="xs" onClick={handleAddFactoryUnit}>
                                + Add Another Unit
                              </CustomButton>
                            )}
                          </Flex>

                          {(client.factoryUnits || []).map((unit, index) => {
                            const unitKey = `unit_${index}`;
                            const unitStates = unitLocationData[index]?.states || [];

                            return (
                              <Box key={index} border="1px solid #E2E8F0" p={4} borderRadius="md" mb={4}>
                              <Flex justify="space-between" align="center" mb={2}>
                                <Text fontWeight="bold" fontSize="0.75rem" color="#4C585B">
                                  {unit.unitName || `Unit ${index + 2}`} Factory Address
                                </Text>
                                <CustomButton
                                  size="xs"
                                  colorScheme="red"
                                  variant="outline"
                                  onClick={() => removeFactoryUnit(index)}
                                >
                                  Remove
                                </CustomButton>
                              </Flex>
                              <SectionLayout>
                                <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                                  <FormControl isRequired isInvalid={errors[`unit_${index}_concernPersonName`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Name</CustomFormLabel>
                                    <CustomInput
                                      placeholder="Enter Concern Person Name"
                                      value={unit.concernPersonName || ""}
                                      autoComplete="one-time-code"
                                      onChange={(e) => handleUnitFieldChange(index, "concernPersonName", e.target.value)}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    {errors[`unit_${index}_concernPersonName`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_concernPersonName`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired isInvalid={errors[`unit_${index}_concernPersonPhoneNo`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Phone No</CustomFormLabel>
                                    <CustomInput
                                      placeholder="Enter Concern Person Phone No"
                                      value={unit.concernPersonPhoneNo || ""}
                                      autoComplete="one-time-code"
                                      maxLength={15}
                                      onChange={(e) => {
                                        const cleaned = (e.target.value || "").replace(/[^0-9+\s]/g, "");
                                        const next = cleaned.length > 15 ? cleaned.slice(0, 15) : cleaned;

                                        // Inline validation (no toast): show only max-length error here.
                                        // Other validations (required/min length) remain handled by validate() on submit.
                                        setErrors((prev) => {
                                          const key = `unit_${index}_concernPersonPhoneNo`;
                                          const nextErrors = { ...(prev || {}) };
                                          if (cleaned.length > 15) nextErrors[key] = "Maximum 15 characters allowed.";
                                          else delete nextErrors[key];
                                          return nextErrors;
                                        });

                                        updateFactoryUnitField(index, "concernPersonPhoneNo", next);
                                      }}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    {errors[`unit_${index}_concernPersonPhoneNo`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_concernPersonPhoneNo`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isInvalid={errors[`unit_${index}_concernPersonEmail`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Email</CustomFormLabel>
                                    <CustomInput
                                      placeholder="Enter Email"
                                      type="email"
                                      value={unit.concernPersonEmail || ""}
                                      autoComplete="one-time-code"
                                      onChange={(e) => handleUnitFieldChange(index, "concernPersonEmail", e.target.value)}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    {errors[`unit_${index}_concernPersonEmail`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_concernPersonEmail`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired isInvalid={errors[`unit_${index}_address`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Address</CustomFormLabel>
                                    <CustomInput
                                      placeholder="Enter Address"
                                      as="textarea"
                                      value={unit.address || ""}
                                      autoComplete="one-time-code"
                                      onChange={(e) => handleUnitFieldChange(index, "address", e.target.value)}
                                      style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                                    />
                                    {errors[`unit_${index}_address`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_address`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired isInvalid={errors[`unit_${index}_country`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Country</CustomFormLabel>
                                    <CustomSelect
                                      placeholder="Select Country"
                                      value={unit.country?.iso2 || ""}
                                      isSearchable
                                      autoComplete="one-time-code"
                                      onChange={(e) => {
                                        const selected = countries.find(c => c.iso2 === e.target.value);
                                        handleUnitFieldChange(index, "country", selected || null);
                                      }}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    >
                                      {countries.map((c) => (
                                        <option key={c.iso2} value={c.iso2}>{c.name}</option>
                                      ))}
                                    </CustomSelect>
                                    {errors[`unit_${index}_country`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_country`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`unit_${index}_pincode`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Pincode</CustomFormLabel>
                                    <InputGroup>
                                      <CustomInput
                                        placeholder="Enter Pincode"
                                        type="text"
                                        inputMode={isIndia(unit.country) ? "numeric" : "text"}
                                        maxLength={isIndia(unit.country) ? 6 : 15}
                                        value={unit.pincode || ""}
                                        autoComplete="one-time-code"
                                        onChange={(e) => {
                                          const raw = e.target.value || "";
                                          if (isIndia(unit.country)) {
                                            const val = raw.replace(/\D/g, "").slice(0, 6);
                                            handleUnitFieldChange(index, "pincode", val);
                                            if (errors[`unit_${index}_pincode`]) {
                                              setErrors((prev) => ({ ...prev, [`unit_${index}_pincode`]: "" }));
                                            }

                                            handlePincodeChange(val, unitStates, {
                                              key: `unit_${index}`,
                                              onClear: () => {
                                                updateFactoryUnitFields(index, {
                                                  state: null,
                                                  city: null,
                                                  dist: "",
                                                });
                                                setUnitLocationData((prev) => {
                                                  const copy = [...prev];
                                                  copy[index] = { ...copy[index], cities: [] };
                                                  return copy;
                                                });
                                              },
                                              onSuccess: ({ state, district, statesList, cities }) => {
                                                const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                                setUnitLocationData((prev) => {
                                                  const copy = [...prev];
                                                  copy[index] = {
                                                    ...copy[index],
                                                    states: statesList && statesList.length > 0 ? statesList : copy[index]?.states || [],
                                                    cities: cities || [],
                                                  };
                                                  return copy;
                                                });
                                                updateFactoryUnitFields(index, {
                                                  country: unit.country || india,
                                                  state: state || null,
                                                  dist: district || "",
                                                  city: null,
                                                });
                                                if (errors[`unit_${index}_pincode`]) {
                                                  setErrors((prev) => ({ ...prev, [`unit_${index}_pincode`]: "" }));
                                                }
                                                if (errors[`unit_${index}_country`]) {
                                                  setErrors((prev) => ({ ...prev, [`unit_${index}_country`]: "" }));
                                                }
                                                if (errors[`unit_${index}_state`]) {
                                                  setErrors((prev) => ({ ...prev, [`unit_${index}_state`]: "" }));
                                                }
                                                if (errors[`unit_${index}_dist`]) {
                                                  setErrors((prev) => ({ ...prev, [`unit_${index}_dist`]: "" }));
                                                }
                                              },
                                              onNotFound: ({ message, statesList }) => {
                                                setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: message }));
                                                if (statesList && statesList.length > 0) {
                                                  setUnitLocationData((prev) => {
                                                    const copy = [...prev];
                                                    copy[index] = { ...copy[index], states: statesList, cities: [] };
                                                    return copy;
                                                  });
                                                }
                                              },
                                              onError: (msg, { isManualFallback }) => {
                                                if (!isManualFallback) {
                                                  setErrors((prev) => ({ ...prev, [`unit_${index}_pincode`]: msg }));
                                                } else {
                                                  setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: msg }));
                                                }
                                                setUnitLocationData((prev) => {
                                                  const copy = [...prev];
                                                  copy[index] = { ...copy[index], cities: [] };
                                                  return copy;
                                                });
                                              },
                                            });
                                          } else {
                                            const val = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                            handleUnitFieldChange(index, "pincode", val);
                                          }
                                        }}
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                      />
                                      {isPincodeLoading(`unit_${index}`) && (
                                        <InputRightElement h="100%" pr={2}>
                                          <Spinner size="xs" color="blue.500" />
                                        </InputRightElement>
                                      )}
                                    </InputGroup>
                                    {pincodeHelpMessages[unitKey] && (
                                      <Text fontSize="11px" color="orange.600" mt={1}>
                                        {pincodeHelpMessages[unitKey]}
                                      </Text>
                                    )}
                                    {errors[`unit_${index}_pincode`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_pincode`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`unit_${index}_state`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">State</CustomFormLabel>
                                    <CustomSelect
                                      placeholder="Select State"
                                      value={unit.state?.iso2 || ""}
                                      isDisabled={!unit.country}
                                      isSearchable
                                      autoComplete="one-time-code"
                                      onChange={(e) => {
                                        const states = unitLocationData[index]?.states || [];
                                        const selected = states.find(s => s.iso2 === e.target.value);
                                        handleUnitFieldChange(index, "state", selected || null);
                                      }}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    >
                                      {(unitLocationData[index]?.states || []).map((s) => (
                                        <option key={s.iso2} value={s.iso2}>{s.name}</option>
                                      ))}
                                    </CustomSelect>
                                    {errors[`unit_${index}_state`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_state`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`unit_${index}_city`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                                    <CustomCombobox
                                      placeholder="Select or enter City"
                                      value={unit.city?.name || (typeof unit.city === "string" ? unit.city : (unit.city?.id || ""))}
                                      options={unitLocationData[index]?.cities || []}
                                      isDisabled={!unit.state}
                                      autoComplete="one-time-code"
                                      onChange={(val) => {
                                        if (!val) {
                                          handleUnitFieldChange(index, "city", null);
                                          return;
                                        }
                                        if (typeof val === "object") {
                                          handleUnitFieldChange(index, "city", val);
                                        } else {
                                          const cities = unitLocationData[index]?.cities || [];
                                          const selected = cities.find(
                                            (c) => String(c.id).toLowerCase() === val.toLowerCase() || (c.name || "").toLowerCase() === val.toLowerCase()
                                          );
                                          handleUnitFieldChange(index, "city", selected || { id: val, name: val });
                                        }
                                      }}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    {errors[`unit_${index}_city`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_city`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`unit_${index}_dist`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Dist</CustomFormLabel>
                                    <CustomInput
                                      placeholder="Enter Dist"
                                      value={unit.dist || ""}
                                      autoComplete="one-time-code"
                                      onChange={(e) => handleUnitFieldChange(index, "dist", e.target.value)}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    />
                                    {errors[`unit_${index}_dist`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[`unit_${index}_dist`]}</FormErrorMessage>
                                    )}
                                  </FormControl>
                                </SimpleGrid>
                              </SectionLayout>
                            </Box>
                          );
                        })}
                        </Box>
                      )}
                    </>
                  )}
                  <SectionLayout>
                    <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                      {/* <FormControl isRequired isInvalid={errors.paperProfitMargin}>
                    <CustomFormLabel>Paper Profit Margin</CustomFormLabel>
                    <CustomInput
                      placeholder="Enter Paper Profit Margin"
                      value={client.paperProfitMargin}
                      onChange={(e) => {
                        const value = e.target.value.replace(/[^a-zA-Z0-9\s]/g, "");
                        if (value.length <= 50) {
                          setClient((prev) => ({
                            ...prev,
                            paperProfitMargin: value,
                          }));
                        }
                      }}
                      collection={"client"}
                      validationField={"paperProfitMargin"}
                      validationValue={client.paperProfitMargin}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                    {errors.paperProfitMargin && (
                      <FormErrorMessage color="red">
                        {errors.paperProfitMargin}
                      </FormErrorMessage>
                    )}
                  </FormControl> */}
                      <StatusSelect
                        formData={client}
                        setFormData={setClient}
                        errors={errors}
                        validate={(val) => {
                          if (errors.status) {
                            setErrors((prev) => {
                              const next = { ...prev };
                              delete next.status;
                              return next;
                            });
                          }
                        }}
                      />
                    </SimpleGrid>
                  </SectionLayout>
                </>
              )}

              <ButtonsLayout>
                {isDetailsVisible && (
                  <CustomButton
                    onClick={create}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        create();
                      }
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    Add
                  </CustomButton>
                )}
                <CustomButton
                  variant="outline"
                  onClick={() => {
                    resetForm();
                    onClose();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      resetForm();
                      onClose();
                    }
                  }}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Cancel
                </CustomButton>
              </ButtonsLayout>

            </Box>
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}
