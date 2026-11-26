import { artWorkService } from "../../../../api/services";
import { useMayEditCompleted } from "../../../../shared/roleRules";
import { isDesignerUser, useDesignerChoice } from "../../../../shared/roleRules";
import apiClient from "../../../../api/client";
import { useState, useRef, useMemo, Fragment, useEffect } from "react";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import useReasons from "../../../../hooks/useReasons";
import useOptionNames from "../../../../hooks/useOptionNames";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { Helmet } from "react-helmet";
import {
  Box,
  Button,
  Checkbox,
  Divider,
  Flex,
  FormControl,
  FormErrorMessage,
  Grid,
  GridItem,
  HStack,
  IconButton,
  Image,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Radio,
  RadioGroup,
  SimpleGrid,
  Stack,
  VStack,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  useDisclosure,
  Tooltip,
  Badge,
  Tag,
} from "@chakra-ui/react";
import { CloseIcon, DeleteIcon, InfoOutlineIcon, AddIcon, MinusIcon } from "@chakra-ui/icons";
import { FaUndo, FaExclamationTriangle, FaExternalLinkAlt, FaSync, FaFont, FaChevronLeft, FaChevronRight, FaSearch } from "react-icons/fa";
import { fileUpload } from "../../../../Admin/utils/fileUpload";
import { useStoredFile } from "../../../../hooks/useStoredFile";
import noImage from "../../../../assets/noimage.png";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import PrepressChecks from "./components/PrepressChecks";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomMultiSelect from "../../../../shared/components/forms/CustomMultiSelect";
import CustomDateTimePicker from "../../../../shared/components/forms/CustomDateTimePicker";
import _ from "../../../../utils/lodashLite";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useUser } from "../../../../Admin/context/UserContext";
import { formatDateTimeForDisplay } from "../../../../utils/dateHelpers";
import { PUBLIC_API_BASE_URL } from "../../../../config/constants";

import { loadPdfPagesAsImages } from "../../utils/pdfArtworkLoader";

const SHOW_CORRECTION_INFORMATION = false;

const resolveAnnotationUrl = (path) => {
  if (!path) return "";
  return /^https?:\/\//i.test(path) ? path : `${PUBLIC_API_BASE_URL}${path}`;
};

// The links the server accepts for a design (the same pattern as the backend's checkDesign): Drive files and folders, Docs, Sheets, Slides
const DRIVE_LINK = /^https?:\/\/((drive\.google\.com\/(file\/d\/|drive\/folders\/|drive\/u\/\d+\/folders\/|open))|(docs\.google\.com\/(document\/d\/|spreadsheets\/d\/|presentation\/d\/)))/i;
// A designer is a user whose role holds Art Work > Update (not a role named "Designer"): an empty list says how to fill it
const DESIGNER_EMPTY = "No designer yet: give a role the Art Work Update right, then assign it to a user.";
const DRIVE_LINK_MESSAGE = "Enter a Google Drive file or folder link (https://drive.google.com/...).";

export default function ArtWorkUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const labelStyle = {
    fontSize: "10.5px",
    fontWeight: "500",
    color: "#7E8299",
    mb: "2px",
    textTransform: "none",
    whiteSpace: "nowrap",
  };

  const inputStyle = (isReadOnly) => ({
    h: "32px",
    borderRadius: "6px",
    backgroundColor: isReadOnly ? "#E8F0F7" : "white",
    border: isReadOnly ? "1px solid #CBD5E1" : "1px solid #E2E8F0",
    fontSize: isReadOnly ? "11px" : "12.5px",
    color: "#181C32",
    fontWeight: "normal",
    px: isReadOnly ? "8px" : "12px",
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-start",
    width: "100%",
    _disabled: {
      backgroundColor: "#E8F0F7",
      borderColor: "#CBD5E1",
      color: "#181C32",
      opacity: 1,
      justifyContent: "flex-start",
      fontSize: isReadOnly ? "11px" : "12.5px",
      px: isReadOnly ? "8px" : "12px",
    },
    _readOnly: {
      backgroundColor: "#E8F0F7",
      borderColor: "#CBD5E1",
      color: "#181C32",
      cursor: "default",
      justifyContent: "flex-start",
      fontSize: isReadOnly ? "11px" : "12.5px",
      px: isReadOnly ? "8px" : "12px",
    }
  });

  console.log("ArtWorkUpdateForm loading... v2"); // Debug v2
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });
  const { user } = useUser();

  // Owner 2026-11-21: a completed document is changed by who holds completedOrder_edit (never a role's name)
  const isAdminOrSuperAdmin = useMayEditCompleted("order");

  // Image preview modal
  const { isOpen: isImageOpen, onOpen: onImageOpen, onClose: onImageClose } = useDisclosure();
  const { isOpen: isViewerModalOpen, onOpen: onViewerModalOpen, onClose: onViewerModalClose } = useDisclosure();
  const [selectedViewerEmails, setSelectedViewerEmails] = useState([]);
  const [selectedViewerVersion, setSelectedViewerVersion] = useState("");
  const photoUrl = import.meta.env.VITE_PHOTO_URL;



  // Fetch dropdowns using centralized hook
  const { data: dropdowns, loading: dropdownsLoading, error: dropdownsError } = useMultipleDropdowns({
    orderModes: { endpoint: "/order-mode", params: { status: "all", limit: 500 } },
    clients: { endpoint: "/client", params: { status: "all", limit: 10000 } },
    products: { endpoint: "/product", params: { status: "all", limit: 5000 } },
    rawPaperTypes: { endpoint: "/paper-type", params: { status: "all", limit: 1000 } },
    rawCategories: { endpoint: "/category", params: { status: "all", limit: 500 } },
    allUsers: { endpoint: "/user/dropdown", params: {} },
  });

  if (dropdownsError) {
    console.error("Dropdowns Fetch Error:", dropdownsError);
  }
  const {
    orderModes = [],
    clients = [],
    products = [],
    rawPaperTypes = [],
    rawCategories = [],
    allUsers = [],
  } = dropdowns;

  // Owner 2026-11-21: designers as the server marks them; a designer without designer_chooseAny chooses only themselves

  const chooseAnyDesigner = useDesignerChoice();

  // Filter users to only designers, and if a designer is logged in, only show themselves
  const users = useMemo(() => {
    const allDesigners = allUsers.filter(isDesignerUser);
    if (!isReadOnly && user && !chooseAnyDesigner && allUsers.some((u) => u.isDesigner && u._id === user._id)) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly, chooseAnyDesigner]);

  // Process paper types (dedupe and sort) - fully dynamic from API
  const paperTypes = useMemo(() => {
    const uniquePapers = [];
    const seenNames = new Set();

    rawPaperTypes.forEach((paper) => {
      const nameRaw = (paper.name || "").replace(/\s+/g, " ").trim();
      const nameLower = nameRaw.toLowerCase();

      if (!seenNames.has(nameLower)) {
        seenNames.add(nameLower);
        uniquePapers.push({ ...paper, name: nameRaw });
      }
    });
    return uniquePapers;
  }, [rawPaperTypes]);

  // Process categories (dedupe and sort) - fully dynamic from API
  const categories = useMemo(() => {
    const uniqueCategories = [];
    const seenNames = new Set();

    rawCategories.forEach((cat) => {
      const nameRaw = (cat.name || "").replace(/\s+/g, " ").trim();
      const nameLower = nameRaw.toLowerCase();

      if (!seenNames.has(nameLower)) {
        seenNames.add(nameLower);
        uniqueCategories.push({ ...cat, name: nameRaw });
      }
    });
    return uniqueCategories.sort((a, b) => (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase()));
  }, [rawCategories]);

  const [artWork, setArtWork] = useState({
    status: "1",
    clientLabel: "",
    productLabel: "",
    orderModeLabel: "",
    categoryLabel: "",
    paperTypeLabel: "",
    referenceId: "",
    boxStyle: "",
    nvz: [],
    otherNvz: "",
    artworkImage: "",
    artWorkNumber: "",
    clientArtWorkNumber: "",
    sendForApproval: {
      status: "",
      designerName: "",
      googleDriveLink: "",
      googleDriveLinks: [],
      artworkPages: [],
    },
    correctionInformation: {
      correctionRequire: "no",
      information: [],
      markAsFinalRevision: false,
      receivedApprovalDate: "",
      receivedDesinerName: "",
    },
    versions: [],
    reminders: [],
    // How many reminders a version may get (the server's, setting artwork.max_reminders)
    maxReminders: 0,
    reminderLogs: [],
    cancellationLogs: [],
  });
  const [initialArtWork, setInitialArtWork] = useState(null);
  const [artWorkNumberExists, setArtWorkNumberExists] = useState(false);
  const [checkingArtWorkNumber, setCheckingArtWorkNumber] = useState(false);
  const [sendingLink, setSendingLink] = useState(false);
  const [sendingReminderNum, setSendingReminderNum] = useState(null);
  const [selectedReminderNum, setSelectedReminderNum] = useState(1);

  // Auto-sync selectedReminderNum to active unsent reminder number for the current cycle
  useEffect(() => {
    const currentVersionNum = artWork.currentVersion || 1;
    const currentCycleReminders = (artWork.reminders || []).filter(
      (r) => r.versionNumber === currentVersionNum
    );
    const activeRemindersList = currentCycleReminders.length > 0
      ? currentCycleReminders
      : (artWork.reminders || []).filter((r) => !r.versionNumber);

    let activeNum = null;
    for (let n = 1; n <= (artWork.maxReminders || 0); n++) {
      const remEntry = activeRemindersList.find(r => r.reminderNumber === n);
      if (!remEntry || remEntry.status !== "Sent") {
        activeNum = n;
        break;
      }
    }
    setSelectedReminderNum(activeNum || 1);
  }, [artWork.reminders, artWork.currentVersion]);

  // Refs and effect to automatically focus newly added viewer email fields
  const viewerEmailRefs = useRef([]);
  const prevViewerEmailsLength = useRef(0);

  useEffect(() => {
    const currentEmails = artWork.sendForApproval?.viewerEmails || [];
    const prevLength = prevViewerEmailsLength.current;
    prevViewerEmailsLength.current = currentEmails.length;

    if (currentEmails.length > prevLength) {
      const newIndex = currentEmails.length - 1;
      setTimeout(() => {
        const inputEl = viewerEmailRefs.current[newIndex];
        if (inputEl) {
          inputEl.focus();
        }
      }, 50);
    }
  }, [artWork.sendForApproval?.viewerEmails?.length]);

  const normalizeId = (field) => (field && typeof field === "object" && field._id ? field._id : field);

  const maxIsoDate = (...values) => {
    let maxMs = null;
    values.forEach((v) => {
      if (!v) return;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) return;
      const ms = d.getTime();
      if (maxMs === null || ms > maxMs) maxMs = ms;
    });
    if (maxMs === null) return null;
    return new Date(maxMs).toISOString();
  };

  const minReceivedApprovalDate = useMemo(() => {
    const info = artWork?.correctionInformation?.information || [];
    const lastCorrection = info.length > 0 ? (info[info.length - 1]?.date || null) : null;

    return maxIsoDate(lastCorrection);
  }, [artWork?.correctionInformation?.information]);

  const effectiveIsReadOnly = isReadOnly || artWork?.artWorkStatus?.toLowerCase() === "complete";
  // A prepress check is saved on its own and moves the ArtWork's version (__v): the form keeps the new one, else its
  // next Update was refused as "Changed by someone else" (the change was the user's own tick)
  const keepVersion = async () => {
    try {
      const v = (await apiClient.get(`/art-work/${id}`))?.data?.__v;
      if (v !== undefined && v !== null) setArtWork((prev) => ({ ...prev, __v: v }));
    } catch {
      // Not read: the next save says what is wrong
    }
  };

  const canAccessDriveLinkAndSend = useMemo(() => {
    if (effectiveIsReadOnly) return false;
    if (artWork?.artWorkStatus === "approved") {
      return isAdminOrSuperAdmin;
    }
    return true;
  }, [artWork?.artWorkStatus, isAdminOrSuperAdmin, effectiveIsReadOnly]);

  // Why the ArtWork is corrected: Master › Reasons › ArtWork change (owner 2026-11-21: never typed here)
  const artworkReasons = useReasons("artwork_change");
  const REASON_OPTIONS = artworkReasons.options;
  const reasonNoteNeeded = (r) => !!artworkReasons.find(r)?.needsNote;

  const artworkSrc = useStoredFile(artWork.artworkImage);

  // The NVZ: "No" (none), the areas of Master › Process Options › NVZ area (owner 2026-11-21: never typed here; those the
  // ArtWork already has kept), "Other" (typed)
  const nvzAreas = useOptionNames("/nvz-area", (artWork?.nvz || []).filter((v) => v !== "No" && v !== "Other"));
  const NVZ_OPTIONS = ["No", ...nvzAreas, "Other"].map((v) => ({ value: v, label: v }));

  const isRepeatJob = useMemo(() => {
    // Owner 2026-11-21: a repeat is the order's own artwork kind (New / Repeat), never a word in its order mode's name
    const artWorkVal = String(artWork?.artWork || "").toLowerCase();
    if (artWorkVal === "repeat") return true;

    // Any existing record whose Artwork Number is unchanged from initial loaded record is allowed
    const initialNum = String(initialArtWork?.artWorkNumber || "").trim().toLowerCase();
    const currentNum = String(artWork?.artWorkNumber || "").trim().toLowerCase();
    if (initialNum !== "" && currentNum === initialNum) return true;

    return false;
  }, [artWork?.artWork, artWork?.orderMode, artWork?.orderModeLabel, artWork?.artWorkNumber, initialArtWork?.artWorkNumber]);

  // Check if artwork number already exists
  const checkArtWorkNumberUniqueness = async (artWorkNumber) => {
    if (!artWorkNumber || String(artWorkNumber).trim() === "") {
      setArtWorkNumberExists(false);
      setErrors((prev) => {
        const next = { ...prev };
        delete next.artWorkNumber;
        return next;
      });
      return;
    }
    if (isRepeatJob) {
      setArtWorkNumberExists(false);
      setErrors((prev) => {
        const next = { ...prev };
        if (next.artWorkNumber === "Artwork Number already exists." || next.artWorkNumber === "Please enter a unique Artwork Number.") {
          delete next.artWorkNumber;
        }
        return next;
      });
      return;
    }
    setCheckingArtWorkNumber(true);
    try {
      const exists = await artWorkService.checkArtWorkNumberExists(artWorkNumber, id, isRepeatJob);
      setArtWorkNumberExists(exists);
      if (exists) {
        setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
      } else {
        setErrors((prev) => {
          const next = { ...prev };
          if (next.artWorkNumber === "Artwork Number already exists." || next.artWorkNumber === "Please enter a unique Artwork Number.") {
            delete next.artWorkNumber;
          }
          return next;
        });
      }
    } catch (error) {
      console.error("Error checking artwork number:", error);
    } finally {
      setCheckingArtWorkNumber(false);
    }
  };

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

  const addLinkRow = () => {
    setArtWork((prev) => ({
      ...prev,
      sendForApproval: {
        ...prev.sendForApproval,
        googleDriveLinks: [...(prev.sendForApproval?.googleDriveLinks || []), ""]
      }
    }));
  };

  const updateLinkRow = (index, value) => {
    setArtWork((prev) => {
      const links = [...(prev.sendForApproval?.googleDriveLinks || [])];
      links[index] = value;
      return {
        ...prev,
        sendForApproval: { ...prev.sendForApproval, googleDriveLinks: links }
      };
    });
  };

  const removeLinkRow = (index) => {
    setArtWork((prev) => {
      const links = [...(prev.sendForApproval?.googleDriveLinks || [])];
      links.splice(index, 1);
      return {
        ...prev,
        sendForApproval: { ...prev.sendForApproval, googleDriveLinks: links }
      };
    });
  };

  /**
   * Sync folder links from Google Drive
   */
  const syncFolderLinks = async () => {
    const link = artWork.sendForApproval?.googleDriveLink;
    if (!link || !link.includes('/folders/')) {
      showError("Invalid Link", "Please provide a valid Google Drive Folder link first.");
      return;
    }
    setSendingLink(true);
    try {
      const res = await artWorkService.syncGoogleDriveLinks(id, [link]);
      if (res.success || res.status) {
        showSuccess("Synced", "Folder files synced successfully. Refresh to see versions if needed.");
        // Refresh data
        window.location.reload();
      }
    } catch (err) {
      showError("Sync Failed", "Could not read the folder. Make sure it is set to 'Anyone with link'.");
    } finally {
      setSendingLink(false);
    }
  };

  /**
   * Handle sending a Reminder (1 to the factory's most, setting artwork.max_reminders)
   */
  const handleSendReminder = async (reminderNumber) => {
    if (!id) return;

    const designerName = artWork.sendForApproval?.designerName;
    const email = artWork.sendForApproval?.email;
    const artWorkNumber = artWork.artWorkNumber;

    let hasError = false;
    let newErrors = { ...errors };
    delete newErrors.sendForApproval_email;
    Object.keys(newErrors).forEach((key) => {
      if (key.startsWith("sendForApproval_viewerEmail_")) {
        delete newErrors[key];
      }
    });

    if (!artWorkNumber || String(artWorkNumber).trim() === "") {
      newErrors.artWorkNumber = "Artwork Number is required.";
      hasError = true;
    }

    if (!designerName || !users.some(u => u._id === designerName)) {
      newErrors.sendForApproval_designerName = "Designer Name is required.";
      hasError = true;
    }

    const viewerEmails = artWork.sendForApproval?.viewerEmails || [];
    const emailErrors = validateArtworkEmails(email, viewerEmails);
    if (Object.keys(emailErrors).length > 0) {
      Object.assign(newErrors, emailErrors);
      hasError = true;
    }

    if (hasError) {
      setErrors(newErrors);
      return;
    }

    setSendingReminderNum(reminderNumber);
    try {
      const res = await artWorkService.sendReminder(id, {
        reminderNumber,
        email: artWork.sendForApproval?.email,
        viewerEmails: (artWork.sendForApproval?.viewerEmails || []).filter(Boolean),
        designerName: artWork.sendForApproval?.designerName,
      });
      const resPayload = res?.data?.data || res?.data || res;
      if (res.status || res.success || resPayload?.reminders) {
        showSuccess(res.message || `Reminder #${reminderNumber} made`);
        // Refresh artwork data
        const resById = await apiClient.get(`/art-work/${id}?populate=client product orderMode category paperType salesOrderBookingId createdBy sendForApproval.designerName versions.designerName reminders.sentBy reminders.designerName reminders.actualDesignerName reminderLogs.sentBy reminderLogs.designerName reminderLogs.actualDesignerName correctionInformation.information.designerName correctionInformation.receivedDesinerName cancellationLogs.cancelledBy`);
        const updatedData = resById?.data?.data || resById?.data || resPayload;
        if (updatedData) {
          setArtWork((prev) => ({
            ...prev,
            reminders: updatedData.reminders || prev.reminders,
            maxReminders: updatedData.maxReminders ?? prev.maxReminders,
            reminderLogs: updatedData.reminderLogs || prev.reminderLogs,
            versions: updatedData.versions || prev.versions,
            cancellationLogs: updatedData.cancellationLogs || prev.cancellationLogs,
            sendForApproval: {
              ...prev.sendForApproval,
              viewerEmails: updatedData.sendForApproval?.viewerEmails || prev.sendForApproval?.viewerEmails,
            },
          }));
        }
      } else {
        showError(res.message || `Failed to send Reminder #${reminderNumber}.`);
      }
    } catch (err) {
      console.error("Error sending reminder:", err);
      showError(err.message || `An error occurred while sending Reminder #${reminderNumber}.`);
    } finally {
      setSendingReminderNum(null);
    }
  };

  /**
   * Extract and process pages from a Google Drive PDF link
   */
  const [processingPdf, setProcessingPdf] = useState(false);
  const [zoomIdx, setZoomIdx] = useState(0);
  const zoomLevels = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];

  useEffect(() => {
    if (!isImageOpen) return;

    const handleKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') {
          e.preventDefault();
          setZoomIdx(prev => Math.min(zoomLevels.length - 1, prev + 1));
        } else if (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          setZoomIdx(prev => Math.max(0, prev - 1));
        } else if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault();
          setZoomIdx(0);
        }
      }
    };

    const handleWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (e.deltaY < 0) {
          setZoomIdx(prev => Math.min(zoomLevels.length - 1, prev + 1));
        } else {
          setZoomIdx(prev => Math.max(0, prev - 1));
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, { passive: false });
    document.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('wheel', handleWheel);
    };
  }, [isImageOpen]);
  const processPdfPages = async (overrideLink = null) => {
    const link = overrideLink || artWork.sendForApproval?.googleDriveLink;
    setErrors((prev) => {
      const next = { ...prev };
      delete next.sendForApproval_googleDriveLink;
      return next;
    });
    if (!link) {
      setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a Google Drive link first." }));
      return null;
    }
    if (link.includes('/folders/')) {
      return null;
    }

    setProcessingPdf(true);
    try {
      let fileId = null;
      const patterns = [/\/file\/d\/([a-zA-Z0-9_-]+)/i, /id=([a-zA-Z0-9_-]+)/i, /\/open\?id=([a-zA-Z0-9_-]+)/i, /\/d\/([a-zA-Z0-9_-]+)/i];
      for (let p of patterns) {
        const m = link.match(p);
        if (m && m[1]) {
          fileId = m[1];
          break;
        }
      }

      if (!fileId) {
        setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a valid Google Drive file or folder link before sending the artwork to the client." }));
        setProcessingPdf(false);
        return null;
      }

      // 1. Fetch and convert PDF/Image to dataURLs
      const rawPdfUrl = `${PUBLIC_API_BASE_URL.replace(/\/$/, '')}/api/public/art-work/raw/${fileId}?t=${Date.now()}`;
      const pageImages = await loadPdfPagesAsImages(rawPdfUrl);

      if (!pageImages || pageImages.length === 0) {
        setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a valid Google Drive file or folder link before sending the artwork to the client." }));
        setProcessingPdf(false);
        return null;
      }

      // 2. Convert dataURLs to File objects
      const filesToUpload = [];
      for (let i = 0; i < pageImages.length; i++) {
        const res = await fetch(pageImages[i]);
        const blob = await res.blob();
        const file = new File([blob], `page_${i + 1}.jpg`, { type: 'image/jpeg' });
        filesToUpload.push(file);
      }

      // 3. Upload files to server in batches of 10 to avoid payload limit
      const uploadedUrls = [];
      const batchSize = 10;
      for (let i = 0; i < filesToUpload.length; i += batchSize) {
        const batch = filesToUpload.slice(i, i + batchSize);
        const batchUrls = await fileUpload(batch, 'artwork-pages');
        if (!batchUrls || batchUrls.length === 0) {
          setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a valid Google Drive file or folder link before sending the artwork to the client." }));
          setProcessingPdf(false);
          return null;
        }
        uploadedUrls.push(...batchUrls);
      }

      // 4. Update state with uploaded paths
      const newPages = uploadedUrls.map((url, index) => ({
        pageNumber: index + 1,
        imageUrl: url
      }));

      setArtWork((prev) => ({
        ...prev,
        sendForApproval: { ...prev.sendForApproval, artworkPages: newPages }
      }));

      return newPages;

    } catch (err) {
      console.warn("PDF extraction failed:", err?.message || err);
      const errMsg = (err?.message || String(err)).toLowerCase();
      if (errMsg.includes("403") || errMsg.includes("forbidden") || errMsg.includes("restricted") || errMsg.includes("private") || errMsg.includes("access denied")) {
        setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "The shared link is restricted. Please use another link." }));
      } else {
        setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a valid Google Drive file or folder link before sending the artwork to the client." }));
      }
      return null;
    } finally {
      setProcessingPdf(false);
    }
  };

  /**
   * Input Value (Local) -> DB/API (UTC ISO)
   * Format: YYYY-MM-DDTHH:mm:ss.sssZ
   */
  const formatForServer = (localString) => {
    if (!localString) return null;
    const d = new Date(localString); // Native: parses as local
    if (isNaN(d.getTime())) return null;
    return d.toISOString(); // Native: converts to UTC
  };

  // Ensure nested fields are correctly normalized
  const ensureCorrectionInfo = (current) => {
    return {
      correctionRequire: current?.correctionRequire || "no",
      information: Array.isArray(current?.information)
        ? current.information.map((info) => ({
          ...info,
          designerName: normalizeId(info.designerName),
          date: info.date ? formatForInput(info.date) : "",
          revisionNo: info.revisionNo || "",
          reason: info.reason || "",
          otherReason: info.otherReason || "",
        }))
        : [],
      markAsFinalRevision: !!current?.markAsFinalRevision,
      receivedApprovalDate: current?.receivedApprovalDate ? formatForInput(current.receivedApprovalDate) : "",
      receivedDesinerName: normalizeId(current?.receivedDesinerName),
    };
  };

  const normalizeSendForApproval = (sendForApproval) => {
    if (!sendForApproval)
      return { status: "no", designerName: null, googleDriveLinks: [], viewerEmails: [] };

    const rawDate = sendForApproval.date || sendForApproval.dateAndTime || null;

    return {
      status: sendForApproval.status || "no",
      designerName: normalizeId(sendForApproval.designerName),
      email: sendForApproval.email || "",
      googleDriveLink: sendForApproval.googleDriveLink || "",
      googleDriveLinks: Array.isArray(sendForApproval.googleDriveLinks) ? sendForApproval.googleDriveLinks : (sendForApproval.googleDriveLink ? [sendForApproval.googleDriveLink] : []),
      artworkPages: Array.isArray(sendForApproval.artworkPages) ? sendForApproval.artworkPages : [],
      rawDate: rawDate,
      date: (sendForApproval.date || sendForApproval.dateAndTime) ? formatForInput(sendForApproval.date || sendForApproval.dateAndTime) : "",
      dateAndTime: (sendForApproval.dateAndTime || sendForApproval.date) ? formatForInput(sendForApproval.dateAndTime || sendForApproval.date) : "",
      viewerEmails: Array.isArray(sendForApproval.viewerEmails) ? sendForApproval.viewerEmails : [],
      isAttachmentRequired: !!sendForApproval.isAttachmentRequired,
    };
  };

  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

  const validateArtworkEmails = (clientEmail, viewerEmailsArr = []) => {
    const emailErrors = {};
    const trimmedClient = (clientEmail || "").trim().toLowerCase();

    if (clientEmail && clientEmail.trim() !== "") {
      if (!emailRegexStrict.test(clientEmail.trim())) {
        emailErrors.sendForApproval_email = "Invalid email address.";
      }
    }

    const seenEmails = new Map();
    if (trimmedClient && !emailErrors.sendForApproval_email) {
      seenEmails.set(trimmedClient, 'client');
    }

    if (Array.isArray(viewerEmailsArr)) {
      viewerEmailsArr.forEach((ve, idx) => {
        if (ve && ve.trim() !== "") {
          const trimmedVe = ve.trim().toLowerCase();
          if (!emailRegexStrict.test(ve.trim())) {
            emailErrors[`sendForApproval_viewerEmail_${idx}`] = "Invalid email address.";
          } else if (trimmedVe === trimmedClient) {
            emailErrors[`sendForApproval_viewerEmail_${idx}`] = "Duplicate email address.";
          } else if (seenEmails.has(trimmedVe)) {
            emailErrors[`sendForApproval_viewerEmail_${idx}`] = "Duplicate email address.";
          } else {
            seenEmails.set(trimmedVe, idx);
          }
        }
      });
    }

    return emailErrors;
  };

  const handleEmailBlur = () => {
    const clientEmail = artWork.sendForApproval?.email || "";
    const viewerEmails = artWork.sendForApproval?.viewerEmails || [];
    const emailErrors = validateArtworkEmails(clientEmail, viewerEmails);
    setErrors((prev) => {
      const next = { ...prev };
      delete next.sendForApproval_email;
      Object.keys(next).forEach((key) => {
        if (key.startsWith("sendForApproval_viewerEmail_")) {
          delete next[key];
        }
      });
      return { ...next, ...emailErrors };
    });
  };

  const handleViewerEmailChange = (index, value) => {
    const nextViewerEmails = [...(artWork.sendForApproval?.viewerEmails || [])];
    nextViewerEmails[index] = value;
    setArtWork({
      ...artWork,
      sendForApproval: {
        ...artWork.sendForApproval,
        viewerEmails: nextViewerEmails,
      },
    });

    const errorKey = `sendForApproval_viewerEmail_${index}`;
    if (errors[errorKey]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[errorKey];
        return next;
      });
    }
  };

  const handleAddViewerEmail = () => {
    const currentEmails = artWork.sendForApproval?.viewerEmails || [];
    if (currentEmails.length < 5) {
      setArtWork({
        ...artWork,
        sendForApproval: {
          ...artWork.sendForApproval,
          viewerEmails: [...currentEmails, ""],
        },
      });
    }
  };

  const handleRemoveViewerEmail = (index) => {
    const nextViewerEmails = (artWork.sendForApproval?.viewerEmails || []).filter((_, i) => i !== index);
    setArtWork({
      ...artWork,
      sendForApproval: {
        ...artWork.sendForApproval,
        viewerEmails: nextViewerEmails,
      },
    });
    setErrors((prev) => {
      const next = { ...prev };
      delete next[`sendForApproval_viewerEmail_${index}`];
      Object.keys(next).forEach((key) => {
        if (key.startsWith("sendForApproval_viewerEmail_")) {
          delete next[key];
        }
      });
      const remainingErrors = validateArtworkEmails(artWork.sendForApproval?.email, nextViewerEmails);
      return { ...next, ...remainingErrors };
    });
  };

  // Centralized data fetching using useFormData hook
  useFormData({
    id,
    fetchFn: async (docId) => {
      // Use apiClient with custom populate params
      return apiClient.get(`/art-work/${docId}?populate=client product orderMode category paperType salesOrderBookingId createdBy sendForApproval.designerName versions.designerName reminders.sentBy reminderLogs.sentBy correctionInformation.information.designerName correctionInformation.receivedDesinerName cancellationLogs.cancelledBy`);
    },
    setFormData: async (fetched) => {
      let sob = (fetched.salesOrderBookingId && typeof fetched.salesOrderBookingId === 'object') ? fetched.salesOrderBookingId : {};

      // DEFINITIVE FALLBACK: Fetch SOB separately so read-only header fields have populated labels.
      if (sob._id) {
        try {
          const sobResp = await apiClient.get(`/sales-order-booking/${sob._id}?populate=orderReceivedId orderMode client product category paperType`);
          if (sobResp.status) {
            sob = sobResp.data.data || sobResp.data || sob;
          }
        } catch (e) {
          console.error("Error fetching SOB fallback:", e);
        }
      }

      const orderRec = (sob.orderReceivedId && typeof sob.orderReceivedId === 'object') ? sob.orderReceivedId : {};

      const normalizedFetched = {
        ...fetched,
        client: normalizeId(fetched.client || sob.client),
        clientLabel: fetched.client?.clientName || sob.client?.clientName || "",
        product: normalizeId(fetched.product || sob.product),
        productLabel: fetched.product?.productName || sob.product?.productName || "",
        orderMode: normalizeId(fetched.orderMode || sob.orderMode),
        orderModeLabel: fetched.orderMode?.name || sob.orderMode?.name || "",
        category: normalizeId(fetched.category || sob.category),
        categoryLabel: fetched.category?.name || sob.category?.name || "",
        boxStyle: sob.boxStyle || "",
        paperType: normalizeId(fetched.paperType || sob.paperType),
        paperTypeLabel: fetched.paperType?.name || sob.paperType?.name || "",
        extraNotes: fetched.extraNotes || sob.extraNotes || "",
        comment: fetched.comment || "",
        artWork: fetched.artWork || sob.artWork || "",
        nvz: Array.isArray(fetched.nvz) ? fetched.nvz : [],
        otherNvz:
          Array.isArray(fetched.nvz) && fetched.nvz.includes("Other")
            ? (fetched.otherNvz || "")
            : "",
        artworkImage: fetched.artworkImage || "",
        referenceId: fetched.referenceId || sob.referenceId || "",
        date: fetched.date ? formatForInput(fetched.date) : "",
        // Priority: SOB.poDate > OrderReceived.poDate > ArtWork.poDate > Fallback to Order Date
        poDate: (sob.poDate || orderRec.poDate || fetched.poDate)
          ? formatForInput(sob.poDate || orderRec.poDate || fetched.poDate)
          : fetched.date ? formatForInput(fetched.date) : "",
        // Auto-populate ArtWork Number from SOB if not already set on the artwork
        artWorkNumber: fetched.artWorkNumber || sob.artWorkNumber || "",
        // Keep Client Artwork Number empty initially (no fallback to SOB/OR)
        clientArtWorkNumber: fetched.clientArtWorkNumber || "",
        sendForApproval: normalizeSendForApproval(fetched.sendForApproval),
        reminders: fetched.reminders || [],
        maxReminders: fetched.maxReminders ?? 0,
        reminderLogs: fetched.reminderLogs || [],
        correctionInformation: ensureCorrectionInfo(
          fetched.correctionInformation
        ),
      };

      setArtWork(_.cloneDeep(normalizedFetched));
      setInitialArtWork(_.cloneDeep(normalizedFetched));
    },
    enabled: !!id,
  });

  useEffect(() => {
    if (users.length > 0) {
      if (artWork.sendForApproval?.designerName) {
        if (typeof artWork.sendForApproval.designerName === 'object') {
          setArtWork(prev => ({
            ...prev,
            sendForApproval: {
              ...prev.sendForApproval,
              designerName: artWork.sendForApproval.designerName._id
            }
          }));
          return;
        }
        if (!isReadOnly) {
          const currentDesignerId = artWork.sendForApproval.designerName;
          const isValid = users.some(u => u._id === currentDesignerId);
          if (!isValid) {
            setArtWork(prev => ({
              ...prev,
              sendForApproval: {
                ...prev.sendForApproval,
                designerName: ""
              }
            }));
          }
        }
      } else if (user && !isReadOnly) {
        const loggedInDesigner = users.find(u => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setArtWork(prev => ({
            ...prev,
            sendForApproval: {
              ...prev.sendForApproval,
              designerName: loggedInDesigner._id
            }
          }));
        }
      }
    }
  }, [users, user, artWork.sendForApproval?.designerName, isReadOnly]);

  const formatToMonthYear = (dateString) => {
    if (!dateString) return "";
    const date = new Date(dateString);
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = date.getFullYear();
    return `${month}/${year}`;
  };

  /*
    Strict Chronological Validation:
    1. Approval Date > Order Received Date
    2. Suggestion/Correction Date > Approval Date
    3. Suggestion/Correction Date > Previous Suggestion Date
    4. Final Revision Date > Last Correction Date OR Approval Date
  */
  const validate = () => {
    let newErrors = {};

    // Artwork Number - Required, Max: 20 characters, Unique
    if (!artWork.artWorkNumber || String(artWork.artWorkNumber).trim() === "") {
      newErrors.artWorkNumber = "Artwork Number is required.";
    } else if (String(artWork.artWorkNumber).length > 20) {
      newErrors.artWorkNumber = "Maximum 20 characters allowed.";
    } else if (artWorkNumberExists && !isRepeatJob) {
      newErrors.artWorkNumber = "Artwork Number already exists.";
    }


    // Client Artwork Number - optional: the client's own code (letters, numbers and - . _ / & @ # ( )), Max: 30 characters
    const clientArtNo = String(artWork.clientArtWorkNumber || "").trim();
    if (clientArtNo) {
      if (!/^[A-Za-z0-9\s\-._/&@#()]+$/.test(clientArtNo)) {
        newErrors.clientArtWorkNumber = "Client Artwork Number allows only letters, numbers, spaces, and special characters (- . _ / & @ # ( )).";
      } else if (clientArtNo.length > 30) {
        newErrors.clientArtWorkNumber = "Maximum 30 characters allowed.";
      }
    }

    if (!artWork.status && artWork.status !== 0)
      newErrors.status = "Status is required.";

    // NVZ - Required
    if (!Array.isArray(artWork.nvz) || artWork.nvz.length === 0) {
      newErrors.nvz = "NVZ is required.";
    } else {
      // NVZ - Other NVZ required only when NVZ includes "Other"
      const nvzIncludesOther = artWork.nvz.includes("Other");
      if (nvzIncludesOther) {
        const val = String(artWork.otherNvz || "").trim();
        if (!val) {
          newErrors.otherNvz = "Other NVZ is required.";
        } else if (val.length > 100) {
          newErrors.otherNvz = "Maximum 100 characters allowed.";
        }
      }
    }


    const artWorkStatusValue = String(
      artWork.artWorkStatus || ""
    ).toLowerCase();

    // Convert main dates to timestamp for comparison
    // Use getTime() to compare values directly
    const poDateObj = artWork.poDate ? new Date(artWork.poDate) : null;
    if (poDateObj) poDateObj.setHours(0, 0, 0, 0);

    const isDesignerValid = (id) => users.some(u => u._id === id);

    // 1️⃣ SEND FOR APPROVAL VALIDATION
    if (artWork?.sendForApproval?.status === "yes") {
      if (!artWork.sendForApproval.designerName || !isDesignerValid(artWork.sendForApproval.designerName)) {
        newErrors.sendForApproval_designerName = "Designer Name is required.";
      }
      const emailErrors = validateArtworkEmails(artWork.sendForApproval?.email, artWork.sendForApproval?.viewerEmails);
      Object.assign(newErrors, emailErrors);
    } else if (artWork?.sendForApproval?.status === "no") {
      if (!artWork.sendForApproval.dateAndTime) {
        newErrors.sendForApproval_dateAndTime = "Date & Time is required.";
      } else {
        const selectedTime = new Date(artWork.sendForApproval.dateAndTime).getTime();
        const now = new Date();
        const oneMonthAgo = new Date();
        oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);

        if (selectedTime > now.getTime()) {
          newErrors.sendForApproval_dateAndTime = "Future date is not allowed.";
        } else if (selectedTime < oneMonthAgo.getTime()) {
          newErrors.sendForApproval_dateAndTime = "Past date more than 1 month is not allowed.";
        }
      }

      if (!artWork.sendForApproval.designerName || !isDesignerValid(artWork.sendForApproval.designerName)) {
        newErrors.sendForApproval_designerName = "Designer Name is required.";
      }
    }

    // 2️⃣ CORRECTION REQUIRED VALIDATION
    const correctionInfo = ensureCorrectionInfo(artWork.correctionInformation);

    // We need to keep track of the *latest* valid date in the chain to validate the next step
    let lastValidDateObj = null;

    if (correctionInfo.correctionRequire === "yes") {
      const infoErrors = [];
      const correctionArray = correctionInfo.information;

      correctionArray.forEach((info, index) => {
        const error = {};
        const correctionDateObj = info.date ? new Date(info.date) : null;

        // Required
        if (!info.date) {
          error.date = "Date & Time is required.";
        } else {
          const year = correctionDateObj.getFullYear();
          if (year < 2000 || year > 2099) {
            error.date = "Year must be between 2000 and 2099.";
          } else if (info.revisionNo && String(info.revisionNo).length > 10) {
            error.revisionNo = "Max 10 digits.";
          } else {
            // Must be greater than Previous Correction (if exists)
            if (index > 0) {
              const prevDate = correctionArray[index - 1].date
                ? new Date(correctionArray[index - 1].date)
                : null;
              if (prevDate && correctionDateObj < prevDate) {
                error.date = "correction date cannot be earlier than previous correction date.";
              }
            }

            // Update chain tracker
            if (!error.date) {
              lastValidDateObj = correctionDateObj;
            }
          }
        }

        if (!info.designerName) {
          error.designerName = "Designer is required.";
        }

        const reasons = (info.reason || "").split(", ").filter(Boolean);
        if (reasons.length === 0) {
          error.reason = "Reason is required.";
        } else if (
          reasons.some(reasonNoteNeeded) &&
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

    // 3️⃣ FINAL REVISION VALIDATION

    if (artWork.sendForApproval?.status === "no") {
      if (correctionInfo.markAsFinalRevision !== true) {
        newErrors.markAsFinalRevision = "Mark As Final Revision is mandatory.";
      } else {
        const finalDateObj = correctionInfo.receivedApprovalDate
          ? new Date(correctionInfo.receivedApprovalDate)
          : null;

        if (SHOW_CORRECTION_INFORMATION && !correctionInfo.receivedDesinerName) {
          newErrors.correctionInformation_receivedDesinerName =
            "Designer is required.";
        }

        if (SHOW_CORRECTION_INFORMATION && !finalDateObj) {
          newErrors.correctionInformation_receivedApprovalDate =
            "Date & Time is required.";
        } else if (SHOW_CORRECTION_INFORMATION) {
          const year = finalDateObj.getFullYear();
          if (year < 2000 || year > 2099) {
            newErrors.correctionInformation_receivedApprovalDate = "Year must be between 2000 and 2099.";
          } else if (
            lastValidDateObj &&
            finalDateObj < lastValidDateObj
          ) {
            newErrors.correctionInformation_receivedApprovalDate =
              `Received Approval Date cannot be earlier than the ${correctionInfo.correctionRequire === "yes" ? "correction" : "approval"} date.`;
          }
        }

        // Artwork Image is required when marking as final revision
        if (!artWork.artworkImage) {
          newErrors.artworkImage = "Artwork Image is required.";
        }
      }
    }




    // 4️⃣ STATUS LOGIC (Constraints removed to allow deactivation/deletion of completed ArtWorks)


    setErrors(newErrors);
    return newErrors;
  };

  const isDirty = !_.isEqual(artWork, initialArtWork);

  const normalizeForServer = (data) => {
    const cleanId = (id) => (id && id !== "" ? id : null);
    const nvzIncludesOther = Array.isArray(data.nvz) && data.nvz.includes("Other");

    return {
      ...data,
      date: data.date ? formatForServer(data.date) : null,
      poDate: data.poDate ? formatForServer(data.poDate) : null,
      orderMode: cleanId(data.orderMode),
      client: cleanId(data.client),
      product: cleanId(data.product),
      category: cleanId(data.category),
      paperType: cleanId(data.paperType),
      salesOrderBookingId: cleanId(normalizeId(data.salesOrderBookingId)),
      referenceId: data.referenceId || null,
      status: Number(data.status),
      nvz: Array.isArray(data.nvz) ? data.nvz : [],
      otherNvz: nvzIncludesOther ? (data.otherNvz || "").trim() : "",
      artworkImage: data.artworkImage || "",
      sendForApproval: {
        // Preserve existing status — never default to "no" here.
        // Backend will also protect "yes" from being overwritten by a normal Save.
        status: data.sendForApproval?.status || "no",
        designerName: cleanId(data.sendForApproval?.designerName),
        email: data.sendForApproval?.email || "",
        googleDriveLink: data.sendForApproval?.googleDriveLink || "",
        googleDriveLinks: data.sendForApproval?.googleDriveLinks || [],
        artworkPages: data.sendForApproval?.artworkPages || [],
        dateAndTime: data.sendForApproval?.rawDate ? formatForServer(data.sendForApproval.rawDate) : (data.sendForApproval?.dateAndTime ? formatForServer(data.sendForApproval.dateAndTime) : (data.sendForApproval?.date ? formatForServer(data.sendForApproval.date) : null)),
        date: data.sendForApproval?.rawDate ? formatForServer(data.sendForApproval.rawDate) : (data.sendForApproval?.date ? formatForServer(data.sendForApproval.date) : (data.sendForApproval?.dateAndTime ? formatForServer(data.sendForApproval.dateAndTime) : null)),
        viewerEmails: data.sendForApproval?.viewerEmails || [],
        isAttachmentRequired: !!data.sendForApproval?.isAttachmentRequired,
      },
      versions: data.versions || [],
      reminders: data.reminders || [],
      maxReminders: data.maxReminders ?? 0,
      reminderLogs: data.reminderLogs || [],
      cancellationLogs: data.cancellationLogs || [],
      correctionInformation: {
        correctionRequire: data.correctionInformation?.correctionRequire || "no",
        markAsFinalRevision: !!data.correctionInformation?.markAsFinalRevision,
        receivedApprovalDate:
          data.correctionInformation?.markAsFinalRevision &&
            data.correctionInformation?.receivedApprovalDate
            ? formatForServer(data.correctionInformation.receivedApprovalDate)
            : null,
        receivedDesinerName: cleanId(data.correctionInformation?.receivedDesinerName),
        information: (data.correctionInformation?.information || []).map(
          (info) => ({
            ...info,
            date: info.date ? formatForServer(info.date) : null,
            designerName: cleanId(info.designerName),
            revisionNo: info.revisionNo ? Number(info.revisionNo) : null,
            reason: info.reason,
            otherReason: info.otherReason || null,
          })
        ),
      },
    };
  };

  useEffect(() => {
    if (artWork.artWorkNumber && !isRepeatJob && !effectiveIsReadOnly) {
      checkArtWorkNumberUniqueness(artWork.artWorkNumber);
    }
  }, [artWork.artWorkNumber, isRepeatJob, effectiveIsReadOnly]);

  // Use centralized form submit hook (update only - ArtWork is always edit)
  const { submit } = useFormSubmit({
    createFn: artWorkService.create,
    updateFn: artWorkService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: normalizeForServer,
    onSuccess: (res, msg) => {
      showSuccess(msg);
      if (typeof onClose === "function") {
        onClose();
      } else {
        navigate("/art-work", { replace: true });
      }
    },
    onError: (msg) => {
      // Check if error is about artwork number already exists
      const lowerMsg = msg ? msg.toLowerCase() : "";
      if (lowerMsg.includes("artwork") || lowerMsg.includes("art work")) {
        if (lowerMsg.includes("already exists") || lowerMsg.includes("unique")) {
          setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
          setArtWorkNumberExists(true);
          return;
        }
      }
      showError(msg);
    },
  });

  const handleSubmit = () => {
    if (artWork?.artWorkStatus?.toLowerCase() === "complete") {
      showError("Not Allowed", "Completed Art Work cannot be edited.");
      return;
    }
    submit(artWork);
  };

  // UI helpers for correctionInformation actions
  const addCorrectionRow = () => {
    const current = ensureCorrectionInfo(artWork.correctionInformation);
    const updatedInfo = [
      ...current.information,
      { date: "", designerName: "", revisionNo: "", reason: "", otherReason: "" },
    ];
    setArtWork({
      ...artWork,
      correctionInformation: {
        ...current,
        correctionRequire: "yes",
        information: updatedInfo,
        markAsFinalRevision: false,
      },
    });
  };

  const removeCorrectionRow = (indexToRemove) => {
    const current = ensureCorrectionInfo(artWork.correctionInformation);
    const updatedInfo = current.information.filter(
      (_, i) => i !== indexToRemove
    );
    setArtWork({
      ...artWork,
      correctionInformation: {
        ...current,
        information: updatedInfo,
      },
    });
  };

  const updateCorrectionRow = (index, fieldOrObject, value) => {
    const current = ensureCorrectionInfo(artWork.correctionInformation);
    const updatedInfo = [...current.information];
    if (typeof fieldOrObject === "object" && fieldOrObject !== null) {
      updatedInfo[index] = { ...updatedInfo[index], ...fieldOrObject };
    } else {
      updatedInfo[index] = { ...updatedInfo[index], [fieldOrObject]: value };
    }
    setArtWork({
      ...artWork,
      correctionInformation: {
        ...current,
        information: updatedInfo,
      },
    });
  };

  const getEntityId = (value) => (value && typeof value === "object" ? value._id : value);

  const getEntityLabel = (value, keys) => {
    if (!value || typeof value !== "object") return "";
    for (const key of keys) {
      if (value[key]) return value[key];
    }
    return "";
  };

  const getOptionLabel = (options, value, keys) => {
    const idValue = getEntityId(value);
    if (!idValue) return "";
    const match = options?.find((option) => String(option._id) === String(idValue));
    return getEntityLabel(match, keys);
  };

  const getArtworkHeaderLabel = (field, labelField, options, keys) => {
    const sobValue = artWork.salesOrderBookingId?.[field];
    return (
      getOptionLabel(options, artWork[field], keys) ||
      getEntityLabel(artWork[field], keys) ||
      artWork[labelField] ||
      getOptionLabel(options, sobValue, keys) ||
      getEntityLabel(sobValue, keys) ||
      ""
    );
  };

  const getDesignerDisplayName = (designerName) =>
    getEntityLabel(designerName, ["name"]) ||
    getOptionLabel(users, designerName, ["name"]) ||
    "-";

  const isRevisionSendReady = ["correction_required", "rejected"].includes(artWork.artWorkStatus);
  const showSendForApprovalDetails = artWork.sendForApproval?.status === "yes" || isRevisionSendReady;
  const lastCancel = artWork.cancellationLogs && artWork.cancellationLogs.length > 0
    ? artWork.cancellationLogs[artWork.cancellationLogs.length - 1]
    : null;
  const hasSentToClient = Boolean(
    lastCancel && lastCancel.cancelledAt
      ? (
        (artWork.versions && artWork.versions.some((v) => v.sentAt && new Date(v.sentAt) > new Date(lastCancel.cancelledAt))) ||
        (artWork.sendForApproval?.date && new Date(artWork.sendForApproval.date) > new Date(lastCancel.cancelledAt))
      )
      : (
        (artWork.versions && artWork.versions.some((v) => !!v.sentAt)) ||
        artWork.sendForApproval?.date
      )
  );
  const showQuickRevisionSend = false;
  const currentApprovalVersion = (artWork.versions || []).find(
    (version) => version.versionNumber === artWork.currentVersion
  );
  const currentApprovalLink = currentApprovalVersion?.approvalToken
    ? `${window.location.origin}/public/art-work/approval/${id}?version=${artWork.currentVersion}&token=${currentApprovalVersion.approvalToken}`
    : `${window.location.origin}/public/art-work/approval/${id}`;

  const poLength = String(artWork.poNo || "").trim().length;
  const poColSpan = poLength > 13 ? 4 : (poLength > 8 ? 3 : 2);
  const clientColSpan = 8 - poColSpan;

  return (
    <>
      <Helmet>
        <title>
          {effectiveIsReadOnly ? "View" : id ? "Update" : "Create"} Art Work | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        {/* The prepress checks of the design: what is checked before it goes to the client */}
        {id && <PrepressChecks artworkId={id} isReadOnly={isReadOnly} onSaved={keepVersion} />}
        {/* Quick Send Revision Section (Appears only when revision requested) */}
        {showQuickRevisionSend && (artWork.artWorkStatus === 'correction_required' || artWork.artWorkStatus === 'rejected') && !effectiveIsReadOnly && (
          <Box
            mb={6}
            p={5}
            borderRadius="xl"
            bgGradient="linear(to-r, orange.50, white)"
            border="1px solid"
            borderColor="orange.200"
            shadow="md"
            position="relative"
            overflow="hidden"
          >
            {/* Background Accent Icon (Smaller) */}
            <Box position="absolute" top="-5px" right="-5px" opacity={0.05} fontSize="80px" color="orange.500" transform="rotate(15deg)" pointerEvents="none">
              <FaExclamationTriangle />
            </Box>

            <Grid templateColumns={{ base: "1fr", lg: "1fr 240px" }} gap={6} alignItems="center">
              <VStack align="start" spacing={3}>
                <HStack spacing={3}>
                  <Box p={1.5} borderRadius="md" bg="orange.100" color="orange.600">
                    <FaExclamationTriangle fontSize="18px" />
                  </Box>
                  <VStack align="start" spacing={0}>
                    <HStack>
                      <Text fontWeight="800" fontSize="md" color="orange.800" letterSpacing="tight">QUICK REVISION SEND</Text>
                      <Badge colorScheme="orange" variant="subtle" px={2} borderRadius="md">
                        VERSION {artWork.currentVersion}
                      </Badge>
                    </HStack>
                    <Text fontSize="xs" color="gray.600">Upload corrected artwork to Drive and sync below.</Text>
                  </VStack>
                </HStack>

                <FormControl isRequired>
                  <InputGroup size="md">
                    <InputLeftElement pointerEvents="none">
                      <Box color="gray.400" fontSize="xs">📁</Box>
                    </InputLeftElement>
                    <CustomInput
                      type="url"
                      placeholder="Paste Google Drive Link..."
                      value={artWork.sendForApproval?.googleDriveLink || ""}
                      onChange={(e) =>
                        setArtWork((prev) => ({
                          ...prev,
                          sendForApproval: {
                            ...prev.sendForApproval,
                            googleDriveLink: e.target.value,
                            artworkPages: [], // Clear old pages when link changes
                          },
                        }))
                      }
                      bg="white"
                      pl="35px"
                      pr="85px"
                      borderWidth="1.5px"
                      _focus={{ borderColor: "orange.400", boxShadow: "none" }}
                    />
                    <InputRightElement width="80px" pr={1}>
                      <Button h="28px" size="xs" colorScheme="orange" variant="ghost" onClick={syncFolderLinks} isLoading={sendingLink} leftIcon={<FaSync />} _hover={{ bg: "orange.100" }}>
                        Sync
                      </Button>
                    </InputRightElement>
                  </InputGroup>
                </FormControl>
              </VStack>

              <VStack spacing={2} w="full">
                <Button
                  w="full"
                  size="md"
                  height="48px"
                  colorScheme="orange"
                  leftIcon={<FaExternalLinkAlt />}
                  shadow="sm"
                  fontWeight="bold"
                  onClick={async () => {
                    const link = artWork.sendForApproval?.googleDriveLink;
                    const designerName = artWork.sendForApproval?.designerName;
                    const artWorkNumber = artWork.artWorkNumber;

                    let hasError = false;
                    let newErrors = { ...errors };

                    if (!artWorkNumber || String(artWorkNumber).trim() === "") {
                      newErrors.artWorkNumber = "Artwork Number is required.";
                      hasError = true;
                    }

                    if (!designerName || !users.some(u => u._id === designerName)) {
                      newErrors.sendForApproval_designerName = "Designer Name is required.";
                      hasError = true;
                    }

                    if (!link || !String(link).trim()) {
                      newErrors.sendForApproval_googleDriveLink = "Link is required.";
                      hasError = true;
                    } else if (!DRIVE_LINK.test(String(link).trim())) {
                      newErrors.sendForApproval_googleDriveLink = DRIVE_LINK_MESSAGE;
                      hasError = true;
                    }

                    if (hasError) {
                      setErrors(newErrors);
                      return;
                    }

                    // Strict backend check before sending
                    setSendingLink(true);
                    try {
                      const exists = isRepeatJob ? false : await artWorkService.checkArtWorkNumberExists(artWorkNumber || artWork?.artWorkNumber, id, isRepeatJob);
                      if (exists) {
                        setArtWorkNumberExists(true);
                        setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
                        setSendingLink(false);
                        return;
                      }
                    } catch (err) {
                      console.error("Uniqueness check failed", err);
                    }

                    try {
                      const email = artWork.sendForApproval?.email;
                      const viewerEmails = artWork.sendForApproval?.viewerEmails || [];
                      const res = await artWorkService.sendGoogleDriveLinks(id, [link], artWork.sendForApproval?.designerName, email, artWorkNumber, artWork.sendForApproval?.artworkPages || [], viewerEmails, artWork.sendForApproval?.isAttachmentRequired);
                      if (res.status || res.success) {
                        showSuccess(res.message || "Link made for the client");
                        // Merge updated server data into existing state to preserve all normalized fields
                        const resById = await artWorkService.getById(id);
                        const updatedData = resById?.data?.data || resById?.data || resById;
                        setArtWork((prev) => ({
                          ...prev,
                          artWorkStatus: updatedData?.artWorkStatus || "approval_pending",
                          currentVersion: updatedData?.currentVersion || prev.currentVersion,
                          versions: updatedData?.versions || prev.versions,
                          cancellationLogs: updatedData?.cancellationLogs || prev.cancellationLogs,
                          correctionInformation: updatedData?.correctionInformation || {
                            ...prev.correctionInformation,
                            markAsFinalRevision: false,
                          },
                          sendForApproval: {
                            ...prev.sendForApproval,
                            status: updatedData?.sendForApproval?.status || "yes",
                            date: updatedData?.sendForApproval?.date || prev.sendForApproval?.date,
                            googleDriveLinks: updatedData?.sendForApproval?.googleDriveLinks || prev.sendForApproval?.googleDriveLinks || [],
                          },
                        }));
                      } else {
                        showError(res.message || "Failed to send link.");
                      }
                    } catch (err) {
                      const errMsg = err.data?.message || err.message || "";
                      if (errMsg.toLowerCase().includes("already exists")) {
                        setArtWorkNumberExists(true);
                        setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
                      } else {
                        showError("An error occurred.");
                      }
                    } finally {
                      setSendingLink(false);
                    }
                  }}
                  isLoading={sendingLink}
                >
                  Send to Client
                </Button>
                <Text fontSize="10px" color="gray.500" textAlign="center">Notify client & update status</Text>
              </VStack>
            </Grid>
          </Box>
        )}

        <SectionLayout>
          <Grid
            templateColumns="repeat(24, 1fr)"
            columnGap={3}
            rowGap={3}
            w="100%"
          >
            {/* ---- Row 1: Order Info, Paper, Category & Artwork Number ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <Text sx={labelStyle}>Order Date</Text>
                <Box sx={inputStyle(true)}>
                  {artWork.date
                    ? (() => {
                      const d = artWork.date.slice(0, 10);
                      const [y, m, day] = d.split("-");
                      return `${day}/${m}/${y}`;
                    })()
                    : "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={2}>
              <FormControl>
                <Text sx={labelStyle}>P.O. Date</Text>
                <Box sx={inputStyle(true)}>
                  {artWork.poDate
                    ? (() => {
                      const d = artWork.poDate.slice(0, 10);
                      const [y, m, day] = d.split("-");
                      return `${day}/${m}/${y}`;
                    })()
                    : "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={2}>
              <FormControl>
                <Text sx={labelStyle}>Order Mode</Text>
                <Box sx={inputStyle(true)}>
                  {getArtworkHeaderLabel("orderMode", "orderModeLabel", orderModes, ["name"]) || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={poColSpan}>
              <FormControl>
                <Text sx={labelStyle}>P.O. NO</Text>
                <Box
                  sx={inputStyle(true)}
                  display="block"
                  overflow="hidden"
                  textOverflow="ellipsis"
                  whiteSpace="nowrap"
                  lineHeight="30px"
                  fontSize="11.5px"
                >
                  {artWork.poNo || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={clientColSpan}>
              <FormControl>
                <Text sx={labelStyle}>Client Name</Text>
                <Box
                  sx={inputStyle(true)}
                  minH="32px"
                  h="auto"
                  py="4px"
                  lineHeight="1.3"
                  whiteSpace="normal"
                  wordBreak="break-word"
                >
                  {getArtworkHeaderLabel("client", "clientLabel", clients, ["clientName", "name"]) || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={1}>
              <FormControl>
                <Text sx={labelStyle}>GSM</Text>
                <Box sx={inputStyle(true)}>
                  {artWork.gsm || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={3}>
              <FormControl>
                <Text sx={labelStyle}>Paper Type</Text>
                <Box sx={inputStyle(true)}>
                  {getArtworkHeaderLabel("paperType", "paperTypeLabel", paperTypes, ["name"]) || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={3}>
              <FormControl>
                <Text sx={labelStyle}>Category</Text>
                <Box sx={inputStyle(true)}>
                  {getArtworkHeaderLabel("category", "categoryLabel", categories, ["name"]) || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={3}>
              <FormControl isRequired isInvalid={!!errors.artWorkNumber || artWorkNumberExists}>
                <Text sx={labelStyle}>Artwork Number <Text as="span" color="red.500">*</Text></Text>
                <CustomInput
                  placeholder={effectiveIsReadOnly ? "-" : "Enter Artwork Number"}
                  value={artWork.artWorkNumber || ""}
                  maxLength={20}
                  onChange={(e) => {
                    setArtWork({ ...artWork, artWorkNumber: e.target.value });
                    if (artWorkNumberExists) {
                      setArtWorkNumberExists(false);
                    }
                    if (errors.artWorkNumber) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.artWorkNumber;
                        return next;
                      });
                    }
                  }}
                  onBlur={(e) => {
                    if (!effectiveIsReadOnly && e.target.value.trim()) {
                      checkArtWorkNumberUniqueness(e.target.value.trim());
                    }
                  }}
                  isReadOnly={effectiveIsReadOnly}
                  {...inputStyle(true)}
                  border={!effectiveIsReadOnly && (errors.artWorkNumber || artWorkNumberExists) ? "1px solid red" : "1px solid #CBD5E1"}
                />
                {(errors.artWorkNumber || artWorkNumberExists) && (
                  <Text color="red.500" fontSize="10px" mt="1px">
                    {errors.artWorkNumber || (artWorkNumberExists ? "Already exists." : "")}
                  </Text>
                )}
              </FormControl>
            </GridItem>

            {/* ---- Row 2: Product, Total Quantity, Artwork, Client Artwork Number & NVZ ---- */}
            <GridItem colSpan={artWork.artWork === "repeat" && artWork.referenceId ? 5 : 7}>
              <FormControl>
                <Text sx={labelStyle}>Product</Text>
                <Box
                  sx={inputStyle(true)}
                  minH="32px"
                  h="auto"
                  py="4px"
                  lineHeight="1.3"
                  whiteSpace="normal"
                  wordBreak="break-word"
                >
                  {getArtworkHeaderLabel("product", "productLabel", products, ["productName", "name"]) || "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={2}>
              <FormControl>
                <Text sx={labelStyle}>Total Quantity</Text>
                <Box sx={inputStyle(true)}>
                  {artWork.totalQuantity
                    ? Number(artWork.totalQuantity).toLocaleString("en-IN")
                    : "-"}
                </Box>
              </FormControl>
            </GridItem>

            <GridItem colSpan={2}>
              <FormControl>
                <Text sx={labelStyle}>Artwork</Text>
                <Box sx={inputStyle(true)}>
                  {artWork.artWork === "new" ? "New" : artWork.artWork === "repeat" ? "Repeat" : "-"}
                </Box>
              </FormControl>
            </GridItem>

            {artWork.artWork === "repeat" && artWork.referenceId && (
              <GridItem colSpan={3}>
                <FormControl>
                  <Text sx={labelStyle}>Reference Artwork ID</Text>
                  <Box sx={inputStyle(true)} whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis">
                    {artWork.referenceId}
                  </Box>
                </FormControl>
              </GridItem>
            )}

            <GridItem colSpan={4}>
              <FormControl isInvalid={!!errors.clientArtWorkNumber}>
                <Text sx={labelStyle}>Client Artwork Number</Text>
                <CustomInput
                  placeholder={effectiveIsReadOnly ? "Enter Client Artwork Num" : "Enter Client Artwork Num"}
                  value={artWork.clientArtWorkNumber || ""}
                  onChange={(e) => {
                    setArtWork({ ...artWork, clientArtWorkNumber: e.target.value });
                    if (errors.clientArtWorkNumber) setErrors((prev) => { const next = { ...prev }; delete next.clientArtWorkNumber; return next; });
                  }}
                  isReadOnly={effectiveIsReadOnly}
                  {...inputStyle(effectiveIsReadOnly)}
                  border={effectiveIsReadOnly ? "1px solid #CBD5E1" : "1px solid #E2E8F0"}
                />
                {errors.clientArtWorkNumber && (
                  <FormErrorMessage>{errors.clientArtWorkNumber}</FormErrorMessage>
                )}
              </FormControl>
            </GridItem>


            <GridItem colSpan={9}>
              <FormControl isRequired isInvalid={!!errors.nvz || !!errors.otherNvz}>
                <Text sx={labelStyle}>
                  NVZ <Text as="span" color="red.500">*</Text>
                </Text>
                <CustomMultiSelect isLoading={dropdownsLoading}
                  placeholder="Select NVZ"
                  options={NVZ_OPTIONS}
                  value={artWork.nvz || []}
                  isReadOnly={effectiveIsReadOnly}
                  otherValue={artWork.otherNvz}
                  onOtherValueChange={(val) => {
                    setArtWork((prev) => ({ ...prev, otherNvz: val }));
                    if (errors.otherNvz) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.otherNvz;
                        return next;
                      });
                    }
                  }}
                  otherPlaceholder="Enter Other NVZ"
                  customDisplayLabel={(val) => val === "Other" ? artWork.otherNvz : undefined}
                  onChange={(selected) => {
                    let nextSelected = Array.isArray(selected) ? selected : [];
                    const prevHadNo = Array.isArray(artWork.nvz) && artWork.nvz.includes("No");
                    const nowHasNo = nextSelected.includes("No");

                    if (nowHasNo && !prevHadNo) {
                      // "No" was newly selected, uncheck other options
                      nextSelected = ["No"];
                    } else if (nowHasNo && prevHadNo && nextSelected.length > 1) {
                      // Another option was clicked while "No" was already selected, remove "No"
                      nextSelected = nextSelected.filter((x) => x !== "No");
                    }

                    const nextIncludesOther = nextSelected.includes("Other");
                    setArtWork((prev) => ({
                      ...prev,
                      nvz: nextSelected,
                      otherNvz: nextIncludesOther ? (prev.otherNvz || "") : "",
                    }));

                    if (errors.nvz && nextSelected.length > 0) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.nvz;
                        return next;
                      });
                    }
                    if (!nextIncludesOther && errors.otherNvz) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.otherNvz;
                        return next;
                      });
                    }
                  }}
                  w="fit-content"
                  minW="200px"
                  buttonProps={{
                    h: "auto",
                    minH: "32px",
                    py: "4px",
                    px: "12px",
                    fontSize: "12.5px",
                    fontWeight: "normal",
                    borderRadius: "6px",
                    borderColor: effectiveIsReadOnly ? "#CBD5E1" : (errors.nvz ? "#E53E3E" : "#E2E8F0"),
                    bg: effectiveIsReadOnly ? "#E8F0F7" : "white",
                  }}
                  menuListProps={{ minW: "220px", maxW: "320px", maxH: "360px" }}
                />
                {errors.nvz && (
                  <FormErrorMessage fontSize="10px" mt="1px">
                    {errors.nvz}
                  </FormErrorMessage>
                )}
                {errors.otherNvz && (
                  <FormErrorMessage fontSize="10px" mt="1px">
                    {errors.otherNvz}
                  </FormErrorMessage>
                )}
              </FormControl>
            </GridItem>

          </Grid>
        </SectionLayout>
        <Divider mt={4} mb={4} />
        {isRevisionSendReady && (
          <Box
            mb={3}
            px={3}
            py={2}
            borderRadius="md"
            bg="orange.50"
            border="1px solid"
            borderColor="orange.200"
          >
            <Text fontSize="xs" color="orange.700" fontWeight="600">
              Version {artWork.currentVersion}: Paste the corrected artwork Google Drive link and send it to the client.
            </Text>
          </Box>
        )}
        <SectionLayout>
          <VStack spacing={4} align="stretch" w="100%">
            <Grid templateColumns="repeat(24, 1fr)" gap={4} w="100%">
              {/* 1. Send For Approval */}
              <GridItem gridColumn={{ base: "span 24", sm: "span 8", md: "span 4" }}>
                <FormControl position="relative">
                  <CustomFormLabel>Send For Approval</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select Send For Approval"
                    value={artWork.sendForApproval?.status || ""}
                    isReadOnly={effectiveIsReadOnly}
                    isDisabled={effectiveIsReadOnly || (!artWork.isApprovalCancelled && artWork.artWorkStatus !== "pending" && (initialArtWork?.sendForApproval?.status === "yes" || (artWork?.versions?.length > 0)))}
                    onChange={(e) => {
                      const value = e.target.value;
                      setArtWork((prev) => {
                        const baseUpdate = {
                          ...prev,
                          sendForApproval: {
                            ...prev.sendForApproval,
                            status: value,
                            designerName: prev.sendForApproval?.designerName || "",
                          },
                        };

                        // If switching to 'yes', clear correctionInformation fields and reset approved status
                        if (value === "yes") {
                          return {
                            ...baseUpdate,
                            artWorkStatus: prev.artWorkStatus === "approved" ? "pending" : prev.artWorkStatus,
                            correctionInformation: {
                              ...prev.correctionInformation,
                              correctionRequire: "no",
                              information: [],
                              markAsFinalRevision: false,
                              receivedApprovalDate: "",
                              receivedDesinerName: "",
                            },
                          };
                        }
                        return baseUpdate;
                      });

                      // Clear related errors
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.sendForApproval_designerName;
                        delete next.markAsFinalRevision;
                        delete next.correctionInformation_receivedApprovalDate;
                        delete next.correctionInformation_receivedDesinerName;
                        delete next.correctionInformation_information;
                        return next;
                      });
                    }}
                  >
                    <option value={"yes"}>Yes</option>
                    <option value={"no"}>No</option>
                  </CustomSelect>
                  {showSendForApprovalDetails && effectiveIsReadOnly && (
                    <Box
                      position="absolute"
                      top="0"
                      left="0"
                      right="0"
                      bottom="0"
                      zIndex="1"
                      cursor="not-allowed"
                    />
                  )}
                </FormControl>
              </GridItem>

              {/* 2. Art Work Status */}
              <GridItem gridColumn={{ base: "span 24", sm: "span 8", md: "span 4" }}>
                <FormControl isInvalid={errors.artWorkStatus}>
                  <CustomFormLabel>Art Work Status</CustomFormLabel>
                  <CustomSelect
                    value={artWork.artWorkStatus || ""}
                    onChange={(e) => {
                      const value = e.target.value;

                      setArtWork({
                        ...artWork,
                        artWorkStatus: value,
                        status: value === "pending" ? "1" : artWork.status,
                      });

                      // Clear error
                      if (errors.artWorkStatus) {
                        setErrors((prev) => {
                          const next = { ...prev };
                          delete next.artWorkStatus;
                          return next;
                        });
                      }
                    }}
                    isReadOnly={effectiveIsReadOnly}
                    isDisabled={effectiveIsReadOnly || artWork.sendForApproval?.status === "yes" || (artWork.artWorkStatus !== "pending" && showSendForApprovalDetails)}
                  >
                    <option value={"pending"}>Pending</option>
                    {(showSendForApprovalDetails || artWork.sendForApproval?.status === "yes" || artWork.artWorkStatus === "approval_pending") && (
                      <option value={"approval_pending"}>Approval Pending</option>
                    )}
                    {(showSendForApprovalDetails || artWork.sendForApproval?.status === "yes" || artWork.artWorkStatus === "correction_required") && (
                      <option value={"correction_required"}>Correction Required</option>
                    )}
                    <option value={"approved"}>Approved</option>
                    {(showSendForApprovalDetails || artWork.sendForApproval?.status === "yes" || artWork.artWorkStatus === "rejected") && (
                      <option value={"rejected"}>Rejected</option>
                    )}
                  </CustomSelect>
                  {errors.artWorkStatus && (
                    <FormErrorMessage>{errors.artWorkStatus}</FormErrorMessage>
                  )}
                </FormControl>
              </GridItem>

              {/* Upload Image Required? (Only shown when Send for approval is Yes) */}
              {(showSendForApprovalDetails || artWork.sendForApproval?.status === "yes") && (
                <GridItem gridColumn={{ base: "span 24", sm: "span 8", md: "span 4" }}>
                  <FormControl>
                    <CustomFormLabel>Upload Image Required?</CustomFormLabel>
                    <CustomSelect
                      value={artWork.sendForApproval?.isAttachmentRequired ? "yes" : "no"}
                      onChange={(e) => {
                        const isYes = e.target.value === "yes";
                        setArtWork((prev) => ({
                          ...prev,
                          sendForApproval: {
                            ...prev.sendForApproval,
                            isAttachmentRequired: isYes,
                          },
                        }));
                      }}
                      isReadOnly={effectiveIsReadOnly}
                    >
                      <option value={"no"}>No</option>
                      <option value={"yes"}>Yes</option>
                    </CustomSelect>
                  </FormControl>
                </GridItem>
              )}

              {/* ---- Artwork Reminder Field (Dropdown + Send Reminder Button) ---- */}
              {/* Only shown after user clicks Send to Client and artwork has actually been sent */}
              {(showSendForApprovalDetails || artWork.sendForApproval?.status === "yes") && hasSentToClient && (
                <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 8" }}>
                  <FormControl>
                    <CustomFormLabel>Artwork Reminder</CustomFormLabel>
                    <HStack spacing={2}>
                      {(() => {
                        const currentVersionNum = artWork.currentVersion || 1;
                        // Filter active reminders strictly for the current cycle / version
                        const currentCycleReminders = (artWork.reminders || []).filter(
                          (r) => r.versionNumber === currentVersionNum
                        );
                        const activeRemindersList = currentCycleReminders.length > 0
                          ? currentCycleReminders
                          : (artWork.reminders || []).filter((r) => !r.versionNumber);

                        const latestVersionEntry = (artWork.versions || []).filter(v => v.versionNumber === currentVersionNum).slice(-1)[0] || (artWork.versions || []).slice(-1)[0];
                        const isDecisionMadeOnCurrentVersion = Boolean(
                          latestVersionEntry &&
                          latestVersionEntry.clientDecision &&
                          !["Pending", "pending", ""].includes(latestVersionEntry.clientDecision) &&
                          !latestVersionEntry.clientDecision.startsWith("Reminder #")
                        );
                        const isReminderDisabledByDecision = isDecisionMadeOnCurrentVersion || artWork.artWorkStatus !== "approval_pending";

                        let activeReminderNum = null;
                        for (let n = 1; n <= (artWork.maxReminders || 0); n++) {
                          const rem = activeRemindersList.find(r => r.reminderNumber === n);
                          if (!rem || rem.status !== "Sent") {
                            activeReminderNum = n;
                            break;
                          }
                        }
                        const allRemindersSent = activeReminderNum === null;

                        const reminderBtn = (
                          <Button
                            colorScheme="orange"
                            bg="#E86024"
                            _hover={{ bg: "#D05018" }}
                            color="white"
                            size="sm"
                            minW="100px"
                            flexShrink={0}
                            isDisabled={
                              effectiveIsReadOnly ||
                              allRemindersSent ||
                              sendingReminderNum !== null ||
                              selectedReminderNum !== activeReminderNum ||
                              isReminderDisabledByDecision
                            }
                            isLoading={sendingReminderNum === selectedReminderNum}
                            onClick={() => handleSendReminder(selectedReminderNum)}
                          >
                            Send Reminder
                          </Button>
                        );

                        return (
                          <>
                            <CustomSelect
                              value={selectedReminderNum}
                              isDisabled={effectiveIsReadOnly || allRemindersSent || isReminderDisabledByDecision}
                              onChange={(e) => setSelectedReminderNum(Number(e.target.value))}
                            >
                              {Array.from({ length: artWork.maxReminders || 0 }, (_, i) => i + 1).map((n) => {
                                const remEntry = activeRemindersList.find(r => r.reminderNumber === n);
                                const isSent = remEntry?.status === "Sent";
                                const isOptionDisabled = isSent || (activeReminderNum !== null && n !== activeReminderNum) || allRemindersSent || isReminderDisabledByDecision;

                                let label = `Reminder ${n}`;
                                if (isSent) {
                                  label += " (Sent)";
                                }

                                return (
                                  <option key={n} value={n} disabled={isOptionDisabled}>
                                    {label}
                                  </option>
                                );
                              })}
                            </CustomSelect>
                            {isReminderDisabledByDecision ? (
                              <Tooltip label="Reminders are disabled after client decision. Please send a new revision to client first.">
                                <Box display="inline-block">
                                  {reminderBtn}
                                </Box>
                              </Tooltip>
                            ) : (
                              reminderBtn
                            )}
                          </>
                        );
                      })()}
                    </HStack>
                  </FormControl>
                </GridItem>
              )}

              <StatusSelect
                formData={artWork}
                setFormData={setArtWork}
                errors={errors}
                isReadOnly={effectiveIsReadOnly}
              />
            </Grid>

            {artWork.sendForApproval?.status === "no" && !showSendForApprovalDetails && (
              <Grid templateColumns="repeat(24, 1fr)" gap={4} w="100%">
                <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }}>
                  <FormControl isRequired isInvalid={errors.sendForApproval_dateAndTime}>
                    <CustomFormLabel>Date & Time</CustomFormLabel>
                    <CustomDateTimePicker
                      placeholder="DD/MM/YYYY HH:MM"
                      value={artWork.sendForApproval?.dateAndTime || ""}
                      isReadOnly={effectiveIsReadOnly}
                      maxDate="now"
                      minDate={(() => {
                        const d = new Date();
                        d.setMonth(d.getMonth() - 1);
                        return d.toISOString();
                      })()}
                      onChange={(val) => {
                        setArtWork((prev) => ({
                          ...prev,
                          sendForApproval: {
                            ...prev.sendForApproval,
                            dateAndTime: val,
                          },
                        }));
                        if (errors.sendForApproval_dateAndTime) {
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.sendForApproval_dateAndTime;
                            return next;
                          });
                        }
                      }}
                    />
                    {errors.sendForApproval_dateAndTime && (
                      <FormErrorMessage>{errors.sendForApproval_dateAndTime}</FormErrorMessage>
                    )}
                  </FormControl>
                </GridItem>

                <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }}>
                  <FormControl isRequired isInvalid={errors.sendForApproval_designerName}>
                    <CustomFormLabel>Designer Name</CustomFormLabel>
                    <CustomSelect isLoading={dropdownsLoading}
                      placeholder="Select Designer Name"
                      noOptionsMessage={DESIGNER_EMPTY}
                      value={artWork.sendForApproval?.designerName || ""}
                      isReadOnly={effectiveIsReadOnly}
                      onChange={(e) => {
                        const value = e.target.value;
                        setArtWork((prev) => ({
                          ...prev,
                          sendForApproval: {
                            ...prev.sendForApproval,
                            designerName: value,
                          },
                        }));
                        if (errors.sendForApproval_designerName) {
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.sendForApproval_designerName;
                            return next;
                          });
                        }
                      }}
                    >
                      {users.map((user) => (
                        <option key={user._id} value={user._id}>
                          {user.name}
                        </option>
                      ))}
                    </CustomSelect>
                    {errors.sendForApproval_designerName && (
                      <FormErrorMessage>{errors.sendForApproval_designerName}</FormErrorMessage>
                    )}
                  </FormControl>
                </GridItem>
              </Grid>
            )}

            {showSendForApprovalDetails && (
              <>
                <Grid templateColumns="repeat(24, 1fr)" gap={4} w="100%" alignItems="start">

                  {effectiveIsReadOnly && (
                    <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }}>
                      <FormControl>
                        <CustomFormLabel>Date & Time</CustomFormLabel>
                        <Box sx={inputStyle(true)}>
                          {formatDateTimeForDisplay(
                            artWork.sendForApproval?.rawDate ||
                            artWork.sendForApproval?.date ||
                            artWork.sendForApproval?.dateAndTime ||
                            (artWork.versions && artWork.versions.length > 0
                              ? (artWork.versions[artWork.versions.length - 1]?.sentAt || artWork.versions[0]?.sentAt)
                              : null) ||
                            artWork.date ||
                            artWork.createdAt
                          )}
                        </Box>
                      </FormControl>
                    </GridItem>
                  )}

                  <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }}>
                    <FormControl
                      isInvalid={errors.sendForApproval_email}
                    >
                      <CustomFormLabel>Email</CustomFormLabel>
                      <InputGroup>
                        <CustomInput
                          type="email"
                          placeholder="Enter Client Email"
                          value={artWork.sendForApproval?.email || ""}
                          isReadOnly={effectiveIsReadOnly}
                          onChange={(e) => {
                            const value = e.target.value.toLowerCase();
                            setArtWork({
                              ...artWork,
                              sendForApproval: {
                                ...artWork.sendForApproval,
                                email: value,
                              },
                            });

                            if (errors.sendForApproval_email) {
                              setErrors((prev) => {
                                const next = { ...prev };
                                delete next.sendForApproval_email;
                                return next;
                              });
                            }
                          }}
                          onBlur={handleEmailBlur}
                          pr={!effectiveIsReadOnly && (artWork.sendForApproval?.viewerEmails || []).length === 0 ? "32px" : "12px"}
                        />
                        {!effectiveIsReadOnly && (artWork.sendForApproval?.viewerEmails || []).length === 0 && (
                          <InputRightElement width="32px" height="100%" display="flex" alignItems="center" justifyContent="center">
                            <IconButton
                              aria-label="Add Viewer Email"
                              icon={<AddIcon />}
                              size="xs"
                              colorScheme="blue"
                              variant="ghost"
                              onClick={handleAddViewerEmail}
                              _hover={{ transform: "scale(1.15)" }}
                              transition="all 0.15s ease"
                            />
                          </InputRightElement>
                        )}
                      </InputGroup>
                      {errors.sendForApproval_email && (
                        <FormErrorMessage>
                          {errors.sendForApproval_email}
                        </FormErrorMessage>
                      )}
                    </FormControl>
                  </GridItem>

                  {/* Additional Viewer Emails */}
                  {(artWork.sendForApproval?.viewerEmails || []).map((viewerEmail, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    const rightElementWidth = isLast ? "64px" : "32px";

                    return (
                      <GridItem key={idx} gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }}>
                        <FormControl isInvalid={!!errors[`sendForApproval_viewerEmail_${idx}`]}>
                          <CustomFormLabel>Viewer Email {idx + 1}</CustomFormLabel>
                          <InputGroup>
                            <CustomInput
                              ref={(el) => { viewerEmailRefs.current[idx] = el; }}
                              type="email"
                              placeholder={`Enter Viewer Email ${idx + 1}`}
                              value={viewerEmail || ""}
                              isReadOnly={effectiveIsReadOnly}
                              onChange={(e) => handleViewerEmailChange(idx, e.target.value.toLowerCase())}
                              onBlur={handleEmailBlur}
                              pr={!effectiveIsReadOnly ? rightElementWidth : "12px"}
                            />
                            {!effectiveIsReadOnly && (
                              <InputRightElement width={rightElementWidth} height="100%" pr={1}>
                                <HStack spacing={1} align="center" justify="center" h="100%">
                                  <IconButton
                                    aria-label="Remove Viewer Email"
                                    icon={<MinusIcon boxSize="8px" />}
                                    size="xs"
                                    colorScheme="red"
                                    variant="ghost"
                                    onClick={() => handleRemoveViewerEmail(idx)}
                                    _hover={{ transform: "scale(1.15)" }}
                                    transition="all 0.15s ease"
                                  />
                                  {isLast && (
                                    <IconButton
                                      aria-label="Add Viewer Email"
                                      icon={<AddIcon />}
                                      size="xs"
                                      colorScheme="blue"
                                      variant="ghost"
                                      onClick={handleAddViewerEmail}
                                      isDisabled={arr.length >= 5}
                                      _hover={{ transform: "scale(1.15)" }}
                                      transition="all 0.15s ease"
                                    />
                                  )}
                                </HStack>
                              </InputRightElement>
                            )}
                          </InputGroup>
                          {errors[`sendForApproval_viewerEmail_${idx}`] && (
                            <FormErrorMessage>
                              {errors[`sendForApproval_viewerEmail_${idx}`]}
                            </FormErrorMessage>
                          )}
                        </FormControl>
                      </GridItem>
                    );
                  })}

                  <GridItem gridColumn={{ base: "span 24", sm: "span 12", md: "span 4" }} gridColumnStart={1}>
                    <FormControl
                      isRequired
                      isInvalid={errors.sendForApproval_designerName}
                    >
                      <CustomFormLabel>Designer Name</CustomFormLabel>
                      <CustomSelect isLoading={dropdownsLoading}
                        placeholder="Select Designer Name"
                        noOptionsMessage={DESIGNER_EMPTY}
                        value={artWork.sendForApproval?.designerName || ""}
                        isReadOnly={effectiveIsReadOnly}
                        onChange={(e) => {
                          const value = e.target.value;

                          setArtWork({
                            ...artWork,
                            sendForApproval: {
                              ...artWork.sendForApproval,
                              designerName: value,
                            },
                          });

                          if (errors.sendForApproval_designerName) {
                            setErrors((prev) => {
                              const next = { ...prev };
                              delete next.sendForApproval_designerName;
                              return next;
                            });
                          }
                        }}
                      >
                        {users.map((user) => (
                          <option key={user._id} value={user._id}>
                            {user.name}
                          </option>
                        ))}
                      </CustomSelect>
                      {errors.sendForApproval_designerName && (
                        <FormErrorMessage>
                          {errors.sendForApproval_designerName}
                        </FormErrorMessage>
                      )}
                    </FormControl>
                  </GridItem>


                  {(canAccessDriveLinkAndSend || !!artWork.sendForApproval?.googleDriveLink || artWork?.artWorkStatus === "approved") && (
                    <GridItem gridColumn={{ base: "span 24", md: "span 16" }}>
                      <FormControl isInvalid={!!errors.sendForApproval_googleDriveLink}>
                        <CustomFormLabel>Google Drive Link (File or Folder)</CustomFormLabel>
                        <HStack spacing={4}>
                          <CustomInput
                            type="url"
                            placeholder="Paste File or Folder Link here"
                            value={artWork.sendForApproval?.googleDriveLink || ""}
                            isReadOnly={effectiveIsReadOnly || !canAccessDriveLinkAndSend}
                            onChange={(e) => {
                              setArtWork((prev) => ({
                                ...prev,
                                sendForApproval: {
                                  ...prev.sendForApproval,
                                  googleDriveLink: e.target.value,
                                  artworkPages: [], // Clear old pages when link changes
                                },
                              }));
                              if (errors.sendForApproval_googleDriveLink) {
                                setErrors((prev) => {
                                  const next = { ...prev };
                                  delete next.sendForApproval_googleDriveLink;
                                  return next;
                                });
                              }
                            }}
                          />
                          {!effectiveIsReadOnly && canAccessDriveLinkAndSend && (
                            <>
                              <HStack>
                                <Tooltip label="Send artwork link to client">
                                  <Button
                                    colorScheme="blue"
                                    size="sm"
                                    onClick={async () => {
                                      const link = artWork.sendForApproval?.googleDriveLink;
                                      const designerName = artWork.sendForApproval?.designerName;
                                      const email = artWork.sendForApproval?.email;
                                      const artWorkNumber = artWork.artWorkNumber;

                                      let hasError = false;
                                      let newErrors = { ...errors };
                                      delete newErrors.sendForApproval_googleDriveLink;
                                      delete newErrors.sendForApproval_email;
                                      Object.keys(newErrors).forEach((key) => {
                                        if (key.startsWith("sendForApproval_viewerEmail_")) {
                                          delete newErrors[key];
                                        }
                                      });

                                      if (!artWorkNumber || String(artWorkNumber).trim() === "") {
                                        newErrors.artWorkNumber = "Artwork Number is required.";
                                        hasError = true;
                                      }

                                      if (!designerName || !users.some(u => u._id === designerName)) {
                                        newErrors.sendForApproval_designerName = "Designer Name is required.";
                                        hasError = true;
                                      }

                                      const viewerEmails = artWork.sendForApproval?.viewerEmails || [];
                                      const emailErrors = validateArtworkEmails(email, viewerEmails);
                                      if (Object.keys(emailErrors).length > 0) {
                                        Object.assign(newErrors, emailErrors);
                                        hasError = true;
                                      }

                                      if (!link || !String(link).trim()) {
                                        newErrors.sendForApproval_googleDriveLink = "Link is required.";
                                        hasError = true;
                                      } else if (!DRIVE_LINK.test(String(link).trim())) {
                                        newErrors.sendForApproval_googleDriveLink = DRIVE_LINK_MESSAGE;
                                        hasError = true;
                                      }

                                      if (hasError) {
                                        setErrors(newErrors);
                                        return;
                                      }

                                      setSendingLink(true);

                                      // Strict backend check before sending
                                      try {
                                        const currentNum = String(artWork?.artWorkNumber || "").trim().toUpperCase();
                                        const inputNum = String(artWorkNumber || artWork?.artWorkNumber || "").trim().toUpperCase();
                                        const isUnchanged = currentNum !== "" && inputNum === currentNum;
                                        const isRepeatJob = isUnchanged || artWork?.artWork === 'repeat';
                                        const exists = isRepeatJob ? false : await artWorkService.checkArtWorkNumberExists(artWorkNumber, id, isRepeatJob);
                                        if (exists) {
                                          setArtWorkNumberExists(true);
                                          setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
                                          setSendingLink(false);
                                          return;
                                        }
                                      } catch (err) {
                                        console.error("Uniqueness check failed", err);
                                      }

                                      try {
                                        let extractedPages = []; // Always start fresh — never reuse old pages
                                        if (!link.includes('/folders/')) {
                                          const pages = await processPdfPages(link);
                                          if (pages === null) {
                                            setSendingLink(false);
                                            return;
                                          }
                                          if (pages && pages.length > 0) {
                                            extractedPages = pages;
                                          }
                                        }
                                        const res = await artWorkService.sendGoogleDriveLinks(id, [link], artWork.sendForApproval?.designerName, email, artWorkNumber, extractedPages, viewerEmails, artWork.sendForApproval?.isAttachmentRequired);
                                        if (res.success || res.status || res._id) {
                                          showSuccess(res.message || "Artwork link generated.");
                                          setErrors({});
                                          const resById = await artWorkService.getById(id);
                                          const updated = resById.data || resById;
                                          if (updated && updated._id) {
                                            setArtWork((prev) => ({
                                              ...prev,
                                              currentVersion: updated.currentVersion || prev.currentVersion,
                                              versions: updated.versions || prev.versions,
                                              reminders: updated.reminders || prev.reminders,
                                              maxReminders: updated.maxReminders ?? prev.maxReminders,
                                              reminderLogs: updated.reminderLogs || prev.reminderLogs,
                                              cancellationLogs: updated.cancellationLogs || prev.cancellationLogs,
                                              artWorkStatus: updated.artWorkStatus || "approval_pending",
                                              correctionInformation: updated.correctionInformation || {
                                                ...prev.correctionInformation,
                                                markAsFinalRevision: false,
                                              },
                                              sendForApproval: {
                                                ...prev.sendForApproval,
                                                status: updated.sendForApproval?.status || "yes", // Always 'yes' after sending
                                                date: updated.sendForApproval?.date || prev.sendForApproval?.date,
                                                googleDriveLinks: updated.sendForApproval?.googleDriveLinks || prev.sendForApproval?.googleDriveLinks || [],
                                                viewerEmails: updated.sendForApproval?.viewerEmails || prev.sendForApproval?.viewerEmails || []
                                              }
                                            }));
                                          }
                                        } else {
                                          showError(res.message || "Failed to send link.");
                                        }
                                      } catch (err) {
                                        const errData = err.data || {};
                                        const errMsg = errData.message || err.message || "";
                                        const errMsgLower = errMsg.toLowerCase();
                                        if (errData.errorFields && Array.isArray(errData.errorFields) && errData.errorFields.length > 0) {
                                          const newFieldErrors = {};
                                          errData.errorFields.forEach((ef) => {
                                            newFieldErrors[ef.field] = ef.message;
                                          });
                                          setErrors((prev) => {
                                            const next = { ...prev };
                                            delete next.sendForApproval_email;
                                            Object.keys(next).forEach((key) => {
                                              if (key.startsWith("sendForApproval_viewerEmail_")) {
                                                delete next[key];
                                              }
                                            });
                                            return { ...next, ...newFieldErrors };
                                          });
                                        } else if (errMsgLower.includes("already exists")) {
                                          setArtWorkNumberExists(true);
                                          setErrors((prev) => ({ ...prev, artWorkNumber: "Artwork Number already exists." }));
                                        } else if (errMsgLower.includes("403") || errMsgLower.includes("forbidden") || errMsgLower.includes("restricted")) {
                                          setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "The shared link is restricted. Please use another link." }));
                                        } else if (errMsgLower.includes("google drive") || errMsgLower.includes("valid") || errMsgLower.includes("link")) {
                                          setErrors((prev) => ({ ...prev, sendForApproval_googleDriveLink: "Please enter a valid Google Drive file or folder link before sending the artwork to the client." }));
                                        } else {
                                          showError(errMsg || "An error occurred.");
                                        }
                                      } finally {
                                        setSendingLink(false);
                                      }
                                    }}
                                    isLoading={sendingLink || processingPdf}
                                    loadingText="Sending"
                                    minW="100px"
                                  >
                                    Send to Client
                                  </Button>
                                </Tooltip>
                                {artWork.sendForApproval?.googleDriveLink?.includes("/folders/") && (
                                  <Button
                                    colorScheme="teal"
                                    size="sm"
                                    variant="outline"
                                    onClick={syncFolderLinks}
                                    isLoading={sendingLink}
                                  >
                                    Sync Folder
                                  </Button>
                                )}
                              </HStack>
                            </>
                          )}
                        </HStack>
                        {errors.sendForApproval_googleDriveLink && (
                          <FormErrorMessage>
                            {errors.sendForApproval_googleDriveLink}
                          </FormErrorMessage>
                        )}
                      </FormControl>
                    </GridItem>
                  )}
                </Grid>
              </>
            )}
          </VStack>
        </SectionLayout>

        {artWork.versions?.length > 0 && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              Version History & Client Feedback
            </Text>
            <Box overflowX="auto" bg="white" borderRadius="md" shadow="sm" border="1px solid" borderColor="gray.200" p={2}>
              <Table size="sm" variant="simple">
                <Thead bg="gray.50">
                  <Tr>
                    <Th>Ver</Th>
                    <Th>Action Date</Th>
                    <Th>Action By</Th>
                    <Th textAlign="center" w="50px">Info</Th>
                    <Th>Pending With</Th>
                    <Th>Status / Decision</Th>
                    <Th>Notes</Th>
                    <Th>Annotations</Th>
                    <Th>Client File</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {artWork.versions.map((v, index) => {
                    const isClientDecisionMade = v.kind !== "internal" && v.clientDecision && !["Pending", "pending", ""].includes(v.clientDecision) && !v.clientDecision.startsWith("Reminder #");
                    // Approved here, never sent: no client saw or decided it
                    const isInternal = v.kind === "internal";
                    const isSent = !!v.sentAt && !isInternal;

                    if (!isSent && !isClientDecisionMade && !isInternal) return null;

                    const sameVersionIndices = artWork.versions
                      .map((ver, i) => ({ ver, i }))
                      .filter(item => item.ver.versionNumber === v.versionNumber && (!!item.ver.sentAt || (item.ver.clientDecision && !["Pending", "pending", ""].includes(item.ver.clientDecision) && !item.ver.clientDecision.startsWith("Reminder #"))))
                      .map(item => item.i);

                    let versionDisplay = `V${v.versionNumber}`;
                    if (sameVersionIndices.length > 1) {
                      if (index === sameVersionIndices[sameVersionIndices.length - 1]) {
                        versionDisplay = `V${v.versionNumber} (New)`;
                      } else {
                        versionDisplay = `V${v.versionNumber} (Old)`;
                      }
                    }

                    const pageCount = v.artworkPages?.length || 0;
                    const clientPageCount = v.clientAnnotations?.length || 0;
                    const isRejectedDecision = v.clientDecision === "Reject" || v.clientDecision === "Rejected";
                    const isApprovedDecision = v.clientDecision === "Approve" || v.clientDecision === "Approved"; // CHANGED
                    const displayClientDecision = isApprovedDecision ? "Approved" : isRejectedDecision ? "Rejected" : v.clientDecision; // CHANGED
                    const viewers = (v.approvalTokens || [])
                      .filter((t) => {
                        if (t.recipientType !== "viewer") return false;
                        if (t.isReminderOnly || t.forReminder) return false;
                        if (Array.isArray(v.initialViewerEmails)) {
                          return v.initialViewerEmails
                            .map((e) => String(e).toLowerCase().trim())
                            .includes(String(t.recipientEmail).toLowerCase().trim());
                        }
                        // If earlier reminder logs exist and this viewer wasn't in Reminder 1, it was added in a later reminder
                        const earlyRemLogs = (artWork.reminderLogs || []).filter(
                          (rl) => rl.versionNumber === v.versionNumber && rl.reminderNumber === 1
                        );
                        if (earlyRemLogs.length > 0) {
                          const wasInRem1 = (earlyRemLogs[0].recipients || []).some(
                            (r) => String(r).toLowerCase().trim() === String(t.recipientEmail).toLowerCase().trim()
                          );
                          if (!wasInRem1) return false;
                        }
                        return true;
                      })
                      .map((t) => t.recipientEmail);
                    const hasViewers = viewers.length > 0;

                    const actionRows = [];

                    if (isInternal) {
                      actionRows.push({
                        timestamp: v.sentAt ? new Date(v.sentAt).getTime() : 0,
                        priority: 1,
                        element: (
                          <Tr key={`internal-${v._id || index}`}>
                            <Td fontWeight="bold">{versionDisplay}</Td>
                            <Td>{formatDateTimeForDisplay(v.sentAt)}</Td>
                            <Td>{getDesignerDisplayName(v.actualDesignerName || v.designerName)}</Td>
                            <Td />
                            <Td><Badge variant="subtle">Completed</Badge></Td>
                            <Td><Badge colorScheme="green" variant="subtle" data-testid="artwork-approved-internally">Approved internally</Badge></Td>
                            <Td>-</Td>
                            <Td>-</Td>
                            <Td>-</Td>
                          </Tr>
                        ),
                      });
                    }

                    // 1. Sent to Client Row
                    if (isSent) {
                      actionRows.push({
                        timestamp: v.sentAt ? new Date(v.sentAt).getTime() : 0,
                        priority: 1,
                        element: (
                          <Tr key={`sent-${v._id || index}`}>
                            <Td fontWeight="bold">{versionDisplay}</Td>
                            <Td>{formatDateTimeForDisplay(v.sentAt)}</Td>
                            <Td>{getDesignerDisplayName(v.actualDesignerName || v.designerName)}</Td>
                            <Td textAlign="center">
                              <Tooltip label={hasViewers ? "View viewer emails" : "No viewers registered"}>
                                <IconButton
                                  aria-label="Viewer info"
                                  icon={<InfoOutlineIcon />}
                                  size="xs"
                                  colorScheme={hasViewers ? "blue" : "gray"}
                                  variant="ghost"
                                  isDisabled={!hasViewers}
                                  onClick={() => {
                                    setSelectedViewerEmails(viewers);
                                    setSelectedViewerVersion(v.versionNumber);
                                    onViewerModalOpen();
                                  }}
                                />
                              </Tooltip>
                            </Td>
                            <Td>
                              <Badge
                                colorScheme="blue"
                                variant="subtle"
                              >
                                Client
                              </Badge>
                            </Td>
                            <Td>
                              <Box
                                px={2}
                                py={1}
                                borderRadius="md"
                                fontSize="xs"
                                fontWeight="bold"
                                bg="blue.100"
                                color="blue.700"
                                textAlign="center"
                              >
                                Sent to Client
                              </Box>
                            </Td>
                            <Td>-</Td>
                            <Td>
                              {(v.artworkImage || artWork.artworkImage) ? (
                                <Button
                                  size="xs"
                                  colorScheme="blue"
                                  variant="ghost"
                                  onClick={() => window.open(`/admin/production/art-work/preview/${id}?version=${v.versionNumber}&entryId=${v._id}&token=${v.approvalToken || ''}&viewMode=designer`, "_blank")}
                                >
                                  {pageCount > 1 ? `View (${pageCount} Pages)` : "View"}
                                </Button>
                              ) : v.googleDriveLink && !v.googleDriveLink.includes('/folders/') ? (
                                <Button
                                  size="xs"
                                  colorScheme="blue"
                                  variant="ghost"
                                  onClick={() => window.open(`/admin/production/art-work/preview/${id}?version=${v.versionNumber}&entryId=${v._id}&token=${v.approvalToken || ''}&viewMode=designer`, "_blank")}
                                >
                                  {pageCount > 1 ? `View (${pageCount} Pages)` : "View"}
                                </Button>
                              ) : "-"}
                            </Td>
                            <Td>-</Td>
                          </Tr>
                        )
                      });
                    }

                    // 2. Reminder Logs Rows for this Version Entry
                    const currentVerSentAt = v.sentAt ? new Date(v.sentAt).getTime() : 0;
                    const nextVer = artWork.versions.slice(index + 1).find(nextV => nextV.versionNumber === v.versionNumber && nextV.sentAt);
                    const nextVerSentAt = nextVer ? new Date(nextVer.sentAt).getTime() : Infinity;

                    (artWork.reminderLogs || [])
                      .filter((remLog) => {
                        if (remLog.versionNumber !== v.versionNumber) return false;
                        const remTime = remLog.sentAt ? new Date(remLog.sentAt).getTime() : 0;
                        if (sameVersionIndices.length > 1) {
                          return remTime >= currentVerSentAt && remTime < nextVerSentAt;
                        }
                        return true;
                      })
                      .forEach((remLog, remIndex) => {
                        const remRecipients = remLog.recipients || [];
                        const clientEmails = [
                          artWork.sendForApproval?.email,
                          artWork.client?.email,
                        ].filter(Boolean).map((e) => String(e).toLowerCase().trim());
                        const clientTokens = (v.approvalTokens || [])
                          .filter((t) => t.recipientType === "client" || t.recipientType === "artwork")
                          .map((t) => String(t.recipientEmail || "").toLowerCase().trim());
                        const allClientEmails = Array.from(new Set([...clientEmails, ...clientTokens]));

                        // Show strictly the viewer emails sent for THIS specific reminder
                        const reminderSpecificViewers = remRecipients.filter((r) => {
                          const rLower = String(r || "").toLowerCase().trim();
                          return !allClientEmails.includes(rLower);
                        });
                        const hasReminderViewers = reminderSpecificViewers.length > 0;
                        const reminderDesigner =
                          remLog.designerName ||
                          remLog.actualDesignerName ||
                          (remLog.reminderNumber === artWork.maxReminders && artWork.sendForApproval?.designerName ? artWork.sendForApproval.designerName : null) ||
                          v.actualDesignerName ||
                          v.designerName ||
                          remLog.sentBy;

                        actionRows.push({
                          timestamp: remLog.sentAt ? new Date(remLog.sentAt).getTime() : 0,
                          priority: 2,
                          element: (
                            <Tr key={`rem-${remLog._id || remIndex}`} bg="purple.50">
                              <Td fontWeight="bold">{versionDisplay} - Reminder #{remLog.reminderNumber}</Td>
                              <Td>{formatDateTimeForDisplay(remLog.sentAt)}</Td>
                              <Td>{getDesignerDisplayName(reminderDesigner)}</Td>
                              <Td textAlign="center">
                                <Tooltip label={hasReminderViewers ? "View viewer emails" : "No viewers registered"}>
                                  <IconButton
                                    aria-label="Viewer info"
                                    icon={<InfoOutlineIcon />}
                                    size="xs"
                                    colorScheme={hasReminderViewers ? "blue" : "gray"}
                                    variant="ghost"
                                    isDisabled={!hasReminderViewers}
                                    onClick={() => {
                                      setSelectedViewerEmails(reminderSpecificViewers);
                                      setSelectedViewerVersion(`Version ${remLog.versionNumber} - Reminder #${remLog.reminderNumber}`);
                                      onViewerModalOpen();
                                    }}
                                  />
                                </Tooltip>
                              </Td>
                              <Td>
                                <Badge colorScheme="purple" variant="subtle">Client</Badge>
                              </Td>
                              <Td>
                                <Box
                                  px={2}
                                  py={1}
                                  borderRadius="md"
                                  fontSize="xs"
                                  fontWeight="bold"
                                  bg="purple.100"
                                  color="purple.700"
                                  textAlign="center"
                                >
                                  Reminder #{remLog.reminderNumber} Sent
                                </Box>
                              </Td>
                              <Td>-</Td>
                              <Td>-</Td>
                              <Td>-</Td>
                            </Tr>
                          )
                        });
                      });

                    // 3. Client Decision Row (if made)
                    if (isClientDecisionMade) {
                      actionRows.push({
                        timestamp: v.decisionAt ? new Date(v.decisionAt).getTime() : 0,
                        priority: 3,
                        element: (
                          <Tr key={`decision-${v._id || index}`} bg="gray.50">
                            <Td fontWeight="bold">{versionDisplay}</Td>
                            <Td>{v.decisionAt ? formatDateTimeForDisplay(v.decisionAt) : "-"}</Td>
                            <Td>{v.clientName || artWork.clientLabel || "Client"}</Td>
                            <Td textAlign="center">
                              <Tooltip label={hasViewers ? "View viewer emails" : "No viewers registered"}>
                                <IconButton
                                  aria-label="Viewer info"
                                  icon={<InfoOutlineIcon />}
                                  size="xs"
                                  colorScheme={hasViewers ? "blue" : "gray"}
                                  variant="ghost"
                                  isDisabled={!hasViewers}
                                  onClick={() => {
                                    setSelectedViewerEmails(viewers);
                                    setSelectedViewerVersion(v.versionNumber);
                                    onViewerModalOpen();
                                  }}
                                />
                              </Tooltip>
                            </Td>
                            <Td>
                              <Badge
                                colorScheme={
                                  (v.clientDecision === "Need Correction" || isRejectedDecision) ? "orange" : "gray"
                                }
                                variant="subtle"
                              >
                                {(v.clientDecision === "Need Correction" || isRejectedDecision) ? "Designer" : "Completed"}
                              </Badge>
                            </Td>
                            <Td>
                              <Box
                                px={2}
                                py={1}
                                borderRadius="md"
                                fontSize="xs"
                                fontWeight="bold"
                                bg={
                                  isApprovedDecision ? "green.100" :
                                    v.clientDecision === "Need Correction" ? "orange.100" :
                                      isRejectedDecision ? "red.100" : "gray.100"
                                }
                                color={
                                  isApprovedDecision ? "green.700" :
                                    v.clientDecision === "Need Correction" ? "orange.700" :
                                      isRejectedDecision ? "red.700" : "gray.700"
                                }
                                textAlign="center"
                              >
                                {displayClientDecision}
                              </Box>
                            </Td>
                            <Td maxW="200px" isTruncated>{v.clientNotes || "-"}</Td>
                            <Td>
                              {v.clientAnnotations && Array.isArray(v.clientAnnotations) && v.clientAnnotations.length > 0 ? (
                                <Button
                                  size="xs"
                                  colorScheme="blue"
                                  variant="ghost"
                                  onClick={() => window.open(`/admin/production/art-work/preview/${id}?version=${v.versionNumber}&entryId=${v._id}&image=0&token=${v.approvalToken || ''}`, "_blank")}
                                >
                                  {clientPageCount > 1 ? `View (${clientPageCount} Pages)` : "View"}
                                </Button>
                              ) : "-"}
                            </Td>
                            <Td>
                              {v.clientAttachments && Array.isArray(v.clientAttachments) && v.clientAttachments.length > 0 ? (
                                <Button
                                  size="xs"
                                  colorScheme="teal"
                                  variant="solid"
                                  fontSize="10px"
                                  px={2}
                                  py={1}
                                  h="auto"
                                  onClick={() => {
                                    const fileUrl = v.clientAttachments[0];
                                    const fullUrl = /^https?:\/\//i.test(fileUrl) ? fileUrl : `${PUBLIC_API_BASE_URL}${fileUrl}`;
                                    window.open(fullUrl, "_blank");
                                  }}
                                >
                                  View File ({v.clientAttachments.length})
                                </Button>
                              ) : "-"}
                            </Td>
                          </Tr>
                        )
                      });
                    }

                    // Sort rows chronologically by Action Date & Time
                    actionRows.sort((a, b) => {
                      if (a.timestamp !== b.timestamp) {
                        return a.timestamp - b.timestamp;
                      }
                      return a.priority - b.priority;
                    });

                    return (
                      <Fragment key={v._id || index}>
                        {actionRows.map(row => row.element)}
                      </Fragment>
                    );
                  })}
                </Tbody>
              </Table>
            </Box>
          </>
        )}

        {artWork.cancellationLogs?.length > 0 && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              Approval Cancellation Logs
            </Text>
            <Box overflowX="auto" bg="white" borderRadius="md" shadow="sm" border="1px solid" borderColor="gray.200" p={2}>
              <Table size="sm" variant="simple">
                <Thead bg="gray.50">
                  <Tr>
                    <Th>Date & Time</Th>
                    <Th>Cancelled By</Th>
                    <Th>Status Transition</Th>
                    <Th>Reasons</Th>
                    <Th>Other Reason</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {artWork.cancellationLogs.map((log, index) => {
                    const isFromApproved = log.previousStatus === "approved" || log.newStatus === "approval_pending";
                    const isFromApprovalPending = log.previousStatus === "approval_pending" || log.newStatus === "pending";

                    return (
                      <Tr key={log._id || index}>
                        <Td fontSize="xs" whiteSpace="nowrap">
                          {log.cancelledAt ? formatDateTimeForDisplay(log.cancelledAt) : "-"}
                        </Td>
                        <Td fontSize="xs" fontWeight="medium">
                          {log.cancelledBy?.name || log.cancelledBy?.email || "Unknown"}
                        </Td>
                        <Td>
                          {isFromApproved ? (
                            <HStack spacing={1}>
                              <Badge colorScheme="teal" fontSize="xs">Approved</Badge>
                              <Text as="span" fontSize="xs" fontWeight="bold" color="gray.500">→</Text>
                              <Badge colorScheme="purple" fontSize="xs">Approval Pending</Badge>
                            </HStack>
                          ) : isFromApprovalPending ? (
                            <HStack spacing={1}>
                              <Badge colorScheme="purple" fontSize="xs">Approval Pending</Badge>
                              <Text as="span" fontSize="xs" fontWeight="bold" color="gray.500">→</Text>
                              <Badge colorScheme="yellow" fontSize="xs">Pending</Badge>
                            </HStack>
                          ) : (
                            <HStack spacing={1}>
                              <Badge colorScheme="gray" fontSize="xs" textTransform="capitalize">
                                {log.previousStatus?.replace("_", " ") || "Previous"}
                              </Badge>
                              <Text as="span" fontSize="xs" fontWeight="bold" color="gray.500">→</Text>
                              <Badge colorScheme="blue" fontSize="xs" textTransform="capitalize">
                                {log.newStatus?.replace("_", " ") || "New"}
                              </Badge>
                            </HStack>
                          )}
                        </Td>
                        <Td>
                          <Flex wrap="wrap" gap={1}>
                            {(log.reasons || []).map((r, rIdx) => (
                              <Badge key={rIdx} colorScheme="red" variant="subtle" fontSize="xs">
                                {r}
                              </Badge>
                            ))}
                          </Flex>
                        </Td>
                        <Td fontSize="xs" maxW="300px" whiteSpace="normal" wordBreak="break-word">
                          {log.otherReason || "-"}
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
            </Box>
          </>
        )}

        {artWork.sendForApproval?.status === "no" && (
          <>
            {SHOW_CORRECTION_INFORMATION && (
              <>
                <Divider mt={4} mb={0} />
                <Text
                  fontSize="md"
                  fontWeight="bold"
                  color={"#4C585B"}
                  mt={2}
                  mb={2}
                >
                  Correction Information
                </Text>

                <SectionLayout>
                  {/* Correction Required Radio */}
                  <FormControl>
                    <CustomFormLabel>Correction Required</CustomFormLabel>
                    <RadioGroup
                      value={
                        artWork.correctionInformation?.correctionRequire || "no"
                      }
                      size={"sm"}
                      onChange={(value) => {
                        setArtWork((prev) => {
                          const current = ensureCorrectionInfo(prev.correctionInformation);
                          const shouldAddInitialEntry =
                            value === "yes" &&
                            (!current.information || current.information.length === 0);

                          return {
                            ...prev,
                            correctionInformation: {
                              ...current,
                              correctionRequire: value,
                              markAsFinalRevision: value === "no" ? false : current.markAsFinalRevision,
                              receivedApprovalDate: value === "no" ? "" : current.receivedApprovalDate,
                              receivedDesinerName: value === "no" ? "" : current.receivedDesinerName,
                              information: shouldAddInitialEntry
                                ? [
                                  {
                                    date: "",
                                    designerName: "",
                                    revisionNo: "",
                                    reason: "",
                                  },
                                ]
                                : value === "no"
                                  ? []
                                  : current.information,
                            },
                          };
                        });

                        // Clear related errors
                        setErrors((prev) => {
                          const next = { ...prev };
                          delete next.correctionInformation_information;
                          delete next.correctionInformation_receivedApprovalDate;
                          delete next.correctionInformation_receivedDesinerName;
                          delete next.markAsFinalRevision;
                          return next;
                        });
                      }}
                      name="correctionRequire"
                    >
                      <Stack spacing={4} direction="row" color={"#4C585B"}>
                        <Radio value="yes" isDisabled={effectiveIsReadOnly}>Yes</Radio>
                        <Radio value="no" isDisabled={effectiveIsReadOnly}>No</Radio>
                      </Stack>
                    </RadioGroup>
                  </FormControl>
                </SectionLayout>

                <SectionLayout>
                  {artWork.correctionInformation?.correctionRequire === "yes" && (
                    <Stack direction="column" spacing={4} mt={4} w="100%">
                      {(artWork.correctionInformation?.information || []).map((info, index) => (
                        <Stack
                          key={index}
                          direction={{ base: "column", md: "row" }}
                          spacing={4}
                          w="100%"
                          alignItems="flex-start"
                        >
                          {/* DateTime */}
                          <FormControl
                            isRequired
                            isInvalid={
                              errors?.correctionInformation_information?.[index]
                                ?.date
                            }
                            w={{ base: "100%", md: "20%" }}
                          >
                            <CustomFormLabel>Date & Time</CustomFormLabel>
                            <CustomDateTimePicker
                              value={info.date || ""}
                              onChange={(val) => updateCorrectionRow(index, "date", val)}
                              minDate={maxIsoDate(
                                index > 0
                                  ? (artWork.correctionInformation?.information?.[index - 1]?.date || null)
                                  : null
                              )}
                              isDisabled={effectiveIsReadOnly}
                              isReadOnly={effectiveIsReadOnly}
                              placeholder="DD/MM/YYYY HH:MM"
                            />
                            <FormErrorMessage>
                              {
                                errors?.correctionInformation_information?.[index]
                                  ?.date
                              }
                            </FormErrorMessage>
                          </FormControl>

                          {/* Designer Name */}
                          <FormControl
                            isRequired
                            isInvalid={
                              errors?.correctionInformation_information?.[index]
                                ?.designerName
                            }
                            w={{ base: "100%", md: "20%" }}
                          >
                            <CustomFormLabel>Designer Name</CustomFormLabel>
                            <CustomSelect isLoading={dropdownsLoading}
                              placeholder="Select Designer Name"
                              noOptionsMessage={DESIGNER_EMPTY}
                              value={info.designerName || ""}
                              isReadOnly={effectiveIsReadOnly}
                              onChange={(e) => {
                                updateCorrectionRow(
                                  index,
                                  "designerName",
                                  e.target.value
                                );
                              }}
                            >
                              {users.map((user) => (
                                <option key={user._id} value={user._id}>
                                  {user.name}
                                </option>
                              ))}
                            </CustomSelect>
                            <FormErrorMessage>
                              {
                                errors?.correctionInformation_information?.[index]
                                  ?.designerName
                              }
                            </FormErrorMessage>
                          </FormControl>

                          {/* Revision No */}
                          <FormControl w={{ base: "100%", md: "15%" }}>
                            <CustomFormLabel>Revision No.</CustomFormLabel>
                            <CustomInput
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              placeholder="Revision No."
                              value={info.revisionNo || ""}
                              type="number"
                              onChange={(e) => {
                                // Allow only integers
                                const val = e.target.value.replace(/[^0-9]/g, "");
                                if (val.length <= 10) {
                                  updateCorrectionRow(index, "revisionNo", val);
                                }
                              }}
                              isReadOnly={effectiveIsReadOnly}
                            />
                          </FormControl>

                          {/* Reason */}
                          <FormControl
                            isRequired
                            isInvalid={
                              errors?.correctionInformation_information?.[index]
                                ?.reason
                            }
                            w={{ base: "100%", md: "40%" }}
                          >
                            <CustomFormLabel>Reason</CustomFormLabel>
                            <CustomMultiSelect isLoading={dropdownsLoading}
                              placeholder="Select Reason"
                              options={REASON_OPTIONS}
                              value={
                                info.reason
                                  ? info.reason.split(", ").filter(Boolean)
                                  : []
                              }
                              isReadOnly={effectiveIsReadOnly}
                              onChange={(selected) => {
                                // Now "Other" can be selected alongside other reasons.
                                // Simply join the selected array.
                                const nextString = selected.join(", ");
                                const updates = { reason: nextString };

                                // A reason needing a note DESELECTED: clear the custom text
                                if (!selected.some(reasonNoteNeeded)) {
                                  updates.otherReason = "";
                                }

                                updateCorrectionRow(index, updates);

                                // Clear error for this row's reason
                                if (errors?.correctionInformation_information?.[index]?.reason) {
                                  setErrors((prev) => {
                                    const next = { ...prev };
                                    if (next.correctionInformation_information?.[index]) {
                                      const rowErrors = { ...next.correctionInformation_information[index] };
                                      delete rowErrors.reason;
                                      const infoErrors = [...next.correctionInformation_information];
                                      infoErrors[index] = rowErrors;
                                      next.correctionInformation_information = infoErrors;
                                    }
                                    return next;
                                  });
                                }
                              }}
                            />
                            <Box>
                              {info.reason && info.reason.split(", ").some(reasonNoteNeeded) ? (
                                <Box mt={2}>
                                  <CustomInput
                                    as="textarea"
                                    placeholder="Type the reason..."
                                    maxLength={100}
                                    value={info.otherReason || ""}
                                    style={{ height: "3rem", fontSize: "0.75rem" }}
                                    onChange={(e) => {
                                      updateCorrectionRow(
                                        index,
                                        "otherReason",
                                        e.target.value
                                      );
                                    }}
                                    isReadOnly={effectiveIsReadOnly}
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

                          {/* Add/Remove Buttons */}
                          {artWork.correctionInformation?.markAsFinalRevision !==
                            true &&
                            !effectiveIsReadOnly && (
                              <Flex
                                direction="row"
                                alignItems="center"
                                gap={2}
                                pt={{ base: 0, md: 0 }}
                              >
                                {/* Show Add button only on last row */}
                                {index ===
                                  artWork.correctionInformation.information.length -
                                  1 && (
                                    <Button
                                      size="sm"
                                      onClick={() => addCorrectionRow()}
                                      background={"#1BC5BD"}
                                      color={"white"}
                                    >
                                      +
                                    </Button>
                                  )}

                                {/* Show remove if more than one row */}
                                {artWork.correctionInformation.information.length >
                                  1 && (
                                    <Button
                                      size={"sm"}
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
                  )}
                </SectionLayout>
              </>
            )}

            <FormControl isRequired isInvalid={errors.markAsFinalRevision}>
              <Checkbox
                color={"#4C585B"}
                mt={4}
                mb={4}
                size="sm"
                isChecked={
                  artWork.correctionInformation?.markAsFinalRevision || false
                }
                isDisabled={effectiveIsReadOnly}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !effectiveIsReadOnly) {
                    e.preventDefault();
                    e.target.click();
                  }
                }}
                onChange={(e) => {
                  const isChecked = e.target.checked;
                  setArtWork((prev) => {
                    const current = ensureCorrectionInfo(prev.correctionInformation);
                    return {
                      ...prev,
                      artWorkStatus: isChecked ? "approved" : prev.artWorkStatus,
                      status: isChecked ? "1" : prev.status,
                      // Reset artworkImage when unchecking
                      artworkImage: isChecked ? prev.artworkImage : "",
                      correctionInformation: {
                        ...current,
                        markAsFinalRevision: isChecked,
                        // if marking final, ensure correctionRequire is yes if there are corrections
                        correctionRequire:
                          current.information.length > 0
                            ? "yes"
                            : current.correctionRequire,
                        receivedApprovalDate: isChecked ? current.receivedApprovalDate : "",
                        receivedDesinerName: isChecked ? current.receivedDesinerName : "",
                      },
                    };
                  });

                  // Clear related errors when toggled
                  setErrors((prev) => {
                    const next = { ...prev };
                    delete next.markAsFinalRevision;
                    if (!isChecked) {
                      delete next.artworkImage;
                      delete next.correctionInformation_receivedApprovalDate;
                      delete next.correctionInformation_receivedDesinerName;
                    }
                    return next;
                  });
                }}
              >
                Mark As Final Revision
              </Checkbox>
              {errors.markAsFinalRevision && (
                <FormErrorMessage mt={-2} mb={4}>
                  {errors.markAsFinalRevision}
                </FormErrorMessage>
              )}
            </FormControl>
            <SectionLayout>
              <SimpleGrid
                columns={{ base: 1, sm: 2, md: 3 }}
                spacing={4}
                w="100%"
              >
                {artWork.correctionInformation?.markAsFinalRevision ===
                  true && (
                    <>
                      {SHOW_CORRECTION_INFORMATION && (
                        <>
                          <FormControl
                            isRequired
                            isInvalid={
                              errors.correctionInformation_receivedApprovalDate
                            }
                          >
                            <CustomFormLabel>Received Approval Date & Time</CustomFormLabel>
                            <CustomDateTimePicker
                              value={artWork.correctionInformation?.receivedApprovalDate || ""}
                              onChange={(val) =>
                                setArtWork((prev) => ({
                                  ...prev,
                                  correctionInformation: {
                                    ...prev.correctionInformation,
                                    receivedApprovalDate: val,
                                  },
                                }))
                              }
                              minDate={minReceivedApprovalDate}
                              isDisabled={effectiveIsReadOnly}
                              isReadOnly={effectiveIsReadOnly}
                              placeholder="DD/MM/YYYY HH:MM"
                            />
                            {errors.correctionInformation_receivedApprovalDate && (
                              <FormErrorMessage>
                                {errors.correctionInformation_receivedApprovalDate}
                              </FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl
                            isRequired
                            isInvalid={
                              errors.correctionInformation_receivedDesinerName
                            }
                          >
                            <CustomFormLabel>Designer Name</CustomFormLabel>
                            <CustomSelect isLoading={dropdownsLoading}
                              placeholder="Select Designer Name"
                              noOptionsMessage={DESIGNER_EMPTY}
                              value={
                                artWork.correctionInformation?.receivedDesinerName ||
                                ""
                              }
                              isReadOnly={effectiveIsReadOnly}
                              onChange={(e) => {
                                const value = e.target.value;

                                setArtWork({
                                  ...artWork,
                                  correctionInformation: {
                                    ...artWork.correctionInformation,
                                    receivedDesinerName: value,
                                  },
                                });
                              }}
                            >
                              {users.map((user) => (
                                <option key={user._id} value={user._id}>
                                  {user.name}
                                </option>
                              ))}
                            </CustomSelect>
                            {errors.correctionInformation_receivedDesinerName && (
                              <FormErrorMessage>
                                {errors.correctionInformation_receivedDesinerName}
                              </FormErrorMessage>
                            )}
                          </FormControl>
                        </>
                      )}

                      {/* ---- Artwork Image Upload (Required) ---- */}
                      <FormControl isRequired isInvalid={errors.artworkImage}>
                        <CustomFormLabel>Artwork Image</CustomFormLabel>
                        <HStack spacing={2} align="center">
                          <Box
                            w="80px"
                            h="60px"
                            border="1px solid #CBD5E0"
                            borderRadius="md"
                            overflow="hidden"
                            cursor={artWork.artworkImage ? "pointer" : "copy"}
                            onClick={() => {
                              if (artWork.artworkImage) {
                                onImageOpen();
                                return;
                              }
                              if (effectiveIsReadOnly) return;
                              document.getElementById("artworkImageInput")?.click();
                            }}
                            bg="gray.50"
                            title={artWork.artworkImage ? "Click to preview" : "Click to select image"}
                          >
                            <Image
                              src={artworkSrc || noImage}
                              fallbackSrc={noImage}
                              alt="Artwork Image"
                              objectFit="cover"
                              w="100%"
                              h="100%"
                            />
                          </Box>
                          {!effectiveIsReadOnly && (
                            <HStack spacing={1}>
                              {artWork.artworkImage && (
                                <Button
                                  size="xs"
                                  onClick={() => document.getElementById("artworkImageInput")?.click()}
                                  colorScheme="blue"
                                  variant="outline"
                                  fontSize="0.75rem"
                                  p={2}
                                  height="1.5rem"
                                >
                                  Change
                                </Button>
                              )}
                              {artWork.artworkImage && (
                                <IconButton
                                  aria-label="Remove"
                                  icon={<DeleteIcon />}
                                  size="xs"
                                  colorScheme="red"
                                  variant="ghost"
                                  h="1.5rem"
                                  minW="1.5rem"
                                  onClick={() => {
                                    setArtWork({ ...artWork, artworkImage: "" });
                                    const fileInput = document.getElementById("artworkImageInput");
                                    if (fileInput) fileInput.value = "";
                                  }}
                                />
                              )}
                            </HStack>
                          )}
                        </HStack>
                        <Text fontSize="10px" color="gray.500" mt={1}>
                          Image size must be less than 2MB.
                        </Text>
                        <Input
                          id="artworkImageInput"
                          type="file"
                          accept="image/*"
                          display="none"
                          onChange={async (e) => {
                            const file = e.target.files[0];
                            if (!file) return;
                            // The refusals are said under the field (red), not as a toast; "accept" only steers the picker, it does not stop a text file
                            if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
                              setErrors((prev) => ({ ...prev, artworkImage: "Choose an image file (JPG, PNG, WebP or GIF)." }));
                              e.target.value = null;
                              return;
                            }
                            if (file.size > 2 * 1024 * 1024) {
                              setErrors((prev) => ({ ...prev, artworkImage: "Image size must be less than 2MB." }));
                              e.target.value = null;
                              return;
                            }
                            try {
                              const uploaded = await fileUpload(file, "artWork");
                              setArtWork((prev) => ({ ...prev, artworkImage: uploaded[0] }));
                              setErrors((prev) => { const next = { ...prev }; delete next.artworkImage; return next; });
                            } catch (err) {
                              console.error("Error uploading artwork image", err);
                              showError("Upload failed", err?.message || "Failed to upload image.");
                            }
                            e.target.value = null;
                          }}
                        />
                        {errors.artworkImage && (
                          <FormErrorMessage>{errors.artworkImage}</FormErrorMessage>
                        )}
                      </FormControl>
                    </>
                  )}
              </SimpleGrid>
            </SectionLayout>
          </>
        )}

        {/* Show Received Approval Date & Designer for migrated/legacy data (regardless of sendForApproval status) */}
        {artWork.correctionInformation?.markAsFinalRevision === true && (
          <SectionLayout mt={4}>
            <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4} w="100%">
              <FormControl>
                <CustomFormLabel>Received Approval Date & Time</CustomFormLabel>
                <Box sx={inputStyle(true)}>
                  {artWork.correctionInformation?.receivedApprovalDate
                    ? formatDateTimeForDisplay(artWork.correctionInformation.receivedApprovalDate)
                    : "-"}
                </Box>
              </FormControl>
              <FormControl>
                <CustomFormLabel>Designer Name</CustomFormLabel>
                <Box sx={inputStyle(true)}>
                  {getDesignerDisplayName(artWork.correctionInformation?.receivedDesinerName)}
                </Box>
              </FormControl>
            </SimpleGrid>
          </SectionLayout>
        )}


        <Divider mt={4} mb={2} />
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4} w="100%">
            <FormControl>
              <CustomFormLabel>Extra Notes</CustomFormLabel>
              <CustomInput
                style={{ height: "3rem", fontSize: "0.75rem" }}
                placeholder="Enter Extra Notes"
                as={"textarea"}
                value={artWork.extraNotes || ""}
                maxLength={200}
                isReadOnly={effectiveIsReadOnly}
                onChange={(e) => {
                  const value = e.target.value;

                  setArtWork({
                    ...artWork,
                    extraNotes: value,
                  });
                }}
              />
            </FormControl>
            <FormControl>
              <CustomFormLabel>Comment</CustomFormLabel>
              <CustomInput
                style={{ height: "3rem", fontSize: "0.75rem" }}
                placeholder="Enter Comment"
                as={"textarea"}
                value={artWork.comment || ""}
                maxLength={1000}
                isReadOnly={effectiveIsReadOnly}
                onChange={(e) => {
                  setArtWork({
                    ...artWork,
                    comment: e.target.value,
                  });
                }}
              />
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={artWork.createdAt}
                createdBy={artWork.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>
        <ButtonsLayout>
          {!effectiveIsReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Update Art Work
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate("/art-work")}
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

      {/* Artwork Image Preview Modal with Print */}
      <Modal isOpen={isImageOpen} onClose={() => { setZoomIdx(0); onImageClose(); }} size="full">
        <ModalOverlay />
        <ModalContent bg="gray.900" h="100vh" display="flex" flexDirection="column" overflow="hidden">
          <ModalHeader color="white">Artwork Image Preview</ModalHeader>
          <HStack position="absolute" top={3} right={3} spacing={3}>
            <Button size="sm" isDisabled={zoomIdx <= 0} onClick={() => setZoomIdx(prev => Math.max(0, prev - 1))} title="Zoom Out" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>-</Button>
            <Box color="white" fontSize="sm" fontWeight="bold" minW="46px" textAlign="center" userSelect="none">{Math.round(zoomLevels[zoomIdx] * 100)}%</Box>
            <Button size="sm" isDisabled={zoomIdx >= zoomLevels.length - 1} onClick={() => setZoomIdx(prev => Math.min(zoomLevels.length - 1, prev + 1))} title="Zoom In" variant="outline" color="white" borderColor="gray.600" _hover={{ bg: "whiteAlpha.200" }} minW="32px" p={0}>+</Button>
            <Box w="1px" h="20px" bg="gray.600" mx={1} />
            {/* <Button
              size="sm"
              colorScheme="blue"
              onClick={async () => {
                if (!artWork.artworkImage) return;
                const imageUrl = artworkSrc;
                const fileName = artWork.artworkImage.split("/").pop()?.replace(/\.[^/.]+$/, "") || "artwork";
                try {
                  const { jsPDF } = await import("jspdf");
                  const img = new Image();
                  img.crossOrigin = "anonymous";
                  img.src = imageUrl;
                  await new Promise((resolve, reject) => {
                    img.onload = resolve;
                    img.onerror = reject;
                  });

                  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
                  const pdfWidth = pdf.internal.pageSize.getWidth();
                  const pdfHeight = pdf.internal.pageSize.getHeight();

                  let width = img.width;
                  let height = img.height;
                  const ratio = width / height;

                  if (ratio > pdfWidth / pdfHeight) {
                    width = pdfWidth;
                    height = pdfWidth / ratio;
                  } else {
                    height = pdfHeight;
                    width = pdfHeight * ratio;
                  }

                  const x = (pdfWidth - width) / 2;
                  const y = (pdfHeight - height) / 2;

                  pdf.addImage(img, 'JPEG', x, y, width, height);
                  pdf.save(`${fileName}.pdf`);
                } catch (error) {
                  console.error("PDF generation failed:", error);
                  window.open(imageUrl, "_blank");
                }
              }}
            >
              PDF
            </Button> */}

            <Button
              size="sm"
              colorScheme="blue"
              onClick={() => {
                const imageUrl = artworkSrc;
                const printWindow = window.open('', '_blank');
                printWindow.document.write(`
                  <html>
                    <head><title>Artwork Image</title></head>
                    <body style="margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#000;">
                      <img src="${imageUrl}" style="max-width:100%;max-height:100vh;" onload="window.print();" />
                    </body>
                  </html>
                `);
                printWindow.document.close();
              }}
            >
              Print
            </Button>
            <IconButton
              aria-label="Close"
              icon={<CloseIcon />}
              size="sm"
              variant="ghost"
              color="white"
              _hover={{ bg: "whiteAlpha.200" }}
              onClick={() => { setZoomIdx(0); onImageClose(); }}
            />
          </HStack>
          <ModalBody
            p={0}
            flex={1}
            display="flex"
            flexDirection="column"
            alignItems="center"
            overflow="hidden"
          >
            <Box
              w="100%"
              h="100%"
              display="flex"
              flexDirection="column"
              // CHANGED: Align to center when fit-to-screen (zoomIdx === 0), but flex-start when zoomed to prevent scrolling cutoff on the left
              alignItems={zoomIdx === 0 ? "center" : "flex-start"}
              p={4}
              overflow="auto"
              userSelect="none"
              css={{
                "&::-webkit-scrollbar": { width: "10px", height: "10px" },
                "&::-webkit-scrollbar-track": { background: "rgba(255,255,255,0.05)" },
                "&::-webkit-scrollbar-thumb": { background: "rgba(255,255,255,0.2)", borderRadius: "5px" },
                "&::-webkit-scrollbar-thumb:hover": { background: "rgba(255,255,255,0.3)" }
              }}
            >
              <Box
                w={`${zoomLevels[zoomIdx] * 100}%`}
                maxW={zoomIdx === 0 ? "1100px" : "none"}
                transition="width 0.15s ease-out"
                position="relative"
              >
                <Image
                  src={artworkSrc || noImage}
                  fallbackSrc={noImage}
                  alt="Artwork Image Preview"
                  objectFit="contain"
                  w="100%"
                  h="auto"
                  display="block"
                />
              </Box>
            </Box>
          </ModalBody>

        </ModalContent>
      </Modal>

      {/* Viewer Emails Modal */}
      <Modal isOpen={isViewerModalOpen} onClose={onViewerModalClose} isCentered size="md">
        <ModalOverlay bg="blackAlpha.400" backdropFilter="blur(3px)" />
        <ModalContent borderRadius="xl" shadow="2xl" border="1px solid" borderColor="gray.100">
          <ModalHeader pb={2} borderBottom="1px solid" borderColor="gray.100" color="gray.700" fontWeight="bold">
            Viewer Emails ({String(selectedViewerVersion).startsWith("Version") ? selectedViewerVersion : `Version ${selectedViewerVersion}`})
          </ModalHeader>
          <ModalCloseButton color="gray.400" _hover={{ color: "gray.600" }} />
          <ModalBody py={5}>
            <Text fontSize="sm" color="gray.500" mb={4}>
              Below are the email addresses that received view-only access for this version:
            </Text>
            <VStack align="stretch" spacing={3} maxH="250px" overflowY="auto" pr={1} css={{
              "&::-webkit-scrollbar": { width: "5px" },
              "&::-webkit-scrollbar-track": { background: "transparent" },
              "&::-webkit-scrollbar-thumb": { background: "#cbd5e1", borderRadius: "5px" }
            }}>
              {selectedViewerEmails.map((email, idx) => (
                <Flex
                  key={idx}
                  align="center"
                  p={3}
                  bg="blue.50"
                  borderRadius="lg"
                  border="1px solid"
                  borderColor="blue.100"
                  transition="all 0.15s ease"
                  _hover={{ bg: "blue.100", transform: "translateY(-1px)" }}
                >
                  <Box color="blue.500" mr={3} display="flex" alignItems="center">
                    <InfoOutlineIcon />
                  </Box>
                  <Text fontSize="sm" fontWeight="semibold" color="blue.700" isTruncated>
                    {email}
                  </Text>
                </Flex>
              ))}
            </VStack>
          </ModalBody>
          <Box p={4} borderTop="1px solid" borderColor="gray.100" display="flex" justifyContent="flex-end">
            <Button
              size="sm"
              colorScheme="blue"
              onClick={onViewerModalClose}
              fontWeight="bold"
              px={6}
            >
              Close
            </Button>
          </Box>
        </ModalContent>
      </Modal>
    </>
  );
}
