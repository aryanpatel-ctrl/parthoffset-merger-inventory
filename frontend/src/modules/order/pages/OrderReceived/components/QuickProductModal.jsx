// QuickProductModal.jsx //
// The Order Received form's "Add New Product" popup, as TEAM's (shared/components/modals/CustomProductModel.jsx, 2026-12-21
// compare): five fields only (Product Name, Category, GSM, Client Name with "Add New Client Name", Product ID shown), on the
// Master › Product create endpoint. What the product master asks more (size, rate, UPS …) is filled later on its own form.
import { useEffect, useState } from "react";
import { Modal, ModalOverlay, ModalContent, ModalHeader, ModalFooter, ModalBody, ModalCloseButton, FormControl, FormErrorMessage } from "@chakra-ui/react";
import CustomFormLabel from "../../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../../../shared/components/forms/CustomButton";
import ClientFormModal from "../../../../master/pages/Client/ClientFormModal";
import { productService } from "../../../../../api/services";
import { dataOf } from "../../../../../api/rows";
import { getErrorMessage } from "../../../../../api/query/queryClient";
import { useCustomToast } from "../../../../../hooks/useCustomToast";
import { clearCacheByEndpoint } from "../../../../../hooks/useDropdownData";

const EMOJI = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
/** The product master's own limit for a name (Master › Product) */
const NAME_MAX = 100;

/**
 * @param {Array} categories - the order form's categories ({ _id, name })
 * @param {Array} clients - the clients the order form knows ({ _id, clientName }), searched on the server as typed
 * @param {Function} onSearchClients - the order form's server search of clients (resolves with the matching ids)
 * @param {Function} onBrowseClients - reads the first clients by name (the list shows at once)
 * @param {Function} onClientAdded - a client added here (the order form remembers it)
 * @param {Function} onSuccess - called with (createdProduct, its client id)
 * @param {String} defaultClientId - the order's client, chosen to start with
 */
export default function QuickProductModal({ isOpen, onClose, finalFocusRef, categories = [], clients = [], onSearchClients, onBrowseClients, onClientAdded, onSuccess, defaultClientId }) {
  const { showSuccess, showError } = useCustomToast();
  const [productName, setProductName] = useState("");
  const [category, setCategory] = useState("");
  const [gsm, setGsm] = useState("");
  const [client, setClient] = useState("");
  const [productCode, setProductCode] = useState("");
  const [fetchingCode, setFetchingCode] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [isClientOpen, setIsClientOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setProductName("");
      setCategory("");
      setGsm("");
      setClient("");
      setProductCode("");
      setErrors({});
      setSubmitting(false);
      return;
    }
    if (defaultClientId) setClient(defaultClientId);
    onBrowseClients?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, defaultClientId]);

  // The code it will get (the server gives it on save; shown as TEAM's Product ID)
  useEffect(() => {
    if (!isOpen || !category) {
      setProductCode("");
      return undefined;
    }
    let active = true;
    setFetchingCode(true);
    productService.getNextCode(category)
      .then((res) => { if (active) setProductCode(dataOf(res, {})?.productCode || res?.data?.productCode || ""); })
      .catch(() => { if (active) setProductCode(""); })
      .finally(() => { if (active) setFetchingCode(false); });
    return () => { active = false; };
  }, [isOpen, category]);

  const clearError = (field) => setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));

  const handleSubmit = async () => {
    const next = {};
    const name = productName.trim();
    if (!name) next.productName = "Product Name is required.";
    else if (EMOJI.test(name)) next.productName = "Emojis are not allowed.";
    if (!category) next.category = "Category is required.";
    if (!String(gsm).trim()) next.gsm = "GSM is required.";
    else if (!(Number(gsm) > 0)) next.gsm = "GSM must be a valid positive number.";
    if (!client) next.client = "Client Name is required.";
    if (Object.keys(next).length) {
      setErrors(next);
      return;
    }
    setSubmitting(true);
    try {
      // Its code is the server's to give (the one shown is a preview: another product saved first would take it)
      const res = await productService.create({ productName: name, category, gsm: Number(gsm), client, status: 1 });
      const made = dataOf(res, {});
      clearCacheByEndpoint("/product");
      showSuccess("Success", "Product created successfully");
      onSuccess?.(made, client);
      onClose?.();
    } catch (err) {
      const text = getErrorMessage(err, "Failed to create product");
      // A refusal that belongs to one box is shown under it (the same product for this client and category; the GSM)
      if (/ already has .* in .*: use that product/i.test(text)) setErrors((prev) => ({ ...prev, productName: text }));
      else if (/^GSM /i.test(text)) setErrors((prev) => ({ ...prev, gsm: text }));
      else showError("Error", text);
    } finally {
      setSubmitting(false);
    }
  };

  const submitOnEnter = (e) => {
    if (e.key === "Enter") handleSubmit();
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} size="md" closeOnOverlayClick={false} finalFocusRef={finalFocusRef}>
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
                maxLength={NAME_MAX}
                onChange={(e) => {
                  setProductName(e.target.value.slice(0, NAME_MAX));
                  clearError("productName");
                }}
                onKeyDown={submitOnEnter}
              />
              {errors.productName && <FormErrorMessage>{errors.productName}</FormErrorMessage>}
            </FormControl>

            <FormControl isRequired isInvalid={!!errors.category} mb={4}>
              <CustomFormLabel>Category</CustomFormLabel>
              <CustomSelect
                placeholder="Select Category"
                value={category}
                isSearchable
                onChange={(e) => {
                  setCategory(e.target.value);
                  clearError("category");
                }}
              >
                {categories.map((c) => (
                  <option key={c._id} value={c._id}>{c.name}</option>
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
                  submitOnEnter(e);
                }}
                onChange={(e) => {
                  setGsm(e.target.value.replace(/\D/g, "").slice(0, 3));
                  clearError("gsm");
                }}
              />
              {errors.gsm && <FormErrorMessage>{errors.gsm}</FormErrorMessage>}
            </FormControl>

            <FormControl isRequired isInvalid={!!errors.client} mb={4}>
              <CustomFormLabel>Client Name</CustomFormLabel>
              <CustomSelect
                placeholder="Select Client Name"
                value={client}
                isSearchable
                onSearch={onSearchClients}
                menuMaxH="180px"
                onAddNew={() => setIsClientOpen(true)}
                addNewLabel="Add New Client Name"
                onChange={(e) => {
                  setClient(e.target.value);
                  clearError("client");
                }}
              >
                {clients.map((c) => (
                  <option key={c._id} value={c._id}>{c.clientName}</option>
                ))}
              </CustomSelect>
              {errors.client && <FormErrorMessage>{errors.client}</FormErrorMessage>}
            </FormControl>

            <FormControl mb={2}>
              <CustomFormLabel>Product ID</CustomFormLabel>
              <CustomInput
                placeholder={category ? (fetchingCode ? "Generating..." : "Auto-generated Code") : "Select Category first"}
                value={productCode}
                isReadOnly
                style={{ cursor: "not-allowed" }}
              />
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <CustomButton onClick={handleSubmit} isLoading={submitting} me={2} size="sm" h="32px" px={4} fontSize="sm" borderRadius="md">
              Add
            </CustomButton>
            <CustomButton designType={3} onClick={onClose} size="sm" h="32px" px={4} fontSize="sm" borderRadius="md">
              Cancel
            </CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Add New Client Name: the Master › Client form itself; the client made is chosen here */}
      <ClientFormModal
        isOpen={isClientOpen}
        onClose={() => setIsClientOpen(false)}
        onSuccess={(created) => {
          if (created?._id) {
            onClientAdded?.(created);
            setClient(created._id);
            clearError("client");
          }
          setIsClientOpen(false);
        }}
      />
    </>
  );
}
