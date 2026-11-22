import { machineService, departmentService } from "../../../../api/services";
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
  Input,
  SimpleGrid,
} from "@chakra-ui/react";
import { CustomFormLabel, CustomInput, CustomMultiSelect, CustomSelect, CustomButton, CreatedInfoFields } from "../../../../shared/components/forms";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { useFormState } from "../../../../hooks/useFormState";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useFormValidation } from "../../../../hooks/useFormValidation";
import { required, maxLength, custom } from "../../../../utils/validationRules";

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
  const [departments, setDepartments] = useState([]);
  const [processTypes, setProcessTypes] = useState([]);
  const [operators, setOperators] = useState(null);

  // Check machine types for conditional fields
  const machineTypeValue = machine.machineType?.toLowerCase();
  const isPrintingMachine = machineTypeValue === "printing machine";
  const isCoatingMachine = machineTypeValue === "coating machine";
  const isPrintingOrCoating = isPrintingMachine || isCoatingMachine;
  const isPastingMachine = ["pasting machine", "pesting machine"].includes(machineTypeValue);
  const isPlateMakingMachine = machineTypeValue === "plate making machine";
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

  // The process types it may do, and (an existing machine) the employees who run it
  useEffect(() => {
    let live = true;
    apiClient.get("/inventory/process-types")
      .then((res) => {
        const rows = res?.data || [];
        if (live && Array.isArray(rows)) setProcessTypes(rows.filter((t) => t.status === 1).map((t) => ({ value: t.code, label: t.label })));
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    apiClient.get(`/inventory/floor-people?workCentreId=${id}&limit=200`)
      .then((res) => {
        const page = res?.data ?? [];
        const rows = Array.isArray(page) ? page : page.data || [];
        if (live) setOperators(rows);
      })
      .catch(() => live && setOperators([]));
    return () => { live = false; };
  }, [id]);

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
          "Pasting Machine", 
          "Coating Machine"
        ];
        
        // Handle common typos and legacy values
        if (normalized === "die cuting machine") cloned.machineType = "Die Cutting Machine";
        else if (normalized === "pesting machine" || normalized === "pasting machine") cloned.machineType = "Pasting Machine";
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
      // EXCEPT for Pasting Machine's maximum/minimum sheet sizes and Coating Machine's gripper.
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
      
      // An older machine with no name shows its code as the name
      if (!cloned.machineName && cloned.machineIdentifier) cloned.machineName = cloned.machineIdentifier;

      setMachine(cloned);
      setInitialMachine(cloned);
    },
    enabled: !!id,
  });

  // Only a real emoji is refused (curly quotes, dashes and the like are ordinary text)
  const noEmojis = custom((value) => {
    if (!value) return null;
    return /\p{Extended_Pictographic}/u.test(String(value)) ? "Emojis are not allowed." : null;
  });

  // The number typed in a box that may also show "28.00 (711.20 mm)": the inch part
  const inchPart = (value) => String(value ?? "").split("(")[0].trim();

  // A number box: required (unless optional), up to 2 decimals, within the server's range
  //   min: smallest allowed (inclusive when minInclusive), max: largest allowed
  const numberRule = (label, { min = 0, minInclusive = true, max, unit = "", required: isRequiredFlag = true, rangeMessage } = {}) => custom((value) => {
    const text = inchPart(value);
    if (!text) return isRequiredFlag ? `${label} is required.` : null;
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return `${label} must be a number with up to 2 decimals.`;
    const n = Number(text);
    if (rangeMessage && ((minInclusive ? n < min : n <= min) || (max !== undefined && n > max))) return rangeMessage;
    if (minInclusive ? n < min : n <= min) return minInclusive ? `${label} must be ${min} or more.` : `${label} must be more than ${min}.`;
    if (max !== undefined && n > max) return `${label} can be at most ${max}${unit ? ` ${unit}` : ""}.`;
    return null;
  });
  // The server converts inches to mm and refuses more than 10000 mm
  const MAX_PLATE_INCH = 393.7;

  const sizeBox = (isPlateMaking) => (isPlateMaking ? "Plate" : "Box");

  // Centralized validation using useFormValidation hook
  // machineIdentifier is required only for new records, optional for existing ones
  // Validation rules are conditional based on machine type
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      machineIdentifier: [maxLength(100, "Maximum 100 characters allowed.")],
      machineName: [required("Machine Name is required."), maxLength(100, "Maximum 100 characters allowed."), noEmojis],
      machineType: [required("Machine Type is required.")],
      underDepartment: [required("Department List is required.")],
      machineSpeed: [
        required("Machine Speed is required."),
        custom((value) => {
          const text = String(value ?? "").trim();
          if (!text) return null;
          const n = Number(text);
          return /^\d+$/.test(text) && n >= 1 && n <= 100000 ? null : "Machine Speed is a whole number from 1 to 1,00,000.";
        }),
      ],
      // For Printing and Coating machines: plate size fields are required
      ...(isPrintingOrCoating ? {
        plateSizeLength: [numberRule("Plate Size length", { min: 0, minInclusive: false, max: MAX_PLATE_INCH, unit: "inches" })],
        plateSizeWidth: [numberRule("Plate Size width", { min: 0, minInclusive: false, max: MAX_PLATE_INCH, unit: "inches" })],
      } : {}),
      // Gripper - not required for Plate making, die cutting, lamination, pasting machines
      ...(!hidePlateTypeAndGripper ? {
        gripper: [numberRule("Gripper", { min: 0, max: MAX_PLATE_INCH, unit: "inches" })],
      } : {}),
      makeReadyTime: [numberRule("Make Ready Time", { min: 0, max: 1440, unit: "minutes" })],
      jobChangeOverTime: [numberRule("Job Change Over Time", { min: 0, max: 1440, unit: "minutes" })],
      costPerHour: [numberRule("Cost Per Hour", { min: 0, max: 999999999 })],
      capacityHoursPerDay: [numberRule("Hours A Day", { min: 0, minInclusive: false, max: 24, unit: "hours", rangeMessage: "More than 0 and at most 24 hours" })],
      maximumSheetSizeLength: [numberRule(`Maximum ${sizeBox(isPlateMakingMachine)} Size${isPastingMachine ? "" : " length"}`, { min: 0, minInclusive: false, max: 200, unit: "inches", required: !isPastingMachine })],
      ...(isPastingMachine ? {} : {
        maximumSheetSizeWidth: [numberRule(`Maximum ${sizeBox(isPlateMakingMachine)} Size width`, { min: 0, minInclusive: false, max: 200, unit: "inches" })],
      }),
      minimumSheetSizeLength: [
        numberRule(`Minimum ${sizeBox(isPlateMakingMachine)} Size${isPastingMachine ? "" : " length"}`, { min: 0, minInclusive: false, max: 200, unit: "inches", required: !isPastingMachine }),
        custom((value, data) => {
          const small = Number(inchPart(value));
          const large = Number(inchPart(data?.maximumSheetSizeLength));
          return small && large && small > large ? "The smallest size must not be above the largest." : null;
        }),
      ],
      ...(isPastingMachine ? {} : {
        minimumSheetSizeWidth: [
          numberRule(`Minimum ${sizeBox(isPlateMakingMachine)} Size width`, { min: 0, minInclusive: false, max: 200, unit: "inches" }),
          custom((value, data) => {
            const small = Number(inchPart(value));
            const large = Number(inchPart(data?.maximumSheetSizeWidth));
            return small && large && small > large ? "The smallest size must not be above the largest." : null;
          }),
        ],
      }),
      serialNumber: [maxLength(100, "Maximum 100 characters allowed."), noEmojis],
      calibrationDueOn: [
        custom((value, data) => (value && data?.lastCalibratedOn && value < data.lastCalibratedOn ? "The next calibration can't be before the last one." : null)),
      ],
    },
    data: machine,
  });

  // Merge validation errors with form state errors
  const mergedErrors = { ...errors, ...validationErrors };

  const isDirty = id ? !isEqual(machine, initialMachine) : true;

  // The red message of a box the person is correcting goes (the rule's own and a server message)
  const clearField = (field) => {
    clearError(field);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: "" } : prev));
  };

  const handleChange = (field, value) => {
    // Allow only the inch part to be typed
    setMachine((prev) => ({
      ...prev,
      [field]: value,
    }));
    clearField(field);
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
      machineName: String(data.machineName || "").trim(),
      serialNumber: String(data.serialNumber || "").trim(),
      // A new machine with none chosen takes its type's usual processes
      operationKinds: !id && !(data.operationKinds || []).length ? undefined : data.operationKinds,
      status: Number(data.status),
      costPerHour: String(data.costPerHour || ""),
    }),
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => {
      // A refusal that belongs to one box is shown under it, not as a toast
      const text = String(msg || "");
      const own = [
        [/is already called|needs a name|name is at most/i, "machineName"],
        [/speed/i, "machineSpeed"],
        [/make-?ready/i, "makeReadyTime"],
        [/change-?over/i, "jobChangeOverTime"],
        [/cost/i, "costPerHour"],
        [/hours/i, "capacityHoursPerDay"],
        [/plate size/i, "plateSizeLength"],
        [/gripper/i, "gripper"],
        [/smallest sheet width|largest sheet width/i, "minimumSheetSizeWidth"],
        [/smallest sheet|largest sheet|sheet length|sheet width/i, "minimumSheetSizeLength"],
        [/calibration/i, "calibrationDueOn"],
      ].find(([re]) => re.test(text));
      if (own) {
        setErrors((prev) => ({ ...prev, [own[1]]: text }));
        return;
      }
      showError("Error", text);
    },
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
                value={machine.machineName || ""}
                isReadOnly={isReadOnly}
                maxLength={100}
                onChange={(e) => handleChange("machineName", e.target.value)}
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
                  const type = e.target.value;
                  const lower = type.toLowerCase();
                  // Boxes the new type does not show are emptied (they were still sent and saved)
                  setMachine((prev) => ({
                    ...prev,
                    machineType: type,
                    ...(["printing machine", "coating machine"].includes(lower) ? {} : { plateSizeLength: "", plateSizeWidth: "" }),
                    ...(["plate making machine", "die cutting machine", "lamination machine", "pasting machine"].includes(lower) ? { gripper: "" } : {}),
                  }));
                  clearField("machineType");
                }}
              >
                <option value="Printing Machine">Printing Machine</option>
                <option value="Plate Making Machine">Plate Making Machine</option>
                <option value="Die Cutting Machine">Die Cutting Machine</option>
                <option value="Lamination Machine">Lamination Machine</option>
                <option value="Pasting Machine">Pasting Machine</option>
                <option value="Coating Machine">Coating Machine</option>
              </CustomSelect>
              {mergedErrors.machineType && (
                <FormErrorMessage>{mergedErrors.machineType}</FormErrorMessage>
              )}
            </FormControl>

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
                        if (val.length <= 7) {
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
                        if (val.length <= 7) {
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
                  handleChange("underDepartment", e.target.value);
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
                  const val = e.target.value.replace(/[^0-9]/g, "");
                  if (val.length <= 6) {
                    handleChange("machineSpeed", val);
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.machineSpeed && (
                <FormErrorMessage>{mergedErrors.machineSpeed}</FormErrorMessage>
              )}
            </FormControl>
            {/* The processes it does (owner 2026-11-19): what Production Planning offers it for; none chosen on a new
                machine, its type's usual ones */}
            <FormControl>
              <CustomFormLabel>Processes It Does</CustomFormLabel>
              <CustomMultiSelect
                placeholder={id ? "No process" : "Its type's usual ones"}
                value={machine.operationKinds || []}
                options={processTypes}
                isReadOnly={isReadOnly}
                hideSelectAll
                onChange={(v) => setMachine((m) => ({ ...m, operationKinds: Array.isArray(v) ? v.filter(Boolean) : [] }))}
              />
            </FormControl>

            {/* Its operators: the employees who run it (set on Setup › Employees) */}
            {id && (
              <FormControl>
                <CustomFormLabel>Operators</CustomFormLabel>
                <Text fontSize="0.75rem" data-testid="machine-operators">
                  {operators === null ? "…" : operators.length ? operators.map((p) => p.name).join(", ") : "No one yet (Setup › Employees)"}
                </Text>
              </FormControl>
            )}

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
                    if (val.length <= 7) {
                      handleChange("gripper", val);
                    }
                  }}
                  onBlur={() => handleBlur("gripper")}
                  onFocus={() => handleFocus("gripper")}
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
                  if (val.length <= 7) {
                    handleChange("makeReadyTime", val);
                  }
                }}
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
                  if (val.length <= 7) {
                    handleChange("jobChangeOverTime", val);
                  }
                }}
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
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 12) {
                    handleChange("costPerHour", val);
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.costPerHour && (
                <FormErrorMessage>{mergedErrors.costPerHour}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isInvalid={mergedErrors.serialNumber}>
              <CustomFormLabel>Serial Number</CustomFormLabel>
              <CustomInput placeholder="Enter Serial Number" value={machine.serialNumber || ""} isReadOnly={isReadOnly} maxLength={100} onChange={(e) => handleChange("serialNumber", e.target.value)} style={{ height: "1.5rem", fontSize: "0.75rem" }} />
              {mergedErrors.serialNumber && <FormErrorMessage>{mergedErrors.serialNumber}</FormErrorMessage>}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Last Calibrated</CustomFormLabel>
              <Input size="sm" type="date" aria-label="Last Calibrated" value={machine.lastCalibratedOn || ""} isReadOnly={isReadOnly} onChange={(e) => { handleChange("lastCalibratedOn", e.target.value); clearField("calibrationDueOn"); }} style={{ height: "1.5rem", fontSize: "0.75rem" }} />
            </FormControl>
            <FormControl isInvalid={mergedErrors.calibrationDueOn}>
              <CustomFormLabel>Next Calibration Due</CustomFormLabel>
              <Input size="sm" type="date" aria-label="Next Calibration Due" value={machine.calibrationDueOn || ""} isReadOnly={isReadOnly} onChange={(e) => handleChange("calibrationDueOn", e.target.value)} style={{ height: "1.5rem", fontSize: "0.75rem" }} />
              {mergedErrors.calibrationDueOn && <FormErrorMessage>{mergedErrors.calibrationDueOn}</FormErrorMessage>}
            </FormControl>
            <FormControl isRequired isInvalid={mergedErrors.capacityHoursPerDay}>
              <CustomFormLabel>Hours A Day</CustomFormLabel>
              <CustomInput
                placeholder="Enter Hours It Runs A Day"
                value={machine.capacityHoursPerDay || ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9.]/g, "");
                  if (val.length <= 7) {
                    handleChange("capacityHoursPerDay", val);
                  }
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {mergedErrors.capacityHoursPerDay && (
                <FormErrorMessage>{mergedErrors.capacityHoursPerDay}</FormErrorMessage>
              )}
            </FormControl>
            {isPastingMachine ? (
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
                      if (val.length <= 7) {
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
                      if (val.length <= 7) {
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
                          if (val.length <= 7) {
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
                          if (val.length <= 7) {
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
                          if (val.length <= 7) {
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
                          if (val.length <= 7) {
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
