import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import {
  Box,
  FormControl,
  FormErrorMessage,
  SimpleGrid,
} from "@chakra-ui/react";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { useEffect, useState } from "react";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomFormHelperText from "../../../../shared/components/forms/CustomFormHelperText";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import ManagePermissions from "../../../../Admin/components/ManagePermissions";
import { roleService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, minLength, maxLength, noEmoji } from "../../../../utils/validationRules";



export default function RoleUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  // Fetch dropdowns using centralized hook
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    roles: { endpoint: "/role", params: { limit: 500 } },
  });
  const { roles = [] } = dropdowns;

  const [role, setRole] = useState({
    roleName: "",
    roleId: "",
    permissions: [],
    status: "1",
  });
  const [initialRole, setInitialRole] = useState(null);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: roleService.getById,
    setFormData: (data) => {
      setRole(cloneDeep(data));
      setInitialRole(cloneDeep(data));
    },
    enabled: !!id,
  });

  // Auto-generate roleId for new roles
  useEffect(() => {
    if (!id && roles.length > 0) {
      setRole((prev) => ({ ...prev, roleId: roles.length + 1 }));
    }
  }, [id, roles.length]);

  const updatePermission = (updatedPermissions) => {
    setRole((prevRole) => ({
      ...prevRole,
      permissions: updatedPermissions, // Replace with the updated list
    }));
  };

  // Centralized validation using useFormValidation hook
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      roleName: [
        required("Role Name is required."),
        minLength(3, "Minimum 3 characters required"),
        maxLength(50),
        noEmoji("Emojis are not allowed"),
      ],
      status: [required("Status is required.")],
    },
    data: role,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(role, initialRole) : true;

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: roleService.create,
    // Cached role dropdowns elsewhere are refreshed after a save
    invalidates: "/role",
    updateFn: roleService.update,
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

  const handleSubmit = () => submit(role);
  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Role | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.roleName}>
              <CustomFormLabel>Role Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Role Name"
                value={role.roleName}
                isReadOnly={isReadOnly || !!id}
                onChange={(e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setRole({
                      ...role,
                      roleName: val,
                    });
                  }
                }}
                collection={"role"}
                validationField={"roleName"}
                validationValue={role.roleName}
                objectId={id}
              />
              {mergedErrors.roleName && (
                <FormErrorMessage>{mergedErrors.roleName}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Role Id</CustomFormLabel>
              <CustomInput
                placeholder="Enter Role Id"
                value={id ? role?.roleId : roles?.length + 1}
                onChange={(e) =>
                  setRole({
                    ...role,
                    roleId: e.target.value,
                  })
                }
                isReadOnly
              />
              <CustomFormHelperText>
                Role Id will be generated Automatically
              </CustomFormHelperText>
            </FormControl>

            <Box>
              <StatusSelect
                formData={role}
                setFormData={setRole}
                errors={mergedErrors}
                isReadOnly={isReadOnly}
              />
            </Box>
            {id && (
              <CreatedInfoFields
                createdAt={role?.createdAt}
                createdBy={role?.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>
        <Box>
          <SectionLayout>
            <ManagePermissions
              title="Role Permissions Management"
              inheritedPermissions={[]} // Roles do not have inherited permissions
              extraPermissions={role?.permissions || []}
              revokedPermissions={[]} // Roles do not have revoked permissions
              updateExtraPermissions={updatePermission}
              isReadOnly={isReadOnly}
            />
          </SectionLayout>
        </Box>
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
                {id ? "Update Role" : "Create Role +"}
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
            <CustomButton
              designType={3}
              onClick={onClose}
              size="sm"
              h="1.75rem"
              fontSize="0.75rem"
              px={4}
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>
    </>
  );
}
