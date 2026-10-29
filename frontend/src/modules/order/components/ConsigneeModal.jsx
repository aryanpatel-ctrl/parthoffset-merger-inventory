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
    FormErrorMessage,
    VStack,
} from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";

const ConsigneeModal = ({ isOpen, onClose, onConfirm, initialData, finalFocusRef }) => {
    const [data, setData] = useState({
        consigneeName: "",
        consigneeAddress: "",
        consigneeGst: "",
    });
    const [errors, setErrors] = useState({});

    useEffect(() => {
        if (isOpen && initialData) {
            setData({
                consigneeName: initialData.consigneeName || "",
                consigneeAddress: initialData.consigneeAddress || "",
                consigneeGst: initialData.consigneeGst || "",
            });
        }
    }, [isOpen, initialData]);

    const validate = () => {
        let newErrors = {};
        const alphabeticRegex = /^[a-zA-Z\s]+$/;
        const alphanumericRegex = /^[a-zA-Z0-9\s]+$/;
        const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

        // Consignee Name - Min: 3, Max: 25, Alphabetic
        if (!data.consigneeName) {
            newErrors.consigneeName = "Consignee Name is required.";
        } else if (!alphabeticRegex.test(data.consigneeName)) {
            newErrors.consigneeName = "Only letters and spaces are allowed.";
        } else if (data.consigneeName.length < 3) {
            newErrors.consigneeName = "Minimum 3 characters required.";
        } else if (data.consigneeName.length > 25) {
            newErrors.consigneeName = "Maximum 25 characters allowed.";
        }

        // Consignee Address - Required, Max: 100, No Emojis
        if (!data.consigneeAddress) {
            newErrors.consigneeAddress = "Consignee Address is required.";
        }

        // Consignee GST - Optional but must be valid if provided
        if (data.consigneeGst) {
            if (!gstRegex.test(data.consigneeGst)) {
                newErrors.consigneeGst = "Invalid GST format.";
            } else if (data.consigneeGst.length !== 15) {
                newErrors.consigneeGst = "GST No must be exactly 15 characters.";
            }
        }

        setErrors(newErrors);
        return Object.keys(newErrors).length === 0;
    };

    const handleConfirm = () => {
        if (validate()) {
            onConfirm(data);
            onClose();
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} finalFocusRef={finalFocusRef} isCentered size="md" closeOnOverlayClick={false}>
            <ModalOverlay />
            <ModalContent>
                <ModalHeader fontSize="1rem">Consignee Details</ModalHeader>
                <ModalCloseButton />
                <ModalBody>
                    <VStack spacing={4}>
                        <FormControl isRequired isInvalid={errors.consigneeName}>
                            <CustomFormLabel>Consignee Name</CustomFormLabel>
                            <CustomInput
                                placeholder="Enter consignee name"
                                value={data.consigneeName}
                                onChange={(e) => {
                                    const val = e.target.value.replace(/[^a-zA-Z\s]/g, "");
                                    if (val.length <= 25) {
                                        setData({ ...data, consigneeName: val });
                                    }
                                }}
                            />
                            <FormErrorMessage>{errors.consigneeName}</FormErrorMessage>
                        </FormControl>

                        <FormControl isRequired isInvalid={errors.consigneeAddress}>
                            <CustomFormLabel>Consignee Address</CustomFormLabel>
                            <CustomInput
                                placeholder="Enter consignee address"
                                value={data.consigneeAddress}
                                as="textarea"
                                onChange={(e) => {
                                    const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                                    if (val.length <= 100) {
                                        setData({ ...data, consigneeAddress: val });
                                    }
                                }}
                                maxLength={100}
                            />
                            <FormErrorMessage>{errors.consigneeAddress}</FormErrorMessage>
                        </FormControl>

                        <FormControl isInvalid={errors.consigneeGst}>
                            <CustomFormLabel>Consignee GST</CustomFormLabel>
                            <CustomInput
                                placeholder="Enter consignee GST"
                                value={data.consigneeGst}
                                onChange={(e) => {
                                    const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
                                    if (val.length <= 15) {
                                        setData({ ...data, consigneeGst: val });
                                    }
                                }}
                            />
                            {errors.consigneeGst && <FormErrorMessage>{errors.consigneeGst}</FormErrorMessage>}
                        </FormControl>
                    </VStack>
                </ModalBody>

                <ModalFooter>
                    <Button variant="ghost" mr={3} onClick={onClose} size="sm" tabIndex={0}>
                        Cancel
                    </Button>
                    <Button colorScheme="blue" onClick={handleConfirm} size="sm" tabIndex={0}>
                        Confirm Details
                    </Button>
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
};

export default ConsigneeModal;
