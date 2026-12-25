import { productService, categoryService, clientService } from "../../../../api/services";
import { findCategory, isThreeDimensional } from "../../../../shared/categoryRules";
import { Fragment, useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { FormControl, FormErrorMessage, SimpleGrid, HStack, Text } from "@chakra-ui/react";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import ClientFormModal from "../Client/ClientFormModal";
import { RateGsmChangeReasonModal } from "../../../../shared/components/modals";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { clearCacheByEndpoint } from "../../../../hooks/useDropdownData";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import useOptionNames from "../../../../hooks/useOptionNames";
import ProductItemPrices from "./ProductItemPrices";
import { ItemPick } from "../CoatingLamination/CoatingLamination";
 
 
/**
 * Product master form (create / update / view).
 * Also the quick-add popup of Order Received through ProductFormModal: when `onSaved` is given without an id the
 * form always creates a new product, then calls onSaved(createdProduct) instead of navigating, and Cancel calls
 * `onCancel`. `initialValues` starts it (e.g. { client } of the order).
 */
export default function ProductUpdateForm({ id: propId, isReadOnly = false, onClose, onSaved, onCancel, initialValues }) {
  // The list's View popup also passes onSaved (to reload the list), together with the product's id: that is
  // viewing a product, not a quick add
  const isQuickAdd = typeof onSaved === "function" && !propId;
  const {
    id: stateId,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  // In quick-add mode never pick up the host page's route id (e.g. /order-received/edit/:id)
  const id = isQuickAdd ? null : stateId;
  const [product, setProduct] = useState(() => ({
    productCode: "",
    categoryLabel: "",
    gsm: "",
    status: "1",
    ...(isQuickAdd ? initialValues : {}),
  }));
  const [categories, setCategories] = useState([]);
  const [clients, setClients] = useState([]);
  const [isClientOpen, setIsClientOpen] = useState(false);
  const [dimensions, setDimensions] = useState({ length: "", breadth: "", height: "" });
  const [initialProduct, setInitialProduct] = useState(null);
  // A short note under a box (not an error): the saved value was put back when a change reason was cancelled
  const [notes, setNotes] = useState({});
  const [existingProducts, setExistingProducts] = useState([]);
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [isGsmModalOpen, setIsGsmModalOpen] = useState(false);
  const [rateChangeInfo, setRateChangeInfo] = useState(null);
  const [gsmChangeInfo, setGsmChangeInfo] = useState(null);
  const isClosingModalRef = useRef(false);
  const normalizeId = (field) => (field && typeof field === "object" && field._id ? field._id : field);
  const normalizeName = (v) => (v || "").toLowerCase().replace(/\s+/g, " ").trim();
 
  // How many parts a size has: the category's Size measures (Master › Category; owner 2026-11-21: never its name)
  const sizePartsOf = (categoryId) => {
    const cat = categories.find((c) => c._id === categoryId);
    return isThreeDimensional(cat || findCategory(categories, categoryId, product.categoryName)) ? 3 : 2;
  };

  const formatSizeString = (dims, parts) => {
    if (!dims.length && !dims.breadth && !dims.height) return "";
    return parts === 3 ? `${dims.length} x ${dims.breadth} x ${dims.height}` : `${dims.length} x ${dims.breadth}`;
  };

  // A saved size is "L x B" or "L x B x H" (the server writes x; an older one may have × or *)
  const parseSizeString = (sizeStr) => {
    if (!sizeStr) return { length: "", breadth: "", height: "" };
    const parts = String(sizeStr).toLowerCase().split(/[x×*]/).map((s) => s.trim());
    return {
      length: parts[0] || "",
      breadth: parts[1] || "",
      height: parts[2] || "",
    };
  };

  // Rate with up to 4 decimals (the server's rule): at least 2 shown, 0.185 stays 0.185
  const formatRate = (n) => {
    const decimals = (String(n).split(".")[1] || "").length;
    return Number(n).toFixed(Math.max(2, Math.min(4, decimals)));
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
 
  // The box styles: Master › Process Options › Box style (owner 2026-11-21: never typed here; the product's own kept)
  const boxStyleNames = useOptionNames("/box-style", product.boxStyle);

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
        // Not a change by the person: the saved copy gets it too, so Update stays disabled until a real edit
        setInitialProduct((prev) => (prev && prev.categoryName !== selectedCat.name ? { ...prev, categoryName: selectedCat.name } : prev));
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
 
  // Size is optional (the server keeps a product without one, and the Add New Product popup makes one); when any part
  // is typed every part is needed, each above 0 and at most 100000
  const validateSize = () => () => {
    const parts = sizePartsOf(product.category);
    const values = [dimensions.length, dimensions.breadth, ...(parts === 3 ? [dimensions.height] : [])].map((v) => String(v ?? "").trim());
    if (values.every((v) => v === "")) return null;
    if (values.some((v) => v === "")) return parts === 3 ? "Enter all three parts of the size (L x B x H)." : "Enter both parts of the size (L x B).";
    if (values.some((v) => !Number.isFinite(Number(v)) || Number(v) <= 0)) return "Each part of the size must be more than 0.";
    if (values.some((v) => Number(v) > 100000)) return "Each part of the size can be at most 100000.";
    return null;
  };

  const DUPLICATE_PRODUCT_MSG = "This product already exists in the selected category.\nPlease use a different product name or category.";
 
  // Centralized validation using useFormValidation hook
  const { validate, validateSingle, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      productName: [required("Product Name is required."), maxLength(100, "Maximum 100 characters allowed."), noEmoji("Emojis are not allowed."), duplicateProductName()],
      category: [required("Category is required.")],
      gsm: [
        required("GSM is required."),
        (val) => {
          const str = String(val || '').trim();
          if (!/^\d{1,4}$/.test(str) || Number(str) > 2000) {
            return "GSM must be a whole number up to 2000.";
          }
          const num = Number(val);
          if (isNaN(num) || num <= 0) return "GSM must be a whole number up to 2000.";
          return null;
        }
      ],
      rate: [
        (val) => {
          if (val === "" || val === null || val === undefined) return null;
          const str = String(val).trim();
          if (!/^\d+(\.\d{1,4})?$/.test(str)) {
            return "Rate must be a number of 0 or more with at most 4 decimals.";
          }
          if (Number(str) >= 1e10) return "Rate is too large.";
          return null;
        }
      ],
      client: [required("Client Name is required.")],
      size: [validateSize()],
      artWork: [
        (val) => {
          const text = String(val || "").trim();
          if (text.length > 200) return "Maximum 200 characters allowed.";
          return /\p{Extended_Pictographic}/u.test(text) ? "Emojis are not allowed." : null;
        },
      ],
      ups: [
        (val) => {
          const text = String(val ?? "").trim();
          if (!text) return null;
          const n = Number(text);
          return Number.isInteger(n) && n >= 1 && n <= 500 ? null : "Usual UPS is a whole number from 1 to 500.";
        },
      ],
      piecesPerPack: [
        (val) => {
          const text = String(val ?? "").trim();
          if (!text) return null;
          const n = Number(text);
          return Number.isInteger(n) && n >= 1 && n <= 100000 ? null : "Pieces in one pack is a whole number from 1 to 100,000.";
        },
      ],
    },
    data: product,
  });
 
  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (name) => {
    clearError(name);
    setErrors((prev) => (prev[name] ? { ...prev, [name]: "" } : prev));
  };
 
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
        setProduct((prev) => ({ ...prev, rate: formatRate(num) }));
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
    setNotes((prev) => ({ ...prev, rate: "Change cancelled: the saved rate is kept." }));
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
    // Only a typed GSM is checked on leaving the box: "is required" is said when the form is saved
    if (String(product.gsm ?? "").trim()) validateSingle("gsm");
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
    setNotes((prev) => ({ ...prev, gsm: "Change cancelled: the saved GSM is kept." }));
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
      // Not sent: shown-only labels and fields the server keeps for itself
      ["categoryLabel", "categoryName", "clientLabel", "createdAt", "createdBy", "updatedAt", "updatedBy"].forEach((k) => delete cleanData[k]);
      // A new product's code is the server's to give (the one shown is a preview; sending it would clash if another product
      // was saved first)
      if (!id) delete cleanData.productCode;
      cleanData.productName = String(data.productName || "").trim();
      cleanData.artWork = String(data.artWork || "").trim();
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
      if (isQuickAdd) {
        onSaved(res?.data?.data || res?.data);
        return;
      }
      navigate(-1);
    },
    onError: (msg) => {
      if (msg === DUPLICATE_PRODUCT_MSG) return;
      // A refusal that belongs to one box is shown under it, not as a toast
      const text = String(msg || "");
      const own = [
        [/ already has .* in .*: use that product/i, "productName"],
        [/usual UPS/i, "ups"],
        [/pieces in one pack/i, "piecesPerPack"],
        [/packing item/i, "packingItemId"],
        [/^A size is |sizes are L x B/i, "size"],
        [/^Rate /i, "rate"],
        [/^GSM is /i, "gsm"],
      ].find(([re]) => re.test(text));
      if (own) {
        setErrors((prev) => ({ ...prev, [own[1]]: own[1] === "productName" ? DUPLICATE_PRODUCT_MSG : text }));
        return;
      }
      showError("Error", text);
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
      {!isQuickAdd && (
        <Helmet>
          <title>
            {isReadOnly ? "View" : id ? "Update" : "Create"} Product | Parthoffset
          </title>
        </Helmet>
      )}
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl>
              <CustomFormLabel>Product ID</CustomFormLabel>
              <CustomInput
                placeholder="Auto-generated"
                value={product.productCode}
                isReadOnly={true}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.productName}>
              <CustomFormLabel>Product Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Product Name"
                value={product.productName}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value;
                  setProduct((prev) => ({ ...prev, productName: val }));
                  clearField("productName");
                }}
                maxLength={100}
                // Only a typed name is checked on leaving the box (a used name, an emoji): "is required" is said when saved
                onBlur={() => { if (String(product.productName || "").trim()) validateSingle("productName"); }}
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
                  setProduct((prev) => ({
                    ...prev,
                    category: val,
                    categoryName: selectedCat ? selectedCat.name : "",
                    size: "",
                  }));
                  setDimensions({ length: "", breadth: "", height: "" });
                  clearField("category");
                  clearField("size");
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
                  setProduct((prev) => ({ ...prev, gsm: val }));
                  clearField("gsm");
                  setNotes((prev) => (prev.gsm ? { ...prev, gsm: "" } : prev));
                }}
                onBlur={handleGsmBlur}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.gsm && (
                <FormErrorMessage>{mergedErrors.gsm}</FormErrorMessage>
              )}
              {notes.gsm && !mergedErrors.gsm && <Text fontSize="11px" color="gray.600" mt={1}>{notes.gsm}</Text>}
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
                  setProduct((prev) => ({
                    ...prev,
                    client: val,
                    clientLabel: selectedCl ? selectedCl.clientName : "",
                  }));
                  clearField("client");
                  // The duplicate check (name + category + client) runs again with the new client
                  if (product.productName) setTimeout(() => validateSingle("productName"), 0);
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
 
            <FormControl isInvalid={mergedErrors.size}>
              <CustomFormLabel>
                Size {sizePartsOf(product.category) === 3 ? "(L x B x H)" : "(L x B)"}
              </CustomFormLabel>
              <HStack>
                {[["length", "L"], ["breadth", "B"], ["height", "H"]].slice(0, sizePartsOf(product.category)).map(([key, label], index) => (
                  <Fragment key={key}>
                    {index > 0 && <span style={{ fontSize: "1rem" }}>X</span>}
                    <CustomInput
                      placeholder={label}
                      type="number"
                      min={0}
                      value={dimensions[key]}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.]/g, "");
                        const newDims = { ...dimensions, [key]: val };
                        setDimensions(newDims);
                        setProduct((p) => ({ ...p, size: formatSizeString(newDims, sizePartsOf(p.category)) }));
                        clearField("size");
                      }}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </Fragment>
                ))}
              </HStack>
              {mergedErrors.size && (
                <FormErrorMessage>{mergedErrors.size}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.artWork}>
              <CustomFormLabel>Artwork</CustomFormLabel>
              <CustomInput
                placeholder="Enter Artwork"
                value={product.artWork}
                isReadOnly={isReadOnly || !!id}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 200);
                  setProduct((prev) => ({ ...prev, artWork: val }));
                  clearField("artWork");
                }}
                maxLength={200}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.artWork && (
                <FormErrorMessage>{mergedErrors.artWork}</FormErrorMessage>
              )}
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
                    val = `${intPart.slice(0, 9)}.${decPart.slice(0, 4)}`;
                  } else {
                    val = val.slice(0, 9);
                  }
                  setProduct((prev) => ({ ...prev, rate: val }));
                  clearField("rate");
                  setNotes((prev) => (prev.rate ? { ...prev, rate: "" } : prev));
                }}
                onBlur={handleRateBlur}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.rate && (
                <FormErrorMessage>{mergedErrors.rate}</FormErrorMessage>
              )}
              {notes.rate && !mergedErrors.rate && <Text fontSize="11px" color="gray.600" mt={1}>{notes.rate}</Text>}
            </FormControl>
            {/* Its usual specs (owner 2026-11-17): a first SOB takes the style and grain, a Job Sheet row the UPS; filled from its first approved SOB and Job Sheet when empty */}
            <FormControl data-testid="product-box-style">
              <CustomFormLabel>Box Style</CustomFormLabel>
              <CustomSelect placeholder="Select Box Style" aria-label="Box Style" value={product.boxStyle || ""} isReadOnly={isReadOnly}
                onChange={(e) => setProduct((prev) => ({ ...prev, boxStyle: e.target.value }))} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                {boxStyleNames.map((v) => <option key={v} value={v}>{v}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl data-testid="product-grain">
              <CustomFormLabel>Grain</CustomFormLabel>
              <CustomSelect placeholder="Select Grain" aria-label="Grain" value={product.boardDirection || ""} isReadOnly={isReadOnly}
                onChange={(e) => setProduct((prev) => ({ ...prev, boardDirection: e.target.value }))} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                <option value="along_length">Grain along length</option>
                <option value="along_width">Grain along width</option>
              </CustomSelect>
            </FormControl>
            <FormControl isInvalid={mergedErrors.ups}>
              <CustomFormLabel>Usual UPS</CustomFormLabel>
              <CustomInput placeholder="e.g. 8" type="text" aria-label="Usual UPS" isReadOnly={isReadOnly}
                value={product.ups === null || product.ups === undefined ? "" : String(product.ups)}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, "").slice(0, 3);
                  setProduct((prev) => ({ ...prev, ups: val }));
                  clearField("ups");
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }} />
              {mergedErrors.ups && (
                <FormErrorMessage>{mergedErrors.ups}</FormErrorMessage>
              )}
            </FormControl>
            {/* Its packing (Rev3: packing by pack size): the shipper carton, and the pieces usually in one pack (a Job Sheet row may say its own) */}
            <FormControl data-testid="product-packing-item">
              <CustomFormLabel>Packing Item</CustomFormLabel>
              {isReadOnly
                ? <CustomInput aria-label="Packing Item" isReadOnly value={product.packingItemName || ""} style={{ height: "1.5rem", fontSize: "0.75rem" }} />
                : <ItemPick value={product.packingItemId || ""} name={product.packingItemName} label="Packing Item"
                    onChange={(v, nm) => setProduct((prev) => ({ ...prev, packingItemId: v || null, packingItemName: nm }))} />}
            </FormControl>
            <FormControl isInvalid={mergedErrors.piecesPerPack}>
              <CustomFormLabel>Pieces in One Pack</CustomFormLabel>
              <CustomInput placeholder="e.g. 500" type="text" aria-label="Pieces in One Pack" isReadOnly={isReadOnly}
                value={product.piecesPerPack === null || product.piecesPerPack === undefined ? "" : String(product.piecesPerPack)}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, "").slice(0, 6);
                  setProduct((prev) => ({ ...prev, piecesPerPack: val }));
                  clearField("piecesPerPack");
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }} />
              {mergedErrors.piecesPerPack && (
                <FormErrorMessage>{mergedErrors.piecesPerPack}</FormErrorMessage>
              )}
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={product.createdAt}
                createdBy={product.createdBy}
              />
            )}
          </SimpleGrid>
          {/* Its Item Price connection (report 2026-12-01; ERPNext: Item Price on the selling price lists) */}
          {id && <ProductItemPrices productId={id} />}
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
      </FormLayout>
 
      <ClientFormModal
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