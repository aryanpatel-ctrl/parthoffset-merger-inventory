import { useEffect, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { FormControl, FormErrorMessage, SimpleGrid, Text, VStack, Stack, Box, Alert, AlertIcon } from "@chakra-ui/react";
import { userService, departmentService, designationService, authService } from "../../../../api/services";
import { useUser } from "../../../../Admin/context/UserContext";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import ManagePermissions from "../../../../Admin/components/ManagePermissions";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import CustomModel from "../../../../shared/components/modals/CustomModel";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import { Helmet } from "react-helmet";
import { normalizeId } from "../../../../utils/dataUtils";
import { useFormState } from "../../../../hooks/useFormState";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";


// user update form

export default function UserUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const { user: contextUser, updateUser } = useUser();

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    roles: { endpoint: "/role", params: { status: 1, limit: 500 } },
    departments: { endpoint: "/department", params: { status: 1, limit: 500 } },
    designations: { endpoint: "/designation", params: { status: 1, limit: 500 } },
  });

  const { roles = [], departments = [], designations = [] } = dropdowns;
  const [permissions, setPermissions] = useState([]);
  const [isDepartmentOpen, setIsDepartmentOpen] = useState(false);
  const [isDesignationOpen, setIsDesignationOpen] = useState(false);

  const [user, setUser] = useState({
    name: "",
    email: "",
    userName: "",
    number: "",
    department: "",
    designation: "",
    roles: [],
    extraPermissions: [],
    revokedPermissions: [],
    status: "1",
  });
  const [initialUser, setInitialUser] = useState(null);  /**
   * Calculate base permissions from roles.
   * These will be passed to ManagePermissions as "Inherited".
   */
  const [inheritedPermissions, setInheritedPermissions] = useState([]);
  const isPermissionMatrixReadOnly = isReadOnly || Boolean(id);

  useEffect(() => {
    if (!user.roles || !roles.length) {
      setInheritedPermissions([]);
      return;
    }

    const baseSet = new Set();
    user.roles.forEach((r) => {
      // Role can be an ID or a populated object
      const roleId = typeof r === "object" ? String(r._id) : String(r);
      const roleObj = roles.find(masterRole => String(masterRole._id) === roleId);
      
      if (roleObj && Array.isArray(roleObj.permissions)) {
        roleObj.permissions.forEach(p => baseSet.add(p));
      } else if (typeof r === "object" && Array.isArray(r.permissions)) {
        // Fallback: if user.roles is already populated with permissions
        r.permissions.forEach(p => baseSet.add(p));
      }
    });

    setInheritedPermissions([...baseSet]);
  }, [user.roles, roles]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: userService.getById,
    setFormData: (data) => {
      // Remove password if it exists to avoid double-hashing on update
      const cleanData = { ...data };
      if (cleanData.password) delete cleanData.password;
      cleanData.roles = Array.isArray(cleanData.roles) ? cleanData.roles.slice(0, 1) : [];
      setUser(cloneDeep(cleanData));
      setInitialUser(cloneDeep(cleanData));
    },
    enabled: !!id,
  });




  // Validation function - returns errors object
  const validate = (data) => {
    const newErrors = {};
    const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;

    if (!data.name) {
      newErrors.name = "Name is required.";
    } else if (data.name.length < 1) {
      newErrors.name = "Minimum 1 character required";
    } else if (data.name.length > 50) {
      newErrors.name = "Maximum 50 characters allowed";
    } else if (emojiRegex.test(data.name)) {
      newErrors.name = "Emojis are not allowed.";
    }

    if (!id && !data.userName) {
      // Username is auto-generated in backend on create
    } else if (id && !data.userName) {
      newErrors.userName = "User name is required.";
    } else if (data.userName && data.userName.length < 3) {
      newErrors.userName = "Minimum 3 characters required";
    } else if (data.userName && data.userName.length > 50) {
      newErrors.userName = "Maximum 50 characters allowed";
    } else if (data.userName && emojiRegex.test(data.userName)) {
      newErrors.userName = "Emojis are not allowed";
    }

    const number = String(data.number || "").trim();
    if (!number) {
      newErrors.number = "Mobile number is required.";
    } else if (!/^[0-9+\s]+$/.test(number)) {
      newErrors.number = "Mobile number must be numeric, '+', and spaces only.";
    } else if (number.length < 10) {
      newErrors.number = "Enter Valid Phone No.";
    }

    // Email Validation (required & valid format)
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{3,}$/;
    if (!data.email) {
      newErrors.email = "Email is required.";
    } else if (!emailRegex.test(data.email)) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (!data.department) newErrors.department = "Department is required.";
    if (!data.designation) newErrors.designation = "Designation is required.";
    if (!data.roles || data.roles.length === 0) {
      newErrors.roles = "Role is required.";
    } else if (data.roles.length > 1) {
      newErrors.roles = "Only one role can be selected.";
    }
    if (!data.status) newErrors.status = "Status is required.";

    return newErrors;
  };

  const isDirty = id ? !isEqual(user, initialUser) : true;

  const handleChange = (name, value) => {
    setUser((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: userService.create,
    // Cached user dropdowns elsewhere are refreshed after a save
    invalidates: "/user",
    updateFn: userService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate,
    transformData: (data) => ({
      ...data,
      status: Number(data.status),
      // Normalize ObjectId fields - they might be populated objects from fetch
      department: normalizeId(data.department) || null,
      designation: normalizeId(data.designation) || null,
      companyId: normalizeId(data.companyId) || null,
      roles: (data.roles || []).slice(0, 1).map(r => normalizeId(r)).filter(Boolean),
    }),
    onSuccess: async (res, msg) => {
      showSuccess("Success", msg);
      // If editing self, refresh user context
      if (id && String(id) === String(contextUser?._id)) {
        try {
          const freshResponse = await authService.getCurrentUser();
          if (freshResponse.status) {
            updateUser(freshResponse.data?.data || freshResponse.data);
          }
        } catch (err) {
          console.error("Error refreshing user context:", err);
        }
      }
      navigate(-1);
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(user);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} User | Parthoffset
        </title>
      </Helmet>
      <FormLayout onSave={handleSubmit}>
        <SectionLayout>
          <SimpleGrid
            columns={{ base: 1, md: 3 }}
            spacing={6}
            w="100%"
          >
            <FormControl isRequired isInvalid={errors.name}>
              <CustomFormLabel>Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Name"
                value={user.name}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  setUser({
                    ...user,
                    name: e.target.value,
                  });
                  if (errors.name) {
                    setErrors({ ...errors, name: "" });
                  }
                }}
                maxLength={50}
                collection={"user"}
                validationField={"name"}
                validationValue={user.name}
                objectId={id}
              />
              {errors.name && (
                <FormErrorMessage>{errors.name}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={errors.department}>
              <CustomFormLabel>Department</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Department"
                value={normalizeId(user.department) || ""}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === "__add_new__") {
                    setIsDepartmentOpen(true);
                  } else {
                    handleChange("department", value);
                  }
                }}
                isReadOnly={isReadOnly}
              >
                {!isReadOnly && (
                  <option value="__add_new__">➕ Add New Department</option>
                )}
                {departments?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
              </CustomSelect>
              {errors.department && (
                <FormErrorMessage>{errors.department}</FormErrorMessage>
              )}
            </FormControl>

            <CustomModal
              isOpen={isDepartmentOpen}
              onClose={() => setIsDepartmentOpen(false)}
              onSubmit={async (name) => {
                try {
                  const response = await departmentService.create({ name, status: 1 });
                  if (response.status === true || response.data) {
                    showSuccess("Success", "Department created");
                    setIsDepartmentOpen(false);
                    // Dropdown will refresh on next render via useMultipleDropdowns
                  }
                } catch (error) {
                  showError("Error", "Failed to create department");
                }
              }}
              modelName="Department"
              textLabel="Department Name"
              placeHolder="Enter Department Name"
            />

            <FormControl isRequired isInvalid={errors.designation}>
              <CustomFormLabel>Designation</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Designation"
                value={normalizeId(user.designation) || ""}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === "__add_new__") {
                    setIsDesignationOpen(true);
                  } else {
                    handleChange("designation", value);
                  }
                }}
                isReadOnly={isReadOnly}
              >
                {!isReadOnly && (
                  <option value="__add_new__">➕ Add New Designation</option>
                )}

                {designations?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
              </CustomSelect>
              {errors.designation && (
                <FormErrorMessage>{errors.designation}</FormErrorMessage>
              )}
            </FormControl>

            <CustomModal
              isOpen={isDesignationOpen}
              onClose={() => setIsDesignationOpen(false)}
              onSubmit={async (name) => {
                try {
                  const response = await designationService.create({ name, status: 1 });
                  if (response.status === true || response.data) {
                    showSuccess("Success", "Designation created");
                    setIsDesignationOpen(false);
                    // Dropdown will refresh on next render via useMultipleDropdowns
                  }
                } catch (error) {
                  showError("Error", "Failed to create designation");
                }
              }}
              modelName="Designation"
              textLabel="Designation Name"
              placeHolder="Enter Designation Name"
            />

            <FormControl isRequired isInvalid={errors.roles}>
              <CustomFormLabel>Role</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Role"
                value={normalizeId(user.roles?.[0]) || ""}
                onChange={(e) => {
                  const value = e.target.value;
                  setUser({
                    ...user,
                    roles: value ? [value] : [],
                  });
                  if (errors.roles) {
                    setErrors({ ...errors, roles: "" });
                  }
                }}
                isReadOnly={isReadOnly}
              >
                {roles?.map((er) => (
                  <option key={er._id} value={er._id}>
                    {er.roleName}
                  </option>
                ))}
              </CustomSelect>
              {errors.roles && (
                <FormErrorMessage>{errors.roles}</FormErrorMessage>
              )}
            </FormControl>
            {id && (
              <FormControl isRequired isInvalid={errors.userName}>
                <CustomFormLabel>User Name</CustomFormLabel>
                <CustomInput
                  placeholder="Enter User Name"
                  value={user.userName}
                  isReadOnly={isReadOnly || !!id}
                  onChange={(e) => {
                    if (e.target.value.length <= 50) {
                      setUser({
                        ...user,
                        userName: e.target.value,
                      });
                      if (errors.userName) {
                        setErrors({ ...errors, userName: "" });
                      }
                    }
                  }}
                  collection={"user"}
                  validationField={"userName"}
                  validationValue={user.userName}
                  objectId={id}
                />
                {errors.userName && (
                  <FormErrorMessage>{errors.userName}</FormErrorMessage>
                )}
              </FormControl>
            )}
            <FormControl isRequired isInvalid={errors.number}>
              <CustomFormLabel>Mobile Number</CustomFormLabel>
              <CustomInput
                placeholder="Enter Mobile Number"
                type="text"
                value={user.number}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^[0-9+\s]*$/.test(val) && val.length <= 15) {
                    setUser({
                      ...user,
                      number: val,
                    });
                    if (errors.number) {
                      setErrors((prev) => {
                        const newErrs = { ...prev };
                        delete newErrs.number;
                        return newErrs;
                      });
                    }
                  }
                }}
                collection={"user"}
                validationField={"number"}
                validationValue={user.number}
                objectId={id}
              />
              {errors.number && (
                <FormErrorMessage>{errors.number}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={errors.email}>
              <CustomFormLabel>Email</CustomFormLabel>
              <CustomInput
                placeholder="Enter Email"
                type="email"
                value={user.email}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  setUser({
                    ...user,
                    email: e.target.value,
                  });
                  if (errors.email) {
                    setErrors({ ...errors, email: "" });
                  }
                }}
                collection={"user"}
                validationField={"email"}
                validationValue={user.email}
                objectId={id}
              />
              {errors.email && (
                <FormErrorMessage>{errors.email}</FormErrorMessage>
              )}
            </FormControl>
            <StatusSelect
              formData={user}
              setFormData={setUser}
              errors={errors}
              isReadOnly={isReadOnly}
            />
            {id && (
              <CreatedInfoFields
                createdAt={user.createdAt}
                createdBy={user.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>

        {/* Unified Permission Management
        <VStack spacing={6} align="stretch" mt={8}>
          <SectionLayout divider={true}>
            <VStack align="stretch" spacing={4}>
              <Box>
                <Text fontSize="xl" fontWeight="bold" color="blue.600">
                  Unified Permission Management
                </Text>
                <Text fontSize="sm" color="gray.600" mt={1}>
                  Manage all user permissions in one place. Inherited permissions from roles are shown alongside manual overrides.
                </Text>
              </Box>

              <Alert status="info" borderRadius="md" variant="subtle" py={2}>
                <AlertIcon />
                <VStack align="stretch" spacing={0}>
                  <Text fontSize="xs">
                    • <strong>Inherited (from Role):</strong> Toggling an inherited permission will add it to <strong>Revoked Permissions</strong>.
                  </Text>
                  <Text fontSize="xs">
                    • <strong>Manual override:</strong> Toggling a non-inherited permission will add it to <strong>Extra Permissions</strong>.
                  </Text>
                </VStack>
              </Alert> */}

              <ManagePermissions
                title="Permissions Matrix"
                inheritedPermissions={inheritedPermissions} // Permissions calculated from roles in the useEffect above
                extraPermissions={user.extraPermissions || []}
                revokedPermissions={user.revokedPermissions || []}
                updateExtraPermissions={(p) => setUser({ ...user, extraPermissions: p })}
                updateRevokedPermissions={(p) => setUser({ ...user, revokedPermissions: p })}
                isReadOnly={isPermissionMatrixReadOnly}
              />
            {/* </VStack>
          </SectionLayout>
        </VStack> */}

        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                size="sm"
                h="32px"
                px={4}
                fontSize="sm"
                borderRadius="md"
              >
                {id ? "Update User" : "Create User +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate(-1)}
                size="sm"
                h="32px"
                px={4}
                fontSize="sm"
                borderRadius="md"
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton
              designType={3}
              onClick={onClose}
              size="sm"
              h="32px"
              px={4}
              fontSize="sm"
              borderRadius="md"
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>
    </>
  );
}
