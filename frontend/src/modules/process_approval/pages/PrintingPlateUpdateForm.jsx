import _ from "../../../utils/lodashLite";
import { useEffect, useState, useMemo, useRef } from "react";
import { useFormState } from "../../../hooks/useFormState.jsx";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { useFormData } from "../../../hooks/useFormData";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { printingPlateService, inkAndChemicalService } from "../../../api/services";
import apiClient from "../../../api/client";
import { Helmet } from "react-helmet";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Checkbox,
  HStack,
  Text,
  Flex,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Input,
  Portal,
  Box,
  InputGroup,
  InputRightElement,
  Radio,
  RadioGroup,
  Stack,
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
  Grid,
  GridItem,
  VStack,
} from "@chakra-ui/react";
import CustomVendorModel from "../../../shared/components/modals/CustomVendorModel";
import { ChevronDownIcon, CalendarIcon, DownloadIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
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
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import CustomInkAndChemical from "../../../shared/components/modals/CustomInkAndChemical";
import StatusSelect from "../../../Admin/components/StatusSelect";
import { getToday, toDisplayDate, toStateDate } from "../../../utils/dateUtils";
import { getSobIdDisplay } from "../../../utils/dataUtils";
import { useUser } from "../../../Admin/context/UserContext";


import { useLocation } from "react-router-dom";

export default function PrintingPlateForm({ id: propId, isReadOnly = false, initialEditReasons, onClose }) {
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

  const today = getToday();

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    inkAndChemicals: { endpoint: "/ink-and-chemical", params: { status: "all", limit: 50000 } },
    allUsers: { endpoint: "/user/dropdown", params: {} },
    machines: { endpoint: "/machine", params: { limit: 500 } },
  });

  const { vendors = [], inkAndChemicals = [], allUsers = [], machines = [] } = dropdowns;

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  // Handler for new vendor created successfully
  const handleNewVendorSuccess = () => {
    refetchDropdowns();
    showSuccess("Success", "Vendor created successfully");
  };

  // Filter users to only designers
  const users = useMemo(() => {
    const allDesigners = allUsers.filter((u) => u.roles?.some((r) => r.roleName === "Designer"));
    if (!isReadOnly && user && user.roles?.some((r) => r.roleName === "Designer")) {
      return allDesigners.filter((u) => u._id === user._id || u.name === user.name);
    }
    return allDesigners;
  }, [allUsers, user, isReadOnly]);

  const colorCodes = ["c", "m", "y", "k", "pantone"];

  const sanitizeSingleDigit1to9 = (value) => {
    const cleaned = String(value || "").replace(/[^1-9]/g, "");
    return cleaned.slice(0, 1);
  };

  const formatForInput = (utcString) => {
    if (!utcString) return "";
    const d = new Date(utcString);
    if (isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const formatForServer = (localString) => {
    if (!localString) return null;
    const d = new Date(localString + "T00:00:00");
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  };

  const [printingPlate, setPrintingPlate] = useState({
    jobCardNo: "",
    designerName: "",
    vendorName: "",
    printingPlateMachine: "",
    date: "",
    printingFrontSide: {
      colors: { c: false, m: false, y: false, k: false, pantone: false },
      pantoneInkCodes: [],
    },
    noOfFrontPlate: "",
    printingBackSide: {
      colors: { c: false, m: false, y: false, k: false, pantone: false },
      pantoneInkCodes: [],
    },
    noOfBackPlate: "",
    extraPlate: false,
    noOfExtraPlates: 0,
    extraFrontSide: {
      colors: { c: false, m: false, y: false, k: false, pantone: false },
      pantoneInkCodes: [],
    },
    extraBackSide: {
      colors: { c: false, m: false, y: false, k: false, pantone: false },
      pantoneInkCodes: [],
    },
    extraPlateDetails: {
      front: { c: "", m: "", y: "", k: "" },
      back: { c: "", m: "", y: "", k: "" },
    },
    extraPlateEntries: [],
    extraEntryDesignerName: "",
    extraPlateColorReasons: {
      front: { c: "", m: "", y: "", k: "", pantone: "" },
      back: { c: "", m: "", y: "", k: "", pantone: "" },
    },
    extraPlateReason: "",
    otherReason: "",
    extraPlateDate: "",
    printingPlateStatus: "pending",
    status: "1",
  });

  const [isInkAndChemicalOpen, setIsInkAndChemicalOpen] = useState(false);
  const [isVendorOpen, setIsVendorOpen] = useState(false);
  const [newVendorName, setNewVendorName] = useState("");
  const EXTRA_PLATE_REASON_OPTIONS = [
    { value: "Vendor Mistake", label: "Vendor Mistake" },
    { value: "Manufacturing Defect", label: "Manufacturing Defect" },
    { value: "Separation Problem", label: "Separation Problem" },
    { value: "Wrong Gripper", label: "Wrong Gripper" },
    { value: "Wrong Artwork", label: "Wrong Artwork" },
    {
      value: "Artwork Not Match With the Approval",
      label: "Artwork Not Match With the Approval",
    },
    { value: "Other", label: "Other" },
  ];

  // Helper to parse stored reason string into selected options array and custom 'Other' text
  const parseColorReason = (rawReason = "") => {
    if (!rawReason) return { selected: [], otherText: "" };
    const parts = String(rawReason).split(", ").filter(Boolean);
    let otherText = "";
    const selected = parts.map((p) => {
      if (p.startsWith("Other: ")) {
        otherText = p.replace("Other: ", "").trim();
        return "Other";
      }
      if (p === "Other") return "Other";
      return p;
    });
    return { selected, otherText };
  };

  // Helper to format selected options array and custom 'Other' text back into a single stored reason string
  const formatColorReason = (selected = [], otherText = "") => {
    if (!Array.isArray(selected) || selected.length === 0) return "";
    return selected
      .map((item) => {
        if (item === "Other") {
          return otherText?.trim() ? `Other: ${otherText.trim()}` : "Other";
        }
        return item;
      })
      .join(", ");
  };
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const searchInputRef = useRef(null);
  const vendorMenuButtonRef = useRef(null);
  const itemRefs = useRef([]);

  const [initialPrintingPlate, setInitialPrintingPlate] = useState(null);
  const dateInputRef = useRef(null);
  const extraDateInputRef = useRef(null);

  // If the user manually edits "No. of extra plates needed", don't overwrite it by auto-calculation.
  const isManualExtraPlatesRef = useRef(false);

  const normalizeComment = (c) => {
    if (!c) return "";
    if (Array.isArray(c)) return c.map(s => String(s).trim()).filter(Boolean).join(", ").toLowerCase();
    return String(c).split(",").map(s => s.trim()).filter(Boolean).join(", ").toLowerCase();
  };

  const displayPlateLogs = useMemo(() => {
    let logs = [...(printingPlate.plateLogs || [])];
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

    const activeReasons = location?.state?.editReasons || editReasons || printingPlate._editReasons;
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
  }, [printingPlate.plateLogs, printingPlate._editReasons, editReasons, location?.state?.editReasons, user]);

  const effectivePrintingPlateStatus = useMemo(() => {
    const rawStatus = (printingPlate.printingPlateStatus || "pending").toString();
    if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
      return rawStatus;
    }
    const sentLogsCount = (printingPlate.plateLogs || []).filter(
      (log) => log.action && (/sent\s+to\s+vendor/i.test(log.action) || /^Sent\s+\d+$/i.test(log.action))
    ).length;
    if (sentLogsCount > 0) {
      return `Sent ${sentLogsCount}`;
    }
    return "pending";
  }, [printingPlate.printingPlateStatus, printingPlate.plateLogs]);

  const normalizeId = (id) => {
    if (typeof id === "object" && id !== null) {
      return id._id ? String(id._id) : String(id.id || id);
    }
    return id ? String(id) : null;
  };

  const resolveInkIds = (ids = []) => {
    if (!Array.isArray(ids)) return [];
    const isMongoId = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val.trim());
    return ids
      .map((id) => {
        if (!id) return null;
        if (typeof id === "object" && id !== null && (id.materialName || id.PANTONENAME || id.name)) return id;
        const targetId = normalizeId(id);
        const cleanTarget = String(targetId || "").replace(/\s+/g, "").toLowerCase();

        const item = (inkAndChemicals || []).find((ink) => {
          const inkId = normalizeId(ink);
          const inkName = String(ink?.materialName || ink?.PANTONENAME || ink?.name || "").replace(/\s+/g, "").toLowerCase();
          return inkId === targetId || (cleanTarget && inkName === cleanTarget);
        });

        if (item) return item;
        if (typeof id === "string" && id.trim() !== "" && !isMongoId(id)) return { materialName: id };
        return null;
      })
      .filter(Boolean);
  };

  const inkAndChemicalOptions = useMemo(() => {
    return (
      inkAndChemicals?.map((chemical) => ({
        value: chemical._id,
        label: chemical.materialName || chemical.PANTONENAME || chemical.name || "Unknown",
      })) || []
    );
  }, [inkAndChemicals]);

  const hasFrontColors = useMemo(() => {
    const colors = printingPlate.printingFrontSide?.colors || {};
    return Object.values(colors).some((val) => val === true) ||
      (printingPlate.printingFrontSide?.pantoneInkCodes?.length > 0);
  }, [printingPlate.printingFrontSide]);

  const hasBackColors = useMemo(() => {
    const colors = printingPlate.printingBackSide?.colors || {};
    return Object.values(colors).some((val) => val === true) ||
      (printingPlate.printingBackSide?.pantoneInkCodes?.length > 0);
  }, [printingPlate.printingBackSide]);

  const isDirty = initialPrintingPlate ? !_.isEqual(printingPlate, initialPrintingPlate) : false;

  useEffect(() => {
    if (users.length > 0) {
      if (printingPlate.extraEntryDesignerName) {
        if (typeof printingPlate.extraEntryDesignerName === 'object') {
          setPrintingPlate((prev) => ({ ...prev, extraEntryDesignerName: printingPlate.extraEntryDesignerName.name }));
          return;
        }
        if (!isReadOnly) {
          const designerNameVal = printingPlate.extraEntryDesignerName;
          const isValid = users.some((u) => u.name === designerNameVal);
          if (!isValid) {
            setPrintingPlate((prev) => ({ ...prev, extraEntryDesignerName: "" }));
          }
        }
      } else if (user && !isReadOnly) {
        const loggedInDesigner = users.find((u) => u._id === user._id || u.name === user.name);
        if (loggedInDesigner) {
          setPrintingPlate((prev) => ({ ...prev, extraEntryDesignerName: loggedInDesigner.name }));
        }
      }
    }
  }, [users, user, printingPlate.extraEntryDesignerName, isReadOnly]);

  const filteredVendors = vendors.filter((v) =>
    v.vendorName && (v.vendorName || "").toLowerCase().includes(vendorSearch.toLowerCase())
  );

  const printingMachines = useMemo(() => {
    return machines.filter((m) => m.machineType?.toLowerCase() === "printing machine");
  }, [machines]);

  const calculatePlates = (side) => {
    if (!side || !side.colors) return 0;
    const { colors, pantoneInkCodes } = side;
    const cmykCount = ["c", "m", "y", "k"].filter((key) => colors?.[key]).length;
    const pantoneCount = colors?.pantone ? (pantoneInkCodes?.length || 0) : 0;
    return cmykCount + pantoneCount;
  };

  const hasAnyColorSelected = (side) => {
    const colors = side?.colors || {};
    return Object.values(colors).some((val) => val === true);
  };

  const buildExtraPlateEntry = (plate) => ({
    entryDesignerName: plate.extraEntryDesignerName || "",
    entryDate: plate.extraPlateDate || "",
    extraFrontSide: _.cloneDeep(plate.extraFrontSide || { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] }),
    extraBackSide: _.cloneDeep(plate.extraBackSide || { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] }),
    extraPlateDetails: _.cloneDeep(plate.extraPlateDetails || { front: { c: "", m: "", y: "", k: "" }, back: { c: "", m: "", y: "", k: "" } }),
    extraPlateColorReasons: _.cloneDeep(
      plate.extraPlateColorReasons || {
        front: { c: "", m: "", y: "", k: "", pantone: "" },
        back: { c: "", m: "", y: "", k: "", pantone: "" },
      }
    ),
    createdAt: new Date().toISOString(),
  });

  const computeNoOfExtraPlatesFromEntries = (entries) =>
    (entries || []).reduce((sum, entry) => {
      const front = entry?.extraFrontSide;
      const back = entry?.extraBackSide;

      const frontDetails = entry?.extraPlateDetails?.front || {};
      const backDetails = entry?.extraPlateDetails?.back || {};

      const cmykQty = (colors, details) =>
        ["c", "m", "y", "k"].reduce((qty, key) => {
          if (!colors?.[key]) return qty;
          const n = Number(String(details?.[key] || "").trim());
          return qty + (Number.isFinite(n) && n >= 1 ? n : 1);
        }, 0);

      const pantoneQty = (side) =>
        side?.colors?.pantone ? (Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes.length : 0) : 0;

      return sum + cmykQty(front?.colors, frontDetails) + cmykQty(back?.colors, backDetails) + pantoneQty(front) + pantoneQty(back);
    }, 0);

  const computeCurrentExtraEntryQty = (plate) => {
    const cmykQty = (colors, details) =>
      ["c", "m", "y", "k"].reduce((qty, key) => {
        if (!colors?.[key]) return qty;
        const n = Number(String(details?.[key] || "").trim());
        return qty + (Number.isFinite(n) && n >= 1 ? n : 1);
      }, 0);

    const pantoneQty = (side) =>
      side?.colors?.pantone ? (Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes.length : 0) : 0;

    const frontSide = plate?.extraFrontSide;
    const backSide = plate?.extraBackSide;
    const frontDetails = plate?.extraPlateDetails?.front || {};
    const backDetails = plate?.extraPlateDetails?.back || {};

    return cmykQty(frontSide?.colors, frontDetails) + cmykQty(backSide?.colors, backDetails) + pantoneQty(frontSide) + pantoneQty(backSide);
  };

  const mergeExtraSidesFromEntries = (entries, sideKey) => {
    const merged = { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] };
    const seenInkIds = new Set();
    for (const entry of entries || []) {
      const side = entry?.[sideKey];
      const colors = side?.colors || {};
      for (const k of ["c", "m", "y", "k", "pantone"]) {
        merged.colors[k] = merged.colors[k] || !!colors[k];
      }
      const inks = Array.isArray(side?.pantoneInkCodes) ? side.pantoneInkCodes : [];
      for (const ink of inks) {
        const id = typeof ink === "object" ? ink?._id : ink;
        if (!id || seenInkIds.has(String(id))) continue;
        seenInkIds.add(String(id));
        merged.pantoneInkCodes.push(ink);
      }
    }
    return merged;
  };

  const selectedMachineObj = useMemo(() => {
    return machines.find(m => m.machineName === printingPlate.printingPlateMachine);
  }, [machines, printingPlate.printingPlateMachine]);

  const plateSizeDisplay = useMemo(() => {
    if (!selectedMachineObj) return "";
    const len = selectedMachineObj.plateSizeLength || "";
    const wid = selectedMachineObj.plateSizeWidth || "";
    if (len && wid) return `${len} x ${wid}`;
    if (len) return len;
    if (wid) return wid;
    return "N/A";
  }, [selectedMachineObj]);

  useEffect(() => {
    setPrintingPlate((prev) => ({
      ...prev,
      noOfFrontPlate: calculatePlates(prev.printingFrontSide),
      noOfBackPlate: calculatePlates(prev.printingBackSide),
      noOfExtraPlates: (() => {
        if (!prev.extraPlate) return 0;
        if (isManualExtraPlatesRef.current) return prev.noOfExtraPlates;
        const entries = Array.isArray(prev.extraPlateEntries) ? prev.extraPlateEntries : [];
        return computeNoOfExtraPlatesFromEntries(entries) + computeCurrentExtraEntryQty(prev);
      })(),
    }));
  }, [
    printingPlate.printingFrontSide?.colors,
    printingPlate.printingFrontSide?.pantoneInkCodes,
    printingPlate.printingBackSide?.colors,
    printingPlate.printingBackSide?.pantoneInkCodes,
    printingPlate.extraFrontSide?.colors,
    printingPlate.extraFrontSide?.pantoneInkCodes,
    printingPlate.extraBackSide?.colors,
    printingPlate.extraBackSide?.pantoneInkCodes,
    printingPlate.extraPlateEntries,
  ]);

  useEffect(() => {
    if (vendorMenuOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
  }, [vendorMenuOpen]);

  // Use centralized form data loading hook
  useFormData({
    id,
    fetchFn: async (docId) => {
      const populateFields = encodeURIComponent(JSON.stringify([
        { path: 'jobCardNo', status: 'all' },
        { path: 'jobCardNo.artWorkDetails.frontPantoneInkCode', status: 'all' },
        { path: 'jobCardNo.artWorkDetails.backPantoneInkCode', status: 'all' },
        { path: 'printingFrontSide.pantoneInkCodes', status: 'all' },
        { path: 'printingBackSide.pantoneInkCodes', status: 'all' },
        { path: 'extraFrontSide.pantoneInkCodes', status: 'all' },
        { path: 'extraBackSide.pantoneInkCodes', status: 'all' },
        { path: 'vendorName', status: 'all' },
        { path: 'createdBy', status: 'all' }
      ]));
      return apiClient.get(`/printing-plate/${docId}?populate=${populateFields}&status=all`);
    },
    setLoading,
    setFormData: (data) => {
      const jc = data.jobCardNo || {};
      const artworkDetails = jc?.artWorkDetails || [];

      // Aggregate colors and Pantone ink codes from ALL artworks
      const aggregatedFront = {
        colors: { c: false, m: false, y: false, k: false, pantone: false },
        pantoneInkCodes: [],
        pantoneNames: []
      };

      const aggregatedBack = {
        colors: { c: false, m: false, y: false, k: false, pantone: false },
        pantoneInkCodes: [],
        pantoneNames: []
      };

      artworkDetails.forEach((aw) => {
        const f = aw.printingFrontSide || {};
        const b = aw.printingBackSide || {};

        // Front CMYK
        if (f.colors?.c) aggregatedFront.colors.c = true;
        if (f.colors?.m) aggregatedFront.colors.m = true;
        if (f.colors?.y) aggregatedFront.colors.y = true;
        if (f.colors?.k) aggregatedFront.colors.k = true;
        if (f.colors?.pantone) aggregatedFront.colors.pantone = true;

        // Front Pantone Inks
        const frontCodes = aw.frontPantoneInkCode || f.pantoneInkCodes;
        if (Array.isArray(frontCodes)) {
          frontCodes.forEach((ink) => {
            if (ink && !aggregatedFront.pantoneInkCodes.some(existing => (normalizeId(existing) === normalizeId(ink)))) {
              aggregatedFront.pantoneInkCodes.push(ink);
            }
          });
        }

        // Back CMYK
        if (b.colors?.c) aggregatedBack.colors.c = true;
        if (b.colors?.m) aggregatedBack.colors.m = true;
        if (b.colors?.y) aggregatedBack.colors.y = true;
        if (b.colors?.k) aggregatedBack.colors.k = true;
        if (b.colors?.pantone) aggregatedBack.colors.pantone = true;

        // Back Pantone Inks
        const backCodes = aw.backPantoneInkCode || b.pantoneInkCodes;
        if (Array.isArray(backCodes)) {
          backCodes.forEach((ink) => {
            if (ink && !aggregatedBack.pantoneInkCodes.some(existing => (normalizeId(existing) === normalizeId(ink)))) {
              aggregatedBack.pantoneInkCodes.push(ink);
            }
          });
        }
      });

      const lastSentLog = [...(data.plateLogs || [])].reverse().find((log) => log.action && log.action.includes("Sent to Vendor"));
      const extractedRequirements = lastSentLog?.comments
        ? lastSentLog.comments.replace(/^Plate details sent to recipient\(s\) \(Sent \d+\)\s*/, "").replace(/^"|"$/g, "").trim()
        : "";

      const latestExtraEntry = Array.isArray(data.extraPlateEntries) && data.extraPlateEntries.length > 0
        ? data.extraPlateEntries[data.extraPlateEntries.length - 1]
        : null;

      const mappedData = {
        ...data,
        jobCardNo: jc || { _id: data.jobCardNo, jobCardNo: "" },
        artWorkNo: artworkDetails.map(aw => aw.artWorkNumber || aw.artWorkNo).filter(Boolean).join(", ") || "-",
        designerName: data.designerName || "",
        extraEntryDesignerName: data.extraEntryDesignerName || latestExtraEntry?.entryDesignerName || "",
        vendorName: data.vendorName && typeof data.vendorName === "object" ? data.vendorName._id : data.vendorName,
        vendorLabel:
          data.vendorName && typeof data.vendorName === "object"
            ? data.vendorName.vendorName
            : typeof data.vendorName === "string"
              ? data.vendorName
              : "",
        printingPlateMachine: data.printingPlateMachine || "",
        date: formatForInput(data.date),
        printingPlateStatus: data.printingPlateStatus || "pending",
        printingFrontSide: aggregatedFront,
        printingBackSide: aggregatedBack,
        noOfFrontPlate: data.noOfFrontPlate || 0,
        noOfBackPlate: data.noOfBackPlate || 0,
        extraPlate: data.extraPlate || false,
        noOfExtraPlates: data.noOfExtraPlates || 0,
        extraFrontSide: {
          colors: {
            c: data.extraFrontSide?.colors?.c || false,
            m: data.extraFrontSide?.colors?.m || false,
            y: data.extraFrontSide?.colors?.y || false,
            k: data.extraFrontSide?.colors?.k || false,
            pantone: data.extraFrontSide?.colors?.pantone || false,
          },
          pantoneInkCodes: data.extraFrontSide?.pantoneInkCodes || [],
        },
        extraBackSide: {
          colors: {
            c: data.extraBackSide?.colors?.c || false,
            m: data.extraBackSide?.colors?.m || false,
            y: data.extraBackSide?.colors?.y || false,
            k: data.extraBackSide?.colors?.k || false,
            pantone: data.extraBackSide?.colors?.pantone || false,
          },
          pantoneInkCodes: data.extraBackSide?.pantoneInkCodes || [],
        },
        extraPlateDetails: {
          front: {
            c: data.extraPlateDetails?.front?.c || "",
            m: data.extraPlateDetails?.front?.m || "",
            y: data.extraPlateDetails?.front?.y || "",
            k: data.extraPlateDetails?.front?.k || "",
          },
          back: {
            c: data.extraPlateDetails?.back?.c || "",
            m: data.extraPlateDetails?.back?.m || "",
            y: data.extraPlateDetails?.back?.y || "",
            k: data.extraPlateDetails?.back?.k || "",
          },
        },
        extraPlateEntries: Array.isArray(data.extraPlateEntries) ? data.extraPlateEntries : [],
        extraPlateReason: data.extraPlateReason || "",
        otherReason: data.otherReason || "",
        extraPlateDate: data.extraPlateDate ? formatForInput(data.extraPlateDate) : (latestExtraEntry?.entryDate ? formatForInput(latestExtraEntry.entryDate) : ""),
        status: data.status || 1,
        plateFileUrl: data.plateFileUrl || "",
        plateRequirements: data.plateRequirements || extractedRequirements || "",
        vendorEmail: data.vendorName?.email || data.vendorName?.concernPersonEmail || "",
        emailRecipients: {
          sendToManual: data.emailRecipients?.sendToManual !== undefined ? data.emailRecipients.sendToManual : false,
          sendToVendor: data.emailRecipients?.sendToVendor !== undefined ? data.emailRecipients.sendToVendor : (data.plateStatus === "Not Sent" ? true : false),
          manualEmail: data.emailRecipients?.manualEmail || "",
        },
        createdAt: data.createdAt,
        createdBy: data.createdBy,
      };

      // Backward compatibility: if old single-entry fields exist but entries are missing,
      // convert them into one locked entry and clear the "current" entry for new input.
      if (
        mappedData.extraPlate &&
        (!Array.isArray(mappedData.extraPlateEntries) || mappedData.extraPlateEntries.length === 0) &&
        (hasAnyColorSelected(mappedData.extraFrontSide) || hasAnyColorSelected(mappedData.extraBackSide))
      ) {
        mappedData.extraPlateEntries = [buildExtraPlateEntry(mappedData)];
        mappedData.extraFrontSide = {
          colors: { c: false, m: false, y: false, k: false, pantone: false },
          pantoneInkCodes: [],
        };
        mappedData.extraBackSide = {
          colors: { c: false, m: false, y: false, k: false, pantone: false },
          pantoneInkCodes: [],
        };
        mappedData.extraPlateDetails = {
          front: { c: "", m: "", y: "", k: "" },
          back: { c: "", m: "", y: "", k: "" },
        };
      }

      // If entries already exist, keep "New Extra Plate Entry" colors empty for drafting next entry.
      if (Array.isArray(mappedData.extraPlateEntries) && mappedData.extraPlateEntries.length > 0) {
        mappedData.extraFrontSide = {
          colors: { c: false, m: false, y: false, k: false, pantone: false },
          pantoneInkCodes: [],
        };
        mappedData.extraBackSide = {
          colors: { c: false, m: false, y: false, k: false, pantone: false },
          pantoneInkCodes: [],
        };
        mappedData.extraPlateDetails = {
          front: { c: "", m: "", y: "", k: "" },
          back: { c: "", m: "", y: "", k: "" },
        };
        mappedData.extraPlateColorReasons = {
          front: { c: "", m: "", y: "", k: "", pantone: "" },
          back: { c: "", m: "", y: "", k: "", pantone: "" },
        };
        if (!mappedData.extraEntryDesignerName) {
          mappedData.extraEntryDesignerName = latestExtraEntry?.entryDesignerName || "";
        }
        if (!mappedData.extraPlateDate) {
          mappedData.extraPlateDate = latestExtraEntry?.entryDate ? formatForInput(latestExtraEntry.entryDate) : "";
        }
      }

      // If the stored value differs from the current auto-calculation,
      // treat it as a manual override so it doesn't get overwritten on load.
      const computedExtraPlates =
        (mappedData.extraPlate ? (calculatePlates(mappedData.extraFrontSide) + calculatePlates(mappedData.extraBackSide)) : 0);
      isManualExtraPlatesRef.current =
        !!mappedData.extraPlate &&
        mappedData.noOfExtraPlates !== undefined &&
        mappedData.noOfExtraPlates !== null &&
        Number(mappedData.noOfExtraPlates || 0) !== Number(computedExtraPlates || 0);

      setPrintingPlate(_.cloneDeep(mappedData));
      setInitialPrintingPlate(_.cloneDeep(mappedData));
    },
    enabled: !!id,
  });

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

  // Validation
  const validate = () => {
    const newErrors = {};
    if (!printingPlate.jobCardNo)
      newErrors.jobCardNo = "Job Card No is required.";

    // if (!printingPlate.designerName)
    //   newErrors.designerName = "Designer Name is required.";
    if (!printingPlate.vendorName)
      newErrors.vendorName = "Vendor Name is required.";
    if (!printingPlate.printingPlateMachine) {
      newErrors.printingPlateMachine = "Machine Name is required.";
    }
    if (!plateSizeDisplay || plateSizeDisplay === "-" || plateSizeDisplay === "N/A") {
      newErrors.plateSize = "Plate Size is required. Please select a valid machine.";
    }

    if (printingPlate.noOfFrontPlate === "" || printingPlate.noOfFrontPlate === null || printingPlate.noOfFrontPlate === undefined) {
      newErrors.noOfFrontPlate = "No. of Front Plate is required.";
    } else if (!/^\d+$/.test(printingPlate.noOfFrontPlate)) {
      newErrors.noOfFrontPlate = "Only numbers allowed";
    } else if (String(printingPlate.noOfFrontPlate).length > 9) {
      newErrors.noOfFrontPlate = "Maximum 9 digits allowed";
    }

    if (printingPlate.noOfBackPlate === "" || printingPlate.noOfBackPlate === null || printingPlate.noOfBackPlate === undefined) {
      newErrors.noOfBackPlate = "No. of Back Plate is required.";
    } else if (!/^\d+$/.test(printingPlate.noOfBackPlate)) {
      newErrors.noOfBackPlate = "Only numbers allowed";
    } else if (String(printingPlate.noOfBackPlate).length > 9) {
      newErrors.noOfBackPlate = "Maximum 9 digits allowed";
    }

    if (printingPlate.printingFrontSide?.colors?.pantone) {
      if (!printingPlate.printingFrontSide.pantoneInkCodes || printingPlate.printingFrontSide.pantoneInkCodes.length === 0) {
        newErrors.frontPantoneInkCodes = "Please enter Front Side Pantone ink-codes";
      }
    }

    if (printingPlate.printingBackSide?.colors?.pantone) {
      if (!printingPlate.printingBackSide.pantoneInkCodes || printingPlate.printingBackSide.pantoneInkCodes.length === 0) {
        newErrors.backPantoneInkCodes = "Please enter Back Side Pantone ink-codes";
      }
    }

    if (printingPlate.printingFrontSide?.colors?.pantone) {
      if (!printingPlate.printingFrontSide.pantoneInkCodes || printingPlate.printingFrontSide.pantoneInkCodes.length === 0) {
        newErrors.frontPantoneInkCodes = "Please enter Front Side Pantone ink-codes";
      }
    }

    if (printingPlate.printingBackSide?.colors?.pantone) {
      if (!printingPlate.printingBackSide.pantoneInkCodes || printingPlate.printingBackSide.pantoneInkCodes.length === 0) {
        newErrors.backPantoneInkCodes = "Please enter Back Side Pantone ink-codes";
      }
    }

    if (printingPlate.extraPlate) {
      const hasExistingEntries = Array.isArray(printingPlate.extraPlateEntries) && printingPlate.extraPlateEntries.length > 0;
      const hasCurrentEntryColors = hasAnyColorSelected(printingPlate.extraFrontSide) || hasAnyColorSelected(printingPlate.extraBackSide);

      // Require entry-level fields only when creating the first entry, or when current entry has selections.
      if (!hasExistingEntries || hasCurrentEntryColors) {
        if (!printingPlate.extraEntryDesignerName) {
          newErrors.extraEntryDesignerName = "Entry Designer Name is required.";
        }
        if (!printingPlate.extraPlateDate) {
          newErrors.extraPlateDate = "Entry Date is required.";
        } else if (printingPlate.extraPlateDate > today) {
          newErrors.extraPlateDate = "Future dates are not allowed.";
        }

        // Per-color reasons are required for selected colors in the current entry
        const nextReasonErrors = { front: {}, back: {} };
        const frontColors = printingPlate.extraFrontSide?.colors || {};
        const backColors = printingPlate.extraBackSide?.colors || {};

        for (const key of ["c", "m", "y", "k", "pantone"]) {
          if (frontColors?.[key]) {
            const reason = (printingPlate.extraPlateColorReasons?.front?.[key] || "").trim();
            if (!reason) nextReasonErrors.front[key] = "Reason is required.";
          }
          if (backColors?.[key]) {
            const reason = (printingPlate.extraPlateColorReasons?.back?.[key] || "").trim();
            if (!reason) nextReasonErrors.back[key] = "Reason is required.";
          }
        }

        if (Object.keys(nextReasonErrors.front).length > 0 || Object.keys(nextReasonErrors.back).length > 0) {
          newErrors.extraPlateColorReasons = nextReasonErrors;
        }
      }

      if (printingPlate.extraFrontSide?.colors?.pantone) {
        if (!printingPlate.extraFrontSide.pantoneInkCodes || printingPlate.extraFrontSide.pantoneInkCodes.length === 0) {
          newErrors.extraFrontPantoneInkCodes = "Please select Extra Front Side ink chemical";
        }
      }

      if (printingPlate.extraBackSide?.colors?.pantone) {
        if (!printingPlate.extraBackSide.pantoneInkCodes || printingPlate.extraBackSide.pantoneInkCodes.length === 0) {
          newErrors.extraBackPantoneInkCodes = "Please select Extra Back Side ink chemical";
        }
      }

      const extraFrontColors = printingPlate.extraFrontSide?.colors || {};
      const hasExtraFrontColor = Object.values(extraFrontColors).some(val => val === true);
      const extraBackColors = printingPlate.extraBackSide?.colors || {};
      const hasExtraBackColor = Object.values(extraBackColors).some(val => val === true);

      // Allow save even if current entry is empty only when there is already at least one saved entry.
      if (!hasExtraFrontColor && !hasExtraBackColor && !hasExistingEntries) {
        newErrors.extraFrontColors = "At least one color (Front or Back) must be selected.";
        newErrors.extraBackColors = "At least one color (Front or Back) must be selected.";
      }
    }

    if (!printingPlate.status)
      newErrors.status = "Status is required.";

    // Trigger Send to Vendor validation on Update button when Send to Vendor = Yes
    if (id && printingPlate.sendPlate === "Yes") {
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
    const active = editReasons || location?.state?.editReasons;
    if (active && (Array.isArray(active) ? active.length > 0 : String(active).trim())) {
      setPrintingPlate((prev) => ({ ...prev, _editReasons: active }));
    }
  }, [editReasons, location?.state?.editReasons]);

  // Use centralized form submit hook (using pure service - no double toast)
  const { submit } = useFormSubmit({
    createFn: printingPlateService.create,
    updateFn: printingPlateService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      const currentHasColors =
        hasAnyColorSelected(data.extraFrontSide) || hasAnyColorSelected(data.extraBackSide);

      const nextEntries = Array.isArray(data.extraPlateEntries)
        ? _.cloneDeep(data.extraPlateEntries)
        : [];

      if (data.extraPlate && currentHasColors) {
        nextEntries.push(buildExtraPlateEntry(data));
      }

      const mergedExtraFrontSide = mergeExtraSidesFromEntries(nextEntries, "extraFrontSide");
      const mergedExtraBackSide = mergeExtraSidesFromEntries(nextEntries, "extraBackSide");

      const payload = {
        ...data,
        _editReasons: editReasons || location?.state?.editReasons || data._editReasons,
        date: formatForServer(data.date),
        status: Number(data.status),
        printingFrontSide: {
          ...data.printingFrontSide,
          pantoneInkCodes: data.printingFrontSide.pantoneInkCodes || [],
        },
        printingBackSide: {
          ...data.printingBackSide,
          pantoneInkCodes: data.printingBackSide.pantoneInkCodes || [],
        },
        extraFrontSide: {
          ...mergedExtraFrontSide,
          pantoneInkCodes: mergedExtraFrontSide.pantoneInkCodes || [],
        },
        extraBackSide: {
          ...mergedExtraBackSide,
          pantoneInkCodes: mergedExtraBackSide.pantoneInkCodes || [],
        },
        extraPlateEntries: nextEntries,
        noOfExtraPlates: (() => {
          if (!data.extraPlate) return 0;
          if (isManualExtraPlatesRef.current) return data.noOfExtraPlates;
          return computeNoOfExtraPlatesFromEntries(nextEntries);
        })(),
      };

      // Remove the temporary UI-only fields and audit logs before sending
      delete payload.printingFrontSide?.pantoneNames;
      delete payload.printingBackSide?.pantoneNames;
      delete payload.plateLogs;
      return payload;
    },
    onSuccess: (res, msg) => {
      // After successful save, lock the current entry into the entries list
      // and reset the current entry so the form is ready for the next cycle.
      setPrintingPlate((prev) => {
        const currentHasColors =
          hasAnyColorSelected(prev.extraFrontSide) || hasAnyColorSelected(prev.extraBackSide);

        if (!prev.extraPlate || !currentHasColors) return prev;

        const nextEntries = Array.isArray(prev.extraPlateEntries)
          ? _.cloneDeep(prev.extraPlateEntries)
          : [];
        nextEntries.push(buildExtraPlateEntry(prev));

        const nextState = {
          ...prev,
          extraPlateEntries: nextEntries,
          noOfExtraPlates: isManualExtraPlatesRef.current
            ? prev.noOfExtraPlates
            : computeNoOfExtraPlatesFromEntries(nextEntries),
          extraFrontSide: {
            colors: { c: false, m: false, y: false, k: false, pantone: false },
            pantoneInkCodes: [],
          },
          extraBackSide: {
            colors: { c: false, m: false, y: false, k: false, pantone: false },
            pantoneInkCodes: [],
          },
          extraPlateDetails: {
            front: { c: "", m: "", y: "", k: "" },
            back: { c: "", m: "", y: "", k: "" },
          },
          extraPlateColorReasons: {
            front: { c: "", m: "", y: "", k: "", pantone: "" },
            back: { c: "", m: "", y: "", k: "", pantone: "" },
          },
          extraEntryDesignerName: "",
          extraPlateDate: "",
        };
        setInitialPrintingPlate(_.cloneDeep(nextState));
        return nextState;
      });

      showSuccess("Success", msg);
      if (onClose) onClose();
      else navigate("/admin/printing-plate");
    },
    onError: (msg) => showError("Error", msg),
  });

  const handleSubmit = () => submit(printingPlate);

  // Handle color checkboxes dynamically
  const handleColorChange = (side, color) => {
    setPrintingPlate({
      ...printingPlate,
      [side]: {
        ...printingPlate[side],
        colors: {
          ...printingPlate[side].colors,
          [color]: !printingPlate[side].colors[color],
        },
      },
    });
  };

  // Handle Pantone input
  const handlePantoneInput = (side, value) => {
    const items = value
      .split("+")
      .map((c) => {
        const cleaned = c.trim().replace(/[^a-zA-Z0-9]/g, "");
        return cleaned.slice(0, 20);
      })
      .filter(Boolean);

    setPrintingPlate((prev) => ({
      ...prev,
      [side]: {
        ...prev[side],
        pantoneInkCodes: items,
      },
    }));
  };

  const handleAddVendor = () => {
    if (!newVendorName.trim()) return;
    const newVendor = { _id: newVendorName, vendorName: newVendorName };
    setVendors([...vendors, newVendor]);
    setPrintingPlate({ ...printingPlate, vendorName: newVendorName });
    setNewVendorName("");
    setIsVendorOpen(false);
  };

  const [sendPlateErrors, setSendPlateErrors] = useState({});
  const [sendPlateLoading, setSendPlateLoading] = useState(false);

  const validateSendPlate = () => {
    const newErrors = {};
    let hasTopErrors = false;
    const topErrors = {};

    if (!printingPlate.vendorName) {
      topErrors.vendorName = "Vendor Name must be selected.";
      hasTopErrors = true;
    }

    if (!printingPlate.printingPlateMachine) {
      topErrors.printingPlateMachine = "Machine Name is required.";
      hasTopErrors = true;
    }

    setErrors((prev) => {
      const updated = { ...prev, ...topErrors };
      if (!topErrors.vendorName) delete updated.vendorName;
      if (!topErrors.printingPlateMachine) delete updated.printingPlateMachine;
      return updated;
    });

    if (!printingPlate.emailRecipients?.sendToManual && !printingPlate.emailRecipients?.sendToVendor) {
      newErrors.emailRecipients = "Select at least one recipient (Vendor or Any Other(CC)).";
    }

    if (printingPlate.emailRecipients?.sendToManual) {
      const manualEmailVal = (printingPlate.emailRecipients?.manualEmail || "").trim();
      const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
      if (!manualEmailVal) {
        newErrors.manualEmail = "Email address is required when Any Other(CC) is selected.";
      } else if (!emailRegexStrict.test(manualEmailVal)) {
        newErrors.manualEmail = "Invalid email address.";
      } else if (printingPlate.emailRecipients?.sendToVendor) {
        const vendorId = typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName;
        const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
        const defaultEmail =
          (typeof printingPlate.vendorName === 'object' ? (printingPlate.vendorName?.email || printingPlate.vendorName?.concernPersonEmail) : null) ||
          selectedVendorFromList?.email ||
          selectedVendorFromList?.concernPersonEmail || "";
        const currentVendorEmail = (printingPlate.vendorEmail !== undefined ? printingPlate.vendorEmail : defaultEmail || "").trim().toLowerCase();
        if (currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
          newErrors.manualEmail = "Duplicate email address.";
        }
      }
    }



    const driveUrl = printingPlate.plateFileUrl?.trim();
    if (!driveUrl) {
      newErrors.plateFileUrl = "Google Drive file link is required.";
    } else if (!/https?:\/\/(?:www\.)?drive\.google\.com\//i.test(driveUrl)) {
      newErrors.plateFileUrl = "Please enter a valid Google Drive file link.";
    }

    setSendPlateErrors(newErrors);
    return Object.keys(newErrors).length === 0 && !hasTopErrors;
  };

  // Auto-clear emailRecipients error when a valid vendor email is available
  useEffect(() => {
    if (!printingPlate.emailRecipients?.sendToVendor) return;
    if (!sendPlateErrors.emailRecipients) return;
    const vendorId = typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName;
    if (!vendorId) {
      if (sendPlateErrors.emailRecipients?.includes("This vendor has no registered email")) {
        clearSendPlateError("emailRecipients");
      }
      return;
    }
    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
    const vendorEmail =
      printingPlate.vendorEmail ||
      (typeof printingPlate.vendorName === 'object' ? (printingPlate.vendorName?.email || printingPlate.vendorName?.concernPersonEmail) : null) ||
      selectedVendorFromList?.email ||
      selectedVendorFromList?.concernPersonEmail;
    if (vendorEmail) {
      clearSendPlateError("emailRecipients");
    }
  }, [printingPlate.vendorName, printingPlate.emailRecipients, sendPlateErrors.emailRecipients, vendors]);

  const handleSendPlate = async () => {
    if (!validateSendPlate()) return;
    setSendPlateLoading(true);
    try {
      const isResend = printingPlate.plateStatus && printingPlate.plateStatus !== "Not Sent";
      const payload = {
        plateRequirements: printingPlate.plateRequirements || "",
        emailRecipients: printingPlate.emailRecipients,
        plateFileUrl: printingPlate.plateFileUrl,
        vendorName: typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName,
        vendorEmail: printingPlate.vendorEmail,
        designerName: printingPlate.designerName,
        printingPlateMachine: printingPlate.printingPlateMachine || "",
        mode: printingPlate.mode || "new",
      };

      const res = await printingPlateService.sendPlate(id, payload);

      const newLogs = res.data?.plateLogs || [];
      const lastLog = newLogs[newLogs.length - 1];
      const isFailed = lastLog && lastLog.action === "Email Delivery Failure";
      if (!isFailed) {
        showSuccess("Success", isResend ? "Email resent to vendor successfully." : "Printing Plate sent to vendor successfully.");
      }
      const resVendorId =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?._id : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?._id : res.data?.vendorId);

      const resVendorLabel =
        (typeof res.data?.vendorName === 'object' ? res.data?.vendorName?.vendorName : res.data?.vendorName) ||
        (typeof res.data?.vendorId === 'object' ? res.data?.vendorId?.vendorName : null);

      setPrintingPlate((prev) => ({
        ...prev,
        vendorName: resVendorId || prev.vendorName,
        vendorLabel: resVendorLabel || prev.vendorLabel,
        printingPlateMachine: res.data?.printingPlateMachine || prev.printingPlateMachine,
        printingPlateStatus: res.data?.printingPlateStatus || prev.printingPlateStatus,
        plateStatus: res.data?.plateStatus || prev.plateStatus,
        sendPlate: res.data?.sendPlate || prev.sendPlate,
        plateFileUrl: res.data?.plateFileUrl || prev.plateFileUrl,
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
      showError("Error", err?.data?.message || err?.message || "Failed to send printing plate.");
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

  // Helper to get a readable color scheme for printingPlateStatus badge
  const getPrintingPlateStatusColor = (status) => {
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
          {isReadOnly ? "View" : id ? "Update" : "Create"} Printing Plate | Parthoffset
        </title>
      </Helmet>

      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: 4 }} spacing={4} w="100%">
            {/* Row 1 */}
            <FormControl isInvalid={errors.jobCardNo}>
              <CustomFormLabel>Job Card No.</CustomFormLabel>
              <CustomInput
                placeholder="Enter Job Card No"
                value={printingPlate?.jobCardNo?.jobCardNo || printingPlate?.jobCardNo || ""}
                isReadOnly={true}
                style={{ height: "1.2rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
              />
              {errors.jobCardNo && <FormErrorMessage>{errors.jobCardNo}</FormErrorMessage>}
            </FormControl>

            {/* SOB ID */}
            <FormControl>
              <CustomFormLabel>SOB ID</CustomFormLabel>
              <CustomInput
                placeholder="SOB ID"
                value={getSobIdDisplay(typeof printingPlate?.jobCardNo === "object" ? printingPlate?.jobCardNo : null)}
                isReadOnly={true}
                style={{ height: "1.2rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
              />
            </FormControl>




            <FormControl isRequired isInvalid={errors.vendorName}>
              <CustomFormLabel>Vendor Name</CustomFormLabel>
              <Menu
                isOpen={vendorMenuOpen}
                onClose={() => {
                  setVendorMenuOpen(false);
                  setVendorSearch("");
                }}
                isLazy
                matchWidth
                initialFocusRef={searchInputRef}
              >
                <MenuButton
                  ref={vendorMenuButtonRef}
                  as={Button}
                  isDisabled={isReadOnly}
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
                  onClick={() => !isReadOnly && setVendorMenuOpen((p) => !p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setVendorMenuOpen(true);
                    }
                  }}
                  borderRadius="md"
                  size="xs"
                  border={errors.vendorName ? "1px solid red" : "1px solid #e2e8f0"}
                  boxShadow={errors.vendorName ? "0px 0px 0px 1px #E53E3E" : ""}
                  h="1.5rem"
                  textAlign="left"
                  justifyContent="flex-start"
                  fontWeight="normal"
                  fontSize="0.75rem"
                  color={printingPlate.vendorName ? "black" : "gray.400"}
                  px={3}
                >
                  <Text noOfLines={1} flex={1} textAlign="left">
                    {vendors.find((o) => o._id === (typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName))?.vendorName ||
                      printingPlate.vendorLabel ||
                      "Select Vendor Name"}
                  </Text>
                </MenuButton>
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
                          setPrintingPlate((prev) => ({ ...prev, vendorName: selected._id, vendorLabel: selected.vendorName, vendorEmail: selected.vendorEmail || selected.email || "" }));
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
                      bg={v._id === printingPlate.vendorName ? "blue.50" : undefined}
                      fontWeight={v._id === printingPlate.vendorName ? "semibold" : "normal"}
                      color={v._id === printingPlate.vendorName ? "blue.700" : "inherit"}
                      _hover={{ bg: "#275B9B", color: "white" }}
                      _focus={{ bg: "#275B9B", color: "white" }}
                      onClick={() => {
                        setPrintingPlate((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
                        clearError("vendorName");
                        setVendorMenuOpen(false);
                        setVendorSearch("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setPrintingPlate((prev) => ({ ...prev, vendorName: v._id, vendorLabel: v.vendorName, vendorEmail: v.vendorEmail || v.email || "" }));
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
              </Menu>
              {errors.vendorName && (
                <FormErrorMessage>{errors.vendorName}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={Boolean(errors.printingPlateMachine)}>
              <CustomFormLabel>Printing Plate Machine</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Machine Name"
                value={printingPlate.printingPlateMachine}
                onChange={(e) => {
                  setPrintingPlate({ ...printingPlate, printingPlateMachine: e.target.value });
                  if (e.target.value) {
                    clearError("printingPlateMachine");
                    clearError("plateSize");
                  }
                }}
                isReadOnly={isReadOnly}
                style={{ height: "1.2rem", fontSize: "0.75rem" }}
              >
                {printingMachines.map((m) => (
                  <option key={m._id} value={m.machineName}>
                    {m.machineName}
                  </option>
                ))}
              </CustomSelect>
              {errors.printingPlateMachine && <FormErrorMessage>{errors.printingPlateMachine}</FormErrorMessage>}
            </FormControl>

            <FormControl isRequired isInvalid={Boolean(errors.plateSize)}>
              <CustomFormLabel>Plate Size</CustomFormLabel>
              <CustomInput
                placeholder="-"
                value={plateSizeDisplay}
                isReadOnly={true}
                style={{
                  height: "1.2rem",
                  fontSize: "0.75rem",
                  backgroundColor: "#E2E8F0",
                  cursor: "not-allowed",
                  color: "black",
                }}
              />
              {errors.plateSize && <FormErrorMessage>{errors.plateSize}</FormErrorMessage>}
            </FormControl>

            {!id && !isReadOnly ? (
              <FormControl>
                <CustomFormLabel>Date</CustomFormLabel>
                <InputGroup>
                  <InputMask
                    mask="99/99/9999"
                    value={toDisplayDate(printingPlate.date)}
                    onChange={(e) => {
                      const stateVal = toStateDate(e.target.value);
                      setPrintingPlate({
                        ...printingPlate,
                        date: stateVal,
                      });
                    }}
                    disabled={isReadOnly}
                  >
                    {(inputProps) => (
                      <CustomInput
                        {...inputProps}
                        placeholder="DD/MM/YYYY"
                        isReadOnly={isReadOnly}
                        style={{ height: "1.2rem", fontSize: "0.75rem" }}
                        onKeyDown={(e) => {
                          if (inputProps.onKeyDown) inputProps.onKeyDown(e);
                          if (e.key === "Enter" && !isReadOnly) {
                            e.preventDefault();
                            dateInputRef.current?.showPicker();
                          }
                        }}
                      />
                    )}
                  </InputMask>
                  <InputRightElement h="1.2rem">
                    <Box
                      onClick={() => !isReadOnly && dateInputRef.current?.showPicker()}
                      tabIndex={-1}
                      aria-hidden="true"
                      cursor={isReadOnly ? "default" : "pointer"}
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                      h="100%"
                      px={2}
                    >
                      <CalendarIcon color="gray.600" focusable={false} w="0.75rem" h="0.75rem" />
                    </Box>
                    <input
                      type="date"
                      ref={dateInputRef}
                      value={printingPlate.date || ""}
                      max={today}
                      tabIndex={-1}
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        opacity: 0,
                        width: "100%",
                        height: "100%",
                        cursor: "pointer",
                        pointerEvents: "none",
                        zIndex: -1,
                      }}
                      onChange={(e) => {
                        setPrintingPlate({
                          ...printingPlate,
                          date: e.target.value,
                        });
                      }}
                    />
                  </InputRightElement>
                </InputGroup>
              </FormControl>
            ) : null}

          </SimpleGrid>
        </SectionLayout>

        <SectionLayout>
          <SimpleGrid columns={{ base: 1, md: (hasFrontColors && hasBackColors) ? 2 : 2 }} spacing={10} w="100%" mt={4}>
            {/* Front Side Column */}
            {hasFrontColors && (
              <Flex direction="column" gap={4}>
                <FormControl>
                  <CustomFormLabel>Printing Front Color Code</CustomFormLabel>
                  <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center", minHeight: "2rem" }}>
                    {colorCodes.map((code) => {
                      const getCodeColor = (c) => {
                        switch (c) {
                          case "C": return "#00B5D8";
                          case "m": return "#D53F8C";
                          case "y": return "#ECC94B";
                          case "k": return "#000000";
                          case "pantone": return "#275B9B";
                          default: return "#3182CE";
                        }
                      };
                      const codeColor = getCodeColor(code);
                      const displayLabel = code === "pantone" ? "p" : code.toLowerCase();
                      return (
                        <div key={code} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span style={{ fontSize: "1rem", fontWeight: "600", color: "#4A5568" }}>{displayLabel}</span>
                          <Checkbox
                            isChecked={printingPlate.printingFrontSide?.colors?.[code]}
                            isDisabled={true}
                            sx={{
                              opacity: "1 !important",
                              "& .chakra-checkbox__control": {
                                width: "18px",
                                height: "18px",
                                bg: printingPlate.printingFrontSide?.colors?.[code] ? `${codeColor} !important` : "white !important",
                                borderColor: printingPlate.printingFrontSide?.colors?.[code] ? `${codeColor} !important` : "#CBD5E0 !important",
                                borderWidth: "1.5px",
                                _disabled: { opacity: "1 !important" },
                              },
                              "& .chakra-checkbox__label": { display: "none" }
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </FormControl>

                {printingPlate.printingFrontSide?.colors?.pantone && (
                  <FormControl isInvalid={!!errors.frontPantoneInkCodes}>
                    <CustomFormLabel>Front Pantone ink-codes</CustomFormLabel>
                    <Box
                      p="3px 8px"
                      fontSize="0.75rem"
                      bg="#E2E8F0"
                      color="black"
                      borderRadius="md"
                      border="1px solid"
                      borderColor="#CBD5E0"
                      minH="1.5rem"
                      whiteSpace="pre-wrap"
                      wordBreak="break-word"
                      mt={1}
                    >
                      {resolveInkIds(printingPlate.printingFrontSide?.pantoneInkCodes)
                        .map((ink) => ink.materialName || ink.PANTONENAME || ink.name || "")
                        .filter(Boolean)
                        .join(" + ") || "-"}
                    </Box>
                    {errors.frontPantoneInkCodes && <FormErrorMessage>{errors.frontPantoneInkCodes}</FormErrorMessage>}
                  </FormControl>
                )}

                <FormControl isRequired isInvalid={errors.noOfFrontPlate}>
                  <CustomFormLabel>No. of Front Plate</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter No. of Front Plate"
                    value={printingPlate.noOfFrontPlate}
                    isReadOnly={true}
                    style={{ height: "1.2rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
                    mt={1}
                  />
                  {errors.noOfFrontPlate && <FormErrorMessage>{errors.noOfFrontPlate}</FormErrorMessage>}
                </FormControl>
              </Flex>
            )}

            {/* Back Side Column */}
            {hasBackColors && (
              <Flex direction="column" gap={4}>
                <FormControl>
                  <CustomFormLabel>Printing Back Color Code</CustomFormLabel>
                  <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center", minHeight: "2rem" }}>
                    {colorCodes.map((code) => {
                      const getCodeColor = (c) => {
                        switch (c) {
                          case "c": return "#00B5D8";
                          case "m": return "#D53F8C";
                          case "y": return "#ECC94B";
                          case "k": return "#000000";
                          case "pantone": return "#275B9B";
                          default: return "#3182CE";
                        }
                      };
                      const codeColor = getCodeColor(code);
                      const displayLabel = code === "pantone" ? "p" : code.toLowerCase();
                      return (
                        <div key={code} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span style={{ fontSize: "1rem", fontWeight: "600", color: "#4A5568" }}>{displayLabel}</span>
                          <Checkbox
                            isChecked={printingPlate.printingBackSide?.colors?.[code]}
                            isDisabled={true}
                            sx={{
                              opacity: "1 !important",
                              "& .chakra-checkbox__control": {
                                width: "18px",
                                height: "18px",
                                bg: printingPlate.printingBackSide?.colors?.[code] ? `${codeColor} !important` : "white !important",
                                borderColor: printingPlate.printingBackSide?.colors?.[code] ? `${codeColor} !important` : "#CBD5E0 !important",
                                borderWidth: "1.5px",
                                _disabled: { opacity: "1 !important" },
                              },
                              "& .chakra-checkbox__label": { display: "none" }
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </FormControl>

                {printingPlate.printingBackSide?.colors?.pantone && (
                  <FormControl isInvalid={!!errors.backPantoneInkCodes}>
                    <CustomFormLabel>Back Pantone ink-codes</CustomFormLabel>
                    <Box
                      p="3px 8px"
                      fontSize="0.75rem"
                      bg="#E2E8F0"
                      color="black"
                      borderRadius="md"
                      border="1px solid"
                      borderColor="#CBD5E0"
                      minH="1.5rem"
                      whiteSpace="pre-wrap"
                      wordBreak="break-word"
                      mt={1}
                    >
                      {resolveInkIds(printingPlate.printingBackSide?.pantoneInkCodes)
                        .map((ink) => ink.materialName || ink.PANTONENAME || ink.name || "")
                        .filter(Boolean)
                        .join(" + ") || "-"}
                    </Box>
                    {errors.backPantoneInkCodes && <FormErrorMessage>{errors.backPantoneInkCodes}</FormErrorMessage>}
                  </FormControl>
                )}

                <FormControl isRequired isInvalid={errors.noOfBackPlate}>
                  <CustomFormLabel>No. of Back Plate</CustomFormLabel>
                  <CustomInput
                    placeholder="Enter No. of Back Plate"
                    value={printingPlate.noOfBackPlate}
                    isReadOnly={true}
                    style={{ height: "1.2rem", fontSize: "0.75rem", backgroundColor: "#E2E8F0", cursor: "not-allowed" }}
                    mt={1}
                  />
                  {errors.noOfBackPlate && <FormErrorMessage>{errors.noOfBackPlate}</FormErrorMessage>}
                </FormControl>
              </Flex>
            )}
          </SimpleGrid>
        </SectionLayout>

        <SectionLayout>
          <Flex direction="column" gap={4} w="100%" mt={2}>
            {/* Row 1: Extra Plate Toggle & Basic Extra Info */}
            <Flex gap={6} w="100%" direction={{ base: "column", md: "row" }} wrap="wrap" alignItems="flex-start">
              <FormControl w={{ base: "100%", md: "120px" }}>
                <CustomFormLabel>Extra Plate?</CustomFormLabel>
                <CustomSelect isLoading={dropdownsLoading}
                  value={printingPlate.extraPlate ? "true" : "false"}
                  onChange={(e) => {
                    const isExtra = e.target.value === "true";
                    const updates = { extraPlate: isExtra };
                    if (!isExtra) {
                      isManualExtraPlatesRef.current = false;
                      updates.noOfExtraPlates = 0;
                      updates.extraFrontSide = {
                        colors: { c: false, m: false, y: false, k: false, pantone: false },
                        pantoneInkCodes: [],
                      };
                      updates.extraBackSide = {
                        colors: { c: false, m: false, y: false, k: false, pantone: false },
                        pantoneInkCodes: [],
                      };
                      updates.extraPlateDetails = {
                        front: { c: "", m: "", y: "", k: "" },
                        back: { c: "", m: "", y: "", k: "" },
                      };
                      updates.extraPlateEntries = [];
                      updates.extraEntryDesignerName = "";
                      updates.extraPlateColorReasons = {
                        front: { c: "", m: "", y: "", k: "", pantone: "" },
                        back: { c: "", m: "", y: "", k: "", pantone: "" },
                      };
                      updates.extraPlateReason = "";
                      updates.otherReason = "";
                      updates.extraPlateDate = "";
                    }
                    setPrintingPlate({ ...printingPlate, ...updates });
                  }}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.2rem", fontSize: "0.75rem" }}
                  mt={1}
                >
                  <option value="false">No</option>
                  <option value="true">Yes</option>
                </CustomSelect>
              </FormControl>

              {printingPlate.extraPlate && (
                <>
                  <FormControl
                    isRequired
                    isInvalid={errors.extraEntryDesignerName}
                    w={{ base: "100%", md: "200px" }}
                  >
                    <CustomFormLabel>Entry Designer Name</CustomFormLabel>
                    <CustomSelect isLoading={dropdownsLoading}
                      placeholder="Select Designer"
                      value={printingPlate.extraEntryDesignerName || ""}
                      onChange={(e) =>
                        setPrintingPlate((prev) => ({
                          ...prev,
                          extraEntryDesignerName: e.target.value,
                        }))
                      }
                      isReadOnly={isReadOnly}
                      style={{ height: "1.2rem", fontSize: "0.75rem" }}
                      mt={1}
                    >
                      {users.map((u) => (
                        <option key={u._id} value={u.name}>
                          {u.name}
                        </option>
                      ))}
                    </CustomSelect>
                    {errors.extraEntryDesignerName && <FormErrorMessage>{errors.extraEntryDesignerName}</FormErrorMessage>}
                  </FormControl>

                  {/* Extra Plate Date */}
                  <FormControl isRequired isInvalid={errors.extraPlateDate} w={{ base: "100%", md: "200px" }}>
                    <CustomFormLabel>Entry Date</CustomFormLabel>
                    <InputGroup>
                      <InputMask
                        mask="99/99/9999"
                        value={toDisplayDate(printingPlate.extraPlateDate)}
                        onChange={(e) => {
                          const stateVal = toStateDate(e.target.value);
                          setPrintingPlate({
                            ...printingPlate,
                            extraPlateDate: stateVal,
                          });
                        }}
                        disabled={isReadOnly}
                      >
                        {(inputProps) => (
                          <CustomInput
                            {...inputProps}
                            placeholder="DD/MM/YYYY"
                            isReadOnly={isReadOnly}
                            style={{ height: "1.2rem", fontSize: "0.75rem" }}
                            onKeyDown={(e) => {
                              if (inputProps.onKeyDown) inputProps.onKeyDown(e);
                              if (e.key === "Enter" && !isReadOnly) {
                                e.preventDefault();
                                extraDateInputRef.current?.showPicker();
                              }
                            }}
                          />
                        )}
                      </InputMask>
                      <InputRightElement h="1.2rem">
                        <Box
                          onClick={() => !isReadOnly && extraDateInputRef.current?.showPicker()}
                          tabIndex={-1}
                          aria-hidden="true"
                          cursor={isReadOnly ? "default" : "pointer"}
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          h="100%"
                          px={2}
                        >
                          <CalendarIcon color="gray.600" focusable={false} w="0.75rem" h="0.75rem" />
                        </Box>
                        <input
                          type="date"
                          ref={extraDateInputRef}
                          value={printingPlate.extraPlateDate || ""}
                          max={today}
                          tabIndex={-1}
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            opacity: 0,
                            width: "100%",
                            height: "100%",
                            cursor: "pointer",
                            pointerEvents: "none",
                            zIndex: -1,
                          }}
                          onChange={(e) => {
                            setPrintingPlate({
                              ...printingPlate,
                              extraPlateDate: e.target.value,
                            });
                          }}
                        />
                      </InputRightElement>
                    </InputGroup>
                    {errors.extraPlateDate && <FormErrorMessage>{errors.extraPlateDate}</FormErrorMessage>}
                  </FormControl>
                </>
              )}
            </Flex>

            {/* Row 2: Extra Front & Back Side (Side-by-Side) */}
            {printingPlate.extraPlate && (
              <Flex direction="column" gap={6} w="100%">
                {Array.isArray(printingPlate.extraPlateEntries) && printingPlate.extraPlateEntries.length > 0 && (
                  <Box w="100%">
                    <CustomFormLabel>Saved Extra Plate Entries</CustomFormLabel>
                    <Flex direction="column" gap={4} mt={2}>
                      {printingPlate.extraPlateEntries.map((entry, idx) => (
                        <Box key={`extra-entry-${idx}`} border="1px solid" borderColor="gray.200" borderRadius="md" p={3}>
                          <Text fontSize="sm" fontWeight="600" color="gray.700">{`Entry ${idx + 1}`}</Text>
                          <Text fontSize="xs" color="gray.600" mt={1}>
                            {entry?.entryDesignerName ? `Designer: ${entry.entryDesignerName}` : "Designer: -"}
                            {"  |  "}
                            {entry?.entryDate ? `Date: ${toDisplayDate(String(entry.entryDate).slice(0, 10))}` : "Date: -"}
                          </Text>
                          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={8} mt={2}>
                            {hasFrontColors && (
                              <Box>
                                <Text fontSize="xs" fontWeight="600" color="gray.600">Front</Text>
                                <Flex mt={2} direction="column" gap={2} alignItems="flex-start">
                                  {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                                    const checked = !!entry?.extraFrontSide?.colors?.[colorKey];
                                    const isCmyk = ["c", "m", "y", "k"].includes(colorKey);
                                    const pantoneDisplay = resolveInkIds(entry?.extraFrontSide?.pantoneInkCodes)
                                      .map((ink) => ink.materialName || ink.PANTONENAME || ink.name)
                                      .join(" + ");
                                    const reasonVal = entry?.extraPlateColorReasons?.front?.[colorKey] || "";

                                    return (
                                      <Flex key={`entry-${idx}-front-${colorKey}`} direction="column" gap={1} w="100%">
                                        <Flex direction="row" gap={3} alignItems="flex-start" w="100%">
                                          <Checkbox isChecked={checked} isDisabled={true} mt="2px">
                                            {colorKey.toUpperCase()}
                                          </Checkbox>
                                          {checked && isCmyk && (
                                            <CustomInput
                                              inputMode="numeric"
                                              value={entry?.extraPlateDetails?.front?.[colorKey] || ""}
                                              isReadOnly={true}
                                              style={{ height: "1.2rem", fontSize: "0.75rem", maxWidth: "140px", backgroundColor: "#E2E8F0" }}
                                            />
                                          )}
                                          {checked && (
                                            <Flex
                                              flex={1}
                                              wrap="wrap"
                                              gap={1.5}
                                              p="4px 8px"
                                              bg="#EDF2F7"
                                              borderRadius="md"
                                              minH="1.85rem"
                                              alignItems="center"
                                            >
                                              {reasonVal ? (
                                                reasonVal
                                                  .split(",")
                                                  .map((r) => r.trim())
                                                  .filter(Boolean)
                                                  .map((reason, rIdx) => (
                                                    <Box
                                                      key={rIdx}
                                                      bg="white"
                                                      color="gray.800"
                                                      border="1px solid"
                                                      borderColor="gray.200"
                                                      borderRadius="6px"
                                                      px={2.5}
                                                      py="2px"
                                                      fontSize="10px"
                                                      fontWeight="medium"
                                                      boxShadow="sm"
                                                    >
                                                      {reason}
                                                    </Box>
                                                  ))
                                              ) : (
                                                <Text fontSize="xs" color="gray.400">
                                                  Reason
                                                </Text>
                                              )}
                                            </Flex>
                                          )}
                                        </Flex>
                                        {checked && colorKey === "pantone" && pantoneDisplay && (
                                          <Box
                                            ml="28px"
                                            p="2px 8px"
                                            fontSize="0.75rem"
                                            bg="#E2E8F0"
                                            color="black"
                                            borderRadius="md"
                                            border="1px solid"
                                            borderColor="#CBD5E0"
                                            minH="1.5rem"
                                            whiteSpace="pre-wrap"
                                            wordBreak="break-word"
                                            mt={1}
                                          >
                                            {pantoneDisplay}
                                          </Box>
                                        )}
                                      </Flex>
                                    );
                                  })}
                                </Flex>
                              </Box>
                            )}

                            {hasBackColors && (
                              <Box>
                                <Text fontSize="xs" fontWeight="600" color="gray.600">Back</Text>
                                <Flex mt={2} direction="column" gap={2} alignItems="flex-start">
                                  {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                                    const checked = !!entry?.extraBackSide?.colors?.[colorKey];
                                    const isCmyk = ["c", "m", "y", "k"].includes(colorKey);
                                    const pantoneDisplay = resolveInkIds(entry?.extraBackSide?.pantoneInkCodes)
                                      .map((ink) => ink.materialName || ink.PANTONENAME || ink.name)
                                      .join(" + ");
                                    const reasonVal = entry?.extraPlateColorReasons?.back?.[colorKey] || "";

                                    return (
                                      <Flex key={`entry-${idx}-back-${colorKey}`} direction="column" gap={1} w="100%">
                                        <Flex direction="row" gap={3} alignItems="flex-start" w="100%">
                                          <Checkbox isChecked={checked} isDisabled={true} mt="2px">
                                            {colorKey.toUpperCase()}
                                          </Checkbox>
                                          {checked && isCmyk && (
                                            <CustomInput
                                              inputMode="numeric"
                                              value={entry?.extraPlateDetails?.back?.[colorKey] || ""}
                                              isReadOnly={true}
                                              style={{ height: "1.2rem", fontSize: "0.75rem", maxWidth: "140px", backgroundColor: "#E2E8F0" }}
                                            />
                                          )}
                                          {checked && (
                                            <Flex
                                              flex={1}
                                              wrap="wrap"
                                              gap={1.5}
                                              p="4px 8px"
                                              bg="#EDF2F7"
                                              borderRadius="md"
                                              minH="1.85rem"
                                              alignItems="center"
                                            >
                                              {reasonVal ? (
                                                reasonVal
                                                  .split(",")
                                                  .map((r) => r.trim())
                                                  .filter(Boolean)
                                                  .map((reason, rIdx) => (
                                                    <Box
                                                      key={rIdx}
                                                      bg="white"
                                                      color="gray.800"
                                                      border="1px solid"
                                                      borderColor="gray.200"
                                                      borderRadius="6px"
                                                      px={2.5}
                                                      py="2px"
                                                      fontSize="10px"
                                                      fontWeight="medium"
                                                      boxShadow="sm"
                                                    >
                                                      {reason}
                                                    </Box>
                                                  ))
                                              ) : (
                                                <Text fontSize="xs" color="gray.400">
                                                  Reason
                                                </Text>
                                              )}
                                            </Flex>
                                          )}
                                        </Flex>
                                        {checked && colorKey === "pantone" && pantoneDisplay && (
                                          <Box
                                            ml="28px"
                                            p="2px 8px"
                                            fontSize="0.75rem"
                                            bg="#E2E8F0"
                                            color="black"
                                            borderRadius="md"
                                            border="1px solid"
                                            borderColor="#CBD5E0"
                                            minH="1.5rem"
                                            whiteSpace="pre-wrap"
                                            wordBreak="break-word"
                                            mt={1}
                                          >
                                            {pantoneDisplay}
                                          </Box>
                                        )}
                                      </Flex>
                                    );
                                  })}
                                </Flex>
                              </Box>
                            )}
                          </SimpleGrid>
                        </Box>
                      ))}
                    </Flex>
                  </Box>
                )}

                <Box w="100%">
                  <CustomFormLabel>New Extra Plate Entry</CustomFormLabel>
                  <SimpleGrid columns={{ base: 1, md: 2 }} spacing={10} w="100%" mt={2}>
                    {/* Extra Front Column */}
                    {hasFrontColors && (
                      <FormControl isRequired isInvalid={!!errors.extraFrontColors} w="100%">
                        <CustomFormLabel>Extra Front Color Code</CustomFormLabel>
                        <Flex mt={1} direction="column" gap={2} alignItems="flex-start">
                          {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                            const getCodeColor = (c) => {
                              switch (c) {
                                case "c": return "#00B5D8";
                                case "m": return "#D53F8C";
                                case "y": return "#ECC94B";
                                case "k": return "#000000";
                                case "pantone": return "#3182CE";
                                default: return "#3182CE";
                              }
                            };
                            const codeColor = getCodeColor(colorKey);
                            const isCmyk = ["c", "m", "y", "k"].includes(colorKey);
                            const isChecked = !!printingPlate.extraFrontSide?.colors?.[colorKey];
                            return (
                              <Flex key={colorKey} direction="row" gap={3} alignItems="center" w="100%">
                                <Checkbox
                                  isChecked={isChecked}
                                  onChange={(e) => {
                                    isManualExtraPlatesRef.current = false;
                                    const checked = e.target.checked;
                                    setPrintingPlate((prev) => ({
                                      ...prev,
                                      extraFrontSide: {
                                        ...prev.extraFrontSide,
                                        colors: { ...prev.extraFrontSide.colors, [colorKey]: checked },
                                      },
                                      extraPlateDetails:
                                        !checked && ["c", "m", "y", "k"].includes(colorKey)
                                          ? { ...prev.extraPlateDetails, front: { ...prev.extraPlateDetails?.front, [colorKey]: "" } }
                                          : prev.extraPlateDetails,
                                      extraPlateColorReasons:
                                        !checked
                                          ? {
                                            ...(prev.extraPlateColorReasons || {}),
                                            front: { ...(prev.extraPlateColorReasons?.front || {}), [colorKey]: "" },
                                          }
                                          : prev.extraPlateColorReasons,
                                    }));
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      if (isReadOnly) return;
                                      isManualExtraPlatesRef.current = false;
                                      setPrintingPlate((prev) => {
                                        const nextChecked = !prev.extraFrontSide?.colors?.[colorKey];
                                        return {
                                          ...prev,
                                          extraFrontSide: {
                                            ...prev.extraFrontSide,
                                            colors: { ...prev.extraFrontSide.colors, [colorKey]: nextChecked },
                                          },
                                          extraPlateDetails:
                                            !nextChecked && ["c", "m", "y", "k"].includes(colorKey)
                                              ? { ...prev.extraPlateDetails, front: { ...prev.extraPlateDetails?.front, [colorKey]: "" } }
                                              : prev.extraPlateDetails,
                                          extraPlateColorReasons:
                                            !nextChecked
                                              ? {
                                                ...(prev.extraPlateColorReasons || {}),
                                                front: { ...(prev.extraPlateColorReasons?.front || {}), [colorKey]: "" },
                                              }
                                              : prev.extraPlateColorReasons,
                                        };
                                      });
                                    }
                                  }}
                                  isDisabled={isReadOnly}
                                  sx={{
                                    "& .chakra-checkbox__control": {
                                      width: "18px", height: "18px",
                                      bg: isChecked ? `${codeColor} !important` : "white !important",
                                      borderColor: isChecked ? `${codeColor} !important` : "#CBD5E0 !important",
                                    },
                                    "& .chakra-checkbox__label": { fontWeight: "500", fontSize: "0.85rem" }
                                  }}
                                >
                                  {colorKey.toUpperCase()}
                                </Checkbox>

                                {isCmyk && isChecked && (
                                  <CustomInput
                                    inputMode="numeric"
                                    placeholder={`${colorKey.toUpperCase()} (1-9)`}
                                    value={printingPlate.extraPlateDetails?.front?.[colorKey] || ""}
                                    onChange={(e) => {
                                      const nextVal = sanitizeSingleDigit1to9(e.target.value);
                                      setPrintingPlate((prev) => ({
                                        ...prev,
                                        extraPlateDetails: {
                                          ...prev.extraPlateDetails,
                                          front: { ...prev.extraPlateDetails?.front, [colorKey]: nextVal },
                                        },
                                      }));
                                    }}
                                    isReadOnly={isReadOnly}
                                    style={{ height: "1.2rem", fontSize: "0.75rem", maxWidth: "140px" }}
                                  />
                                )}
                                {isChecked && (
                                  <Box flex="1" minW={0}>
                                    <FormControl
                                      isRequired
                                      isInvalid={!!errors?.extraPlateColorReasons?.front?.[colorKey]}
                                    >
                                      {(() => {
                                        const rawReasonStr = printingPlate.extraPlateColorReasons?.front?.[colorKey] || "";
                                        const { selected, otherText } = parseColorReason(rawReasonStr);
                                        const currentOtherVal = printingPlate.extraPlateColorOtherReasons?.front?.[colorKey] ?? otherText;

                                        return (
                                          <CustomMultiSelect isLoading={dropdownsLoading}
                                            placeholder="Reason"
                                            options={EXTRA_PLATE_REASON_OPTIONS}
                                            menuListProps={{ minW: "220px", maxH: "150px" }}
                                            value={selected}
                                            isReadOnly={isReadOnly}
                                            otherValue={currentOtherVal}
                                            otherPlaceholder="Type reason..."
                                            onOtherValueChange={(val) => {
                                              setPrintingPlate((prev) => {
                                                const nextOtherReasons = {
                                                  ...(prev.extraPlateColorOtherReasons || {}),
                                                  front: {
                                                    ...(prev.extraPlateColorOtherReasons?.front || {}),
                                                    [colorKey]: val,
                                                  },
                                                };
                                                const nextReasonStr = formatColorReason(selected, val);
                                                return {
                                                  ...prev,
                                                  extraPlateColorOtherReasons: nextOtherReasons,
                                                  extraPlateColorReasons: {
                                                    ...(prev.extraPlateColorReasons || {}),
                                                    front: {
                                                      ...(prev.extraPlateColorReasons?.front || {}),
                                                      [colorKey]: nextReasonStr,
                                                    },
                                                  },
                                                };
                                              });
                                            }}
                                            onChange={(newSelected) => {
                                              setPrintingPlate((prev) => {
                                                const hasOther = (newSelected || []).includes("Other");
                                                const nextOtherVal = hasOther ? currentOtherVal : "";
                                                const nextReasonStr = formatColorReason(newSelected, nextOtherVal);
                                                return {
                                                  ...prev,
                                                  extraPlateColorOtherReasons: {
                                                    ...(prev.extraPlateColorOtherReasons || {}),
                                                    front: {
                                                      ...(prev.extraPlateColorOtherReasons?.front || {}),
                                                      [colorKey]: nextOtherVal,
                                                    },
                                                  },
                                                  extraPlateColorReasons: {
                                                    ...(prev.extraPlateColorReasons || {}),
                                                    front: {
                                                      ...(prev.extraPlateColorReasons?.front || {}),
                                                      [colorKey]: nextReasonStr,
                                                    },
                                                  },
                                                };
                                              });
                                            }}
                                          />
                                        );
                                      })()}
                                      {errors?.extraPlateColorReasons?.front?.[colorKey] && (
                                        <FormErrorMessage fontSize="xs">
                                          {errors.extraPlateColorReasons.front[colorKey]}
                                        </FormErrorMessage>
                                      )}
                                    </FormControl>
                                  </Box>
                                )}
                              </Flex>
                            );
                          })}
                        </Flex>
                        {printingPlate.extraFrontSide?.colors?.pantone && (
                          <Box w="100%" mt={2}>
                            <CustomFormLabel fontSize="0.75rem">Ink Chemical (Front)</CustomFormLabel>
                            <CustomMultiSelect isLoading={dropdownsLoading}
                              placeholder="Select Ink"
                              value={printingPlate.extraFrontSide.pantoneInkCodes || []}
                              options={inkAndChemicalOptions}
                              onChange={(e) => {
                                isManualExtraPlatesRef.current = false;
                                setPrintingPlate((prev) => ({
                                  ...prev,
                                  extraFrontSide: { ...prev.extraFrontSide, pantoneInkCodes: Array.isArray(e) ? e.filter(Boolean) : [] }
                                }));
                              }}
                              isReadOnly={isReadOnly}
                            />
                            {errors.extraFrontPantoneInkCodes && <Text color="red.500" fontSize="xs">{errors.extraFrontPantoneInkCodes}</Text>}
                          </Box>
                        )}
                        {errors.extraFrontColors && <FormErrorMessage>{errors.extraFrontColors}</FormErrorMessage>}
                      </FormControl>
                    )}

                    {/* Extra Back Column */}
                    {hasBackColors && (
                      <FormControl isRequired isInvalid={!!errors.extraBackColors} w="100%">
                        <CustomFormLabel>Extra Back Color Code</CustomFormLabel>
                        <Flex mt={1} direction="column" gap={2} alignItems="flex-start">
                          {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                            const getCodeColor = (c) => {
                              switch (c) {
                                case "c": return "#00B5D8";
                                case "m": return "#D53F8C";
                                case "y": return "#ECC94B";
                                case "k": return "#000000";
                                case "pantone": return "#3182CE";
                                default: return "#3182CE";
                              }
                            };
                            const codeColor = getCodeColor(colorKey);
                            const isCmyk = ["c", "m", "y", "k"].includes(colorKey);
                            const isChecked = !!printingPlate.extraBackSide?.colors?.[colorKey];
                            return (
                              <Flex key={colorKey} direction="row" gap={3} alignItems="center" w="100%">
                                <Checkbox
                                  isChecked={isChecked}
                                  onChange={(e) => {
                                    isManualExtraPlatesRef.current = false;
                                    const checked = e.target.checked;
                                    setPrintingPlate((prev) => ({
                                      ...prev,
                                      extraBackSide: {
                                        ...prev.extraBackSide,
                                        colors: { ...prev.extraBackSide.colors, [colorKey]: checked },
                                      },
                                      extraPlateDetails:
                                        !checked && ["c", "m", "y", "k"].includes(colorKey)
                                          ? { ...prev.extraPlateDetails, back: { ...prev.extraPlateDetails?.back, [colorKey]: "" } }
                                          : prev.extraPlateDetails,
                                      extraPlateColorReasons:
                                        !checked
                                          ? {
                                            ...(prev.extraPlateColorReasons || {}),
                                            back: { ...(prev.extraPlateColorReasons?.back || {}), [colorKey]: "" },
                                          }
                                          : prev.extraPlateColorReasons,
                                    }));
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      if (isReadOnly) return;
                                      isManualExtraPlatesRef.current = false;
                                      setPrintingPlate((prev) => {
                                        const nextChecked = !prev.extraBackSide?.colors?.[colorKey];
                                        return {
                                          ...prev,
                                          extraBackSide: {
                                            ...prev.extraBackSide,
                                            colors: { ...prev.extraBackSide.colors, [colorKey]: nextChecked },
                                          },
                                          extraPlateDetails:
                                            !nextChecked && ["c", "m", "y", "k"].includes(colorKey)
                                              ? { ...prev.extraPlateDetails, back: { ...prev.extraPlateDetails?.back, [colorKey]: "" } }
                                              : prev.extraPlateDetails,
                                          extraPlateColorReasons:
                                            !nextChecked
                                              ? {
                                                ...(prev.extraPlateColorReasons || {}),
                                                back: { ...(prev.extraPlateColorReasons?.back || {}), [colorKey]: "" },
                                              }
                                              : prev.extraPlateColorReasons,
                                        };
                                      });
                                    }
                                  }}
                                  isDisabled={isReadOnly}
                                  sx={{
                                    "& .chakra-checkbox__control": {
                                      width: "18px", height: "18px",
                                      bg: isChecked ? `${codeColor} !important` : "white !important",
                                      borderColor: isChecked ? `${codeColor} !important` : "#CBD5E0 !important",
                                    },
                                    "& .chakra-checkbox__label": { fontWeight: "500", fontSize: "0.85rem" }
                                  }}
                                >
                                  {colorKey.toUpperCase()}
                                </Checkbox>

                                {isCmyk && isChecked && (
                                  <CustomInput
                                    inputMode="numeric"
                                    placeholder={`${colorKey.toUpperCase()} (1-9)`}
                                    value={printingPlate.extraPlateDetails?.back?.[colorKey] || ""}
                                    onChange={(e) => {
                                      const nextVal = sanitizeSingleDigit1to9(e.target.value);
                                      setPrintingPlate((prev) => ({
                                        ...prev,
                                        extraPlateDetails: {
                                          ...prev.extraPlateDetails,
                                          back: { ...prev.extraPlateDetails?.back, [colorKey]: nextVal },
                                        },
                                      }));
                                    }}
                                    isReadOnly={isReadOnly}
                                    style={{ height: "1.2rem", fontSize: "0.75rem", maxWidth: "140px" }}
                                  />
                                )}
                                {isChecked && (
                                  <Box flex="1" minW={0}>
                                    <FormControl
                                      isRequired
                                      isInvalid={!!errors?.extraPlateColorReasons?.back?.[colorKey]}
                                    >
                                      {(() => {
                                        const rawReasonStr = printingPlate.extraPlateColorReasons?.back?.[colorKey] || "";
                                        const { selected, otherText } = parseColorReason(rawReasonStr);
                                        const currentOtherVal = printingPlate.extraPlateColorOtherReasons?.back?.[colorKey] ?? otherText;

                                        return (
                                          <CustomMultiSelect isLoading={dropdownsLoading}
                                            placeholder="Reason"
                                            options={EXTRA_PLATE_REASON_OPTIONS}
                                            menuListProps={{ minW: "220px", maxH: "150px" }}
                                            value={selected}
                                            isReadOnly={isReadOnly}
                                            otherValue={currentOtherVal}
                                            otherPlaceholder="Type reason..."
                                            onOtherValueChange={(val) => {
                                              setPrintingPlate((prev) => {
                                                const nextOtherReasons = {
                                                  ...(prev.extraPlateColorOtherReasons || {}),
                                                  back: {
                                                    ...(prev.extraPlateColorOtherReasons?.back || {}),
                                                    [colorKey]: val,
                                                  },
                                                };
                                                const nextReasonStr = formatColorReason(selected, val);
                                                return {
                                                  ...prev,
                                                  extraPlateColorOtherReasons: nextOtherReasons,
                                                  extraPlateColorReasons: {
                                                    ...(prev.extraPlateColorReasons || {}),
                                                    back: {
                                                      ...(prev.extraPlateColorReasons?.back || {}),
                                                      [colorKey]: nextReasonStr,
                                                    },
                                                  },
                                                };
                                              });
                                            }}
                                            onChange={(newSelected) => {
                                              setPrintingPlate((prev) => {
                                                const hasOther = (newSelected || []).includes("Other");
                                                const nextOtherVal = hasOther ? currentOtherVal : "";
                                                const nextReasonStr = formatColorReason(newSelected, nextOtherVal);
                                                return {
                                                  ...prev,
                                                  extraPlateColorOtherReasons: {
                                                    ...(prev.extraPlateColorOtherReasons || {}),
                                                    back: {
                                                      ...(prev.extraPlateColorOtherReasons?.back || {}),
                                                      [colorKey]: nextOtherVal,
                                                    },
                                                  },
                                                  extraPlateColorReasons: {
                                                    ...(prev.extraPlateColorReasons || {}),
                                                    back: {
                                                      ...(prev.extraPlateColorReasons?.back || {}),
                                                      [colorKey]: nextReasonStr,
                                                    },
                                                  },
                                                };
                                              });
                                            }}
                                          />
                                        );
                                      })()}
                                      {errors?.extraPlateColorReasons?.back?.[colorKey] && (
                                        <FormErrorMessage fontSize="xs">
                                          {errors.extraPlateColorReasons.back[colorKey]}
                                        </FormErrorMessage>
                                      )}
                                    </FormControl>
                                  </Box>
                                )}
                              </Flex>
                            );
                          })}
                        </Flex>
                        {printingPlate.extraBackSide?.colors?.pantone && (
                          <Box w="100%" mt={2}>
                            <CustomFormLabel fontSize="0.75rem">Ink Chemical (Back)</CustomFormLabel>
                            <CustomMultiSelect isLoading={dropdownsLoading}
                              placeholder="Select Ink"
                              value={printingPlate.extraBackSide.pantoneInkCodes || []}
                              options={inkAndChemicalOptions}
                              onChange={(e) => {
                                isManualExtraPlatesRef.current = false;
                                setPrintingPlate((prev) => ({
                                  ...prev,
                                  extraBackSide: { ...prev.extraBackSide, pantoneInkCodes: Array.isArray(e) ? e.filter(Boolean) : [] }
                                }));
                              }}
                              isReadOnly={isReadOnly}
                            />
                            {errors.extraBackPantoneInkCodes && <Text color="red.500" fontSize="xs">{errors.extraBackPantoneInkCodes}</Text>}
                          </Box>
                        )}
                        {errors.extraBackColors && <FormErrorMessage>{errors.extraBackColors}</FormErrorMessage>}
                      </FormControl>
                    )}
                  </SimpleGrid>
                </Box>
              </Flex>
            )}



            {/* Row 3: Designer Name + Status Fields */}
            <Flex
              gap={6}
              w="100%"
              direction={{ base: "column", md: "row" }}
              wrap="wrap"
              alignItems="flex-start"
            >

              {/* Designer Name */}
              {/* <FormControl w="200px" isRequired isInvalid={errors.designerName}>
                <CustomFormLabel>Designer Name</CustomFormLabel>
                <CustomSelect isLoading={dropdownsLoading}
                  placeholder="Select Designer Name"
                  value={printingPlate.designerName || ""}
                  onChange={(e) =>
                    setPrintingPlate({
                      ...printingPlate,
                      designerName: e.target.value,
                    })
                  }
                  isReadOnly={isReadOnly}
                  style={{ height: "1.2rem", fontSize: "0.75rem" }}
                >
                  {users.map((u) => (
                    <option key={u._id} value={u.name}>
                      {u.name}
                    </option>
                  ))}
                </CustomSelect>
                {errors.designerName && (
                  <FormErrorMessage>{errors.designerName}</FormErrorMessage>
                )}
              </FormControl> */}

              {/* Printing Plate Status — Displays all Sent N badges (e.g. Sent 1, Sent 2, Sent 3...) */}
              {id && (
                <FormControl minW="200px" maxW="320px">
                  <CustomFormLabel>Printing Plate Status</CustomFormLabel>
                  <Box mt={1}>
                    {(() => {
                      const rawStatus = (printingPlate.printingPlateStatus || "pending").toString();
                      if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
                        return (
                          <Badge colorScheme="teal" fontSize="0.75rem" px={3} py={1} borderRadius="md" textTransform="none">
                            Complete
                          </Badge>
                        );
                      }
                      const sentLogsCount = (printingPlate.plateLogs || []).filter(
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

              {/* Status */}
              <Box w="200px">
                <StatusSelect
                  formData={printingPlate}
                  setFormData={setPrintingPlate}
                  errors={errors}
                  isReadOnly={isReadOnly}
                />
              </Box>

              {/* Send to Vendor — always enabled, allows multiple sends */}
              {!isReadOnly && (
                <FormControl w="200px">
                  <CustomFormLabel>Send to Vendor</CustomFormLabel>
                  <CustomSelect
                    value={printingPlate.sendPlate || "No"}
                    onChange={(e) =>
                      setPrintingPlate((prev) => ({ ...prev, sendPlate: e.target.value, emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.value === "Yes" } }))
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
                <CreatedInfoFields
                  createdAt={printingPlate.createdAt}
                  createdBy={printingPlate.createdBy}
                  colSpan={2}
                />
              )}
            </Flex>
          </Flex>
        </SectionLayout>

        {/* ================================================================
            NEW SECTION: Send Plate to Vendor
        ================================================================= */}
        {id && printingPlate.sendPlate === "Yes" && (
          <>
            <Divider mt={4} mb={0} />
            <Flex justify="space-between" align="center" mt={2} mb={2}>
              <Text fontSize="md" fontWeight="bold" color={"#4C585B"}>
                Send Printing Plate to Vendor
              </Text>
              {printingPlate.plateStatus !== "Not Sent" && (
                <Badge colorScheme={getPlateStatusColor(printingPlate.plateStatus)} fontSize="0.7rem" px={2} py={1}>
                  {printingPlate.plateStatus}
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
                          value={printingPlate.plateRequirements}
                          onChange={(e) => {
                            setPrintingPlate((prev) => ({ ...prev, plateRequirements: e.target.value }));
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
                            value={printingPlate.plateFileUrl || ""}
                            onChange={(e) => {
                              const val = e.target.value;
                              setPrintingPlate((prev) => ({ ...prev, plateFileUrl: val }));
                              if (val.trim() && /https?:\/\/(?:www\.)?drive\.google\.com\//i.test(val.trim())) {
                                clearSendPlateError("plateFileUrl");
                              }
                            }}
                            isReadOnly={isReadOnly}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          />
                          {(() => {
                            if (isReadOnly) return null;
                            const logs = printingPlate.plateLogs || [];
                            const lastSendLog = [...logs]
                              .reverse()
                              .find(log => (log.action && (log.action.includes("Sent to Vendor") || /sent\s+\d+/i.test(log.action))) || log.action === "Email Delivery Failure");

                            const isFailed = lastSendLog?.action === "Email Delivery Failure";
                            const isNotSentYet = !lastSendLog;
                            const currentStatus = (printingPlate.printingPlateStatus || "").toString().toLowerCase();
                            const isSentOrComplete =
                              currentStatus.startsWith("sent") ||
                              currentStatus === "complete" ||
                              currentStatus === "done" ||
                              printingPlate.status === 2 ||
                              printingPlate.status === "2" ||
                              logs.some(l => l.action && (/sent\s+to\s+vendor/i.test(l.action) || /^sent\s+\d+/i.test(l.action) || /\(sent\s+\d+\)/i.test(l.action)));

                            const showSendButton = isNotSentYet || isFailed || (isSentOrComplete && !!id);
                            if (!showSendButton) return null;

                            const buttonLabel = "Send Printing Plate to Vendor";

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
                    </VStack>
                  </GridItem>

                  <GridItem gridColumn={{ base: "span 24", md: "span 12" }}>
                    <FormControl isInvalid={sendPlateErrors.emailRecipients} mb={(printingPlate.emailRecipients?.sendToVendor || printingPlate.emailRecipients?.sendToManual) ? 2 : 0}>
                      <CustomFormLabel>
                        Email Recipients <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>

                      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
                        <VStack align="stretch" spacing={1.5}>
                          <Checkbox
                            size="sm"
                            isChecked={printingPlate.emailRecipients?.sendToVendor}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setPrintingPlate((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToVendor: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Vendor Email
                          </Checkbox>
                          {printingPlate.emailRecipients?.sendToVendor && (
                            (() => {
                              const vendorId = typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName;
                              const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                              const vendorEmail =
                                printingPlate.vendorEmail ||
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
                            isChecked={printingPlate.emailRecipients?.sendToManual}
                            isDisabled={isReadOnly}
                            onChange={(e) => {
                              setPrintingPlate((prev) => ({
                                ...prev,
                                emailRecipients: { ...prev.emailRecipients, sendToManual: e.target.checked },
                              }));
                              clearSendPlateError("emailRecipients");
                            }}
                          >
                            Any Other(CC)
                          </Checkbox>
                          {printingPlate.emailRecipients?.sendToManual && (
                            <FormControl isInvalid={!!sendPlateErrors.manualEmail}>
                              <CustomInput
                                type="email"
                                placeholder="Enter email address"
                                value={printingPlate.emailRecipients?.manualEmail || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPrintingPlate((prev) => ({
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
                                  const manualEmailVal = (printingPlate.emailRecipients?.manualEmail || "").trim();
                                  const emailRegexStrict = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
                                  if (manualEmailVal && !emailRegexStrict.test(manualEmailVal)) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Invalid email address." }));
                                  } else if (!manualEmailVal) {
                                    setSendPlateErrors((prev) => ({ ...prev, manualEmail: "Email address is required when Any Other(CC) is selected." }));
                                  } else {
                                    const vendorId = typeof printingPlate.vendorName === 'object' ? printingPlate.vendorName?._id : printingPlate.vendorName;
                                    const selectedVendorFromList = vendors.find((v) => v._id === vendorId);
                                    const defaultEmail =
                                      (typeof printingPlate.vendorName === 'object' ? (printingPlate.vendorName?.email || printingPlate.vendorName?.concernPersonEmail) : null) ||
                                      selectedVendorFromList?.email ||
                                      selectedVendorFromList?.concernPersonEmail || "";
                                    const currentVendorEmail = (printingPlate.vendorEmail !== undefined ? printingPlate.vendorEmail : defaultEmail || "").trim().toLowerCase();
                                    if (printingPlate.emailRecipients?.sendToVendor && currentVendorEmail && manualEmailVal.toLowerCase() === currentVendorEmail) {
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
        {(id || plate._id) && displayPlateLogs.length > 0 && (
          <>
            <Divider mt={6} mb={2} />
            <Text fontSize="md" fontWeight="bold" color={"#4C585B"} mb={4}>
              History & Tracking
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
          path="printing-plate"
          id={id}
          words="printing plate"
          plateStatus={printingPlate.plateStatus}
          vendor={printingPlate.vendorName}
          isReadOnly={isReadOnly}
          onChange={(doc) => setPrintingPlate((prev) => ({ ...prev, plateStatus: doc?.plateStatus, printingPlateStatus: doc?.printingPlateStatus }))}
        />
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={id ? !isDirty : false}
                style={{ height: "1.2rem", fontSize: "0.75rem" }}
              >
                {id ? "Update" : "Create +"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => {
                  if (onClose) onClose();
                  else navigate("/admin/printing-plate");
                }}
                style={{ height: "1.2rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          ) : (
            <CustomButton
              designType={3}
              onClick={onClose}
              style={{ height: "1.2rem", fontSize: "0.75rem" }}
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>

        {/* Add New Ink and Chemical Modal */}
        <CustomInkAndChemical
          isOpen={isInkAndChemicalOpen}
          onClose={() => setIsInkAndChemicalOpen(false)}
          onSuccess={async () => {
            try {
              const res = await inkAndChemicalService.getAll();
              if (res.status) {
                const respData = res?.data?.data?.data || res?.data?.data || res?.data || [];
                setInkAndChemicals(Array.isArray(respData) ? respData : []);
              }
            } catch (err) {
              console.error("Error fetching ink and chemicals:", err);
            }
            setIsInkAndChemicalOpen(false);
          }}
        />

        {/* Add New Vendor Modal */}
        <CustomVendorModel
          isOpen={vendorModal.isOpen}
          onClose={vendorModal.onClose}
          onSuccess={handleNewVendorSuccess}
        />
      </FormLayout>
    </>
  );
}
