import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import SupplierUpdateForm from "../Supplier/SupplierUpdateForm";

/** A new vendor is a supplier of tooling: Supplies starts on Tooling (owner 2026-12-13: one Supplier screen) */
const TOOLING = { roles: ["tooling"] };

/**
 * Popup that adds a vendor (a supplier of tooling) with the Supplier form, so the fields, validation and GST checks
 * are the same everywhere (Offset Die, Foils / Emboss Block, the die and plate forms).
 *
 * @param {Function} onSuccess - Called with the created supplier
 */
export default function VendorFormModal({ isOpen, onClose, onSuccess }) {
  const handleSaved = (vendor) => {
    onClose?.();
    onSuccess?.(vendor);
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" isCentered closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Vendor</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <SupplierUpdateForm onSaved={handleSaved} onCancel={onClose} initialValues={TOOLING} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
