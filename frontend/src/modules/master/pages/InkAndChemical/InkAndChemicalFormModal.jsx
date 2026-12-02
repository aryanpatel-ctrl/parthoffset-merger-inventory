import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import InkAndChemicalUpdateForm from "./InkAndChemicalUpdateForm";

/**
 * Popup that creates an ink & chemical with the same form as Master > Ink And Chemical, so the fields,
 * validation and automatic item code are identical everywhere an ink can be added (SOB, MR, Job Card).
 *
 * @param {Function} onSuccess - Called with the created item
 * @param {String} initialName - What the person typed in the dropdown search: the Material Name to start with
 * @param {Object} initialValues - Optional other starting values
 */
export default function InkAndChemicalFormModal({ isOpen, onClose, onSuccess, initialName = "", initialValues }) {
  const handleSaved = (item) => {
    onClose?.();
    onSuccess?.(item);
  };
  const start = { ...(initialName ? { materialName: String(initialName).slice(0, 100) } : {}), ...initialValues };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" isCentered closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Ink And Chemical</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <InkAndChemicalUpdateForm onSaved={handleSaved} onCancel={onClose} initialValues={start} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
