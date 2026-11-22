import { useEffect, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import {
  FormControl, FormErrorMessage, SimpleGrid,
  Modal, ModalOverlay, ModalContent, ModalHeader, ModalBody, ModalFooter, Text, Box, useClipboard,
} from "@chakra-ui/react";
import { userService, departmentService, designationService, authService } from "../../../../api/services";
import { useUser } from "../../../../Admin/context/UserContext";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import ManagePermissions from "../../../../Admin/components/ManagePermissions";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CreatedInfoFields from "../../../../shared/components/forms/CreatedInfoFields";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import { Helmet } from "react-helmet";
import { normalizeId } from "../../../../utils/dataUtils";
import { useFormState } from "../../../../hooks/useFormState";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useDuplicateCheck } from "../../../../hooks/useDuplicateCheck";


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
  const isTaken = useDuplicateCheck();

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    roles: { endpoint: "/role", params: { status: 1, limit: 500 } },
    departments: { endpoint: "/department", params: { status: 1, limit: 500 } },
    designations: { endpoint: "/designation", params: { status: 1, limit: 500 } },
  });

  const { roles = [], departments = [], designations = [] } = dropdowns;
  const [isDepartmentOpen, setIsDepartmentOpen] = useState(false);
  const [isDesignationOpen, setIsDesignationOpen] = useState(false);
  // Shown once after Create: { userName, password }
  const [createdLogin, setCreatedLogin] = useState(null);
  const { hasCopied, onCopy } = useClipboard(createdLogin?.password || "");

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
      // A user may hold several roles (set elsewhere): all are kept until a role is picked here
      cleanData.roles = Array.isArray(cleanData.roles) ? cleanData.roles : [];
      setUser(cloneDeep(cleanData));
      setInitialUser(cloneDeep(cleanData));
    },
    enabled: !!id,
  });




  // Validation function - returns errors object
  const validate = (data) => {
    const newErrors = {};
    // Emoji only (curly quotes, dashes, ₹ and the like are ordinary text)
    const emojiRegex = /\p{Extended_Pictographic}/u;
    const name = String(data.name || "").trim();

    if (!name) {
      newErrors.name = "Name is required.";
    } else if (name.length > 50) {
      newErrors.name = "Maximum 50 characters allowed.";
    } else if (emojiRegex.test(name)) {
      newErrors.name = "Emojis are not allowed.";
    }

    // The user name is made by the server on Create; on Edit it is shown read-only
    const userName = String(data.userName || "").trim();
    if (id && userName && emojiRegex.test(userName)) {
      newErrors.userName = "Emojis are not allowed.";
    }

    // Mobile: optional leading +, then digits (spaces allowed between), 10 to 15 digits
    const number = String(data.number || "").trim();
    const digits = number.replace(/\D/g, "");
    if (!number) {
      newErrors.number = "Mobile Number is required.";
    } else if (!/^\+?[0-9][0-9 ]*$/.test(number) || digits.length < 10 || digits.length > 15) {
      newErrors.number = "Enter a valid mobile number (10 to 15 digits).";
    }

    // Email: required, a real address (every part after the last dot may be 2 or more letters)
    const emailRegex = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
    const email = String(data.email || "").trim();
    if (!email) {
      newErrors.email = "Email is required.";
    } else if (email.length > 200 || !emailRegex.test(email)) {
      newErrors.email = "Please enter a valid email address.";
    }

    if (!data.department) newErrors.department = "Department is required.";
    if (!data.designation) newErrors.designation = "Designation is required.";
    if (!data.roles || data.roles.length === 0) newErrors.roles = "Role is required.";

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
      name: String(data.name || "").trim(),
      email: String(data.email || "").trim().toLowerCase(),
      number: String(data.number || "").trim().replace(/\s+/g, " "),
      status: Number(data.status),
      // Normalize ObjectId fields - they might be populated objects from fetch
      department: normalizeId(data.department) || null,
      designation: normalizeId(data.designation) || null,
      companyId: normalizeId(data.companyId) || null,
      roles: (data.roles || []).map(r => normalizeId(r)).filter(Boolean),
    }),
    onSuccess: async (res, msg) => {
      showSuccess("Success", msg);
      // Create: the server answers the temporary password once; show it before leaving the form
      const generated = res?.data?._generatedPassword ?? res?.data?.data?._generatedPassword;
      if (!id && generated) {
        setCreatedLogin({ userName: res?.data?.userName ?? res?.data?.data?.userName, password: generated });
        return;
      }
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

  // An email is one user's login contact: a second user with the same one is refused. True when it is free
  const checkEmailFree = async () => {
    const email = String(user.email || "").trim();
    if (!email || validate(user).email) return true;
    if (await isTaken("user", "email", email, id)) {
      setErrors((prev) => ({ ...prev, email: "This email is already used by another user." }));
      return false;
    }
    return true;
  };

  const handleSubmit = async () => {
    if (!(await checkEmailFree())) {
      setErrors({ ...validate(user), email: "This email is already used by another user." });
      return;
    }
    return submit(user);
  };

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
                  handleChange("department", e.target.value);
                  if (errors.department) setErrors({ ...errors, department: "" });
                }}
                isReadOnly={isReadOnly}
                onAddNew={() => setIsDepartmentOpen(true)}
                addNewLabel="Add New Department"
              >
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
                  const created = response?.data?.data || response?.data;
                  if (response?.status === true || created?._id) {
                    await refetchDropdowns();
                    if (created?._id) handleChange("department", created._id);
                    if (errors.department) setErrors({ ...errors, department: "" });
                    showSuccess("Success", "Department created");
                    return;
                  }
                  return response?.message || "Could not create the department.";
                } catch (error) {
                  return error?.message || "Could not create the department.";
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
                  handleChange("designation", e.target.value);
                  if (errors.designation) setErrors({ ...errors, designation: "" });
                }}
                isReadOnly={isReadOnly}
                onAddNew={() => setIsDesignationOpen(true)}
                addNewLabel="Add New Designation"
              >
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
                  const created = response?.data?.data || response?.data;
                  if (response?.status === true || created?._id) {
                    await refetchDropdowns();
                    if (created?._id) handleChange("designation", created._id);
                    if (errors.designation) setErrors({ ...errors, designation: "" });
                    showSuccess("Success", "Designation created");
                    return;
                  }
                  return response?.message || "Could not create the designation.";
                } catch (error) {
                  return error?.message || "Could not create the designation.";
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
                duplicateMessage="This mobile number is already used by another user."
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
                onBlur={checkEmailFree}
                objectId={id}
              />
              {errors.email && (
                <FormErrorMessage>{errors.email}</FormErrorMessage>
              )}
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={user.createdAt}
                createdBy={user.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>

              <ManagePermissions
                title="Permissions Matrix"
                inheritedPermissions={inheritedPermissions} // Permissions calculated from roles in the useEffect above
                extraPermissions={user.extraPermissions || []}
                revokedPermissions={user.revokedPermissions || []}
                updateExtraPermissions={(p) => setUser({ ...user, extraPermissions: p })}
                updateRevokedPermissions={(p) => setUser({ ...user, revokedPermissions: p })}
                isReadOnly={isPermissionMatrixReadOnly}
              />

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

      <Modal
        isOpen={!!createdLogin}
        onClose={() => { setCreatedLogin(null); navigate(-1); }}
        closeOnOverlayClick={false}
        isCentered
        size="md"
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">User created</ModalHeader>
          <ModalBody>
            <Text fontSize="sm" mb={3}>
              Give these login details to the user. The password is shown only now; the user must change it at first sign-in.
            </Text>
            {createdLogin?.userName && (
              <Text fontSize="sm" mb={2}>User Name: <b>{createdLogin.userName}</b></Text>
            )}
            <Box as="code" display="block" p={2} bg="gray.100" borderRadius="md" fontSize="sm" wordBreak="break-all">
              {createdLogin?.password}
            </Box>
          </ModalBody>
          <ModalFooter>
            <CustomButton onClick={onCopy} me={2} size="sm" h="32px" px={4} fontSize="sm" borderRadius="md">
              {hasCopied ? "Copied" : "Copy Password"}
            </CustomButton>
            <CustomButton
              designType={3}
              onClick={() => { setCreatedLogin(null); navigate(-1); }}
              size="sm" h="32px" px={4} fontSize="sm" borderRadius="md"
            >
              Close
            </CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
