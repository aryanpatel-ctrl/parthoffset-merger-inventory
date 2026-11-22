import React, { useState, useEffect } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  Button,
  FormControl,
  FormLabel,
  FormErrorMessage,
} from "@chakra-ui/react";
import CustomInput from "../forms/CustomInput";
import CustomButton from "../forms/CustomButton";

const CustomModal = ({
  isOpen,
  onClose,
  onSubmit,
  modelName,
  textLabel,
  placeHolder,
  finalFocusRef,
  validate,
}) => {
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) {
      setName(""); // reset input on close
      setError(""); // reset error on close
    }
  }, [isOpen]);

  // The caller may answer with a message (the server refused): shown under the box and the popup stays open
  const submitName = async (val) => {
    const refusal = await onSubmit(val);
    if (typeof refusal === "string" && refusal) {
      setError(refusal);
      return;
    }
    onClose();
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(`${textLabel} is required.`);
      return;
    }

    const val = name.trim();
    const modelLower = modelName.toLowerCase();
    const isProduct = modelLower.includes("product");

    // Emoji check for all (but specifically requested for product)
    const emojiRegex = /\p{Extended_Pictographic}/u;
    if (emojiRegex.test(val)) {
      setError("Emojis are not allowed.");
      return;
    }

    if (isProduct) {
      // For products, "remove all validation" except required and no emojis
      if (typeof validate === "function") {
        const externalError = validate(val);
        if (externalError) {
          setError(externalError);
          return;
        }
      }
      setError("");
      await submitName(val);
      return;
    }

    // Determine if alphanumeric or alphabetic based on model name for other types
    const isAlphanumeric =
      modelLower.includes("paper") ||
      modelLower.includes("lamination");

    let regex;
    if (isAlphanumeric) {
      regex = /^[\x20-\x7E]+$/;
    } else {
      regex = /^[a-zA-Z\s]+$/;
    }

    if (!regex.test(val)) {
      setError(
        isAlphanumeric
          ? "Only standard characters are allowed (no emojis)."
          : "Only letters and spaces allowed."
      );
      return;
    }

    if (val.length < 3) {
      setError("Minimum 3 characters required.");
      return;
    }

    const maxLen = 25;

    if (val.length > maxLen) {
      setError(`Maximum ${maxLen} characters allowed.`);
      return;
    }

    if (typeof validate === "function") {
      const externalError = validate(val);
      if (externalError) {
        setError(externalError);
        return;
      }
    }

    setError("");
    await submitName(val);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" closeOnOverlayClick={false} finalFocusRef={finalFocusRef}>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize={"md"}>Add New {modelName}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <FormControl isRequired isInvalid={!!error}>
            <FormLabel>{textLabel}</FormLabel>
            <CustomInput
              placeholder={placeHolder}
              value={name}
              onChange={(e) => {
                const val = e.target.value;
                const modelLower = modelName.toLowerCase();
                const isProduct = modelLower.includes("product");
                const maxLen = isProduct ? 50 : 25;
                if (val.length <= maxLen) {
                  setName(val);
                }
                if (error) setError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleSubmit();
                }
              }}
            />
            {error && <FormErrorMessage>{error}</FormErrorMessage>}
          </FormControl>
        </ModalBody>
        <ModalFooter>
          <CustomButton
            onClick={handleSubmit}
            me={2}
            size="sm"
            h="32px"
            px={4}
            fontSize="sm"
            borderRadius="md"
          >
            Add
          </CustomButton>
          <CustomButton
            designType={3}
            onClick={onClose}
            size="sm"
            h="32px"
            px={4}
            fontSize="sm"
            borderRadius="md"
          >
            Cancel
          </CustomButton>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default CustomModal;
