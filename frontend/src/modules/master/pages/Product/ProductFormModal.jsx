import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import ProductUpdateForm from "./ProductUpdateForm";

const idOf = (v) => (v && typeof v === "object" ? v._id || v.id : v) || "";

/**
 * Popup that creates a product with the same form as Master > Product, so the fields, validation, duplicate check
 * and automatic product code are identical everywhere a product can be added (Order Received).
 *
 * @param {Function} onSuccess - Called with (createdProduct, its client id), so the caller can select both
 * @param {String} defaultClientId - The client the new product starts with (e.g. the order's client)
 * @param {Object} finalFocusRef - Optional box the focus returns to when the popup closes
 */
export default function ProductFormModal({ isOpen, onClose, onSuccess, defaultClientId, finalFocusRef }) {
  const handleSaved = (product) => {
    onClose?.();
    onSuccess?.(product, idOf(product?.client));
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" isCentered closeOnOverlayClick={false} finalFocusRef={finalFocusRef}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Product</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <ProductUpdateForm onSaved={handleSaved} onCancel={onClose} initialValues={defaultClientId ? { client: defaultClientId } : undefined} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
