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
import { departmentService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";

export default function DepartmentUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const [department, setDepartment] = useState({
    status: "1",
  });
  const [initialDepartment, setInitialDepartment] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: departmentService.getById,
    setFormData: (data) => {
      setDepartment(cloneDeep(data));
      setInitialDepartment(cloneDeep(data));
    },
    enabled: !!id,
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Name is required."), maxLength(50), noEmoji()],
      status: [required("Status is required.")],
    },
    data: department,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(department, initialDepartment) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: departmentService.create,
    // Other forms' cached Department dropdowns are refreshed after a save
    invalidates: "/department",
    updateFn: departmentService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(), // Returns errors object from useFormValidation
    transformData: (data) => ({
      ...data,
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => showError("Error", msg),
  });

  // Handle form submission
  const handleSubmit = () => submit(department);
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Department | Parthoffset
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
                    value={department.name}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 50) {
                        setDepartment({
                          ...department,
                          name: val,
                        });
                      }
                    }}
                    collection={"department"}
                    validationField={"name"}
                    validationValue={department.name}
                    objectId={id}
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
                formData={department}
                setFormData={setDepartment}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
              {id && (
                <CreatedInfoFields
                  createdAt={department.createdAt}
                  createdBy={department.createdBy}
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
                {id ? "Update Department" : "Create Department +"}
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
