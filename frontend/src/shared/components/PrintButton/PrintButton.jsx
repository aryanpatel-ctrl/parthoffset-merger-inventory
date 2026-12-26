import { useDisclosure } from "@chakra-ui/react";
import { FiPrinter } from "react-icons/fi";
import CustomButton from "../forms/CustomButton";
import PrintModal from "./PrintModal";
import {
  POPrintTemplate,
  GRNPrintTemplate,
  VendorChallanPrintTemplate,
} from "../print-templates";

/**
 * PrintButton Component
 * Button that opens print preview modal with appropriate template
 *
 * @param {string} template - Template type: 'po' | 'grn' | 'vendorChallan' (the others print from the server: shared/doc/openPdf)
 * @param {Object} data - Document data to print
 * @param {string} size - Button size
 * @param {string} label - Button label
 */
const PrintButton = ({
  template,
  data,
  size = "sm",
  label = "Print",
}) => {
  const { isOpen, onOpen, onClose } = useDisclosure();

  // Map template names to components
  const templateComponents = {
    po: POPrintTemplate,
    purchaseOrder: POPrintTemplate,
    grn: GRNPrintTemplate,
    goodsReceiptNote: GRNPrintTemplate,
    vendorChallan: VendorChallanPrintTemplate,
  };

  // Map template names to modal titles
  const templateTitles = {
    po: "Purchase Order",
    purchaseOrder: "Purchase Order",
    grn: "Goods Receipt Note",
    goodsReceiptNote: "Goods Receipt Note",
    vendorChallan: "Delivery Challan",
  };

  const TemplateComponent = templateComponents[template];
  const modalTitle = templateTitles[template] || "Print Preview";

  if (!TemplateComponent) {
    console.warn(`PrintButton: Unknown template type "${template}"`);
    return null;
  }

  return (
    <>
      <CustomButton
        leftIcon={<FiPrinter />}
        onClick={onOpen}
        colorScheme="gray"
        variant="outline"
        size={size}
        _hover={{
          background: "gray.100",
        }}
      >
        {label}
      </CustomButton>

      <PrintModal
        isOpen={isOpen}
        onClose={onClose}
        title={`Print Preview - ${modalTitle}`}
      >
        <TemplateComponent data={data} />
      </PrintModal>
    </>
  );
};

export default PrintButton;
