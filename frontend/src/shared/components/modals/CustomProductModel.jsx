import React, { useState, useEffect } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  FormControl,
  FormErrorMessage,
} from "@chakra-ui/react";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomSelect from "../forms/CustomSelect";
import CustomButton from "../forms/CustomButton";
import { productService } from "../../../api/services";
import { useCustomToast, clearCacheByEndpoint } from "../../../hooks";
const normalizeProductName = (value = "") => {
  const abbreviations = {
    bx: "box",
    bxs: "boxes",
    pkg: "package",
    pkt: "packet",
    lbl: "label",
  };
 
  const sanitized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
 
  const tokens = sanitized
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => abbreviations[token] || token);
 
  const collapsedTokens = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.length === 1) {
      let combined = token;
      let j = i + 1;
      while (j < tokens.length && tokens[j].length === 1) {
        combined += tokens[j];
        j += 1;
      }
      collapsedTokens.push(combined);
      i = j - 1;
    } else {
      collapsedTokens.push(token);
    }
  }
 
  return {
    comparable: collapsedTokens.join(""),
    display: collapsedTokens.join(" "),
    sortedComparable: [...collapsedTokens].sort().join(""),
  };
};
 
export default function CustomProductModel({
  isOpen,
  onClose,
  finalFocusRef,
  categories = [],
  clients = [],
  existingProducts = [],
  onSuccess,
  onAddNewClient,
  latestCreatedClient,
  defaultClientId,
}) {
  const { showSuccess, showError } = useCustomToast();
  const [productName, setProductName] = useState("");
  const [category, setCategory] = useState("");
  const [gsm, setGsm] = useState("");
  const [client, setClient] = useState("");
  const [productCode, setProductCode] = useState("");
  const [fetchingCode, setFetchingCode] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
 
  useEffect(() => {
    if (latestCreatedClient?._id) {
      setClient(latestCreatedClient._id);
    }
  }, [latestCreatedClient]);
 
  useEffect(() => {
    if (!isOpen) {
      setProductName("");
      setCategory("");
      setGsm("");
      setClient("");
      setProductCode("");
      setErrors({});
      setSubmitting(false);
    } else if (defaultClientId) {
      setClient(defaultClientId);
    }
  }, [isOpen, defaultClientId]);
 
  useEffect(() => {
    if (category) {
      setFetchingCode(true);
      productService
        .getNextCode(category)
        .then((res) => {
          if (res?.data?.productCode) {
            setProductCode(res.data.productCode);
          }
        })
        .catch((err) => console.error("Error fetching next product ID:", err))
        .finally(() => setFetchingCode(false));
    } else {
      setProductCode("");
    }
  }, [category]);
 
  // A refusal that belongs to one box is shown under it, not as a toast
  const refuse = (message) => {
    const text = String(message || "");
    if (/ already has .* in .*: use that product/i.test(text)) {
      setErrors((prev) => ({ ...prev, productName: "This product already exists in the selected category for this client. Use that product, or another name." }));
    } else if (/^GSM is /i.test(text)) {
      setErrors((prev) => ({ ...prev, gsm: text }));
    } else {
      showError(text);
    }
  };

  const handleSubmit = async () => {
    const newErrors = {};
 
    const trimmedName = String(productName || "").trim();
    if (!trimmedName) {
      newErrors.productName = "Product Name is required.";
    } else {
      if (trimmedName.length > 100) {
        newErrors.productName = "Maximum 100 characters allowed.";
      } else if (/\p{Extended_Pictographic}/u.test(trimmedName)) {
        newErrors.productName = "Emojis are not allowed.";
      } else {
        const normalizedInput = normalizeProductName(trimmedName);
        const getItemId = (val) => (val && typeof val === "object" ? String(val._id || "") : String(val || "")).trim();
        const currentCatId = getItemId(category);
        const currentClientId = getItemId(client);
 
        const similarProducts = (Array.isArray(existingProducts) ? existingProducts : []).filter((item) => {
          if (!item?.productName) return false;
          const normalizedExisting = normalizeProductName(item.productName);
          const isNameMatch = (
            normalizedExisting.comparable === normalizedInput.comparable ||
            normalizedExisting.display === normalizedInput.display ||
            normalizedExisting.sortedComparable === normalizedInput.sortedComparable
          );
          if (!isNameMatch) return false;
 
          const itemCatId = getItemId(item.category);
          const itemClientId = getItemId(item.client);
 
          // Duplicate ONLY when Product Name AND Category AND Client Name ALL match exactly
          const isCategoryMatch = currentCatId && itemCatId ? itemCatId === currentCatId : false;
          const isClientMatch = currentClientId && itemClientId ? itemClientId === currentClientId : false;
 
          return isNameMatch && isCategoryMatch && isClientMatch;
        });
 
        if (similarProducts.length > 0) {
          const names = similarProducts
            .map((item) => item.productName)
            .filter(Boolean)
            .slice(0, 3);
          newErrors.productName = names.length > 0
            ? `A product with the same or similar name already exists: ${names.join(", ")}.`
            : "A product with the same or similar name already exists.";
        }
      }
    }
 
    if (!category) {
      newErrors.category = "Category is required.";
    }
 
    if (!gsm || String(gsm).trim() === "") {
      newErrors.gsm = "GSM is required.";
    } else if (!/^\d{1,3}$/.test(String(gsm).trim()) || Number(gsm) <= 0) {
      newErrors.gsm = "GSM must be a whole number from 1 to 999.";
    }
 
    if (!client) {
      newErrors.client = "Client Name is required.";
    }
 
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }
 
    setSubmitting(true);
    try {
      const response = await productService.create({
        productName: trimmedName,
        category: category,
        gsm: Number(gsm),
        client: client,
        // The code shown is a preview: the server gives the real one (sending it would clash if another product was saved first)
        status: 1,
      });
 
      if (response?.status === true || response?.data) {
        clearCacheByEndpoint("/product");
        const newProduct = response?.data?.data?.data || response?.data?.data || response?.data || response;
        showSuccess("Product created successfully");
        if (typeof onSuccess === "function") {
          onSuccess(newProduct, client);
        }
        onClose();
      } else {
        refuse(response?.message || "Failed to create product");
      }
    } catch (error) {
      refuse(error?.message || "Failed to create product");
    } finally {
      setSubmitting(false);
    }
  };
 
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="md"
      closeOnOverlayClick={false}
      finalFocusRef={finalFocusRef}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Add New Product</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <FormControl isRequired isInvalid={!!errors.productName} mb={4}>
            <CustomFormLabel>Product Name</CustomFormLabel>
            <CustomInput
              placeholder="Enter Product Name"
              value={productName}
              onChange={(e) => {
                const val = e.target.value;
                if (val.length <= 100) {
                  setProductName(val);
                }
                if (errors.productName) setErrors((prev) => ({ ...prev, productName: "" }));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleSubmit();
                }
              }}
              maxLength={100}
            />
            {errors.productName && <FormErrorMessage>{errors.productName}</FormErrorMessage>}
          </FormControl>
 
          <FormControl isRequired isInvalid={!!errors.category} mb={4}>
            <CustomFormLabel>Category</CustomFormLabel>
            <CustomSelect
              placeholder="Select Category"
              value={category}
              isSearchable={true}
              onChange={(e) => {
                setCategory(e.target.value);
                if (errors.category) setErrors((prev) => ({ ...prev, category: "" }));
              }}
            >
              {categories?.map((cat) => (
                <option key={cat._id} value={cat._id}>
                  {cat.name}
                </option>
              ))}
            </CustomSelect>
            {errors.category && <FormErrorMessage>{errors.category}</FormErrorMessage>}
          </FormControl>
 
          <FormControl isRequired isInvalid={!!errors.gsm} mb={4}>
            <CustomFormLabel>GSM</CustomFormLabel>
            <CustomInput
              placeholder="Enter GSM"
              value={gsm}
              maxLength={3}
              onKeyDown={(e) => {
                if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                if (e.key === "Enter") {
                  handleSubmit();
                }
              }}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, "").slice(0, 3);
                setGsm(val);
                if (errors.gsm) setErrors((prev) => ({ ...prev, gsm: "" }));
              }}
            />
            {errors.gsm && <FormErrorMessage>{errors.gsm}</FormErrorMessage>}
          </FormControl>
 
          <FormControl isRequired isInvalid={!!errors.client} mb={4}>
            <CustomFormLabel>Client Name</CustomFormLabel>
            <CustomSelect
              placeholder="Select Client Name"
              value={client}
              isSearchable={true}
              menuMaxH="180px"
              onAddNew={onAddNewClient}
              addNewLabel="Add New Client Name"
              onChange={(e) => {
                setClient(e.target.value);
                if (errors.client) setErrors((prev) => ({ ...prev, client: "" }));
              }}
            >
              {clients?.map((cl) => (
                <option key={cl._id} value={cl._id}>
                  {cl.clientName}
                </option>
              ))}
            </CustomSelect>
            {errors.client && <FormErrorMessage>{errors.client}</FormErrorMessage>}
          </FormControl>
 
          <FormControl mb={2}>
            <CustomFormLabel>Product ID</CustomFormLabel>
            <CustomInput
              placeholder={category ? (fetchingCode ? "Generating..." : "Auto-generated Code") : "Select Category first"}
              value={productCode}
              isReadOnly={true}
              style={{ backgroundColor: "#f7fafc", cursor: "not-allowed" }}
            />
          </FormControl>
        </ModalBody>
        <ModalFooter>
          <CustomButton
            onClick={handleSubmit}
            isLoading={submitting}
            me={2}
            size="sm"
            h="32px"
            px={4}
            fontSize="sm"
            borderRadius="md"
          >
            Add
          </CustomButton>
          <CustomButton
            designType={3}
            onClick={onClose}
            size="sm"
            h="32px"
            px={4}
            fontSize="sm"
            borderRadius="md"
          >
            Cancel
          </CustomButton>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
 
 
// hiii