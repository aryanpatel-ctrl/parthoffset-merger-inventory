import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import { Checkbox, FormControl, FormErrorMessage, Grid, GridItem, Text } from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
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
    allowsBinding: false,
    uncoated: false,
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
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Paper Type Name is required."), maxLength(100, "Maximum 100 characters allowed."), noEmoji("Emojis are not allowed.")],
    },
    data: paperType,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !_.isEqual(paperType, initialPaperType) : true;

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (field) => {
    clearError(field);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));
  };

  // Use centralized form submit hook
  const { submit } = useFormSubmit({
    createFn: paperTypeService.create,
    updateFn: paperTypeService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    // The code is the server's to give (made from the name, kept when the name is not changed): it is not sent
    transformData: (data) => {
      const { code: _code, ...rest } = data; // eslint-disable-line no-unused-vars
      return { ...rest, name: String(data.name || "").trim(), status: Number(data.status) };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => {
      // A name already used is said under the Name box, not as a toast
      const text = String(msg || "");
      if (/already exists|needs a name|name is at most/i.test(text)) {
        setErrors((prev) => ({ ...prev, name: text }));
        return;
      }
      showError("Error", text);
    },
  });

  const handleSubmit = () => submit(paperType);

  // The code shown: a saved paper type's own (until its name is changed); a new one's as the name will make it
  const liveCode = id && initialPaperType && initialPaperType.name === paperType.name ? paperType.code : getPaperTypeCodePreview(paperType.name);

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
                  maxLength={100}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPaperType((prev) => ({ ...prev, name: val }));
                    clearField("name");
                  }}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors.name && (
                  <FormErrorMessage>{mergedErrors.name}</FormErrorMessage>
                )}
              </FormControl>
            </GridItem>

            {/* 2. Paper Type Code (Auto-generated) */}
            <GridItem colSpan={{ base: 12, md: 7 }}>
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

            {/* Owner 2026-11-21: a calendar's binding is offered on this paper (was a list of paper names in the order form) */}
            <GridItem colSpan={{ base: 12, md: 4 }}>
              <FormControl>
                <CustomFormLabel>Binding</CustomFormLabel>
                <Checkbox size="sm" isChecked={!!paperType.allowsBinding} isDisabled={isReadOnly} onChange={(e) => setPaperType({ ...paperType, allowsBinding: e.target.checked })}>Binding allowed</Checkbox>
                {/* Owner 2026-11-22: the ink calculator lays more ink on uncoated paper (was a list of quality names) */}
                <Checkbox size="sm" ml={4} isChecked={!!paperType.uncoated} isDisabled={isReadOnly} onChange={(e) => setPaperType({ ...paperType, uncoated: e.target.checked })} data-testid="paper-type-uncoated">Uncoated (more ink)</Checkbox>
                <Text fontSize="xs" color="gray.500" mt={1}>A calendar&apos;s order on this paper offers its binding.</Text>
              </FormControl>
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
