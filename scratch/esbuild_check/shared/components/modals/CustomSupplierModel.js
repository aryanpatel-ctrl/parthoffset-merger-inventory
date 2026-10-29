import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { supplierService } from "../../../api/services";
import { useEffect, useState, useCallback } from "react";
import {
  Box,
  Flex,
  FormControl,
  FormErrorMessage,
  Image,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalOverlay,
  SimpleGrid,
  Spinner,
  Text,
  InputGroup,
  InputRightElement
} from "@chakra-ui/react";
import { useCustomToast, useGSTVerification, useLocationCascade, usePincodeLookup } from "../../../hooks";
import { BiRefresh, BiCheck } from "react-icons/bi";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSelect from "../forms/CustomSelect";
import StatusSelect from "../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../forms/CustomButton";
const isIndia = (country) => country?.iso2 === "IN" || country?.name === "India";
const ITEM_TYPE_OPTIONS = [
  { key: "paper", label: "Paper" },
  { key: "ink", label: "Ink & Chemicals" },
  { key: "films", label: "Films" },
  { key: "packing", label: "Packing Material" },
  { key: "other", label: "Other" }
];
export default function CustomSupplierModel({ isOpen, onClose, onSuccess }) {
  const initialSupplier = {
    supplierCode: "",
    supplierName: "",
    mailingName: "",
    phoneNo: "",
    officeAddress: "",
    gstNo: "",
    pan: "",
    pincode: "",
    email: "",
    website: "",
    concernPersonName: "",
    concernPersonPhoneNo: "",
    concernPersonEmail: "",
    paymentTerms: "",
    country: { name: "India", iso2: "IN" },
    itemTypes: [],
    status: "1"
  };
  const [supplier, setSupplier] = useState(initialSupplier);
  const [errors, setErrors] = useState({});
  const [isDetailsVisible, setIsDetailsVisible] = useState(false);
  const { showSuccess, showError } = useCustomToast();
  const {
    countries,
    states,
    cities,
    setCities
  } = useLocationCascade({
    selectedCountry: supplier.country,
    selectedState: supplier.state,
    onCountryChange: (country) => setSupplier((prev) => ({ ...prev, country, state: null, city: null })),
    onStateChange: (state) => setSupplier((prev) => ({ ...prev, state, city: null })),
    onCityChange: (city) => setSupplier((prev) => ({ ...prev, city }))
  });
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
  const handleGSTSuccess = useCallback((gstData, extractedData) => {
    const { legalName, tradeName, address, pincode, district } = extractedData;
    setSupplier((prev) => ({
      ...prev,
      supplierName: legalName || prev.supplierName,
      mailingName: tradeName || legalName || prev.mailingName,
      officeAddress: address || prev.officeAddress,
      dist: district || prev.dist,
      pincode: pincode || prev.pincode,
      pan: supplier.gstNo?.substring(2, 12) || prev.pan
    }));
    showSuccess("Verified", "GST Verified Successfully!");
    setIsDetailsVisible(true);
  }, [supplier.gstNo, showSuccess]);
  const {
    captchaData,
    captchaInput,
    setCaptchaInput,
    isVerifying,
    isCaptchaLoading,
    fetchCaptcha,
    verifyGST: handleVerifyGST,
    handleSkip: gstSkip,
    reset: resetGST
  } = useGSTVerification({
    gstNo: supplier.gstNo,
    onSuccess: handleGSTSuccess,
    onError: (msg) => showError("Error", msg),
    autoFillLocation: false
    // Supplier doesn't auto-fill location
  });
  const handleSkip = () => {
    gstSkip();
    setIsDetailsVisible(true);
  };
  useEffect(() => {
    if (isOpen) {
      if (!supplier.supplierCode) {
        supplierService.getNextCode().then((res) => {
          const nextCode = res?.data?.data?.supplierCode || res?.data?.supplierCode;
          if (nextCode) {
            setSupplier((prev) => ({ ...prev, supplierCode: nextCode }));
          }
        }).catch(() => {
        });
      }
      if (!isDetailsVisible) {
        fetchCaptcha();
      }
    }
  }, [isOpen, isDetailsVisible, fetchCaptcha]);
  const validate = () => {
    let newErrors = {};
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{3,}$/;
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
    const supplierCode = String(supplier.supplierCode || "").trim();
    const supplierName = String(supplier.supplierName || "").trim();
    const mailingName = String(supplier.mailingName || "").trim();
    const phoneNo = String(supplier.phoneNo || "").trim();
    const officeAddress = String(supplier.officeAddress || "").trim();
    const pincode = String(supplier.pincode || "").trim();
    const pan = String(supplier.pan || "").trim();
    const gstNo = String(supplier.gstNo || "").trim();
    const concernPersonName = String(supplier.concernPersonName || "").trim();
    const concernPersonPhoneNo = String(supplier.concernPersonPhoneNo || "").trim();
    const paymentTerms = String(supplier.paymentTerms || "").trim();
    const email = String(supplier.email || "").trim();
    const concernPersonEmail = String(supplier.concernPersonEmail || "").trim();
    const website = String(supplier.website || "").trim();
    if (!supplierCode) {
      newErrors.supplierCode = "Supplier ID is required.";
    } else if (supplierCode.length < 3) {
      newErrors.supplierCode = "Minimum 3 characters required";
    } else if (supplierCode.length > 15) {
      newErrors.supplierCode = "Maximum 15 characters allowed";
    } else if (!/^[a-zA-Z0-9]*$/.test(supplierCode)) {
      newErrors.supplierCode = "Only alphanumeric allowed";
    }
    if (!supplierName) {
      newErrors.supplierName = "Supplier Name is required.";
    } else if (supplierName.length < 1) {
      newErrors.supplierName = "Minimum 1 character required.";
    } else if (supplierName.length > 50) {
      newErrors.supplierName = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(supplierName)) {
      newErrors.supplierName = "Emojis are not allowed.";
    }
    if (!mailingName) {
      newErrors.mailingName = "Mailing Name is required.";
    }
    if (!phoneNo) {
      newErrors.phoneNo = "Phone No. is required.";
    }
    if (!officeAddress) {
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
    if (!concernPersonName) {
      newErrors.concernPersonName = "Concern Person Name is required.";
    } else if (!nameRegex.test(concernPersonName)) {
      newErrors.concernPersonName = "Concern Person Name should not allow symbols and numbers.";
    }
    if (!concernPersonPhoneNo) {
      newErrors.concernPersonPhoneNo = "Concern Person Phone No is required.";
    }
    if (!paymentTerms) {
      newErrors.paymentTerms = "Payment Terms is required.";
    } else if (paymentTerms.length < 3) {
      newErrors.paymentTerms = "Minimum 3 characters required";
    } else if (paymentTerms.length > 50) {
      newErrors.paymentTerms = "Maximum 50 characters allowed";
    }
    if (!email) {
      newErrors.email = "Email is required.";
    } else if (!emailRegex.test(email)) {
      newErrors.email = "Please enter a valid email address.";
    }
    if (!concernPersonEmail) {
      newErrors.concernPersonEmail = "Concern Person Email is required.";
    } else if (!emailRegex.test(concernPersonEmail)) {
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
    if (!supplier.itemTypes || supplier.itemTypes.length === 0) {
      newErrors.itemType = "Item Type is required.";
    }
    if (!supplier.status) {
      newErrors.status = "Status is required.";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };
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
  const handleClose = useCallback(() => {
    setSupplier(initialSupplier);
    setErrors({});
    setIsDetailsVisible(false);
    resetGST();
    onClose();
  }, [onClose, resetGST]);
  const create = async () => {
    if (!validate()) return;
    const response = await supplierService.create(supplier);
    if (response.status == true) {
      handleClose();
      onSuccess();
    } else {
      showError("Error", response.message || "Failed to create supplier.");
    }
  };
  return /* @__PURE__ */ jsx(Fragment, { children: /* @__PURE__ */ jsxs(Modal, { isOpen, onClose: handleClose, size: "5xl", isCentered: true, closeOnOverlayClick: false, children: [
    /* @__PURE__ */ jsx(ModalOverlay, {}),
    /* @__PURE__ */ jsxs(ModalContent, { p: 0, top: 0, maxH: "90vh", children: [
      /* @__PURE__ */ jsx(ModalHeader, { fontSize: "sm", py: 2, children: "Add New Supplier" }),
      /* @__PURE__ */ jsx(ModalCloseButton, {}),
      /* @__PURE__ */ jsx(ModalBody, { overflowY: "auto", pt: 0, children: /* @__PURE__ */ jsxs(FormLayout, { children: [
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 3 }, spacingX: 4, spacingY: 2, w: "100%", children: [
          /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.gstNo, children: [
            /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "GST No" }),
            /* @__PURE__ */ jsx(Flex, { h: { md: "3.5rem" }, align: "center", children: /* @__PURE__ */ jsx(
              CustomInput,
              {
                placeholder: "Enter GST No",
                value: supplier.gstNo,
                isReadOnly: false,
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
                  if (!captchaData && !isDetailsVisible) {
                    fetchCaptcha();
                  }
                },
                collection: "supplier",
                validationField: "gstNo",
                validationValue: supplier.gstNo,
                style: { height: "1.5rem", fontSize: "0.75rem" }
              }
            ) }),
            errors.gstNo && /* @__PURE__ */ jsx(Text, { color: "red", fontSize: "12px", mt: "-14px", children: errors.gstNo })
          ] }),
          !isDetailsVisible && /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.captchaInput, children: [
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
          /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 4 }, spacingX: 4, spacingY: 2, w: "100%", children: [
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.supplierCode, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Supplier ID" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Auto-generated Supplier ID",
                  value: supplier.supplierCode,
                  isReadOnly: true,
                  isDisabled: true,
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  collection: "supplier",
                  validationField: "supplierCode",
                  validationValue: supplier.supplierCode
                }
              ),
              errors.supplierCode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.supplierCode })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.supplierName, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Supplier Name" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Supplier Name",
                  value: supplier.supplierName,
                  onChange: (e) => {
                    const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                    if (val.length <= 150) {
                      setSupplier({
                        ...supplier,
                        supplierName: val
                      });
                    }
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  collection: "supplier",
                  validationField: "supplierName",
                  validationValue: supplier.supplierName,
                  maxLength: 150
                }
              ),
              errors.supplierName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.supplierName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.mailingName, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Mailing Name" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Mailing Name",
                  value: supplier.mailingName,
                  onChange: (e) => {
                    const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                    if (val.length <= 150) {
                      setSupplier({
                        ...supplier,
                        mailingName: val
                      });
                    }
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  collection: "supplier",
                  validationField: "mailingName",
                  validationValue: supplier.mailingName,
                  maxLength: 150
                }
              ),
              errors.mailingName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.mailingName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.phoneNo, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Phone No." }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Phone No.",
                  value: supplier.phoneNo,
                  type: "text",
                  maxLength: 15,
                  onChange: (e) => {
                    setSupplier({
                      ...supplier,
                      phoneNo: e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15)
                    });
                  },
                  style: { height: "1.5rem", fontSize: "0.75rem" },
                  collection: "supplier",
                  validationField: "phoneNo",
                  validationValue: supplier.phoneNo
                }
              ),
              errors.phoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.phoneNo })
            ] })
          ] }) }),
          /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(
            SimpleGrid,
            {
              columns: { base: 1, md: 3 },
              mt: 2,
              spacingX: 4,
              spacingY: 2,
              w: "100%",
              children: [
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.officeAddress, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Office Address" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Office Address",
                      as: "textarea",
                      value: supplier.officeAddress,
                      onChange: (e) => {
                        const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                        if (val.length <= 500) {
                          setSupplier({
                            ...supplier,
                            officeAddress: val
                          });
                        }
                      },
                      style: { minHeight: "2.5rem", fontSize: "0.75rem" },
                      collection: "supplier",
                      validationField: "officeAddress",
                      validationValue: supplier.officeAddress,
                      maxLength: 500
                    }
                  ),
                  errors.officeAddress && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.officeAddress })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Factory Address" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Factory Address",
                      as: "textarea",
                      value: supplier.factoryAddress,
                      onChange: (e) => {
                        const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                        if (val.length <= 500) {
                          setSupplier({
                            ...supplier,
                            factoryAddress: val
                          });
                        }
                      },
                      style: { minHeight: "2.5rem", fontSize: "0.75rem" },
                      collection: "supplier",
                      maxLength: 500
                    }
                  )
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Address" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Address",
                      as: "textarea",
                      value: supplier.address,
                      onChange: (e) => {
                        const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                        if (val.length <= 500) {
                          setSupplier({
                            ...supplier,
                            address: val
                          });
                        }
                      },
                      style: { minHeight: "2.5rem", fontSize: "0.75rem" },
                      collection: "supplier",
                      maxLength: 500
                    }
                  )
                ] })
              ]
            }
          ) }),
          /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(
            SimpleGrid,
            {
              columns: { base: 1, md: 4 },
              mt: 2,
              spacingX: 4,
              spacingY: 2,
              w: "100%",
              children: [
                /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(supplier.country), isInvalid: errors.pincode, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Pincode" }),
                  /* @__PURE__ */ jsxs(InputGroup, { children: [
                    /* @__PURE__ */ jsx(
                      CustomInput,
                      {
                        placeholder: "Enter Pincode",
                        style: { height: "1.5rem", fontSize: "0.75rem" },
                        value: supplier.pincode || "",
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
                            onSuccess: ({ state, district, cities: pincodeCities }) => {
                              const indiaCountry = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                              setSupplier((prev) => ({
                                ...prev,
                                country: indiaCountry,
                                state: state || prev.state,
                                dist: district || "",
                                city: null
                              }));
                              setCities(pincodeCities || []);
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
                        maxLength: 6
                      }
                    ),
                    isPincodeLoading("supplier") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                  ] }),
                  errors.pincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.pincode })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.country, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Country" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select Country",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.country?.iso2 || "",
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
                  errors.country && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.country })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.state, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "State" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select State",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.state?.iso2 || "",
                      isDisabled: !supplier.country,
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
                  errors.state && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.state })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(supplier.country), isInvalid: errors.city, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "City" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select City",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.city?.id || "",
                      isDisabled: !supplier.state || isIndia(supplier.country) && cities.length === 0,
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
                  errors.city && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.city })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.email, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Email" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Email",
                      type: "email",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.email,
                      onChange: (e) => {
                        setSupplier({
                          ...supplier,
                          email: e.target.value
                        });
                        if (errors.email) {
                          setErrors({ ...errors, email: "" });
                        }
                      },
                      collection: "supplier"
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
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.website,
                      onChange: (e) => setSupplier({
                        ...supplier,
                        website: e.target.value
                      }),
                      collection: "supplier"
                    }
                  ),
                  errors.website && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.website })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.pan, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "PAN" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Auto-generated from GST",
                      value: supplier.pan,
                      isReadOnly: true,
                      style: { height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f0f0f0", cursor: "not-allowed" },
                      collection: "supplier",
                      validationField: "pan",
                      validationValue: supplier.pan
                    }
                  ),
                  errors.pan && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.pan })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonName, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Name" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Concern Person Name",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.concernPersonName,
                      onChange: (e) => {
                        const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                        if (val.length <= 150) {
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
                      maxLength: 150
                    }
                  ),
                  errors.concernPersonName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonName })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonPhoneNo, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Phone No" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Concern Person Phone No",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.concernPersonPhoneNo,
                      type: "text",
                      maxLength: 15,
                      onChange: (e) => {
                        setSupplier({
                          ...supplier,
                          concernPersonPhoneNo: e.target.value.replace(/[^0-9+ ]/g, "").slice(0, 15)
                        });
                        if (errors.concernPersonPhoneNo) {
                          setErrors({ ...errors, concernPersonPhoneNo: "" });
                        }
                      },
                      collection: "supplier",
                      validationField: "concernPersonPhoneNo",
                      validationValue: supplier.concernPersonPhoneNo
                    }
                  ),
                  errors.concernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonPhoneNo })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonEmail, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Concern Person Email" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Concern Person Email",
                      type: "email",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.concernPersonEmail,
                      onChange: (e) => {
                        setSupplier({
                          ...supplier,
                          concernPersonEmail: e.target.value
                        });
                        if (errors.concernPersonEmail) {
                          setErrors({ ...errors, concernPersonEmail: "" });
                        }
                      },
                      collection: "supplier"
                    }
                  ),
                  errors.concernPersonEmail && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonEmail })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.paymentTerms, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Payment Terms" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Payment Terms",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.paymentTerms,
                      onChange: (e) => {
                        const val = e.target.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
                        if (val.length <= 150) {
                          setSupplier({
                            ...supplier,
                            paymentTerms: val
                          });
                        }
                      },
                      collection: "supplier",
                      validationField: "paymentTerms",
                      validationValue: supplier.paymentTerms,
                      maxLength: 150
                    }
                  ),
                  errors.paymentTerms && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.paymentTerms })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.itemType, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Item Type Supplied" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select Item Type",
                      style: { height: "1.5rem", fontSize: "0.75rem" },
                      value: supplier.itemTypes?.[0] || "",
                      onChange: (e) => {
                        setSupplier({
                          ...supplier,
                          itemTypes: e.target.value ? [e.target.value] : []
                        });
                      },
                      children: ITEM_TYPE_OPTIONS.map((item) => /* @__PURE__ */ jsx("option", { value: item.key, children: item.label }, item.key))
                    }
                  ),
                  errors.itemType && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.itemType })
                ] }),
                /* @__PURE__ */ jsx(
                  StatusSelect,
                  {
                    formData: supplier,
                    setFormData: setSupplier,
                    errors
                  }
                )
              ]
            }
          ) }),
          /* @__PURE__ */ jsxs(ButtonsLayout, { children: [
            /* @__PURE__ */ jsx(CustomButton, { onClick: create, style: { height: "1.5rem", fontSize: "0.75rem" }, children: "Create Supplier" }),
            /* @__PURE__ */ jsx(CustomButton, { designType: 3, ml: 3, onClick: handleClose, style: { height: "1.5rem", fontSize: "0.75rem" }, children: "Cancel" })
          ] })
        ] })
      ] }) })
    ] })
  ] }) });
}
