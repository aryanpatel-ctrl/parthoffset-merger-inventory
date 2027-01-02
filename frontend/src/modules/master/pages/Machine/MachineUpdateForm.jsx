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
import { usePermission } from "../../../../hooks/usePermission";
import MasterPick from "../../components/MasterPick";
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
  // Its type (Master › Machine Types) and plate type (Master › Reasons › Plate type) from their masters (report 2026-12-01)
  const [machineTypes, setMachineTypes] = useState([]);
  const [plateTypes, setPlateTypes] = useState([]);
  const { hasPermission } = usePermission();
  const loadTypes = () => apiClient.get("/inventory/machine-types/options")
    .then((res) => setMachineTypes((Array.isArray(res?.data) ? res.data : []).map((t) => ({ value: t.name, label: t.name }))))
    .catch(() => setMachineTypes([]));
  const loadPlateTypes = () => apiClient.get("/inventory/reasons?kind=plate_type&pick=1")
    .then((res) => setPlateTypes((Array.isArray(res?.data) ? res.data : []).map((r) => ({ value: r.label, label: r.label }))))
    .catch(() => setPlateTypes([]));
  useEffect(() => { loadTypes(); loadPlateTypes(); }, []);
  // Master › Holiday List: the active lists (ERPNext: Workstation › Holiday List)
  const [holidayLists, setHolidayLists] = useState([]);
  useEffect(() => { apiClient.get("/inventory/holiday-lists/options").then((res) => setHolidayLists(Array.isArray(res?.data) ? res.data : [])).catch(() => setHolidayLists([])); }, []);
  const addType = async (name) => {
    try {
      const res = await apiClient.post("/inventory/machine-types", { name });
      await loadTypes();
      showSuccess("Workstation Type added", `${res?.data?.name || name} is in Master › Workstation Types`);
      return res?.data?.name || name;
    } catch (err) {
      showError("Machine type not added", err.response?.data?.message || err.message || "Could not add the machine type");
      throw err;
    }
  };
  const addPlateType = async (label) => {
    try {
      const code = label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "OTHER";
      const res = await apiClient.post("/inventory/reasons", { kind: "plate_type", code, label });
      await loadPlateTypes();
      showSuccess("Plate type added", `${res?.data?.label || label} is in Master › Reasons › Plate type`);
      return res?.data?.label || label;
    } catch (err) {
      showError("Plate type not added", err.response?.data?.message || err.message || "Could not add the plate type");
      throw err;
    }
  };

  // Owner 2026-11-21: the fields follow the processes it does (Process Master), never its typed type: a press or a coater
  // takes plates (plate size, gripper); a pasting machine takes boxes (their size in mm)
  const runsOf = (m) => (Array.isArray(m?.operationKinds) ? m.operationKinds : []);
  const isPrintingMachine = runsOf(machine).includes("printing");
  const isCoatingMachine = runsOf(machine).includes("coating");
  const isPrintingOrCoating = isPrintingMachine || isCoatingMachine;
  const isPastingMachine = runsOf(machine).includes("pasting");
  const hidePlateTypeAndGripper = !isPrintingOrCoating;
  const sizeLabel = isPastingMachine ? "Box Size" : isPrintingOrCoating ? "Sheet Size" : "Size";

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
      const isPasting = runsOf(cloned).includes("pasting");
      const isCoating = runsOf(cloned).includes("coating");
      const isPrinting = runsOf(cloned).includes("printing");
      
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


  // Centralized validation using useFormValidation hook
  // machineIdentifier is required only for new records, optional for existing ones
  // Validation rules are conditional based on machine type
  const { validate, clearError, errors: validationErrors } = useFormValidation({
    rules: {
      machineIdentifier: [maxLength(100, "Maximum 100 characters allowed.")],
      machineName: id ? [maxLength(100, "Maximum 100 characters allowed."), noEmojis] : [required("Machine Name is required."), maxLength(100, "Maximum 100 characters allowed."), noEmojis],
      // A description only (owner 2026-11-21): what it does is its Processes
      machineType: [maxLength(50, "Maximum 50 characters allowed."), noEmojis],
      departmentId: [required("Department List is required.")],
      machineSpeed: [
        required("Machine Speed is required."),
        custom((value) => {
          const text = String(value ?? "").trim();
          if (!text) return null;
          const n = Number(text);
          return /^\d+$/.test(text) && n >= 1 && n <= 100000 ? null : "Machine Speed is a whole number from 1 to 1,00,000.";
        }),
      ],
      // A press: the most colours it prints in one pass (owner 2026-12-12: a job's passes are planned from it)
      ...(isPrintingMachine ? { maxColours: [numberRule("Colours In One Pass", { min: 1, max: 12, unit: "colours", rangeMessage: "A whole number from 1 to 12" })] } : {}),
      // The paper weight it takes: each optional, the lightest not above the heaviest
      minGsm: [custom((value) => (String(value ?? "").trim() === "" || (Number(value) >= 1 && Number(value) <= 2000) ? null : "Lightest Paper is a whole number from 1 to 2,000."))],
      maxGsm: [custom((value, data) => {
        const text = String(value ?? "").trim();
        if (text === "") return null;
        if (!(Number(text) >= 1 && Number(text) <= 2000)) return "Heaviest Paper is a whole number from 1 to 2,000.";
        return String(data?.minGsm ?? "").trim() !== "" && Number(data.minGsm) > Number(text) ? "Heaviest Paper can't be below Lightest Paper." : null;
      })],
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
      // Optional (owner: no cost for now; the server takes it blank)
      costPerHour: [numberRule("Cost Per Hour", { min: 0, max: 999999999, required: false })],
      capacityHoursPerDay: [numberRule("Hours A Day", { min: 0, minInclusive: false, max: 24, unit: "hours", rangeMessage: "More than 0 and at most 24 hours" })],
      // The size boxes' words from what it runs (a pasting machine: one box size; printing / coating: the sheet)
      maximumSheetSizeLength: [numberRule(`Maximum ${sizeLabel}${isPastingMachine ? "" : " length"}`, { min: 0, minInclusive: false, max: 200, unit: "inches", required: !isPastingMachine })],
      ...(isPastingMachine ? {} : {
        maximumSheetSizeWidth: [numberRule(`Maximum ${sizeLabel} width`, { min: 0, minInclusive: false, max: 200, unit: "inches" })],
      }),
      minimumSheetSizeLength: [
        numberRule(`Minimum ${sizeLabel}${isPastingMachine ? "" : " length"}`, { min: 0, minInclusive: false, max: 200, unit: "inches", required: !isPastingMachine }),
        custom((value, data) => {
          const small = Number(inchPart(value));
          const large = Number(inchPart(data?.maximumSheetSizeLength));
          return small && large && small > large ? "The smallest size must not be above the largest." : null;
        }),
      ],
      ...(isPastingMachine ? {} : {
        minimumSheetSizeWidth: [
          numberRule(`Minimum ${sizeLabel} width`, { min: 0, minInclusive: false, max: 200, unit: "inches" }),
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
      // Owner 2026-11-21: its processes as chosen (never guessed from its typed type)
      operationKinds: data.operationKinds || [],
      maxColours: (data.operationKinds || []).includes("printing") ? String(data.maxColours ?? "") : undefined,
      status: Number(data.status),
      costPerHour: String(data.costPerHour || ""),
      // The type and plate type go by the names the boxes show (the server finds their rows), never a stale id
      machineType: data.machineType || "", plateType: data.plateType || "", machineTypeId: undefined, plateTypeId: undefined,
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
            {/* Its type from Master › Machine Types (ERPNext: Workstation Type); what it does is its Processes, below */}
            <FormControl isInvalid={mergedErrors.machineType}>
              <CustomFormLabel>Workstation Type</CustomFormLabel>
              <MasterPick label="Workstation Type" value={machine.machineType || ""} options={machineTypes} isDisabled={isReadOnly}
                canAdd={hasPermission("machineType_create")} onAdd={addType}
                onChange={(name) => { setMachine({ ...machine, machineType: name }); clearField("machineType"); }} />
              {mergedErrors.machineType && (
                <FormErrorMessage>{mergedErrors.machineType}</FormErrorMessage>
              )}
            </FormControl>
            {/* A press's or a coater's plate type, from Master › Reasons › Plate type */}
            {isPrintingOrCoating && (
              <FormControl>
                <CustomFormLabel>Plate Type</CustomFormLabel>
                <MasterPick label="Plate Type" value={machine.plateType || ""} options={plateTypes} isDisabled={isReadOnly}
                  canAdd={hasPermission("reason_create")} onAdd={addPlateType}
                  onChange={(label) => setMachine({ ...machine, plateType: label })} />
              </FormControl>
            )}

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
            <FormControl isRequired isInvalid={mergedErrors.departmentId}>
              <CustomFormLabel>Department List</CustomFormLabel>
              <CustomSelect
                placeholder="Select Department List"
                value={machine.departmentId || ""}
                isReadOnly={isReadOnly}
                isDisabled={isReadOnly}
                onChange={(e) => {
                  // Owner 2026-11-21: the department from the Department master, by id (its name shown)
                  const dept = departments?.find((d) => d._id === e.target.value);
                  setMachine({ ...machine, departmentId: e.target.value, underDepartment: dept?.name || "" });
                  clearField("departmentId");
                }}
              >
                {departments?.map((dept) => (
                  <option key={dept._id} value={dept._id}>
                    {dept.name}
                  </option>
                ))}
              </CustomSelect>
              {mergedErrors.departmentId && (
                <FormErrorMessage>{mergedErrors.departmentId}</FormErrorMessage>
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

            {isPrintingMachine && (
              <FormControl isRequired isInvalid={mergedErrors.maxColours}>
                <CustomFormLabel>Colours In One Pass</CustomFormLabel>
                <CustomInput
                  placeholder="4"
                  aria-label="Colours In One Pass"
                  value={machine.maxColours ?? ""}
                  isReadOnly={isReadOnly}
                  onChange={(e) => handleChange("maxColours", e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors.maxColours && <FormErrorMessage>{mergedErrors.maxColours}</FormErrorMessage>}
              </FormControl>
            )}

            {/* The paper weight it takes (machine capability): a job outside it is not placed on this machine */}
            {[["minGsm", "Lightest Paper (GSM)", "200"], ["maxGsm", "Heaviest Paper (GSM)", "450"]].map(([field, label, hint]) => (
              <FormControl key={field} isInvalid={mergedErrors[field]}>
                <CustomFormLabel>{label}</CustomFormLabel>
                <CustomInput
                  placeholder={hint}
                  aria-label={label}
                  value={machine[field] ?? ""}
                  isReadOnly={isReadOnly}
                  onChange={(e) => handleChange(field, e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                {mergedErrors[field] && <FormErrorMessage>{mergedErrors[field]}</FormErrorMessage>}
              </FormControl>
            ))}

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
            <FormControl isInvalid={mergedErrors.costPerHour}>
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
            {/* ERPNext's Workstation › Job Capacity: "Run parallel jobs in a workstation" (a press 1; pasting tables more) */}
            <FormControl>
              <CustomFormLabel>Job Capacity</CustomFormLabel>
              <CustomInput
                placeholder="1"
                aria-label="Job Capacity"
                value={machine.productionCapacity ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => handleChange("productionCapacity", e.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              <Text fontSize="2xs" color="fg.subtle" mt={0.5}>Run parallel jobs in a workstation</Text>
            </FormControl>
            {/* ERPNext's Workstation › Status set by hand: Maintenance or Problem stops starts and bookings on it */}
            <FormControl>
              <CustomFormLabel>Status</CustomFormLabel>
              <CustomSelect aria-label="Workstation Status" value={machine.floorStatus || ""} isDisabled={isReadOnly} onChange={(e) => handleChange("floorStatus", e.target.value)} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                <option value="">From its Operation Cards (Production, Idle, Off)</option>
                {["Problem", "Maintenance", "Setup"].map((x) => <option key={x} value={x}>{x}</option>)}
              </CustomSelect>
            </FormControl>
            <FormControl>
              <CustomFormLabel>Description</CustomFormLabel>
              <CustomInput placeholder="About this workstation" aria-label="Description" value={machine.description || ""} isReadOnly={isReadOnly} maxLength={1000}
                onChange={(e) => handleChange("description", e.target.value)} style={{ height: "1.5rem", fontSize: "0.75rem" }} />
            </FormControl>
            {/* ERPNext's Workstation › Holiday List: its own days off (none: its plant's, else its company's) */}
            <FormControl>
              <CustomFormLabel>Holiday List</CustomFormLabel>
              <CustomSelect aria-label="Holiday List" value={machine.holidayListId || ""} isDisabled={isReadOnly} onChange={(e) => handleChange("holidayListId", e.target.value)} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                <option value="">The plant&apos;s</option>
                {machine.holidayListId && !holidayLists.some((l) => l._id === machine.holidayListId) && <option value={machine.holidayListId}>{machine.holidayListName || "Its list"} (inactive)</option>}
                {holidayLists.map((l) => <option key={l._id} value={l._id}>{l.holidayListName}</option>)}
              </CustomSelect>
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
                  <CustomFormLabel>Maximum {sizeLabel} (In Inch)</CustomFormLabel>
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
                  <CustomFormLabel>Minimum {sizeLabel} (In Inch)</CustomFormLabel>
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
