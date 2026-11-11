import _ from "../../../utils/lodashLite";
import { useEffect, useState, useRef, useMemo } from "react";
import { useFormState } from "../../../hooks/useFormState.jsx";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { useFormData } from "../../../hooks/useFormData";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { getSobIdDisplayForDieDrawing } from "../../../utils/dataUtils";
import { dieDrawingService } from "../../../api/services";
import { Helmet } from "react-helmet";
import { useLocation } from "react-router-dom";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Box,
  Divider,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  Portal,
  Text,
  Flex,
  Radio,
  RadioGroup,
  Stack,
  Checkbox,
  Badge,
  Textarea,
  useDisclosure,
  useToast,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  Grid,
  GridItem,
  VStack,
  HStack,
} from "@chakra-ui/react";
import CustomVendorModel from "../../../shared/components/modals/CustomVendorModel";
import { ChevronDownIcon, AttachmentIcon, DownloadIcon, WarningIcon } from "@chakra-ui/icons";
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
import StatusSelect from "../../../Admin/components/StatusSelect";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import { useUser } from "../../../Admin/context/UserContext";

const getDirectDownloadLink = (url, docId = null, modelName = "DieDrawing", responseIndex = 0) => {
  if (!url && docId) {
    const getCleanBaseUrl = () => {
      const defaultUrl = import.meta.env.VITE_SERVER_URL || "http://localhost:4004";
      try {
        const urlObj = new URL(defaultUrl);
        if ((urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1') && typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
          urlObj.hostname = window.location.hostname;
          return urlObj.toString().replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
        }
        return defaultUrl.replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
      } catch (e) {
        return defaultUrl.replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
      }
    };
    return `${getCleanBaseUrl()}/api/public/download-vendor-attachment/${modelName}/${docId}/${responseIndex}`;
  }
  if (!url || typeof url !== 'string') return "";
  const trimmed = url.trim();

  const driveRegex = /(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/open\?id=)([\w-]+)/;
  const match = trimmed.match(driveRegex);
  if (match && match[1]) {
    return `https://drive.google.com/uc?export=download&id=${match[1]}`;
  }

  const getCleanBaseUrl = () => {
    const defaultUrl = import.meta.env.VITE_SERVER_URL || "http://localhost:4004";
    try {
      const urlObj = new URL(defaultUrl);
      if ((urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1') && typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
        urlObj.hostname = window.location.hostname;
        return urlObj.toString().replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
      }
      return defaultUrl.replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
    } catch (e) {
      return defaultUrl.replace(/\/(admin|api\/public)\/?$/i, '').replace(/\/$/, "");
    }
  };

  if (trimmed.includes('/api/public/download-vendor-attachment/')) {
    const idx = trimmed.indexOf('/api/public/download-vendor-attachment/');
    const relativePath = trimmed.substring(idx);
    return `${getCleanBaseUrl()}${relativePath}`;
  }

  if (trimmed.includes('/uploads/')) {
    const idx = trimmed.indexOf('/uploads/');
    const relativePath = trimmed.substring(idx);
    return `${getCleanBaseUrl()}${relativePath}`;
  }

  if (trimmed.startsWith('/api/public/')) {
    return `${getCleanBaseUrl()}${trimmed}`;
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsedUrl = new URL(trimmed);
      if ((parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1') && typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
        return `${getCleanBaseUrl()}${parsedUrl.pathname}${parsedUrl.search}`;
      }
    } catch (e) {}
    return trimmed;
  }

  if (docId) {
    return `${getCleanBaseUrl()}/api/public/download-vendor-attachment/${modelName}/${docId}/${responseIndex}`;
  }

  return "";
};

const getCleanFileName = (fileUrl) => {
  if (!fileUrl) return "";
  const parts = String(fileUrl).split('/');
  let name = parts[parts.length - 1];
  name = name.replace(/^[a-fA-F0-9]{24}_\d+_/, '').replace(/^\d+_\d+_/, '');
  // If the last part is just a numeric response index (e.g. /.../0), return empty so browser respects Content-Disposition header
  if (/^\d+$/.test(name)) return "";
  return name || "";
};

const cleanDisplayComment = (commentStr) => {
  if (!commentStr) return "";
  let str = String(commentStr);
  const onWroteMatch = str.match(/\bOn\s+[A-Za-z0-9,:\s\-\/\\@<>."']{3,250}?\bwrote:/i);
  if (onWroteMatch) {
    str = str.substring(0, onWroteMatch.index);
  }
  const headerMatch = str.match(/\b(From|Sent|To|Subject):\s+[^\n]{1,200}/i);
  if (headerMatch) {
    str = str.substring(0, headerMatch.index);
  }
  const quotedMatch = str.match(/(?:\r?\n|^)\s*>+/);
  if (quotedMatch) {
    str = str.substring(0, quotedMatch.index);
  }
  return str.trim();
};

const calculateTotalUps = (jobCardObj) => {
  if (!jobCardObj || !Array.isArray(jobCardObj.artWorkDetails)) return 0;
  
  let total = 0;
  jobCardObj.artWorkDetails.forEach((row) => {
    if (Array.isArray(row.artWorkBatches) && row.artWorkBatches.length > 0) {
      row.artWorkBatches.forEach((batch) => {
        total += Number(batch.ups || 0);
      });
    } else if (row.ups) {
      total += Number(row.ups || 0);
    }
  });
  return total;
};


export default function DieDrawingForm({ id: propId, isReadOnly = false, initialEditReasons, onClose }) {
  const location = useLocation();
  const editReasons = initialEditReasons || location?.state?.editReasons;
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError, showWarning, showInfo,
  } = useFormState({ propId, isReadOnly });
  const { user } = useUser();

  const toast = useToast();

  // Fetch dropdowns using centralized hook
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
     allUsers: { endpoint: "/user/dropdown", params: {} },
  });
  const { vendors: rawVendors = [], allUsers = [] } = dropdowns;

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  const handleNewVendorSuccess = () => {
    refetchDropdowns();
    showSuccess("Success", "Vendor created successfully");
  };

  const users = useMemo(() => {
    const allDesigners = allUsers.filter((u) => u.roles?.some((r) => r.roleName === "Designer"));
    if (!isReadOnly && user && user.roles?.some((r) => r.roleName === "Designer")) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly]);

  const REASON_OPTIONS = [
    { value: "Mistake by Designer", label: "Mistake by Designer" },
    { value: "Mistake by Client", label: "Mistake by Client" },
    { value: "Other", label: "Other" },
  ];

  const [dieDrawing, setDieDrawing] = useState({
    status: "1",
    dieDrawingStatus: "pending",
    sendForApproval: false,
    jobCardNo: "",
    mode: "new",
    reference: "",
    date: "",

    correctionInformation: {
      correctionRequire: "no",
      information: [],
      markAsFinalRevision: false,
      receivedApprovalDate: "",
      receivedDesinerName: "",
    },

    // === NEW: Send Plate to Vendor fields ===
    sendPlate: "No",
    plateRequirements: "",
    emailRecipients: {
      sendToManual: false,
      sendToVendor: true,
      manualEmail: "",
    },
    plateStatus: "Not Sent",
    plateFileUrl: "",
    plateTimestamps: {},
    plateLogs: [],
    vendorResponses: [],
    designerCorrectionComments: "",
    vendorEmail: "", // populated straight from backend's vendorName populate — the reliable source
  });

  // Local state for vendors added inline (combined with hook data)
  const [addedVendors, setAddedVendors] = useState([]);
  const vendors = useMemo(() => [...rawVendors, ...addedVendors], [rawVendors, addedVendors]);
  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [newVendorName, setNewVendorName] = useState("");
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const vendorMenuButtonRef = useRef(null);
  const itemRefs = useRef([]);
  const [initialDieDrawing, setInitialDieDrawing] = useState(null);
  const isDirty = initialDieDrawing ? !_.isEqual(dieDrawing, initialDieDrawing) : false;

  const [noticeModal, setNoticeModal] = useState({
    isOpen: false,
    action: null,
    message: "",
  });

  const normalizeComment = (c) => {
    if (!c) return "";
    if (Array.isArray(c)) return c.map(s => String(s).trim()).filter(Boolean).join(", ").toLowerCase();
    return String(c).split(",").map(s => s.trim()).filter(Boolean).join(", ").toLowerCase();
  };

  const displayPlateLogs = useMemo(() => {
    const logs = [...(dieDrawing.plateLogs || [])];
    const activeReasons = editReasons || dieDrawing._editReasons;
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
          performedByName: user?.name || user?.userName || user?.username || "User",
          comments: reasonsStr,
          timestamp: new Date(),
        });
      }
    }
    return logs;
  }, [dieDrawing.plateLogs, dieDrawing._editReasons, editReasons, user]);

  useEffect(() => {
    if (users.length > 0) {
      if (dieDrawing.designer) {
        if (typeof dieDrawing.designer === 'object') {
          setDieDrawing((prev) => ({ ...prev, designer: dieDrawing.designer._id }));
          return;
        }
        if (!isReadOnly) {
          const designerId = dieDrawing.designer;
          const isValid = users.some((u) => u._id === designerId);
          if (!isValid) {
            setDieDrawing((prev) => ({ ...prev, designer: "" }));
          }
        }
      } else if (user && !isReadOnly) {
        const loggedInDesigner = users.find((u) => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setDieDrawing((prev) => ({ ...prev, designer: loggedInDesigner._id }));
        }
      }
    }
  }, [users, user, dieDrawing.designer, isReadOnly]);

  // === NEW: Send Plate action-specific state (separate from main form save) ===
  const [plateFile, setPlateFile] = useState(null);
  const [sendPlateLoading, setSendPlateLoading] = useState(false);
  const [sendPlateErrors, setSendPlateErrors] = useState({});

  // === NEW: Designer Action state ===
  const [designerActionLoadingType, setDesignerActionLoadingType] = useState(null);
  const [designerActionErrors, setDesignerActionErrors] = useState({});

  const filteredVendors = vendors.filter((v) =>
    v.vendorName && (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );

  const ensureCorrectionInfo = (info) => {
    return {
      correctionRequire: info?.correctionRequire || "no",
      information: Array.isArray(info?.information) ? info.information : [],
      markAsFinalRevision: !!info?.markAsFinalRevision,
      receivedApprovalDate: info?.receivedApprovalDate || "",
      receivedDesinerName: info?.receivedDesinerName || "",
    };
  };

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

  const formatForServer = (localString) => {
    if (!localString) return null;
    const d = new Date(localString);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  };

  // === NEW: Display formatter for timestamps in history/status blocks ===
  const formatDisplayDateTime = (value) => {
    if (!value) return "-";
    const d = new Date(value);
    if (isNaN(d.getTime())) return "-";
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    return `${day}/${month}/${year} ${hours}:${minutes}`;
  };

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
  }, [vendorMenuOpen]);

  useFormData({
    id,
    fetchFn: dieDrawingService.getById,
    setLoading,
    setFormData: (respData) => {
      console.log("VENDOR DATA CHECK:", respData.vendorName);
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

      const mappedData = {
        ...respData,
        jobCardNo:
          typeof respData.jobCardNo === "object"
            ? respData.jobCardNo
            : { _id: respData.jobCardNo, jobCardNo: "" },
        artWorkNo: getArtworkNumberDisplay(respData.jobCardNo),
        designer:
          respData.designer && typeof respData.designer === "object"
            ? respData.designer._id
            : respData.designer,
        rawMode: respData.mode,
        mode: respData.mode === "auto" ? "new" : respData.mode || "new",
        vendorName:
          respData.vendorName && typeof respData.vendorName === "object"
            ? respData.vendorName._id
            : respData.vendorName,
        vendorLabel:
          respData.vendorName && typeof respData.vendorName === "object"
            ? respData.vendorName.vendorName
            : typeof respData.vendorName === "string"
              ? respData.vendorName
              : "",
        // Captures the email straight from the backend's populated Vendor
        // object — this is the reliable source (doesn't depend on whether
        // the vendor happens to be present in the dropdown list, which may
        // be paginated/limited).
        vendorEmail:
          respData.vendorName && typeof respData.vendorName === "object"
            ? respData.vendorName.email || respData.vendorName.concernPersonEmail || ""
            : "",
        reference:
          respData.reference === "JobSheetComplete" || respData.reference === "JobSheetPreparation"
            ? ""
            : respData.reference || "",
        dieDrawingStatus: respData.dieDrawingStatus || "pending",
        date: formatForInput(respData.sendingDate || respData.createdAt),

        correctionInformation: {
          correctionRequire: respData.correctionInformation?.correctionRequire || "no",
          information: (respData.correctionInformation?.information || []).map((info) => ({
            date: info.date ? formatForInput(info.date) : "",
            designerName:
              info.designerName && typeof info.designerName === "object"
                ? info.designerName._id
                : info.designerName || "",
            revisionNo: info.revisionNo || "",
            reason: info.reason || "",
            otherReason: info.otherReason || "",
          })),
          markAsFinalRevision: !!respData.correctionInformation?.markAsFinalRevision,
          receivedApprovalDate: respData.correctionInformation?.receivedApprovalDate
            ? formatForInput(respData.correctionInformation.receivedApprovalDate)
            : "",
          receivedDesinerName:
            respData.correctionInformation?.receivedDesinerName &&
              typeof respData.correctionInformation.receivedDesinerName === "object"
              ? respData.correctionInformation.receivedDesinerName._id
              : respData.correctionInformation?.receivedDesinerName || "",
        },

        // === NEW: map Send Plate fields from server ===
        sendPlate: respData.sendPlate || "No",
        plateRequirements: respData.plateRequirements || "",
        emailRecipients: {
          sendToManual: !!respData.emailRecipients?.sendToManual,
          sendToVendor: respData.plateStatus === "Not Sent" ? true : !!respData.emailRecipients?.sendToVendor,
          manualEmail: respData.emailRecipients?.manualEmail || "",
        },
        plateStatus: respData.plateStatus || "Not Sent",
        plateFileUrl: respData.plateFileUrl || "",
        plateTimestamps: respData.plateTimestamps || {},
        plateLogs: respData.plateLogs || [],
        vendorResponses: respData.vendorResponses || [],
        designerCorrectionComments: respData.designerCorrectionComments || "",
        createdAt: respData.createdAt,
        createdBy: respData.createdBy,
      };

      setDieDrawing(_.cloneDeep(mappedData));
      setInitialDieDrawing(_.cloneDeep(mappedData));
    },
    enabled: !!id,
  });

  const validate = () => {
    const newErrors = {};

    if (!dieDrawing.jobCardNo) newErrors.jobCardNo = "Job Card No is required.";
    if (dieDrawing.mode !== "repeat") {
      if (!dieDrawing.designer) newErrors.designer = "Designer is required.";

      if (!dieDrawing.vendorName)
        newErrors.vendorName = "Vendor Name is required.";
    }

    if (dieDrawing.sendForApproval) {
      const correctionInfo = ensureCorrectionInfo(dieDrawing.correctionInformation);

      let lastValidDateObj = null;

      if (correctionInfo.correctionRequire === "yes") {
        const infoErrors = [];
        const correctionArray = correctionInfo.information;

        correctionArray.forEach((info, index) => {
          const error = {};
          const correctionDateObj = info.date ? new Date(info.date) : null;

          if (!info.date) {
            error.date = "Date & Time is required.";
          } else {
            const year = correctionDateObj.getFullYear();
            if (year < 2000 || year > 2099) {
              error.date = "Year must be between 2000 and 2099.";
            } else {
              if (index > 0) {
                const prevDate = correctionArray[index - 1].date ? new Date(correctionArray[index - 1].date) : null;
                if (prevDate && correctionDateObj < prevDate) {
                  error.date = "Correction date cannot be earlier than previous correction date.";
                }
              }

              if (!error.date) {
                lastValidDateObj = correctionDateObj;
              }
            }
          }

          if (!info.designerName) {
            error.designerName = "Designer is required.";
          }

          if (info.revisionNo && !/^\d+$/.test(String(info.revisionNo))) {
            error.revisionNo = "Only numbers allowed";
          } else if (info.revisionNo && String(info.revisionNo).length > 10) {
            error.revisionNo = "Max 10 digits.";
          }

          const reasons = (info.reason || "").split(", ").filter(Boolean);
          if (reasons.length === 0) {
            error.reason = "Reason is required.";
          } else if (
            reasons.includes("Other") &&
            (!info.otherReason || String(info.otherReason).trim() === "")
          ) {
            error.reason = "Please specify the other reason.";
          }

          if (Object.keys(error).length > 0) infoErrors[index] = error;
        });

        if (infoErrors.length > 0) {
          newErrors.correctionInformation_information = infoErrors;
        }
      }

      if (correctionInfo.markAsFinalRevision) {
        const finalDateObj = correctionInfo.receivedApprovalDate ? new Date(correctionInfo.receivedApprovalDate) : null;

        if (!correctionInfo.receivedApprovalDate) {
          newErrors.correctionInformation_receivedApprovalDate = "Received Date is required.";
        } else {
          const year = finalDateObj.getFullYear();
          if (year < 2000 || year > 2099) {
            newErrors.correctionInformation_receivedApprovalDate = "Year must be between 2000 and 2099.";
          } else if (lastValidDateObj && finalDateObj < lastValidDateObj) {
            newErrors.correctionInformation_receivedApprovalDate =
              `Received Date cannot be earlier than the ${correctionInfo.correctionRequire === "yes" ? "correction" : "sending"} date.`;
          }
        }
        if (!correctionInfo.receivedDesinerName)
          newErrors.correctionInformation_receivedDesinerName = "Received Designer is required.";
      }
    }

    if (!dieDrawing.status) {
      newErrors.status = "Status is required.";
    }

    // Trigger Send to Vendor validation on Update button when Send to Vendor = Yes
    if (id && dieDrawing.sendPlate === "Yes" && dieDrawing.mode !== "repeat") {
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

  const addCorrectionRow = () => {
    const current = ensureCorrectionInfo(dieDrawing.correctionInformation);
    const updatedInfo = [
      ...current.information,
      { date: "", designerName: "", revisionNo: "", reason: "", otherReason: "" },
    ];
    setDieDrawing({
      ...dieDrawing,
      correctionInformation: {
        ...current,
        correctionRequire: "yes",
        information: updatedInfo,
        markAsFinalRevision: false,
      },
    });
  };

  const removeCorrectionRow = (indexToRemove) => {
    const current = ensureCorrectionInfo(dieDrawing.correctionInformation);
    const updatedInfo = current.information.filter((_, i) => i !== indexToRemove);
    setDieDrawing({
      ...dieDrawing,
      correctionInformation: {
        ...current,
        information: updatedInfo,
      },
    });
  };

  const updateCorrectionRow = (index, fieldOrObject, value) => {
    const current = ensureCorrectionInfo(dieDrawing.correctionInformation);
    const updatedInfo = [...current.information];
    if (typeof fieldOrObject === "object" && fieldOrObject !== null) {
      updatedInfo[index] = { ...updatedInfo[index], ...fieldOrObject };
    } else {
      updatedInfo[index] = { ...updatedInfo[index], [fieldOrObject]: value };
    }
    setDieDrawing({
      ...dieDrawing,
      correctionInformation: {
        ...current,
        information: updatedInfo,
      },
    });
  };

  useEffect(() => {
    const active = editReasons || location?.state?.editReasons;
    if (active && (Array.isArray(active) ? active.length > 0 : String(active).trim())) {
      setDieDrawing((prev) => ({ ...prev, _editReasons: active }));
    }
  }, [editReasons, location?.state?.editReasons]);

  const { submit } = useFormSubmit({
    createFn: dieDrawingService.create,
    updateFn: dieDrawingService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const payload = {
        ...data,
        _editReasons: editReasons || location?.state?.editReasons || data._editReasons,
        jobCardNo: typeof data.jobCardNo === "object" && data.jobCardNo ? data.jobCardNo._id : data.jobCardNo,
        mode: (data.rawMode === "auto" && data.mode === "new") ? "auto" : (data.mode || "auto"),
        status: Number(data.status),
        vendorName: data.vendorName ? data.vendorName : null,
        designer: data.designer ? data.designer : null,
        sendingDate: formatForServer(data.date),

        correctionInformation: {
          correctionRequire: data.correctionInformation.correctionRequire,
          markAsFinalRevision: data.correctionInformation.markAsFinalRevision,
          receivedApprovalDate: data.correctionInformation.receivedApprovalDate
            ? formatForServer(data.correctionInformation.receivedApprovalDate)
            : null,
          receivedDesinerName: data.correctionInformation.receivedDesinerName || null,
          information: (data.correctionInformation.information || []).map((info) => ({
            ...info,
            date: info.date ? formatForServer(info.date) : null,
            revisionNo: info.revisionNo ? Number(info.revisionNo) : null,
            reason: info.reason || "",
            otherReason: info.otherReason || null,
            designerName: info.designerName || null,
          })),
        },
        // Note: sendPlate/plateStatus/plateLogs etc. are intentionally NOT sent
        // through the normal Update button — they're managed exclusively via
        // the dedicated "Send Plate" / Designer Action buttons below, so we
        // never accidentally overwrite server-side workflow state on a normal save.
      };
      delete payload.plateTimestamps;
      delete payload.plateLogs;
      delete payload.vendorResponses;
      delete payload.designerCorrectionComments;
      delete payload.rawMode;
      delete payload.date;
      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      if (onClose) onClose();
      else navigate("/admin/die-drawing");
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(dieDrawing);

  const handleAddVendor = () => {
    if (!newVendorName.trim()) return;
    const newVendor = { _id: newVendorName, vendorName: newVendorName };
    setAddedVendors((prev) => [...prev, newVendor]);
    setDieDrawing((prev) => ({ ...prev, vendorName: newVendorName, vendorLabel: newVendorName }));
    setNewVendorName("");
    setIsVendorOpen(false);
  };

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

  // Auto-clear emailRecipients error when a valid vendor email is available
  useEffect(() => {
    if (!dieDrawing.emailRecipients?.sendToVendor) return;
    if (!sendPlateErrors.emailRecipients) return;
    const vendorId = typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName;
    if (!vendorId) {
      if (sendPlateErrors.emailRecipients?.includes("This vendor has no registered email")) {
        clearSendPlateError("emailRecipients");
      }
      return;
    }
    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
    const vendorEmail =
      dieDrawing.vendorEmail ||
      (typeof dieDrawing.vendorName === 'object' ? (dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail) : null) ||
      selectedVendorFromList?.email ||
      selectedVendorFromList?.concernPersonEmail;
    if (vendorEmail) {
      clearSendPlateError("emailRecipients");
    }
  }, [dieDrawing.vendorName, dieDrawing.emailRecipients, sendPlateErrors.emailRecipients, vendors]);

  const validateSendPlate = () => {
    const newErrors = {};
    let hasTopErrors = false;
    const topErrors = {};

    if (!dieDrawing.designer) {
      topErrors.designer = "Designer must be selected.";
      hasTopErrors = true;
    } else {
      topErrors.designer = null;
    }



    if (!dieDrawing.vendorName) {
      topErrors.vendorName = "Vendor Name must be selected.";
      hasTopErrors = true;
    } else {
      topErrors.vendorName = null;
    }

    setErrors((prev) => {
      const updated = { ...prev };
      if (topErrors.designer) updated.designer = topErrors.designer;
      else delete updated.designer;



      if (topErrors.vendorName) updated.vendorName = topErrors.vendorName;
      else delete updated.vendorName;

      return updated;
    });

    if (!dieDrawing.emailRecipients.sendToManual && !dieDrawing.emailRecipients.sendToVendor) {
      newErrors.emailRecipients = "Select at least one recipient (Vendor or Any Other(CC)).";
    }

    if (dieDrawing.emailRecipients?.sendToManual) {
      const manualEmailVal = (dieDrawing.emailRecipients?.manualEmail || "").trim();
      const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
      if (!manualEmailVal) {
        newErrors.manualEmail = "Email address is required when Any Other(CC) is selected.";
      } else if (!emailRegexStrict.test(manualEmailVal)) {
        newErrors.manualEmail = "Invalid email address.";
      } else if (dieDrawing.emailRecipients?.sendToVendor) {
        const vendorId = typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName;
        const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
        const defaultEmail =
          (typeof dieDrawing.vendorName === 'object' ? (dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail) : null) ||
          selectedVendorFromList?.email ||
          selectedVendorFromList?.concernPersonEmail || "";
        const currentVendorEmail = (dieDrawing.vendorEmail !== undefined ? dieDrawing.vendorEmail : defaultEmail || "").trim().toLowerCase();
        if (currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
          newErrors.manualEmail = "Duplicate email address.";
        }
      }
    }



    const driveUrl = dieDrawing.plateFileUrl?.trim();
    if (!driveUrl) {
      newErrors.plateFileUrl = "Google Drive file link is required.";
    } else if (!/https?:\/\/(?:www\.)?drive\.google\.com\//i.test(driveUrl)) {
      newErrors.plateFileUrl = "Please enter a valid Google Drive file link.";
    }

    setSendPlateErrors(newErrors);
    return Object.keys(newErrors).length === 0 && !hasTopErrors;
  };

  const handleSendPlate = async () => {
    if (!validateSendPlate()) return;
    setSendPlateLoading(true);
    try {
      const finalMode = (dieDrawing.rawMode === "auto" && dieDrawing.mode === "new") ? "auto" : (dieDrawing.mode || "auto");
      const isResend = dieDrawing.plateStatus && dieDrawing.plateStatus !== "Not Sent";
      const payload = {
        plateRequirements: dieDrawing.plateRequirements || "",
        emailRecipients: dieDrawing.emailRecipients,
        plateFileUrl: dieDrawing.plateFileUrl,
        vendorName: typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName,
        vendorEmail: dieDrawing.vendorEmail,
        designer: typeof dieDrawing.designer === 'object' ? dieDrawing.designer?._id : dieDrawing.designer,
        mode: finalMode,
      };

      const res = await dieDrawingService.sendPlate(id, payload);

      const newLogs = res.data?.plateLogs || [];
      const lastLog = newLogs[newLogs.length - 1];
      const isFailed = lastLog && lastLog.action === "Email Delivery Failure";
      if (!isFailed) {
        showSuccess("Success", isResend ? "Email resent to vendor successfully." : "Die Plate sent to vendor successfully.");
      }
      const resVendorId =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?._id : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?._id : res.data?.vendorId);

      const resVendorLabel =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?.vendorName : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?.vendorName : null);

      setDieDrawing((prev) => ({
        ...prev,
        vendorName: resVendorId || prev.vendorName,
        vendorLabel: resVendorLabel || prev.vendorLabel,
        plateStatus: res.data?.plateStatus || prev.plateStatus,
        sendPlate: res.data?.sendPlate || prev.sendPlate,
        plateFileUrl: "", // Reset to empty after sending as requested
        plateRequirements: "", // Reset to empty after sending
        vendorEmail: res.data?.vendorName?.email || res.data?.vendorName?.concernPersonEmail || prev.vendorEmail,
        emailRecipients: {
          sendToManual: false,
          sendToVendor: res.data?.plateStatus === "Not Sent" ? true : !!(res.data?.emailRecipients?.sendToVendor),
          manualEmail: "",
        },
        plateLogs: res.data?.plateLogs || prev.plateLogs,
      }));
    } catch (err) {
      showError("Error", err?.response?.data?.message || err?.data?.message || err?.message || "Failed to send die plate.");
    } finally {
      setSendPlateLoading(false);
    }
  };

  const getLatestVendorReplyTime = (doc) => {
    let lastTime = null;
    if (doc?.plateTimestamps?.vendorResponseDate) {
      lastTime = new Date(doc.plateTimestamps.vendorResponseDate).getTime();
    }
    if (doc?.vendorResponses && doc.vendorResponses.length > 0) {
      const latestVr = doc.vendorResponses[doc.vendorResponses.length - 1];
      if (latestVr && latestVr.receivedAt) {
        const t = new Date(latestVr.receivedAt).getTime();
        if (!lastTime || t > lastTime) lastTime = t;
      }
    }
    if (doc?.plateLogs && doc.plateLogs.length > 0) {
      const vrLogs = doc.plateLogs.filter((l) => l.action === "Vendor Response Received");
      if (vrLogs.length > 0) {
        const t = new Date(vrLogs[vrLogs.length - 1].timestamp).getTime();
        if (!lastTime || t > lastTime) lastTime = t;
      }
    }
    return lastTime;
  };

  const executeDesignerAction = async (action) => {
    setSendPlateErrors({});
    setDesignerActionLoadingType(action);
    try {
      const res = await dieDrawingService.designerAction(id, {
        action,
        comments: dieDrawing.plateRequirements,
        plateFileUrl: dieDrawing.plateFileUrl,
        designer: typeof dieDrawing.designer === 'object' ? dieDrawing.designer?._id : dieDrawing.designer,
        emailRecipients: dieDrawing.emailRecipients,
      });
      showSuccess("Success", `Marked as ${action} successfully.`);
      const designerId =
        res.data?.designer && typeof res.data.designer === "object"
          ? res.data.designer._id
          : res.data?.designer;
      const vendorId =
        res.data?.vendorName && typeof res.data.vendorName === "object"
          ? res.data.vendorName._id
          : res.data?.vendorName;
      setDieDrawing((prev) => ({
        ...prev,
        ...res.data,
        plateFileUrl: "", // Reset to empty after action
        plateRequirements: "", // Reset to empty after action
        designer: designerId || prev.designer,
        vendorName: vendorId || prev.vendorName,
      }));
    } catch (err) {
      showError("Error", err?.response?.data?.message || `Failed to mark as ${action}.`);
    } finally {
      setDesignerActionLoadingType(null);
    }
  };

  // === NEW: Designer Action handler (Approve / Reject / Need Corrections) ===
  const handleDesignerAction = async (action) => {
    if (action === "Need Corrections" || action === "Rejected" || action === "Approved") {
      let hasTopErrors = false;
      const topErrors = {};

      if (!dieDrawing.designer) {
        topErrors.designer = "Designer must be selected.";
        hasTopErrors = true;
      } else {
        topErrors.designer = null;
      }

      if (!dieDrawing.vendorName) {
        topErrors.vendorName = "Vendor Name must be selected.";
        hasTopErrors = true;
      } else {
        topErrors.vendorName = null;
      }

      setErrors((prev) => {
        const updated = { ...prev };
        if (topErrors.designer) updated.designer = topErrors.designer;
        else delete updated.designer;

        if (topErrors.vendorName) updated.vendorName = topErrors.vendorName;
        else delete updated.vendorName;

        return updated;
      });

      const errors = {};
      if (!dieDrawing.plateRequirements?.trim()) {
        errors.plateRequirements = `Comments are required in the Requirements box for ${action.toLowerCase()}.`;
      }
      const driveUrl = dieDrawing.plateFileUrl?.trim();
      if (driveUrl && !/https?:\/\/(?:www\.)?drive\.google\.com\//i.test(driveUrl)) {
        errors.plateFileUrl = "Please enter a valid Google Drive file link.";
      }

      if (hasTopErrors || Object.keys(errors).length > 0) {
        setSendPlateErrors(errors);
        return;
      }
    }

    if (action === "Need Corrections" || action === "Rejected") {
      const actionText = action === "Need Corrections" ? "Need Corrections" : "Rejected";
      setNoticeModal({
        isOpen: true,
        action,
        message: `Please wait 60 seconds after the vendor's reply before sending ${actionText}.`,
      });
      return;
    }

    await executeDesignerAction(action);
  };

  // === NEW: Status badge color helper ===
  const getPlateStatusColor = (status) => {
    switch (status) {
      case "Sent to Vendor": return "blue";
      case "Viewed": return "purple";
      case "Vendor Response Received": return "orange";
      case "Need Corrections": return "yellow";
      case "Approved": return "green";
      case "Rejected": return "red";
      default: return "gray";
    }
  };

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Die Drawing | Parthoffset
        </title>
      </Helmet>

      <FormLayout>
        <FormControl mb={4}>
          <RadioGroup
            onChange={(val) => {
              setErrors({});
              setDieDrawing((prev) => ({
                ...prev,
                mode: val,
                reference: "",
                plateRequirements: initialDieDrawing?.plateRequirements || "",
                plateFileUrl: initialDieDrawing?.plateFileUrl || "",
                emailRecipients: initialDieDrawing?.emailRecipients || { sendToManual: false, sendToVendor: false, manualEmail: "" },
                ...(val === "repeat" ? {
                  designer: "",
                  vendorName: "",
                  vendorLabel: "",
                  sendForApproval: false,
                  status: "1",
                  dieDrawingStatus: "pending",
                  correctionInformation: {
                    correctionRequire: "no",
                    information: [],
                    markAsFinalRevision: false,
                    receivedApprovalDate: "",
                    receivedDesinerName: "",
                  },
                } : {})
              }));
            }}
            value={dieDrawing.mode}
            isDisabled={isReadOnly}
          >
            <Stack direction="row" spacing={4}>
              <Radio value="new" isDisabled={isReadOnly || initialDieDrawing?.mode === 'repeat'}>New</Radio>
              <Radio value="repeat" isDisabled={isReadOnly}>Repeat</Radio>
            </Stack>
          </RadioGroup>
        </FormControl>

        {dieDrawing.mode === "repeat" && (
          <FormControl isInvalid={errors.reference} mb={4} maxW="255px">
            <CustomFormLabel>Reference Die Drawing ID</CustomFormLabel>
            <CustomInput
              placeholder="Enter Reference ID"
              isEmojiBlocked={false}
              value={dieDrawing.reference || ""}
              onChange={(e) => {
                const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                setDieDrawing((prev) => ({ ...prev, reference: val }));
              }}
              isReadOnly={isReadOnly}
              style={{ height: "1.5rem", fontSize: "0.75rem", width: "255px" }}
            />
            {errors.reference && (
              <FormErrorMessage>{errors.reference}</FormErrorMessage>
            )}
          </FormControl>
        )}

        <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%" mb={4}>
          <FormControl isInvalid={errors.jobCardNo}>
            <CustomFormLabel>Job Card No</CustomFormLabel>
            <CustomInput
              placeholder="Enter Job Card No"
              value={
                dieDrawing?.jobCardNo?.jobCardNo ||
                dieDrawing?.jobCardNo ||
                ""
              }
              isReadOnly={true}
              style={{
                height: "1.5rem",
                fontSize: "0.75rem",
                backgroundColor: "#E2E8F0",
                color: "black",
                cursor: "not-allowed",
              }}
            />
            {errors.jobCardNo && (
              <FormErrorMessage>{errors.jobCardNo}</FormErrorMessage>
            )}
          </FormControl>

          <FormControl>
            <CustomFormLabel>SOB ID</CustomFormLabel>
            <CustomInput
              placeholder="SOB ID"
              value={getSobIdDisplayForDieDrawing(typeof dieDrawing?.jobCardNo === "object" ? dieDrawing?.jobCardNo : null)}
              isReadOnly={true}
              style={{
                height: "1.5rem",
                fontSize: "0.75rem",
                backgroundColor: "#E2E8F0",
                color: "black",
                cursor: "not-allowed",
              }}
            />
          </FormControl>

          <FormControl>
            <CustomFormLabel>Total UPS</CustomFormLabel>
            <CustomInput
              placeholder="Total UPS"
              value={(() => {
                const jc = typeof dieDrawing?.jobCardNo === "object" ? dieDrawing?.jobCardNo : null;
                return calculateTotalUps(jc) || "-";
              })()}
              isReadOnly={true}
              style={{
                height: "1.5rem",
                fontSize: "0.75rem",
                backgroundColor: "#E2E8F0",
                color: "black",
                cursor: "not-allowed",
              }}
            />
          </FormControl>


          <FormControl isRequired={dieDrawing.mode !== "repeat"} isInvalid={errors.vendorName}>
            <CustomFormLabel>Vendor Name</CustomFormLabel>
            <Menu
              isOpen={vendorMenuOpen}
              onOpen={() => !(isReadOnly || dieDrawing.mode === "repeat") && setVendorMenuOpen(true)}
              onClose={() => {
                setVendorMenuOpen(false);
                setVendorSearch("");
              }}
              isLazy
              matchWidth
            >
              <MenuButton
                ref={vendorMenuButtonRef}
                as={Button}
                isDisabled={isReadOnly || dieDrawing.mode === "repeat"}
                width="100%"
                bg="transparent"
                _hover={{ bg: "transparent" }}
                _active={{ bg: "transparent" }}
                _expanded={{ bg: "transparent" }}
                _disabled={{
                  opacity: 1,
                  color: "black",
                  bg: "gray.50",
                  cursor: "not-allowed",
                  borderColor: "#e2e8f0",
                }}
                rightIcon={<ChevronDownIcon color="gray.500" />}
                borderRadius="md"
                size="xs"
                border={errors.vendorName ? "1px solid red" : "1px solid #e2e8f0"}
                boxShadow={errors.vendorName ? "0px 0px 0px 1px #E53E3E" : ""}
                h="1.5rem"
                textAlign="left"
                justifyContent="flex-start"
                fontWeight="normal"
                fontSize="0.75rem"
                color={dieDrawing.vendorName ? "black" : "gray.400"}
                px={3}
              >
                <Text noOfLines={1} flex={1} textAlign="left">
                  {vendors.find((o) => o._id === (typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName))?.vendorName ||
                    dieDrawing.vendorLabel ||
                    "Select Vendor Name"}
                </Text>
              </MenuButton>
              <Portal>
                <MenuList
                  p={2}
                  zIndex={1600}
                  maxH="300px"
                  overflowY="auto"
                  minW="260px"
                  sx={{
                    "&::-webkit-scrollbar": { width: "4px" },
                    "&::-webkit-scrollbar-thumb": {
                      background: "#CBD5E0",
                      borderRadius: "10px",
                    },
                  }}
                >
                  <Input
                    ref={searchInputRef}
                    placeholder="Search vendor..."
                    size="xs"
                    mb={2}
                    borderRadius="md"
                    value={vendorSearch}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setVendorSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Tab") {
                        vendorMenuButtonRef.current?.focus();
                        setVendorMenuOpen(false);
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (filteredVendors.length > 0) {
                          itemRefs.current[0]?.focus();
                        }
                      } else if (e.key === "Enter") {
                        if (filteredVendors.length > 0) {
                          const selected = filteredVendors[0];
                          setDieDrawing((prev) => ({
                            ...prev,
                            vendorName: selected._id,
                            vendorLabel: selected.vendorName,
                            vendorEmail: selected.vendorEmail || selected.email || ""
                          }));
                          setVendorMenuOpen(false);
                          setVendorSearch("");
                        }
                      }
                    }}
                  />
                  <MenuItem
                    fontSize="xs"
                    color="blue.500"
                    fontWeight="medium"
                    _hover={{ bg: "#275B9B", color: "white" }}
                    _focus={{ bg: "#275B9B", color: "white" }}
                    onClick={() => {
                      setVendorMenuOpen(false);
                      vendorModal.onOpen();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setVendorMenuOpen(false);
                        vendorModal.onOpen();
                      }
                    }}
                  >
                    ➕ Add New Vendor
                  </MenuItem>
                  {filteredVendors.length === 0 && vendorSearch && (
                    <Box p={2}>
                      <Text fontSize="xs" color="gray.500">No vendors found</Text>
                    </Box>
                  )}
                  {filteredVendors.map((v, index) => (
                    <MenuItem
                      key={v._id}
                      ref={(el) => (itemRefs.current[index] = el)}
                      fontSize="xs"
                      borderRadius="sm"
                      bg={v._id === dieDrawing.vendorName ? "blue.50" : undefined}
                      fontWeight={v._id === dieDrawing.vendorName ? "semibold" : "normal"}
                      color={v._id === dieDrawing.vendorName ? "blue.700" : "inherit"}
                      _hover={{ bg: "#275B9B", color: "white" }}
                      _focus={{ bg: "#275B9B", color: "white" }}
                      onClick={() => {
                        setDieDrawing((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                        clearError("vendorName");
                        setVendorMenuOpen(false);
                        setVendorSearch("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDieDrawing((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                          clearError("vendorName");
                          setVendorMenuOpen(false);
                          setVendorSearch("");
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          if (index < filteredVendors.length - 1) {
                            itemRefs.current[index + 1]?.focus();
                          }
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          if (index === 0) {
                            searchInputRef.current?.focus();
                          } else {
                            itemRefs.current[index - 1]?.focus();
                          }
                        }
                      }}
                    >
                      <Box>
                        <Text>{v.vendorName}</Text>
                        {(v.vendorEmail || v.email) && (
                          <Text fontSize="10px" opacity={0.8} mt="-2px">
                            {v.vendorEmail || v.email}
                          </Text>
                        )}
                      </Box>
                    </MenuItem>
                  ))}
                </MenuList>
              </Portal>
            </Menu>
            {errors.vendorName && (
              <FormErrorMessage>{errors.vendorName}</FormErrorMessage>
            )}
          </FormControl>

          <FormControl isRequired={dieDrawing.mode !== "repeat"} isInvalid={errors.designer}>
            <CustomFormLabel>Designer</CustomFormLabel>
            <CustomSelect isLoading={dropdownsLoading}
              placeholder="Select Designer"
              value={dieDrawing.designer || ""}
              onChange={(e) => {
                setDieDrawing((prev) => ({ ...prev, designer: e.target.value }));
                if (e.target.value) clearError("designer");
              }}
              isReadOnly={isReadOnly || dieDrawing.mode === "repeat"}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              {users.map((user) => (
                <option key={user._id} value={user._id}>
                  {user.name}
                </option>
              ))}
            </CustomSelect>
            {errors.designer && (
              <FormErrorMessage>{errors.designer}</FormErrorMessage>
            )}
          </FormControl>

          <FormControl>
            <CustomFormLabel>Date</CustomFormLabel>
            <CustomDateTimePicker
              value={dieDrawing.date}
              onChange={(val) => {
                setDieDrawing((prev) => ({ ...prev, date: val }));
              }}
              maxDate="now"
              isDisabled={isReadOnly}
              isReadOnly={isReadOnly}
              placeholder="DD/MM/YYYY HH:MM"
            />
          </FormControl>

          <StatusSelect
            formData={dieDrawing}
            setFormData={setDieDrawing}
            errors={errors}
            isReadOnly={isReadOnly}
          />

          {id && (
            <FormControl>
              <CustomFormLabel>Die Drawing Status</CustomFormLabel>
              <CustomSelect
                value={dieDrawing.dieDrawingStatus || ""}
                onChange={(e) =>
                  setDieDrawing((prev) => ({
                    ...prev,
                    dieDrawingStatus: e.target.value,
                  }))
                }
                isReadOnly={isReadOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value="pending">Pending</option>
                <option value="complete">Complete</option>
              </CustomSelect>
            </FormControl>
          )}

          {/* === NEW: Send Plate dropdown === */}
          {id && dieDrawing.mode !== "repeat" && (
            <FormControl w="max-content">
              <CustomFormLabel fontSize="sm" fontWeight="bold" whiteSpace="nowrap">
                Send Die Drawing to Vendor
              </CustomFormLabel>
              <CustomSelect
                value={dieDrawing.sendPlate || "No"}
                onChange={(e) =>
                  setDieDrawing((prev) => ({
                    ...prev,
                    sendPlate: e.target.value,
                    emailRecipients: {
                      ...prev.emailRecipients,
                      sendToVendor: e.target.value === "Yes",
                    }
                  }))
                }
                isReadOnly={isReadOnly || dieDrawing.plateStatus !== "Not Sent"}
                style={{ height: "1.5rem", fontSize: "0.8rem", fontWeight: "bold" }}
              >
                <option value="No">No</option>
                <option value="Yes">Yes</option>
              </CustomSelect>
            </FormControl>
          )}
          {id && (
            <CreatedInfoFields
              createdAt={dieDrawing.createdAt}
              createdBy={dieDrawing.createdBy}
              colSpan={2}
            />
          )}
        </SimpleGrid>

        {/* ================================================================
            NEW SECTION: Send Plate to Vendor
            Only shown once the record is saved (id exists) and sendPlate = Yes
        ================================================================= */}
        {id && dieDrawing.sendPlate === "Yes" && dieDrawing.mode !== "repeat" && (
          <>
            <Divider mt={4} mb={0} />
            <Flex justify="space-between" align="center" mt={2} mb={2}>
              <Text fontSize="md" fontWeight="bold" color={"#4C585B"}>
                Send Die Drawing to Vendor
              </Text>
              {dieDrawing.plateStatus !== "Not Sent" && (
                <Badge colorScheme={getPlateStatusColor(dieDrawing.plateStatus)} fontSize="0.7rem" px={2} py={1}>
                  {dieDrawing.plateStatus}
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
                        <CustomFormLabel>
                          Requirements {!isReadOnly && ["Vendor Response Received", "Need Corrections", "Rejected"].includes(dieDrawing.plateStatus) && <Text as="span" color="red.500">*</Text>}
                        </CustomFormLabel>
                        <AutoResizeTextarea
                          placeholder="Enter requirements/instructions for the vendor..."
                          value={dieDrawing.plateRequirements}
                          onChange={(e) => {
                            setDieDrawing((prev) => ({ ...prev, plateRequirements: e.target.value }));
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
                          Google Drive Link (.cdr / .pdf){" "}
                          {!["Approved", "Rejected", "Vendor Response Received", "Need Corrections"].includes(dieDrawing.plateStatus) && (
                            <Text as="span" color="red.500">*</Text>
                          )}
                        </CustomFormLabel>
                        <CustomInput
                          type="url"
                          placeholder="Paste Google Drive link here (.cdr or .pdf)"
                          value={dieDrawing.plateFileUrl || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDieDrawing((prev) => ({ ...prev, plateFileUrl: val }));
                            if (val.trim() && /https?:\/\/(?:www\.)?drive\.google\.com\//i.test(val.trim())) {
                              clearSendPlateError("plateFileUrl");
                            }
                          }}
                          isReadOnly={isReadOnly}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {sendPlateErrors.plateFileUrl && (
                          <FormErrorMessage>{sendPlateErrors.plateFileUrl}</FormErrorMessage>
                        )}
                      </FormControl>
                    </VStack>
                  </GridItem>

                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <FormControl isInvalid={sendPlateErrors.emailRecipients} mb={(dieDrawing.emailRecipients?.sendToVendor || dieDrawing.emailRecipients?.sendToManual) ? 2 : 0}>
                      <CustomFormLabel>
                        Email Recipients <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>

                      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={dieDrawing.emailRecipients?.sendToVendor}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setDieDrawing((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Vendor Email
                          </Checkbox>
                          {dieDrawing.emailRecipients?.sendToVendor && (
                            (() => {
                              const vendorId = typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName;
                              const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                              const defaultEmail =
                                (typeof dieDrawing.vendorName === 'object' ? (dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail) : null) ||
                                selectedVendorFromList?.email ||
                                selectedVendorFromList?.concernPersonEmail || "";
                              const currentEmail = dieDrawing.vendorEmail !== undefined ? dieDrawing.vendorEmail : defaultEmail;
                              const hasVendor = !!vendorId && vendorId !== "";

                              return (
                                <Box>
                                  {!hasVendor ? (
                                    <Text fontSize="xs" color="red.500">
                                      Please select a Vendor Name from the top dropdown first.
                                    </Text>
                                  ) : (
                                    <FormControl>
                                      <CustomInput
                                        value={currentEmail}
                                        isReadOnly={true}
                                        style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#F7FAFC", color: "#2F855A", fontWeight: "bold" }}
                                      />
                                    </FormControl>
                                  )}
                                </Box>
                              );
                            })()
                          )}
                        </VStack>

                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={dieDrawing.emailRecipients?.sendToManual}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setDieDrawing((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToManual: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Any Other(CC)
                          </Checkbox>
                          {dieDrawing.emailRecipients?.sendToManual && (
                            <FormControl isInvalid={!!sendPlateErrors.manualEmail}>
                              <CustomInput
                                type="email"
                                placeholder="Enter email address"
                                value={dieDrawing.emailRecipients?.manualEmail || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDieDrawing((prev) => ({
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
                                  const manualEmailVal = (dieDrawing.emailRecipients?.manualEmail || "").trim();
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (manualEmailVal && !emailRegexStrict.test(manualEmailVal)) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Invalid email address." }));
                                  } else if (!manualEmailVal) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Email address is required when Any Other(CC) is selected." }));
                                  } else {
                                    const vendorId = typeof dieDrawing.vendorName === 'object' ? dieDrawing.vendorName?._id : dieDrawing.vendorName;
                                    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                                    const defaultEmail =
                                      (typeof dieDrawing.vendorName === 'object' ? (dieDrawing.vendorName?.email || dieDrawing.vendorName?.concernPersonEmail) : null) ||
                                      selectedVendorFromList?.email ||
                                      selectedVendorFromList?.concernPersonEmail || "";
                                    const currentVendorEmail = (dieDrawing.vendorEmail !== undefined ? dieDrawing.vendorEmail : defaultEmail || "").trim().toLowerCase();
                                    if (dieDrawing.emailRecipients?.sendToVendor && currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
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

                {/* Bottom Action Bar */}
                {(() => {
                  const lastSendLog = [...(dieDrawing.plateLogs || [])]
                    .reverse()
                    .find(log => (log.action && log.action.includes("Sent to Vendor")) || log.action === "Email Delivery Failure");
                  const isFailed = lastSendLog && lastSendLog.action === "Email Delivery Failure";
                  const canTakeDesignerAction = !isReadOnly && ["Vendor Response Received", "Need Corrections", "Rejected"].includes(dieDrawing.plateStatus);

                  if (isReadOnly) return null;

                  return (
                    <Box pt={3} borderTop="1px solid" borderColor="gray.200">
                      <Flex justify="flex-start" align="center" wrap="wrap" gap={3}>
                        {canTakeDesignerAction ? (
                          <>
                            <Button
                              size="sm"
                              colorScheme="green"
                              isLoading={designerActionLoadingType === "Approved"}
                              onClick={() => handleDesignerAction("Approved")}
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              colorScheme="yellow"
                              isLoading={designerActionLoadingType === "Need Corrections"}
                              onClick={() => handleDesignerAction("Need Corrections")}
                            >
                              Need Corrections
                            </Button>
                            <Button
                              size="sm"
                              colorScheme="red"
                              isLoading={designerActionLoadingType === "Rejected"}
                              onClick={() => handleDesignerAction("Rejected")}
                            >
                              Reject
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              colorScheme="blue"
                              variant="outline"
                              isLoading={sendPlateLoading}
                              onClick={handleSendPlate}
                            >
                              Resend Email
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            colorScheme={isFailed ? "teal" : "blue"}
                            isLoading={sendPlateLoading}
                            onClick={handleSendPlate}
                          >
                            {isFailed
                              ? "Resend Email"
                              : lastSendLog
                              ? "Resend Email"
                              : "Send Die Drawing to Vendor"}
                          </Button>
                        )}
                      </Flex>
                    </Box>
                  );
                })()}
              </VStack>
            </SectionLayout>

          </>
        )}

        {/* Plate History & Tracking */}
        {(id || dieDrawing._id) && (displayPlateLogs.length > 0 || dieDrawing.vendorResponses?.length > 0) && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              History & Tracking
            </Text>

            {/* Vendor Responses Cards */}
            {(() => {
              const allVendorResponses = dieDrawing.vendorResponses || [];
              if (allVendorResponses.length === 0) return null;

              // Filter out immediate duplicate responses if identical comments, files and received within 1 minute
              const uniqueVendorResponses = allVendorResponses.filter((vr, idx, arr) => {
                if (idx === 0) return true;
                const prev = arr[idx - 1];
                const sameComment = (vr.comments || '').trim() === (prev.comments || '').trim();
                const sameFile = (vr.fileUrl || '').trim() === (prev.fileUrl || '').trim();
                const sameTime = Math.abs(new Date(vr.receivedAt) - new Date(prev.receivedAt)) < 60000;
                return !(sameComment && sameFile && sameTime);
              });

              if (uniqueVendorResponses.length === 0) return null;

              return (
                <Box mb={4}>
                  <Text fontSize="sm" fontWeight="bold" mb={2} color="#4C585B">Vendor Responses</Text>
                  <Stack spacing={2}>
                    {uniqueVendorResponses.map((vr) => {
                      const realIndex = allVendorResponses.indexOf(vr);
                      const effectiveIdx = realIndex !== -1 ? realIndex : 0;
                      const downloadLink = getDirectDownloadLink(vr.fileUrl, dieDrawing._id, "DieDrawing", effectiveIdx);
                      const cleanName = getCleanFileName(vr.fileUrl);

                      return (
                        <Box key={realIndex !== -1 ? realIndex : (vr._id || Math.random())} p={2} borderWidth="1px" borderRadius="md" bg="gray.50" shadow="sm">
                          <Flex justify="space-between" align="center" mb={1}>
                            <Flex align="center" gap={2}>
                              <Badge colorScheme="teal" px={2} py={0.5} borderRadius="md" fontSize="2xs">Vendor Replied</Badge>
                              {vr.fileUrl && downloadLink ? (
                                <a href={downloadLink} target="_blank" rel="noreferrer" download={cleanName || undefined}>
                                  <Button size="xs" colorScheme="blue" variant="link" rightIcon={<DownloadIcon />}>
                                    View Attached Link
                                  </Button>
                                </a>
                              ) : vr.fileUrl ? (
                                <Text fontSize="2xs" color="gray.600" fontStyle="italic">
                                  ({vr.fileUrl})
                                </Text>
                              ) : null}
                            </Flex>
                            <Text fontSize="xs" color="gray.600" fontWeight="bold">
                              {formatDisplayDateTime(vr.receivedAt)}
                            </Text>
                          </Flex>
                          <Text fontSize="xs" color="gray.800" style={{ wordBreak: "break-word", overflowWrap: "break-word" }}>
                            {cleanDisplayComment(vr.comments) || "No comments provided."}
                          </Text>
                        </Box>
                      );
                    })}
                  </Stack>
                </Box>
              );
            })()}

            {/* Unified Audit Trail Table */}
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
                    return Math.abs(logTime - lTime) < 3000; // 3 seconds (protect against accidental double-clicks only)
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
                        if (log.action === "Approved") badgeColor = "green";
                        else if (log.action === "Rejected") badgeColor = "red";
                        else if (log.action === "Need Corrections") badgeColor = "orange";
                        else if (log.action === "Sent to Vendor") badgeColor = "blue";
                        else if (log.action.includes("Viewed") || log.action.includes("Downloaded")) badgeColor = "purple";
                        else if (log.action.includes("Edit") || log.action.includes("Re-opened")) badgeColor = "orange";
                        else if (log.action.includes("Failure") || log.action.includes("Failed")) badgeColor = "gray";

                        return (
                          <Tr key={i}>
                            <Td fontSize="xs" whiteSpace="nowrap" color="gray.600">
                              {formatDisplayDateTime(log.timestamp)}
                            </Td>
                            <Td>
                              <Badge colorScheme={badgeColor} fontSize="2xs" px={2} py={0.5} borderRadius="full">
                                {log.action}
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
                                  {cleanDisplayComment(log.comments)}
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

        {dieDrawing.sendForApproval && (
          <>
            <Divider mt={4} mb={0} />
            <Text fontSize="md" fontWeight="bold" mt={2} mb={2} color={"#4C585B"}>
              Approval / Correction Details
            </Text>

            <SectionLayout>
              <FormControl isRequired isInvalid={errors.correctionRequired} w="100%">
                <CustomFormLabel>Correction Required?</CustomFormLabel>
                <RadioGroup
                  onChange={(val) => {
                    const shouldAddInitialEntry = val === "yes";
                    setDieDrawing((prev) => ({
                      ...prev,
                      correctionInformation: {
                        ...prev.correctionInformation,
                        correctionRequire: val,
                        information: shouldAddInitialEntry
                          ? [{ date: "", designerName: "", revisionNo: "", reason: "", otherReason: "" }]
                          : val === "no"
                            ? []
                            : prev.correctionInformation.information,
                        markAsFinalRevision: false,
                        receivedApprovalDate: "",
                        receivedDesinerName: "",
                      },
                    }));
                  }}
                  value={dieDrawing.correctionInformation.correctionRequire}
                  isDisabled={isReadOnly}
                >
                  <Stack direction="row" spacing={4} color={"#4C585B"}>
                    <Radio value="yes" isDisabled={isReadOnly} size="sm">Yes</Radio>
                    <Radio value="no" isDisabled={isReadOnly} size="sm">No</Radio>
                  </Stack>
                </RadioGroup>
                {errors.correctionRequired && (
                  <FormErrorMessage>{errors.correctionRequired}</FormErrorMessage>
                )}
              </FormControl>
            </SectionLayout>

            {dieDrawing.correctionInformation.correctionRequire === "yes" && (
              <SectionLayout>
                <Stack direction="column" spacing={4} mt={4} w="100%">
                  {(dieDrawing.correctionInformation.information || []).map((info, index) => (
                    <Stack
                      key={index}
                      direction={{ base: "column", md: "row" }}
                      spacing={4}
                      w="100%"
                      alignItems="flex-start"
                    >
                      <FormControl
                        isRequired
                        isInvalid={errors?.correctionInformation_information?.[index]?.date}
                        w={{ base: "100%", md: "20%" }}
                      >
                        <CustomFormLabel>Date & Time</CustomFormLabel>
                        <CustomDateTimePicker
                          value={info.date}
                          onChange={(val) => {
                            updateCorrectionRow(index, "date", val);
                            setErrors((prev) => {
                              if (!prev.correctionInformation_information) return prev;
                              const infoErrors = [...prev.correctionInformation_information];
                              if (infoErrors[index]) {
                                infoErrors[index] = { ...infoErrors[index], date: undefined };
                              }
                              return { ...prev, correctionInformation_information: infoErrors };
                            });
                          }}
                          minDate={index === 0 ? undefined : dieDrawing.correctionInformation.information[index - 1]?.date}
                          onInvalid={(iso) => {
                            const minLimit = index === 0
                              ? undefined
                              : dieDrawing.correctionInformation.information[index - 1]?.date;
                            const isBeforeMin = minLimit && new Date(iso) < new Date(minLimit);
                            setErrors((prev) => {
                              const infoErrors = [...(prev.correctionInformation_information || [])];
                              let errorMsg = "";
                              if (isBeforeMin) {
                                errorMsg = index === 0
                                  ? ""
                                  : "Correction date cannot be earlier than previous correction date.";
                              }
                              infoErrors[index] = { ...infoErrors[index], date: errorMsg || undefined };
                              return { ...prev, correctionInformation_information: infoErrors };
                            });
                          }}
                          onBlur={() => validate()}
                          isDisabled={isReadOnly}
                          isReadOnly={isReadOnly}
                          placeholder="DD/MM/YYYY HH:MM"
                        />
                        <FormErrorMessage>
                          {errors?.correctionInformation_information?.[index]?.date}
                        </FormErrorMessage>
                      </FormControl>

                      <FormControl
                        isRequired
                        isInvalid={errors?.correctionInformation_information?.[index]?.designerName}
                        w={{ base: "100%", md: "20%" }}
                      >
                        <CustomFormLabel>Designer Name</CustomFormLabel>
                        <CustomSelect isLoading={dropdownsLoading}
                          placeholder="Select Designer"
                          value={info.designerName || ""}
                          isReadOnly={isReadOnly}
                          onChange={(e) => updateCorrectionRow(index, "designerName", e.target.value)}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        >
                          {users.map((u) => (
                            <option key={u._id} value={u._id}>
                              {u.name}
                            </option>
                          ))}
                        </CustomSelect>
                        <FormErrorMessage>
                          {errors?.correctionInformation_information?.[index]?.designerName}
                        </FormErrorMessage>
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "15%" }}>
                        <CustomFormLabel>Revision No.</CustomFormLabel>
                        <CustomInput
                          placeholder="Revision No."
                          value={info.revisionNo || ""}
                          type="number"
                          onChange={(e) => {
                            const val = e.target.value.replace(/[^0-9]/g, "");
                            if (val.length <= 10) {
                              updateCorrectionRow(index, "revisionNo", val);
                            }
                          }}
                          isReadOnly={isReadOnly}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>

                      <FormControl
                        isRequired
                        isInvalid={errors?.correctionInformation_information?.[index]?.reason}
                        w={{ base: "100%", md: "40%" }}
                      >
                        <CustomFormLabel>Reason</CustomFormLabel>
                        <CustomMultiSelect isLoading={dropdownsLoading}
                          placeholder="Select Reason"
                          options={REASON_OPTIONS}
                          value={info.reason ? info.reason.split(", ").filter(Boolean) : []}
                          isReadOnly={isReadOnly}
                          onChange={(selected) => {
                            const nextString = selected.join(", ");
                            const updates = { reason: nextString };
                            if (!selected.includes("Other")) {
                              updates.otherReason = "";
                            }
                            updateCorrectionRow(index, updates);
                          }}
                        />
                        <Box>
                          {info.reason && info.reason.split(", ").includes("Other") ? (
                            <Box mt={2}>
                              <CustomInput
                                as="textarea"
                                placeholder="Type the reason..."
                                maxLength={100}
                                value={info.otherReason || ""}
                                style={{ height: "3rem", fontSize: "0.75rem" }}
                                onChange={(e) => updateCorrectionRow(index, "otherReason", e.target.value)}
                                isReadOnly={isReadOnly}
                              />
                              <Flex justify="space-between" mt="-2px">
                                {errors?.correctionInformation_information?.[index]?.reason && (
                                  <Text color="#E53E3E" fontSize="14px">
                                    {errors.correctionInformation_information[index].reason}
                                  </Text>
                                )}
                                <Text fontSize="2xs" color="gray.500" ml="auto">
                                  {info.otherReason?.length || 0}/100
                                </Text>
                              </Flex>
                            </Box>
                          ) : (
                            errors?.correctionInformation_information?.[index]?.reason && (
                              <Text color="#E53E3E" fontSize="14px" mt="-2px">
                                {errors.correctionInformation_information[index].reason}
                              </Text>
                            )
                          )}
                        </Box>
                      </FormControl>

                      {dieDrawing.correctionInformation?.markAsFinalRevision !== true &&
                        !isReadOnly &&
                        (
                          <Flex direction="row" alignItems="center" gap={2} pt={{ base: 0, md: 0 }}>
                            {index === dieDrawing.correctionInformation.information.length - 1 && (
                              <Button
                                size="sm"
                                onClick={() => addCorrectionRow()}
                                background={"#1BC5BD"}
                                color={"white"}
                              >
                                +
                              </Button>
                            )}
                            {dieDrawing.correctionInformation.information.length > 1 && (
                              <Button
                                size="sm"
                                onClick={() => removeCorrectionRow(index)}
                                background={"#7E8299"}
                                color={"white"}
                              >
                                −
                              </Button>
                            )}
                          </Flex>
                        )}
                    </Stack>
                  ))}
                </Stack>
              </SectionLayout>
            )}

            <SectionLayout>
              <FormControl w="100%">
                <Checkbox
                  color={"#4C585B"}
                  mt={4}
                  mb={4}
                  size="sm"
                  isChecked={dieDrawing.correctionInformation.markAsFinalRevision}
                  isDisabled={isReadOnly}
                  onChange={(e) => {
                    const newChecked = e.target.checked;
                    setDieDrawing((prev) => ({
                      ...prev,
                      correctionInformation: {
                        ...prev.correctionInformation,
                        markAsFinalRevision: newChecked,
                        ...(newChecked ? {} : { receivedApprovalDate: "", receivedDesinerName: "" }),
                      },
                    }));
                  }}
                >
                  Mark as Final Revision
                </Checkbox>
              </FormControl>
            </SectionLayout>

            {dieDrawing.correctionInformation.markAsFinalRevision && (
              <SectionLayout>
                <Stack direction={{ base: "column", md: "row" }} spacing={4} mt={4} w="100%">
                  <FormControl
                    isRequired
                    isInvalid={errors.correctionInformation_receivedApprovalDate}
                    w={{ base: "100%", md: "30%" }}
                  >
                    <CustomFormLabel>Received Approval Date & Time</CustomFormLabel>
                    <CustomDateTimePicker
                      value={dieDrawing.correctionInformation.receivedApprovalDate}
                      onChange={(val) => {
                        setDieDrawing((prev) => ({
                          ...prev,
                          correctionInformation: {
                            ...prev.correctionInformation,
                            receivedApprovalDate: val,
                          },
                        }));
                        setErrors((prev) => ({ ...prev, correctionInformation_receivedApprovalDate: undefined }));
                      }}
                      minDate={
                        dieDrawing.correctionInformation.correctionRequire === "yes" &&
                          dieDrawing.correctionInformation.information?.length > 0
                          ? dieDrawing.correctionInformation.information[
                            dieDrawing.correctionInformation.information.length - 1
                          ]?.date
                          : undefined
                      }
                      onInvalid={(iso) => {
                        const lastValidDate =
                          dieDrawing.correctionInformation.correctionRequire === "yes" &&
                            dieDrawing.correctionInformation.information?.length > 0
                            ? dieDrawing.correctionInformation.information[
                              dieDrawing.correctionInformation.information.length - 1
                            ]?.date
                            : undefined;
                        const isBeforeMin = lastValidDate && new Date(iso) < new Date(lastValidDate);
                        setErrors((prev) => {
                          let errorMsg = "";
                          if (isBeforeMin) {
                            errorMsg = `Received Date cannot be earlier than the correction date.`;
                          }
                          return { ...prev, correctionInformation_receivedApprovalDate: errorMsg || undefined };
                        });
                      }}
                      onBlur={() => validate()}
                      isDisabled={isReadOnly}
                      isReadOnly={isReadOnly}
                      placeholder="DD/MM/YYYY HH:MM"
                    />
                    <FormErrorMessage>
                      {errors.correctionInformation_receivedApprovalDate}
                    </FormErrorMessage>
                  </FormControl>

                  <FormControl
                    isRequired
                    isInvalid={errors.correctionInformation_receivedDesinerName}
                    w={{ base: "100%", md: "30%" }}
                  >
                    <CustomFormLabel>Received By</CustomFormLabel>
                    <CustomSelect isLoading={dropdownsLoading}
                      placeholder="Select Designer"
                      value={dieDrawing.correctionInformation.receivedDesinerName || ""}
                      onChange={(e) =>
                        setDieDrawing((prev) => ({
                          ...prev,
                          correctionInformation: {
                            ...prev.correctionInformation,
                            receivedDesinerName: e.target.value,
                          },
                        }))
                      }
                      isReadOnly={isReadOnly}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    >
                      {users.map((u) => (
                        <option key={u._id} value={u._id}>
                          {u.name}
                        </option>
                      ))}
                    </CustomSelect>
                    <FormErrorMessage>
                      {errors.correctionInformation_receivedDesinerName}
                    </FormErrorMessage>
                  </FormControl>
                </Stack>
              </SectionLayout>
            )}
          </>
        )}

        <StepReceived
          path="die-drawing"
          id={id}
          words="die"
          plateStatus={dieDrawing.plateStatus}
          vendor={dieDrawing.vendorName}
          isReadOnly={isReadOnly}
          onChange={(doc) => setDieDrawing((prev) => ({ ...prev, plateStatus: doc?.plateStatus, dieDrawingStatus: doc?.dieDrawingStatus }))}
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
                  else navigate("/admin/die-drawing");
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

      <CustomVendorModel
        isOpen={vendorModal.isOpen}
        onClose={vendorModal.onClose}
        onSuccess={handleNewVendorSuccess}
      />

      {/* Sleek Compact Notice Modal Popup */}
      <Modal
        isOpen={noticeModal.isOpen}
        onClose={() => setNoticeModal({ isOpen: false, action: null, message: "" })}
        isCentered
        size="sm"
      >
        <ModalOverlay backdropFilter="blur(3px)" bg="blackAlpha.400" />
        <ModalContent borderRadius="14px" overflow="hidden" boxShadow="0 20px 40px -15px rgba(0,0,0,0.2)" border="1px solid" borderColor="orange.200" maxW="380px" mx={4}>
          <ModalHeader bg="orange.50" px={4} py={3} borderBottom="1px solid" borderColor="orange.100" display="flex" alignItems="center" gap={2}>
            <Box bg="orange.500" p={1} borderRadius="full" display="inline-flex" alignItems="center" justifyContent="center">
              <WarningIcon boxSize="12px" color="white" />
            </Box>
            <Text fontSize="15px" fontWeight="600" color="orange.800" margin={0}>
              Notice
            </Text>
          </ModalHeader>
          <ModalCloseButton size="sm" top="10px" right="10px" color="gray.500" />
          <ModalBody px={4} py={3} fontSize="13px" color="gray.700" lineHeight="1.5">
            {noticeModal.message}
          </ModalBody>
          <ModalFooter px={4} pt={1} pb={3} gap={2} justifyContent="flex-end">
            <Button
              colorScheme="orange"
              bg="#F59E0B"
              _hover={{ bg: "#D97706" }}
              size="sm"
              h="30px"
              px={5}
              fontSize="12px"
              fontWeight="600"
              borderRadius="6px"
              onClick={async () => {
                const targetAction = noticeModal.action;
                setNoticeModal({ isOpen: false, action: null, message: "" });
                if (targetAction) {
                  await executeDesignerAction(targetAction);
                }
              }}
            >
              OK
            </Button>
            <Button
              variant="outline"
              size="sm"
              h="30px"
              px={4}
              fontSize="12px"
              borderRadius="6px"
              borderColor="gray.300"
              color="gray.600"
              _hover={{ bg: "gray.50" }}
              onClick={() => setNoticeModal({ isOpen: false, action: null, message: "" })}
            >
              Cancel
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
