import { Fragment, jsx, jsxs } from "react/jsx-runtime";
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
  InputRightElement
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
import StatusSelect from "../../../../Admin/components/StatusSelect";
import _ from "lodash";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup } from "../../../../hooks/usePincodeLookup";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
import { CreatedInfoFields } from "../../../../shared/components/forms";
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";
const ITEM_TYPE_OPTIONS = [
  { key: "paper", label: "Paper" },
  { key: "ink", label: "Ink & Chemicals" },
  { key: "films", label: "Films" },
  { key: "packing", label: "Packing Material" },
  { key: "other", label: "Other" }
];
export default function SupplierUpdateForm({ id: propId, isReadOnly = false, onClose }) {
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
  const [supplier, setSupplier] = useState({
    status: "1",
    country: { name: "India", iso2: "IN" },
    itemTypes: []
  });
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
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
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
              country: prev.country?.iso2 ? prev.country : india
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
        setStates([]);
        setCities([]);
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
  }, [supplier.country]);
  useEffect(() => {
    const getAllCitiesByState = async () => {
      try {
        if (!supplier.country?.iso2 || !supplier.state?.iso2) {
          setCities([]);
          return;
        }
        if (isIndia(supplier.country)) {
          return;
        }
        setCities([]);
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
  }, [supplier.state]);
  useEffect(() => {
    if (id && isIndia(supplier.country) && /^\d{6}$/.test(String(supplier.pincode || "").trim())) {
      const pin = String(supplier.pincode).trim();
      handlePincodeChange(pin, states, {
        key: "supplier",
        savedCity: supplier.city,
        onClear: () => {
        },
        // In edit mode initial load, do not clear
        onSuccess: ({ cities: fetchedCities, statesList }) => {
          if (statesList && statesList.length > 0 && states.length === 0) {
            setStates(statesList);
          }
          if (Array.isArray(fetchedCities)) {
            setCities(fetchedCities);
          }
        }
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
        setSupplier((prev) => ({
          ...prev,
          supplierName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.supplierName,
          mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
          officeAddress: address || prev.officeAddress,
          dist: gstData.pradr?.dist || gstData.pradr?.addr?.dst || gstData.pradr?.dst || prev.dist,
          pincode: detectedPincode || prev.pincode,
          pan: supplier.gstNo.substring(2, 12)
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
  useFormData({
    id,
    fetchFn: (docId) => supplierService.getById(docId, { needsLoader: false }),
    setFormData: (data) => {
      setSupplier(_.cloneDeep(data));
      setInitialSupplier(_.cloneDeep(data));
    },
    enabled: !!id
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
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{3,}$/;
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
    const supplierCode = String(supplier.supplierCode || "").trim();
    if (supplierCode && !/^PARS\d{4}$/.test(supplierCode)) {
      newErrors.supplierCode = "Format must be PARSXXXX (e.g. PARS0001).";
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
    if (supplier.pan && !panRegex.test(supplier.pan)) {
      newErrors.pan = "Invalid PAN format (e.g., ABCDE1234F).";
    }
    if (supplier.gstNo) {
      if (supplier.gstNo.length !== 15) {
        newErrors.gstNo = "GST No must be exactly 15 characters.";
      } else if (!gstRegex.test(supplier.gstNo)) {
        newErrors.gstNo = "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
      }
    }
    const nameRegex = /^[a-zA-Z\s]*$/;
    if (!nameRegex.test(supplier.concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name should not allow symbols and numbers.";
    }
    if (!supplier.concernPersonPhoneNo) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    }
    if (!supplier.paymentTerms) {
      newErrors.paymentTerms = "Payment Terms is required.";
    } else if (supplier.paymentTerms.length < 3) {
      newErrors.paymentTerms = "Minimum 3 characters required";
    } else if (supplier.paymentTerms.length > 50) {
      newErrors.paymentTerms = "Maximum 50 characters allowed";
    }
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
    if (!supplier.itemTypes || supplier.itemTypes.length === 0) {
      newErrors.itemType = "Item Type is required.";
    }
    if (!supplier.status) {
      newErrors.status = "Status is required.";
    }
    setErrors(newErrors);
    return newErrors;
  };
  const isDirty = id ? !_.isEqual(supplier, initialSupplier) : true;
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
      ...updates
    }));
  };
  const { submit } = useFormSubmit({
    createFn: supplierService.create,
    updateFn: supplierService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      status: Number(data.status)
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate("/admin/supplier");
    },
    onError: (msg) => showError("Error", msg)
  });
  const handleSubmit = () => submit(supplier);
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(Helmet, { children: /* @__PURE__ */ jsxs("title", { children: [
      isReadOnly ? "View" : id ? "Update" : "Create",
      " Supplier | Parthoffset"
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
                value: supplier.gstNo,
                isReadOnly,
                onChange: (e) => {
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
                      ...updates
                    }));
                    setErrors((prev) => {
                      const next = { ...prev };
                      delete next.gstNo;
                      delete next.pan;
                      return next;
                    });
                  }
                },
                onFocus: () => {
                  if (!captchaData && !isReadOnly && !id && !isDetailsVisible) {
                    fetchCaptcha();
                  }
                },
                collection: "supplier",
                validationField: "gstNo",
                validationValue: supplier.gstNo,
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
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 4 }, spacing: 4, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.supplierCode, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Supplier ID" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Auto-generated (e.g. PARS0001)",
                value: supplier.supplierCode,
                isReadOnly: true,
                onChange: (e) => {
                  const val = e.target.value.toUpperCase();
                  setSupplier({
                    ...supplier,
                    supplierCode: val
                  });
                  if (errors.supplierCode) setErrors({ ...errors, supplierCode: "" });
                },
                collection: "supplier",
                validationField: "supplierCode",
                validationValue: supplier.supplierCode,
                objectId: id,
                maxLength: 8,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.supplierCode && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.supplierCode })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.supplierName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Supplier Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Supplier Name",
                value: supplier.supplierName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 50) {
                    setSupplier({
                      ...supplier,
                      supplierName: val
                    });
                  }
                },
                collection: "supplier",
                validationField: "supplierName",
                validationValue: supplier.supplierName,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.supplierName && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.supplierName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.mailingName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Mailing Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Mailing Name",
                value: supplier.mailingName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 50) {
                    setSupplier({
                      ...supplier,
                      mailingName: val
                    });
                  }
                },
                collection: "supplier",
                validationField: "mailingName",
                validationValue: supplier.mailingName,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.mailingName && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.mailingName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.phoneNo, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Phone No." }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Phone No.",
                type: "text",
                value: supplier.phoneNo || "",
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15);
                  setSupplier({
                    ...supplier,
                    phoneNo: val
                  });
                },
                collection: "supplier",
                validationField: "phoneNo",
                validationValue: supplier.phoneNo,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.phoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.phoneNo })
          ] })
        ] }) }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, mt: 4, spacing: 4, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeAddress, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Office Address" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Office Address",
                as: "textarea",
                value: supplier.officeAddress,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 100) {
                    setSupplier({
                      ...supplier,
                      officeAddress: val
                    });
                  }
                },
                isAddress: true,
                collection: "supplier",
                validationField: "officeAddress",
                validationValue: supplier.officeAddress,
                objectId: id,
                style: { fontSize: "0.75rem", minHeight: "1.5rem" }
              }
            ),
            errors.officeAddress && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.officeAddress })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Factory Address" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Factory Address",
                as: "textarea",
                value: supplier.factoryAddress,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 100) {
                    setSupplier({
                      ...supplier,
                      factoryAddress: val
                    });
                  }
                },
                isAddress: true,
                collection: "supplier",
                objectId: id,
                style: { fontSize: "0.75rem", minHeight: "1.5rem" }
              }
            )
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Address" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Address",
                as: "textarea",
                value: supplier.address,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 100) {
                    setSupplier({
                      ...supplier,
                      address: val
                    });
                  }
                },
                isAddress: true,
                collection: "supplier",
                objectId: id,
                style: { fontSize: "0.75rem", minHeight: "1.5rem" }
              }
            )
          ] })
        ] }) }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 4 }, mt: 4, spacing: 4, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(supplier.country), isInvalid: errors.pincode, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Pincode" }),
            /* @__PURE__ */ jsxs(InputGroup, { children: [
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Pincode",
                  type: "text",
                  inputMode: "numeric",
                  maxLength: 6,
                  value: supplier.pincode || "",
                  isReadOnly,
                  onChange: (e) => {
                    const value = e.target.value.replace(/\D/g, "").slice(0, 6);
                    setSupplier((prev) => ({
                      ...prev,
                      pincode: value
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
                          dist: ""
                        }));
                        setCities([]);
                      },
                      onSuccess: ({ state, district, statesList, cities: fetchedCities }) => {
                        if (statesList && statesList.length > 0 && states.length === 0) {
                          setStates(statesList);
                        }
                        setCities(fetchedCities || []);
                        const indiaCountry = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                        setSupplier((prev) => ({
                          ...prev,
                          country: indiaCountry,
                          state: state || prev.state,
                          dist: district || "",
                          city: null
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
                      onError: (msg) => {
                        setErrors((prev) => ({ ...prev, pincode: msg }));
                        setCities([]);
                      }
                    });
                  },
                  collection: "supplier",
                  validationField: "pincode",
                  validationValue: supplier.pincode,
                  objectId: id,
                  style: { height: "1.5rem", fontSize: "0.75rem" }
                }
              ),
              isPincodeLoading("supplier") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
            ] }),
            errors.pincode && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.pincode })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.country, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Country" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select Country",
                value: supplier.country?.iso2 || "",
                isReadOnly,
                isSearchable: true,
                onChange: (e) => {
                  const selected = countries.find(
                    (c) => c.iso2 === e.target.value
                  );
                  handleChange("country", selected || null);
                },
                children: countries?.map((o) => /* @__PURE__ */ jsx("option", { value: o.iso2, children: o.name }, o.iso2))
              }
            ),
            errors.country && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.country })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.state, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "State" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select State",
                value: supplier.state?.iso2 || "",
                isReadOnly,
                isDisabled: !supplier.country || isReadOnly,
                isSearchable: true,
                onChange: (e) => {
                  const selected = states.find(
                    (s) => s.iso2 === e.target.value
                  );
                  handleChange("state", selected || null);
                },
                children: states?.map((o) => /* @__PURE__ */ jsx("option", { value: o.iso2, children: o.name }, `${o.iso2}-${o.name}`))
              }
            ),
            errors.state && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.state })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(supplier.country), isInvalid: errors.city, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "City" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select City",
                value: supplier.city?.id || "",
                isReadOnly,
                isDisabled: !supplier.state || isReadOnly || isIndia(supplier.country) && cities.length === 0,
                isSearchable: true,
                onChange: (e) => {
                  const selectedCity = cities.find(
                    (c) => c.id == e.target.value
                  );
                  if (selectedCity) {
                    handleChange("city", {
                      id: selectedCity.id,
                      name: selectedCity.name
                    });
                  } else {
                    handleChange("city", null);
                  }
                },
                children: cities?.map((o) => /* @__PURE__ */ jsx("option", { value: o.id, children: o.name }, o.id))
              }
            ),
            errors.city && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.city })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.email, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Email" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Email",
                type: "email",
                value: supplier.email,
                isReadOnly,
                onChange: (e) => {
                  setSupplier({
                    ...supplier,
                    email: e.target.value
                  });
                  if (errors.email) {
                    setErrors({ ...errors, email: "" });
                  }
                },
                collection: "supplier",
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.email && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.email })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.website, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Website" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Website (e.g., https://example.com)",
                type: "url",
                value: supplier.website,
                isReadOnly,
                onChange: (e) => setSupplier({
                  ...supplier,
                  website: e.target.value
                }),
                collection: "supplier",
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.website && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.website })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.pan, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "PAN" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter PAN",
                value: supplier.pan,
                isReadOnly,
                onChange: (e) => setSupplier({
                  ...supplier,
                  pan: e.target.value
                }),
                collection: "supplier",
                validationField: "pan",
                validationValue: supplier.pan,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.pan && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.pan })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Name",
                value: supplier.concernPersonName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                  if (val.length <= 50) {
                    setSupplier({
                      ...supplier,
                      concernPersonName: val
                    });
                    if (errors.concernPersonName) {
                      setErrors({ ...errors, concernPersonName: "" });
                    }
                  }
                },
                collection: "supplier",
                validationField: "concernPersonName",
                validationValue: supplier.concernPersonName,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.concernPersonName && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.concernPersonName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonPhoneNo, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Phone No" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Phone No",
                type: "text",
                value: supplier.concernPersonPhoneNo || "",
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15);
                  setSupplier({
                    ...supplier,
                    concernPersonPhoneNo: val
                  });
                  if (errors.concernPersonPhoneNo) {
                    setErrors({ ...errors, concernPersonPhoneNo: "" });
                  }
                },
                collection: "supplier",
                validationField: "concernPersonPhoneNo",
                validationValue: supplier.concernPersonPhoneNo,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.concernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.concernPersonPhoneNo })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonEmail, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Email" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Email",
                type: "email",
                value: supplier.concernPersonEmail,
                isReadOnly,
                onChange: (e) => {
                  setSupplier({
                    ...supplier,
                    concernPersonEmail: e.target.value
                  });
                  if (errors.concernPersonEmail) {
                    setErrors({ ...errors, concernPersonEmail: "" });
                  }
                },
                collection: "supplier",
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.concernPersonEmail && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.concernPersonEmail })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.paymentTerms, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Payment Terms" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Payment Terms",
                value: supplier.paymentTerms,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                  if (val.length <= 50) {
                    setSupplier({
                      ...supplier,
                      paymentTerms: val
                    });
                  }
                },
                collection: "supplier",
                validationField: "paymentTerms",
                validationValue: supplier.paymentTerms,
                objectId: id,
                maxLength: 50,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.paymentTerms && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.paymentTerms })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.itemType, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Item Type Supplied" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select Item Type",
                value: supplier.itemTypes?.[0] || "",
                isReadOnly,
                onChange: (e) => {
                  setSupplier({
                    ...supplier,
                    itemTypes: e.target.value ? [e.target.value] : []
                  });
                },
                style: { height: "1.5rem", fontSize: "0.75rem" },
                children: ITEM_TYPE_OPTIONS.map((item) => /* @__PURE__ */ jsx("option", { value: item.key, children: item.label }, item.key))
              }
            ),
            errors.itemType && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.itemType })
          ] }),
          /* @__PURE__ */ jsx(
            StatusSelect,
            {
              formData: supplier,
              setFormData: setSupplier,
              errors,
              isReadOnly
            }
          ),
          id && /* @__PURE__ */ jsx(
            CreatedInfoFields,
            {
              createdAt: supplier.createdAt,
              createdBy: supplier.createdBy,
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
              children: id ? "Update Supplier" : "Create Supplier +"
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
