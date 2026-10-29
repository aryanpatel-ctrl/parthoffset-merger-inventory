import { Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import PaperUpdateForm from "./PaperUpdateForm";

/**
 * Popup that creates a paper with the same form as Master > Material > Paper,
 * so the fields and validation stay identical everywhere a paper can be added.
 *
 * @param {Function} onSuccess - Called with the created paper
 * @param {Object} initialValues - Optional starting values (e.g. quality typed in a dropdown search)
 */
export default function PaperFormModal({ isOpen, onClose, onSuccess, initialValues }) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="5xl" isCentered closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent maxH="90vh" overflow="hidden">
        <ModalHeader fontSize="sm" py={2}>Add New Paper</ModalHeader>
        <ModalCloseButton size="sm" />
        <ModalBody px={0} pb={2} overflowY="auto">
          <PaperUpdateForm onSaved={onSuccess} onCancel={onClose} initialValues={initialValues} />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
