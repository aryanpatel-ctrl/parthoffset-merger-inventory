import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { vendorService, machineService } from "../../../api/services";
import { useEffect, useState, useCallback } from "react";
import {
  FormControl,
  FormErrorMessage,
  Modal,
  ModalContent,
  ModalHeader,
  ModalOverlay,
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
export default function CustomVendorModel({ isOpen, onClose, onSuccess }) {
  const [vendor, setVendor] = useState({
    status: "1",
    country: { name: "India", iso2: "IN" }
  });
  const [errors, setErrors] = useState({});
  const [machines, setMachines] = useState([]);
  const [isDetailsVisible, setIsDetailsVisible] = useState(false);
  const { showSuccess, showError } = useCustomToast();
  const {
    countries,
    states,
    cities,
    setCities
  } = useLocationCascade({
    selectedCountry: vendor.country,
    selectedState: vendor.state,
    onCountryChange: (country) => setVendor((prev) => ({ ...prev, country, state: null, city: null })),
    onStateChange: (state) => setVendor((prev) => ({ ...prev, state, city: null })),
    onCityChange: (city) => setVendor((prev) => ({ ...prev, city }))
  });
  const { isPincodeLoading, handlePincodeChange } = usePincodeLookup();
  const handleGSTSuccess = useCallback((gstData, extractedData) => {
    const { legalName, tradeName, address, pincode } = extractedData;
    setVendor((prev) => ({
      ...prev,
      vendorName: legalName || prev.vendorName,
      mailingName: tradeName || legalName || prev.mailingName,
      officeAddress: address || prev.officeAddress,
      pincode: pincode || prev.pincode,
      pan: vendor.gstNo?.substring(2, 12) || prev.pan
    }));
    showSuccess("Verified", "GST Verified Successfully!");
    setIsDetailsVisible(true);
  }, [vendor.gstNo, showSuccess]);
  const {
    captchaData,
    captchaInput,
    setCaptchaInput,
    isVerifying,
    isCaptchaLoading,
    fetchCaptcha,
    verifyGST: handleVerifyGST,
    handleSkip: gstSkip
  } = useGSTVerification({
    gstNo: vendor.gstNo,
    onSuccess: handleGSTSuccess,
    onError: (msg) => showError("Error", msg),
    autoFillLocation: false
    // Vendor doesn't auto-fill location
  });
  const handleSkip = () => {
    gstSkip();
    setIsDetailsVisible(true);
  };
  useEffect(() => {
    if (isOpen) {
      if (!vendor.vendorCode) {
        vendorService.getNextCode().then((res) => {
          const nextCode = res?.data?.data?.vendorCode || res?.data?.vendorCode;
          if (nextCode) {
            setVendor((prev) => ({ ...prev, vendorCode: nextCode }));
          }
        }).catch(() => {
        });
      }
      if (!isDetailsVisible) {
        fetchCaptcha();
      }
      machineService.getAll({ status: 1, limit: 1e3 }).then((res) => {
        if (res.status === true) {
          const list = res.data?.data || res.data || [];
          setMachines(list);
        }
      }).catch((err) => console.error("Error fetching machines:", err));
    }
  }, [isOpen, isDetailsVisible, fetchCaptcha]);
  const validate = () => {
    let newErrors = {};
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const emailRegex = /^[a-zA-Z0-9._%+!-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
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
    if (!vendorCode) {
      newErrors.vendorCode = "Vendor ID is required.";
    }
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
    if (concernPersonName && !nameRegex.test(concernPersonName)) {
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
    setVendor((prev) => ({
      ...prev,
      ...updates
    }));
  };
  const create = async () => {
    if (!validate()) return;
    try {
      const response = await vendorService.create(vendor);
      if (response.status === true) {
        setVendor({ status: "1" });
        setErrors({});
        setIsDetailsVisible(false);
        onClose();
        if (onSuccess) onSuccess();
      } else {
        const errorMsg = typeof response.message === "string" ? response.message : JSON.stringify(response.message || "Failed to create vendor.");
        showError("Error", errorMsg);
      }
    } catch (error) {
      console.error("Error creating vendor:", error);
      showError("Error", "An error occurred while creating the vendor.");
    }
  };
  return /* @__PURE__ */ jsx(Fragment, { children: /* @__PURE__ */ jsxs(Modal, { isOpen, onClose, size: "5xl", closeOnOverlayClick: false, children: [
    /* @__PURE__ */ jsx(ModalOverlay, {}),
    /* @__PURE__ */ jsxs(ModalContent, { p: 0, children: [
      /* @__PURE__ */ jsx(ModalHeader, { fontSize: "md", children: "Add New Vendor" }),
      /* @__PURE__ */ jsxs(FormLayout, { children: [
        /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(
          SimpleGrid,
          {
            columns: { base: 1, md: 3 },
            spacingX: 4,
            spacingY: 2,
            w: "100%",
            children: [
              /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.gstNo, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "GST No" }),
                /* @__PURE__ */ jsx(Flex, { h: { md: "3.5rem" }, align: "center", children: /* @__PURE__ */ jsx(
                  CustomInput,
                  {
                    placeholder: "Enter GST No",
                    value: vendor.gstNo,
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
                      if (!captchaData && !isDetailsVisible) {
                        fetchCaptcha();
                      }
                    },
                    collection: "vendor",
                    validationField: "gstNo",
                    validationValue: vendor.gstNo,
                    style: { height: "1.5rem", fontSize: "0.75rem" }
                  }
                ) }),
                errors.gstNo && /* @__PURE__ */ jsx(Text, { color: "red", fontSize: "12px", mt: "-14px", children: errors.gstNo })
              ] }),
              !isDetailsVisible && /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.captchaInput, children: [
                /* @__PURE__ */ jsx(CustomFormLabel, { mb: 0, fontSize: "0.7rem", fontWeight: "bold", children: "Captcha" }),
                /* @__PURE__ */ jsxs(Flex, { align: "center", gap: 2, h: { md: "3.5rem" }, children: [
                  /* @__PURE__ */ jsx(
                    Box,
                    {
                      bg: "white",
                      p: 1,
                      borderRadius: "md",
                      border: "1px solid #E2E8F0",
                      minW: "130px",
                      h: "3.2rem",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      children: isCaptchaLoading ? /* @__PURE__ */ jsx(Spinner, { size: "sm", color: "blue.500" }) : captchaData?.image ? /* @__PURE__ */ jsx(
                        Image,
                        {
                          src: captchaData.image,
                          alt: "captcha",
                          h: "3rem",
                          w: "auto"
                        }
                      ) : /* @__PURE__ */ jsx(Text, { fontSize: "xs", color: "gray.500", children: "No Captcha" })
                    }
                  ),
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
            ]
          }
        ) }),
        isDetailsVisible && /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(SectionLayout, { children: /* @__PURE__ */ jsxs(SimpleGrid, { columns: { base: 1, md: 4 }, spacing: 4, w: "100%", children: [
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.vendorCode, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Vendor ID" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Auto-generated Vendor ID",
                  value: vendor.vendorCode,
                  isReadOnly: true,
                  isDisabled: true,
                  collection: "vendor",
                  validationField: "vendorCode",
                  validationValue: vendor.vendorCode
                }
              ),
              errors.vendorCode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.vendorCode })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.vendorName, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Vendor Name" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Vendor Name",
                  value: vendor.vendorName,
                  onChange: (e) => setVendor({
                    ...vendor,
                    vendorName: e.target.value
                  }),
                  collection: "vendor",
                  validationField: "vendorName",
                  validationValue: vendor.vendorName
                }
              ),
              errors.vendorName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.vendorName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.mailingName, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Mailing Name" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Mailing Name",
                  value: vendor.mailingName,
                  onChange: (e) => setVendor({
                    ...vendor,
                    mailingName: e.target.value
                  }),
                  collection: "vendor",
                  validationField: "mailingName",
                  validationValue: vendor.mailingName
                }
              ),
              errors.mailingName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.mailingName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.phoneNo, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Phone No." }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Phone No.",
                  value: vendor.phoneNo,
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
                  validationValue: vendor.phoneNo
                }
              ),
              errors.phoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.phoneNo })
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
                      value: vendor.officeAddress,
                      onChange: (e) => setVendor({
                        ...vendor,
                        officeAddress: e.target.value
                      }),
                      collection: "vendor"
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
                      value: vendor.factoryAddress,
                      onChange: (e) => setVendor({
                        ...vendor,
                        factoryAddress: e.target.value
                      }),
                      collection: "vendor"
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
                      onChange: (e) => setVendor({
                        ...vendor,
                        address: e.target.value
                      }),
                      collection: "vendor",
                      validationField: "address",
                      validationValue: vendor.address
                    }
                  ),
                  errors.address && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.address })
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
                        value: vendor.pincode || "",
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
                            onSuccess: ({ state, district, cities: pincodeCities }) => {
                              const indiaCountry = countries.find((c) => isIndia(c)) || { name: "India", iso2: "IN" };
                              setVendor((prev) => ({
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
                        collection: "vendor",
                        validationField: "pincode",
                        validationValue: vendor.pincode,
                        maxLength: 6
                      }
                    ),
                    isPincodeLoading("vendor") && /* @__PURE__ */ jsx(InputRightElement, { h: "100%", pr: 2, children: /* @__PURE__ */ jsx(Spinner, { size: "xs", color: "blue.500" }) })
                  ] }),
                  errors.pincode && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.pincode })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.country, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "Country" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select Country",
                      value: vendor.country?.iso2 || "",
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
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "State" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select State",
                      value: vendor.state?.iso2 || "",
                      isDisabled: !vendor.country,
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
                /* @__PURE__ */ jsxs(FormControl, { isRequired: isIndia(vendor.country), isInvalid: errors.city, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "City" }),
                  /* @__PURE__ */ jsx(
                    CustomSelect,
                    {
                      placeholder: "Select City",
                      value: vendor.city?.id || "",
                      isDisabled: !vendor.state || isIndia(vendor.country) && cities.length === 0,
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
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "Email" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Email",
                      type: "email",
                      value: vendor.email,
                      onChange: (e) => {
                        setVendor({
                          ...vendor,
                          email: e.target.value
                        });
                        if (errors.email) {
                          setErrors({ ...errors, email: "" });
                        }
                      },
                      collection: "vendor"
                    }
                  ),
                  errors.email && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.email })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.website, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "Website" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter Website (e.g., https://example.com)",
                      type: "url",
                      value: vendor.website,
                      onChange: (e) => setVendor({
                        ...vendor,
                        website: e.target.value
                      }),
                      collection: "vendor"
                    }
                  ),
                  errors.website && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.website })
                ] }),
                /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.pan, children: [
                  /* @__PURE__ */ jsx(CustomFormLabel, { children: "PAN" }),
                  /* @__PURE__ */ jsx(
                    CustomInput,
                    {
                      placeholder: "Enter PAN",
                      value: vendor.pan,
                      onChange: (e) => setVendor({
                        ...vendor,
                        pan: e.target.value
                      }),
                      collection: "vendor",
                      validationField: "pan",
                      validationValue: vendor.pan
                    }
                  ),
                  errors.pan && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.pan })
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
                  onChange: (e) => {
                    const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                    setVendor({
                      ...vendor,
                      concernPersonName: val
                    });
                    if (errors.concernPersonName) {
                      setErrors({ ...errors, concernPersonName: "" });
                    }
                  },
                  collection: "vendor",
                  validationField: "concernPersonName",
                  validationValue: vendor.concernPersonName
                }
              ),
              errors.concernPersonName && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonName })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.concernPersonPhoneNo, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Phone No" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Concern Person Phone No",
                  value: vendor.concernPersonPhoneNo,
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
                  validationValue: vendor.concernPersonPhoneNo
                }
              ),
              errors.concernPersonPhoneNo && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonPhoneNo })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.concernPersonEmail, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Concern Person Email" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Concern Person Email",
                  type: "email",
                  value: vendor.concernPersonEmail,
                  onChange: (e) => {
                    setVendor({
                      ...vendor,
                      concernPersonEmail: e.target.value
                    });
                    if (errors.concernPersonEmail) {
                      setErrors({ ...errors, concernPersonEmail: "" });
                    }
                  },
                  collection: "vendor"
                }
              ),
              errors.concernPersonEmail && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.concernPersonEmail })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isRequired: true, isInvalid: errors.paymentTerms, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Payment Terms" }),
              /* @__PURE__ */ jsx(
                CustomInput,
                {
                  placeholder: "Enter Payment Terms",
                  value: vendor.paymentTerms,
                  onChange: (e) => setVendor({
                    ...vendor,
                    paymentTerms: e.target.value
                  }),
                  collection: "vendor",
                  validationField: "paymentTerms",
                  validationValue: vendor.paymentTerms
                }
              ),
              errors.paymentTerms && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.paymentTerms })
            ] }),
            /* @__PURE__ */ jsxs(FormControl, { isInvalid: errors.machineId, children: [
              /* @__PURE__ */ jsx(CustomFormLabel, { children: "Machine" }),
              /* @__PURE__ */ jsx(
                CustomSelect,
                {
                  placeholder: "Select Machine",
                  value: vendor.machineId || "",
                  onChange: (e) => setVendor({
                    ...vendor,
                    machineId: e.target.value || ""
                  }),
                  children: machines?.map((m) => /* @__PURE__ */ jsx("option", { value: m._id, children: m.machineName }, m._id))
                }
              ),
              errors.machineId && /* @__PURE__ */ jsx(FormErrorMessage, { mt: 0, fontSize: "12px", lineHeight: "short", color: "red", children: errors.machineId })
            ] }),
            /* @__PURE__ */ jsx(
              StatusSelect,
              {
                formData: vendor,
                setFormData: setVendor,
                errors
              }
            )
          ] }) })
        ] }),
        /* @__PURE__ */ jsxs(ButtonsLayout, { children: [
          /* @__PURE__ */ jsx(
            CustomButton,
            {
              onClick: create,
              size: "sm",
              style: { height: "1.75rem", fontSize: "0.75rem", minWidth: "100px" },
              children: "Create Vendor +"
            }
          ),
          /* @__PURE__ */ jsx(
            CustomButton,
            {
              designType: 3,
              ml: 3,
              onClick: onClose,
              size: "sm",
              style: { height: "1.75rem", fontSize: "0.75rem", minWidth: "80px" },
              children: "Cancel"
            }
          )
        ] })
      ] })
    ] })
  ] }) });
}
