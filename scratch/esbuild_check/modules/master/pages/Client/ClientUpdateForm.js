import { Fragment, jsx, jsxs } from "react/jsx-runtime";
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
  Spinner
} from "@chakra-ui/react";
import { BiRefresh, BiCheck } from "react-icons/bi";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { clientService, locationService, gstService } from "../../../../api/services";
import { useArrayField } from "../../../../hooks/useArrayField";
import { useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import _ from "lodash";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup } from "../../../../hooks/usePincodeLookup";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
export default function ClientUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading,
    setLoading,
    errors,
    setErrors,
    showSuccess,
    showError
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
    factoryUnits: []
  });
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
    concernPersonEmail: ""
  };
  const {
    addItem: addFactoryUnit,
    removeItem: removeFactoryUnit,
    updateItem: updateFactoryUnitField,
    updateItemFields: updateFactoryUnitFields,
    getHelpers: getFactoryUnitHelpers
  } = useArrayField({
    setFormData: setClient,
    fieldName: "factoryUnits",
    emptyItem: emptyFactoryUnit,
    minItems: 0,
    maxItems: 2
  });
  const [unitLocationData, setUnitLocationData] = useState({});
  const [initialClient, setInitialClient] = useState(null);
  const [countries, setCountries] = useState([]);
  const [officeStates, setOfficeStates] = useState([]);
  const [officeCities, setOfficeCities] = useState([]);
  const [factoryStates, setFactoryStates] = useState([]);
  const [factoryCities, setFactoryCities] = useState([]);
  const [isSameAddress, setIsSameAddress] = useState(false);
  const emailDuplicateCheckSeqRef = useRef(0);
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(id ? true : false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const [isSkipped, setIsSkipped] = useState(false);
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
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
        captcha: captchaInput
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
        let address = gstData.pradr?.adr || gstData.pradr?.addr?.adr || "";
        if (!address && (gstData.pradr?.addr || gstData.pradr)) {
          const addr = gstData.pradr?.addr || gstData.pradr;
          const { bnm, flno, st, loc, bno, adr, dst, city, stcd, pncd } = addr;
          address = [flno, bno, bnm, st, loc, dst, city, stcd, pncd].filter(Boolean).join(", ");
        }
        let detectedPincode = gstData.pradr?.pncd || gstData.pradr?.addr?.pncd || "";
        const pincodeRegex = /\b\d{6}\b/;
        const match = address.match(pincodeRegex);
        if (match) {
          detectedPincode = match[0];
          address = address.replace(pincodeRegex, "").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
        }
        const countryIso = "IN";
        const india = countries.find((c) => c.iso2 === countryIso) || { name: "India", iso2: "IN" };
        let targetState = null;
        let targetCity = null;
        const GST_STATE_CODE_MAP = {
          "01": "Jammu and Kashmir",
          "02": " \u0939\u093F\u092E\u093E\u091A\u0932 Pradesh",
          "03": "Punjab",
          "04": "Chandigarh",
          "05": "Uttarakhand",
          "06": "Haryana",
          "07": "Delhi",
          "08": "Rajasthan",
          "09": "Uttar Pradesh",
          "10": "Bihar",
          "11": "Sikkim",
          "12": "Arunachal Pradesh",
          "13": "Nagaland",
          "14": "Manipur",
          "15": "Mizoram",
          "16": "Tripura",
          "17": "Meghalaya",
          "18": "Assam",
          "19": "West Bengal",
          "20": "Jharkhand",
          "21": "Odisha",
          "22": "Chhattisgarh",
          "23": "Madhya Pradesh",
          "24": "Gujarat",
          "26": "Dadra and Nagar Haveli and Daman and Diu",
          "27": "Maharashtra",
          "29": "Karnataka",
          "30": "Goa",
          "31": "Lakshadweep",
          "32": "Kerala",
          "33": "Tamil Nadu",
          "34": "Puducherry",
          "35": "Andaman and Nicobar Islands",
          "36": "Telangana",
          "37": "Andhra Pradesh",
          "38": "Ladakh"
        };
        const gstStateCode = client.gstNo.substring(0, 2);
        const stateNameFromCode = GST_STATE_CODE_MAP[gstStateCode];
        const stateNameFromApi = gstData.pradr?.addr?.st || gstData.pradr?.st || "";
        const statesRes = await locationService.getStates(countryIso);
        if (statesRes.status && Array.isArray(statesRes.data)) {
          const allStates = statesRes.data;
          setOfficeStates(allStates);
          targetState = allStates.find(
            (s) => s.name.toLowerCase() === stateNameFromCode?.toLowerCase() || s.name.toLowerCase() === stateNameFromApi?.toLowerCase()
          );
          if (targetState) {
            const citiesRes = await locationService.getCities(countryIso, targetState.iso2);
            if (citiesRes.status && Array.isArray(citiesRes.data)) {
              const allCities = citiesRes.data;
              setOfficeCities(allCities);
              const districtFromApi = (gstData.pradr?.addr?.dst || gstData.pradr?.dst || "").toLowerCase().trim();
              const cityFromApi = (gstData.pradr?.addr?.city || gstData.pradr?.city || "").toLowerCase().trim();
              const fullAddressLower = address.toLowerCase();
              targetCity = allCities.find((c) => {
                const cityName = c.name.toLowerCase().trim();
                return cityName === cityFromApi || cityName === districtFromApi;
              });
              if (!targetCity) {
                targetCity = allCities.find((c) => {
                  const cityName = c.name.toLowerCase().trim();
                  return cityFromApi && cityFromApi.includes(cityName) || districtFromApi && districtFromApi.includes(cityName) || cityName.includes(cityFromApi || "___") || cityName.includes(districtFromApi || "___");
                });
              }
              if (!targetCity) {
                targetCity = allCities.find((c) => {
                  const cityName = c.name.toLowerCase().trim();
                  return cityName.length > 3 && fullAddressLower.includes(cityName);
                });
              }
            }
          }
        }
        setClient((prev) => {
          const updates = {
            clientName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.clientName,
            mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
            officeAddress: address || prev.officeAddress,
            officeDist: targetCity?.name || gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || prev.officeDist,
            officePincode: detectedPincode || prev.officePincode,
            officeCountry: india,
            officeState: targetState || prev.officeState,
            officeCity: targetCity || prev.officeCity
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
              factoryCountry: prev.factoryCountry?.iso2 ? prev.factoryCountry : india
            }));
          }
        }
      } catch (error) {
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
        setOfficeStates([]);
        setOfficeCities([]);
        const res = await locationService.getStates(client.officeCountry.iso2);
        if (res.status) {
          setOfficeStates(res.data || []);
        } else {
          setOfficeStates([]);
        }
      } catch (error) {
        setOfficeStates([]);
      }
    };
    fetchStates();
  }, [client.officeCountry]);
  useEffect(() => {
    const fetchCities = async () => {
      try {
        if (!client.officeCountry?.iso2 || !client.officeState?.iso2) {
          setOfficeCities([]);
          return;
        }
        if (isIndia(client.officeCountry)) {
          return;
        }
        setOfficeCities([]);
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
        setOfficeCities([]);
      }
    };
    fetchCities();
  }, [client.officeState]);
  useEffect(() => {
    if (!client.factoryCountry) {
      setFactoryStates([]);
      setFactoryCities([]);
      return;
    }
    const fetchStates = async () => {
      try {
        if (!client.factoryCountry?.iso2) return;
        setFactoryCities([]);
        const res = await locationService.getStates(client.factoryCountry.iso2);
        if (res.status) setFactoryStates(res.data || []);
      } catch (error) {
      }
    };
    fetchStates();
  }, [client.factoryCountry]);
  useEffect(() => {
    if (!client.factoryCountry || !client.factoryState) {
      setFactoryCities([]);
      return;
    }
    const fetchCities = async () => {
      try {
        if (!client.factoryCountry?.iso2 || !client.factoryState?.iso2) return;
        if (isIndia(client.factoryCountry)) {
          return;
        }
        const res = await locationService.getCities(
          client.factoryCountry.iso2,
          client.factoryState.iso2
        );
        if (res.status) setFactoryCities(res.data || []);
      } catch (error) {
      }
    };
    fetchCities();
  }, [client.factoryState]);
  useEffect(() => {
    const fetchUnitLocations = async () => {
      const newLocationData = { ...unitLocationData };
      for (let i = 0; i < client.factoryUnits.length; i++) {
        const unit = client.factoryUnits[i];
        const unitKey = `unit_${i}`;
        if (!newLocationData[unitKey]) {
          newLocationData[unitKey] = { states: [], cities: [] };
        }
        if (unit.country?.iso2) {
          try {
            const res = await locationService.getStates(unit.country.iso2);
            if (res.status) {
              newLocationData[unitKey].states = res.data || [];
            }
          } catch (error) {
          }
        } else {
          newLocationData[unitKey].states = [];
          newLocationData[unitKey].cities = [];
        }
        if (unit.country?.iso2 && unit.state?.iso2) {
          if (isIndia(unit.country)) {
          } else {
            try {
              const res = await locationService.getCities(unit.country.iso2, unit.state.iso2);
              if (res.status) {
                newLocationData[unitKey].cities = res.data || [];
              }
            } catch (error) {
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
  }, [client.factoryUnits.map((u) => `${u.country?.iso2}-${u.state?.iso2}`).join(",")]);
  const handleUnitFieldChange = (index, fieldName, value) => {
    let updates = { [fieldName]: value };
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
    Object.entries(updates).forEach(([field, val]) => {
      updateFactoryUnitField(index, field, val);
    });
  };
  const handleAddFactoryUnit = () => {
    const { canAdd } = getFactoryUnitHelpers();
    if (canAdd) {
      addFactoryUnit(emptyFactoryUnit);
    }
  };
  useFormData({
    id,
    fetchFn: clientService.getById,
    setFormData: (data) => {
      const isTruthy = (val) => val === true || val === "true" || val === 1 || val === "1" || val === "Yes" || val === "yes";
      const hasFactoryData = !!(data.factoryAddress?.trim() || data.factoryConcernPersonName?.trim() || data.factoryConcernPersonPhoneNo?.trim());
      const isFactoryFlag = isTruthy(data.isFactory);
      const finalIsFactory = isFactoryFlag || hasFactoryData ? "true" : "false";
      const addressesMatch = data.officeAddress && data.officeAddress === data.factoryAddress && data.officeCity?.id === data.factoryCity?.id && data.officePincode === data.factoryPincode;
      const finalIsSameAddress = isTruthy(data.isSameAddress) || hasFactoryData && addressesMatch;
      const hasFactoryUnits = Array.isArray(data.factoryUnits) && data.factoryUnits.length > 0;
      const finalAddMoreFactories = isTruthy(data.addMoreFactories) || hasFactoryUnits ? "true" : "false";
      const normalized = {
        ...data,
        isFactory: finalIsFactory,
        isSameAddress: finalIsSameAddress,
        addMoreFactories: finalAddMoreFactories,
        factoryUnits: Array.isArray(data.factoryUnits) ? data.factoryUnits : []
      };
      setClient(_.cloneDeep(normalized));
      setInitialClient(_.cloneDeep(normalized));
      setIsSameAddress(normalized.isSameAddress);
    },
    enabled: !!id
  });
  const isDirty = !_.isEqual(client, initialClient);
  useEffect(() => {
    if (id && isIndia(client.officeCountry) && /^\d{6}$/.test(String(client.officePincode || "").trim())) {
      const pin = String(client.officePincode).trim();
      handlePincodeChange(pin, officeStates, {
        key: "office",
        savedCity: client.officeCity,
        onClear: () => {
        },
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && officeStates.length === 0) {
            setOfficeStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setOfficeCities(fetchedCities);
          }
        }
      });
    }
  }, [id, client.officeCountry?.iso2, initialClient?._id]);
  useEffect(() => {
    if (id && isIndia(client.factoryCountry) && /^\d{6}$/.test(String(client.factoryPincode || "").trim())) {
      const pin = String(client.factoryPincode).trim();
      handlePincodeChange(pin, factoryStates, {
        key: "factory",
        savedCity: client.factoryCity,
        onClear: () => {
        },
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && factoryStates.length === 0) {
            setFactoryStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setFactoryCities(fetchedCities);
          }
        }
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
            onClear: () => {
            },
            onSuccess: ({ cities: fetchedCities, statesList }) => {
              setUnitLocationData((prev) => ({
                ...prev,
                [unitKey]: {
                  states: statesList && statesList.length > 0 ? statesList : prev[unitKey]?.states || [],
                  cities: fetchedCities || []
                }
              }));
            }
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
        factoryConcernPersonEmail: prev.officeConcernPersonEmail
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
    officeCities
  ]);
  const validatePincode = (fieldName, value) => {
    let error = "";
    const isPincodeIndia = fieldName === "officePincode" ? isIndia(client.officeCountry) : isIndia(client.factoryCountry);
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
    const panRegex2 = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex2 = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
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
    if (clientCode && !/^PARC\d{4}$/.test(clientCode)) {
      newErrors.clientCode = "Format must be PARCXXXX (e.g. PARC0001).";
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
    if (pan && !panRegex2.test(pan)) {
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
    const filterObj = { email: { $regex: `^${escapeRegex(emailVal)}$`, $options: "i" } };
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
      console.warn("Email uniqueness check failed:", e);
      return false;
    }
  };
  const handleChange = (name, value) => {
    let updates = { [name]: value };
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
      ...updates
    }));
    setErrors((prev) => {
      const next = { ...prev };
      const currentOfficeCountry = updates.officeCountry !== void 0 ? updates.officeCountry : client.officeCountry;
      const currentFactoryCountry = updates.factoryCountry !== void 0 ? updates.factoryCountry : client.factoryCountry;
      const isOfficeIndia = isIndia(currentOfficeCountry);
      const isFactoryIndia = isIndia(currentFactoryCountry);
      const officeLocationFields = ["officeState", "officeCity", "officeDist", "officePincode"];
      const factoryLocationFields = ["factoryState", "factoryCity", "factoryDist", "factoryPincode"];
      Object.keys(updates).forEach((key) => {
        const val = updates[key];
        const isValEmpty = val === null || val === void 0 || String(val).trim() === "";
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
    if (name === "isFactory") {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.factoryAddress;
        delete next.factoryCountry;
        delete next.factoryState;
        delete next.factoryCity;
        delete next.factoryDist;
        delete next.factoryPincode;
        Object.keys(next).forEach((key) => {
          if (key.startsWith("factoryUnit_")) {
            delete next[key];
          }
        });
        return next;
      });
      if (value === "false") {
        setClient((prev) => ({
          ...prev,
          addMoreFactories: "false",
          factoryUnits: []
        }));
      }
    }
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
  const { submit } = useFormSubmit({
    createFn: clientService.create,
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
        status: Number(data.status)
      };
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
      if (payload.addMoreFactories === "false" || payload.addMoreFactories === false) {
        payload.factoryUnits = [];
      }
      payload.isFactory = payload.isFactory === "true" || payload.isFactory === true ? "true" : "false";
      payload.isSameAddress = payload.isSameAddress === "true" || payload.isSameAddress === true ? true : false;
      payload.addMoreFactories = payload.addMoreFactories === "true" || payload.addMoreFactories === true ? "true" : "false";
      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg)
  });
  const handleSubmit = async () => {
    const hasDuplicateEmail = await checkDuplicateEmail(client.email);
    if (hasDuplicateEmail) return;
    return submit(client);
  };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(Helmet, { children: /* @__PURE__ */ jsxs("title", { children: [
      isReadOnly ? "View" : id ? "Update" : "Create",
      " Client | Parthoffset"
    ] }) }),
    /* @__PURE__ */ jsxs(FormLayout, { children: [
      /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
        /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.gstNo, children: [
          /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "GST No" }),
          /* @__PURE__ */ jsx(Flex, { h: { md: "3.5rem" }, align: "center", children: /* @__PURE__ */ jsxs(Box, { position: "relative", w: "100%", children: [
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter GST No",
                value: client.gstNo,
                isReadOnly,
                isDisabled: isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.toUpperCase();
                  const updates = { gstNo: val };
                  if (isIndia(client.officeCountry)) {
                    const gstRegex2 = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
                    if (gstRegex2.test(val)) {
                      updates.pan = val.substring(2, 12);
                    } else {
                      updates.pan = "";
                    }
                  }
                  setClient((prev) => ({
                    ...prev,
                    ...updates
                  }));
                  setErrors((prev) => {
                    const next = { ...prev };
                    delete next.gstNo;
                    delete next.pan;
                    return next;
                  });
                },
                onFocus: () => {
                  if (!captchaData && !isReadOnly && !id && !isDetailsVisible) {
                    fetchCaptcha();
                  }
                },
                collection: "client",
                validationField: "gstNo",
                validationValue: client.gstNo,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.gstNo && /* @__PURE__ */ jsx(Text, { color: "red", fontSize: "12px", position: "absolute", top: "100%", left: "0", mt: "2px", children: errors.gstNo })
          ] }) })
        ] }),
        !isDetailsVisible && !id && /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.captchaInput, children: [
          /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Captcha" }),
          /* @__PURE__ */ jsxs(Flex, { align: "center", gap: 2, h: { md: "3.5rem" }, children: [
            /* @__PURE__ */ jsx(Box, { bg: "white", p: 1, borderRadius: "md", border: "1px solid #E2E8F0", minW: "130px", h: "3.2rem", display: "flex", alignItems: "center", justifyContent: "center", children: isCaptchaLoading ? /* @__PURE__ */ jsx(Spinner, { size: "sm", color: "blue.500" }) : captchaData?.image ? /* @__PURE__ */ jsx(Image, { src: captchaData.image, alt: "captcha", h: "3rem", w: "auto" }) : /* @__PURE__ */ jsx(Text, { fontSize: "xs", color: "gray.500", children: "No Captcha" }) }),
            captchaData && /* @__PURE__ */ jsxs(Fragment, { children: [
              /* @__PURE__ */ jsx(
                IconButton,
                {
                  icon: /* @__PURE__ */ jsx(BiRefresh, {}),
                  size: "xs",
                  onClick: fetchCaptcha,
                  "aria-label": "Refresh Captcha",
                  isLoading: isCaptchaLoading
                }
              ),
              /* @__PURE__ */ jsxs(Box, { position: "relative", w: "180px", minW: "150px", flexShrink: 0, children: [
                /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter Captcha",
                    value: captchaInput,
                    onChange: (e) => {
                      setCaptchaInput(e.target.value.toUpperCase());
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.captchaInput;
                        return next;
                      });
                    },
                    w: "100%",
                    maxLength: 6,
                    style: { height: "1.5rem", fontSize: "0.75rem" }
                  }
                ),
                errors.captchaInput && /* @__PURE__ */ jsx(Text, { color: "red", fontSize: "12px", position: "absolute", top: "100%", left: "0", mt: "2px", whiteSpace: "nowrap", children: errors.captchaInput })
              ] }),
              /* @__PURE__ */ jsx(
                CustomButton,
                {
                  size: "xs",
                  h: "1.5rem",
                  minW: "80px",
                  flexShrink: 0,
                  onClick: handleVerifyGST,
                  isLoading: isVerifying,
                  leftIcon: /* @__PURE__ */ jsx(BiCheck, {}),
                  children: "Verify"
                }
              )
            ] }),
            /* @__PURE__ */ jsx(
              CustomButton,
              {
                size: "xs",
                h: "1.5rem",
                minW: "80px",
                variant: "outline",
                onClick: handleSkip,
                children: "Skip"
              }
            )
          ] })
        ] })
      ] }) }),
      isDetailsVisible && /* @__PURE__ */ jsxs(Fragment, { children: [
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.clientCode, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Client ID" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Auto-generated (e.g. PARC0001)",
                value: client.clientCode,
                isReadOnly: true,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
                  if (val.length <= 15) {
                    setClient((prev) => ({
                      ...prev,
                      clientCode: val
                    }));
                    if (errors.clientCode) setErrors({ ...errors, clientCode: "" });
                  }
                },
                collection: "client",
                validationField: "clientCode",
                validationValue: client.clientCode,
                objectId: id,
                maxLength: 8,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.clientCode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.clientCode })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.clientName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Client Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Client Name",
                value: client.clientName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setClient((prev) => ({
                      ...prev,
                      clientName: val
                    }));
                    if (errors.clientName) setErrors({ ...errors, clientName: "" });
                  }
                },
                collection: "client",
                validationField: "clientName",
                validationValue: client.clientName,
                objectId: id,
                maxLength: 50,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.clientName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.clientName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.mailingName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Mailing Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Mailing Name",
                value: client.mailingName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setClient((prev) => ({
                      ...prev,
                      mailingName: val
                    }));
                    if (errors.mailingName) setErrors({ ...errors, mailingName: "" });
                  }
                },
                collection: "client",
                validationField: "mailingName",
                validationValue: client.mailingName,
                objectId: id,
                maxLength: 50,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.mailingName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.mailingName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.companyNumber, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Company Phone no." }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Company Phone no.",
                value: client.companyNumber || "",
                isReadOnly,
                onChange: (e) => {
                  let val = e.target.value.replace(/[^0-9+\s]/g, "");
                  if (val.includes("+")) {
                    const hasLeadingPlus = val.startsWith("+");
                    val = val.replace(/\+/g, "");
                    if (hasLeadingPlus) {
                      val = "+" + val;
                    }
                  }
                  if (val.length <= 15) {
                    setClient((prev) => ({
                      ...prev,
                      companyNumber: val
                    }));
                  }
                },
                collection: "client",
                validationField: "companyNumber",
                validationValue: client.companyNumber,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.companyNumber && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.companyNumber })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.pan, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "PAN" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Auto-generated from GST",
                value: client.pan,
                isReadOnly: true,
                collection: "client",
                validationField: "pan",
                validationValue: client.pan,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem", backgroundColor: isReadOnly ? "#EDF2F7" : "#f0f0f0", cursor: "not-allowed" }
              }
            ),
            errors.pan && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.pan })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.email, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Email" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Email",
                type: "email",
                value: client.email,
                isReadOnly,
                onChange: (e) => {
                  setClient((prev) => ({
                    ...prev,
                    email: e.target.value
                  }));
                  if (errors.email) {
                    setErrors({ ...errors, email: "" });
                  }
                },
                onBlur: (e) => {
                  if (!isReadOnly) checkDuplicateEmail(e.target.value);
                },
                collection: "client",
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.email && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.email })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.website, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Website" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Website (e.g., https://example.com)",
                type: "url",
                value: client.website,
                isReadOnly,
                onChange: (e) => setClient((prev) => ({
                  ...prev,
                  website: e.target.value
                })),
                collection: "client",
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.website && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.website })
          ] })
        ] }) }),
        /* @__PURE__ */ jsx(Divider, { my: 2 }),
        /* @__PURE__ */ jsx(Text, { w: "100%", fontWeight: "bold", color: "#4C585B", mb: 4, children: "Office Address" }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeConcernPersonName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Name",
                value: client.officeConcernPersonName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setClient((prev) => ({
                      ...prev,
                      officeConcernPersonName: val
                    }));
                    if (errors.officeConcernPersonName) setErrors({ ...errors, officeConcernPersonName: "" });
                  }
                },
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.officeConcernPersonName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeConcernPersonName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeConcernPersonPhoneNo, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Phone No" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Phone No",
                value: client.officeConcernPersonPhoneNo || "",
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^0-9+\s]/g, "");
                  if (val.length <= 15) {
                    setClient((prev) => ({
                      ...prev,
                      officeConcernPersonPhoneNo: val
                    }));
                    if (errors.officeConcernPersonPhoneNo) setErrors({ ...errors, officeConcernPersonPhoneNo: "" });
                  }
                },
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.officeConcernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeConcernPersonPhoneNo })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.officeConcernPersonEmail, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Email" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Email",
                type: "email",
                value: client.officeConcernPersonEmail,
                isReadOnly,
                onChange: (e) => {
                  setClient((prev) => ({
                    ...prev,
                    officeConcernPersonEmail: e.target.value
                  }));
                },
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.officeConcernPersonEmail && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeConcernPersonEmail })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeAddress, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Address" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Address",
                as: "textarea",
                value: client.officeAddress,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 100) {
                    setClient((prev) => ({
                      ...prev,
                      officeAddress: val
                    }));
                    if (errors.officeAddress) setErrors({ ...errors, officeAddress: "" });
                  }
                },
                isAddress: true,
                collection: "client",
                validationField: "officeAddress",
                validationValue: client.officeAddress,
                objectId: id,
                style: { fontSize: "0.75rem", minHeight: "1.5rem" },
                maxLength: 100
              }
            ),
            errors.officeAddress && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeAddress })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.officeCountry), isInvalid: errors.officePincode, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Pincode" }),
            /* @__PURE__ */ jsxs(InputGroup, { children: [
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Pincode",
                  type: "text",
                  inputMode: isIndia(client.officeCountry) ? "numeric" : "text",
                  maxLength: isIndia(client.officeCountry) ? 6 : 15,
                  value: client.officePincode,
                  isReadOnly,
                  isDisabled: isReadOnly,
                  onChange: (e) => {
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
                            officeDist: ""
                          }));
                          setOfficeCities([]);
                        },
                        onSuccess: ({ state, district, statesList, cities }) => {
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
                            officeCity: null
                          }));
                          if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));
                          if (errors.officeCountry) setErrors((prev) => ({ ...prev, officeCountry: "" }));
                          if (errors.officeState) setErrors((prev) => ({ ...prev, officeState: "" }));
                          if (errors.officeDist) setErrors((prev) => ({ ...prev, officeDist: "" }));
                        },
                        onError: (msg) => {
                          setErrors((prev) => ({ ...prev, officePincode: msg }));
                          setOfficeCities([]);
                        }
                      });
                    } else {
                      const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                      setClient((prev) => ({ ...prev, officePincode: value }));
                    }
                    if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));
                    requestAnimationFrame(() => {
                      try {
                        target.setSelectionRange(caret, caret);
                      } catch (err) {
                      }
                    });
                  },
                  onBlur: () => validatePincode("officePincode", client.officePincode),
                  collection: "client",
                  validationField: "officePincode",
                  validationValue: client.officePincode,
                  objectId: id,
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              isPincodeLoading("office") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
            ] }),
            errors.officePincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officePincode })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeCountry, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
            /* @__PURE__ */ jsxs(
              CustomSelect,
              {
                placeholder: "Select Country",
                value: client.officeCountry?.iso2 || "",
                isReadOnly,
                isSearchable: true,
                onChange: (e) => {
                  const selected = countries.find(
                    (c) => c.iso2 === e.target.value
                  );
                  handleChange("officeCountry", selected || null);
                },
                style: { height: "1.5rem", fontSize: "0.75rem" },
                children: [
                  countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2)),
                  countries.length === 0 && client.officeCountry?.iso2 && /* @__PURE__ */ jsx("option", { value: client.officeCountry.iso2, children: client.officeCountry.name }, client.officeCountry.iso2)
                ]
              }
            ),
            errors.officeCountry && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeCountry })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.officeCountry), isInvalid: errors.officeState, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "State" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select State",
                value: client.officeState?.iso2 || "",
                isReadOnly,
                isDisabled: !client.officeCountry || isReadOnly,
                isSearchable: true,
                onChange: (e) => {
                  const selected = officeStates.find(
                    (s) => s.iso2 === e.target.value
                  );
                  handleChange("officeState", selected || null);
                },
                style: { height: "1.5rem", fontSize: "0.75rem" },
                children: officeStates.map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, `${s.iso2}-${s.name}`))
              }
            ),
            errors.officeState && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeState })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.officeCountry), isInvalid: errors.officeCity, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "City" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select City",
                value: client.officeCity?.id || "",
                isReadOnly,
                isDisabled: !client.officeState || isReadOnly || isIndia(client.officeCountry) && officeCities.length === 0,
                isSearchable: true,
                onChange: (e) => {
                  const selected = officeCities.find(
                    (c) => c.id == e.target.value
                  );
                  handleChange("officeCity", selected);
                },
                style: { height: "1.5rem", fontSize: "0.75rem" },
                children: officeCities.map((c) => /* @__PURE__ */ jsx("option", { value: c.id, children: c.name }, c.id))
              }
            ),
            errors.officeCity && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeCity })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.officeCountry), isInvalid: errors.officeDist, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Dist" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Dist",
                value: client.officeDist,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setClient((prev) => ({
                      ...prev,
                      officeDist: val
                    }));
                    if (errors.officeDist) setErrors({ ...errors, officeDist: "" });
                  }
                },
                collection: "client",
                validationField: "officeDist",
                validationValue: client.officeDist,
                objectId: id,
                maxLength: 50,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.officeDist && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeDist })
          ] })
        ] }) }),
        /* @__PURE__ */ jsx(Divider, { my: 2 }),
        /* @__PURE__ */ jsxs(FormControl, { mb: 2, isRequired: true, children: [
          /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Do you have factory?" }),
          /* @__PURE__ */ jsx(
            RadioGroup,
            {
              onChange: (value) => handleChange("isFactory", value),
              value: client.isFactory,
              isDisabled: isReadOnly,
              children: /* @__PURE__ */ jsxs(Stack, { direction: "row", children: [
                /* @__PURE__ */ jsx(Radio, { value: "true", isDisabled: isReadOnly, size: "sm", children: "Yes" }),
                /* @__PURE__ */ jsx(Radio, { value: "false", isDisabled: isReadOnly, size: "sm", children: "No" })
              ] })
            }
          )
        ] }),
        client.isFactory === "true" && /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(FormControl, { mb: 4, children: /* @__PURE__ */ jsx(
            Checkbox,
            {
              colorScheme: "teal",
              isChecked: isSameAddress,
              isDisabled: isReadOnly,
              onChange: (e) => {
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
                    factoryConcernPersonEmail: ""
                  }));
                  setFactoryStates([]);
                  setFactoryCities([]);
                } else {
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
              },
              children: /* @__PURE__ */ jsx(Text, { fontSize: "sm", color: "#4C585B", children: "Is factory address same as office address?" })
            }
          ) }),
          /* @__PURE__ */ jsx(Text, { w: "100%", fontWeight: "bold", color: "#4C585B", mb: 2, fontSize: "0.75rem", children: "Factory Address" }),
          /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryConcernPersonName, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Concern Person Name",
                  value: client.factoryConcernPersonName,
                  isReadOnly: isSameAddress || isReadOnly,
                  onChange: (e) => {
                    const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                    if (val.length <= 50) {
                      setClient((prev) => ({
                        ...prev,
                        factoryConcernPersonName: val
                      }));
                      if (errors.factoryConcernPersonName) setErrors({ ...errors, factoryConcernPersonName: "" });
                    }
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              errors.factoryConcernPersonName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryConcernPersonName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryConcernPersonPhoneNo, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Phone No" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Concern Person Phone No",
                  value: client.factoryConcernPersonPhoneNo || "",
                  isReadOnly: isSameAddress || isReadOnly,
                  onChange: (e) => {
                    const val = e.target.value.replace(/[^0-9+\s]/g, "");
                    if (val.length <= 15) {
                      setClient((prev) => ({
                        ...prev,
                        factoryConcernPersonPhoneNo: val
                      }));
                      if (errors.factoryConcernPersonPhoneNo) setErrors({ ...errors, factoryConcernPersonPhoneNo: "" });
                    }
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              errors.factoryConcernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryConcernPersonPhoneNo })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.factoryConcernPersonEmail, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Email" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Concern Person Email",
                  type: "email",
                  value: client.factoryConcernPersonEmail,
                  isReadOnly: isSameAddress || isReadOnly,
                  onChange: (e) => {
                    setClient((prev) => ({
                      ...prev,
                      factoryConcernPersonEmail: e.target.value
                    }));
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              errors.factoryConcernPersonEmail && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryConcernPersonEmail })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryAddress, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Address" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Address",
                  as: "textarea",
                  value: client.factoryAddress,
                  isReadOnly: isSameAddress || isReadOnly,
                  onChange: (e) => {
                    const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                    if (val.length <= 100) {
                      setClient({
                        ...client,
                        factoryAddress: val
                      });
                      if (errors.factoryAddress) setErrors({ ...errors, factoryAddress: "" });
                    }
                  },
                  isAddress: true,
                  collection: "client",
                  objectId: id,
                  style: { fontSize: "0.75rem", minHeight: "1.5rem" },
                  maxLength: 100
                }
              ),
              errors.factoryAddress && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryAddress })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.factoryCountry), isInvalid: errors.factoryPincode, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Pincode" }),
              /* @__PURE__ */ jsxs(InputGroup, { children: [
                /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter Pincode",
                    type: "text",
                    inputMode: isIndia(client.factoryCountry) ? "numeric" : "text",
                    maxLength: isIndia(client.factoryCountry) ? 6 : 15,
                    value: client.factoryPincode,
                    isReadOnly: isSameAddress || isReadOnly,
                    isDisabled: isSameAddress || isReadOnly,
                    onChange: (e) => {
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
                              factoryDist: ""
                            }));
                            setFactoryCities([]);
                          },
                          onSuccess: ({ state, district, statesList, cities }) => {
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
                              factoryCity: null
                            }));
                            if (errors.factoryPincode) setErrors((prev) => ({ ...prev, factoryPincode: "" }));
                            if (errors.factoryCountry) setErrors((prev) => ({ ...prev, factoryCountry: "" }));
                            if (errors.factoryState) setErrors((prev) => ({ ...prev, factoryState: "" }));
                            if (errors.factoryDist) setErrors((prev) => ({ ...prev, factoryDist: "" }));
                          },
                          onError: (msg) => {
                            setErrors((prev) => ({ ...prev, factoryPincode: msg }));
                            setFactoryCities([]);
                          }
                        });
                      } else {
                        const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                        setClient((prev) => ({ ...prev, factoryPincode: value }));
                      }
                      if (errors.factoryPincode) {
                        setErrors((prevErrors) => ({ ...prevErrors, factoryPincode: "" }));
                      }
                      requestAnimationFrame(() => {
                        try {
                          target.setSelectionRange(caret, caret);
                        } catch (err) {
                        }
                      });
                    },
                    onBlur: () => validatePincode("factoryPincode", client.factoryPincode),
                    collection: "client",
                    validationField: "factoryPincode",
                    validationValue: client.factoryPincode,
                    objectId: id,
                    style: { height: "1.5rem", fontSize: "0.75rem" }
                  }
                ),
                isPincodeLoading("factory") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
              ] }),
              errors.factoryPincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryPincode })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryCountry, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
              /* @__PURE__ */ jsxs(
                CustomSelect,
                {
                  placeholder: "Select Country",
                  value: client.factoryCountry?.iso2 || "",
                  isReadOnly,
                  isDisabled: isSameAddress || isReadOnly,
                  isSearchable: true,
                  onChange: (e) => {
                    const selected = countries.find(
                      (c) => c.iso2 === e.target.value
                    );
                    handleChange("factoryCountry", selected || null);
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  children: [
                    countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2)),
                    countries.length === 0 && client.factoryCountry?.iso2 && /* @__PURE__ */ jsx("option", { value: client.factoryCountry.iso2, children: client.factoryCountry.name }, client.factoryCountry.iso2)
                  ]
                }
              ),
              errors.factoryCountry && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryCountry })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.factoryCountry), isInvalid: errors.factoryState, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "State" }),
              /* @__PURE__ */ jsx(
                CustomSelect,
                {
                  placeholder: "Select State",
                  value: client.factoryState?.iso2 || "",
                  isReadOnly,
                  isDisabled: isSameAddress || !client.factoryCountry || isReadOnly,
                  isSearchable: true,
                  onChange: (e) => {
                    const selected = factoryStates.find(
                      (s) => s.iso2 === e.target.value
                    );
                    handleChange("factoryState", selected || null);
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  children: factoryStates.map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, s.iso2))
                }
              ),
              errors.factoryState && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryState })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.factoryCountry), isInvalid: errors.factoryCity, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "City" }),
              /* @__PURE__ */ jsx(
                CustomSelect,
                {
                  placeholder: "Select City",
                  value: client.factoryCity?.id || "",
                  isReadOnly,
                  isDisabled: isSameAddress || !client.factoryState || isReadOnly || isIndia(client.factoryCountry) && factoryCities.length === 0,
                  isSearchable: true,
                  onChange: (e) => {
                    const selected = factoryCities.find(
                      (c) => c.id == e.target.value
                    );
                    handleChange("factoryCity", selected);
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  children: factoryCities.map((c) => /* @__PURE__ */ jsx("option", { value: c.id, children: c.name }, c.id))
                }
              ),
              errors.factoryCity && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryCity })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(client.factoryCountry), isInvalid: errors.factoryDist, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Dist" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Dist",
                  value: client.factoryDist,
                  isReadOnly: isSameAddress || isReadOnly,
                  onChange: (e) => {
                    const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                    if (val.length <= 50) {
                      setClient((prev) => ({
                        ...prev,
                        factoryDist: val
                      }));
                      if (errors.factoryDist) {
                        setErrors((prevErrors) => ({ ...prevErrors, factoryDist: "" }));
                      }
                    }
                  },
                  collection: "client",
                  objectId: id,
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              errors.factoryDist && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryDist })
            ] })
          ] }) }),
          /* @__PURE__ */ jsx(Divider, { my: 2 }),
          /* @__PURE__ */ jsxs(FormControl, { mb: 2, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Add Another Factory Address?" }),
            /* @__PURE__ */ jsx(
              RadioGroup,
              {
                onChange: (value) => {
                  handleChange("addMoreFactories", value);
                  if (value === "true" && client.factoryUnits.length === 0) {
                    handleAddFactoryUnit();
                  }
                  if (value === "false") {
                    setClient((prev) => ({ ...prev, factoryUnits: [] }));
                  }
                },
                value: client.addMoreFactories,
                isDisabled: isReadOnly,
                children: /* @__PURE__ */ jsxs(Stack, { direction: "row", children: [
                  /* @__PURE__ */ jsx(Radio, { value: "true", isDisabled: isReadOnly, size: "sm", children: "Yes" }),
                  /* @__PURE__ */ jsx(Radio, { value: "false", isDisabled: isReadOnly, size: "sm", children: "No" })
                ] })
              }
            )
          ] }),
          client.addMoreFactories === "true" && /* @__PURE__ */ jsxs(Fragment, { children: [
            client.factoryUnits.map((unit, index) => {
              const unitKey = `unit_${index}`;
              const unitStates = unitLocationData[unitKey]?.states || [];
              const unitCities = unitLocationData[unitKey]?.cities || [];
              return /* @__PURE__ */ jsxs(Box, { mt: 4, p: 4, borderWidth: "1px", borderRadius: "md", borderColor: "gray.200", children: [
                /* @__PURE__ */ jsxs(Flex, { justify: "space-between", align: "center", mb: 2, children: [
                  /* @__PURE__ */ jsxs(Text, { fontWeight: "bold", fontSize: "0.85rem", color: "#4C585B", children: [
                    "Additional Factory Unit ",
                    index + 1
                  ] }),
                  !isReadOnly && /* @__PURE__ */ jsx(
                    CustomButton,
                    {
                      size: "xs",
                      colorScheme: "red",
                      variant: "outline",
                      onClick: () => removeFactoryUnit(index),
                      children: "Remove"
                    }
                  )
                ] }),
                /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, children: [
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`factoryUnit_${index}_concernPersonName`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Concern Person Name",
                        value: unit.concernPersonName || "",
                        isReadOnly,
                        onChange: (e) => handleUnitFieldChange(index, "concernPersonName", e.target.value),
                        style: { height: "1.5rem", fontSize: "0.75rem" }
                      }
                    ),
                    errors[`factoryUnit_${index}_concernPersonName`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_concernPersonName`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`factoryUnit_${index}_concernPersonPhoneNo`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Phone No" }),
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Phone No",
                        value: unit.concernPersonPhoneNo || "",
                        isReadOnly,
                        onChange: (e) => {
                          const val = e.target.value.replace(/[^0-9+\s]/g, "");
                          if (val.length <= 15) {
                            handleUnitFieldChange(index, "concernPersonPhoneNo", val);
                          }
                        },
                        style: { height: "1.5rem", fontSize: "0.75rem" }
                      }
                    ),
                    errors[`factoryUnit_${index}_concernPersonPhoneNo`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_concernPersonPhoneNo`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors[`factoryUnit_${index}_concernPersonEmail`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Email" }),
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Email",
                        type: "email",
                        value: unit.concernPersonEmail || "",
                        isReadOnly,
                        onChange: (e) => handleUnitFieldChange(index, "concernPersonEmail", e.target.value),
                        style: { height: "1.5rem", fontSize: "0.75rem" }
                      }
                    ),
                    errors[`factoryUnit_${index}_concernPersonEmail`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_concernPersonEmail`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`factoryUnit_${index}_address`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Address" }),
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Address",
                        as: "textarea",
                        value: unit.address || "",
                        isReadOnly,
                        onChange: (e) => handleUnitFieldChange(index, "address", e.target.value),
                        style: { fontSize: "0.75rem", minHeight: "1.5rem" }
                      }
                    ),
                    errors[`factoryUnit_${index}_address`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_address`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`factoryUnit_${index}_pincode`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Pincode" }),
                    /* @__PURE__ */ jsxs(InputGroup, { children: [
                      /* @__PURE__ */ jsx(
                        CustomInput,
                        {
                          placeholder: "Enter Pincode",
                          type: "text",
                          inputMode: isIndia(unit.country) ? "numeric" : "text",
                          maxLength: isIndia(unit.country) ? 6 : 15,
                          value: unit.pincode || "",
                          isReadOnly,
                          isDisabled: isReadOnly,
                          onChange: (e) => {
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
                                    dist: ""
                                  });
                                  setUnitLocationData((prev) => ({
                                    ...prev,
                                    [unitKey]: { ...prev[unitKey] || {}, cities: [] },
                                    [index]: { ...prev[index] || {}, cities: [] }
                                  }));
                                },
                                onSuccess: ({ state, district, statesList, cities }) => {
                                  const india = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                                  setUnitLocationData((prev) => ({
                                    ...prev,
                                    [unitKey]: {
                                      states: statesList && statesList.length > 0 ? statesList : prev[unitKey]?.states || [],
                                      cities: cities || []
                                    },
                                    [index]: {
                                      states: statesList && statesList.length > 0 ? statesList : prev[index]?.states || [],
                                      cities: cities || []
                                    }
                                  }));
                                  updateFactoryUnitFields(index, {
                                    country: unit.country || india,
                                    state: state || null,
                                    dist: district || "",
                                    city: null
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
                                onError: (msg) => {
                                  setErrors((prev) => ({ ...prev, [`factoryUnit_${index}_pincode`]: msg }));
                                  setUnitLocationData((prev) => ({
                                    ...prev,
                                    [unitKey]: { ...prev[unitKey] || {}, cities: [] },
                                    [index]: { ...prev[index] || {}, cities: [] }
                                  }));
                                }
                              });
                            } else {
                              const val = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                              handleUnitFieldChange(index, "pincode", val);
                            }
                            requestAnimationFrame(() => {
                              try {
                                target.setSelectionRange(caret, caret);
                              } catch (err) {
                              }
                            });
                          },
                          style: { height: "1.5rem", fontSize: "0.75rem" }
                        }
                      ),
                      isPincodeLoading(`unit_${index}`) && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                    ] }),
                    errors[`factoryUnit_${index}_pincode`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_pincode`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`factoryUnit_${index}_country`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
                    /* @__PURE__ */ jsxs(
                      CustomSelect,
                      {
                        placeholder: "Select Country",
                        value: unit.country?.iso2 || "",
                        isReadOnly,
                        isSearchable: true,
                        onChange: (e) => {
                          const selected = countries.find((c) => c.iso2 === e.target.value);
                          handleUnitFieldChange(index, "country", selected || null);
                        },
                        style: { height: "1.5rem", fontSize: "0.75rem" },
                        children: [
                          countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2)),
                          countries.length === 0 && unit.country?.iso2 && /* @__PURE__ */ jsx("option", { value: unit.country.iso2, children: unit.country.name }, unit.country.iso2)
                        ]
                      }
                    ),
                    errors[`factoryUnit_${index}_country`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_country`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`factoryUnit_${index}_state`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "State" }),
                    /* @__PURE__ */ jsx(
                      CustomSelect,
                      {
                        placeholder: "Select State",
                        value: unit.state?.iso2 || "",
                        isReadOnly,
                        isDisabled: !unit.country || isReadOnly,
                        isSearchable: true,
                        onChange: (e) => {
                          const selected = unitStates.find((s) => s.iso2 === e.target.value);
                          handleUnitFieldChange(index, "state", selected || null);
                        },
                        style: { height: "1.5rem", fontSize: "0.75rem" },
                        children: unitStates.map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, s.iso2))
                      }
                    ),
                    errors[`factoryUnit_${index}_state`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_state`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`factoryUnit_${index}_city`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "City" }),
                    /* @__PURE__ */ jsx(
                      CustomSelect,
                      {
                        placeholder: "Select City",
                        value: unit.city?.id || "",
                        isReadOnly,
                        isDisabled: !unit.state || isReadOnly || isIndia(unit.country) && unitCities.length === 0,
                        isSearchable: true,
                        onChange: (e) => {
                          const selected = unitCities.find((c) => c.id == e.target.value);
                          handleUnitFieldChange(index, "city", selected || null);
                        },
                        style: { height: "1.5rem", fontSize: "0.75rem" },
                        children: unitCities.map((c) => /* @__PURE__ */ jsx("option", { value: c.id, children: c.name }, c.id))
                      }
                    ),
                    errors[`factoryUnit_${index}_city`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_city`] })
                  ] }),
                  /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`factoryUnit_${index}_dist`], children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Dist" }),
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Dist",
                        value: unit.dist || "",
                        isReadOnly,
                        onChange: (e) => {
                          const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                          if (val.length <= 50) {
                            handleUnitFieldChange(index, "dist", val);
                          }
                        },
                        style: { height: "1.5rem", fontSize: "0.75rem" }
                      }
                    ),
                    errors[`factoryUnit_${index}_dist`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors[`factoryUnit_${index}_dist`] })
                  ] })
                ] })
              ] }, index);
            }),
            client.factoryUnits.length < 2 && !isReadOnly && /* @__PURE__ */ jsx(Box, { mt: 4, children: /* @__PURE__ */ jsx(
              CustomButton,
              {
                size: "xs",
                onClick: handleAddFactoryUnit,
                children: "+ Add Another Unit"
              }
            ) })
          ] }),
          /* @__PURE__ */ jsx(Divider, { my: 2 })
        ] }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
          /* @__PURE__ */ jsx(
            StatusSelect,
            {
              formData: client,
              setFormData: setClient,
              errors,
              isReadOnly
            }
          ),
          id && /* @__PURE__ */ jsx(
            CreatedInfoFields,
            {
              createdAt: client.createdAt,
              createdBy: client.createdBy,
              colSpan: 2
            }
          )
        ] }) }),
        /* @__PURE__ */ jsx(ButtonsLayout, { children: !isReadOnly ? /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(
            CustomButton,
            {
              onClick: handleSubmit,
              isLoading: loading,
              isDisabled: id ? !isDirty : false,
              style: { height: "1.5rem", fontSize: "0.75rem" },
              children: id ? "Update Client" : "Create Client +"
            }
          ),
          /* @__PURE__ */ jsx(
            CustomButton,
            {
              designType: 3,
              onClick: () => navigate(-1),
              style: { height: "1.5rem", fontSize: "0.75rem" },
              children: "Cancel"
            }
          )
        ] }) : /* @__PURE__ */ jsx(
          CustomButton,
          {
            designType: 3,
            onClick: onClose,
            style: { height: "1.5rem", fontSize: "0.75rem" },
            children: "Close"
          }
        ) })
      ] })
    ] })
  ] });
}
