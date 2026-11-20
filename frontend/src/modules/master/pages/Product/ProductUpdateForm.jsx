import { productService, categoryService, clientService } from "../../../../api/services";
import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, HStack } from "@chakra-ui/react";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomCategoryModel from "../../../../shared/components/modals/CustomCategoryModel";
import CustomClientModel from "../../../../shared/components/modals/CustomClientModel";
import { RateGsmChangeReasonModal } from "../../../../shared/components/modals";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { clearCacheByEndpoint } from "../../../../hooks/useDropdownData";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import { getCategoryCodePreview } from "../Category/CategoryUpdateForm";
 
 
export default function ProductUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  const [product, setProduct] = useState({
    productCode: "",
    categoryLabel: "",
    gsm: "",
    status: "1",
  });
  const [categories, setCategories] = useState([]);
  const [clients, setClients] = useState([]);
  const [isCategoryOpen, setIsCategoryOpen] = useState(false);
  const [isClientOpen, setIsClientOpen] = useState(false);
  const [dimensions, setDimensions] = useState({ length: "", breadth: "", height: "" });
  const [initialProduct, setInitialProduct] = useState(null);
  const [existingProducts, setExistingProducts] = useState([]);
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [isGsmModalOpen, setIsGsmModalOpen] = useState(false);
  const [rateChangeInfo, setRateChangeInfo] = useState(null);
  const [gsmChangeInfo, setGsmChangeInfo] = useState(null);
  const isClosingModalRef = useRef(false);
  const normalizeId = (field) => (field && typeof field === "object" && field._id ? field._id : field);
  const normalizeName = (v) => (v || "").toLowerCase().replace(/\s+/g, " ").trim();
 
  const formatSizeString = (dims, catName) => {
    const isThreeDims = ["box", "catch cover"].includes((catName || "").toLowerCase().trim());
    if (isThreeDims) {
      return `${dims.length} x ${dims.breadth} x ${dims.height}`;
    }
    return `${dims.length} x ${dims.breadth}`;
  };
 
  const parseSizeString = (sizeStr) => {
    if (!sizeStr) return { length: "", breadth: "", height: "" };
    const parts = sizeStr.toLowerCase().split("x").map((s) => s.trim());
    return {
      length: parts[0] || "",
      breadth: parts[1] || "",
      height: parts[2] || "",
    };
  };
 
  const getAllCategory = async () => {
    try {
      const response = await categoryService.getAll({ limit: 10000 });
      if (response.status) {
        const respData = response.data.data.data || response.data.data || response.data || [];
 
        const uniqueCategories = [];
        const seenNames = new Set();
 
        (Array.isArray(respData) ? respData : []).forEach((cat) => {
          const nameRaw = (cat.name || "").replace(/\s+/g, " ").trim();
          const nameLower = nameRaw.toLowerCase();
 
          if (!seenNames.has(nameLower)) {
            seenNames.add(nameLower);
            uniqueCategories.push({
              ...cat,
              name: nameRaw,
            });
          }
        });
 
        const sortedCategories = uniqueCategories.sort((a, b) =>
          (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase())
        );
        setCategories(sortedCategories);
      }
    } catch (error) {
      console.error("Error fetching categories:", error);
    }
  };
 
  const getAllProducts = async () => {
    try {
      const response = await productService.getAll({ limit: 10000 });
      if (response.status) {
        const respData = response.data.data.data || response.data.data || response.data || [];
        setExistingProducts(Array.isArray(respData) ? respData : []);
      }
    } catch (error) {
      console.error("Error fetching products:", error);
    }
  };
 
  const getAllClients = async () => {
    try {
      const response = await clientService.getAll({ limit: 10000 });
      if (response.status) {
        const respData = response.data.data.data || response.data.data || response.data || [];
        const uniqueClients = [];
        const seenNames = new Set();
        (Array.isArray(respData) ? respData : []).forEach((c) => {
          const nameRaw = (c.clientName || "").trim();
          const nameLower = nameRaw.toLowerCase();
          if (!seenNames.has(nameLower)) {
            seenNames.add(nameLower);
            uniqueClients.push(c);
          }
        });
        setClients(uniqueClients.sort((a, b) => (a.clientName || "").localeCompare(b.clientName || "")));
      }
    } catch (error) {
      console.error("Error fetching clients:", error);
    }
  };
 
  useEffect(() => {
    getAllCategory();
    getAllProducts();
    getAllClients();
  }, []);
 
  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: productService.getById,
    setFormData: (data) => {
      const fetchedData = {
        ...data,
        category: normalizeId(data.category),
        categoryLabel: data.category?.name || "",
        client: normalizeId(data.client),
        clientLabel: data.client?.clientName || "",
      };
 
      setProduct(cloneDeep(fetchedData));
      setInitialProduct(cloneDeep(fetchedData));
 
      // Set initial dimensions
      const dims = parseSizeString(fetchedData.size);
      setDimensions(dims);
    },
    enabled: !!id,
  });
 
  // Update categoryName in product state when categories are loaded or product.category changes
  useEffect(() => {
    if (categories.length > 0 && product.category) {
      const selectedCat = categories.find((c) => c._id === product.category);
      if (selectedCat) {
        setProduct((prev) => ({ ...prev, categoryName: selectedCat.name }));
      }
    }
  }, [categories, product.category]);
 
  useEffect(() => {
    if (!id) {
      productService.getNextCode(product.category || "").then((res) => {
        if (res?.data?.productCode) {
          setProduct((prev) => ({ ...prev, productCode: res.data.productCode }));
        }
      }).catch((err) => console.error("Error fetching next product ID:", err));
    }
  }, [id, product.category]);
 
  const duplicateProductName = () => (value, formData) => {
    const target = normalizeName(value);
    // Always read category & client from formData (live data arg) not from outer closure
    // This prevents stale-closure bugs and ensures re-validation works every time
    const categoryTarget = formData?.category || product.category;
    const clientTarget = formData?.client || product.client;
    if (!target || !categoryTarget) return null;
    const isDuplicate = existingProducts.some((p) => {
      if (id && (p._id === id)) return false;
      const sameName = normalizeName(p.productName) === target;
      const sameCategory = normalizeId(p.category) === categoryTarget;
      const sameClient = clientTarget && p.client ? normalizeId(p.client) === clientTarget : false;
      return sameName && sameCategory && sameClient;
    });
    return isDuplicate ? "This product already exists in the selected category.\nPlease use a different product name or category." : null;
  };
 
  const validateSize = () => (value, formData) => {
    const categoryId = formData?.category || product.category;
    if (!categoryId) {
      return null;
    }
 
    const selectedCat = categories.find((c) => c._id === categoryId);
    const categoryName = selectedCat ? selectedCat.name : (formData?.categoryName || product.categoryName);
 
    const isThreeDims = ["box", "catch cover"].includes((categoryName || "").toLowerCase().trim());
 
    if (!value || typeof value !== "string" || value.trim() === "") {
      return "Size is required";
    }
 
    const parts = value.toLowerCase().split("x").map((s) => s.trim());
    const length = parts[0] || "";
    const breadth = parts[1] || "";
    const height = parts[2] || "";
 
    if (isThreeDims) {
      if (!length || !breadth || !height) {
        return "Size is required";
      }
    } else {
      if (!length || !breadth) {
        return "Size is required";
      }
    }
    return null;
  };
 
  const getCategorySuffix = (categoryObjOrId) => {
    if (!categoryObjOrId) return '';
    let selectedCat = null;
    if (typeof categoryObjOrId === 'object') {
      selectedCat = categoryObjOrId;
    } else {
      selectedCat = categories.find((c) => c._id === categoryObjOrId || c.name === categoryObjOrId);
    }
    const catName = selectedCat?.name || product?.categoryLabel || product?.categoryName || '';
    const isObjectId = typeof categoryObjOrId === 'string' && /^[0-9a-fA-F]{24}$/.test(categoryObjOrId);
    const rawCode = selectedCat?.code || (catName ? getCategoryCodePreview(catName) : (!isObjectId && typeof categoryObjOrId === 'string' ? getCategoryCodePreview(categoryObjOrId) : ''));
    if (!rawCode) return '';
    return String(rawCode).replace(/^PARC[\s-]+/i, '').trim().toUpperCase();
  };
 
  const DUPLICATE_PRODUCT_MSG = "This product already exists in the selected category.\nPlease use a different product name or category.";
 
  // Centralized validation using useFormValidation hook
  const { validate, validateSingle, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      productCode: [
        (value, formData) => {
          const code = String(value || '').trim();
          // A saved product's code never changes (it is read only on its form): only a new one's typed code is checked.
          // The code pattern itself is a setting (code_pattern.product); the server checks a typed code the same way
          if (!code || id) return null;
          let expectedSuffix = '';
          const categoryId = formData?.category || product.category;
          if (categoryId) {
            expectedSuffix = getCategorySuffix(categoryId);
          }
         
          const codeFormat = expectedSuffix ? new RegExp(`^P\\d{5}${expectedSuffix}$`, 'i') : /^P\d{5}$/i;
          if (!codeFormat.test(code)) {
             return expectedSuffix
               ? `Format must be PXXXXX${expectedSuffix} (e.g. P00001${expectedSuffix}).`
               : `Format must be PXXXXX (e.g. P00001).`;
          }
          return null;
        }
      ],
      productName: [required("Product Name is required."), maxLength(50), noEmoji(), duplicateProductName()],
      category: [required("Category is required.")],
      gsm: [
        required("GSM is required."),
        (val) => {
          const str = String(val || '').trim();
          if (!/^\d{1,3}$/.test(str)) {
            return "GSM must be a valid number with up to 3 digits.";
          }
          const num = Number(val);
          if (isNaN(num) || num <= 0) return "GSM must be a valid positive number.";
          return null;
        }
      ],
      rate: [
        (val) => {
          if (val === "" || val === null || val === undefined) return null;
          const str = String(val).trim();
          if (!/^\d+(\.\d{1,2})?$/.test(str)) {
            return "Rate must have at most 2 decimal places.";
          }
          return null;
        }
      ],
      client: [required("Client Name is required.")],
      size: [validateSize()],
      status: [required("Status is required.")],
    },
    data: product,
  });
 
  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };
 
  const isDirty = id ? !isEqual(product, initialProduct) : true;
 
  const getInitialRateNum = () => {
    if (initialProduct?.rate !== null && initialProduct?.rate !== undefined && initialProduct?.rate !== '') {
      const n = Number(initialProduct.rate);
      return isNaN(n) ? null : n;
    }
    return null;
  };
 
  const getCurrentRateNum = (val = product.rate) => {
    if (val !== null && val !== undefined && val !== '') {
      const n = Number(val);
      return isNaN(n) ? null : n;
    }
    return null;
  };
 
  const getInitialGsmNum = () => {
    if (initialProduct?.gsm !== null && initialProduct?.gsm !== undefined && initialProduct?.gsm !== '') {
      const n = Number(initialProduct.gsm);
      return isNaN(n) ? null : n;
    }
    return null;
  };
 
  const getCurrentGsmNum = (val = product.gsm) => {
    if (val !== null && val !== undefined && val !== '') {
      const n = Number(val);
      return isNaN(n) ? null : n;
    }
    return null;
  };
 
  const handleRateBlur = () => {
    if (!id || isReadOnly || isClosingModalRef.current) return;
 
    if (product.rate !== null && product.rate !== undefined && product.rate !== "") {
      const num = Number(product.rate);
      if (!isNaN(num)) {
        setProduct((prev) => ({ ...prev, rate: num.toFixed(2) }));
      }
    }
 
    const initRate = getInitialRateNum();
    const currRate = getCurrentRateNum();
    const hasInitialRate = initRate !== null && initRate > 0;
    const hasCurrentRate = currRate !== null && currRate > 0;
    const isChanged = hasInitialRate && hasCurrentRate && (initRate !== currRate);
 
    if (isChanged) {
      if (!rateChangeInfo || rateChangeInfo.confirmedForValue !== currRate) {
        setIsRateModalOpen(true);
      }
    } else {
      if (rateChangeInfo) {
        setRateChangeInfo(null);
      }
    }
  };
 
  const handleCancelRateModal = () => {
    isClosingModalRef.current = true;
    setIsRateModalOpen(false);
    setProduct((prev) => ({
      ...prev,
      rate: initialProduct?.rate !== null && initialProduct?.rate !== undefined ? initialProduct.rate : "",
    }));
    setRateChangeInfo(null);
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };
 
  const handleConfirmRateModal = (data) => {
    isClosingModalRef.current = true;
    setIsRateModalOpen(false);
    setRateChangeInfo({
      reason: data.reason,
      effectiveDate: data.effectiveDate,
      confirmedForValue: getCurrentRateNum(),
    });
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };
 
  const handleGsmBlur = () => {
    validateSingle("gsm");
    if (!id || isReadOnly || isClosingModalRef.current) return;
 
    const initGsm = getInitialGsmNum();
    const currGsm = getCurrentGsmNum();
    const hasInitialGsm = initGsm !== null && initGsm > 0;
    const hasCurrentGsm = currGsm !== null && currGsm > 0;
    const isChanged = hasInitialGsm && hasCurrentGsm && (initGsm !== currGsm);
 
    if (isChanged) {
      if (!gsmChangeInfo || gsmChangeInfo.confirmedForValue !== currGsm) {
        setIsGsmModalOpen(true);
      }
    } else {
      if (gsmChangeInfo) {
        setGsmChangeInfo(null);
      }
    }
  };
 
  const handleCancelGsmModal = () => {
    isClosingModalRef.current = true;
    setIsGsmModalOpen(false);
    setProduct((prev) => ({
      ...prev,
      gsm: initialProduct?.gsm !== null && initialProduct?.gsm !== undefined ? initialProduct.gsm : "",
    }));
    setGsmChangeInfo(null);
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };
 
  const handleConfirmGsmModal = (data) => {
    isClosingModalRef.current = true;
    setIsGsmModalOpen(false);
    setGsmChangeInfo({
      reason: data.reason,
      effectiveDate: data.effectiveDate,
      confirmedForValue: getCurrentGsmNum(),
    });
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };
 
  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: productService.create,
    // Other forms' cached Product dropdowns are refreshed after a save
    invalidates: "/product",
    updateFn: productService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const initRate = getInitialRateNum();
      const currRate = getCurrentRateNum(data.rate);
      const hasInitialRate = initRate !== null && initRate > 0;
      const hasCurrentRate = currRate !== null && currRate > 0;
      const isRateChanged = hasInitialRate && hasCurrentRate && (initRate !== currRate);
 
      const initGsm = getInitialGsmNum();
      const currGsm = getCurrentGsmNum(data.gsm);
      const hasInitialGsm = initGsm !== null && initGsm > 0;
      const hasCurrentGsm = currGsm !== null && currGsm > 0;
      const isGsmChanged = hasInitialGsm && hasCurrentGsm && (initGsm !== currGsm);
 
      const cleanData = { ...data };
      delete cleanData.rateChangeSource;
      delete cleanData.rateChangeRef;
      delete cleanData.gsmChangeSource;
      delete cleanData.gsmChangeRef;
 
      return {
        ...cleanData,
        gsm: Number(data.gsm),
        rate: data.rate !== "" && data.rate !== null && data.rate !== undefined ? Number(data.rate) : null,
        status: Number(data.status),
        ...(isRateChanged && rateChangeInfo?.reason && {
          rateChangeReason: rateChangeInfo.reason,
          rateEffectiveDate: rateChangeInfo.effectiveDate,
          rateChangeSource: "Product Master",
          rateChangeRef: null,
        }),
        ...(isGsmChanged && gsmChangeInfo?.reason && {
          gsmChangeReason: gsmChangeInfo.reason,
          gsmEffectiveDate: gsmChangeInfo.effectiveDate,
          gsmChangeSource: "Product Master",
          gsmChangeRef: null,
        }),
      };
    },
    onSuccess: (res, msg) => {
      clearCacheByEndpoint("/product");
      showSuccess("Success", msg);
      navigate(-1);
    },
    onError: (msg) => {
      if (msg === DUPLICATE_PRODUCT_MSG) return;
      showError("Error", msg);
    },
  });
 
  const handleSubmit = () => {
    if (id) {
      const initRate = getInitialRateNum();
      const currRate = getCurrentRateNum();
      const hasInitialRate = initRate !== null && initRate > 0;
      const hasCurrentRate = currRate !== null && currRate > 0;
      const isRateChanged = hasInitialRate && hasCurrentRate && (initRate !== currRate);
 
      if (isRateChanged && (!rateChangeInfo || rateChangeInfo.confirmedForValue !== currRate)) {
        setIsRateModalOpen(true);
        return;
      }
 
      const initGsm = getInitialGsmNum();
      const currGsm = getCurrentGsmNum();
      const hasInitialGsm = initGsm !== null && initGsm > 0;
      const hasCurrentGsm = currGsm !== null && currGsm > 0;
      const isGsmChanged = hasInitialGsm && hasCurrentGsm && (initGsm !== currGsm);
 
      if (isGsmChanged && (!gsmChangeInfo || gsmChangeInfo.confirmedForValue !== currGsm)) {
        setIsGsmModalOpen(true);
        return;
      }
    }
    submit(product);
  };
 
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Product | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.productCode}>
              <CustomFormLabel>Product ID</CustomFormLabel>
              <CustomInput
                placeholder="Auto-generated (e.g. P00001BO)"
                value={product.productCode}
                isReadOnly={true}
                onChange={(e) => {
                  setProduct({
                    ...product,
                    productCode: e.target.value.toUpperCase(),
                  });
                  clearError("productCode");
                }}
                collection={"product"}
                validationField={"productCode"}
                validationValue={product.productCode}
                objectId={id}
                maxLength={10}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.productCode && (
                <FormErrorMessage>{mergedErrors.productCode}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.productName}>
              <CustomFormLabel>Product Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Product Name"
                value={product.productName}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setProduct({
                      ...product,
                      productName: val,
                    });
                  }
                }}
                onBlur={() => validateSingle("productName")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.productName && (
                <FormErrorMessage>{mergedErrors.productName}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.category}>
              <CustomFormLabel>Category</CustomFormLabel>
              <CustomSelect
                placeholder="Select Category"
                value={product.category || ""}
                isReadOnly={isReadOnly || !!id}
                isDisabled={isReadOnly || !!id}
                onChange={(e) => {
                  const val = e.target.value;
                  const selectedCat = categories.find((c) => c._id === val);
                  setProduct({
                    ...product,
                    category: val,
                    categoryName: selectedCat ? selectedCat.name : "",
                    size: "",
                  });
                  setDimensions({ length: "", breadth: "", height: "" });
                  clearError("size");
                  // Re-validate productName whenever category changes so the
                  // duplicate (Name + Category) check fires with the fresh category
                  if (product.productName) {
                    setTimeout(() => validateSingle("productName"), 0);
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {categories.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
                {product.category && !categories?.find(c => c._id === product.category) && (
                  <option value={product.category}>{product.categoryLabel || "Unknown Category"}</option>
                )}
              </CustomSelect>
              {mergedErrors.category && (
                <FormErrorMessage>{mergedErrors.category}</FormErrorMessage>
              )}
            </FormControl>
 
            <FormControl isRequired isInvalid={mergedErrors.gsm}>
              <CustomFormLabel>GSM</CustomFormLabel>
              <CustomInput
                placeholder="Enter GSM"
                type="text"
                maxLength={3}
                value={product.gsm ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, "").slice(0, 3);
                  setProduct({
                    ...product,
                    gsm: val,
                  });
                  clearError("gsm");
                }}
                onBlur={handleGsmBlur}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.gsm && (
                <FormErrorMessage>{mergedErrors.gsm}</FormErrorMessage>
              )}
            </FormControl>
 
            <FormControl isRequired isInvalid={mergedErrors.client}>
              <CustomFormLabel>Client Name</CustomFormLabel>
              <CustomSelect
                placeholder="Select Client Name"
                value={product.client || ""}
                isReadOnly={isReadOnly || !!id}
                isDisabled={isReadOnly || !!id}
                isSearchable={!id}
                onAddNew={!id ? () => setIsClientOpen(true) : undefined}
                addNewLabel="Add New Client Name"
                onChange={(e) => {
                  const val = e.target.value;
                  const selectedCl = clients.find((c) => c._id === val);
                  setProduct({
                    ...product,
                    client: val,
                    clientLabel: selectedCl ? selectedCl.clientName : "",
                  });
                  clearError("client");
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {clients.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.clientName}
                  </option>
                ))}
                {product.client && !clients?.find(c => c._id === product.client) && (
                  <option value={product.client}>{product.clientLabel || "Unknown Client"}</option>
                )}
              </CustomSelect>
              {mergedErrors.client && (
                <FormErrorMessage>{mergedErrors.client}</FormErrorMessage>
              )}
            </FormControl>
 
            <FormControl isRequired isInvalid={mergedErrors.size}>
              <CustomFormLabel>
                Size {["box", "catch cover"].includes((product.categoryName || "").toLowerCase().trim()) ? "(L x B x H)" : "(L x B)"}
              </CustomFormLabel>
              <HStack>
                <CustomInput
                  placeholder="L"
                  type="number"
                  value={dimensions.length}
                  isReadOnly={isReadOnly}
                  onChange={(e) => {
                    const val = e.target.value.replace(/[^0-9.]/g, "");
                    setDimensions((prev) => {
                      const newDims = { ...prev, length: val };
                      const sizeStr = formatSizeString(newDims, product.categoryName);
                      setProduct((p) => ({ ...p, size: sizeStr }));
                      return newDims;
                    });
                  }}
                  onBlur={() => validateSingle("size")}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                <span style={{ fontSize: "1rem" }}>X</span>
                <CustomInput
                  placeholder="B"
                  type="number"
                  value={dimensions.breadth}
                  isReadOnly={isReadOnly}
                  onChange={(e) => {
                    const val = e.target.value.replace(/[^0-9.]/g, "");
                    setDimensions((prev) => {
                      const newDims = { ...prev, breadth: val };
                      const sizeStr = formatSizeString(newDims, product.categoryName);
                      setProduct((p) => ({ ...p, size: sizeStr }));
                      return newDims;
                    });
                  }}
                  onBlur={() => validateSingle("size")}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {["box", "catch cover"].includes((product.categoryName || "").toLowerCase().trim()) && (
                  <>
                    <span style={{ fontSize: "1rem" }}>X</span>
                    <CustomInput
                      placeholder="H"
                      type="number"
                      value={dimensions.height}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.]/g, "");
                        setDimensions((prev) => {
                          const newDims = { ...prev, height: val };
                          const sizeStr = formatSizeString(newDims, product.categoryName);
                          setProduct((p) => ({ ...p, size: sizeStr }));
                          return newDims;
                        });
                      }}
                      onBlur={() => validateSingle("size")}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </>
                )}
              </HStack>
              {mergedErrors.size && (
                <FormErrorMessage>{mergedErrors.size}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Artwork</CustomFormLabel>
              <CustomInput
                placeholder="Enter Artwork"
                value={product.artWork}
                isReadOnly={isReadOnly || !!id}
                onChange={(e) =>
                  setProduct({
                    ...product,
                    artWork: e.target.value,
                  })
                }
                collection={"product"}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl isInvalid={mergedErrors.rate}>
              <CustomFormLabel>Rate</CustomFormLabel>
              <CustomInput
                placeholder="Enter Rate (e.g. 1.00)"
                type="text"
                value={
                  product.rate !== null && product.rate !== undefined && product.rate !== ""
                    ? String(product.rate)
                    : ""
                }
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  let val = e.target.value.replace(/[^0-9.]/g, "");
                  const parts = val.split(".");
                  if (parts.length > 2) {
                    val = `${parts[0]}.${parts.slice(1).join("")}`;
                  }
                  if (val.includes(".")) {
                    const [intPart, decPart] = val.split(".");
                    val = `${intPart}.${decPart.slice(0, 2)}`;
                  }
                  setProduct({
                    ...product,
                    rate: val,
                  });
                  clearError("rate");
                }}
                onBlur={handleRateBlur}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.rate && (
                <FormErrorMessage>{mergedErrors.rate}</FormErrorMessage>
              )}
            </FormControl>
            {/* Its usual specs (owner 2026-11-17): a first SOB takes the style and grain, a Job Sheet row the UPS; filled from its first approved SOB and Job Sheet when empty */}
            <FormControl data-testid="product-box-style">
              <CustomFormLabel>Box Style</CustomFormLabel>
              <CustomSelect placeholder="Select Box Style" aria-label="Box Style" value={product.boxStyle || ""} isReadOnly={isReadOnly}
                onChange={(e) => setProduct({ ...product, boxStyle: e.target.value })} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                {["RTI", "Auto Lock Bottom", "Crash Lock Bottom", "Universal", "Mailer Box", "Other"].map((v) => <option key={v} value={v}>{v}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl data-testid="product-grain">
              <CustomFormLabel>Grain</CustomFormLabel>
              <CustomSelect placeholder="Select Grain" aria-label="Grain" value={product.boardDirection || ""} isReadOnly={isReadOnly}
                onChange={(e) => setProduct({ ...product, boardDirection: e.target.value })} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                <option value="along_length">Grain along length</option>
                <option value="along_width">Grain along width</option>
              </CustomSelect>
            </FormControl>
            <FormControl>
              <CustomFormLabel>Usual UPS</CustomFormLabel>
              <CustomInput placeholder="e.g. 8" type="text" aria-label="Usual UPS" isReadOnly={isReadOnly}
                value={product.ups === null || product.ups === undefined ? "" : String(product.ups)}
                onChange={(e) => setProduct({ ...product, ups: e.target.value.replace(/[^0-9]/g, "").slice(0, 3) })}
                style={{ height: "1.5rem", fontSize: "0.75rem" }} />
            </FormControl>
            <StatusSelect
              formData={product}
              setFormData={setProduct}
              errors={mergedErrors}
              isReadOnly={isReadOnly || !!id}
              isDisabled={isReadOnly || !!id}
            />
            {id && (
              <CreatedInfoFields
                createdAt={product.createdAt}
                createdBy={product.createdBy}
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
                {id ? "Update Product" : "Create Product +"}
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
      </FormLayout>
 
      <CustomClientModel
        isOpen={isClientOpen}
        onClose={() => setIsClientOpen(false)}
        onSuccess={async (createdClient) => {
          if (createdClient && createdClient._id) {
            await getAllClients();
            setProduct((prev) => ({
              ...prev,
              client: createdClient._id,
              clientLabel: createdClient.clientName || "",
            }));
            clearError("client");
          }
        }}
      />
 
      {/* Rate Change Reason Modal */}
      <RateGsmChangeReasonModal
        isOpen={isRateModalOpen}
        onClose={handleCancelRateModal}
        onConfirm={handleConfirmRateModal}
        type="rate"
        lockEffectiveDateToToday={true}
      />
 
      {/* GSM Change Reason Modal */}
      <RateGsmChangeReasonModal
        isOpen={isGsmModalOpen}
        onClose={handleCancelGsmModal}
        onConfirm={handleConfirmGsmModal}
        type="gsm"
        lockEffectiveDateToToday={true}
      />
    </>
  );
}