import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  Button,
  HStack,
  Box,
} from "@chakra-ui/react";
import { FiPrinter } from "react-icons/fi";

/**
 * PrintModal Component
 * Modal for print preview with print action
 *
 * @param {boolean} isOpen - Modal open state
 * @param {function} onClose - Close handler
 * @param {React.ReactNode} children - Print template content
 * @param {string} title - Modal title
 */
const PrintModal = ({ isOpen, onClose, children, title = "Print Preview" }) => {
  const handlePrint = () => {
    window.print();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay bg="blackAlpha.600" />
      <ModalContent maxW="900px" maxH="90vh">
        <ModalHeader
          display="flex"
          justifyContent="space-between"
          alignItems="center"
          borderBottom="1px solid"
          borderColor="gray.200"
          py={3}
          className="no-print"
        >
          {title}
          <HStack spacing={3}>
            <Button
              colorScheme="blue"
              size="sm"
              onClick={handlePrint}
              leftIcon={<FiPrinter />}
            >
              Print
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
          </HStack>
        </ModalHeader>
        <ModalCloseButton className="no-print" />
        <ModalBody p={0} overflow="auto">
          <Box
            className="print-content"
            border="1px solid"
            borderColor="gray.200"
            bg="white"
            minH="600px"
          >
            {children}
          </Box>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};

export default PrintModal;
