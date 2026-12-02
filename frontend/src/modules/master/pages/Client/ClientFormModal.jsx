import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import ClientUpdateForm from "./ClientUpdateForm";

/**
 * Popup that creates a client with the same form as Master > Client, so the fields, validation, automatic
 * client code and duplicate checks are identical everywhere a client can be added (Order Received, Product,
 * Offset Die).
 *
 * @param {Function} onSuccess - Called with the created client, so the caller can select it
 * @param {Object} finalFocusRef - Optional box the focus returns to when the popup closes
 */
export default function ClientFormModal({ isOpen, onClose, onSuccess, finalFocusRef }) {
  const handleSaved = (client) => {
    onClose?.();
    onSuccess?.(client);
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" isCentered closeOnOverlayClick={false} finalFocusRef={finalFocusRef}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Client</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <ClientUpdateForm onSaved={handleSaved} onCancel={onClose} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
