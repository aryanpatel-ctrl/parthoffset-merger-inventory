import { Fragment, jsx, jsxs } from "react/jsx-runtime";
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
  InputRightElement
} from "@chakra-ui/react";
import { useCustomToast, useGSTVerification, useMultiLocationCascade, useArrayField, usePincodeLookup } from "../../../hooks";
import { BiRefresh, BiCheck } from "react-icons/bi";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import { clientService, locationService } from "../../../api/services";
import { useEffect, useState, useCallback, useRef } from "react";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSelect from "../forms/CustomSelect";
import StatusSelect from "../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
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
  factoryUnits: []
};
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
  const { showError } = useCustomToast();
  const locationHook = useMultiLocationCascade({
    sections: ["office", "factory"],
    values: {
      office: { country: client.officeCountry, state: client.officeState },
      factory: { country: client.factoryCountry, state: client.factoryState }
    },
    onChange: (section, field, value) => {
      const prefix = section === "office" ? "office" : "factory";
      const fieldMap = { country: "Country", state: "State", city: "City" };
      handleChange(`${prefix}${fieldMap[field]}`, value);
    }
  });
  const { countries } = locationHook;
  const officeStates = locationHook.office?.states || [];
  const officeCities = locationHook.office?.cities || [];
  const factoryStates = locationHook.factory?.states || [];
  const factoryCities = locationHook.factory?.cities || [];
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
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
  const [unitLocationData, setUnitLocationData] = useState([]);
  useEffect(() => {
    const fetchUnitLocations = async () => {
      const newLocationData = await Promise.all(
        (client.factoryUnits || []).map(async (unit, index) => {
          const existing = unitLocationData[index] || { states: [], cities: [] };
          let states = existing.states;
          let cities = existing.cities;
          if (unit.country?.iso2) {
            try {
              const res = await locationService.getStates(unit.country.iso2);
              states = res.status ? res.data || [] : [];
            } catch {
              states = [];
            }
          } else {
            states = [];
          }
          if (unit.country?.iso2 && unit.state?.iso2) {
            if (isIndia(unit.country)) {
            } else {
              try {
                const res = await locationService.getCities(unit.country.iso2, unit.state.iso2);
                cities = res.status ? res.data || [] : [];
              } catch {
                cities = [];
              }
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
    client.factoryUnits?.map((u) => `${u.country?.iso2}-${u.state?.iso2}`).join(",")
  ]);
  const handleUnitFieldChange = (index, field, value) => {
    if (field === "country") {
      updateFactoryUnitField(index, "country", value);
      updateFactoryUnitField(index, "state", null);
      updateFactoryUnitField(index, "city", null);
      updateFactoryUnitField(index, "dist", "");
      updateFactoryUnitField(index, "pincode", "");
    } else if (field === "state") {
      updateFactoryUnitField(index, "state", value);
      updateFactoryUnitField(index, "city", null);
      updateFactoryUnitField(index, "dist", "");
      updateFactoryUnitField(index, "pincode", "");
    } else {
      updateFactoryUnitField(index, field, value);
    }
    setErrors((prev) => {
      const next = { ...prev };
      delete next[`unit_${index}_${field}`];
      return next;
    });
  };
  const handleAddFactoryUnit = () => {
    const unitNumber = (client.factoryUnits?.length || 0) + 2;
    const { canAdd } = getFactoryUnitHelpers();
    if (canAdd) {
      addFactoryUnit({
        ...emptyFactoryUnit,
        unitName: `Unit ${unitNumber}`
      });
    }
  };
  const handleGSTSuccess = useCallback(async (gstData, extractedData) => {
    const { legalName, tradeName, address, pincode, country, state, city, district } = extractedData;
    setClient((prev) => {
      const updates = {
        clientName: legalName || prev.clientName,
        mailingName: tradeName || legalName || prev.mailingName,
        officeAddress: address || prev.officeAddress,
        officeDist: city?.name || district || prev.officeDist,
        officePincode: pincode || prev.officePincode,
        officeCountry: country || prev.officeCountry,
        officeState: state || prev.officeState,
        officeCity: city || prev.officeCity
      };
      if (gstRegex.test(client.gstNo)) {
        updates.pan = client.gstNo.substring(2, 12);
      } else {
        updates.pan = "";
      }
      return { ...prev, ...updates };
    });
    if (state && extractedData.allStates) {
      locationHook.office?.setStates(extractedData.allStates);
    }
    if (city && extractedData.allCities) {
      locationHook.office?.setCities(extractedData.allCities);
    }
    setIsDetailsVisible(true);
  }, [client.gstNo, locationHook.office]);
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
    errors: gstErrors
  } = useGSTVerification({
    gstNo: client.gstNo,
    onSuccess: handleGSTSuccess,
    onError: (msg) => showError("Error", msg),
    autoFillLocation: true,
    countries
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
  useEffect(() => {
    if (isOpen) {
      if (!client.clientCode) {
        clientService.getNextCode().then((res) => {
          const nextCode = res?.data?.data?.clientCode || res?.data?.clientCode;
          if (nextCode) {
            setClient((prev) => ({ ...prev, clientCode: nextCode }));
          }
        }).catch(() => {
        });
      }
      if (!isDetailsVisible) {
        fetchCaptcha();
      }
    }
  }, [isOpen, isDetailsVisible, fetchCaptcha]);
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
        factoryConcernPersonEmail: prev.officeConcernPersonEmail
      }));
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
    locationHook.factory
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
        factoryUnits: []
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
        factoryConcernPersonEmail: ""
      }));
      locationHook.factory?.setStates([]);
      locationHook.factory?.setCities([]);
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
  };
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
  const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";
  useEffect(() => {
    if (countries?.length > 0) {
      const india = countries.find((c) => isIndia(c));
      if (india) {
        setClient((prev) => ({
          ...prev,
          officeCountry: prev.officeCountry || india,
          factoryCountry: prev.factoryCountry || india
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
    const panRegex2 = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex2 = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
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
    if (!clientCode) {
      newErrors.clientCode = "Client ID is required.";
    } else if (!/^[A-Za-z0-9\s\-._/&@#()]+$/.test(clientCode)) {
      newErrors.clientCode = "Client ID allows only letters, numbers, spaces, and special characters (- . _ / & @ # ( )).";
    } else if (clientCode.length > 30) {
      newErrors.clientCode = "Maximum 30 characters allowed.";
    }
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
      if (client.addMoreFactories === "true") {
        (client.factoryUnits || []).forEach((unit, index) => {
          if (!unit.address) newErrors[`unit_${index}_address`] = "Address is required.";
          if (!unit.country) newErrors[`unit_${index}_country`] = "Country is required.";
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
    const mainEmailErr = validateEmail(email);
    if (mainEmailErr) {
      newErrors.email = mainEmailErr;
    }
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
    if (name === "gstNo") {
      const val = value.toUpperCase();
      updates.gstNo = val;
      if (isIndia(client.officeCountry)) {
        const gstRegex2 = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
        if (gstRegex2.test(val)) {
          updates.pan = val.substring(2, 12);
        } else {
          updates.pan = "";
        }
      }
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
    resetGST();
    locationHook.office?.setStates([]);
    locationHook.office?.setCities([]);
    locationHook.factory?.setStates([]);
    locationHook.factory?.setCities([]);
  }, [resetGST, locationHook.office, locationHook.factory]);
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
  const create = async () => {
    console.log("Create triggered with client:", client);
    const valErrors = validate();
    if (Object.keys(valErrors).length > 0) {
      console.log("Validation failed:", valErrors);
      return;
    }
    const hasDuplicateEmail = await checkDuplicateEmail(client.email);
    if (hasDuplicateEmail) return;
    const payload = { ...client };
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
    if (payload.addMoreFactories !== "true") {
      payload.factoryUnits = [];
    }
    payload.isFactory = payload.isFactory === "true" || payload.isFactory === true ? "true" : "false";
    payload.isSameAddress = payload.isSameAddress === "true" || payload.isSameAddress === true ? true : false;
    payload.addMoreFactories = payload.addMoreFactories === "true" ? "true" : "false";
    try {
      const response = await clientService.create(payload);
      console.log("Create Response:", response);
      if (response.status == true) {
        const createdClient = response?.data?.data || response?.data || null;
        resetForm();
        onClose();
        if (onSuccess) onSuccess(createdClient);
      } else {
        const errorMsg = typeof response.message === "string" ? response.message : JSON.stringify(response.message || "Failed to create client.");
        showError("Error", errorMsg);
      }
    } catch (error) {
      console.error("Error creating client:", error);
      let errorMsg = error.data?.message || error.message || "An error occurred while creating the client.";
      if (error.data?.errorFields && Array.isArray(error.data.errorFields)) {
        const backendErrors = {};
        error.data.errorFields.forEach((err) => {
          backendErrors[err.field] = err.message;
        });
        setErrors((prev) => ({ ...prev, ...backendErrors }));
        errorMsg = error.data.errors ? error.data.errors.join("\n") : errorMsg;
      } else if (error.data?.errors && Array.isArray(error.data.errors) && error.data.errors.length > 0) {
        errorMsg = error.data.errors.join("\n");
      }
      showError("Validation Error", errorMsg);
    }
  };
  return /* @__PURE__ */ jsx(Fragment, { children: /* @__PURE__ */ jsxs(
    Modal,
    {
      isOpen,
      onClose: () => {
        resetForm();
        onClose();
      },
      size: "5xl",
      isCentered: true,
      closeOnOverlayClick: false,
      children: [
        /* @__PURE__ */ jsx(ModalOverlay, {}),
        /* @__PURE__ */ jsxs(ModalContent, { p: 0, maxH: "90vh", children: [
          /* @__PURE__ */ jsx(ModalHeader, { fontSize: "sm", py: 2, children: "Add New Client" }),
          /* @__PURE__ */ jsx(ModalCloseButton, {}),
          /* @__PURE__ */ jsx(
            ModalBody,
            {
              pt: 0,
              overflowY: "auto",
              overflowX: "hidden",
              onWheelCapture: (e) => {
                const container = e.currentTarget;
                container.scrollTop += e.deltaY;
              },
              onKeyDown: (e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  const target = e.target;
                  const isTextInput = target.tagName === "INPUT" && (target.type === "text" || target.type === "number" || target.type === "email");
                  if (isTextInput) {
                    create();
                  }
                }
              },
              children: /* @__PURE__ */ jsxs(Box, { px: 3, pb: 4, children: [
                /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
                  /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.gstNo || gstErrors.gstNo, children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "GST No" }),
                    /* @__PURE__ */ jsx(Flex, { h: { md: "3.5rem" }, align: "center", children: /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter GST No",
                        value: client.gstNo,
                        isReadOnly: false,
                        autoComplete: "one-time-code",
                        onChange: (e) => {
                          const val = e.target.value.toUpperCase();
                          const updates = { gstNo: val };
                          if (val.length >= 12) {
                            updates.pan = val.substring(2, 12);
                          } else {
                            updates.pan = "";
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
                          if (!captchaData && !isDetailsVisible) {
                            fetchCaptcha();
                          }
                        },
                        collection: "client",
                        validationField: "gstNo",
                        validationValue: client.gstNo,
                        style: { height: "1.5rem", fontSize: "0.75rem" }
                      }
                    ) }),
                    (errors.gstNo || gstErrors.gstNo) && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.gstNo || gstErrors.gstNo })
                  ] }),
                  !isDetailsVisible && /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.captchaInput || gstErrors.captchaInput, children: [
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
                              autoComplete: "one-time-code",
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
                          (errors.captchaInput || gstErrors.captchaInput) && /* @__PURE__ */ jsx(Text, { color: "red", fontSize: "12px", position: "absolute", top: "100%", left: "0", mt: "2px", whiteSpace: "nowrap", children: errors.captchaInput || gstErrors.captchaInput })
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
                          placeholder: "Auto-generated Client ID",
                          value: client.clientCode,
                          isReadOnly: true,
                          isDisabled: true,
                          collection: "client",
                          validationField: "clientCode",
                          validationValue: client.clientCode,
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 150) {
                              handleChange("clientName", val);
                            }
                          },
                          maxLength: 150,
                          collection: "client",
                          validationField: "clientName",
                          validationValue: client.clientName,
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 150) {
                              handleChange("mailingName", val);
                            }
                          },
                          maxLength: 150,
                          collection: "client",
                          validationField: "mailingName",
                          validationValue: client.mailingName,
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/[^0-9+\s]/g, "");
                            if (val.length <= 15) {
                              handleChange("companyNumber", val);
                            }
                          },
                          collection: "client",
                          validationField: "companyNumber",
                          validationValue: client.companyNumber,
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
                          autoComplete: "one-time-code",
                          collection: "client",
                          validationField: "pan",
                          validationValue: client.pan,
                          style: { height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f0f0f0", cursor: "not-allowed" }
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            handleChange("email", e.target.value);
                          },
                          onBlur: (e) => {
                            checkDuplicateEmail(e.target.value);
                          },
                          collection: "client",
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
                          autoComplete: "one-time-code",
                          onChange: (e) => handleChange("website", e.target.value),
                          collection: "client",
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 50) {
                              handleChange("officeConcernPersonName", val);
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/[^0-9+\s]/g, "");
                            if (val.length <= 15) {
                              handleChange("officeConcernPersonPhoneNo", val);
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            handleChange("officeConcernPersonEmail", e.target.value);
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 500) {
                              handleChange("officeAddress", val);
                            }
                          },
                          isAddress: true,
                          collection: "client",
                          validationField: "officeAddress",
                          validationValue: client.officeAddress,
                          style: { fontSize: "0.75rem", minHeight: "1.5rem" },
                          maxLength: 500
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
                            autoComplete: "one-time-code",
                            onChange: (e) => {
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
                                      officeDist: ""
                                    }));
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities([]);
                                    }
                                  },
                                  onSuccess: ({ state, district, statesList, cities }) => {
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
                                      officeCity: null
                                    }));
                                    if (errors.officePincode) setErrors((prev) => ({ ...prev, officePincode: "" }));
                                    if (errors.officeCountry) setErrors((prev) => ({ ...prev, officeCountry: "" }));
                                    if (errors.officeState) setErrors((prev) => ({ ...prev, officeState: "" }));
                                    if (errors.officeDist) setErrors((prev) => ({ ...prev, officeDist: "" }));
                                  },
                                  onError: (msg) => {
                                    setErrors((prev) => ({ ...prev, officePincode: msg }));
                                    if (locationHook.office?.setCities) {
                                      locationHook.office.setCities([]);
                                    }
                                  }
                                });
                              } else {
                                const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                handleChange("officePincode", value);
                              }
                            },
                            onBlur: () => validatePincode("officePincode", client.officePincode),
                            collection: "client",
                            validationField: "officePincode",
                            validationValue: client.officePincode,
                            style: { height: "1.5rem", fontSize: "0.75rem" }
                          }
                        ),
                        isPincodeLoading("office") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                      ] }),
                      errors.officePincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officePincode })
                    ] }),
                    /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeCountry, children: [
                      /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
                      /* @__PURE__ */ jsx(
                        CustomSelect,
                        {
                          placeholder: "Select Country",
                          value: client.officeCountry?.iso2 || "",
                          isSearchable: true,
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const selectedCountry = countries.find(
                              (c) => c.iso2 === e.target.value
                            );
                            handleChange("officeCountry", selectedCountry);
                          },
                          style: { height: "1.5rem", fontSize: "0.75rem" },
                          children: countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2))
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
                          isDisabled: !client.officeCountry,
                          isSearchable: true,
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const selectedState = officeStates.find(
                              (s) => s.iso2 === e.target.value
                            );
                            handleChange("officeState", selectedState);
                          },
                          style: { height: "1.5rem", fontSize: "0.75rem" },
                          children: officeStates.slice().sort((a, b) => a.name.localeCompare(b.name)).map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, `${s.iso2}-${s.name}`))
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
                          isDisabled: !client.officeState || isIndia(client.officeCountry) && officeCities.length === 0,
                          isSearchable: true,
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const selectedCity = officeCities.find(
                              (c) => c.id == e.target.value
                            );
                            handleChange("officeCity", selectedCity);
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
                          autoComplete: "one-time-code",
                          onChange: (e) => {
                            const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                            if (val.length <= 100) {
                              handleChange("officeDist", val);
                            }
                          },
                          maxLength: 100,
                          collection: "client",
                          validationField: "officeDist",
                          validationValue: client.officeDist,
                          style: { height: "1.5rem", fontSize: "0.75rem" }
                        }
                      ),
                      errors.officeDist && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeDist })
                    ] })
                  ] }) }),
                  /* @__PURE__ */ jsx(Divider, { my: 2 }),
                  /* @__PURE__ */ jsxs(FormControl, { mb: 4, isRequired: true, children: [
                    /* @__PURE__ */ jsx(CustomFormLabel, { children: "Do you have factory?" }),
                    /* @__PURE__ */ jsx(
                      RadioGroup,
                      {
                        onChange: (value) => handleFactoryToggle(value),
                        value: client.isFactory,
                        children: /* @__PURE__ */ jsxs(Stack, { direction: "row", children: [
                          /* @__PURE__ */ jsx(
                            Radio,
                            {
                              value: "true",
                              tabIndex: 0,
                              onKeyDown: (e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleFactoryToggle("true");
                                }
                              },
                              children: "Yes"
                            }
                          ),
                          /* @__PURE__ */ jsx(
                            Radio,
                            {
                              value: "false",
                              tabIndex: 0,
                              onKeyDown: (e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleFactoryToggle("false");
                                }
                              },
                              children: "No"
                            }
                          )
                        ] })
                      }
                    )
                  ] }),
                  client.isFactory === "true" && /* @__PURE__ */ jsxs(Fragment, { children: [
                    /* @__PURE__ */ jsx(Text, { w: "100%", fontWeight: "bold", color: "#4C585B", mb: 4, children: "Factory Address" }),
                    /* @__PURE__ */ jsx(FormControl, { mb: 4, children: /* @__PURE__ */ jsx(
                      Checkbox,
                      {
                        colorScheme: "teal",
                        isChecked: isSameAddress,
                        onKeyDown: (e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSameAddressToggle(!isSameAddress);
                          }
                        },
                        onChange: (e) => {
                          handleSameAddressToggle(e.target.checked);
                        },
                        children: /* @__PURE__ */ jsx(Text, { fontSize: "sm", color: "#4C585B", children: "Is factory address same as office address?" })
                      }
                    ) }),
                    /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
                      /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryConcernPersonName, children: [
                        /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
                        /* @__PURE__ */ jsx(
                          CustomInput,
                          {
                            placeholder: "Enter Concern Person Name",
                            value: client.factoryConcernPersonName,
                            isReadOnly: isSameAddress,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                              if (val.length <= 50) {
                                handleChange("factoryConcernPersonName", val);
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
                            isReadOnly: isSameAddress,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const val = e.target.value.replace(/[^0-9+\s]/g, "");
                              if (val.length <= 15) {
                                handleChange("factoryConcernPersonPhoneNo", val);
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
                            isReadOnly: isSameAddress,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              handleChange("factoryConcernPersonEmail", e.target.value);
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
                            isReadOnly: isSameAddress,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                              if (val.length <= 500) {
                                handleChange("factoryAddress", val);
                              }
                            },
                            isAddress: true,
                            collection: "client",
                            style: { fontSize: "0.75rem", minHeight: "1.5rem" },
                            maxLength: 500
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
                              isReadOnly: isSameAddress,
                              autoComplete: "one-time-code",
                              tabIndex: isSameAddress ? -1 : 0,
                              onChange: (e) => {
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
                                        factoryDist: ""
                                      }));
                                      if (locationHook.factory?.setCities) {
                                        locationHook.factory.setCities([]);
                                      }
                                    },
                                    onSuccess: ({ state, district, statesList, cities }) => {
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
                                        factoryCity: null
                                      }));
                                      if (errors.factoryPincode) setErrors((prev) => ({ ...prev, factoryPincode: "" }));
                                      if (errors.factoryCountry) setErrors((prev) => ({ ...prev, factoryCountry: "" }));
                                      if (errors.factoryState) setErrors((prev) => ({ ...prev, factoryState: "" }));
                                      if (errors.factoryDist) setErrors((prev) => ({ ...prev, factoryDist: "" }));
                                    },
                                    onError: (msg) => {
                                      setErrors((prev) => ({ ...prev, factoryPincode: msg }));
                                      if (locationHook.factory?.setCities) {
                                        locationHook.factory.setCities([]);
                                      }
                                    }
                                  });
                                } else {
                                  const value = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                  handleChange("factoryPincode", value);
                                }
                              },
                              onBlur: () => validatePincode("factoryPincode", client.factoryPincode),
                              collection: "client",
                              style: { height: "1.5rem", fontSize: "0.75rem" }
                            }
                          ),
                          isPincodeLoading("factory") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                        ] }),
                        errors.factoryPincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryPincode })
                      ] }),
                      /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.factoryCountry, children: [
                        /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
                        /* @__PURE__ */ jsx(
                          CustomSelect,
                          {
                            placeholder: "Select Country",
                            value: client.factoryCountry?.iso2 || "",
                            isDisabled: isSameAddress,
                            isSearchable: true,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const selected = countries.find(
                                (c) => c.iso2 === e.target.value
                              );
                              handleChange("factoryCountry", selected);
                            },
                            style: { height: "1.5rem", fontSize: "0.75rem" },
                            children: countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2))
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
                            isDisabled: isSameAddress || !client.factoryCountry,
                            isSearchable: true,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const selected = factoryStates.find(
                                (s) => s.iso2 === e.target.value
                              );
                              handleChange("factoryState", selected);
                            },
                            style: { height: "1.5rem", fontSize: "0.75rem" },
                            children: factoryStates.slice().sort((a, b) => a.name.localeCompare(b.name)).map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, `${s.iso2}-${s.name}`))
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
                            isDisabled: isSameAddress || !client.factoryState || isIndia(client.factoryCountry) && factoryCities.length === 0,
                            isSearchable: true,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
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
                            isReadOnly: isSameAddress,
                            autoComplete: "one-time-code",
                            tabIndex: isSameAddress ? -1 : 0,
                            onChange: (e) => {
                              const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                              if (val.length <= 100) {
                                handleChange("factoryDist", val);
                              }
                            },
                            maxLength: 100,
                            collection: "client",
                            style: { height: "1.5rem", fontSize: "0.75rem" }
                          }
                        ),
                        errors.factoryDist && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.factoryDist })
                      ] })
                    ] }) }),
                    /* @__PURE__ */ jsx(Divider, { my: 2 }),
                    /* @__PURE__ */ jsxs(FormControl, { mb: 4, children: [
                      /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Add Another Factory Address?" }),
                      /* @__PURE__ */ jsx(
                        RadioGroup,
                        {
                          onChange: (value) => {
                            setClient((prev) => ({ ...prev, addMoreFactories: value }));
                            if (value === "true" && (!client.factoryUnits || client.factoryUnits.length === 0)) {
                              handleAddFactoryUnit();
                            }
                          },
                          value: client.addMoreFactories,
                          children: /* @__PURE__ */ jsxs(Stack, { direction: "row", children: [
                            /* @__PURE__ */ jsx(Radio, { value: "true", size: "sm", children: "Yes" }),
                            /* @__PURE__ */ jsx(Radio, { value: "false", size: "sm", children: "No" })
                          ] })
                        }
                      )
                    ] }),
                    client.addMoreFactories === "true" && /* @__PURE__ */ jsxs(Box, { mb: 4, children: [
                      /* @__PURE__ */ jsxs(Flex, { justify: "space-between", align: "center", mb: 2, children: [
                        /* @__PURE__ */ jsx(Text, { fontWeight: "bold", fontSize: "0.8rem", color: "#4C585B", children: "Additional Factory Units (Max 2)" }),
                        (client.factoryUnits?.length || 0) < 2 && /* @__PURE__ */ jsx(CustomButton, { size: "xs", onClick: handleAddFactoryUnit, children: "+ Add Another Unit" })
                      ] }),
                      (client.factoryUnits || []).map((unit, index) => /* @__PURE__ */ jsxs(Box, { border: "1px solid #E2E8F0", p: 4, borderRadius: "md", mb: 4, children: [
                        /* @__PURE__ */ jsxs(Flex, { justify: "space-between", align: "center", mb: 2, children: [
                          /* @__PURE__ */ jsxs(Text, { fontWeight: "bold", fontSize: "0.75rem", color: "#4C585B", children: [
                            unit.unitName || `Unit ${index + 2}`,
                            " Factory Address"
                          ] }),
                          /* @__PURE__ */ jsx(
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
                        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`unit_${index}_concernPersonName`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
                            /* @__PURE__ */ jsx(
                              CustomInput,
                              {
                                placeholder: "Enter Concern Person Name",
                                value: unit.concernPersonName || "",
                                autoComplete: "one-time-code",
                                onChange: (e) => handleUnitFieldChange(index, "concernPersonName", e.target.value),
                                style: { height: "1.5rem", fontSize: "0.75rem" }
                              }
                            ),
                            errors[`unit_${index}_concernPersonName`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_concernPersonName`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`unit_${index}_concernPersonPhoneNo`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Phone No" }),
                            /* @__PURE__ */ jsx(
                              CustomInput,
                              {
                                placeholder: "Enter Concern Person Phone No",
                                value: unit.concernPersonPhoneNo || "",
                                autoComplete: "one-time-code",
                                maxLength: 15,
                                onChange: (e) => {
                                  const cleaned = (e.target.value || "").replace(/[^0-9+\s]/g, "");
                                  const next = cleaned.length > 15 ? cleaned.slice(0, 15) : cleaned;
                                  setErrors((prev) => {
                                    const key = `unit_${index}_concernPersonPhoneNo`;
                                    const nextErrors = { ...prev || {} };
                                    if (cleaned.length > 15) nextErrors[key] = "Maximum 15 characters allowed.";
                                    else delete nextErrors[key];
                                    return nextErrors;
                                  });
                                  updateFactoryUnitField(index, "concernPersonPhoneNo", next);
                                },
                                style: { height: "1.5rem", fontSize: "0.75rem" }
                              }
                            ),
                            errors[`unit_${index}_concernPersonPhoneNo`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_concernPersonPhoneNo`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors[`unit_${index}_concernPersonEmail`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Email" }),
                            /* @__PURE__ */ jsx(
                              CustomInput,
                              {
                                placeholder: "Enter Email",
                                type: "email",
                                value: unit.concernPersonEmail || "",
                                autoComplete: "one-time-code",
                                onChange: (e) => handleUnitFieldChange(index, "concernPersonEmail", e.target.value),
                                style: { height: "1.5rem", fontSize: "0.75rem" }
                              }
                            ),
                            errors[`unit_${index}_concernPersonEmail`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_concernPersonEmail`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`unit_${index}_address`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Address" }),
                            /* @__PURE__ */ jsx(
                              CustomInput,
                              {
                                placeholder: "Enter Address",
                                as: "textarea",
                                value: unit.address || "",
                                autoComplete: "one-time-code",
                                onChange: (e) => handleUnitFieldChange(index, "address", e.target.value),
                                style: { fontSize: "0.75rem", minHeight: "1.5rem" }
                              }
                            ),
                            errors[`unit_${index}_address`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_address`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`unit_${index}_pincode`], children: [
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
                                  autoComplete: "one-time-code",
                                  onChange: (e) => {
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
                                            dist: ""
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
                                              cities: cities || []
                                            };
                                            return copy;
                                          });
                                          updateFactoryUnitFields(index, {
                                            country: unit.country || india,
                                            state: state || null,
                                            dist: district || "",
                                            city: null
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
                                        onError: (msg) => {
                                          setErrors((prev) => ({ ...prev, [`unit_${index}_pincode`]: msg }));
                                          setUnitLocationData((prev) => {
                                            const copy = [...prev];
                                            copy[index] = { ...copy[index], cities: [] };
                                            return copy;
                                          });
                                        }
                                      });
                                    } else {
                                      const val = raw.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase().slice(0, 15);
                                      handleUnitFieldChange(index, "pincode", val);
                                    }
                                  },
                                  style: { height: "1.5rem", fontSize: "0.75rem" }
                                }
                              ),
                              isPincodeLoading(`unit_${index}`) && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                            ] }),
                            errors[`unit_${index}_pincode`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_pincode`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors[`unit_${index}_country`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
                            /* @__PURE__ */ jsx(
                              CustomSelect,
                              {
                                placeholder: "Select Country",
                                value: unit.country?.iso2 || "",
                                isSearchable: true,
                                autoComplete: "one-time-code",
                                onChange: (e) => {
                                  const selected = countries.find((c) => c.iso2 === e.target.value);
                                  handleUnitFieldChange(index, "country", selected || null);
                                },
                                style: { height: "1.5rem", fontSize: "0.75rem" },
                                children: countries.map((c) => /* @__PURE__ */ jsx("option", { value: c.iso2, children: c.name }, c.iso2))
                              }
                            ),
                            errors[`unit_${index}_country`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_country`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`unit_${index}_state`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "State" }),
                            /* @__PURE__ */ jsx(
                              CustomSelect,
                              {
                                placeholder: "Select State",
                                value: unit.state?.iso2 || "",
                                isDisabled: !unit.country,
                                isSearchable: true,
                                autoComplete: "one-time-code",
                                onChange: (e) => {
                                  const states = unitLocationData[index]?.states || [];
                                  const selected = states.find((s) => s.iso2 === e.target.value);
                                  handleUnitFieldChange(index, "state", selected || null);
                                },
                                style: { height: "1.5rem", fontSize: "0.75rem" },
                                children: (unitLocationData[index]?.states || []).map((s) => /* @__PURE__ */ jsx("option", { value: s.iso2, children: s.name }, s.iso2))
                              }
                            ),
                            errors[`unit_${index}_state`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_state`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`unit_${index}_city`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "City" }),
                            /* @__PURE__ */ jsx(
                              CustomSelect,
                              {
                                placeholder: "Select City",
                                value: unit.city?.id || "",
                                isDisabled: !unit.state || isIndia(unit.country) && (unitLocationData[index]?.cities || []).length === 0,
                                isSearchable: true,
                                autoComplete: "one-time-code",
                                onChange: (e) => {
                                  const cities = unitLocationData[index]?.cities || [];
                                  const selected = cities.find((c) => c.id == e.target.value);
                                  handleUnitFieldChange(index, "city", selected || null);
                                },
                                style: { height: "1.5rem", fontSize: "0.75rem" },
                                children: (unitLocationData[index]?.cities || []).map((c) => /* @__PURE__ */ jsx("option", { value: c.id, children: c.name }, c.id))
                              }
                            ),
                            errors[`unit_${index}_city`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_city`] })
                          ] }),
                          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(unit.country), isInvalid: errors[`unit_${index}_dist`], children: [
                            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Dist" }),
                            /* @__PURE__ */ jsx(
                              CustomInput,
                              {
                                placeholder: "Enter Dist",
                                value: unit.dist || "",
                                autoComplete: "one-time-code",
                                onChange: (e) => handleUnitFieldChange(index, "dist", e.target.value),
                                style: { height: "1.5rem", fontSize: "0.75rem" }
                              }
                            ),
                            errors[`unit_${index}_dist`] && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", children: errors[`unit_${index}_dist`] })
                          ] })
                        ] }) })
                      ] }, index))
                    ] })
                  ] }),
                  /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsx(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: /* @__PURE__ */ jsx(
                    StatusSelect,
                    {
                      formData: client,
                      setFormData: setClient,
                      errors,
                      validate: (val) => {
                        if (errors.status) {
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.status;
                            return next;
                          });
                        }
                      }
                    }
                  ) }) })
                ] }),
                /* @__PURE__ */ jsxs(ButtonsLayout, { children: [
                  isDetailsVisible && /* @__PURE__ */ jsx(
                    CustomButton,
                    {
                      onClick: create,
                      onKeyDown: (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          create();
                        }
                      },
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      children: "Add"
                    }
                  ),
                  /* @__PURE__ */ jsx(
                    CustomButton,
                    {
                      variant: "outline",
                      onClick: () => {
                        resetForm();
                        onClose();
                      },
                      onKeyDown: (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          resetForm();
                          onClose();
                        }
                      },
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      children: "Cancel"
                    }
                  )
                ] })
              ] })
            }
          )
        ] })
      ]
    }
  ) });
}
