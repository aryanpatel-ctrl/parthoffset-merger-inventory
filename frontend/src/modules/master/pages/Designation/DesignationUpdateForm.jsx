import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import { FormControl, FormErrorMessage, Stack, VStack } from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useState } from "react";
import { CustomFormLabel, CustomInput, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { designationService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { useDuplicateCheck } from "../../../../hooks/useDuplicateCheck";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";

export default function DesignationUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const [designation, setDesignation] = useState({
    status: "1",
  });
  const [initialDesignation, setInitialDesignation] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: designationService.getById,
    setFormData: (data) => {
      setDesignation(cloneDeep(data));
      setInitialDesignation(cloneDeep(data));
    },
    enabled: !!id,
  });

  // Centralized validation using useFormValidation hook
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Name is required."), maxLength(50, "Maximum 50 characters allowed."), noEmoji("Emojis are not allowed.")],
    },
    data: designation,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(designation, initialDesignation) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: designationService.create,
    // Other forms' cached Designation dropdowns are refreshed after a save
    invalidates: "/designation",
    updateFn: designationService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(), // Returns errors object from useFormValidation
    transformData: (data) => ({
      ...data,
      name: String(data.name || "").trim(),
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => showError("Error", msg),
  });

  // Handle form submission
  // A second designation with the same name (capitals and spaces aside) is refused before anything is sent
  const isTaken = useDuplicateCheck();
  const checkNameFree = async () => {
    if (!designation.name?.trim() || validate().name) return true;
    if (await isTaken("designation", "name", designation.name, id)) {
      setErrors((prev) => ({ ...prev, name: "This designation already exists." }));
      return false;
    }
    return true;
  };
  const handleSubmit = async () => {
    if (Object.keys(validate()).length === 0 && !(await checkNameFree())) return;
    return submit(designation);
  };
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Designation | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <Stack
          direction={{ base: "column", md: "row" }}
          w={"100%"}
          alignItems={"flex-start"}
          gap={2}
        >
          <Stack w={{ base: "100%", md: "70%" }}>
            {" "}
            <SectionLayout>
              <VStack w={"100%"} alignItems={"flex-start"}>
                <FormControl isRequired isInvalid={mergedErrors.name}>
                  <CustomFormLabel>Name</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Name"
                    value={designation.name}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      setDesignation({ ...designation, name: e.target.value });
                      clearError("name");
                      if (errors.name) setErrors({ ...errors, name: "" });
                    }}
                    maxLength={50}
                    duplicateMessage="This designation already exists."
                    onBlur={checkNameFree}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {mergedErrors.name && (
                    <FormErrorMessage>{mergedErrors.name}</FormErrorMessage>
                  )}
                </FormControl>
              </VStack>
            </SectionLayout>
          </Stack>
          <Stack w={{ base: "100%", md: "30%" }}>
            <SectionLayout>
              <StatusSelect
                formData={designation}
                setFormData={setDesignation}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
              {id && (
                <CreatedInfoFields
                  createdAt={designation.createdAt}
                  createdBy={designation.createdBy}
                />
              )}
            </SectionLayout>
          </Stack>
        </Stack>
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Designation" : "Create Designation +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate(-1)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton
              designType={3}
              onClick={onClose}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>
    </>
  );
}
