import { useDisclosure } from "@chakra-ui/react";
import { FiPrinter } from "react-icons/fi";
import CustomButton from "../forms/CustomButton";
import PrintModal from "./PrintModal";
import {
  POPrintTemplate,
  GRNPrintTemplate,
  MIPrintTemplate,
  JWCPrintTemplate,
} from "../print-templates";

/**
 * PrintButton Component
 * Button that opens print preview modal with appropriate template
 *
 * @param {string} template - Template type: 'po' | 'grn' | 'materialIssue' | 'jobWorkChallan'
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
    materialIssue: MIPrintTemplate,
    mi: MIPrintTemplate,
    jobWorkChallan: JWCPrintTemplate,
    jwc: JWCPrintTemplate,
  };

  // Map template names to modal titles
  const templateTitles = {
    po: "Purchase Order",
    purchaseOrder: "Purchase Order",
    grn: "Goods Receipt Note",
    goodsReceiptNote: "Goods Receipt Note",
    materialIssue: "Material Issue Slip",
    mi: "Material Issue Slip",
    jobWorkChallan: "Job Work Challan",
    jwc: "Job Work Challan",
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
