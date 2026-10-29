import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import SupplierUpdateForm from "./SupplierUpdateForm";

/**
 * Popup that creates a supplier with the same form as Master > Supplier, so the fields, validation,
 * automatic supplier code and duplicate checks are identical everywhere a supplier can be added.
 *
 * @param {Function} onSuccess - Called with the created supplier
 * @param {Object} initialValues - Optional starting values (e.g. { itemTypes: ["paper"] } from an RFQ)
 */
export default function SupplierFormModal({ isOpen, onClose, onSuccess, initialValues }) {
  const handleSaved = (supplier) => {
    onClose?.();
    onSuccess?.(supplier);
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" isCentered closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Supplier</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <SupplierUpdateForm onSaved={handleSaved} onCancel={onClose} initialValues={initialValues} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
