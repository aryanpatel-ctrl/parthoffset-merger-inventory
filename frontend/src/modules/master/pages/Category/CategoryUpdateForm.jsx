import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import { FormControl, FormErrorMessage, Grid, GridItem } from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useState, useEffect, useMemo } from "react";
import { CustomFormLabel, CustomInput, CustomMultiSelect, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import _ from "../../../../utils/lodashLite";
import { categoryService, paperTypeService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";

/**
 * Helper function to calculate Category Code abbreviation for preview
 */
export const getCategoryCodePreview = (categoryName) => {
  if (!categoryName) return "";
  let name = String(categoryName).trim();
  name = name.replace(/^PARC[\s-]+/i, "").trim();

  let code = "";
  const lower = name.toLowerCase();
  if (lower === "box") code = "BO";
  else if (lower === "brochure") code = "BR";
  else if (lower === "label") code = "LB";
  else if (lower === "catch cover") code = "CC";
  else if (lower === "leaflet") code = "LF";
  else if (lower === "table calendar") code = "TC";
  else if (lower === "visual - ad" || lower === "visual ad" || lower === "visual-ad") code = "VA";
  else if (lower === "wall calendar") code = "WC";
  else {
    const words = name.split(/[\s-]+/).filter(Boolean);
    if (words.length >= 2) {
      code = (words[0][0] + words[1][0]).toUpperCase();
    } else if (words.length === 1 && words[0].length >= 2) {
      code = words[0].substring(0, 2).toUpperCase();
    } else {
      code = name.substring(0, 2).toUpperCase();
    }
  }

  return code ? `PARC-${code}` : "";
};

export default function CategoryUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading,
    setLoading,
    errors,
    setErrors,
    showSuccess,
    showError,
  } = useFormState({ propId, isReadOnly });

  const [category, setCategory] = useState({
    name: "",
    code: "",
    allowedPaperTypes: [],
    status: "1",
  });
  const [initialCategory, setInitialCategory] = useState(null);
  const [paperTypes, setPaperTypes] = useState([]);

  // Fetch paper types for multiselect dropdown
  useEffect(() => {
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
  }, []);

  // Format paper type options for CustomMultiSelect
  const paperTypeOptions = useMemo(() => {
    return paperTypes.map((pt) => ({
      label: pt.name || pt.paperType || pt.title || "-",
      value: pt._id || pt.id,
    }));
  }, [paperTypes]);

  // Load category data when editing or viewing
  useFormData({
    id,
    fetchFn: categoryService.getById,
    setFormData: (data) => {
      const formattedPaperTypes = Array.isArray(data.allowedPaperTypes)
        ? data.allowedPaperTypes.map((pt) => (typeof pt === "object" ? pt._id || pt.id : pt))
        : [];
      const formattedData = {
        ...data,
        allowedPaperTypes: formattedPaperTypes,
        status: String(data.status ?? "1"),
        code: data.code || getCategoryCodePreview(data.name),
      };
      setCategory(_.cloneDeep(formattedData));
      setInitialCategory(_.cloneDeep(formattedData));
    },
    enabled: !!id,
  });

  // Validation rules
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      name: [required("Category Name is required."), maxLength(50), noEmoji()],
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
  const isDirty = id ? !_.isEqual(category, initialCategory) : true;

  // Handle submit using form submit hook
  const { submit } = useFormSubmit({
    createFn: categoryService.create,
    updateFn: categoryService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      code: getCategoryCodePreview(data.name),
      status: Number(data.status),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(category);

  // Computed live category code preview
  const liveCode = getCategoryCodePreview(category.name);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Category & Paper Type | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <Grid templateColumns={{ base: "1fr", md: "repeat(12, 1fr)" }} gap={4} w="100%">
            {/* 1. Category Name (Mandatory) - 3 Columns */}
            <GridItem colSpan={{ base: 12, md: 3 }}>
              <FormControl isRequired isInvalid={!!mergedErrors.name}>
                <CustomFormLabel>Category Name</CustomFormLabel>
                <CustomInput
                  placeholder="Enter Category Name"
                  value={category.name}
                  isReadOnly={isReadOnly}
                  onChange={(e) => {
                    const val = e.target.value.replace(
                      /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g,
                      ""
                    );
                    if (val.length <= 50) {
                      setCategory({
                        ...category,
                        name: val,
                        code: getCategoryCodePreview(val),
                      });
                    }
                  }}
                  collection={"category"}
                  validationField={"name"}
                  validationValue={category.name}
                  objectId={id}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors.name && (
                  <FormErrorMessage>{mergedErrors.name}</FormErrorMessage>
                )}
              </FormControl>
            </GridItem>

            {/* 2. Map Paper Type (Mandatory Multiselect) - 5 Columns (Wider for tags!) */}
            <GridItem colSpan={{ base: 12, md: 5 }}>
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
                  isReadOnly={isReadOnly}
                  isdisabled={isReadOnly}
                  w="100%"
                />
                {mergedErrors.allowedPaperTypes && (
                  <FormErrorMessage>{mergedErrors.allowedPaperTypes}</FormErrorMessage>
                )}
              </FormControl>
            </GridItem>

            {/* 3. Category Code (Auto-generated) - 2 Columns */}
            <GridItem colSpan={{ base: 12, md: 2 }}>
              <FormControl>
                <CustomFormLabel>Category Code</CustomFormLabel>
                <CustomInput
                  placeholder="Auto-generated Code"
                  value={liveCode || category.code || ""}
                  isReadOnly={true}
                  isDisabled={true}
                  style={{ height: "1.5rem", fontSize: "0.75rem", fontWeight: "bold", color: "#275B9B" }}
                />
              </FormControl>
            </GridItem>

            {/* 4. Status (Mandatory Dropdown) - 2 Columns (Compact!) */}
            <GridItem colSpan={{ base: 12, md: 2 }}>
              <StatusSelect
                formData={category}
                setFormData={setCategory}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
            </GridItem>
            {id && (
              <CreatedInfoFields
                createdAt={category.createdAt}
                createdBy={category.createdBy}
                colSpan={{ base: 12, md: 3 }}
              />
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
                {id ? "Update Category" : "Create Category +"}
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
              onClick={onClose || (() => navigate(-1))}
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
