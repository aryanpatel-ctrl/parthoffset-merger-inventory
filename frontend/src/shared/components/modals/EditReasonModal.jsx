import React, { useState, useEffect } from "react";
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  AlertDialogCloseButton,
  Button,
  Text,
  Box,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Checkbox,
  Input,
  Portal,
} from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";
import useReasons from "../../../hooks/useReasons";


export default function EditReasonModal({
  isOpen,
  onClose,
  onConfirm,
  title = "Edit Complete Record",
  description = "Editing this record may affect related records. Do you want to continue?",
}) {
  // Why a completed record is edited: Master › Reasons › Process step change (owner 2026-11-21: never typed here); one
  // that needs a note ("Other") is kept as "<words>: <note>"
  const { options, find } = useReasons("step_edit");
  const EDIT_REASONS = options.map((o) => o.label);
  const noteNeeded = (r) => !!find(r)?.needsNote;
  const [selectedReasons, setSelectedReasons] = useState([]);
  const [otherReason, setOtherReason] = useState("");
  const [otherReasonError, setOtherReasonError] = useState("");
  const cancelRef = React.useRef();
  const otherInputRef = React.useRef(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedReasons([]);
      setOtherReason("");
      setOtherReasonError("");
    }
  }, [isOpen]);

  const isOtherSelected = selectedReasons.some(noteNeeded);

  useEffect(() => {
    if (isOtherSelected) {
      const timer = setTimeout(() => {
        try {
          otherInputRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          otherInputRef.current?.focus();
        } catch (_) {}
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [isOtherSelected]);

  const handleToggleReason = (reason) => {
    setSelectedReasons((prev) => {
      const isSelected = prev.includes(reason);
      if (isSelected) {
        if (noteNeeded(reason)) {
          setOtherReason("");
          setOtherReasonError("");
        }
        return prev.filter((r) => r !== reason);
      } else {
        return [...prev, reason];
      }
    });
  };

  const handleConfirm = async () => {
    if (selectedReasons.length === 0) return;

    if (selectedReasons.some(noteNeeded)) {
      const trimmedOther = otherReason.trim();
      if (!trimmedOther) {
        setOtherReasonError("Other reason is required.");
        return;
      }
    }

    const finalReasons = selectedReasons.map((r) =>
      noteNeeded(r) ? `${r}: ${otherReason.trim()}` : r
    );

    // A reason that could not be saved (onConfirm says false) keeps the dialog open
    if ((await onConfirm(finalReasons)) === false) return;
    onClose();
  };

  const isConfirmDisabled =
    selectedReasons.length === 0 ||
    (selectedReasons.some(noteNeeded) && !otherReason.trim());

  return (
    <AlertDialog
      isOpen={isOpen}
      leastDestructiveRef={cancelRef}
      onClose={onClose}
      isCentered
    >
      <AlertDialogOverlay>
        <AlertDialogContent borderRadius="md">
          <AlertDialogHeader fontSize="lg" fontWeight="bold" pt={5} pb={2}>
            {title}
          </AlertDialogHeader>

          <AlertDialogCloseButton />

          <AlertDialogBody>
            <Text mb={4} fontSize="sm" color="gray.600">
              {description}
            </Text>

            <Box mb={2}>
              <Text fontWeight="semibold" mb={1} fontSize="sm">
                Reason for editing:
              </Text>
              <Menu
                closeOnSelect={false}
                placement="top-start"
                flip={true}
                strategy="fixed"
                matchWidth
              >
                {({ onClose: closeMenu }) => (
                  <>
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
                          <Text key={i} fontSize="xs" whiteSpace="normal" color="gray.800">
                            • {noteNeeded(r) && otherReason.trim() ? `${r}: ${otherReason.trim()}` : r}
                          </Text>
                        ))
                      ) : (
                        <Text fontSize="xs" color="gray.400">
                          Select Reason
                        </Text>
                      )}
                    </MenuButton>
                    <Portal>
                      <MenuList
                        w="100%"
                        maxH="min(300px, 42vh)"
                        overflowY="auto"
                        p={2}
                        zIndex={1600}
                        sx={{
                          "&::-webkit-scrollbar": { width: "4px" },
                          "&::-webkit-scrollbar-track": { background: "transparent" },
                          "&::-webkit-scrollbar-thumb": {
                            background: "#CBD5E0",
                            borderRadius: "10px",
                          },
                        }}
                      >
                        {EDIT_REASONS.map((reason) => {
                          const isSelected = selectedReasons.includes(reason);
                          const isOther = noteNeeded(reason);

                          return (
                            <React.Fragment key={reason}>
                              <MenuItem
                                bg={isSelected ? "#275B9B" : "transparent"}
                                color={isSelected ? "white" : "inherit"}
                                _hover={{
                                  bg: isSelected ? "#275B9B" : "#e2eaf3",
                                  color: isSelected ? "white" : "inherit",
                                }}
                                _focus={{
                                  bg: isSelected ? "#275B9B" : "#e2eaf3",
                                  color: isSelected ? "white" : "inherit",
                                }}
                                p={0}
                                onClick={() => handleToggleReason(reason)}
                              >
                                <Checkbox
                                  isChecked={isSelected}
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

                              {isOther && isSelected && (
                                <Box
                                  px={3}
                                  py={2}
                                  bg="gray.50"
                                  borderBottom="1px solid"
                                  borderColor="gray.200"
                                  onClick={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                >
                                  <Input
                                    ref={otherInputRef}
                                    size="sm"
                                    placeholder="Enter other reason..."
                                    value={otherReason}
                                    onChange={(e) => {
                                      setOtherReason(e.target.value);
                                      if (otherReasonError) setOtherReasonError("");
                                    }}
                                    onKeyDown={(e) => {
                                      e.stopPropagation();
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        closeMenu();
                                      }
                                    }}
                                    borderColor={otherReasonError ? "red.500" : "gray.300"}
                                    _hover={{ borderColor: otherReasonError ? "red.500" : "gray.400" }}
                                    _focus={{ borderColor: "#275B9B", bg: "white" }}
                                    borderRadius="md"
                                    fontSize="xs"
                                    bg="white"
                                  />
                                  {otherReasonError && (
                                    <Text fontSize="10px" color="red.500" mt={1}>
                                      {otherReasonError}
                                    </Text>
                                  )}
                                </Box>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </MenuList>
                    </Portal>
                  </>
                )}
              </Menu>
            </Box>
          </AlertDialogBody>

          <AlertDialogFooter pt={4} pb={5}>
            <Button
              ref={cancelRef}
              onClick={onClose}
              variant="ghost"
              size="sm"
              fontWeight="semibold"
            >
              Cancel
            </Button>
            <Button
              bg="#275B9B"
              color="white"
              _hover={{ bg: "#1e477a" }}
              _disabled={{ bg: "#90cdf4", cursor: "not-allowed", opacity: 0.7 }}
              isDisabled={isConfirmDisabled}
              onClick={handleConfirm}
              ml={3}
              size="sm"
              px={5}
              fontWeight="semibold"
            >
              Edit
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
