import _ from "../../../utils/lodashLite";
import { isDesignerUser, useDesignerChoice } from "../../../shared/roleRules";
import { useMasterData } from "../../../Admin/context/MasterDataContext";
import { useEffect, useState, useMemo, useRef } from "react";
import { Helmet } from "react-helmet";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Checkbox,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  Portal,
  Box,
  Text,
  Flex,
  GridItem,
  useDisclosure,
  Divider,
  Badge,
  Textarea,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  Stack,
  Grid,
  VStack,
  HStack,
} from "@chakra-ui/react";
import { ChevronDownIcon, DownloadIcon } from "@chakra-ui/icons";
import VendorFormModal from "../../master/pages/Vendor/VendorFormModal";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import StepReceived from "../components/StepReceived";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../shared/components/forms";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import AutoResizeTextarea from "../../../components/common/AutoResizeTextarea";
import CustomDateTimePicker from "../../../shared/components/forms/CustomDateTimePicker";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import { coatingPlateService } from "../../../api/services";
import { useFormState } from "../../../hooks/useFormState.jsx";
import useReasons from "../../../hooks/useReasons";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { useFormData } from "../../../hooks/useFormData";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { getCoatingPlateSobIdDisplay } from "../../../utils/dataUtils";
import { useUser } from "../../../Admin/context/UserContext";



import { useLocation } from "react-router-dom";

// The whole text is one Google Drive link (a word before it was accepted)
const DRIVE_LINK = /^https?:\/\/(?:www\.)?drive\.google\.com\/\S+$/i;
const DRIVE_LINK_MESSAGE = "Enter a valid Google Drive link.";
const CDR_PDF = /\.(cdr|pdf)$/i;
// A Drive link has no file name in it: the plate's name says it is a CDR or PDF (a link that itself ends so needs none)
const fileNameError = (name, link) => {
  const given = String(name || "").trim();
  let path = "";
  try { path = decodeURIComponent(new URL(link).pathname); } catch { path = ""; }
  if (given) return CDR_PDF.test(given) ? "" : "File Name must end in .cdr or .pdf.";
  return CDR_PDF.test(path) ? "" : "File Name is required.";
};

export default function CoatingPlateForm({ id: propId, isReadOnly = false, initialEditReasons, onClose }) {
  const masterCoatings = useMasterData().get("coatings");
  const location = useLocation();
  const editReasons = initialEditReasons || location?.state?.editReasons;
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  const { user } = useUser();

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    allUsers: { endpoint: "/user/dropdown", params: {} },
    machines: { endpoint: "/machine", params: { limit: 500 } },
  });

  const { vendors = [], allUsers = [], machines = [] } = dropdowns;

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  // Handler for new vendor created successfully
  // The vendor popup (the Master > Vendor form) says it was created: the list is reloaded to show it
  const handleNewVendorSuccess = () => {
    refetchDropdowns();
  };

  // Owner 2026-11-21: designers as the server marks them; a designer without designer_chooseAny chooses only themselves

  const chooseAnyDesigner = useDesignerChoice();

  // Filter users to only designers
  const users = useMemo(() => {
    const allDesigners = allUsers.filter(isDesignerUser);
    if (!isReadOnly && user && !chooseAnyDesigner && allUsers.some((u) => u.isDesigner && u._id === user._id)) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly, chooseAnyDesigner]);

  const [coatingPlate, setCoatingPlate] = useState({
    plateType: "Coating Plate",
    extraPlate: false,
    coatingPlateStatus: "pending",
    status: "1",
    colourCode: "K",
    date: "",
    otherReason: "",
    extraPlateDate: "",
  });
  const [initialCoatingPlate, setInitialCoatingPlate] = useState(null);

  const normalizeComment = (c) => {
    if (!c) return "";
    if (Array.isArray(c)) return c.map(s => String(s).trim()).filter(Boolean).join(", ").toLowerCase();
    return String(c).split(",").map(s => s.trim()).filter(Boolean).join(", ").toLowerCase();
  };

  const displayPlateLogs = useMemo(() => {
    let logs = [...(coatingPlate.plateLogs || [])];
    let sendCounter = 0;
    logs = logs.map((log) => {
      if (log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))) {
        sendCounter++;
        const hasSentSuffix = /\(Sent\s+\d+\)/i.test(log.action);
        const actionDisplay = hasSentSuffix ? log.action : `Sent to Vendor (Sent ${sendCounter})`;
        return { ...log, actionDisplay };
      }
      return { ...log, actionDisplay: log.action };
    });

    const activeReasons = editReasons || coatingPlate._editReasons;
    if (activeReasons && (Array.isArray(activeReasons) ? activeReasons.length > 0 : String(activeReasons).trim())) {
      const reasonsStr = Array.isArray(activeReasons) ? activeReasons.join(", ") : String(activeReasons);
      const targetNorm = normalizeComment(reasonsStr);
      const alreadyLogged = logs.some((log) => {
        if (log.action !== "Record Re-opened for Edit") return false;
        const logNorm = normalizeComment(log.comments);
        if (logNorm !== targetNorm) return false;
        if (log.timestamp) {
          const timeDiff = Math.abs(new Date().getTime() - new Date(log.timestamp).getTime());
          return timeDiff < 10000;
        }
        return false;
      });
      if (!alreadyLogged) {
        logs.push({
          action: "Record Re-opened for Edit",
          actionDisplay: "Record Re-opened for Edit",
          performedByName: user?.name || user?.userName || user?.username || "User",
          comments: reasonsStr,
          timestamp: new Date(),
        });
      }
    }
    return logs;
  }, [coatingPlate.plateLogs, coatingPlate._editReasons, editReasons, user]);

  const effectiveCoatingPlateStatus = useMemo(() => {
    const rawStatus = (coatingPlate.coatingPlateStatus || "pending").toString();
    if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
      return rawStatus;
    }
    const sentLogsCount = (coatingPlate.plateLogs || []).filter(
      (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
    ).length;
    if (sentLogsCount > 0) {
      return `Sent ${sentLogsCount}`;
    }
    return "pending";
  }, [coatingPlate.coatingPlateStatus, coatingPlate.plateLogs]);
  // Why an extra plate: Master › Reasons › Extra plate (owner 2026-11-21: never typed here); one that needs a note
  // ("Other") is kept as "<words>: <note>"
  const extraPlateReasons = useReasons("extra_plate", { document: "coatingPlate" });
  const EXTRA_PLATE_REASON_OPTIONS = extraPlateReasons.options;
  const plateNoteNeeded = (r) => !!extraPlateReasons.find(r)?.needsNote;

  /**
   * DB/API (UTC ISO) -> Input Value (Local Wall Clock)
   * Format: YYYY-MM-DDTHH:mm
   */
  const formatForInput = (utcString) => {
    if (!utcString) return "";
    const d = new Date(utcString);
    if (isNaN(d.getTime())) return "";

    const pad = (n) => String(n).padStart(2, "0");
    const year = d.getFullYear();
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());

    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };

  /**
   * Input Value (Local) -> DB/API (UTC ISO)
   * Format: YYYY-MM-DDTHH:mm:ss.sssZ
   */
  const formatForServer = (localString) => {
    if (!localString) return null;
    const d = new Date(localString);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  };

  const isDirty = initialCoatingPlate ? !_.isEqual(coatingPlate, initialCoatingPlate) : false;

  useEffect(() => {
    if (users.length > 0) {
      if (coatingPlate.designerName) {
        if (typeof coatingPlate.designerName === 'object') {
          setCoatingPlate((prev) => ({ ...prev, designerName: coatingPlate.designerName.name }));
          return;
        }
        if (!isReadOnly) {
          const designerNameVal = coatingPlate.designerName;
          const isValid = users.some((u) => u.name === designerNameVal);
          if (!isValid) {
            setCoatingPlate((prev) => ({ ...prev, designerName: "" }));
          }
        }
      } else if (user && !isReadOnly) {
        const loggedInDesigner = users.find((u) => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setCoatingPlate((prev) => ({ ...prev, designerName: loggedInDesigner.name }));
        }
      }
    }
  }, [users, user, coatingPlate.designerName, isReadOnly]);

  const coatingMachines = useMemo(() => {
    // Owner 2026-11-21: the machines that run coating (the Machine master's processes), never a typed machine type
    return machines.filter((m) => (m.operationKinds || []).includes("coating"));
  }, [machines]);

  const selectedMachineObj = useMemo(() => {
    return machines.find(m => m._id === coatingPlate.coatingPlateMachine || m.machineName === coatingPlate.coatingPlateMachine);
  }, [machines, coatingPlate.coatingPlateMachine]);

  const plateSizeDisplay = useMemo(() => {
    if (!selectedMachineObj) return "";
    const len = selectedMachineObj.plateSizeLength || "";
    const wid = selectedMachineObj.plateSizeWidth || "";
    if (len && wid) return `${len} x ${wid}`;
    if (len) return len;
    if (wid) return wid;
    return "N/A";
  }, [selectedMachineObj]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: coatingPlateService.getById,
    setLoading,
    setFormData: (data) => {
      const getArtworkNumberDisplay = (jobSheet) => {
        if (!jobSheet) return "-";
        const numbers = [];
        (jobSheet.artWorkDetails || []).forEach((detail) => {
          const artworkNo = detail?.artWorkNumber || detail?.artWorkNo;
          if (artworkNo) numbers.push(artworkNo);
        });
        (jobSheet.artWork || []).forEach((art) => {
          const artworkNo = art?.salesOrderBookingId?.artWorkNumber || art?.artWorkNumber || art?.artWorkNo;
          if (artworkNo) numbers.push(artworkNo);
        });
        return [...new Set(numbers.map((value) => String(value).trim()).filter(Boolean))].join(", ") || "-";
      };

      const lastSentLog = [...(data.plateLogs || [])].reverse().find((log) => log.action && log.action.includes("Sent to Vendor"));
      const extractedRequirements = lastSentLog?.comments
        ? lastSentLog.comments.replace(/^Plate details sent to recipient\(s\) \(Sent \d+\)\s*/, "").replace(/^"|"$/g, "").trim()
        : "";

      const updated = {
        ...data,
        // Its machine by id (a save never loses it: the name was sent where the id is read)
        coatingPlateMachine: data.coatingPlateMachineId || data.coatingPlateMachine || "",
        jobCardNo:
          typeof data.jobCardNo === "object"
            ? data.jobCardNo
            : { _id: data.jobCardNo, jobCardNo: "" },
        artWorkNo: getArtworkNumberDisplay(data.jobCardNo),
        vendorName:
          data.vendorName && typeof data.vendorName === "object"
            ? data.vendorName._id
            : data.vendorName,
        vendorLabel:
          data.vendorName && typeof data.vendorName === "object"
            ? data.vendorName.vendorName
            : typeof data.vendorName === "string"
              ? data.vendorName
              : "",
        coatingPlateStatus: data.coatingPlateStatus || "pending",
        date: data.date ? formatForInput(data.date) : "",
        otherReason: data.otherReason || "",
        extraPlateDate: data.extraPlateDate ? formatForInput(data.extraPlateDate) : "",
        sendPlate: data.sendPlate || "No",
        plateStatus: data.plateStatus || "Not Sent",
        plateFileUrl: data.plateFileUrl || "",
        plateRequirements: data.plateRequirements || extractedRequirements || "",
        vendorEmail: data.vendorName?.email || data.vendorName?.concernPersonEmail || "",
        emailRecipients: {
          sendToManual: false,
          sendToVendor: data.plateStatus === "Not Sent" ? true : !!(data.emailRecipients?.sendToVendor),
          manualEmail: "",
        },
        plateLogs: data.plateLogs || [],
      };

      setCoatingPlate(_.cloneDeep(updated));
      setInitialCoatingPlate(_.cloneDeep(updated));
      setLoading(false);
    },
    onError: () => setLoading(false),
    enabled: !!id,
  });

  // Handle loading for create mode
  useEffect(() => {
    if (!id) setLoading(false);
  }, [id]);

  const clearError = (field) => {
    setErrors((prev) => {
      if (!prev || !prev[field]) return prev;
      const updated = { ...prev };
      delete updated[field];
      return updated;
    });
  };

  const clearSendPlateError = (field) => {
    setSendPlateErrors((prev) => {
      if (!prev || !prev[field]) return prev;
      const updated = { ...prev };
      delete updated[field];
      return updated;
    });
  };

  // The server takes the machine and the designer by id; the form keeps their names
  const machineIdOf = (name) => machines.find((m) => m.machineName === name || m.machineIdentifier === name)?._id || name || "";
  const designerIdOf = (name) => users.find((u) => u.name === name)?._id || "";

  const validate = () => {
    const newErrors = {};
    // if (!coatingPlate.jobCardNo) newErrors.jobCardNo = "Job Card is required.";
    if (!coatingPlate.designerName)
      newErrors.designerName = "Designer Name is required.";
    if (!coatingPlate.vendorName)
      newErrors.vendorName = "Vendor Name is required.";
    if (!coatingPlate.coatingPlateMachine)
      newErrors.coatingPlateMachine = "Machine is required.";
    if (!plateSizeDisplay || plateSizeDisplay === "-" || plateSizeDisplay === "N/A") {
      newErrors.plateSize = "Plate Size is required. Please select a valid machine.";
    }

    // Plates per coating (Drip Off, UV Matte …): 1-9 each; the step's plates are their sum
    (coatingPlate.coatingPlates || []).forEach((c) => {
      const n = Number(c.noOfPlate);
      if (!Number.isInteger(n) || n < 1 || n > 9) newErrors[`coatingPlates_${c._id}`] = `No. of plates for ${c.name}: a number between 1 and 9.`;
    });
    const perCoating = (coatingPlate.coatingPlates || []).length > 0;
    if (perCoating) {
      // The count is their sum: nothing to check on it
    } else if (coatingPlate.noOfPlate === "" || coatingPlate.noOfPlate === undefined || coatingPlate.noOfPlate === null)
      newErrors.noOfPlate = "No. of Plate is required.";
    else if (!Number.isInteger(Number(coatingPlate.noOfPlate)) || Number(coatingPlate.noOfPlate) < 1)
      newErrors.noOfPlate = "No. of Plate must be a whole number, more than 0.";
    else if (Number(coatingPlate.noOfPlate) > 99)
      newErrors.noOfPlate = "No. of Plate cannot be more than 99.";
    if (coatingPlate.extraPlate) {
      if (!String(coatingPlate.colorCode || "").trim()) newErrors.colorCode = "Color Code is required.";
      else if (String(coatingPlate.colorCode).length > 50) newErrors.colorCode = "Color Code cannot be more than 50 characters.";
      if (coatingPlate.noOfExtraPlates === "" || coatingPlate.noOfExtraPlates === undefined || coatingPlate.noOfExtraPlates === null)
        newErrors.noOfExtraPlates = "No. of Extra Plates is required.";
      else if (!Number.isInteger(Number(coatingPlate.noOfExtraPlates)) || Number(coatingPlate.noOfExtraPlates) < 1)
        newErrors.noOfExtraPlates = "No. of Extra Plates must be a whole number, more than 0.";
      else if (Number(coatingPlate.noOfExtraPlates) > 99)
        newErrors.noOfExtraPlates = "No. of Extra Plates cannot be more than 99.";
      if (!coatingPlate.extraPlateReason)
        newErrors.extraPlateReason = "Extra Plate Reason is required.";
      else if (
        coatingPlate.extraPlateReason.split(", ").some(plateNoteNeeded) &&
        !coatingPlate.otherReason?.trim()
      ) {
        newErrors.otherReason = "Other reason is required.";
      }
      if (!coatingPlate.extraPlateDate) {
        newErrors.extraPlateDate = "Extra Plate Date & Time is required.";
      } else if (coatingPlate.extraPlateDate !== initialCoatingPlate?.extraPlateDate && new Date(coatingPlate.extraPlateDate) > new Date()) {
        const isFutureDate = new Date(coatingPlate.extraPlateDate).setHours(0, 0, 0, 0) > new Date().setHours(0, 0, 0, 0);
        newErrors.extraPlateDate = isFutureDate ? "Future dates are not allowed." : "Future times are not allowed.";
      }
    }
    if (!coatingPlate.status) newErrors.status = "Status is required.";

    // Trigger Send to Vendor validation on Update button when Send to Vendor = Yes
    if (id && coatingPlate.sendPlate === "Yes") {
      const sendPlateValid = validateSendPlate();
      if (!sendPlateValid) {
        newErrors._sendPlate = "Please fill all mandatory Send to Vendor fields.";
      }
    } else {
      setSendPlateErrors({});
    }

    setErrors(newErrors);
    return newErrors;
  };

  useEffect(() => {
    if (editReasons && Array.isArray(editReasons) && editReasons.length > 0) {
      setCoatingPlate((prev) => ({ ...prev, _editReasons: editReasons }));
    }
  }, [editReasons]);

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: coatingPlateService.create,
    updateFn: coatingPlateService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const payload = {
        ...data,
        _editReasons: editReasons || data._editReasons,
        jobCardNo:
          typeof data.jobCardNo === "object"
            ? data.jobCardNo._id
            : data.jobCardNo,
        coatingPlateMachine: machineIdOf(data.coatingPlateMachine),
        designerName: designerIdOf(data.designerName) || data.designerName,
        status: Number(data.status),
        date: data.date ? formatForServer(data.date) : null,
        extraPlateDate: data.extraPlateDate ? formatForServer(data.extraPlateDate) : null,
      };
      delete payload.plateLogs;
      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      if (onClose) onClose();
      else navigate("/admin/coating-plate");
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(coatingPlate);

  const [sendPlateErrors, setSendPlateErrors] = useState({});
  const [sendPlateLoading, setSendPlateLoading] = useState(false);

  const validateSendPlate = () => {
    const newErrors = {};
    let hasTopErrors = false;
    const topErrors = {};

    if (!coatingPlate.designerName) {
      topErrors.designerName = "Designer Name is required.";
      hasTopErrors = true;
    }
    if (!coatingPlate.vendorName) {
      topErrors.vendorName = "Vendor Name is required.";
      hasTopErrors = true;
    }
    if (!coatingPlate.coatingPlateMachine) {
      topErrors.coatingPlateMachine = "Machine is required.";
      hasTopErrors = true;
    }

    setErrors((prev) => {
      const updated = { ...prev, ...topErrors };
      if (!topErrors.designerName) delete updated.designerName;
      if (!topErrors.vendorName) delete updated.vendorName;
      if (!topErrors.coatingPlateMachine) delete updated.coatingPlateMachine;
      return updated;
    });

    if (!coatingPlate.emailRecipients?.sendToManual && !coatingPlate.emailRecipients?.sendToVendor) {
      newErrors.emailRecipients = "Recipient is required: choose Vendor or Any Other(CC).";
    }

    if (coatingPlate.emailRecipients?.sendToManual) {
      const manualEmailVal = (coatingPlate.emailRecipients?.manualEmail || "").trim();
      const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
      if (!manualEmailVal) {
        newErrors.manualEmail = "Email address is required.";
      } else if (!emailRegexStrict.test(manualEmailVal)) {
        newErrors.manualEmail = "Invalid email address.";
      } else if (coatingPlate.emailRecipients?.sendToVendor) {
        const vendorId = typeof coatingPlate.vendorName === 'object' ? coatingPlate.vendorName?._id : coatingPlate.vendorName;
        const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
        const defaultEmail =
          (typeof coatingPlate.vendorName === 'object' ? (coatingPlate.vendorName?.email || coatingPlate.vendorName?.concernPersonEmail) : null) ||
          selectedVendorFromList?.email ||
          selectedVendorFromList?.concernPersonEmail || "";
        const currentVendorEmail = (coatingPlate.vendorEmail !== undefined ? coatingPlate.vendorEmail : defaultEmail || "").trim().toLowerCase();
        if (currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
          newErrors.manualEmail = "Duplicate email address.";
        }
      }
    }



    const driveUrl = coatingPlate.plateFileUrl?.trim();
    if (!driveUrl) {
      newErrors.plateFileUrl = "Google Drive link is required.";
    } else if (!DRIVE_LINK.test(driveUrl)) {
      newErrors.plateFileUrl = DRIVE_LINK_MESSAGE;
    } else {
      const nameError = fileNameError(coatingPlate.plateFileName, driveUrl);
      if (nameError) newErrors.plateFileName = nameError;
    }

    setSendPlateErrors(newErrors);
    return Object.keys(newErrors).length === 0 && !hasTopErrors;
  };

  // Auto-clear emailRecipients error when a valid vendor email is available
  useEffect(() => {
    if (!coatingPlate.emailRecipients?.sendToVendor) return;
    if (!sendPlateErrors.emailRecipients) return;
    const vendorId = typeof coatingPlate.vendorName === 'object' ? coatingPlate.vendorName?._id : coatingPlate.vendorName;
    if (!vendorId) {
      if (sendPlateErrors.emailRecipients?.includes("This vendor has no registered email")) {
        clearSendPlateError("emailRecipients");
      }
      return;
    }
    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
    const vendorEmail =
      coatingPlate.vendorEmail ||
      (typeof coatingPlate.vendorName === 'object' ? (coatingPlate.vendorName?.email || coatingPlate.vendorName?.concernPersonEmail) : null) ||
      selectedVendorFromList?.email ||
      selectedVendorFromList?.concernPersonEmail;
    if (vendorEmail) {
      clearSendPlateError("emailRecipients");
    }
  }, [coatingPlate.vendorName, coatingPlate.emailRecipients, sendPlateErrors.emailRecipients, vendors]);

  const handleSendPlate = async () => {
    if (!validateSendPlate()) return;
    setSendPlateLoading(true);
    try {
      const isResend = coatingPlate.plateStatus && coatingPlate.plateStatus !== "Not Sent";
      const payload = {
        plateRequirements: coatingPlate.plateRequirements || "",
        emailRecipients: coatingPlate.emailRecipients,
        plateFileUrl: coatingPlate.plateFileUrl,
        vendorName: typeof coatingPlate.vendorName === 'object' ? coatingPlate.vendorName?._id : coatingPlate.vendorName,
        vendorEmail: coatingPlate.vendorEmail,
        designerName: designerIdOf(coatingPlate.designerName) || coatingPlate.designerName,
        coatingPlateMachine: machineIdOf(coatingPlate.coatingPlateMachine),
        // A Google Drive link carries no file name: the server needs it to know the file is a CDR or PDF
        fileName: coatingPlate.plateFileName?.trim() || undefined,
        _editReasons: editReasons || coatingPlate._editReasons,
      };

      const res = await coatingPlateService.sendPlate(id, payload);

      const newLogs = res.data?.plateLogs || [];
      const lastLog = newLogs[newLogs.length - 1];
      const isFailed = lastLog && lastLog.action === "Email Delivery Failure";
      if (!isFailed) {
        showSuccess("Success", isResend ? "Email resent to vendor successfully." : "Plate sent to vendor successfully.");
      }
      const resVendorId =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?._id : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?._id : res.data?.vendorId);

      const resVendorLabel =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?.vendorName : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?.vendorName : null);

      setCoatingPlate((prev) => ({
        ...prev,
        vendorName: resVendorId || prev.vendorName,
        vendorLabel: resVendorLabel || prev.vendorLabel,
        coatingPlateMachine: res.data?.coatingPlateMachineId || prev.coatingPlateMachine,
        coatingPlateStatus: res.data?.coatingPlateStatus || prev.coatingPlateStatus,
        plateStatus: res.data?.plateStatus || prev.plateStatus,
        sendPlate: res.data?.sendPlate || prev.sendPlate,
        plateFileUrl: res.data?.plateFileUrl || prev.plateFileUrl,
        plateFileName: "",
        plateRequirements: res.data?.plateRequirements !== undefined ? res.data.plateRequirements : (prev.plateRequirements || ""),
        vendorEmail: res.data?.vendorName?.email || res.data?.vendorName?.concernPersonEmail || prev.vendorEmail,
        emailRecipients: {
          sendToManual: false,
          sendToVendor: res.data?.plateStatus === "Not Sent" ? true : !!(res.data?.emailRecipients?.sendToVendor),
          manualEmail: "",
        },
        plateLogs: res.data?.plateLogs || prev.plateLogs,
      }));
    } catch (err) {
      showError("Error", err?.data?.message || err?.message || "Failed to send coating plate.");
    } finally {
      setSendPlateLoading(false);
    }
  };

  const getPlateStatusColor = (status) => {
    if (!status) return "gray";
    if (/^Sent\s+\d+$/i.test(status)) return "green";
    switch (status) {
      case "Sent to Vendor": return "blue";
      case "Viewed": return "purple";
      default: return "gray";
    }
  };

  // Helper to get a readable color scheme for coatingPlateStatus badge
  const getCoatingPlateStatusColor = (status) => {
    if (!status || status === "pending") return "orange";
    if (/^Sent\s+\d+$/i.test(status)) return "green";
    if (status === "complete") return "teal";
    return "gray";
  };

  const formatDisplayDateTime = (dateString) => {
    if (!dateString) return "";
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return "";
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    return `${day}/${month}/${year} ${hours}:${minutes}`;
  };

  const getDirectDownloadLink = (url) => {
    if (!url) return "";
    const match = url.match(/\/d\/(.+?)\/|\?id=(.+)$/);
    if (match) {
      const fileId = match[1] || match[2];
      return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
    return url;
  };

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Coating Plate | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 5 }} spacing={4} w="100%">
            {/* Job Card */}
            <FormControl isInvalid={Boolean(errors.jobCardNo)}>
              <CustomFormLabel>Job Card</CustomFormLabel>
              <CustomInput
                value={coatingPlate?.jobCardNo?.jobCardNo || coatingPlate?.jobCardNo || ""}
                isReadOnly
                style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
              />
            </FormControl>

            {/* SOB ID */}
            <FormControl>
              <CustomFormLabel>SOB ID</CustomFormLabel>
              <CustomInput
                placeholder="SOB ID"
                value={getCoatingPlateSobIdDisplay(typeof coatingPlate?.jobCardNo === "object" ? coatingPlate?.jobCardNo : null, masterCoatings)}
                isReadOnly={true}
                style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
              />
            </FormControl>

            {/* Plate Type (the old team's box): which coatings this plate is for */}
            <FormControl>
              <CustomFormLabel>Plate Type</CustomFormLabel>
              <CustomInput
                placeholder="Plate Type"
                value={coatingPlate?.plateType || "Coating Plate"}
                isReadOnly={true}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  backgroundColor: "#E2E8F0",
                  cursor: "not-allowed",
                  fontWeight: 600,
                  color: (coatingPlate?.plateType || "").toLowerCase().includes("uv")
                    ? "#7F56D9"
                    : (coatingPlate?.plateType || "").toLowerCase().includes("drip")
                    ? "#275B9B"
                    : "black",
                }}
              />
            </FormControl>



            {/* Vendor Name */}
            <FormControl isRequired isInvalid={Boolean(errors.vendorName)}>
              <CustomFormLabel>Vendor Name</CustomFormLabel>
              <CustomSelect
                isLoading={dropdownsLoading}
                isSearchable
                placeholder="Select Vendor Name"
                value={typeof coatingPlate.vendorName === "object" ? (coatingPlate.vendorName?._id || "") : (coatingPlate.vendorName || "")}
                onChange={(e) => {
                  const picked = vendors.find((v) => v._id === e.target.value);
                  setCoatingPlate((prev) => ({ ...prev, vendorName: picked?._id || "", vendorLabel: picked?.vendorName || "", vendorEmail: picked?.vendorEmail || picked?.email || "" }));
                  if (picked) clearError("vendorName");
                }}
                onAddNew={() => vendorModal.onOpen()}
                addNewLabel="Add New Vendor"
                isReadOnly={isReadOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {vendors.filter((v) => v.vendorName).map((v) => (
                  <option key={v._id} value={v._id}>{v.vendorName}</option>
                ))}
                {/* A vendor already on the record stays shown even when the list no longer holds it */}
                {coatingPlate.vendorName && coatingPlate.vendorLabel && !vendors.some((v) => v._id === (typeof coatingPlate.vendorName === "object" ? coatingPlate.vendorName?._id : coatingPlate.vendorName)) && (
                  <option value={typeof coatingPlate.vendorName === "object" ? coatingPlate.vendorName?._id : coatingPlate.vendorName}>{coatingPlate.vendorLabel}</option>
                )}
              </CustomSelect>
              {errors.vendorName && <FormErrorMessage>{errors.vendorName}</FormErrorMessage>}
            </FormControl>

            {/* Machine */}
            <GridItem colSpan={{ base: 1, md: 2 }}>
              <FormControl isRequired isInvalid={Boolean(errors.coatingPlateMachine)}>
                <CustomFormLabel>Coating Plate Machine</CustomFormLabel>
                <CustomSelect isLoading={dropdownsLoading}
                  placeholder="Select Machine Name"
                  value={coatingPlate.coatingPlateMachine || ""}
                  onChange={(e) => {
                    setCoatingPlate({ ...coatingPlate, coatingPlateMachine: e.target.value });
                    if (e.target.value) {
                      clearError("coatingPlateMachine");
                      clearError("plateSize");
                    }
                  }}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {coatingMachines.map((m) => {
                    const label = m.machineName || m.machineIdentifier || "Unknown";
                    return (
                      <option key={m._id} value={m._id}>
                        {label}
                      </option>
                    );
                  })}
                </CustomSelect>
                {errors.coatingPlateMachine && <FormErrorMessage>{errors.coatingPlateMachine}</FormErrorMessage>}
              </FormControl>
            </GridItem>

            <GridItem colSpan={{ base: 1, md: 1 }}>
              <FormControl isRequired isInvalid={Boolean(errors.plateSize)}>
                <CustomFormLabel>Plate Size</CustomFormLabel>
                <CustomInput
                  placeholder="-"
                  value={plateSizeDisplay}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                    cursor: "not-allowed",
                    color: "black",
                  }}
                />
                {errors.plateSize && <FormErrorMessage>{errors.plateSize}</FormErrorMessage>}
              </FormControl>
            </GridItem>



            {/* Row 2: each coating that needs a plate and its plates (the old team's Drip Off / UV Matte), else one count */}
            {(coatingPlate.coatingPlates || []).map((c, i) => (
              <FormControl key={c._id} isRequired isInvalid={Boolean(errors[`coatingPlates_${c._id}`])}>
                <CustomFormLabel>No. of plates for {c.name}</CustomFormLabel>
                <CustomInput
                  type="number"
                  min={1}
                  max={9}
                  value={c.noOfPlate ?? ""}
                  onChange={(e) => {
                    const v = e.target.value === "" ? "" : Number(e.target.value);
                    const coatingPlates = coatingPlate.coatingPlates.map((x, j) => (j === i ? { ...x, noOfPlate: v } : x));
                    setCoatingPlate({ ...coatingPlate, coatingPlates, noOfPlate: coatingPlates.reduce((t, x) => t + (Number(x.noOfPlate) || 0), 0) });
                    clearError(`coatingPlates_${c._id}`);
                  }}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  data-testid={`coating-plate-count-${c.name}`}
                />
                {errors[`coatingPlates_${c._id}`] && <FormErrorMessage>{errors[`coatingPlates_${c._id}`]}</FormErrorMessage>}
              </FormControl>
            ))}
            <FormControl isRequired isInvalid={Boolean(errors.noOfPlate)}>
              <CustomFormLabel>No. of Plate</CustomFormLabel>
              <CustomInput
                type="number"
                value={coatingPlate.noOfPlate || ""}
                onChange={(e) => {
                  setCoatingPlate({ ...coatingPlate, noOfPlate: e.target.value === "" ? "" : Number(e.target.value) });
                  if (e.target.value !== "") clearError("noOfPlate");
                }}
                isReadOnly={isReadOnly || (coatingPlate.coatingPlates || []).length > 0}
                style={{ height: "1.5rem", fontSize: "0.75rem", ...((coatingPlate.coatingPlates || []).length > 0 ? { backgroundColor: "#E2E8F0", cursor: "not-allowed" } : {}) }}
              />
              {errors.noOfPlate && <FormErrorMessage>{errors.noOfPlate}</FormErrorMessage>}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Colour Code</CustomFormLabel>
              <CustomInput value="K" isReadOnly style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }} />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Extra Plate?</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                value={coatingPlate.extraPlate ? "true" : "false"}
                onChange={(e) => {
                  const isExtra = e.target.value === "true";
                  const updates = { extraPlate: isExtra };
                  if (isExtra) {
                    updates.colorCode = coatingPlate.colorCode || "k";
                  } else {
                    updates.colorCode = "";
                    updates.extraPlateReason = "";
                    updates.otherReason = "";
                    updates.noOfExtraPlates = "";
                    updates.extraPlateDate = "";
                  }
                  setCoatingPlate({ ...coatingPlate, ...updates });
                }}
                isReadOnly={isReadOnly}
              >
                <option value="false">No</option>
                <option value="true">Yes</option>
              </CustomSelect>
            </FormControl>

            {coatingPlate.extraPlate && (
              <>
                <FormControl isRequired isInvalid={Boolean(errors.colorCode)}>
                  <CustomFormLabel>Extra Plate Color Code</CustomFormLabel>
                  <CustomInput
                    value={coatingPlate.colorCode || ""}
                    maxLength={50}
                    onChange={(e) => {
                      setCoatingPlate({ ...coatingPlate, colorCode: e.target.value });
                      if (errors.colorCode && e.target.value.trim()) clearError("colorCode");
                    }}
                    isReadOnly={isReadOnly}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.colorCode && <FormErrorMessage>{errors.colorCode}</FormErrorMessage>}
                </FormControl>

                <GridItem colSpan={{ base: 1, md: 2 }}>
                  <FormControl isRequired isInvalid={Boolean(errors.extraPlateReason || errors.otherReason)} >
                    <CustomFormLabel>Extra Plate Reason</CustomFormLabel>
                    <CustomMultiSelect isLoading={dropdownsLoading}
                      placeholder="Select reasons"
                      options={EXTRA_PLATE_REASON_OPTIONS}
                      menuListProps={{ maxH: "240px" }}
                      value={coatingPlate.extraPlateReason ? coatingPlate.extraPlateReason.split(", ").filter(Boolean) : []}
                      isReadOnly={isReadOnly}
                      otherValue={coatingPlate.otherReason || ""}
                      otherPlaceholder="Type the reason..."
                      isOtherOption={plateNoteNeeded}
                      onOtherValueChange={(val) => {
                        setCoatingPlate((prev) => ({ ...prev, otherReason: val }));
                        if (errors.otherReason) setErrors((prev) => { const next = { ...prev }; delete next.otherReason; return next; });
                      }}
                      onChange={(selected) => {
                        const nextString = selected.join(", ");
                        const updates = { extraPlateReason: nextString };
                        if (!selected.some(plateNoteNeeded)) updates.otherReason = "";
                        setCoatingPlate((prev) => ({ ...prev, ...updates }));
                        if (errors.extraPlateReason) setErrors((prev) => { const next = { ...prev }; delete next.extraPlateReason; return next; });
                      }}
                    />
                    {(errors.extraPlateReason || errors.otherReason) && <FormErrorMessage>{errors.extraPlateReason || errors.otherReason}</FormErrorMessage>}
                  </FormControl>
                </GridItem>

                <FormControl isRequired isInvalid={Boolean(errors.noOfExtraPlates)}>
                  <CustomFormLabel>No. of Extra Plates</CustomFormLabel>
                  <CustomInput
                    type="number"
                    value={coatingPlate.noOfExtraPlates ?? ""}
                    onChange={(e) => {
                      setCoatingPlate({ ...coatingPlate, noOfExtraPlates: e.target.value === "" ? "" : Number(e.target.value) });
                      if (errors.noOfExtraPlates && e.target.value !== "") clearError("noOfExtraPlates");
                    }}
                    isReadOnly={isReadOnly}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {errors.noOfExtraPlates && <FormErrorMessage>{errors.noOfExtraPlates}</FormErrorMessage>}
                </FormControl>

                {/* Extra Plate Date */}
                <FormControl isRequired isInvalid={errors.extraPlateDate}>
                  <CustomFormLabel>Extra Plate Date & Time</CustomFormLabel>
                  <CustomDateTimePicker
                    value={coatingPlate.extraPlateDate}
                    onChange={(val) => {
                      setCoatingPlate((prev) => ({ ...prev, extraPlateDate: val }));
                      setErrors((prev) => ({ ...prev, extraPlateDate: undefined }));
                    }}
                    maxDate="now"
                    onInvalid={(iso) => {
                      const isFutureDate = new Date(iso).setHours(0, 0, 0, 0) > new Date().setHours(0, 0, 0, 0);
                      setErrors((prev) => ({ ...prev, extraPlateDate: isFutureDate ? "Future dates are not allowed." : "Future times are not allowed." }));
                    }}
                    isDisabled={isReadOnly}
                    isReadOnly={isReadOnly}
                    placeholder="DD/MM/YYYY HH:MM"
                  />
                  {errors.extraPlateDate && <FormErrorMessage>{errors.extraPlateDate}</FormErrorMessage>}
                </FormControl>
              </>
            )}

            <FormControl isRequired isInvalid={Boolean(errors.designerName)}>
              <CustomFormLabel>Designer Name</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Designer"
                value={coatingPlate.designerName || ""}
                onChange={(e) => {
                  setCoatingPlate({ ...coatingPlate, designerName: e.target.value });
                  if (e.target.value) clearError("designerName");
                }}
                isReadOnly={isReadOnly}
              >
                {users.map((u) => <option key={u._id} value={u.name}>{u.name}</option>)}
              </CustomSelect>
              {errors.designerName && <FormErrorMessage>{errors.designerName}</FormErrorMessage>}
            </FormControl>

            {!id && !isReadOnly ? (
              <FormControl>
                <CustomFormLabel>Date</CustomFormLabel>
                <CustomDateTimePicker
                  value={coatingPlate.date}
                  onChange={(val) => {
                    setCoatingPlate((prev) => ({ ...prev, date: val }));
                  }}
                  maxDate="now"
                  isDisabled={isReadOnly}
                  isReadOnly={isReadOnly}
                  placeholder="DD/MM/YYYY HH:MM"
                />
              </FormControl>
            ) : null}

            {id && (
              <FormControl minW="200px" maxW="320px">
                <CustomFormLabel>Coating Plate Status</CustomFormLabel>
                <Box mt={1}>
                  {(() => {
                    const rawStatus = (coatingPlate.coatingPlateStatus || "pending").toString();
                    if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
                      return (
                        <Badge colorScheme="teal" fontSize="0.75rem" px={3} py={1} borderRadius="md" textTransform="none">
                          Complete
                        </Badge>
                      );
                    }
                    const sentLogsCount = (coatingPlate.plateLogs || []).filter(
                      (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
                    ).length;

                    if (sentLogsCount === 0) {
                      return (
                        <Badge colorScheme="yellow" fontSize="0.75rem" px={3} py={1} borderRadius="md" textTransform="none">
                          Pending
                        </Badge>
                      );
                    }

                    const sentBadges = Array.from({ length: sentLogsCount }, (_, i) => `Sent ${i + 1}`);

                    return (
                      <Flex gap={2} wrap="wrap" alignItems="center">
                        {sentBadges.map((sentLabel) => (
                          <Badge
                            key={sentLabel}
                            colorScheme="green"
                            fontSize="0.75rem"
                            px={2.5}
                            py={1}
                            borderRadius="md"
                            textTransform="none"
                          >
                            {sentLabel}
                          </Badge>
                        ))}
                      </Flex>
                    );
                  })()}
                </Box>
              </FormControl>
            )}


            {/* Send to Vendor — always enabled, allows multiple sends */}
            {!isReadOnly && id && (
              <FormControl>
                <CustomFormLabel>Send to Vendor</CustomFormLabel>
                <CustomSelect
                  value={coatingPlate.sendPlate || "No"}
                  onChange={(e) =>
                    setCoatingPlate((prev) => ({ ...prev, sendPlate: e.target.value, emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.value === "Yes" } }))
                  }
                  isReadOnly={isReadOnly}
                  style={{ height: "1.5rem", fontSize: "0.8rem", fontWeight: "bold" }}
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </CustomSelect>
              </FormControl>
            )}
            {id && (
              <GridItem colSpan={2} pl={3}>
                <CreatedInfoFields
                  createdAt={coatingPlate.createdAt}
                  createdBy={coatingPlate.createdBy}
                />
              </GridItem>
            )}
          </SimpleGrid>
        </SectionLayout>

        {/* ================================================================
            NEW SECTION: Send Plate to Vendor
        ================================================================= */}
        {id && coatingPlate.sendPlate === "Yes" && (
          <>
            <Divider mt={4} mb={0} />
            <Flex justify="space-between" align="center" mt={2} mb={2}>
              <Text fontSize="md" fontWeight="bold" color={"#4C585B"}>
                Send Coating Plate to Vendor
              </Text>
              {coatingPlate.plateStatus !== "Not Sent" && (
                <Badge colorScheme={getPlateStatusColor(coatingPlate.plateStatus)} fontSize="0.7rem" px={2} py={1}>
                  {coatingPlate.plateStatus}
                </Badge>
              )}
            </Flex>

            {/* Step 1: Send Plate to Vendor */}
            <SectionLayout>
              <VStack spacing={4} align="stretch" w="100%">
                <Grid templateColumns="repeat(24, 1fr)" gap={4} w="100%">
                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <VStack spacing={3} align="stretch">
                      <FormControl isInvalid={sendPlateErrors.plateRequirements}>
                        <CustomFormLabel>Requirements</CustomFormLabel>
                        <AutoResizeTextarea
                          placeholder="Enter requirements/instructions for the vendor..."
                          value={coatingPlate.plateRequirements}
                          onChange={(e) => {
                            setCoatingPlate((prev) => ({ ...prev, plateRequirements: e.target.value }));
                            if (e.target.value.trim()) clearSendPlateError("plateRequirements");
                          }}
                          fontSize="0.75rem"
                          isDisabled={isReadOnly}
                          rows={2}
                        />
                        {sendPlateErrors.plateRequirements && (
                          <FormErrorMessage>{sendPlateErrors.plateRequirements}</FormErrorMessage>
                        )}
                      </FormControl>

                      <FormControl isInvalid={sendPlateErrors.plateFileUrl}>
                        <CustomFormLabel>
                          Google Drive Link (.cdr / .pdf) <Text as="span" color="red.500">*</Text>
                        </CustomFormLabel>
                        <HStack spacing={3}>
                          <CustomInput
                            type="url"
                            placeholder="Paste Google Drive link here (.cdr or .pdf)"
                            value={coatingPlate.plateFileUrl || ""}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCoatingPlate((prev) => ({ ...prev, plateFileUrl: val }));
                              if (val.trim() && DRIVE_LINK.test(val.trim())) {
                                clearSendPlateError("plateFileUrl");
                              }
                            }}
                            isReadOnly={isReadOnly}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          />
                          {(() => {
                            if (isReadOnly) return null;
                            const logs = coatingPlate.plateLogs || [];
                            const lastSendLog = [...logs]
                              .reverse()
                              .find(log => (log.action && (log.action.includes("Sent to Vendor") || /sent\s+\d+/i.test(log.action))) || log.action === "Email Delivery Failure");

                            const isFailed = lastSendLog?.action === "Email Delivery Failure";
                            const isNotSentYet = !lastSendLog;
                            const currentStatus = (coatingPlate.coatingPlateStatus || "").toString().toLowerCase();
                            const isSentOrComplete =
                              currentStatus.startsWith("sent") ||
                              currentStatus === "complete" ||
                              currentStatus === "done" ||
                              coatingPlate.status === 2 ||
                              coatingPlate.status === "2" ||
                              logs.some(l => l.action && (/sent\s+to\s+vendor/i.test(l.action) || /^sent\s+\d+/i.test(l.action) || /\(sent\s+\d+\)/i.test(l.action)));

                            const showSendButton = isNotSentYet || isFailed || (isSentOrComplete && !!id);
                            if (!showSendButton) return null;

                            const buttonLabel = "Send Coating Plate to Vendor";

                            return (
                              <Button
                                type="button"
                                size="sm"
                                colorScheme="blue"
                                isLoading={sendPlateLoading}
                                onClick={handleSendPlate}
                                minW="140px"
                                flexShrink={0}
                              >
                                {buttonLabel}
                              </Button>
                            );
                          })()}
                        </HStack>
                        {sendPlateErrors.plateFileUrl && (
                          <FormErrorMessage>{sendPlateErrors.plateFileUrl}</FormErrorMessage>
                        )}
                      </FormControl>

                      <FormControl isInvalid={sendPlateErrors.plateFileName}>
                        <CustomFormLabel>
                          File Name (.cdr / .pdf) <Text as="span" color="red.500">*</Text>
                        </CustomFormLabel>
                        <CustomInput
                          placeholder="For example: coating-1001.cdr"
                          maxLength={200}
                          value={coatingPlate.plateFileName || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCoatingPlate((prev) => ({ ...prev, plateFileName: val }));
                            if (CDR_PDF.test(val.trim())) clearSendPlateError("plateFileName");
                          }}
                          isReadOnly={isReadOnly}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {sendPlateErrors.plateFileName && (
                          <FormErrorMessage>{sendPlateErrors.plateFileName}</FormErrorMessage>
                        )}
                      </FormControl>
                    </VStack>
                  </GridItem>

                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <FormControl isInvalid={sendPlateErrors.emailRecipients} mb={(coatingPlate.emailRecipients?.sendToVendor || coatingPlate.emailRecipients?.sendToManual) ? 2 : 0}>
                      <CustomFormLabel>
                        Email Recipients <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>

                      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={coatingPlate.emailRecipients?.sendToVendor}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setCoatingPlate((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Vendor Email
                          </Checkbox>
                          {coatingPlate.emailRecipients?.sendToVendor && (
                            (() => {
                              const vendorId = typeof coatingPlate.vendorName === 'object' ? coatingPlate.vendorName?._id : coatingPlate.vendorName;
                              const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                              const vendorEmail =
                                coatingPlate.vendorEmail ||
                                selectedVendorFromList?.email ||
                                selectedVendorFromList?.concernPersonEmail;
                              const hasVendor = !!vendorId && vendorId !== "";

                              return (
                                <Box>
                                  {!hasVendor ? (
                                    <Text fontSize="xs" color="red.500">
                                      Please select a Vendor Name from the top dropdown first.
                                    </Text>
                                  ) : vendorEmail ? (
                                    <FormControl>
                                      <CustomInput
                                        value={vendorEmail}
                                        isReadOnly={true}
                                        style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#F7FAFC", color: "#2F855A", fontWeight: "bold" }}
                                      />
                                    </FormControl>
                                  ) : null}
                                </Box>
                              );
                            })()
                          )}
                        </VStack>

                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={coatingPlate.emailRecipients?.sendToManual}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setCoatingPlate((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToManual: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Any Other(CC)
                          </Checkbox>
                          {coatingPlate.emailRecipients?.sendToManual && (
                            <FormControl isInvalid={!!sendPlateErrors.manualEmail}>
                              <CustomInput
                                type="email"
                                placeholder="Enter email address"
                                value={coatingPlate.emailRecipients?.manualEmail || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCoatingPlate((prev) => ({
                                    ...prev,
                                    emailRecipients: { ...prev.emailRecipients, manualEmail: val },
                                  }));
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (val.trim() && emailRegexStrict.test(val.trim())) {
                                    clearSendPlateError("manualEmail");
                                    clearSendPlateError("emailRecipients");
                                  }
                                }}
                                onBlur={() => {
                                  const manualEmailVal = (coatingPlate.emailRecipients?.manualEmail || "").trim();
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (manualEmailVal && !emailRegexStrict.test(manualEmailVal)) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Invalid email address." }));
                                  } else if (!manualEmailVal) {
                                    // Empty: nothing said on Tab; the Send press says "Email address is required."
                                  } else {
                                    const vendorId = typeof coatingPlate.vendorName === 'object' ? coatingPlate.vendorName?._id : coatingPlate.vendorName;
                                    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                                    const defaultEmail =
                                      (typeof coatingPlate.vendorName === 'object' ? (coatingPlate.vendorName?.email || coatingPlate.vendorName?.concernPersonEmail) : null) ||
                                      selectedVendorFromList?.email ||
                                      selectedVendorFromList?.concernPersonEmail || "";
                                    const currentVendorEmail = (coatingPlate.vendorEmail !== undefined ? coatingPlate.vendorEmail : defaultEmail || "").trim().toLowerCase();
                                    if (coatingPlate.emailRecipients?.sendToVendor && currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
                                      setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Duplicate email address." }));
                                    }
                                  }
                                }}
                                isReadOnly={isReadOnly}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                              {sendPlateErrors.manualEmail && (
                                <FormErrorMessage>{sendPlateErrors.manualEmail}</FormErrorMessage>
                              )}
                            </FormControl>
                          )}
                        </VStack>
                      </SimpleGrid>

                      {sendPlateErrors.emailRecipients && (
                        <FormErrorMessage>{sendPlateErrors.emailRecipients}</FormErrorMessage>
                      )}
                    </FormControl>
                  </GridItem>
                </Grid>
              </VStack>
            </SectionLayout>

          </>
        )}

        {/* Plate History & Tracking */}
        {id && displayPlateLogs.length > 0 && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              Plate History & Tracking
            </Text>
             {(() => {
              const uniquePlateLogs = (displayPlateLogs || []).filter((log, idx, arr) => {
                if (log.action === "Email Delivery Failure") return true;
                const normComment = normalizeComment(log.comments);
                const logTime = log.timestamp ? new Date(log.timestamp).getTime() : 0;
                const firstIdx = arr.findIndex((l) => {
                  if (l.action !== log.action) return false;
                  if (normalizeComment(l.comments) !== normComment) return false;
                  const lTime = l.timestamp ? new Date(l.timestamp).getTime() : 0;
                  if (logTime && lTime) {
                    return Math.abs(logTime - lTime) < 300000;
                  }
                  return true;
                });
                return firstIdx === idx;
              });

                  if (uniquePlateLogs.length === 0) return null;
 
                  return (
            <Box overflowX="auto" bg="white" borderRadius="md" shadow="sm" border="1px solid" borderColor="gray.200" p={2}>
              <Table size="sm" variant="simple">
                <Thead bg="gray.50">
                  <Tr>
                    <Th fontSize="10px">Date & Time</Th>
                    <Th fontSize="10px">Action</Th>
                    <Th fontSize="10px">User</Th>
                    <Th fontSize="10px">Details / Comments</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {uniquePlateLogs.map((log, i) => {
                    let badgeColor = "gray";
                    if (log.action && log.action.includes("Sent to Vendor")) badgeColor = "blue";
                    else if (log.action && (log.action.includes("Viewed") || log.action.includes("Downloaded"))) badgeColor = "purple";
                    else if (log.action && (log.action.includes("Edit") || log.action.includes("Re-opened"))) badgeColor = "orange";
                    else if (log.action === "Approved") badgeColor = "green";
                    else if (log.action && (log.action === "Rejected" || log.action.includes("Failure"))) badgeColor = "red";

                    return (
                      <Tr key={i}>
                        <Td fontSize="xs" whiteSpace="nowrap" color="gray.600">
                          {formatDisplayDateTime(log.timestamp)}
                        </Td>
                        <Td>
                          <Badge colorScheme={badgeColor} fontSize="2xs" px={2} py={0.5} borderRadius="full">
                            {log.actionDisplay || log.action}
                          </Badge>
                        </Td>
                        <Td fontSize="xs" fontWeight="medium" color="gray.700">
                          {log.performedByName || log.performedByRole || "User"}
                        </Td>
                        <Td fontSize="xs" color="gray.700" whiteSpace="normal" minW="200px" maxW="400px">
                          {log.comments ? (
                            <Box
                              as="pre"
                              whiteSpace="pre-wrap"
                              wordBreak="break-word"
                              fontFamily="inherit"
                              fontSize="xs"
                              color="gray.700"
                              m={0}
                              p={0}
                            >
                              {log.comments}
                            </Box>
                          ) : "-"}
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
            </Box>
                  );
                })()}
          </>
        )}

        {/* Buttons */}
        <StepReceived
          path="coating-plate"
          id={id}
          words="coating plate"
          plateStatus={coatingPlate.plateStatus}
          vendor={coatingPlate.vendorName}
          isReadOnly={isReadOnly}
          onChange={(doc) => setCoatingPlate((prev) => ({ ...prev, plateStatus: doc?.plateStatus, coatingPlateStatus: doc?.coatingPlateStatus }))}
        />
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={id ? !isDirty : false}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update" : "Create +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => {
                  if (onClose) onClose();
                  else navigate("/admin/coating-plate");
                }}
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

      {/* Add New Vendor Modal */}
      <VendorFormModal
        isOpen={vendorModal.isOpen}
        onClose={vendorModal.onClose}
        onSuccess={handleNewVendorSuccess}
      />
    </>
  );
}
