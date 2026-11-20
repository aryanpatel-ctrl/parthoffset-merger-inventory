import {
  Divider,
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Text,
  Stack,
  Radio,
  RadioGroup,
  Checkbox,
  Flex,
  Image,
  IconButton,
  InputGroup,
  InputRightElement,
  Box,
  Spinner,
} from "@chakra-ui/react";
import { BiRefresh, BiCheck } from "react-icons/bi";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { clientService, locationService, gstService } from "../../../../api/services";
import { useArrayField } from "../../../../hooks/useArrayField";
import { useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomCombobox from "../../../../shared/components/forms/CustomCombobox";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup, matchStateName } from "../../../../hooks/usePincodeLookup";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";

export default function ClientUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });


  const [client, setClient] = useState({
    clientCode: "",
    status: "1",
    isFactory: "false",
    officeCountry: { name: "India", iso2: "IN" },
    factoryCountry: { name: "India", iso2: "IN" },
    officeConcernPersonName: "",
    officeConcernPersonPhoneNo: "",
    officeConcernPersonEmail: "",
    factoryConcernPersonName: "",
    factoryConcernPersonPhoneNo: "",
    factoryConcernPersonEmail: "",
    isSameAddress: false,
    addMoreFactories: "false",
    factoryUnits: [],
  });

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

  // useArrayField hook for factory units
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

  // State for factory unit locations (states and cities per unit)
  const [unitLocationData, setUnitLocationData] = useState({});
  const [initialClient, setInitialClient] = useState(null);
  const [countries, setCountries] = useState([]);

  const [officeStates, setOfficeStates] = useState([]);
  const [officeCities, setOfficeCities] = useState([]);

  const [factoryStates, setFactoryStates] = useState([]);
  const [factoryCities, setFactoryCities] = useState([]);
  const [isSameAddress, setIsSameAddress] = useState(false);
  const emailDuplicateCheckSeqRef = useRef(0);

  // GST Verification states
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(id ? true : false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const [isSkipped, setIsSkipped] = useState(false);
  const { isPincodeLoading, isManualFallback, setManualFallback, handlePincodeChange } = usePincodeLookup();
  const [pincodeHelpMessages, setPincodeHelpMessages] = useState({});
  const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";

  const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
  const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

  const fetchCaptcha = async () => {
    try {
      setIsCaptchaLoading(true);
      setCaptchaInput("");
      const res = await gstService.getCaptcha();
      if (res.status && res.data?.image) {
        setCaptchaData(res.data);
      }
    } catch (error) {
      // Silently handled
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
    // if (!client.gstNo || client.gstNo.length !== 15) {
    //   setErrors((prev) => ({ ...prev, gstNo: "Please enter a valid 15-digit GST No." }));
    //   return;
    // }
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
        gstin: client.gstNo,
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

        // --- Start of Location Auto-fill Logic ---
        const countryIso = "IN";
        const india = countries.find(c => c.iso2 === countryIso) || { name: "India", iso2: "IN" };

        let targetState = null;
        let targetCity = null;

        // GST State Code Map
        const GST_STATE_CODE_MAP = {
          "01": "Jammu and Kashmir", "02": " हिमाचल Pradesh", "03": "Punjab", "04": "Chandigarh",
          "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
          "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
          "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
          "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
          "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
          "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
          "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh"
        };

        const gstStateCode = client.gstNo.substring(0, 2);
        const stateNameFromCode = GST_STATE_CODE_MAP[gstStateCode];
        const stateNameFromApi = gstData.pradr?.addr?.st || gstData.pradr?.st || "";

        // Fetch States manually to identify ISO
        let allStates = officeStates;
        if (!allStates || allStates.length === 0) {
          const statesRes = await locationService.getStates(countryIso);
          if (statesRes.status && Array.isArray(statesRes.data)) {
            allStates = statesRes.data;
            setOfficeStates(allStates);
          }
        }

        // Try matching state from response or code
        targetState = allStates.find(s =>
          s.name.toLowerCase() === stateNameFromCode?.toLowerCase() ||
          s.name.toLowerCase() === stateNameFromApi?.toLowerCase()
        );

        let targetDist = gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || "";
        let pincodeCities = [];

        if (pincodeRegex.test(detectedPincode)) {
          try {
            const pinRes = await locationService.getPincodeDetails(detectedPincode);
            if (pinRes.status && pinRes.data && pinRes.data.found) {
              const pinData = pinRes.data;
              if (pinData.state) {
                const matchedPinState = matchStateName(allStates, pinData.state);
                if (matchedPinState) targetState = matchedPinState;
              }
              if (pinData.district) targetDist = pinData.district;
              if (Array.isArray(pinData.cities)) {
                pincodeCities = pinData.cities;
                setOfficeCities(pincodeCities);
              }
              setManualFallback("office", false);
              setPincodeHelpMessages(prev => ({ ...prev, office: "" }));
            } else {
              setManualFallback("office", true);
              setPincodeHelpMessages(prev => ({
                ...prev,
                office: "Pincode not found — please select State and enter City manually."
              }));
            }
          } catch (pinErr) {
            console.error("Error fetching pincode details in GST verification:", pinErr);
            setManualFallback("office", true);
          }
        }

        if (pincodeCities.length > 0) {
          const districtFromApi = (targetDist || "").toLowerCase().trim();
          const cityFromApi = (gstData.pradr?.addr?.city || gstData.pradr?.city || "").toLowerCase().trim();
          const fullAddressLower = address.toLowerCase();

          targetCity = pincodeCities.find(c => {
            const cityName = String(c.name || c.id || "").toLowerCase().trim();
            return cityName === cityFromApi || cityName === districtFromApi;
          });

          if (!targetCity) {
            targetCity = pincodeCities.find(c => {
              const cityName = String(c.name || c.id || "").toLowerCase().trim();
              return (cityFromApi && cityFromApi.includes(cityName)) ||
                (districtFromApi && districtFromApi.includes(cityName)) ||
                cityName.includes(cityFromApi || "___") ||
                cityName.includes(districtFromApi || "___");
            });
          }

          if (!targetCity) {
            targetCity = pincodeCities.find(c => {
              const cityName = String(c.name || c.id || "").toLowerCase().trim();
              return cityName.length > 3 && fullAddressLower.includes(cityName);
            });
          }

          if (!targetCity && pincodeCities.length > 0) {
            targetCity = pincodeCities[0];
          }
        }
        // --- End of Location Auto-fill Logic ---

        setClient((prev) => {
          const updates = {
            clientName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.clientName,
            mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
            officeAddress: address || prev.officeAddress,
            officeDist: targetDist || prev.officeDist,
            officePincode: detectedPincode || prev.officePincode,
            officeCountry: prev.officeCountry?.iso2 === india.iso2 ? prev.officeCountry : india,
            officeState: targetState || prev.officeState,
            officeCity: targetCity || null,
          };
          if (gstRegex.test(client.gstNo)) {
            updates.pan = client.gstNo.substring(2, 12);
          } else {
            updates.pan = "";
          }
          return { ...prev, ...updates };
        });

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
      // Silently handled
      showError("Error", "An error occurred during verification.");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSkip = () => {
    setIsSkipped(true);
    setIsDetailsVisible(true);
    setCaptchaData(null);
    setCaptchaInput("");
    setErrors((prev) => {
      const next = { ...prev };
      delete next.gstNo;
      return next;
    });
  };



  useEffect(() => {
    const fetchCountries = async () => {
      try {
        const res = await locationService.getCountries();
        if (res.status) {
          const list = res.data || [];
          setCountries(list);
          if (!id) {
            const india = list.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
            setClient((prev) => ({
              ...prev,
              officeCountry: prev.officeCountry?.iso2 ? prev.officeCountry : india,
              factoryCountry: prev.factoryCountry?.iso2 ? prev.factoryCountry : india,
            }));
          }
        }
      } catch (error) {
        // Silently handled
      }
    };
    fetchCountries();
  }, [id]);

  useEffect(() => {
    const fetchStates = async () => {
      try {
        if (!client.officeCountry?.iso2) {
          setOfficeStates([]);
          setOfficeCities([]);
          return;
        }
        setOfficeStates([]); // Clear states immediately
        if (!isIndia(client.officeCountry)) {
          setOfficeCities([]); // Clear cities immediately for non-India
        }
        const res = await locationService.getStates(client.officeCountry.iso2);
        if (res.status) {
          setOfficeStates(res.data || []);
        } else {
          setOfficeStates([]);
        }
      } catch (error) {
        // Silently handled
        setOfficeStates([]);
      }
    };
    fetchStates();
  }, [client.officeCountry?.iso2]);

  useEffect(() => {
    const fetchCities = async () => {
      try {
        // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
        if (isIndia(client.officeCountry)) {
          return;
        }
        if (!client.officeCountry?.iso2 || !client.officeState?.iso2) {
          setOfficeCities([]);
          return;
        }
        setOfficeCities([]); // Clear cities immediately
        const res = await locationService.getCities(
          client.officeCountry.iso2,
          client.officeState.iso2
        );
        if (res.status) {
          setOfficeCities(res.data || []);
        } else {
          setOfficeCities([]);
        }
      } catch (error) {
        // Silently handled
        setOfficeCities([]);
      }
    };
    fetchCities();
  }, [client.officeCountry?.iso2, client.officeState?.iso2]);

  useEffect(() => {
    if (!client.factoryCountry) {
      setFactoryStates([]);
      setFactoryCities([]);
      return;
    }
    const fetchStates = async () => {
      try {
        if (!client.factoryCountry?.iso2) return;
        if (!isIndia(client.factoryCountry)) {
          setFactoryCities([]); // Clear cities when country changes for non-India
        }
        const res = await locationService.getStates(client.factoryCountry.iso2);
        if (res.status) setFactoryStates(res.data || []);
      } catch (error) {
        // Silently handled
      }
    };
    fetchStates();
  }, [client.factoryCountry?.iso2]);

  useEffect(() => {
    // For India, city dropdown is filtered by pincode (Data.gov.in) instead of state-wide cities
    if (isIndia(client.factoryCountry)) {
      return;
    }
    if (!client.factoryCountry || !client.factoryState) {
      setFactoryCities([]);
      return;
    }
    const fetchCities = async () => {
      try {
        if (!client.factoryCountry?.iso2 || !client.factoryState?.iso2) return;
        const res = await locationService.getCities(
          client.factoryCountry.iso2,
          client.factoryState.iso2
        );
        if (res.status) setFactoryCities(res.data || []);
      } catch (error) {
        // Silently handled
      }
    };
    fetchCities();
  }, [client.factoryCountry?.iso2, client.factoryState?.iso2]);

  // Fetch states and cities for factory units
  useEffect(() => {
    const fetchUnitLocations = async () => {
      const newLocationData = { ...unitLocationData };

      for (let i = 0; i < client.factoryUnits.length; i++) {
        const unit = client.factoryUnits[i];
        const unitKey = `unit_${i}`;

        if (!newLocationData[unitKey]) {
          newLocationData[unitKey] = { states: [], cities: [] };
        }

        // Fetch states if country is selected
        if (unit.country?.iso2) {
          try {
            const res = await locationService.getStates(unit.country.iso2);
            if (res.status) {
              newLocationData[unitKey].states = res.data || [];
            }
          } catch (error) {
            // Silently handled
          }
        } else {
          newLocationData[unitKey].states = [];
          newLocationData[unitKey].cities = [];
        }

        // Fetch cities if state is selected (skip for India, handled via pincode)
        if (unit.country?.iso2 && unit.state?.iso2) {
          if (isIndia(unit.country)) {
            // For India, city dropdown is filtered by pincode (Data.gov.in)
          } else {
            try {
              const res = await locationService.getCities(unit.country.iso2, unit.state.iso2);
              if (res.status) {
                newLocationData[unitKey].cities = res.data || [];
              }
            } catch (error) {
              // Silently handled
            }
          }
        } else if (!isIndia(unit.country)) {
          newLocationData[unitKey].cities = [];
        }
      }

      setUnitLocationData(newLocationData);
    };

    if (client.factoryUnits.length > 0) {
      fetchUnitLocations();
    }
  }, [client.factoryUnits.map(u => `${u.country?.iso2}-${u.state?.iso2}`).join(",")]);

  // Handler for updating factory unit fields
  const handleUnitFieldChange = (index, fieldName, value) => {
    let updates = { [fieldName]: value };

    // Cascading resets for location fields
    if (fieldName === "country") {
      updates.state = null;
      updates.city = null;
      updates.dist = "";
      updates.pincode = "";
    } else if (fieldName === "state") {
      updates.city = null;
      updates.dist = "";
      updates.pincode = "";
    }

    // Update each field
    Object.entries(updates).forEach(([field, val]) => {
      updateFactoryUnitField(index, field, val);
    });
  };

  // Handler for adding factory unit with auto-add first unit
  const handleAddFactoryUnit = () => {
    const { canAdd } = getFactoryUnitHelpers();
    if (canAdd) {
      addFactoryUnit(emptyFactoryUnit);
    }
  };

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: clientService.getById,
    setFormData: (data) => {
      // Helper to check for truthy values
      const isTruthy = (val) => val === true || val === "true" || val === 1 || val === "1" || val === "Yes" || val === "yes";

      // Infer isFactory if the flag is missing or false but factory data exists
      const hasFactoryData = !!(data.factoryAddress?.trim() || data.factoryConcernPersonName?.trim() || data.factoryConcernPersonPhoneNo?.trim());
      const isFactoryFlag = isTruthy(data.isFactory);
      const finalIsFactory = (isFactoryFlag || hasFactoryData) ? "true" : "false";

      // Infer isSameAddress if addresses match perfectly and the flag is missing/false
      const addressesMatch = data.officeAddress && data.officeAddress === data.factoryAddress &&
        data.officeCity?.id === data.factoryCity?.id &&
        data.officePincode === data.factoryPincode;
      const finalIsSameAddress = isTruthy(data.isSameAddress) || (hasFactoryData && addressesMatch);

      // Infer addMoreFactories based on factoryUnits
      const hasFactoryUnits = Array.isArray(data.factoryUnits) && data.factoryUnits.length > 0;
      const finalAddMoreFactories = isTruthy(data.addMoreFactories) || hasFactoryUnits ? "true" : "false";

      const normalized = {
        ...data,
        isFactory: finalIsFactory,
        isSameAddress: finalIsSameAddress,
        addMoreFactories: finalAddMoreFactories,
        factoryUnits: Array.isArray(data.factoryUnits) ? data.factoryUnits : [],
      };
      setClient(cloneDeep(normalized));
      setInitialClient(cloneDeep(normalized));
      setIsSameAddress(normalized.isSameAddress);
    },
    enabled: !!id,
  });

  const isDirty = !isEqual(client, initialClient);

  // Edit mode: fetch pincode cities for existing Indian records while preserving saved city
  useEffect(() => {
    if (id && isIndia(client.officeCountry) && /^\d{6}$/.test(String(client.officePincode || "").trim())) {
      const pin = String(client.officePincode).trim();
      handlePincodeChange(pin, officeStates, {
        key: "office",
        savedCity: client.officeCity,
        onClear: () => {},
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && officeStates.length === 0) {
            setOfficeStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setOfficeCities(fetchedCities);
          }
        },
      });
    }
  }, [id, client.officeCountry?.iso2, initialClient?._id]);

  useEffect(() => {
    if (id && isIndia(client.factoryCountry) && /^\d{6}$/.test(String(client.factoryPincode || "").trim())) {
      const pin = String(client.factoryPincode).trim();
      handlePincodeChange(pin, factoryStates, {
        key: "factory",
        savedCity: client.factoryCity,
        onClear: () => {},
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && factoryStates.length === 0) {
            setFactoryStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setFactoryCities(fetchedCities);
          }
        },
      });
    }
  }, [id, client.factoryCountry?.iso2, initialClient?._id]);

  useEffect(() => {
    if (id && Array.isArray(client.factoryUnits)) {
      client.factoryUnits.forEach((unit, index) => {
        const pin = String(unit.pincode || "").trim();
        const unitKey = `unit_${index}`;
        const currentUnitCities = unitLocationData[unitKey]?.cities || [];
        if (isIndia(unit.country) && /^\d{6}$/.test(pin) && currentUnitCities.length === 0) {
          handlePincodeChange(pin, unitLocationData[unitKey]?.states || [], {
            key: `unit_${index}`,
            savedCity: unit.city,
            onClear: () => {},
            onSuccess: ({ cities: fetchedCities, statesList }) => {
              setUnitLocationData((prev) => ({
                ...prev,
                [unitKey]: {
                  states: statesList && statesList.length > 0 ? statesList : (prev[unitKey]?.states || []),
                  cities: fetchedCities || [],
                },
              }));
            },
          });
        }
      });
    }
  }, [id, initialClient?._id]);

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
      setFactoryStates(officeStates);
      setFactoryCities(officeCities);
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
  ]);



  const validatePincode = (fieldName, value) => {
    let error = "";
    const isPincodeIndia = fieldName === "officePincode"
      ? isIndia(client.officeCountry)
      : isIndia(client.factoryCountry);

    if (isPincodeIndia && !value) {
      error = `${fieldName === "officePincode" ? "Office" : "Factory"} Pincode is required.`;
    } else if (value) {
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

  const hasSelectedLocation = (location) => {
    if (!location) return false;
    if (typeof location === "string") return location.trim().length > 0;
    return !!String(location.id ?? location.iso2 ?? location.name ?? "").trim();
  };

  useEffect(() => {
    if (!id && !client.clientCode) {
      clientService.getNextCode().then((res) => {
        if (res?.data?.clientCode) {
          setClient((prev) => ({ ...prev, clientCode: res.data.clientCode }));
        }
    }).catch((err) => console.error("Error fetching next client ID:", err));
    }
  }, [id]);

  const validate = () => {
    let newErrors = {};

    // Regex patterns
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex =
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    // Safely coerce and trim all string inputs correctly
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

    // Client ID - issued by the server from the company's own code pattern (CLI0001, PARC0001 ...), so the prefix is not fixed here
    if (clientCode && !/^[A-Za-z0-9\s\-._/&@#()]+$/.test(clientCode)) {
      newErrors.clientCode = "Client ID allows only letters, numbers, spaces, and special characters (- . _ / & @ # ( )).";
    } else if (clientCode.length > 30) {
      newErrors.clientCode = "Maximum 30 characters allowed.";
    }

    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
    if (!clientName) {
      newErrors.clientName = "Client Name is required.";
    } else if (clientName.length < 1) {
      newErrors.clientName = "Minimum 1 character required.";
    } else if (clientName.length > 50) {
      newErrors.clientName = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(clientName)) {
      newErrors.clientName = "Emojis are not allowed.";
    }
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
    if (!email) newErrors.email = "Email is required.";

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

      // Validate factory units if addMoreFactories is true
      if (client.addMoreFactories === "true" && client.factoryUnits.length > 0) {
        client.factoryUnits.forEach((unit, index) => {
          const unitName = String(unit.unitName || "").trim();
          const unitAddress = String(unit.address || "").trim();
          const unitPincode = String(unit.pincode || "").trim();
          const unitConcernPersonName = String(unit.concernPersonName || "").trim();
          const unitConcernPersonPhoneNo = String(unit.concernPersonPhoneNo || "").trim();
          const unitConcernPersonEmail = String(unit.concernPersonEmail || "").trim();

          if (!unitAddress) {
            newErrors[`factoryUnit_${index}_address`] = "Address is required.";
          }
          if (!unit.country) {
            newErrors[`factoryUnit_${index}_country`] = "Country is required.";
          }

          // State, City, Dist, Pincode - Only required for India
          if (isIndia(unit.country)) {
            if (!hasSelectedLocation(unit.state)) {
              newErrors[`factoryUnit_${index}_state`] = "State is required.";
            }
            if (!hasSelectedLocation(unit.city)) {
              newErrors[`factoryUnit_${index}_city`] = "City is required.";
            }
            const unitDist = String(unit.dist || "").trim();
            if (!unitDist) {
              newErrors[`factoryUnit_${index}_dist`] = "Dist is required.";
            }
            if (!unitPincode) {
              newErrors[`factoryUnit_${index}_pincode`] = "Pincode is required.";
            } else if (!/^\d{6}$/.test(unitPincode)) {
              newErrors[`factoryUnit_${index}_pincode`] = "Pincode must be exactly 6 digits.";
            }
          } else if (unitPincode) {
            if (!/^[a-zA-Z0-9-]+$/.test(unitPincode)) {
              newErrors[`factoryUnit_${index}_pincode`] = "Pincode allows only alphanumeric characters and hyphens.";
            } else if (unitPincode.length > 15) {
              newErrors[`factoryUnit_${index}_pincode`] = "Maximum 15 characters allowed.";
            }
          }

          if (!unitConcernPersonName) {
            newErrors[`factoryUnit_${index}_concernPersonName`] = "Concern Person Name is required.";
          }
          if (!unitConcernPersonPhoneNo) {
            newErrors[`factoryUnit_${index}_concernPersonPhoneNo`] = "Concern Person Phone No is required.";
          } else if (!/^[0-9+\s]+$/.test(unitConcernPersonPhoneNo)) {
            newErrors[`factoryUnit_${index}_concernPersonPhoneNo`] = "Phone must be numeric, '+', and spaces only.";
          } else {
            const strippedUnitPhone = unitConcernPersonPhoneNo.replace(/\s+/g, "");
            if (strippedUnitPhone.length > 15) {
              newErrors[`factoryUnit_${index}_concernPersonPhoneNo`] = "Maximum 15 characters allowed.";
            } else if (strippedUnitPhone.length < 10) {
              newErrors[`factoryUnit_${index}_concernPersonPhoneNo`] = "Please enter a valid mobile number (min 10 digits).";
            }
          }
          const unitEmailErr = validateEmail(unitConcernPersonEmail);
          if (unitEmailErr) {
            newErrors[`factoryUnit_${index}_concernPersonEmail`] = unitEmailErr;
          }
        });
      }
    }

    const mainEmailErr = validateEmail(email);
    if (mainEmailErr) {
      newErrors.email = mainEmailErr;
    }

    const websiteErr = validateWebsite(website);
    if (websiteErr) {
      newErrors.website = websiteErr;
    }

    if (!client.status) newErrors.status = "Status is required.";
    setErrors(newErrors);
    return newErrors;
  };

  const checkDuplicateEmail = async (emailValue = client.email) => {
    const emailVal = String(emailValue || "").trim();
    const checkSeq = ++emailDuplicateCheckSeqRef.current;

    if (!emailVal) {
      setErrors((prev) => ({ ...prev, email: "Email is required." }));
      return false;
    }

    const emailErr = validateEmail(emailVal);
    if (emailErr) {
      setErrors((prev) => ({ ...prev, email: emailErr }));
      return false;
    }

    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const filterObj = { email: { $regex: `^${escapeRegex(emailVal)}$`, $options: 'i' } };
    if (id) filterObj._id = { $ne: id };

    try {
      const checkRes = await clientService.getAll({ filter: JSON.stringify(filterObj), limit: 1 });
      if (checkSeq !== emailDuplicateCheckSeqRef.current) return false;

      const existing = checkRes?.data?.data?.data || checkRes?.data?.data || checkRes?.data || [];
      if (Array.isArray(existing) && existing.length > 0) {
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
      updates.officePincode = "";
    } else if (name === "factoryCountry") {
      updates.factoryState = null;
      updates.factoryCity = null;
      updates.factoryDist = "";
      updates.factoryPincode = "";
    } else if (name === "factoryState") {
      updates.factoryCity = null;
      updates.factoryDist = "";
      updates.factoryPincode = "";
    }

    setClient((prev) => ({
      ...prev,
      ...updates,
    }));

    // Clear errors for modified fields, but maintain/trigger required validation for still-empty fields if country is India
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
          if (isOfficeIndia && officeLocationFields.includes(key)) {
            const label = key.replace("office", "Office ");
            next[key] = `${label} is required.`;
          } else if (isFactoryIndia && factoryLocationFields.includes(key)) {
            const label = key.replace("factory", "Factory ");
            next[key] = `${label} is required.`;
          } else {
            delete next[key];
          }
        } else {
          delete next[key];
        }
      });
      return next;
    });

    // Clear factory errors if isFactory is toggled
    if (name === "isFactory") {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.factoryAddress;
        delete next.factoryCountry;
        delete next.factoryState;
        delete next.factoryCity;
        delete next.factoryDist;
        delete next.factoryPincode;
        // Clear factory unit errors
        Object.keys(next).forEach((key) => {
          if (key.startsWith("factoryUnit_")) {
            delete next[key];
          }
        });
        return next;
      });
      // Reset addMoreFactories and factoryUnits when factory is toggled off
      if (value === "false") {
        setClient((prev) => ({
          ...prev,
          addMoreFactories: "false",
          factoryUnits: [],
        }));
      }
    }

    // Clear factory unit errors if addMoreFactories is toggled
    if (name === "addMoreFactories") {
      setErrors((prev) => {
        const next = { ...prev };
        Object.keys(next).forEach((key) => {
          if (key.startsWith("factoryUnit_")) {
            delete next[key];
          }
        });
        return next;
      });
    }
  };

  // Use centralized form submit hook
  const { submit } = useFormSubmit({
    createFn: clientService.create,
    // Other forms' cached Client dropdowns are refreshed after a save
    invalidates: "/client",
    updateFn: clientService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => {
      const valErrors = validate();
      return valErrors;
    },
    transformData: (data) => {
      const payload = {
        ...data,
        status: Number(data.status),
      };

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

      // Clear factory fields if no factory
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

      // Clear factory units if addMoreFactories is false
      if (payload.addMoreFactories === "false" || payload.addMoreFactories === false) {
        payload.factoryUnits = [];
      }

      // Convert to correct types for backend validation
      // isFactory: expects string "true" or "false"
      // isSameAddress: expects boolean true or false
      // addMoreFactories: expects string "true" or "false"
      payload.isFactory = payload.isFactory === "true" || payload.isFactory === true ? "true" : "false";
      payload.isSameAddress = payload.isSameAddress === "true" || payload.isSameAddress === true ? true : false;
      payload.addMoreFactories = payload.addMoreFactories === "true" || payload.addMoreFactories === true ? "true" : "false";

      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = async () => {
    const hasDuplicateEmail = await checkDuplicateEmail(client.email);
    if (hasDuplicateEmail) return;

    return submit(client);
  };

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Client | Parthoffset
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
                    value={client.gstNo}
                    isReadOnly={isReadOnly}
                    isDisabled={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      const updates = { gstNo: val };
                      // Auto-fill PAN only for India GST format
                      if (isIndia(client.officeCountry)) {
                        const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
                        if (gstRegex.test(val)) {
                          updates.pan = val.substring(2, 12);
                        } else {
                          updates.pan = "";
                        }
                      }
                      setClient((prev) => ({
                        ...prev,
                        ...updates,
                      }));
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.gstNo;
                        delete next.pan;
                        return next;
                      });
                    }}
                    onFocus={() => {
                      if (!captchaData && !isReadOnly && !id && !isDetailsVisible) {
                        fetchCaptcha();
                      }
                    }}
                    collection={"client"}
                    validationField={"gstNo"}
                    validationValue={client.gstNo}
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

            {!isDetailsVisible && !id && (
              <FormControl isInvalid={errors.captchaInput}>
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
              <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">

                <FormControl isRequired isInvalid={errors.clientCode}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Client ID</CustomFormLabel>
                  <CustomInput
                    placeholder="Auto-generated"
                    value={client.clientCode}
                    isReadOnly={true}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
                      if (val.length <= 15) {
                        setClient((prev) => ({
                          ...prev,
                          clientCode: val,
                        }));
                        if (errors.clientCode) setErrors({ ...errors, clientCode: "" });
                      }
                    }}
                    collection={"client"}
                    validationField={"clientCode"}
                    validationValue={client.clientCode}
                    objectId={id}
                    maxLength={8}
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setClient((prev) => ({
                          ...prev,
                          clientName: val,
                        }));
                        if (errors.clientName) setErrors({ ...errors, clientName: "" });
                      }
                    }}
                    collection={"client"}
                    validationField={"clientName"}
                    validationValue={client.clientName}
                    objectId={id}
                    maxLength={50}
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setClient((prev) => ({
                          ...prev,
                          mailingName: val,
                        }));
                        if (errors.mailingName) setErrors({ ...errors, mailingName: "" });
                      }
                    }}
                    collection={"client"}
                    validationField={"mailingName"}
                    validationValue={client.mailingName}
                    objectId={id}
                    maxLength={50}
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      let val = e.target.value.replace(/[^0-9+\s]/g, ""); // Allow only digits, spaces, and +
                      if (val.includes('+')) {
                        const hasLeadingPlus = val.startsWith('+');
                        val = val.replace(/\+/g, ""); // Remove all +
                        if (hasLeadingPlus) {
                          val = '+' + val;
                        }
                      }
                      if (val.length <= 15) {
                        setClient((prev) => ({
                          ...prev,
                          companyNumber: val,
                        }));
                      }
                    }}
                    collection={"client"}
                    validationField={"companyNumber"}
                    validationValue={client.companyNumber}
                    objectId={id}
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
                    collection={"client"}
                    validationField={"pan"}
                    validationValue={client.pan}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: isReadOnly ? "#EDF2F7" : "#f0f0f0", cursor: "not-allowed" }}
                  />
                  {errors.pan && <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.pan}</FormErrorMessage>}
                </FormControl>
                <FormControl isRequired isInvalid={errors.email}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Email</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Email"
                    type="email"
                    value={client.email}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setClient((prev) => ({
                        ...prev,
                        email: e.target.value,
                      }));
                      if (errors.email) {
                        setErrors({ ...errors, email: "" });
                      }
                    }}
                    onBlur={(e) => {
                      if (!isReadOnly) checkDuplicateEmail(e.target.value);
                    }}
                    collection={"client"}
                    objectId={id}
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
                    isReadOnly={isReadOnly}
                    onChange={(e) =>
                      setClient((prev) => ({
                        ...prev,
                        website: e.target.value,
                      }))
                    }
                    collection={"client"}
                    objectId={id}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.website && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.website}</FormErrorMessage>
                  )}
                </FormControl>
                {/* Its open orders' value may not pass it without a release (as SAP's credit limit); empty: no limit */}
                <FormControl>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Credit limit (₹)</CustomFormLabel>
                  <CustomInput
                    placeholder="Empty: no limit"
                    type="number"
                    min={0}
                    aria-label="Credit limit"
                    value={client.creditLimit ?? ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => setClient((prev) => ({ ...prev, creditLimit: e.target.value === "" ? "" : Number(e.target.value) }))}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setClient((prev) => ({
                          ...prev,
                          officeConcernPersonName: val,
                        }));
                        if (errors.officeConcernPersonName) setErrors({ ...errors, officeConcernPersonName: "" });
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9+\s]/g, "");
                      if (val.length <= 15) {
                        setClient((prev) => ({
                          ...prev,
                          officeConcernPersonPhoneNo: val,
                        }));
                        if (errors.officeConcernPersonPhoneNo) setErrors({ ...errors, officeConcernPersonPhoneNo: "" });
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setClient((prev) => ({
                        ...prev,
                        officeConcernPersonEmail: e.target.value,
                      }));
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 100) {
                        setClient((prev) => ({
                          ...prev,
                          officeAddress: val,
                        }));
                        if (errors.officeAddress) setErrors({ ...errors, officeAddress: "" });
                      }
                    }}
                    isAddress={true}
                    collection={"client"}
                    validationField={"officeAddress"}
                    validationValue={client.officeAddress}
                    objectId={id}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                    maxLength={100}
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
                    isReadOnly={isReadOnly}
                    isSearchable
                    onChange={(e) => {
                      const selected = countries.find(
                        (c) => c.iso2 === e.target.value
                      );
                      handleChange("officeCountry", selected || null);
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {countries.map((c) => (
                      <option key={c.iso2} value={c.iso2}>
                        {c.name}
                      </option>
                    ))}
                    {countries.length === 0 && client.officeCountry?.iso2 && (
                        <option key={client.officeCountry.iso2} value={client.officeCountry.iso2}>
                        {client.officeCountry.name}
                      </option>
                    )}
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
                      isReadOnly={isReadOnly}
                      isDisabled={isReadOnly}
                      onChange={(e) => {
                        const target = e.target;
                        const raw = target.value || "";
                        const caret = target.selectionStart;
                        if (isIndia(client.officeCountry)) {
                          const value = raw.replace(/\D/g, "").slice(0, 6);
                          setClient((prev) => ({ ...prev, officePincode: value }));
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
                              setOfficeCities([]);
                            },
                            onSuccess: ({ state, district, statesList, cities }) => {
                              setPincodeHelpMessages((prev) => ({ ...prev, office: "" }));
                              const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                              if (statesList && statesList.length > 0 && officeStates.length === 0) {
                                setOfficeStates(statesList);
                              }
                              setOfficeCities(cities || []);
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
                              if (statesList && statesList.length > 0 && officeStates.length === 0) {
                                setOfficeStates(statesList);
                              }
                              setOfficeCities([]);
                            },
                            onError: (msg, { isManualFallback }) => {
                              if (!isManualFallback) {
                                setErrors((prev) => ({ ...prev, officePincode: msg }));
                              } else {
                                setPincodeHelpMessages((prev) => ({ ...prev, office: msg }));
                              }
                              setOfficeCities([]);
                            },
                          });
                        } else {
                          const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                          setClient((prev) => ({ ...prev, officePincode: value }));
                        }
                        if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));
                        requestAnimationFrame(() => {
                          try { target.setSelectionRange(caret, caret); } catch (err) { }
                        });
                      }}
                      onBlur={() => validatePincode("officePincode", client.officePincode)}
                      collection={"client"}
                      validationField={"officePincode"}
                      validationValue={client.officePincode}
                      objectId={id}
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
                    isReadOnly={isReadOnly}
                    isDisabled={!client.officeCountry || isReadOnly}
                    isSearchable
                    onChange={(e) => {
                      const selected = officeStates.find(
                        (s) => s.iso2 === e.target.value
                      );
                      handleChange("officeState", selected || null);
                    }}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {officeStates.map((s) => (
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
                    isReadOnly={isReadOnly}
                    isDisabled={!client.officeState || isReadOnly}
                    onChange={(val) => {
                      if (!val) {
                        handleChange("officeCity", null);
                        return;
                      }
                      if (typeof val === "object") {
                        handleChange("officeCity", val);
                      } else {
                        const selected = officeCities.find(
                          (c) => String(c.id).toLowerCase() === val.toLowerCase() || (c.name || "").toLowerCase() === val.toLowerCase()
                        );
                        handleChange("officeCity", selected || { id: val, name: val });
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
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setClient((prev) => ({
                          ...prev,
                          officeDist: val,
                        }));
                        if (errors.officeDist) setErrors({ ...errors, officeDist: "" });
                      }
                    }}
                    collection={"client"}
                    validationField={"officeDist"}
                    validationValue={client.officeDist}
                    objectId={id}
                    maxLength={50}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.officeDist && (
                    <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.officeDist}</FormErrorMessage>
                  )}
                </FormControl>
              </SimpleGrid>
            </SectionLayout>
            <Divider my={2} />


            <FormControl mb={2} isRequired>
              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Do you have factory?</CustomFormLabel>
              <RadioGroup
                onChange={(value) => handleChange("isFactory", value)}
                value={client.isFactory}
                isDisabled={isReadOnly}
              >
                <Stack direction="row">
                  <Radio value="true" isDisabled={isReadOnly} size="sm">Yes</Radio>
                  <Radio value="false" isDisabled={isReadOnly} size="sm">No</Radio>
                </Stack>
              </RadioGroup>
            </FormControl>

            {client.isFactory === "true" && (
              <>
                <FormControl mb={4}>
                  <Checkbox
                    colorScheme="teal"
                    isChecked={isSameAddress}
                    isDisabled={isReadOnly}
                    onChange={(e) => {
                      const checked = e.target.checked;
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
                        setFactoryStates([]);
                        setFactoryCities([]);
                      } else {
                        // Clear related errors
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
                    }}
                  >
                    <Text fontSize="sm" color="#4C585B">
                      Is factory address same as office address?
                    </Text>
                  </Checkbox>
                </FormControl>
                <Text w={"100%"} fontWeight={"bold"} color={"#4C585B"} mb={2} fontSize="0.75rem">
                  Factory Address
                </Text>
                <SectionLayout>
                  <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                    <FormControl isRequired isInvalid={errors.factoryConcernPersonName}>
                      <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Name</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Concern Person Name"
                        value={client.factoryConcernPersonName}
                        isReadOnly={isSameAddress || isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                          if (val.length <= 50) {
                            setClient((prev) => ({
                              ...prev,
                              factoryConcernPersonName: val,
                            }));
                            if (errors.factoryConcernPersonName) setErrors({ ...errors, factoryConcernPersonName: "" });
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
                        isReadOnly={isSameAddress || isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9+\s]/g, "");
                          if (val.length <= 15) {
                            setClient((prev) => ({
                              ...prev,
                              factoryConcernPersonPhoneNo: val,
                            }));
                            if (errors.factoryConcernPersonPhoneNo) setErrors({ ...errors, factoryConcernPersonPhoneNo: "" });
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
                        isReadOnly={isSameAddress || isReadOnly}
                        onChange={(e) => {
                          setClient((prev) => ({
                            ...prev,
                            factoryConcernPersonEmail: e.target.value,
                          }));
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
                        isReadOnly={isSameAddress || isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                          if (val.length <= 100) {
                            setClient({
                              ...client,
                              factoryAddress: val,
                            });
                            if (errors.factoryAddress) setErrors({ ...errors, factoryAddress: "" });
                          }
                        }}
                        isAddress={true}
                        collection={"client"}
                        objectId={id}
                        style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                        maxLength={100}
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
                        isReadOnly={isReadOnly}
                        isDisabled={isSameAddress || isReadOnly}
                        isSearchable
                        onChange={(e) => {
                          const selected = countries.find(
                            (c) => c.iso2 === e.target.value
                          );
                          handleChange("factoryCountry", selected || null);
                        }}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        {countries.map((c) => (
                          <option key={c.iso2} value={c.iso2}>
                            {c.name}
                          </option>
                        ))}
                        {countries.length === 0 && client.factoryCountry?.iso2 && (
                          <option key={client.factoryCountry.iso2} value={client.factoryCountry.iso2}>
                            {client.factoryCountry.name}
                          </option>
                        )}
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
                          isReadOnly={isSameAddress || isReadOnly}
                          isDisabled={isSameAddress || isReadOnly}
                          onChange={(e) => {
                            const target = e.target;
                            const raw = target.value || "";
                            const caret = target.selectionStart;
                            if (isIndia(client.factoryCountry)) {
                              const value = raw.replace(/\D/g, "").slice(0, 6);
                              setClient((prev) => ({ ...prev, factoryPincode: value }));
                              if (errors.factoryPincode) {
                                setErrors((prevErrors) => ({ ...prevErrors, factoryPincode: "" }));
                              }

                              handlePincodeChange(value, factoryStates, {
                                key: "factory",
                                onClear: () => {
                                  setClient((prev) => ({
                                    ...prev,
                                    factoryState: null,
                                    factoryCity: null,
                                    factoryDist: "",
                                  }));
                                  setFactoryCities([]);
                                },
                                onSuccess: ({ state, district, statesList, cities }) => {
                                  setPincodeHelpMessages((prev) => ({ ...prev, factory: "" }));
                                  const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                  if (statesList && statesList.length > 0 && factoryStates.length === 0) {
                                    setFactoryStates(statesList);
                                  }
                                  setFactoryCities(cities || []);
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
                                  if (statesList && statesList.length > 0 && factoryStates.length === 0) {
                                    setFactoryStates(statesList);
                                  }
                                  setFactoryCities([]);
                                },
                                onError: (msg, { isManualFallback }) => {
                                  if (!isManualFallback) {
                                    setErrors((prev) => ({ ...prev, factoryPincode: msg }));
                                  } else {
                                    setPincodeHelpMessages((prev) => ({ ...prev, factory: msg }));
                                  }
                                  setFactoryCities([]);
                                },
                              });
                            } else {
                              const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                              setClient((prev) => ({ ...prev, factoryPincode: value }));
                            }
                            if (errors.factoryPincode) {
                              setErrors((prevErrors) => ({ ...prevErrors, factoryPincode: "" }));
                            }
                            requestAnimationFrame(() => {
                              try { target.setSelectionRange(caret, caret); } catch (err) { }
                            });
                          }}
                          onBlur={() => validatePincode("factoryPincode", client.factoryPincode)}
                          collection={"client"}
                          validationField={"factoryPincode"}
                          validationValue={client.factoryPincode}
                          objectId={id}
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
                        isReadOnly={isReadOnly}
                        isDisabled={isSameAddress || !client.factoryCountry || isReadOnly}
                        isSearchable
                        onChange={(e) => {
                          const selected = factoryStates.find(
                            (s) => s.iso2 === e.target.value
                          );
                          handleChange("factoryState", selected || null);
                        }}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        {factoryStates.map((s) => (
                          <option key={s.iso2} value={s.iso2}>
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
                        isReadOnly={isSameAddress || isReadOnly}
                        isDisabled={isSameAddress || !client.factoryState || isReadOnly}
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
                        isReadOnly={isSameAddress || isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                          if (val.length <= 50) {
                            setClient((prev) => ({
                              ...prev,
                              factoryDist: val,
                            }));
                            if (errors.factoryDist) {
                              setErrors((prevErrors) => ({ ...prevErrors, factoryDist: "" }));
                            }
                          }
                        }}
                        collection={"client"}
                        objectId={id}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.factoryDist && (
                        <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryDist}</FormErrorMessage>
                      )}
                    </FormControl>
                  </SimpleGrid>
                </SectionLayout>

                {/* Add Another Factory Address Radio */}
                <Divider my={2} />
                <FormControl mb={2}>
                  <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Add Another Factory Address?</CustomFormLabel>
                  <RadioGroup
                    onChange={(value) => {
                      handleChange("addMoreFactories", value);
                      // Auto-add first unit when selecting "Yes"
                      if (value === "true" && client.factoryUnits.length === 0) {
                        handleAddFactoryUnit();
                      }
                      // Clear units when selecting "No"
                      if (value === "false") {
                        setClient((prev) => ({ ...prev, factoryUnits: [] }));
                      }
                    }}
                    value={client.addMoreFactories}
                    isDisabled={isReadOnly}
                  >
                    <Stack direction="row">
                      <Radio value="true" isDisabled={isReadOnly} size="sm">Yes</Radio>
                      <Radio value="false" isDisabled={isReadOnly} size="sm">No</Radio>
                    </Stack>
                  </RadioGroup>
                </FormControl>

                {/* Factory Units Section */}
                {client.addMoreFactories === "true" && (
                  <>
                    {client.factoryUnits.map((unit, index) => {
                      const unitKey = `unit_${index}`;
                      const unitStates = unitLocationData[unitKey]?.states || [];
                      const unitCities = unitLocationData[unitKey]?.cities || [];

                      return (
                        <Box key={index} mt={4} p={4} borderWidth="1px" borderRadius="md" borderColor="gray.200">
                          <Flex justify="space-between" align="center" mb={2}>
                            <Text fontWeight="bold" fontSize="0.85rem" color="#4C585B">
                              Additional Factory Unit {index + 1}
                            </Text>
                            {!isReadOnly && (
                              <CustomButton
                                size="xs"
                                colorScheme="red"
                                variant="outline"
                                onClick={() => removeFactoryUnit(index)}
                              >
                                Remove
                              </CustomButton>
                            )}
                          </Flex>

                          <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2}>
                            <FormControl isRequired isInvalid={errors[`factoryUnit_${index}_concernPersonName`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Name</CustomFormLabel>
                              <CustomInput
                                placeholder="Enter Concern Person Name"
                                value={unit.concernPersonName || ""}
                                isReadOnly={isReadOnly}
                                onChange={(e) => handleUnitFieldChange(index, "concernPersonName", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {errors[`factoryUnit_${index}_concernPersonName`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_concernPersonName`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired isInvalid={errors[`factoryUnit_${index}_concernPersonPhoneNo`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Phone No</CustomFormLabel>
                              <CustomInput
                                placeholder="Enter Phone No"
                                value={unit.concernPersonPhoneNo || ""}
                                isReadOnly={isReadOnly}
                                onChange={(e) => {
                                  const val = e.target.value.replace(/[^0-9+\s]/g, "");
                                  if (val.length <= 15) {
                                    handleUnitFieldChange(index, "concernPersonPhoneNo", val);
                                  }
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {errors[`factoryUnit_${index}_concernPersonPhoneNo`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_concernPersonPhoneNo`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isInvalid={errors[`factoryUnit_${index}_concernPersonEmail`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Concern Person Email</CustomFormLabel>
                              <CustomInput
                                placeholder="Enter Email"
                                type="email"
                                value={unit.concernPersonEmail || ""}
                                isReadOnly={isReadOnly}
                                onChange={(e) => handleUnitFieldChange(index, "concernPersonEmail", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {errors[`factoryUnit_${index}_concernPersonEmail`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_concernPersonEmail`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired isInvalid={errors[`factoryUnit_${index}_address`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Address</CustomFormLabel>
                              <CustomInput
                                placeholder="Enter Address"
                                as="textarea"
                                value={unit.address || ""}
                                isReadOnly={isReadOnly}
                                onChange={(e) => handleUnitFieldChange(index, "address", e.target.value)}
                                style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                              />
                              {errors[`factoryUnit_${index}_address`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_address`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired isInvalid={errors[`factoryUnit_${index}_country`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Country</CustomFormLabel>
                              <CustomSelect
                                placeholder="Select Country"
                                value={unit.country?.iso2 || ""}
                                isReadOnly={isReadOnly}
                                isSearchable
                                onChange={(e) => {
                                  const selected = countries.find((c) => c.iso2 === e.target.value);
                                  handleUnitFieldChange(index, "country", selected || null);
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              >
                                {countries.map((c) => (
                                  <option key={c.iso2} value={c.iso2}>{c.name}</option>
                                ))}
                                {countries.length === 0 && unit.country?.iso2 && (
                                  <option key={unit.country.iso2} value={unit.country.iso2}>
                                    {unit.country.name}
                                  </option>
                                )}
                              </CustomSelect>
                              {errors[`factoryUnit_${index}_country`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_country`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`factoryUnit_${index}_pincode`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Pincode</CustomFormLabel>
                              <InputGroup>
                                <CustomInput
                                  placeholder="Enter Pincode"
                                  type="text"
                                  inputMode={isIndia(unit.country) ? "numeric" : "text"}
                                  maxLength={isIndia(unit.country) ? 6 : 15}
                                  value={unit.pincode || ""}
                                  isReadOnly={isReadOnly}
                                  isDisabled={isReadOnly}
                                  onChange={(e) => {
                                    const target = e.target;
                                    const raw = target.value || "";
                                    const caret = target.selectionStart;
                                    if (isIndia(unit.country)) {
                                      const val = raw.replace(/\D/g, "").slice(0, 6);
                                      handleUnitFieldChange(index, "pincode", val);
                                      if (errors[`factoryUnit_${index}_pincode`]) {
                                        setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_pincode`]: "" }));
                                      }

                                      handlePincodeChange(val, unitStates, {
                                        key: `unit_${index}`,
                                        onClear: () => {
                                          updateFactoryUnitFields(index, {
                                            state: null,
                                            city: null,
                                            dist: "",
                                          });
                                          setUnitLocationData((prev) => ({
                                            ...prev,
                                            [unitKey]: { ...(prev[unitKey] || {}), cities: [] },
                                            [index]: { ...(prev[index] || {}), cities: [] },
                                          }));
                                        },
                                        onSuccess: ({ state, district, statesList, cities }) => {
                                          const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                          setUnitLocationData((prev) => ({
                                            ...prev,
                                            [unitKey]: {
                                              states: statesList && statesList.length > 0 ? statesList : (prev[unitKey]?.states || []),
                                              cities: cities || [],
                                            },
                                            [index]: {
                                              states: statesList && statesList.length > 0 ? statesList : (prev[index]?.states || []),
                                              cities: cities || [],
                                            },
                                          }));
                                          updateFactoryUnitFields(index, {
                                            country: unit.country || india,
                                            state: state || null,
                                            dist: district || "",
                                            city: null,
                                          });
                                          if (errors[`factoryUnit_${index}_pincode`]) {
                                            setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_pincode`]: "" }));
                                          }
                                          if (errors[`factoryUnit_${index}_country`]) {
                                            setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_country`]: "" }));
                                          }
                                          if (errors[`factoryUnit_${index}_state`]) {
                                            setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_state`]: "" }));
                                          }
                                          if (errors[`factoryUnit_${index}_dist`]) {
                                            setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_dist`]: "" }));
                                          }
                                        },
                                        onNotFound: ({ message, statesList }) => {
                                          setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: message }));
                                          if (statesList && statesList.length > 0) {
                                            setUnitLocationData((prev) => ({
                                              ...prev,
                                              [unitKey]: { ...(prev[unitKey] || {}), states: statesList, cities: [] },
                                              [index]: { ...(prev[index] || {}), states: statesList, cities: [] },
                                            }));
                                          }
                                        },
                                        onError: (msg, { isManualFallback }) => {
                                          if (!isManualFallback) {
                                            setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_pincode`]: msg }));
                                          } else {
                                            setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: msg }));
                                          }
                                          setUnitLocationData((prev) => ({
                                            ...prev,
                                            [unitKey]: { ...(prev[unitKey] || {}), cities: [] },
                                            [index]: { ...(prev[index] || {}), cities: [] },
                                          }));
                                        },
                                      });
                                    } else {
                                      const val = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                      handleUnitFieldChange(index, "pincode", val);
                                    }
                                    requestAnimationFrame(() => {
                                      try { target.setSelectionRange(caret, caret); } catch (err) { }
                                    });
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
                              {errors[`factoryUnit_${index}_pincode`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_pincode`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`factoryUnit_${index}_state`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">State</CustomFormLabel>
                              <CustomSelect
                                placeholder="Select State"
                                value={unit.state?.iso2 || ""}
                                isReadOnly={isReadOnly}
                                isDisabled={!unit.country || isReadOnly}
                                isSearchable
                                onChange={(e) => {
                                  const selected = unitStates.find((s) => s.iso2 === e.target.value);
                                  handleUnitFieldChange(index, "state", selected || null);
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              >
                                {unitStates.map((s) => (
                                  <option key={s.iso2} value={s.iso2}>{s.name}</option>
                                ))}
                              </CustomSelect>
                              {errors[`factoryUnit_${index}_state`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_state`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`factoryUnit_${index}_city`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                              <CustomCombobox
                                placeholder="Select or enter City"
                                value={unit.city?.name || (typeof unit.city === "string" ? unit.city : (unit.city?.id || ""))}
                                options={unitCities}
                                isReadOnly={isReadOnly}
                                isDisabled={!unit.state || isReadOnly}
                                onChange={(val) => {
                                  if (!val) {
                                    handleUnitFieldChange(index, "city", null);
                                    return;
                                  }
                                  if (typeof val === "object") {
                                    handleUnitFieldChange(index, "city", val);
                                  } else {
                                    const selected = unitCities.find(
                                      (c) => String(c.id).toLowerCase() === val.toLowerCase() || (c.name || "").toLowerCase() === val.toLowerCase()
                                    );
                                    handleUnitFieldChange(index, "city", selected || { id: val, name: val });
                                  }
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {errors[`factoryUnit_${index}_city`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_city`]}</FormErrorMessage>
                              )}
                            </FormControl>

                            <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[`factoryUnit_${index}_dist`]}>
                              <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Dist</CustomFormLabel>
                              <CustomInput
                                placeholder="Enter Dist"
                                value={unit.dist || ""}
                                isReadOnly={isReadOnly}
                                onChange={(e) => {
                                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                                  if (val.length <= 50) {
                                    handleUnitFieldChange(index, "dist", val);
                                  }
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {errors[`factoryUnit_${index}_dist`] && (
                                <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors[`factoryUnit_${index}_dist`]}</FormErrorMessage>
                              )}
                            </FormControl>
                          </SimpleGrid>
                        </Box>
                      );
                    })}

                    {/* Add More Button */}
                    {client.factoryUnits.length < 2 && !isReadOnly && (
                      <Box mt={4}>
                        <CustomButton
                          size="xs"
                          onClick={handleAddFactoryUnit}
                        >
                          + Add Another Unit
                        </CustomButton>
                      </Box>
                    )}
                  </>
                )}

                <Divider my={2} />
              </>
            )}
            <SectionLayout>
              <SimpleGrid columns={{ base: 1, md: 3 }} spacingX={4} spacingY={2} w="100%">
                <StatusSelect
                  formData={client}
                  setFormData={setClient}
                  errors={errors}
                  isReadOnly={isReadOnly}
                />
                {id && (
                  <CreatedInfoFields
                    createdAt={client.createdAt}
                    createdBy={client.createdBy}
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
                    isLoading={loading}
                    isDisabled={id ? !isDirty : false}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {id ? "Update Client" : "Create Client +"}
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
          </>
        )}
      </FormLayout>
    </>
  );
}
