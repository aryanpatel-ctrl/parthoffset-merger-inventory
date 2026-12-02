import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import { FormControl, FormErrorMessage, Grid, GridItem, Select, Text } from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { useState, useEffect, useMemo } from "react";
import { CustomFormLabel, CustomInput, CustomMultiSelect, CustomSelect, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import _ from "../../../../utils/lodashLite";
import { categoryService, paperTypeService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import useNextMasterCode from "../../../../hooks/useNextMasterCode";
import { required, maxLength, noEmoji } from "../../../../utils/validationRules";

/** What each of the server's process forms shows on the order's Process Selection (the list itself is the server's) */
const PROCESS_FORM_HINTS = {
  general: "Coating, lamination, foils, die-cut, emboss and pesting.",
  box: "A box's: its box style; back-to-back and window pesting, die-cut with emboss, and pesting.",
  catch_cover: "As general, laid out for a catch cover.",
  label: "A label's own fields; no pesting.",
  brochure: "A brochure's: its pages, and its binding.",
  leaflet: "A leaflet's: cutting and folding; no coating, lamination or foils.",
  calendar: "A calendar's: on a paper type that allows binding, its binding and pesting; otherwise as general.",
};

export default function CategoryUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  // The process forms: the server's list; the category's own stays shown while the list loads
  const { options: enumOptions } = useInventoryEnums();
  const processFormOptions = (current) => {
    const list = enumOptions("processForms");
    return current && !list.some((o) => o.value === current) ? [{ value: current, label: current }, ...list] : list;
  };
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
    processForm: "general",
    sizeDimensions: 2,
    status: "1",
  });
  // The person chose the size format: the name no longer sets it
  const [sizeChosen, setSizeChosen] = useState(false);
  const [initialCategory, setInitialCategory] = useState(null);
  const [paperTypes, setPaperTypes] = useState([]);
  // A new category's code as the server will make it from the name (its prefix is a setting)
  const nextCode = useNextMasterCode(categoryService.getNextCode, category.name, { enabled: !id && !isReadOnly });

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
        processForm: data.processForm || "general",
        sizeDimensions: Number(data.sizeDimensions) === 3 ? 3 : 2,
        code: data.code || "",
      };
      setCategory(_.cloneDeep(formattedData));
      setInitialCategory(_.cloneDeep(formattedData));
      setSizeChosen(true);
    },
    enabled: !!id,
  });

  // Validation rules
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      name: [
        required("Category Name is required."),
        maxLength(100, "Maximum 100 characters allowed."),
        noEmoji("Emojis are not allowed."),
        // The code is made from the name (and never changes): the name must give one (starting with a letter)
        // (the server's answer for this name; while it is on its way the server checks on save)
        (value) => {
          const text = String(value || "").trim();
          const answer = nextCode.answer;
          if (!text || id || !answer) return null;
          if (!answer.bare) return "Category Name must start with a letter, so its code can be made (e.g. Table Calendar: TC).";
          return answer.usedBy ? `Its code ${answer.code} is already used by ${answer.usedBy}: choose another name.` : null;
        },
      ],
      allowedPaperTypes: [
        (val) => (Array.isArray(val) && val.length > 0 ? null : "Map Paper Type is required."),
      ],
    },
    data: category,
  });

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (field) => {
    clearError(field);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));
  };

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
    // The code is the server's to give (made from the name) and never changes: it is not sent (a rename used to send a
    // new one, which the server refuses)
    transformData: (data) => {
      const { code: _code, ...rest } = data; // eslint-disable-line no-unused-vars
      return {
        ...rest,
        name: String(data.name || "").trim(),
        sizeDimensions: Number(data.sizeDimensions) === 3 ? 3 : 2,
        status: Number(data.status),
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => {
      // A refusal that belongs to one box is shown under it, not as a toast
      const text = String(msg || "");
      const own = [
        [/already exists|needs a name|name is at most|give category|code/i, "name"],
        [/paper type|inactive/i, "allowedPaperTypes"],
      ].find(([re]) => re.test(text));
      if (own) {
        setErrors((prev) => ({ ...prev, [own[1]]: text }));
        return;
      }
      showError("Error", text);
    },
  });

  const handleSubmit = () => submit(category);

  // The code shown: a saved category's own; a new one's as the name will make it
  const liveCode = id ? category.code : nextCode.code;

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
                  maxLength={100}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCategory((prev) => ({
                      ...prev,
                      name: val,
                      // A new category's size format follows its name (box, catch cover: 3 measures) until chosen
                      ...(sizeChosen ? {} : { sizeDimensions: ["box", "catch cover"].includes(val.trim().toLowerCase()) ? 3 : 2 }),
                    }));
                    clearField("name");
                  }}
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
                    setCategory((prev) => ({ ...prev, allowedPaperTypes: selectedValues }));
                    clearField("allowedPaperTypes");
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

            {/* Owner 2026-11-21: what its order's Process Selection shows, set here (never read from its name) */}
            <GridItem colSpan={{ base: 12, md: 4 }}>
              <FormControl>
                <CustomFormLabel>Process form</CustomFormLabel>
                <Select size="sm" value={category.processForm} isDisabled={isReadOnly} aria-label="Process form" onChange={(e) => setCategory({ ...category, processForm: e.target.value })}>
                  {processFormOptions(category.processForm).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
                <Text fontSize="xs" color="gray.500" mt={1}>{PROCESS_FORM_HINTS[category.processForm]}</Text>
              </FormControl>
            </GridItem>

            {/* 4. Size format: how many measures a product's size of this category has */}
            <GridItem colSpan={{ base: 12, md: 2 }}>
              <FormControl>
                <CustomFormLabel>Size Format</CustomFormLabel>
                <CustomSelect
                  aria-label="Size Format"
                  value={String(category.sizeDimensions)}
                  isReadOnly={isReadOnly}
                  isDisabled={isReadOnly}
                  onChange={(e) => {
                    setSizeChosen(true);
                    setCategory((prev) => ({ ...prev, sizeDimensions: Number(e.target.value) }));
                  }}
                >
                  <option value="2">L x B</option>
                  <option value="3">L x B x H</option>
                </CustomSelect>
              </FormControl>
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
