import React, { useState } from "react";
import {
  Button,
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  useDisclosure,
  HStack,
  AlertDialogCloseButton,
  VStack,
  Checkbox,
  Text,
  Box,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Textarea,
} from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";

const MODULE_REASONS = {
  orderReceived: ["Order Hold", "Quantity Update", "Order Cancel", "Other"],
  salesOrderBooking: ["Order Hold", "Quantity Update", "Order Cancel", "Artwork Not Received", "Payment Issue", "Other"],
  artWork: ["Order Hold", "Quantity Update", "Order Cancel", "Artwork Changed", "Other"],
  jobSheetPreparation: ["Order Hold", "Quantity Update", "Order Cancel", "Artwork Changed", "Other"],
  jobCardGenerate: ["Order Hold", "Quantity Update", "Order Cancel", "Artwork Changed", "Other"],
  // Inventory Module
  materialRequisition: ["Requirements Changed", "Duplicate Entry", "Job Card Cancelled", "Wrong Item Selected", "Quantity Error", "Other"],
  purchaseOrder: ["Vendor Issue", "Price Mismatch", "Delivery Delay", "Order Cancelled", "Duplicate PO", "Budget Constraint", "Other"],
  vendorRFQ: ["No Response from Vendor", "Better Quote Received", "Requirements Changed", "RFQ Expired", "Other"],
  grn: ["Quality Issue", "Wrong Items Received", "Quantity Mismatch", "Damaged Goods", "PO Cancelled", "Other"],
  materialIssue: ["Wrong Material Issued", "Quantity Error", "Job Cancelled", "Material Returned", "Other"],
  stockAdjustment: ["Counting Error", "Damage/Wastage", "System Error", "Theft/Loss", "Expired Items", "Other"],
  jobWorkChallan: ["Vendor Issue", "Quality Problem", "Delivery Delay", "Process Changed", "Job Cancelled", "Other"],
  inventoryAudit: ["Audit Rescheduled", "Incorrect Count", "System Issue", "Audit Cancelled", "Other"],
  user: ["Left the company", "Role changed", "On leave", "Account no longer needed", "Other"],
  inkAndChemical: ["No longer used", "Replaced by another material", "Created by mistake", "Other"],
  paper: ["No longer bought", "Replaced by another paper", "Created by mistake", "Other"],
  category: ["No longer used", "Replaced by another category", "Created by mistake", "Other"],
  paperType: ["No longer used", "Replaced by another paper type", "Created by mistake", "Other"],
  machine: ["Sold or scrapped", "Out of service", "Created by mistake", "Other"],
  product: ["No longer made", "Replaced by another product", "Created by mistake", "Other"],
  client: ["No longer our client", "Merged with another client", "Created by mistake", "Other"],
  vendor: ["No longer works with us", "Merged with another vendor", "Created by mistake", "Other"],
  supplier: ["No longer supplies us", "Merged with another supplier", "Created by mistake", "Other"],
  department: ["No longer used", "Replaced by another department", "Created by mistake", "Other"],
  designation: ["No longer used", "Replaced by another designation", "Created by mistake", "Other"],
  default: [
    "The same record was created more than once.",
    "Wrong information was entered (e.g., wrong quantity, amount, customer name).",
    "Recreating the record with correct details.",
    "The order or transaction was cancelled.",
    "Record was created for testing purposes.",
  ]
};

const CustomAlertDialog = ({
  button,
  title,
  description,
  confirmFunction,
  confirmButton,
  cancelButton,
  setReason,
  moduleName,
  confirmColorScheme,
}) => {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [selectedReasons, setSelectedReasons] = useState([]);
  const [otherReasonText, setOtherReasonText] = useState("");

  const reasons = MODULE_REASONS[moduleName] || MODULE_REASONS.default;

  const handleConfirm = () => {
    let reasonString = selectedReasons.join(" | ");

    if (selectedReasons.includes("Other")) {
      // If "Other" is selected, append the text WITHOUT prepending "Other: "
      reasonString = selectedReasons
        .filter((r) => r !== "Other")
        .concat(otherReasonText)
        .join(" | ");
    }

    if (setReason) setReason(reasonString);
    confirmFunction(reasonString);
    onClose();
    setSelectedReasons([]);
    setOtherReasonText("");
  };

  const handleToggleReason = (reason) => {
    setSelectedReasons((prev) =>
      prev.includes(reason)
        ? prev.filter((r) => r !== reason)
        : [...prev, reason]
    );
  };

  return (
    <>
      <span onClick={onOpen} style={{ cursor: "pointer" }}>{button}</span>
      <AlertDialog isOpen={isOpen} onClose={onClose} isCentered size="md">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              {title}
            </AlertDialogHeader>

            <AlertDialogCloseButton />

            <AlertDialogBody>
              <Text mb={4}>{description}</Text>

              <Box mb={2}>
                <Text fontWeight="semibold" mb={1} fontSize="sm">{["user", "department", "designation", "supplier", "vendor", "client", "product", "machine", "category", "paperType", "paper", "inkAndChemical"].includes(moduleName) ? "Reason for deactivation:" : "Reason for deletion:"}</Text>
                <Menu closeOnSelect={false}>
                  <MenuButton
                    as={Button}
                    rightIcon={<ChevronDownIcon />}
                    width="100%"
                    variant="outline"
                    textAlign="left"
                    size="sm"
                    fontWeight="normal"
                    px={3}
                    h="auto"
                    py={2}
                    borderColor="gray.200"
                    _hover={{ borderColor: "gray.300" }}
                    _active={{ bg: "transparent" }}
                  >
                    {selectedReasons.length > 0 ? (
                      selectedReasons.map((r, i) => (
                        <Text key={i} fontSize="xs" whiteSpace="normal">
                          • {r}
                        </Text>
                      ))
                    ) : (
                      <Text fontSize="xs" color="gray.400">
                        Select Reason
                      </Text>
                    )}
                  </MenuButton>
                  <MenuList minW="xs" p={2} zIndex={1500}>
                    {reasons.map((reason) => (
                      <MenuItem
                        key={reason}
                        bg={selectedReasons.includes(reason) ? "#275B9B" : "transparent"}
                        color={selectedReasons.includes(reason) ? "white" : "inherit"}
                        _hover={{
                          bg: selectedReasons.includes(reason) ? "#275B9B" : "#e2eaf3",
                          color: selectedReasons.includes(reason) ? "white" : "inherit",
                        }}
                        _focus={{
                          bg: selectedReasons.includes(reason) ? "#275B9B" : "#e2eaf3",
                          color: selectedReasons.includes(reason) ? "white" : "inherit",
                        }}
                        p={0}
                        onClick={() => handleToggleReason(reason)}
                      >
                        <Checkbox
                          isChecked={selectedReasons.includes(reason)}
                          pointerEvents="none"
                          colorScheme="blue"
                          size="sm"
                          w="100%"
                          px={3}
                          py={2}
                        >
                          <Text fontSize="xs" whiteSpace="normal">
                            {reason}
                          </Text>
                        </Checkbox>
                      </MenuItem>
                    ))}
                  </MenuList>
                </Menu>
              </Box>

              {selectedReasons.includes("Other") && (
                <Box mt={3}>
                  <Textarea
                    placeholder="Type the reason..."
                    maxLength={100}
                    value={otherReasonText}
                    onChange={(e) => setOtherReasonText(e.target.value)}
                    size="sm"
                    rows={3}
                  />
                  <Text fontSize="2xs" color="gray.500" textAlign="right" mt={1}>
                    {otherReasonText.length}/100
                  </Text>
                </Box>
              )}
            </AlertDialogBody>

            <AlertDialogFooter>
              <HStack>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onClose();
                    setSelectedReasons([]);
                    setOtherReasonText("");
                  }}
                >
                  {cancelButton}
                </Button>
                <Button
                  colorScheme={confirmColorScheme || "red"}
                  size="sm"
                  onClick={handleConfirm}
                  isDisabled={
                    selectedReasons.length === 0 ||
                    (selectedReasons.includes("Other") && !otherReasonText.trim())
                  }
                >
                  {confirmButton}
                </Button>
              </HStack>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
};

export default CustomAlertDialog;
