import { useState, useEffect, useMemo } from "react";
import { categoryService, paperTypeService } from "../../../api/services";
import { useCustomToast } from "../../../hooks";
import { useFormValidation } from "../../../hooks/useFormValidation";
import { required, maxLength } from "../../../utils/validationRules";
import {
  FormControl,
  FormErrorMessage,
  Modal,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  ModalBody,
  ModalFooter,
  VStack,
} from "@chakra-ui/react";
import CustomFormLabel from "../forms/CustomFormLabel";
import CustomInput from "../forms/CustomInput";
import CustomMultiSelect from "../forms/CustomMultiSelect";
import CustomButton from "../forms/CustomButton";
import StatusSelect from "../../../Admin/components/StatusSelect";
import { getCategoryCodePreview } from "../../../modules/master/pages/Category/CategoryUpdateForm";

export default function CustomCategoryModel({ isOpen, onClose, onSuccess }) {
  const { showSuccess, showError } = useCustomToast();
  const [category, setCategory] = useState({
    name: "",
    code: "",
    allowedPaperTypes: [],
    status: "1",
  });
  const [paperTypes, setPaperTypes] = useState([]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (isOpen) {
      const fetchPaperTypes = async () => {
        try {
          const response = await paperTypeService.getAll({ limit: 500, status: 1 });
          let list = [];
          if (response?.data && Array.isArray(response.data)) {
            list = response.data;
          } else if (response?.data?.data && Array.isArray(response.data.data)) {
            list = response.data.data;
          } else if (Array.isArray(response)) {
            list = response;
          }
          setPaperTypes(list);
        } catch (err) {
          console.error("Error fetching paper types:", err);
        }
      };
      fetchPaperTypes();
    }
  }, [isOpen]);

  const paperTypeOptions = useMemo(() => {
    return paperTypes.map((pt) => ({
      label: pt.name || pt.paperType || pt.title || "-",
      value: pt._id || pt.id,
    }));
  }, [paperTypes]);

  // Validation rules
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Category Name is required."), maxLength(50)],
      allowedPaperTypes: [
        {
          validate: (val) => Array.isArray(val) && val.length > 0,
          message: "Map Paper Type is required.",
        },
      ],
      status: [required("Status is required.")],
    },
    data: category,
  });

  const mergedErrors = { ...errors, ...validationErrors };

  const create = async () => {
    const validationResult = validate();
    if (Object.keys(validationResult).length > 0) return;
    try {
      const payload = {
        ...category,
        code: getCategoryCodePreview(category.name),
        status: Number(category.status),
      };
      const response = await categoryService.create(payload);
      if (response.status === true || response.status) {
        showSuccess("Success", "Category created successfully");
        if (onSuccess) onSuccess();
        onClose();
        setCategory({ name: "", code: "", allowedPaperTypes: [], status: "1" });
        setErrors({});
      } else {
        showError("Error", response.message || "Failed to create category");
      }
    } catch (error) {
      const errData = error?.data || error;
      if (errData?.errorFields && errData.errorFields.length > 0) {
        const fieldErrs = {};
        errData.errorFields.forEach((ef) => {
          if (ef.field && ef.message) {
            fieldErrs[ef.field] = ef.message;
          }
        });
        setErrors(fieldErrs);
      } else {
        showError("Error", error.message || "Failed to create category");
      }
    }
  };

  const liveCode = getCategoryCodePreview(category.name);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">Add New Category</ModalHeader>

        <ModalBody pb={6}>
          <VStack spacing={4} align="stretch">
            {/* Category Name */}
            <FormControl isRequired isInvalid={!!mergedErrors.name}>
              <CustomFormLabel>Category Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Category Name"
                value={category.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setCategory({
                    ...category,
                    name: val,
                    code: getCategoryCodePreview(val),
                  });
                }}
                maxLength={50}
                collection="category"
                validationField="name"
                validationValue={category.name}
              />
              {mergedErrors.name && <FormErrorMessage>{mergedErrors.name}</FormErrorMessage>}
            </FormControl>

            {/* Map Paper Type */}
            <FormControl isRequired isInvalid={!!mergedErrors.allowedPaperTypes}>
              <CustomFormLabel>Map Paper Type</CustomFormLabel>
              <CustomMultiSelect
                options={paperTypeOptions}
                value={category.allowedPaperTypes}
                onChange={(selectedValues) => {
                  setCategory({
                    ...category,
                    allowedPaperTypes: selectedValues,
                  });
                }}
                placeholder="Select Mapped Paper Types"
                w="100%"
              />
              {mergedErrors.allowedPaperTypes && (
                <FormErrorMessage>{mergedErrors.allowedPaperTypes}</FormErrorMessage>
              )}
            </FormControl>

            {/* Category Code (Auto-generated) */}
            <FormControl>
              <CustomFormLabel>Category Code (Auto-generated)</CustomFormLabel>
              <CustomInput
                placeholder="Auto-generated Code"
                value={liveCode || category.code || ""}
                isReadOnly={true}
                isDisabled={true}
                style={{ fontWeight: "bold", color: "#275B9B" }}
              />
            </FormControl>

            {/* Status */}
            <StatusSelect
              formData={category}
              setFormData={setCategory}
              errors={mergedErrors}
            />
          </VStack>
        </ModalBody>

        <ModalFooter>
          <CustomButton onClick={create}>Add</CustomButton>
          <CustomButton designType={3} ml={3} onClick={onClose}>
            Cancel
          </CustomButton>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}