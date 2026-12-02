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
import useReasons from "../../hooks/useReasons";
import { DEACTIVATE_NOUNS } from "./deactivateNouns";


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
  // A master's own screen deactivating a record not in DEACTIVATE_NOUNS (Process Options, Tools …)
  deactivating = false,
}) => {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [selectedReasons, setSelectedReasons] = useState([]);
  const [otherReasonText, setOtherReasonText] = useState("");

  // The document's cancel reasons: Master › Reasons › Record cancelled, those for this document (owner 2026-11-21:
  // never a list typed here); a document with none of its own: the "Any other document" ones
  const { options, find } = useReasons("record_cancel", { document: moduleName || "default" });
  const reasons = options.map((o) => o.label);
  // A reason that needs a note ("Other"): the text typed in its place
  const noteNeeded = selectedReasons.some((r) => find(r)?.needsNote);

  const handleConfirm = () => {
    let reasonString = selectedReasons.join(" | ");

    if (noteNeeded) {
      // A reason needing a note is replaced by the text typed (WITHOUT "Other: " in front)
      reasonString = selectedReasons
        .filter((r) => !find(r)?.needsNote)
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
                <Text fontWeight="semibold" mb={1} fontSize="sm">{DEACTIVATE_NOUNS[moduleName] || deactivating ? "Reason for deactivation:" : "Reason for deletion:"}</Text>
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

              {noteNeeded && (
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
                    (noteNeeded && !otherReasonText.trim())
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
