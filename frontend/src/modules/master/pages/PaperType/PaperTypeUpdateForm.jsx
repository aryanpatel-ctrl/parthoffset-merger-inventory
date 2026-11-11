import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import { FormControl, FormErrorMessage, Grid, GridItem } from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useState } from "react";
import { CustomFormLabel, CustomInput, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import _ from "../../../../utils/lodashLite";
import { paperTypeService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";

/**
 * Helper function to calculate Paper Type Code abbreviation for live preview
 * e.g., Art Paper -> PARPT-AP, Maplitho -> PARPT-MA, FBB -> PARPT-FB
 */
export const getPaperTypeCodePreview = (name) => {
  if (!name) return "";
  let cleanName = String(name).trim();
  cleanName = cleanName.replace(/^PARPT[\s-]+/i, "").trim();

  let code = "";
  const words = cleanName.split(/[\s-]+/).filter(Boolean);
  if (words.length >= 2) {
    code = (words[0][0] + words[1][0]).toUpperCase();
  } else if (words.length === 1 && words[0].length >= 2) {
    code = words[0].substring(0, 2).toUpperCase();
  } else {
    code = cleanName.substring(0, 2).toUpperCase();
  }

  return code ? `PARPT-${code}` : "";
};

export default function PaperTypeUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const [paperType, setPaperType] = useState({
    name: "",
    code: "",
    status: "1",
  });
  const [initialPaperType, setInitialPaperType] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: paperTypeService.getById,
    setFormData: (data) => {
      setPaperType(_.cloneDeep(data));
      setInitialPaperType(_.cloneDeep(data));
    },
    enabled: !!id,
  });

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Paper Type Name is required."), maxLength(100), noEmoji()],
      status: [required("Status is required.")],
    },
    data: paperType,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !_.isEqual(paperType, initialPaperType) : true;

  // Use centralized form submit hook
  const { submit } = useFormSubmit({
    createFn: paperTypeService.create,
    updateFn: paperTypeService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      code: getPaperTypeCodePreview(data.name),
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(paperType);

  // Computed live paper type code preview
  const liveCode = getPaperTypeCodePreview(paperType.name);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Paper Type | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <Grid templateColumns={{ base: "1fr", md: "repeat(12, 1fr)" }} gap={4} w="100%">
            {/* 1. Paper Type Name (Mandatory) */}
            <GridItem colSpan={{ base: 12, md: 5 }}>
              <FormControl isRequired isInvalid={!!mergedErrors.name}>
                <CustomFormLabel>Paper Type Name</CustomFormLabel>
                <CustomInput
                  placeholder="Enter Paper Type Name"
                  value={paperType.name}
                  isReadOnly={isReadOnly}
                  onChange={(e) => {
                    const val = e.target.value.replace(
                      /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g,
                      ""
                    );
                    if (val.length <= 100) {
                      setPaperType({
                        ...paperType,
                        name: val,
                        code: getPaperTypeCodePreview(val),
                      });
                    }
                  }}
                  collection={"paperType"}
                  validationField={"name"}
                  validationValue={paperType.name}
                  objectId={id}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors.name && (
                  <FormErrorMessage>{mergedErrors.name}</FormErrorMessage>
                )}
              </FormControl>
            </GridItem>

            {/* 2. Paper Type Code (Auto-generated) */}
            <GridItem colSpan={{ base: 12, md: 4 }}>
              <FormControl>
                <CustomFormLabel>Paper Type Code</CustomFormLabel>
                <CustomInput
                  placeholder="Auto-generated Code"
                  value={liveCode || paperType.code || ""}
                  isReadOnly={true}
                  isDisabled={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    fontWeight: "bold",
                    color: "#275B9B",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* 3. Status (Mandatory Dropdown) */}
            <GridItem colSpan={{ base: 12, md: 3 }}>
              <StatusSelect
                formData={paperType}
                setFormData={setPaperType}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
            </GridItem>

            {id && (
              <GridItem colSpan={12}>
                <CreatedInfoFields
                  createdAt={paperType.createdAt}
                  createdBy={paperType.createdBy}
                />
              </GridItem>
            )}
          </Grid>
        </SectionLayout>

        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Paper Type" : "Create Paper Type +"}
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
