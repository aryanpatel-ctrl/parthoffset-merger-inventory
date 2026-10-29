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
import { vendorService, locationService, gstService, machineService } from "../../../../api/services";
import _ from "lodash";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { usePincodeLookup } from "../../../../hooks/usePincodeLookup";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
import { CreatedInfoFields } from "../../../../shared/components/forms";
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";
export default function VendorUpdateForm({ id: propId, isReadOnly = false, onClose }) {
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
  const [vendor, setVendor] = useState({
    status: "1",
    country: { name: "India", iso2: "IN" }
  });
  const [initialVendor, setInitialVendor] = useState(null);
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [cities, setCities] = useState([]);
  const [machines, setMachines] = useState([]);
  const [captchaData, setCaptchaData] = useState(null);
  const [captchaInput, setCaptchaInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isDetailsVisible, setIsDetailsVisible] = useState(id ? true : false);
  const [isGstVerified, setIsGstVerified] = useState(false);
  const [isCaptchaLoading, setIsCaptchaLoading] = useState(false);
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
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
        setVendor((prev) => ({
          ...prev,
          vendorName: gstData.lgnm || gstData.legalName || gstData.legal_name || prev.vendorName,
          mailingName: gstData.tradeNam || gstData.tradeName || gstData.trade_name || gstData.tpnm || gstData.lgnm || gstData.legalName || prev.mailingName,
          officeAddress: address || prev.officeAddress,
          pincode: detectedPincode || prev.pincode,
          pan: vendor.gstNo.substring(2, 12)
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
        const response = await machineService.getAll({ status: 1, limit: 1e3 });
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
        if (!vendor.country?.iso2) {
          setStates([]);
          setCities([]);
          return;
        }
        setStates([]);
        setCities([]);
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
  }, [vendor.country]);
  useEffect(() => {
    const getAllCitiesByState = async () => {
      try {
        if (!vendor.country?.iso2 || !vendor.state?.iso2) {
          setCities([]);
          return;
        }
        if (isIndia(vendor.country)) {
          return;
        }
        setCities([]);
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
  }, [vendor.state]);
  useEffect(() => {
    if (id && isIndia(vendor.country) && /^\d{6}$/.test(String(vendor.pincode || "").trim())) {
      const pin = String(vendor.pincode).trim();
      handlePincodeChange(pin, states, {
        key: "vendor",
        savedCity: vendor.city,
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
  }, [id, vendor.country?.iso2, initialVendor?._id]);
  useFormData({
    id,
    fetchFn: (docId) => vendorService.getById(docId, { needsLoader: false }),
    setFormData: (data) => {
      const normalizedData = {
        ...data,
        machineId: data.machineId?._id || data.machineId || ""
      };
      setVendor(_.cloneDeep(normalizedData));
      setInitialVendor(_.cloneDeep(normalizedData));
    },
    enabled: !!id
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
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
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
    if (pan && !panRegex.test(pan)) {
      newErrors.pan = "Invalid PAN format (e.g., ABCDE1234F).";
    }
    if (gstNo) {
      if (gstNo.length !== 15) {
        newErrors.gstNo = "GST No must be exactly 15 characters.";
      } else if (!gstRegex.test(gstNo)) {
        newErrors.gstNo = "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
      }
    }
    const nameRegex = /^[a-zA-Z\s]*$/;
    if (!nameRegex.test(concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name should not allow symbols and numbers.";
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
  const isDirty = id ? !_.isEqual(vendor, initialVendor) : true;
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
      ...updates
    }));
  };
  const { submit } = useFormSubmit({
    createFn: vendorService.create,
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
      if (cleanData.createdBy && typeof cleanData.createdBy === "object") {
        cleanData.createdBy = cleanData.createdBy._id || cleanData.createdBy.id;
      }
      if (cleanData.updatedBy && typeof cleanData.updatedBy === "object") {
        cleanData.updatedBy = cleanData.updatedBy._id || cleanData.updatedBy.id;
      }
      if (cleanData.machineId && typeof cleanData.machineId === "object") {
        cleanData.machineId = cleanData.machineId._id || cleanData.machineId.id;
      }
      if (!cleanData.machineId || cleanData.machineId === "" || typeof cleanData.machineId === "string" && !/^[a-f\d]{24}$/i.test(cleanData.machineId.trim())) {
        delete cleanData.machineId;
      }
      if (!cleanData.country || typeof cleanData.country !== "object") cleanData.country = cleanData.country || null;
      if (!cleanData.state || typeof cleanData.state !== "object") cleanData.state = cleanData.state || null;
      if (!cleanData.city || typeof cleanData.city !== "object") cleanData.city = cleanData.city || null;
      return {
        ...cleanData,
        status: Number(cleanData.status)
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate("/admin/vendor");
    },
    onError: (msg) => showError("Error", msg)
  });
  const handleSubmit = () => submit(vendor);
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(Helmet, { children: /* @__PURE__ */ jsxs("title", { children: [
      isReadOnly ? "View" : id ? "Update" : "Create",
      " Vendor | Parthoffset"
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
                value: vendor.gstNo,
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
                    setVendor((prev) => ({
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
                collection: "vendor",
                validationField: "gstNo",
                validationValue: vendor.gstNo,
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
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.vendorCode, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Vendor ID" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Auto-generated (e.g. PARV0001)",
                value: vendor.vendorCode,
                isReadOnly: true,
                onChange: (e) => {
                  const val = e.target.value.toUpperCase();
                  setVendor({
                    ...vendor,
                    vendorCode: val
                  });
                  if (errors.vendorCode) setErrors({ ...errors, vendorCode: "" });
                },
                collection: "vendor",
                validationField: "vendorCode",
                validationValue: vendor.vendorCode,
                objectId: id,
                maxLength: 8,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.vendorCode && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.vendorCode })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.vendorName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Vendor Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Vendor Name",
                value: vendor.vendorName,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setVendor({
                      ...vendor,
                      vendorName: val
                    });
                  }
                },
                collection: "vendor",
                validationField: "vendorName",
                validationValue: vendor.vendorName,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.vendorName && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.vendorName })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.mailingName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Mailing Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Mailing Name",
                value: vendor.mailingName,
                isReadOnly,
                onChange: (e) => setVendor({
                  ...vendor,
                  mailingName: e.target.value
                }),
                collection: "vendor",
                validationField: "mailingName",
                validationValue: vendor.mailingName,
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
                value: vendor.phoneNo,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^0-9+\s]/g, "");
                  if (val.length <= 15) {
                    setVendor({
                      ...vendor,
                      phoneNo: val
                    });
                  }
                },
                collection: "vendor",
                validationField: "phoneNo",
                validationValue: vendor.phoneNo,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.phoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.phoneNo })
          ] })
        ] }) }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(
          SimpleGrid,
          {
            columns: { base: 1, md: 3 },
            mt: 4,
            spacing: 4,
            w: "100%",
            children: [
              /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeAddress, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "Office Address" }),
                /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter Office Address",
                    as: "textarea",
                    value: vendor.officeAddress,
                    isReadOnly,
                    onChange: (e) => setVendor({
                      ...vendor,
                      officeAddress: e.target.value
                    }),
                    isAddress: true,
                    collection: "vendor",
                    objectId: id,
                    style: { fontSize: "0.75rem", minHeight: "1.5rem" }
                  }
                ),
                errors.officeAddress && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeAddress })
              ] }),
              /* @__PURE__ */ jsxs(FormControl, { children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "Factory Address" }),
                /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter Factory Address",
                    as: "textarea",
                    value: vendor.factoryAddress,
                    isReadOnly,
                    onChange: (e) => setVendor({
                      ...vendor,
                      factoryAddress: e.target.value
                    }),
                    isAddress: true,
                    collection: "vendor",
                    objectId: id,
                    style: { fontSize: "0.75rem", minHeight: "1.5rem" }
                  }
                )
              ] }),
              /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.address, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "Address" }),
                /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter Address",
                    as: "textarea",
                    value: vendor.address,
                    isReadOnly,
                    onChange: (e) => setVendor({
                      ...vendor,
                      address: e.target.value
                    }),
                    isAddress: true,
                    collection: "vendor",
                    validationField: "address",
                    validationValue: vendor.address,
                    objectId: id,
                    style: { fontSize: "0.75rem", minHeight: "1.5rem" }
                  }
                ),
                errors.address && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.address })
              ] })
            ]
          }
        ) }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(
          SimpleGrid,
          {
            columns: { base: 1, md: 4 },
            mt: 4,
            spacing: 4,
            w: "100%",
            children: [
              /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(vendor.country), isInvalid: errors.pincode, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "Pincode" }),
                /* @__PURE__ */ jsxs(InputGroup, { children: [
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Pincode",
                      type: "text",
                      inputMode: "numeric",
                      maxLength: 6,
                      value: vendor.pincode || "",
                      isReadOnly,
                      onChange: (e) => {
                        const value = e.target.value.replace(/\D/g, "").slice(0, 6);
                        setVendor((prev) => ({
                          ...prev,
                          pincode: value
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
                            setVendor((prev) => ({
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
                      collection: "vendor",
                      validationField: "pincode",
                      validationValue: vendor.pincode,
                      objectId: id,
                      style: { height: "1.5rem", fontSize: "0.75rem" }
                    }
                  ),
                  isPincodeLoading("vendor") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                ] }),
                errors.pincode && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.pincode })
              ] }),
              /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.country, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "Country" }),
                /* @__PURE__ */ jsx(
                  CustomSelect,
                  {
                    placeholder: "Select Country",
                    value: vendor.country?.iso2 || "",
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
                    value: vendor.state?.iso2 || "",
                    isReadOnly,
                    isDisabled: !vendor.country || isReadOnly,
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
              /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(vendor.country), isInvalid: errors.city, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { children: "City" }),
                /* @__PURE__ */ jsx(
                  CustomSelect,
                  {
                    placeholder: "Select City",
                    value: vendor.city?.id || "",
                    isReadOnly,
                    isDisabled: !vendor.state || isReadOnly || isIndia(vendor.country) && cities.length === 0,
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
                    value: vendor.email,
                    isReadOnly,
                    onChange: (e) => {
                      setVendor({
                        ...vendor,
                        email: e.target.value
                      });
                      if (errors.email) {
                        setErrors({ ...errors, email: "" });
                      }
                    },
                    collection: "vendor",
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
                    value: vendor.website,
                    isReadOnly,
                    onChange: (e) => setVendor({
                      ...vendor,
                      website: e.target.value
                    }),
                    collection: "vendor",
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
                    value: vendor.pan,
                    isReadOnly,
                    onChange: (e) => setVendor({
                      ...vendor,
                      pan: e.target.value
                    }),
                    collection: "vendor",
                    validationField: "pan",
                    validationValue: vendor.pan,
                    objectId: id,
                    style: { height: "1.5rem", fontSize: "0.75rem" }
                  }
                ),
                errors.pan && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.pan })
              ] })
            ]
          }
        ) }),
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 4 }, mt: 4, spacing: 4, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.concernPersonName, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Name" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Name",
                value: vendor.concernPersonName,
                isReadOnly,
                onChange: (e) => {
                  setVendor({
                    ...vendor,
                    concernPersonName: e.target.value
                  });
                  if (errors.concernPersonName) {
                    setErrors({ ...errors, concernPersonName: "" });
                  }
                },
                collection: "vendor",
                validationField: "concernPersonName",
                validationValue: vendor.concernPersonName,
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
                value: vendor.concernPersonPhoneNo,
                isReadOnly,
                onChange: (e) => {
                  const val = e.target.value.replace(/[^0-9+\s]/g, "");
                  if (val.length <= 15) {
                    setVendor({
                      ...vendor,
                      concernPersonPhoneNo: val
                    });
                    if (errors.concernPersonPhoneNo) {
                      setErrors({ ...errors, concernPersonPhoneNo: "" });
                    }
                  }
                },
                collection: "vendor",
                validationField: "concernPersonPhoneNo",
                validationValue: vendor.concernPersonPhoneNo,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.concernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.concernPersonPhoneNo })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.concernPersonEmail, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Email" }),
            /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter Concern Person Email",
                type: "email",
                value: vendor.concernPersonEmail,
                isReadOnly,
                onChange: (e) => {
                  setVendor({
                    ...vendor,
                    concernPersonEmail: e.target.value
                  });
                  if (errors.concernPersonEmail) {
                    setErrors({ ...errors, concernPersonEmail: "" });
                  }
                },
                collection: "vendor",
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
                value: vendor.paymentTerms,
                isReadOnly,
                onChange: (e) => setVendor({
                  ...vendor,
                  paymentTerms: e.target.value
                }),
                collection: "vendor",
                validationField: "paymentTerms",
                validationValue: vendor.paymentTerms,
                objectId: id,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ),
            errors.paymentTerms && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.paymentTerms })
          ] }),
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.machineId, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { children: "Machine" }),
            /* @__PURE__ */ jsx(
              CustomSelect,
              {
                placeholder: "Select Machine",
                value: vendor.machineId || "",
                isReadOnly,
                isDisabled: isReadOnly,
                onChange: (e) => setVendor({
                  ...vendor,
                  machineId: e.target.value || ""
                }),
                children: machines?.map((m) => /* @__PURE__ */ jsx("option", { value: m._id, children: m.machineName }, m._id))
              }
            ),
            errors.machineId && /* @__PURE__ */ jsx(FormErrorMessage, { children: errors.machineId })
          ] }),
          /* @__PURE__ */ jsx(
            StatusSelect,
            {
              formData: vendor,
              setFormData: setVendor,
              errors,
              isReadOnly
            }
          ),
          id && /* @__PURE__ */ jsx(
            CreatedInfoFields,
            {
              createdAt: vendor.createdAt,
              createdBy: vendor.createdBy,
              colSpan: 2
            }
          )
        ] }) })
      ] }),
      /* @__PURE__ */ jsx(ButtonsLayout, { children: !isReadOnly ? /* @__PURE__ */ jsxs(Fragment, { children: [
        /* @__PURE__ */ jsx(
          CustomButton,
          {
            onClick: handleSubmit,
            isLoading: loading,
            isDisabled: id ? !isDirty : false,
            style: { height: "1.5rem", fontSize: "0.75rem" },
            children: id ? "Update Vendor" : "Create Vendor +"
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
  ] });
}
