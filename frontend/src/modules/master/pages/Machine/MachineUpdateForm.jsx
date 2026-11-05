import { machineService, departmentService, userService } from "../../../../api/services";
import apiClient from "../../../../api/client";
import { useState, useEffect } from "react";
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import {
  Box,
  Flex,
  Text,
  FormControl,
  FormErrorMessage,
  SimpleGrid,
} from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomSelect, CustomMultiSelect, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, minLength, maxLength, custom } from "../../../../utils/validationRules";

export default function MachineUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  const [machine, setMachine] = useState({
    status: "1",
  });
  const [initialMachine, setInitialMachine] = useState(null);
  const [plateType, setPlateType] = useState([
    { name: "Printing Plate", _id: "685e3adef8e574f189d4669c" },
    { name: "Coating Plate", _id: "685e3aedf8e574f189d4669f" },
  ]);
  const [departments, setDepartments] = useState([]);
  const [users, setUsers] = useState([]);
  const [stepOptions, setStepOptions] = useState([]);
  const [jobWorkers, setJobWorkers] = useState([]);

  // Check machine types for conditional fields
  const machineTypeValue = machine.machineType?.toLowerCase();
  const isPrintingMachine = machineTypeValue === "printing machine";
  const isCoatingMachine = machineTypeValue === "coating machine";
  const isPrintingOrCoating = isPrintingMachine || isCoatingMachine;
  const isPastingMachine = ["pasting machine", "pesting machine"].includes(machineTypeValue);
  const isPlateMakingMachine = machineTypeValue === "plate making machine";
  // A place with no machine of ours (owner 2026-11-05): only what it does matters
  const isJobWorker = machineTypeValue === "job worker";
  const isPlainPlace = isJobWorker || machineTypeValue === "work area";
  const hidePlateTypeAndGripper = [
    "plate making machine",
    "die cutting machine",
    "die cuting machine",
    "lamination machine",
    "pasting machine",
    "pesting machine"
  ].includes(machineTypeValue);

  // Fetch departments and users on mount
  useEffect(() => {
    const fetchDepartments = async () => {
      try {
        const res = await departmentService.getAll({ limit: 1000 });
        // Response structure: { status, message, data: { data: [...], pagination: {...} } }
        const deptData = res?.data?.data || res?.data?.docs || res?.data;
        if (Array.isArray(deptData)) {
          setDepartments(deptData);
        }
      } catch (error) {
        console.error("Error fetching departments:", error);
      }
    };
    fetchDepartments();
  }, []);

  // Fetch users on mount
  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const res = await userService.getAll({ limit: 1000 });
        const userData = res?.data?.data || res?.data?.docs || res?.data;
        if (Array.isArray(userData)) {
          setUsers(userData);
        }
      } catch (error) {
        console.error("Error fetching users:", error);
      }
    };
    fetchUsers();
  }, []);

  useEffect(() => {
    apiClient.get("/machine-steps").then((res) => {
      const rows = res?.data?.data || res?.data || [];
      setStepOptions(Array.isArray(rows) ? rows.map((s) => ({ value: s.code, label: s.label })) : []);
    }).catch((error) => console.error("Error fetching steps:", error));
    apiClient.get("/vendor/dropdown?role=job_work").then((res) => {
      const rows = res?.data?.data || res?.data || [];
      setJobWorkers(Array.isArray(rows) ? rows : []);
    }).catch((error) => console.error("Error fetching job workers:", error));
  }, []);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: machineService.getById,
    setFormData: (data) => {
      const cloned = cloneDeep(data);
      if (cloned.machineType) {
        const normalized = cloned.machineType.toLowerCase().trim();
        const validTypes = [
          "Printing Machine", 
          "Plate Making Machine", 
          "Die Cutting Machine", 
          "Lamination Machine", 
          "Pesting Machine", 
          "Coating Machine",
          "Work Area",
          "Job Worker"
        ];
        
        // Handle common typos and legacy values
        if (normalized === "die cuting machine") cloned.machineType = "Die Cutting Machine";
        else if (normalized === "pesting machine") cloned.machineType = "Pesting Machine";
        else {
           const match = validTypes.find(t => t.toLowerCase() === normalized);
           if (match) cloned.machineType = match;
        }
      }
      
      // Map old fields to new fields if necessary
      if (!cloned.maximumSheetSizeLength && cloned.maximumSheetSize) cloned.maximumSheetSizeLength = cloned.maximumSheetSize;
      if (!cloned.minimumSheetSizeLength && cloned.minimumSheetSize) cloned.minimumSheetSizeLength = cloned.minimumSheetSize;
      if (!cloned.userList && cloned.machineOperator) cloned.userList = cloned.machineOperator;
      
      // Convert ObjectIds to strings to match dropdown options
      if (cloned.userList && typeof cloned.userList === 'object' && cloned.userList.toString) {
        cloned.userList = cloned.userList.toString();
      }
      
      // Strip any existing " (xxx mm)" formatting so user just sees the inch value,
      // EXCEPT for Pesting Machine's maximum/minimum sheet sizes and Coating Machine's gripper.
      const isPasting = ["pasting machine", "pesting machine"].includes(cloned.machineType?.toLowerCase());
      const isCoating = cloned.machineType?.toLowerCase() === "coating machine";
      const isPrinting = cloned.machineType?.toLowerCase() === "printing machine";
      
      const inchFields = ['plateSizeLength', 'plateSizeWidth', 'maximumSheetSizeWidth', 'minimumSheetSizeWidth'];
      if (!isPasting) {
        inchFields.push('maximumSheetSizeLength', 'minimumSheetSizeLength');
      }
      if (!isCoating && !isPrinting) {
        inchFields.push('gripper');
      }
      inchFields.forEach(f => {
        if (cloned[f] && typeof cloned[f] === 'string' && cloned[f].includes('(')) {
          cloned[f] = cloned[f].split('(')[0].trim();
        }
      });
      
      // Ensure specific fields have mm formatting on load
      if (isPasting) {
        ['maximumSheetSizeLength', 'minimumSheetSizeLength'].forEach(f => {
          if (cloned[f] && typeof cloned[f] === 'string' && !cloned[f].includes('(')) {
            const inch = parseFloat(cloned[f]);
            if (!isNaN(inch)) {
              const mm = (inch * 25.4).toFixed(2);
              cloned[f] = `${inch.toFixed(2)} (${mm} mm)`;
            }
          }
        });
      }
      if (isCoating || isPrinting) {
        ['gripper'].forEach(f => {
          if (cloned[f] && typeof cloned[f] === 'string' && !cloned[f].includes('(')) {
            const inch = parseFloat(cloned[f]);
            if (!isNaN(inch)) {
              const mm = (inch * 25.4).toFixed(2);
              cloned[f] = `${inch.toFixed(2)} (${mm} mm)`;
            }
          }
        });
      }
      
      setMachine(cloned);
      setInitialMachine(cloned);
    },
    enabled: !!id,
  });

  // Custom validator to prevent emojis
  const noEmojis = custom((value) => {
    if (!value) return null;
    const emojiRegex = /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u;
    if (emojiRegex.test(value)) return "Emojis are not allowed";
    return null;
  });

  // Custom validator for numeric fields with inch/mm format
  const numericWithFormat = (maxDigits, fieldLabel, isRequiredFlag = true) => custom((value) => {
    const numPart = value?.includes("(") ? value.split("(")[0].trim() : value;
    if (!numPart) return isRequiredFlag ? `${fieldLabel} is required.` : null;
    if (isNaN(numPart)) return "Only numbers allowed";
    if (String(numPart).length > maxDigits) return `Maximum ${maxDigits} digits allowed`;
    return null;
  });

  // Centralized validation using useFormValidation hook
  // machineIdentifier is required only for new records, optional for existing ones
  // Validation rules are conditional based on machine type
  const { validate, errors: validationErrors } = useFormValidation({
    rules: {
      machineIdentifier: [maxLength(100)],
      machineName: id ? [maxLength(100)] : [required("Machine Name is required."), minLength(2), maxLength(100)],
      machineType: [required("Machine Type is required.")],
      operationKinds: isPlainPlace ? [custom((value) => (value?.length ? null : "Say which steps it does."))] : [],
      jobWorkerId: isJobWorker ? [required("Job Worker is required.")] : [],
      capacityHoursPerDay: isJobWorker ? [] : [required("Hours A Day is required."), custom((value) => (Number(value) > 0 && Number(value) <= 24 ? null : "More than 0 and at most 24 hours"))],
      ...(isPlainPlace ? {} : {
        underDepartment: [required("Department List is required."), noEmojis],
        machineSpeed: [required("Machine Speed is required."), maxLength(25)],
        // User List and Assistant Operator are dropdowns for all machine types
        userList: [required("User List is required."), noEmojis, maxLength(100)],
        assistantOperator: [required("Assistant Operator is required."), noEmojis, maxLength(100)],
        // For Printing and Coating machines: plate size fields are required
        ...(isPrintingOrCoating ? {
          plateSizeLength: [required("Plate Size is required."), numericWithFormat(5, "Plate Size Length")],
          plateSizeWidth: [required("Plate Size is required."), numericWithFormat(5, "Plate Size Width")],
        } : {}),
        // Gripper - not required for Plate making, die cutting, lamination, pasting machines
        ...(!hidePlateTypeAndGripper ? {
          gripper: [required("Gripper is required."), numericWithFormat(5, "Gripper")],
        } : {}),
        makeReadyTime: [required("Make Ready Time is required."), numericWithFormat(5, "Make Ready Time")],
        jobChangeOverTime: [required("Job Change Over Time is required."), numericWithFormat(5, "Job Change Over Time")],
        costPerHour: [required("Cost Per Hour is required."), maxLength(10)],
        maximumSheetSizeLength: isPastingMachine 
          ? [numericWithFormat(5, "Maximum Box Size", false)]
          : [required(`Maximum ${isPlateMakingMachine ? "Plate" : "Box"} Size is required.`), numericWithFormat(5, `Maximum ${isPlateMakingMachine ? "Plate" : "Box"} Size Length`)],
        ...(isPastingMachine ? {} : {
          maximumSheetSizeWidth: [required(`Maximum ${isPlateMakingMachine ? "Plate" : "Box"} Size is required.`), numericWithFormat(5, `Maximum ${isPlateMakingMachine ? "Plate" : "Box"} Size Width`)]
        }),
        minimumSheetSizeLength: isPastingMachine
          ? [numericWithFormat(5, "Minimum Box Size", false)]
          : [required(`Minimum ${isPlateMakingMachine ? "Plate" : "Box"} Size is required.`), numericWithFormat(5, `Minimum ${isPlateMakingMachine ? "Plate" : "Box"} Size Length`)],
        ...(isPastingMachine ? {} : {
          minimumSheetSizeWidth: [required(`Minimum ${isPlateMakingMachine ? "Plate" : "Box"} Size is required.`), numericWithFormat(5, `Minimum ${isPlateMakingMachine ? "Plate" : "Box"} Size Width`)]
        }),
      }),
      status: [required("Status is required.")],
    },
    data: machine,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(machine, initialMachine) : true;

  const handleChange = (field, value) => {
    // Allow only the inch part to be typed
    setMachine((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleBlur = (field) => {
    // Only apply mm formatting for specific fields based on user request
    const applyToPasting = isPastingMachine && (field === "maximumSheetSizeLength" || field === "minimumSheetSizeLength");
    const applyToCoatingOrPrinting = (isCoatingMachine || isPrintingMachine) && field === "gripper";
    
    if (applyToPasting || applyToCoatingOrPrinting) {
      const inch = parseFloat(machine[field]);
      if (!isNaN(inch)) {
        const mm = (inch * 25.4).toFixed(2);
        setMachine((prev) => ({
          ...prev,
          [field]: `${inch.toFixed(2)} (${mm} mm)`,
        }));
      }
    }
  };

  const handleFocus = (field) => {
    // Only strip mm formatting on focus for specific fields
    const applyToPasting = isPastingMachine && (field === "maximumSheetSizeLength" || field === "minimumSheetSizeLength");
    const applyToCoatingOrPrinting = (isCoatingMachine || isPrintingMachine) && field === "gripper";
    
    if (applyToPasting || applyToCoatingOrPrinting) {
      const value = machine[field];
      if (value?.includes("(")) {
        const inchOnly = value.split("(")[0].trim();
        setMachine((prev) => ({
          ...prev,
          [field]: inchOnly,
        }));
      }
    }
  };

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: machineService.create,
    // Other forms' cached Machine dropdowns are refreshed after a save
    invalidates: "/machine",
    updateFn: machineService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(), // Returns errors object from useFormValidation
    transformData: (data) => ({
      ...data,
      // No code typed: the platform gives the next one (a name with spaces is no code)
      machineIdentifier: data.machineIdentifier || undefined,
      status: Number(data.status),
      costPerHour: String(data.costPerHour || ""),
      jobWorkerId: isJobWorker ? data.jobWorkerId : "",
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(machine);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Machine | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            <FormControl isRequired isInvalid={mergedErrors.machineName}>
              <CustomFormLabel>Machine Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter Machine Name"
                value={machine.machineName || machine.machineIdentifier || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  if (e.target.value.length <= 100) {
                    setMachine({
                      ...machine,
                      machineName: e.target.value,
                    });
                  }
                }}
                collection={"machine"}
                validationField={"machineName"}
                validationValue={machine.machineName || machine.machineIdentifier}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.machineName && (
                <FormErrorMessage>{mergedErrors.machineName}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.machineType}>
              <CustomFormLabel>Machine Type</CustomFormLabel>
              <CustomSelect
                placeholder="Select Machine Type"
                value={machine.machineType || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  setMachine({
                    ...machine,
                    machineType: e.target.value,
                  });
                }}
              >
                <option value="Printing Machine">Printing Machine</option>
                <option value="Plate Making Machine">Plate Making Machine</option>
                <option value="Die Cutting Machine">Die Cutting Machine</option>
                <option value="Lamination Machine">Lamination Machine</option>
                <option value="Pesting Machine">Pesting Machine</option>
                <option value="Coating Machine">Coating Machine</option>
                <option value="Work Area">Work Area (no machine)</option>
                <option value="Job Worker">Job Worker (outside)</option>
              </CustomSelect>
              {mergedErrors.machineType && (
                <FormErrorMessage>{mergedErrors.machineType}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired={isPlainPlace} isInvalid={mergedErrors.operationKinds}>
              <CustomFormLabel>Steps It Does</CustomFormLabel>
              <CustomMultiSelect
                placeholder="Select Steps"
                value={machine.operationKinds || []}
                options={stepOptions}
                isReadOnly={isReadOnly}
                hideSelectAll
                onChange={(e) => setMachine((prev) => ({ ...prev, operationKinds: Array.isArray(e) ? e.filter(Boolean) : [] }))}
              />
              {mergedErrors.operationKinds && (
                <FormErrorMessage>{mergedErrors.operationKinds}</FormErrorMessage>
              )}
            </FormControl>
            {isJobWorker && (
              <FormControl isRequired isInvalid={mergedErrors.jobWorkerId}>
                <CustomFormLabel>Job Worker</CustomFormLabel>
                <CustomSelect
                  placeholder="Select Job Worker"
                  value={machine.jobWorkerId || ""}
                  isReadOnly={isReadOnly}
                  onChange={(e) => setMachine((prev) => ({ ...prev, jobWorkerId: e.target.value }))}
                >
                  {jobWorkers.map((v) => (
                    <option key={v._id} value={v._id}>{v.vendorName}</option>
                  ))}
                </CustomSelect>
                {mergedErrors.jobWorkerId && (
                  <FormErrorMessage>{mergedErrors.jobWorkerId}</FormErrorMessage>
                )}
              </FormControl>
            )}

            {!isPlainPlace && (<>
            {/* Plate Size (Length × Width) - For Printing and Coating machines */}
            {isPrintingOrCoating && (
              <FormControl isRequired isInvalid={mergedErrors.plateSizeLength || mergedErrors.plateSizeWidth}>
                <CustomFormLabel>Plate Size (In Inch)</CustomFormLabel>
                <Flex align="center" gap={2}>
                  <Box flex={1}>
                    <CustomInput
                      placeholder="L"
                      value={machine.plateSizeLength || ""}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.]/g, "");
                        if (val.length <= 5) {
                          handleChange("plateSizeLength", val);
                        }
                      }}
                      onBlur={() => handleBlur("plateSizeLength")}
                      onFocus={() => handleFocus("plateSizeLength")}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </Box>
                  <Text fontSize="xl" fontWeight="bold" color="gray.600">×</Text>
                  <Box flex={1}>
                    <CustomInput
                      placeholder="W"
                      value={machine.plateSizeWidth || ""}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.]/g, "");
                        if (val.length <= 5) {
                          handleChange("plateSizeWidth", val);
                        }
                      }}
                      onBlur={() => handleBlur("plateSizeWidth")}
                      onFocus={() => handleFocus("plateSizeWidth")}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </Box>
                </Flex>
                {(mergedErrors.plateSizeLength || mergedErrors.plateSizeWidth) && (
                  <FormErrorMessage>{mergedErrors.plateSizeLength || mergedErrors.plateSizeWidth}</FormErrorMessage>
                )}
              </FormControl>
            )}
            <FormControl isRequired isInvalid={mergedErrors.underDepartment}>
              <CustomFormLabel>Department List</CustomFormLabel>
              <CustomSelect
                placeholder="Select Department List"
                value={machine.underDepartment || ""}
                isReadOnly={isReadOnly}
                isDisabled={isReadOnly}
                onChange={(e) => {
                  setMachine({
                    ...machine,
                    underDepartment: e.target.value,
                  });
                }}
              >
                {departments?.map((dept) => (
                  <option key={dept._id} value={dept.name}>
                    {dept.name}
                  </option>
                ))}
                {machine.underDepartment && !departments?.find(d => d.name === machine.underDepartment) && (
                  <option value={machine.underDepartment}>{machine.underDepartment}</option>
                )}
              </CustomSelect>
              {mergedErrors.underDepartment && (
                <FormErrorMessage>{mergedErrors.underDepartment}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.machineSpeed}>
              <CustomFormLabel>Machine Speed (Per Hour)</CustomFormLabel>
              <CustomInput
                placeholder="Enter Machine Speed (Per Hour)"
                value={machine.machineSpeed}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9./]/g, "");
                  if (val.length <= 25) {
                    setMachine({
                      ...machine,
                      machineSpeed: val,
                    });
                  }
                }}
                collection={"machine"}
                validationField={"machineSpeed"}
                validationValue={machine.machineSpeed}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.machineSpeed && (
                <FormErrorMessage>{mergedErrors.machineSpeed}</FormErrorMessage>
              )}
            </FormControl>
            {/* User List (dropdown) - For all machine types */}
            <FormControl isRequired isInvalid={mergedErrors.userList}>
              <CustomFormLabel>User List</CustomFormLabel>
              <CustomSelect
                placeholder="Select User List"
                value={machine.userList || ""}
                isReadOnly={isReadOnly}
                isDisabled={isReadOnly}
                onChange={(e) => {
                  setMachine({
                    ...machine,
                    userList: e.target.value,
                  });
                }}
              >
                {users?.map((user) => (
                  <option key={user._id} value={user._id}>
                    {user.name || user.username || user.email}
                  </option>
                ))}
                {machine.userList && !users?.find(u => u._id === machine.userList) && (
                  <option value={machine.userList}>{machine.userList}</option>
                )}
              </CustomSelect>
              {mergedErrors.userList && (
                <FormErrorMessage>{mergedErrors.userList}</FormErrorMessage>
              )}
            </FormControl>

            {/* Assistant Operator (dropdown) - For all machine types */}
            <FormControl isRequired isInvalid={mergedErrors.assistantOperator}>
              <CustomFormLabel>Assistant Operator</CustomFormLabel>
              <CustomSelect
                placeholder="Select Assistant Operator"
                value={machine.assistantOperator || ""}
                isReadOnly={isReadOnly}
                isDisabled={isReadOnly}
                onChange={(e) => {
                  setMachine({
                    ...machine,
                    assistantOperator: e.target.value,
                  });
                }}
              >
                {users?.map((user) => (
                  <option key={user._id} value={user._id}>
                    {user.name || user.username || user.email}
                  </option>
                ))}
                {machine.assistantOperator && !users?.find(u => u._id === machine.assistantOperator) && (
                  <option value={machine.assistantOperator}>{machine.assistantOperator}</option>
                )}
              </CustomSelect>
              {mergedErrors.assistantOperator && (
                <FormErrorMessage>{mergedErrors.assistantOperator}</FormErrorMessage>
              )}
            </FormControl>

            {/* Gripper - Hidden for Plate making, die cutting, lamination, pasting machines */}
            {!hidePlateTypeAndGripper && (
              <FormControl isRequired isInvalid={mergedErrors.gripper}>
                <CustomFormLabel>Gripper (In Inch)</CustomFormLabel>
                <CustomInput
                  placeholder="Enter Gripper (In Inch)"
                  value={machine.gripper}
                  isReadOnly={isReadOnly}
                  onChange={(e) => {
                    const val = e.target.value.replace(/[^0-9.]/g, "");
                    if (val.length <= 5) {
                      handleChange("gripper", val);
                    }
                  }}
                  onBlur={() => handleBlur("gripper")}
                  onFocus={() => handleFocus("gripper")}
                  collection="machine"
                  validationField="gripper"
                  validationValue={machine.gripper}
                  objectId={id}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors.gripper && (
                  <FormErrorMessage>{mergedErrors.gripper}</FormErrorMessage>
                )}
              </FormControl>
            )}

            <FormControl isRequired isInvalid={mergedErrors.makeReadyTime}>
              <CustomFormLabel>Make Ready Time (In Minute)</CustomFormLabel>
              <CustomInput
                placeholder="Enter Make Ready Time (In Minute)"
                value={machine.makeReadyTime}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 5) {
                    setMachine({
                      ...machine,
                      makeReadyTime: val,
                    });
                  }
                }}
                collection={"machine"}
                validationField={"makeReadyTime"}
                validationValue={machine.makeReadyTime}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.makeReadyTime && (
                <FormErrorMessage>{mergedErrors.makeReadyTime}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.jobChangeOverTime}>
              <CustomFormLabel>
                Job Change Over Time (In Minute)
              </CustomFormLabel>
              <CustomInput
                placeholder="Enter Job Change Over Time (In Minute)"
                value={machine.jobChangeOverTime}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 5) {
                    setMachine({
                      ...machine,
                      jobChangeOverTime: val,
                    });
                  }
                }}
                collection={"machine"}
                validationField={"jobChangeOverTime"}
                validationValue={machine.jobChangeOverTime}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.jobChangeOverTime && (
                <FormErrorMessage>{mergedErrors.jobChangeOverTime}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.costPerHour}>
              <CustomFormLabel>Cost Per Hour</CustomFormLabel>
              <CustomInput
                placeholder="Enter Cost Per Hour"
                value={machine.costPerHour}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9./]/g, "");
                  if (val.length <= 10) {
                    setMachine({
                      ...machine,
                      costPerHour: val,
                    });
                  }
                }}
                collection={"machine"}
                validationField={"costPerHour"}
                validationValue={machine.costPerHour}
                objectId={id}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.costPerHour && (
                <FormErrorMessage>{mergedErrors.costPerHour}</FormErrorMessage>
              )}
            </FormControl>
            </>)}
            <FormControl isRequired={!isJobWorker} isInvalid={mergedErrors.capacityHoursPerDay}>
              <CustomFormLabel>Hours A Day</CustomFormLabel>
              <CustomInput
                placeholder="Enter Hours It Runs A Day"
                value={machine.capacityHoursPerDay || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 5) {
                    setMachine({
                      ...machine,
                      capacityHoursPerDay: val,
                    });
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.capacityHoursPerDay && (
                <FormErrorMessage>{mergedErrors.capacityHoursPerDay}</FormErrorMessage>
              )}
            </FormControl>
            {isPlainPlace ? null : isPastingMachine ? (
              <>
                {/* Maximum Box Size (Single Input) */}
                <FormControl isInvalid={mergedErrors.maximumSheetSizeLength}>
                  <CustomFormLabel>Maximum Box Size (In Inch)</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Maximum Box Size (In Inch)"
                    value={machine.maximumSheetSizeLength || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.length <= 5) {
                        handleChange("maximumSheetSizeLength", val);
                      }
                    }}
                    onBlur={() => handleBlur("maximumSheetSizeLength")}
                    onFocus={() => handleFocus("maximumSheetSizeLength")}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {mergedErrors.maximumSheetSizeLength && (
                    <FormErrorMessage>{mergedErrors.maximumSheetSizeLength}</FormErrorMessage>
                  )}
                </FormControl>

                {/* Minimum Box Size (Single Input) */}
                <FormControl isInvalid={mergedErrors.minimumSheetSizeLength}>
                  <CustomFormLabel>Minimum Box Size (In Inch)</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter Minimum Box Size (In Inch)"
                    value={machine.minimumSheetSizeLength || ""}
                    isReadOnly={isReadOnly}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.length <= 5) {
                        handleChange("minimumSheetSizeLength", val);
                      }
                    }}
                    onBlur={() => handleBlur("minimumSheetSizeLength")}
                    onFocus={() => handleFocus("minimumSheetSizeLength")}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {mergedErrors.minimumSheetSizeLength && (
                    <FormErrorMessage>{mergedErrors.minimumSheetSizeLength}</FormErrorMessage>
                  )}
                </FormControl>
              </>
            ) : (
              <>
                {/* Maximum Box Size (Length × Width) */}
                <FormControl isRequired isInvalid={mergedErrors.maximumSheetSizeLength || mergedErrors.maximumSheetSizeWidth}>
                  <CustomFormLabel>Maximum {isPlateMakingMachine ? "Plate" : "Box"} Size (In Inch)</CustomFormLabel>
                  <Flex align="center" gap={2}>
                    <Box flex={1}>
                      <CustomInput
                        placeholder="L"
                        value={machine.maximumSheetSizeLength || ""}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.]/g, "");
                          if (val.length <= 5) {
                            handleChange("maximumSheetSizeLength", val);
                          }
                        }}
                        onBlur={() => handleBlur("maximumSheetSizeLength")}
                        onFocus={() => handleFocus("maximumSheetSizeLength")}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Box>
                    <Text fontSize="xl" fontWeight="bold" color="gray.600">×</Text>
                    <Box flex={1}>
                      <CustomInput
                        placeholder="W"
                        value={machine.maximumSheetSizeWidth || ""}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.]/g, "");
                          if (val.length <= 5) {
                            handleChange("maximumSheetSizeWidth", val);
                          }
                        }}
                        onBlur={() => handleBlur("maximumSheetSizeWidth")}
                        onFocus={() => handleFocus("maximumSheetSizeWidth")}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Box>
                  </Flex>
                  {(mergedErrors.maximumSheetSizeLength || mergedErrors.maximumSheetSizeWidth) && (
                    <FormErrorMessage>{mergedErrors.maximumSheetSizeLength || mergedErrors.maximumSheetSizeWidth}</FormErrorMessage>
                  )}
                </FormControl>

                {/* Minimum Box Size (Length × Width) */}
                <FormControl isRequired isInvalid={mergedErrors.minimumSheetSizeLength || mergedErrors.minimumSheetSizeWidth}>
                  <CustomFormLabel>Minimum {isPlateMakingMachine ? "Plate" : "Box"} Size (In Inch)</CustomFormLabel>
                  <Flex align="center" gap={2}>
                    <Box flex={1}>
                      <CustomInput
                        placeholder="L"
                        value={machine.minimumSheetSizeLength || ""}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.]/g, "");
                          if (val.length <= 5) {
                            handleChange("minimumSheetSizeLength", val);
                          }
                        }}
                        onBlur={() => handleBlur("minimumSheetSizeLength")}
                        onFocus={() => handleFocus("minimumSheetSizeLength")}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Box>
                    <Text fontSize="xl" fontWeight="bold" color="gray.600">×</Text>
                    <Box flex={1}>
                      <CustomInput
                        placeholder="W"
                        value={machine.minimumSheetSizeWidth || ""}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.]/g, "");
                          if (val.length <= 5) {
                            handleChange("minimumSheetSizeWidth", val);
                          }
                        }}
                        onBlur={() => handleBlur("minimumSheetSizeWidth")}
                        onFocus={() => handleFocus("minimumSheetSizeWidth")}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Box>
                  </Flex>
                  {(mergedErrors.minimumSheetSizeLength || mergedErrors.minimumSheetSizeWidth) && (
                    <FormErrorMessage>{mergedErrors.minimumSheetSizeLength || mergedErrors.minimumSheetSizeWidth}</FormErrorMessage>
                  )}
                </FormControl>
              </>
            )}
            <StatusSelect
              formData={machine}
              setFormData={setMachine}
              errors={mergedErrors}
              isReadOnly={isReadOnly}
            />
            {id && (
              <CreatedInfoFields
                createdAt={machine.createdAt}
                createdBy={machine.createdBy}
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
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Machine" : "Create Machine +"}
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
