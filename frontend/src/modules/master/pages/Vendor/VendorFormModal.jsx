import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import VendorUpdateForm from "./VendorUpdateForm";

/**
 * Popup that creates a vendor with the same form as Master > Vendor, so the fields, validation and GST checks
 * are identical everywhere a vendor can be added (Offset Die, Foils / Emboss Block, the die and plate forms).
 *
 * @param {Function} onSuccess - Called with the created vendor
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
          <VendorUpdateForm onSaved={handleSaved} onCancel={onClose} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
