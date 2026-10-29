import FormLayout from "../../../../Admin/layouts/FormLayout";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { Helmet } from "react-helmet";
import {
  Alert,
  AlertIcon,
  FormControl,
  FormErrorMessage,
  Box,
  SimpleGrid,
} from "@chakra-ui/react";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomFormHelperText from "../../../../shared/components/forms/CustomFormHelperText";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import { useEffect, useState, useMemo } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { roleService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required } from "../../../../utils/validationRules";

export default function PermissionUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const [permission, setPermission] = useState({
    permissionName: "",
    permissionValue: "",
    moduleName: "",
    actionType: "read",
    permissionCategory: "general",
    description: "",
    status: "1"
  });
  const [initialPermission, setInitialPermission] = useState(null);

  // Editing existing permission - locked fields cannot be changed
  const isEditing = !!id;

  // Centralized validation using useFormValidation hook
  // moduleName and actionType are only required when creating (not editing)
  const validationRules = useMemo(() => ({
    permissionName: isEditing ? [] : [required("Permission Name is required.")],
    status: [required("Status is required.")],
  }), [isEditing]);

  const { validate, errors: validationErrors } = useFormValidation({
    rules: validationRules,
    data: permission,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: roleService.getPermissionById,
    setFormData: (data) => {
      // Map legacy fields to new fields if needed
      const mapped = {
        ...data,
        permissionName: data.permissionName || data.name || "",
        permissionValue: data.permissionValue || data.value || "",
        moduleName: data.moduleName || "",
        actionType: data.actionType || "read",
        permissionCategory: data.permissionCategory || "general",
        description: data.description || "",
        status: String(data.status || 1),
      };
      setPermission(cloneDeep(mapped));
      setInitialPermission(cloneDeep(mapped));
    },
    enabled: !!id,
  });

  const toSnakeLower = (input) => {
    return String(input || "")
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.toLowerCase())
      .join("_");
  };

  const toCamel = (words) => {
    if (!Array.isArray(words) || words.length === 0) return "";
    const [first, ...rest] = words;
    return (
      String(first).toLowerCase() +
      rest.map((w) => String(w).charAt(0).toUpperCase() + String(w).slice(1).toLowerCase()).join("")
    );
  };

  // Beta-style: generate permissionValue automatically from permissionName.
  // Also derive required backend fields (moduleName + actionType) from permissionValue format "base_action".
  useEffect(() => {
    if (isEditing) return;
    if (!permission.permissionName) {
      setPermission((prev) => ({
        ...prev,
        permissionValue: "",
        moduleName: "",
        actionType: "read",
      }));
      return;
    }

    const generatedValue = toSnakeLower(permission.permissionName);
    const parts = generatedValue.split("_").filter(Boolean);
    const action = parts.length >= 2 ? parts[parts.length - 1] : "read";
    const baseWords = parts.length >= 2 ? parts.slice(0, -1) : parts;
    const base = toCamel(baseWords);

    setPermission((prev) => ({
      ...prev,
      permissionValue: generatedValue,
      moduleName: base,
      actionType: ["read", "create", "update", "delete"].includes(action) ? action : "read",
    }));
  }, [isEditing, permission.permissionName]);


  const isDirty = id ? !isEqual(permission, initialPermission) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit, isUpdate } = useFormSubmit({
    createFn: roleService.createPermission,
    updateFn: roleService.updatePermission,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(), // Returns errors object from useFormValidation
    transformData: (data) => {
      if (isUpdate) {
        // Only send editable fields for update (locked fields are blocked by backend)
        return {
          description: data.description,
          status: Number(data.status),
        };
      }
      // Create: full payload with all fields
      return {
        permissionName: data.permissionName,
        permissionValue: data.permissionValue,
        moduleName: data.moduleName,
        actionType: data.actionType,
        permissionCategory: data.permissionCategory,
        description: data.description,
        status: Number(data.status),
        // Also include legacy fields for backward compatibility
        name: data.permissionName,
        value: data.permissionValue,
      };
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate("/admin/permission");
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(permission);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Permission | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        {isEditing && !isReadOnly && (
          <Alert status="info" mb={4} borderRadius="md">
            <AlertIcon />
            Permission Name, Value, Module, and Action cannot be edited after creation.
          </Alert>
        )}

        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl
              isRequired={!isEditing}
              isInvalid={mergedErrors.permissionName}
              gridColumn={{ base: "span 1", md: "span 2" }}
            >
              <CustomFormLabel>Permission Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Permission Name"
                value={permission.permissionName}
                isReadOnly={isReadOnly || isEditing}
                isDisabled={isEditing}
                onChange={(e) => setPermission({ ...permission, permissionName: e.target.value })}
              />
              {mergedErrors.permissionName && (
                <FormErrorMessage>{mergedErrors.permissionName}</FormErrorMessage>
              )}
            </FormControl>

            <Box gridColumn={{ base: "span 1", md: "span 2" }}>
              <StatusSelect
                formData={permission}
                setFormData={setPermission}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
            </Box>

            <FormControl
              isRequired
              isDisabled={isEditing || isReadOnly}
              gridColumn={{ base: "span 1", md: "span 2" }}
            >
              <CustomFormLabel>Permission Category</CustomFormLabel>
              <CustomSelect
                placeholder="Select Permission Category"
                value={permission.permissionCategory}
                onChange={(e) =>
                  setPermission((prev) => ({
                    ...prev,
                    permissionCategory: e.target.value || "general",
                  }))
                }
                isReadOnly={isReadOnly || isEditing}
              >
                <option value="general">General</option>
                <option value="inventory">Inventory</option>
              </CustomSelect>
              <CustomFormHelperText>
                Selected category decides which tab this permission appears under in role management.
              </CustomFormHelperText>
            </FormControl>

            <FormControl gridColumn={{ base: "span 1", md: "span 2" }}>
              <CustomFormLabel>Permission Value</CustomFormLabel>
              <CustomInput
                placeholder="Enter Permission Value"
                value={permission.permissionValue}
                isReadOnly
                isDisabled
              />
              <CustomFormHelperText>
                Value will be generated automatically.
              </CustomFormHelperText>
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={permission.createdAt}
                createdBy={permission.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>

        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                size="sm"
                h="1.75rem"
                fontSize="0.75rem"
                px={4}
              >
                {id ? "Update Permission" : "Create Permission +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate(-1)}
                size="sm"
                h="1.75rem"
                fontSize="0.75rem"
                px={4}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton designType={3} onClick={onClose}>
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>
    </>
  );
}
