//salesorderbookingupdateform.jsx

import { Helmet } from "react-helmet";
import { salesOrderBookingService, laminationService, bindingService, pestingService, inkAndChemicalService } from "../../../../api/services";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useUser } from "../../../../Admin/context/UserContext";
import { useSearchParams } from "react-router-dom";
import { apiClient } from "../../../../api";
import UpdateQuantityModal from "./components/UpdateQuantityModal";
import { savedProcessSide } from "../../utils/processSide";
import OrderIncreasePanel from "../../../inventory/components/OrderIncreasePanel";
import { BiRevision, BiPlus, BiChevronDown, BiChevronUp } from "react-icons/bi";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import {
  Box,
  Flex,
  Checkbox,
  Divider,
  FormControl,
  FormErrorMessage,
  Heading,
  HStack,
  SimpleGrid,
  Grid,
  GridItem,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Text,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Button,
  VStack,
  Wrap,
  WrapItem,
  Tag,
  Badge,
  Select,
  Input,
  Radio,
  RadioGroup,
  Textarea,
  FormLabel,
  Stack,
  StackDivider,
} from "@chakra-ui/react";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import SobApprovalPanel from "./components/SobApprovalPanel";
import OtherProcesses from "./components/OtherProcesses";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import StatusSelect from "../../../../Admin/components/StatusSelect";
import CustomMultiSelect from "../../../../shared/components/forms/CustomMultiSelect";
import CustomInkAndChemical from "../../../../shared/components/modals/CustomInkAndChemical";
import _ from "../../../../utils/lodashLite";
import { formatToMonthYear, toDDMMYYYY } from "../../../../utils/dateUtils";
import { formatDateTimeWithSecondsForDisplay } from "../../../../utils/dateHelpers";

// Helper function - defined outside component to avoid hoisting issues
const normalizeId = (id) => {
  if (!id) return null;
  if (typeof id === "object" && id._id) return String(id._id);
  return String(id);
};

const formatRate = (val) => {
  if (val === undefined || val === null || val === "") return "";
  const num = Number(val);
  if (isNaN(num)) return String(val);
  // Up to 4 decimals, as the order keeps its rate (₹0.185): never rounded to 2, which the order then refused
  if (String(val).includes(".") || num % 1 !== 0) {
    const four = num.toFixed(4).replace(/0+$/, "");
    return four.split(".")[1]?.length >= 2 ? four : num.toFixed(2);
  }
  return String(val);
};
/** The order's reasons for a rate other than the product's (the server's RATE_CHANGE_REASONS) */
const RATE_REASONS = ["Price Hike", "GSM Change", "Paper Change", "Process Change", "Other"];

const LAMINATION_PARENT_NAMES = ["Silver", "3D Silver"];
const LAMINATION_DEPENDENT_NAMES = ["Gloss Thermal", "Matte Thermal", "Velvet"];

const normalizeLaminationName = (value) =>
  String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

const isParentLaminationName = (name) =>
  LAMINATION_PARENT_NAMES.some((parent) => normalizeLaminationName(parent) === normalizeLaminationName(name));

const isDependentLaminationName = (name) =>
  LAMINATION_DEPENDENT_NAMES.some((finish) => normalizeLaminationName(finish) === normalizeLaminationName(name));

const toArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

const getLaminationName = (value, laminations = []) => {
  if (!value) return "";
  if (typeof value === "object") {
    return value.name || value.laminationName || "";
  }

  const raw = String(value);
  const found = (laminations || []).find((item) => {
    const itemId = normalizeId(item?._id || item?.id);
    return itemId === raw || normalizeLaminationName(item?.name || item?.laminationName) === normalizeLaminationName(raw);
  });

  return found?.name || found?.laminationName || raw;
};

const hasLaminationParent = (values, laminations = []) =>
  toArray(values).some((value) => isParentLaminationName(getLaminationName(value, laminations)));

const hasLaminationDependent = (values, laminations = []) =>
  toArray(values).some((value) => isDependentLaminationName(getLaminationName(value, laminations)));

const cleanLaminationSelection = (values, laminations = []) => {
  const list = toArray(values);
  return [...new Set(list)];
};
export default function SalesOrderBookingUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const { isSuperAdmin, user } = useUser();
  const [isQtyModalOpen, setIsQtyModalOpen] = useState(false);

  const isAdminOrSuperAdmin = useMemo(() => {
    if (isSuperAdmin) return true;
    return user?.roles?.some(role => {
      const name = typeof role === "object" ? role?.roleName : role;
      return name && (name.toLowerCase().includes("admin") || name.toLowerCase().includes("super admin"));
    });
  }, [user, isSuperAdmin]);
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly });

  const fetchFreshSobData = async () => {
    if (!id) return;
    try {
      const res = await salesOrderBookingService.getById(id);
      if (res && res.data) {
        const respData = res.data;
        if (respData.salesOrderBookingStatus) setSavedSobStatus(respData.salesOrderBookingStatus);
        setSalesOrderBooking((prev) => ({
          ...prev,
          totalQuantity: respData.totalQuantity,
          batches: Array.isArray(respData.batches) ? respData.batches : [],
          noOfBatches: respData.noOfBatches || (respData.batches ? respData.batches.length : 0),
          isBatchRequired: respData.isBatchRequired || prev.isBatchRequired,
          quantityLogs: Array.isArray(respData.quantityLogs) ? respData.quantityLogs : [],
          salesOrderBookingStatus: respData.salesOrderBookingStatus || prev.salesOrderBookingStatus,
          updatedAt: respData.updatedAt || prev.updatedAt,
        }));
      }
    } catch (err) {
      console.error("Failed to refetch SOB data:", err);
    }
  };

  // Fetch dropdowns using centralized hook with caching for maximum performance
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    coatings: { endpoint: "/coating", params: { status: "all", limit: 500 } },
    laminations: { endpoint: "/lamination", params: { status: "all", limit: 500 } },
    orderModes: { endpoint: "/order-mode", params: { status: "all", limit: 500 } },
    clients: { endpoint: "/client", params: { status: "all", limit: 10000 } },
    products: { endpoint: "/product", params: { status: "all", limit: 5000 } },
    rawPaperTypes: { endpoint: "/paper-type", params: { status: "all", limit: 1000 } },
    rawCategories: { endpoint: "/category/all", params: { status: "all", limit: 500 } },
    inkAndChemicals: { endpoint: "/ink-and-chemical", params: { status: "all", limit: 50000 } },
    bindings: { endpoint: "/binding", params: { status: "all", limit: 500 } },
  }, { useCache: true });
  const {
    coatings = [],
    laminations = [],
    orderModes = [],
    clients = [],
    products = [],
    rawPaperTypes = [],
    rawCategories = [],
    inkAndChemicals = [],
    bindings = [],
  } = dropdowns;

  // Process paper types (dedupe and sort) - fully dynamic from API
  const allPaperTypes = useMemo(() => {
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
    return uniquePapers.sort((a, b) => (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase()));
  }, [rawPaperTypes]);

  // Process categories (dedupe and sort) - fully dynamic from API
  const allCategories = useMemo(() => {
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

  const [isLaminationOpen, setIsLaminationOpen] = useState(false);
  const [isPestingOpen, setIsPestingOpen] = useState(false);
  const [salesOrderBooking, setSalesOrderBooking] = useState({
    status: "1",
    clientLabel: "",
    productLabel: "",
    orderModeLabel: "",
    categoryLabel: "",
    paperTypeLabel: "",
    foilsFrontSideDetails: [],
    foilsBackSideDetails: [],
  });

  const isEmbossChecked = salesOrderBooking.emboss && salesOrderBooking.emboss !== "no" && salesOrderBooking.emboss !== "";

  const getEmbossTypes = (embossVal) => {
    if (!embossVal || embossVal === "yes" || embossVal === "no") return [];
    return embossVal.split(",").map(s => s.trim()).filter(Boolean);
  };

  const handleEmbossTypeToggle = (type, checked) => {
    let currentTypes = getEmbossTypes(salesOrderBooking.emboss);
    if (checked) {
      if (!currentTypes.includes(type)) {
        currentTypes.push(type);
      }
    } else {
      currentTypes = currentTypes.filter(t => t !== type);
    }
    setSalesOrderBooking({
      ...salesOrderBooking,
      emboss: currentTypes.length > 0 ? currentTypes.join(", ") : "no"
    });
  };

  // Get selected category object (with immediate fallback to backend populated categoryObj/categoryLabel while dropdowns load)
  const selectedCategoryObj = useMemo(() => {
    const found = allCategories?.find((cat) => cat._id === salesOrderBooking.category || cat._id === normalizeId(salesOrderBooking.category));
    if (found) return found;

    if (salesOrderBooking.categoryObj && typeof salesOrderBooking.categoryObj === "object") {
      return salesOrderBooking.categoryObj;
    }

    if (salesOrderBooking.categoryLabel || salesOrderBooking.category) {
      const catName = salesOrderBooking.categoryLabel || (typeof salesOrderBooking.category === "object" ? salesOrderBooking.category?.name : "");
      if (catName) {
        return {
          _id: normalizeId(salesOrderBooking.category),
          name: catName,
          allowedPaperTypes: [],
        };
      }
    }
    return null;
  }, [allCategories, salesOrderBooking.category, salesOrderBooking.categoryObj, salesOrderBooking.categoryLabel]);

  // Filter paper types based on selected category's allowedPaperTypes
  const paperTypes = useMemo(() => {
    if (!selectedCategoryObj?.allowedPaperTypes || selectedCategoryObj.allowedPaperTypes.length === 0) {
      return allPaperTypes;
    }
    const allowedIds = selectedCategoryObj.allowedPaperTypes.map((id) =>
      typeof id === "object" ? id._id?.toString() : id?.toString()
    );
    return allPaperTypes.filter((pt) => allowedIds.includes(pt._id?.toString()));
  }, [allPaperTypes, selectedCategoryObj]);

  const [isInkAndChemicalOpen, setIsInkAndChemicalOpen] = useState(false);
  const [isBindingOpen, setIsBindingOpen] = useState(false);
  const [isProcessSideModalOpen, setIsProcessSideModalOpen] = useState(false);
  const [processSideError, setProcessSideError] = useState("");
  const [isProcessSelectionOpen, setIsProcessSelectionOpen] = useState(false);
  const [initialSalesOrderBooking, setInitialSalesOrderBooking] = useState(null);
  const [dimensions, setDimensions] = useState({ length: "", width: "", height: "" });
  const [frontCoatingLabels, setFrontCoatingLabels] = useState([]);
  const [backCoatingLabels, setBackCoatingLabels] = useState([]);
  const [inkAndChemicalsState, setInkAndChemicalsState] = useState([]);
  const [laminationsState, setLaminationsState] = useState([]);
  const processSelectionBtnRef = useRef(null);

  const [isProcessReasonModalOpen, setIsProcessReasonModalOpen] = useState(false);
  const [selectedProcessReason, setSelectedProcessReason] = useState([]);
  const [otherProcessReasonText, setOtherProcessReasonText] = useState("");
  const [processReasonError, setProcessReasonError] = useState("");
  const [pendingProcessReasonInfo, setPendingProcessReasonInfo] = useState(null);
  // Why an approved SOB changes (owner 2026-11-09, the ERP check): asked once for any change, sent with the save
  const [changeReason, setChangeReason] = useState("");
  // The rate is its order's: the rate it opened with, and the reason when it is changed (saved on the order)
  const loadedRate = useRef("");
  const [rateReason, setRateReason] = useState("");
  const [rateReasonOther, setRateReasonOther] = useState("");
  // The status the SOB is saved with: the reason is asked only when an SOB already approved (saved Complete) changes,
  // not when a pending one is completed for the first time (the server asks it only then too)
  const [savedSobStatus, setSavedSobStatus] = useState("");
  const savedComplete = ["complete", "completed", "done"].includes(String(savedSobStatus || "").toLowerCase().trim());
  useEffect(() => { if (pendingProcessReasonInfo?.reasonText && !changeReason) setChangeReason(pendingProcessReasonInfo.reasonText); }, [pendingProcessReasonInfo]); // eslint-disable-line react-hooks/exhaustive-deps
  const [previousProcessSnapshot, setPreviousProcessSnapshot] = useState([]);
  const [expandedLogIndexes, setExpandedLogIndexes] = useState({});

  const toggleLogExpand = (idx) => {
    setExpandedLogIndexes(prev => ({
      ...prev,
      [idx]: !prev[idx]
    }));
  };

  const extractProcessSummary = useCallback((sob) => {
    if (!sob) return [];
    const list = [];

    const isValActive = (val) => {
      if (val === null || val === undefined) return false;
      const str = String(val).trim().toLowerCase();
      return str !== "" && str !== "no" && str !== "false" && str !== "none" && str !== "null" && str !== "undefined" && str !== "0";
    };

    const resolvePantoneNames = (pantoneIds = []) => {
      return (pantoneIds || []).map(id => {
        if (typeof id === "object" && id !== null) return id.materialName || id.PANTONENAME || "";
        const found = (inkAndChemicalsState || inkAndChemicals || []).find(item => String(item._id) === String(id));
        return found ? (found.materialName || found.PANTONENAME || "Unknown") : "";
      }).filter(Boolean);
    };

    // 1. Printing Colors (Front & Back)
    if (sob.printingFrontSide?.colors) {
      const c = sob.printingFrontSide.colors;
      const colors = [];
      if (c.c) colors.push("C");
      if (c.m) colors.push("M");
      if (c.y) colors.push("Y");
      if (c.k) colors.push("K");
      if (c.pantone) {
        colors.push("Pantone");
        const pNames = resolvePantoneNames(sob.printingFrontSide?.pantoneInkCodes);
        if (pNames.length > 0) colors.push(`Inks (${pNames.join(", ")})`);
      }
      if (colors.length > 0) {
        list.push(`Front Printing: ${colors.join(", ")}`);
      }
    }

    if (sob.printingBackSide?.colors) {
      const c = sob.printingBackSide.colors;
      const colors = [];
      if (c.c) colors.push("C");
      if (c.m) colors.push("M");
      if (c.y) colors.push("Y");
      if (c.k) colors.push("K");
      if (c.pantone) {
        colors.push("Pantone");
        const pNames = resolvePantoneNames(sob.printingBackSide?.pantoneInkCodes);
        if (pNames.length > 0) colors.push(`Inks (${pNames.join(", ")})`);
      }
      if (colors.length > 0) {
        list.push(`Back Printing: ${colors.join(", ")}`);
      }
    }

    // 2. Coating (Front & Back)
    const resolveCoatingName = (c) => {
      if (!c) return "";
      if (typeof c === "object" && c !== null) return c.name || c.label || c.title || "";
      const strId = String(c).trim();
      const allCoatings = Array.isArray(coatings) && coatings.length > 0 ? coatings : (dropdowns?.coatings || []);
      const found = allCoatings.find(item => String(item._id || item.value || item.id) === strId);
      return found ? (found.name || found.label || found.title) : (strId.length < 20 ? strId : "");
    };

    const resolveCoatingList = (val) => {
      const arr = Array.isArray(val) ? val : (isValActive(val) ? [val] : []);
      return arr.map(resolveCoatingName).filter(isValActive);
    };

    const frontCoatings = resolveCoatingList(sob.frontCoating);
    if (frontCoatings.length > 0) list.push(`Front Coating: ${frontCoatings.join(", ")}`);

    const backCoatings = resolveCoatingList(sob.backCoating);
    if (backCoatings.length > 0) list.push(`Back Coating: ${backCoatings.join(", ")}`);

    // 3. Lamination (Front & Back)
    const resolveLamName = (l) => {
      if (!l) return "";
      if (typeof l === "object" && l !== null) return l.name || l.label || l.title || "";
      const strId = String(l).trim();
      const name = getLaminationName(strId, laminationsState || laminations);
      return name || (strId.length < 20 ? strId : "");
    };

    const resolveLamList = (val) => {
      const arr = Array.isArray(val) ? val : (isValActive(val) ? [val] : []);
      return arr.map(resolveLamName).filter(isValActive);
    };

    const frontLams = resolveLamList(sob.frontLamination);
    if (frontLams.length > 0) list.push(`Front Lamination: ${frontLams.join(", ")}`);

    const backLams = resolveLamList(sob.backLamination);
    if (backLams.length > 0) list.push(`Back Lamination: ${backLams.join(", ")}`);

    // 4. Foils (Front & Back)
    const resolveFoilDetail = (f) => {
      if (!f) return "";
      if (typeof f === "object" && f !== null) return f.name || f.label || "";
      const str = String(f).trim();
      if (!str || str.toLowerCase() === "yes" || str.toLowerCase() === "true") return "";
      if (!FOIL_DETAIL_OPTIONS.includes(str)) return `Other (${str})`;
      return str.charAt(0).toUpperCase() + str.slice(1);
    };

    const resolveFoilList = (detailsArr, sideVal) => {
      const details = (Array.isArray(detailsArr) ? detailsArr : []).map(resolveFoilDetail).filter(isValActive);
      if (details.length > 0) return details.join(", ");
      if (isValActive(sideVal)) return "Selected";
      return "";
    };

    const frontFoils = resolveFoilList(sob.foilsFrontSideDetails, sob.foilsFrontSide);
    if (frontFoils) list.push(`Front Foil: ${frontFoils}`);

    const backFoils = resolveFoilList(sob.foilsBackSideDetails, sob.foilsBackSide);
    if (backFoils) list.push(`Back Foil: ${backFoils}`);

    // 5. Spot UV (Front & Back)
    if (isValActive(sob.spotUvFrontSide) || isValActive(sob.frontUv)) {
      const val = sob.spotUvFrontSide || sob.frontUv;
      const str = String(val).trim();
      list.push(`Front Spot UV: ${str === "yes" || str === "true" ? "Selected" : str}`);
    }
    if (isValActive(sob.spotUvBackSide) || isValActive(sob.backUv)) {
      const val = sob.spotUvBackSide || sob.backUv;
      const str = String(val).trim();
      list.push(`Back Spot UV: ${str === "yes" || str === "true" ? "Selected" : str}`);
    }

    // 6. Other Processes
    const resolveOtherVal = (val) => {
      if (!isValActive(val)) return "";
      const str = String(val).trim();
      return str === "yes" || str === "true" ? "Selected" : str;
    };

    if (isValActive(sob.dieCut)) list.push(`Die Cut: ${resolveOtherVal(sob.dieCut)}`);
    if (isValActive(sob.emboss)) list.push(`Emboss: ${resolveOtherVal(sob.emboss)}`);
    if (isValActive(sob.dieCutEmboss)) list.push(`Die Cut Emboss: ${resolveOtherVal(sob.dieCutEmboss)}`);
    if (isValActive(sob.cutting)) list.push(`Cutting: ${resolveOtherVal(sob.cutting)}`);
    if (isValActive(sob.folding)) list.push(`Folding: ${resolveOtherVal(sob.folding)}`);
    if (isValActive(sob.binding)) list.push(`Binding: ${resolveOtherVal(sob.binding)}`);
    if (isValActive(sob.pesting)) list.push(`Pesting: ${resolveOtherVal(sob.pesting)}`);
    if (isValActive(sob.backToBackPesting)) list.push(`Back-to-Back Pesting: ${resolveOtherVal(sob.backToBackPesting)}`);
    if (isValActive(sob.windowPesting)) list.push(`Window Pesting: ${resolveOtherVal(sob.windowPesting)}`);

    return list;
  }, [coatings, dropdowns?.coatings, laminationsState, laminations, inkAndChemicalsState, inkAndChemicals]);

  const REASON_OPTIONS = useMemo(() => [
    { value: "By Mistake Selected", label: "By Mistake Selected" },
    { value: "Client Updated", label: "Client Updated" },
    { value: "Received Wrong Information", label: "Received Wrong Information" },
    { value: "Other", label: "Other" },
  ], []);

  const handleProcessSelectionButtonClick = () => {
    // Capture previous process snapshot right when process selection is initiated
    setPreviousProcessSnapshot(extractProcessSummary(salesOrderBooking));

    const sobStatus = String(salesOrderBooking?.salesOrderBookingStatus || "").toLowerCase().trim();
    const isSobComplete = ["complete", "completed", "done"].includes(sobStatus);

    if (id && !isReadOnly && isSobComplete) {
      setSelectedProcessReason([]);
      setOtherProcessReasonText("");
      setProcessReasonError("");
      setIsProcessReasonModalOpen(true);
    } else {
      setIsProcessSideModalOpen(true);
    }
  };

  const handleConfirmProcessReason = () => {
    const selectedArr = Array.isArray(selectedProcessReason) ? selectedProcessReason : (selectedProcessReason ? [selectedProcessReason] : []);
    const reasonText = selectedArr.map(val => val === "Other" && otherProcessReasonText.trim() ? `Other: ${otherProcessReasonText.trim()}` : val).filter(Boolean).join(", ");

    if (!reasonText || selectedArr.length === 0) {
      setProcessReasonError("Please select at least one reason.");
      return;
    }
    if (selectedArr.includes("Other") && !otherProcessReasonText.trim()) {
      setProcessReasonError("Please enter details for Other reason.");
      return;
    }
    setProcessReasonError("");

    setPendingProcessReasonInfo({
      reasonText,
      otherReasonText: selectedArr.includes("Other") ? otherProcessReasonText.trim() : ""
    });

    setIsProcessReasonModalOpen(false);
    setIsProcessSideModalOpen(true);
  };

  useEffect(() => {
    if (inkAndChemicals && inkAndChemicals.length > 0) {
      setInkAndChemicalsState(inkAndChemicals);
    }
  }, [inkAndChemicals]);

  const [repeatArtworks, setRepeatArtworks] = useState([]);
  const [isLoadingRepeatArtworks, setIsLoadingRepeatArtworks] = useState(false);
  const [repeatArtworkMsg, setRepeatArtworkMsg] = useState("");

  const handleArtworkTypeChange = (val) => {
    setSalesOrderBooking((prev) => ({
      ...prev,
      artWork: val,
      referenceId: val === "new" ? "" : prev.referenceId,
    }));
  };

  useEffect(() => {
    if (laminations && laminations.length > 0) {
      setLaminationsState(laminations);
    }
  }, [laminations]);

  const inkAndChemicalOptions = useMemo(() => {
    return inkAndChemicalsState?.map((chemical) => {
      const name = chemical.materialName || chemical.PANTONENAME || "";
      const code = chemical.itemCode ? String(chemical.itemCode).trim() : "";
      const label = name || code || "Unknown";
      const formattedLabel = label;
      const searchText = [
        chemical.materialName,
        chemical.PANTONENAME,
        chemical.itemCode,
        chemical.materialQuality,
        chemical.productGroupName,
      ]
        .filter(Boolean)
        .join(" ");

      return {
        value: chemical._id,
        label: formattedLabel,
        searchText,
      };
    }) || [];
  }, [inkAndChemicalsState]);

  // Helper to normalize coating arrays (extract IDs and labels from populated objects)
  const normalizeCoatingArray = (coatings) => {
    if (!Array.isArray(coatings)) return { ids: [], labels: [] };
    const ids = [];
    const labels = [];
    coatings.forEach((c) => {
      if (typeof c === "object" && c !== null) {
        ids.push(normalizeId(c._id || c));
        labels.push(c.name || "");
      } else if (c) {
        ids.push(String(c));
        labels.push("");
      }
    });
    return { ids, labels };
  };

  // Centralized data fetching using useFormData hook
  useFormData({
    id,
    fetchFn: salesOrderBookingService.getById,
    setFormData: (respData) => {
      setSavedSobStatus(respData.salesOrderBookingStatus || "");
      {
        const r = respData.rate ?? respData.orderReceivedId?.rate;
        loadedRate.current = r === undefined || r === null || r === "" ? "" : String(Number(r));
      }
      // Normalize frontCoating and backCoating arrays
      const frontCoatingNorm = normalizeCoatingArray(respData.frontCoating);
      const backCoatingNorm = normalizeCoatingArray(respData.backCoating);

      // Store labels for CustomMultiSelect initialLabels prop
      setFrontCoatingLabels(frontCoatingNorm.labels);
      setBackCoatingLabels(backCoatingNorm.labels);

      // Normalize pantoneInkCodes from populated objects to plain ID strings
      const normalizePantoneInkCodes = (codes) => {
        if (!Array.isArray(codes)) return [];
        return codes.map((code) => normalizeId(code)).filter(Boolean);
      };

      const fetchedData = {
        ...respData,
        product: normalizeId(respData.product),
        productLabel: respData.product?.productName || "",
        client: normalizeId(respData.client),
        clientLabel: respData.client?.clientName || "",
        orderMode: normalizeId(respData.orderMode),
        orderModeLabel: respData.orderMode?.name || "",
        category: normalizeId(respData.category),
        categoryObj: typeof respData.category === "object" && respData.category !== null ? respData.category : null,
        categoryLabel: respData.category?.name || (typeof respData.category === "string" ? respData.category : ""),
        paperType: normalizeId(respData.paperType),
        paperTypeObj: typeof respData.paperType === "object" && respData.paperType !== null ? respData.paperType : null,
        paperTypeLabel: respData.paperType?.name || "",
        poDate: (respData.poDate || respData.orderReceivedId?.poDate) ? respData.poDate || respData.orderReceivedId?.poDate : (respData.date || ""),
        etc: respData.etc || respData.orderReceivedId?.etc || "",
        batches: Array.isArray(respData.batches) && respData.batches.length > 0
          ? respData.batches
          : (Array.isArray(respData.orderReceivedId?.batches) ? respData.orderReceivedId.batches : []),
        isBatchRequired: respData.isBatchRequired || respData.orderReceivedId?.isBatchRequired || "",
        batchCreationMode: respData.batchCreationMode || respData.orderReceivedId?.batchCreationMode || "auto",
        extraNotes: respData.extraNotes || respData.orderReceivedId?.extraNotes || "",
        rate: formatRate(
          (respData.rate !== undefined && respData.rate !== null && respData.rate !== "")
            ? respData.rate
            : ((respData.orderReceivedId && typeof respData.orderReceivedId === "object" && respData.orderReceivedId.rate !== undefined && respData.orderReceivedId.rate !== null && respData.orderReceivedId.rate !== "")
              ? respData.orderReceivedId.rate
              : "")
        ),
        comment: respData.comment || "",
        frontLamination: Array.isArray(respData.frontLamination) ? respData.frontLamination : (respData.frontLamination ? [respData.frontLamination] : []),
        backLamination: Array.isArray(respData.backLamination) ? respData.backLamination : (respData.backLamination ? [respData.backLamination] : []),
        foilsFrontSideDetails: Array.isArray(respData.foilsFrontSideDetails) ? respData.foilsFrontSideDetails : (respData.foilsFrontSideDetails ? [respData.foilsFrontSideDetails] : []),
        foilsBackSideDetails: Array.isArray(respData.foilsBackSideDetails) ? respData.foilsBackSideDetails : (respData.foilsBackSideDetails ? [respData.foilsBackSideDetails] : []),
        // Normalize coating arrays to just IDs
        frontCoating: frontCoatingNorm.ids,
        backCoating: backCoatingNorm.ids,
        // Normalize pantoneInkCodes to plain ID strings (backend populates them as objects)
        printingFrontSide: {
          ...(respData.printingFrontSide || {}),
          pantoneInkCodes: normalizePantoneInkCodes(respData.printingFrontSide?.pantoneInkCodes),
        },
        printingBackSide: {
          ...(respData.printingBackSide || {}),
          pantoneInkCodes: normalizePantoneInkCodes(respData.printingBackSide?.pantoneInkCodes),
        },
        processSelectionLogs: Array.isArray(respData.processSelectionLogs) ? respData.processSelectionLogs : [],
      };
      // Saved without its side: the side its saved processes are on, so Process Selection opens on it (reported
      // 2026-11-02: a completed SOB's Front / Back / Both was not shown); the next Save stores it
      if (!fetchedData.processSide) fetchedData.processSide = savedProcessSide(fetchedData);

      // Detect if "Other" foils exist and set checkbox states
      const frontOther = (fetchedData.foilsFrontSideDetails || []).find(f => !FOIL_DETAIL_OPTIONS.includes(f));
      const backOther = (fetchedData.foilsBackSideDetails || []).find(f => !FOIL_DETAIL_OPTIONS.includes(f));
      setIsFrontOtherChecked(!!frontOther);
      setIsBackOtherChecked(!!backOther);

      setSalesOrderBooking(_.cloneDeep(fetchedData));
      setInitialSalesOrderBooking(_.cloneDeep(fetchedData));
      setPreviousProcessSnapshot(extractProcessSummary(fetchedData));

      if (fetchedData.sizeInMm) {
        const parts = fetchedData.sizeInMm.toLowerCase().split("x").map(p => p.trim());
        setDimensions({
          length: parts[0] || "",
          width: parts[1] || "",
          height: parts[2] || "",
        });
      } else {
        setDimensions({
          length: "",
          width: "",
          height: "",
        });
      }

      // Sync deliveryAtAddress if missing but deliveryAt is consignee
      if (fetchedData.deliveryAt === "consignee" && (!fetchedData.deliveryAtAddress || fetchedData.deliveryAtAddress === "")) {
        setSalesOrderBooking((prev) => ({
          ...prev,
          deliveryAtAddress: fetchedData.consigneeAddress || "",
        }));
      }
    },
    enabled: !!id,
  });

  // ─────────── Refetch dropdowns on tab focus ───────────
  // Scenario: user has the SOB form open, switches tabs to Master Product
  // and creates/edits a product, then returns to the SOB tab. The auto-fill
  // size effect below depends on a fresh `products` list — so every window
  // focus we re-pull all dropdown data.
  useEffect(() => {
    const handleFocus = () => {
      if (typeof refetchDropdowns === "function") refetchDropdowns();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [refetchDropdowns]);

  // ─────────── Foil details "Other" option support ───────────
  // Lets a user pick from the standard list OR type a custom value.
  const FOIL_DETAIL_OTHER = "__other__";
  const FOIL_DETAIL_OPTIONS = useMemo(
    () => ["silver", "golden", "dotted", "red", "pink", "blue", "green"],
    []
  );

  const [isFrontOtherChecked, setIsFrontOtherChecked] = useState(false);
  const [isBackOtherChecked, setIsBackOtherChecked] = useState(false);

  const getFoilDetailSelectValue = useCallback(
    (detailValue) => {
      const normalized = String(detailValue || "").trim().toLowerCase();
      if (!normalized) return "";
      if (FOIL_DETAIL_OPTIONS.includes(normalized)) return normalized;
      return FOIL_DETAIL_OTHER;
    },
    [FOIL_DETAIL_OPTIONS]
  );

  const toggleFoil = (side, foil) => {
    const current = Array.isArray(salesOrderBooking[side]) ? salesOrderBooking[side] : [];
    let next;
    if (current.includes(foil)) {
      next = current.filter((f) => f !== foil);
    } else {
      next = [...current, foil];
    }

    const sideFlag = side === "foilsFrontSideDetails" ? "foilsFrontSide" : "foilsBackSide";
    setSalesOrderBooking({
      ...salesOrderBooking,
      [side]: next,
      [sideFlag]: next.length > 0 ? "yes" : "no"
    });
  };

  const getOtherFoilValue = (side) => {
    const current = Array.isArray(salesOrderBooking[side]) ? salesOrderBooking[side] : [];
    return current.find(f => !FOIL_DETAIL_OPTIONS.includes(f)) || "";
  };

  const updateOtherFoilValue = (side, newValue) => {
    const current = Array.isArray(salesOrderBooking[side]) ? salesOrderBooking[side] : [];
    const otherValue = getOtherFoilValue(side);
    let next;
    if (otherValue) {
      // IMPORTANT: don't trim on each keystroke, otherwise typing a trailing space feels "broken".
      // We'll trim at submit time instead.
      if (newValue.trim()) {
        next = current.map(f => f === otherValue ? newValue : f);
      } else {
        next = current.filter(f => f !== otherValue);
      }
    } else if (newValue.trim()) {
      next = [...current, newValue];
    } else {
      next = current;
    }

    const sideFlag = side === "foilsFrontSideDetails" ? "foilsFrontSide" : "foilsBackSide";
    setSalesOrderBooking({
      ...salesOrderBooking,
      [side]: next,
      [sideFlag]: next.length > 0 ? "yes" : "no"
    });
  };

  const [foilsFrontDetailsChoice, setFoilsFrontDetailsChoice] = useState("");
  const [foilsBackDetailsChoice, setFoilsBackDetailsChoice] = useState("");

  useEffect(() => {
    const derived = getFoilDetailSelectValue(salesOrderBooking.foilsFrontSideDetails);
    // Preserve "Other" selection while the user is still typing.
    if (derived === "" && foilsFrontDetailsChoice === FOIL_DETAIL_OTHER) return;
    setFoilsFrontDetailsChoice(derived);
  }, [
    FOIL_DETAIL_OTHER,
    foilsFrontDetailsChoice,
    getFoilDetailSelectValue,
    salesOrderBooking.foilsFrontSideDetails,
  ]);

  useEffect(() => {
    const derived = getFoilDetailSelectValue(salesOrderBooking.foilsBackSideDetails);
    if (derived === "" && foilsBackDetailsChoice === FOIL_DETAIL_OTHER) return;
    setFoilsBackDetailsChoice(derived);
  }, [
    FOIL_DETAIL_OTHER,
    foilsBackDetailsChoice,
    getFoilDetailSelectValue,
    salesOrderBooking.foilsBackSideDetails,
  ]);

  const [lastLoadedProductId, setLastLoadedProductId] = useState(null);
  const [isSizeManuallyEdited, setIsSizeManuallyEdited] = useState(false);

  // ─────────── Auto-fill Size from Master Product ───────────
  // Auto-fill triggers ONLY when a user manually changes the product in this form.
  // On initial load of an existing SOB, the SOB's own saved size and data are strictly preserved.
  useEffect(() => {
    if (!Array.isArray(products) || products.length === 0) return;

    const currentProdId = normalizeId(salesOrderBooking.product);
    if (!currentProdId) return;

    // Initial load: record the product ID of this loaded SOB without overwriting its saved data
    if (lastLoadedProductId === null) {
      setLastLoadedProductId(currentProdId);
      return;
    }

    // Only auto-fill if the user MANUALLY selected a different product in this session
    const isManualProductChange = lastLoadedProductId !== currentProdId;
    if (!isManualProductChange) return;

    setLastLoadedProductId(currentProdId);

    // Strict matching by exact Product ID only (never loose name matching across other products)
    const match = products.find(
      (p) =>
        normalizeId(p._id) === currentProdId &&
        String(p.size || "").trim()
    );

    if (!match) return;
    const sizeStr = String(match.size).trim();
    if (!sizeStr) return;

    setSalesOrderBooking((prev) => ({
      ...prev,
      sizeInMm: sizeStr,
      ...((prev.rate === undefined || prev.rate === null || prev.rate === "") && match.rate ? { rate: match.rate } : {})
    }));
    const parts = sizeStr.toLowerCase().split("x").map((p) => p.trim());
    setDimensions({
      length: parts[0] || "",
      width: parts[1] || "",
      height: parts[2] || "",
    });
    setIsSizeManuallyEdited(false);
  }, [
    products,
    salesOrderBooking.product,
    lastLoadedProductId,
  ]);

  const selectedCategory = selectedCategoryObj;

  const getPantoneLabels = (pantoneIds = []) => {
    return (pantoneIds || [])
      .map((id) => {
        const found = (inkAndChemicalsState || []).find((item) => String(item._id) === String(id));
        return found ? (found.materialName || found.PANTONENAME || "Unknown") : "";
      })
      .filter(Boolean);
  };

  const frontPantoneInks = getPantoneLabels(salesOrderBooking.printingFrontSide?.pantoneInkCodes).join(", ") || null;
  const backPantoneInks = getPantoneLabels(salesOrderBooking.printingBackSide?.pantoneInkCodes).join(", ") || null;

  const isThreeDimensional = ["box", "catch cover"].includes(
    selectedCategory?.name?.toLowerCase()
  );

  // ─── Conditional SOB Binding (Spiral / Wire-O / Hard Board / Tin Patti) ───
  const CONDITIONAL_BINDING_CATEGORIES = ["Wall Calendar", "Table Calendar", "Visual - Ad"];
  const CONDITIONAL_BINDING_PAPER_TYPES = ["Art Card", "Art Paper", "FBB", "Texture Paper"];

  const showConditionalBinding = useMemo(() => {
    const catName = selectedCategory?.name || "";
    const selectedPaperType = allPaperTypes?.find(
      (pt) => pt._id === salesOrderBooking.paperType || pt._id === normalizeId(salesOrderBooking.paperType)
    );
    const ptName = selectedPaperType?.name || "";
    return (
      CONDITIONAL_BINDING_CATEGORIES.includes(catName) &&
      CONDITIONAL_BINDING_PAPER_TYPES.includes(ptName)
    );
  }, [selectedCategory, allPaperTypes, salesOrderBooking.paperType]);

  const isDirty = id ? !_.isEqual(salesOrderBooking, initialSalesOrderBooking) : true;

  // Validation function
  // The rate moved from the one it opened with (saved on the order); a rate the order had, changed, needs its reason
  const typedRate = salesOrderBooking.rate === undefined || salesOrderBooking.rate === null || salesOrderBooking.rate === "" ? "" : String(Number(salesOrderBooking.rate));
  const rateMoved = typedRate !== "" && typedRate !== loadedRate.current;
  const rateChanged = rateMoved && loadedRate.current !== "";


  // A process's name ticks its box (a click on the name used to do nothing; only the small box answered). Where one name
  // has a Front and a Back box showing together, the name does not say which one, so it is left to the boxes.
  const tickFromName = (e) => {
    const name = e.target?.closest?.("[data-process-label]");
    if (!name || isReadOnly) return;
    const boxes = [...(name.parentElement?.querySelectorAll("input[type=checkbox]:not(:disabled)") || [])].filter((b) => b.closest("label")?.offsetParent !== null);
    if (boxes.length === 1) boxes[0].click();
  };

  const validate = () => {
    let newErrors = {};

    // Validate sizeInMm
    const hasDimensions = Object.values(dimensions).some(val => String(val).trim() !== "");
    const l = String(dimensions.length || "").trim();
    const w = String(dimensions.width || "").trim();
    const h = String(dimensions.height || "").trim();

    if (!salesOrderBooking.sizeInMm && !hasDimensions) {
      newErrors.sizeInMm = "Size is required.";
    } else {
      if (isThreeDimensional) {
        if (!l || !w || !h) {
          newErrors.sizeInMm = "Size is required.";
        }
      } else {
        if (!l || !w) {
          newErrors.sizeInMm = "Size is required.";
        }
      }
    }
    // Each side is a real length: more than 0, at most 5 digits before the point (99,999 mm)
    if (!newErrors.sizeInMm) {
      const sides = (isThreeDimensional ? [l, w, h] : [l, w]).filter((x) => x !== "");
      if (sides.some((x) => !Number.isFinite(Number(x)) || Number(x) <= 0)) {
        newErrors.sizeInMm = "Each side of the size must be more than 0.";
      } else if (sides.some((x) => Number(x) > 99999)) {
        newErrors.sizeInMm = "Each side of the size cannot be more than 99,999 mm.";
      }
    }

    if (salesOrderBooking.rate === undefined || salesOrderBooking.rate === null || String(salesOrderBooking.rate).trim() === "") {
      newErrors.rate = "Rate is required.";
    } else if (isNaN(salesOrderBooking.rate) || String(salesOrderBooking.rate).length > 9) {
      newErrors.rate = isNaN(salesOrderBooking.rate) ? "Rate must be a number." : "Rate cannot exceed 9 digits.";
    } else if (Number(salesOrderBooking.rate) <= 0) {
      newErrors.rate = "Rate must be more than 0.";
    } else if (rateChanged && !rateReason) {
      newErrors.rate = "Choose the reason for the rate change.";
    } else if (rateChanged && rateReason === "Other" && !rateReasonOther.trim()) {
      newErrors.rate = "Type the reason for the rate change.";
    }

    const currentSobStatus = String(salesOrderBooking?.salesOrderBookingStatus || "").toLowerCase().trim();
    const isSobStatusComplete = ["complete", "completed", "done"].includes(currentSobStatus);

    if (isSobStatusComplete && !salesOrderBooking.artWorkNumber?.trim()) {
      newErrors.artWorkNumber = "Artwork Number is required when status is Complete.";
    }

    if (salesOrderBooking.status === undefined || salesOrderBooking.status === null || salesOrderBooking.status === "") {
      newErrors.status = "Status is required.";
    }

    if (id && salesOrderBooking.salesOrderBookingStatus === "complete" && ["0", "2"].includes(String(salesOrderBooking.status))) {
      newErrors.status = "Please select Active status.";
    }

    // Brochure specific validation
    if (selectedCategory?.name?.toLowerCase() === "brochure") {
      const alphanumericRegex = /^[a-zA-Z0-9]+$/;
      if (salesOrderBooking.frontPages) {
        if (!alphanumericRegex.test(salesOrderBooking.frontPages)) {
          newErrors.frontPages = "Front Pages must be alphanumeric.";
        }
      }
      if (salesOrderBooking.backPages) {
        if (!alphanumericRegex.test(salesOrderBooking.backPages)) {
          newErrors.backPages = "Back Pages must be alphanumeric.";
        }
      }
    }

    if (salesOrderBooking.printingFrontSide?.colors?.pantone) {
      if (!salesOrderBooking.printingFrontSide.pantoneInkCodes || salesOrderBooking.printingFrontSide.pantoneInkCodes.length === 0) {
        newErrors.frontPantoneInkCodes = "Ink Chemical is required.";
      }
    }

    if (salesOrderBooking.printingBackSide?.colors?.pantone) {
      if (!salesOrderBooking.printingBackSide.pantoneInkCodes || salesOrderBooking.printingBackSide.pantoneInkCodes.length === 0) {
        newErrors.backPantoneInkCodes = "Ink Chemical is required.";
      }
    }

    if (salesOrderBooking.artWork === "repeat") {
      if (!salesOrderBooking.referenceId?.trim()) {
        newErrors.referenceId = "Reference Id is required.";
      }
    }

    // Foils validation
    if (salesOrderBooking.foilsFrontSide === "yes" && (!salesOrderBooking.foilsFrontSideDetails || salesOrderBooking.foilsFrontSideDetails.length === 0)) {
      newErrors.foilsFrontSideDetails = "Foils Front Side Details is required.";
    }
    if (salesOrderBooking.foilsBackSide === "yes" && (!salesOrderBooking.foilsBackSideDetails || salesOrderBooking.foilsBackSideDetails.length === 0)) {
      newErrors.foilsBackSideDetails = "Foils Back Side Details is required.";
    }

    // Lamination validation removed

    // Check if any process is selected
    const hasAnyColor = (side) => {
      const colors = salesOrderBooking?.[side]?.colors;
      return colors && Object.values(colors).some(v => v);
    };

    const hasAnyValue = (field) => {
      const val = salesOrderBooking?.[field];
      if (Array.isArray(val)) return val.length > 0 && val.some(v => v && String(v).trim() !== "");
      return val && String(val).trim() !== "" && String(val).toLowerCase() !== "no" && String(val).toLowerCase() !== "na" && String(val) !== "-";
    };

    const isProcessSelected =
      hasAnyColor("printingFrontSide") ||
      hasAnyColor("printingBackSide") ||
      hasAnyValue("frontCoating") ||
      hasAnyValue("backCoating") ||
      hasAnyValue("frontLamination") ||
      hasAnyValue("backLamination") ||
      (salesOrderBooking.foilsFrontSide === "yes") ||
      (salesOrderBooking.foilsBackSide === "yes") ||
      hasAnyValue("frontUv") ||
      hasAnyValue("backUv") ||
      (salesOrderBooking.dieCut === "yes") ||
      hasAnyValue("emboss") ||
      hasAnyValue("pesting") ||
      hasAnyValue("backToBackPesting") ||
      hasAnyValue("windowPesting") ||
      (salesOrderBooking.cutting === "yes") ||
      (salesOrderBooking.folding === "yes") ||
      hasAnyValue("binding") ||
      (salesOrderBooking.punching === "yes");

    if (!isProcessSelected) {
      newErrors.processSelection = "At least one process selection is required.";
    }

    if (Object.keys(newErrors).length > 0) {
      const processErrors = ["frontPantoneInkCodes", "backPantoneInkCodes", "foilsFrontSideDetails", "foilsBackSideDetails", "frontLamination", "backLamination"];
      const hasProcessErrors = processErrors.some(field => newErrors[field]);

      if (hasProcessErrors && !newErrors.processSelection) {
        newErrors.processSelection = "Please fix errors inside process selection.";
      }
    }

    if (id && isSobStatusComplete && savedComplete && changeReason.trim().length < 5) {
      newErrors.changeReason = "Say why the approved SOB changes (at least 5 characters).";
    }

    setErrors(newErrors);
    return newErrors;
  };

  // Use centralized form submit hook (update only - SOB is always edit)
  const { submit } = useFormSubmit({
    createFn: salesOrderBookingService.create,
    updateFn: salesOrderBookingService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      let finalSizeInMm = data.sizeInMm;
      const hasDimensions = Object.values(dimensions).some(val => String(val).trim() !== "");
      if (!finalSizeInMm && hasDimensions) {
        finalSizeInMm = isThreeDimensional
          ? `${dimensions.length}x${dimensions.width}x${dimensions.height}`
          : `${dimensions.length}x${dimensions.width}`;
      }

      // The read-only fields are taken out below (the team's change returned before doing it)
      const payload = {
        ...data,
        sizeInMm: finalSizeInMm,
        // Normalize coating arrays and pantone ink codes to plain string IDs
        frontCoating: (Array.isArray(data.frontCoating) ? data.frontCoating : []).map(normalizeId).filter(Boolean),
        backCoating: (Array.isArray(data.backCoating) ? data.backCoating : []).map(normalizeId).filter(Boolean),
        printingFrontSide: {
          ...(data.printingFrontSide || {}),
          pantoneInkCodes: (Array.isArray(data.printingFrontSide?.pantoneInkCodes) ? data.printingFrontSide.pantoneInkCodes : []).map(normalizeId).filter(Boolean),
        },
        printingBackSide: {
          ...(data.printingBackSide || {}),
          pantoneInkCodes: (Array.isArray(data.printingBackSide?.pantoneInkCodes) ? data.printingBackSide.pantoneInkCodes : []).map(normalizeId).filter(Boolean),
        },
        // Normalize Foils "Other" values at submit time.
        // Keep known options unchanged; trim custom text and drop empties.
        foilsFrontSideDetails: (Array.isArray(data.foilsFrontSideDetails) ? data.foilsFrontSideDetails : (data.foilsFrontSideDetails ? [data.foilsFrontSideDetails] : []))
          .map((v) => (typeof v === "string" ? v : String(v ?? "")))
          .map((v) => (FOIL_DETAIL_OPTIONS.includes(v) ? v : v.trim()))
          .filter((v) => Boolean(v)),
        foilsBackSideDetails: (Array.isArray(data.foilsBackSideDetails) ? data.foilsBackSideDetails : (data.foilsBackSideDetails ? [data.foilsBackSideDetails] : []))
          .map((v) => (typeof v === "string" ? v : String(v ?? "")))
          .map((v) => (FOIL_DETAIL_OPTIONS.includes(v) ? v : v.trim()))
          .filter((v) => Boolean(v)),
        poDate: data.poDate || null,
        rate: data.rate ? Number(data.rate) : null,
        status: Number(data.status),
        gsm: data.gsm ? Number(data.gsm) : null,
        totalQuantity: data.totalQuantity ? Number(data.totalQuantity) : null,
      };

      // STRICTLY READ-ONLY: Never send batches, etc, or batch metadata in save payload
      delete payload.batches;
      delete payload.etc;
      delete payload.isBatchRequired;
      delete payload.batchCreationMode;
      // An approved SOB's change carries its reason (the server refuses it without one)
      if (changeReason.trim()) payload.reason = changeReason.trim();
      // A changed rate is saved on the order, with its reason
      if (rateChanged && rateReason) payload.rateChangeReason = rateReason === "Other" ? `Other: ${rateReasonOther.trim()}` : rateReason;

      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      navigate(-1, { replace: true });
    },
    onError: (msg) => {
      const lowerMsg = msg ? msg.toLowerCase() : "";
      if (
        (lowerMsg.includes("artwork number") || lowerMsg.includes("art work number")) &&
        (lowerMsg.includes("already exists") || lowerMsg.includes("unique"))
      ) {
        setErrors((prev) => ({
          ...prev,
          artWorkNumber: "This Artwork Number already exists.",
        }));
        return;
      }
      showError("Error", msg);
    },
  });

  const getFrontProcesses = () => {
    const list = [];
    const colors = salesOrderBooking.printingFrontSide?.colors;
    const colorNames = [];
    if (colors?.c) colorNames.push("Cyan");
    if (colors?.m) colorNames.push("Magenta");
    if (colors?.y) colorNames.push("Yellow");
    if (colors?.k) colorNames.push("Black");
    if (colors?.pantone) {
      colorNames.push("Pantone");
      const pantoneIds = salesOrderBooking.printingFrontSide?.pantoneInkCodes;
      const pantoneNames = (pantoneIds || []).map(id => {
        if (typeof id === "object" && id !== null) return id.materialName || id.PANTONENAME || "";
        const found = (inkAndChemicalsState || []).find(item => String(item._id) === String(id));
        return found ? (found.materialName || found.PANTONENAME || "Unknown") : "";
      }).filter(Boolean);
      if (pantoneNames.length > 0) colorNames.push(`Inks: ${pantoneNames.join(", ")}`);
    }
    if (colorNames.length > 0) list.push({ label: "Colors", value: colorNames.join(", ") });

    const coatingsNames = (salesOrderBooking.frontCoating || []).map(id => {
      if (typeof id === "object" && id !== null) return id.name || "";
      const found = (coatings || []).find(c => String(c._id) === String(id));
      return found?.name || "";
    }).filter(Boolean);
    if (coatingsNames.length > 0) list.push({ label: "Coating", value: coatingsNames.join(", ") });

    const lamNames = (salesOrderBooking.frontLamination || []).map(val => getLaminationName(val, laminationsState)).filter(Boolean);
    if (lamNames.length > 0) list.push({ label: "Lamination", value: lamNames.join(", ") });

    const foilNames = (salesOrderBooking.foilsFrontSideDetails || []).map(f => {
      if (!FOIL_DETAIL_OPTIONS.includes(f)) return `Other (${f})`;
      return f.charAt(0).toUpperCase() + f.slice(1);
    }).filter(Boolean);
    if (foilNames.length > 0) list.push({ label: "Foils", value: foilNames.join(", ") });

    if (salesOrderBooking.spotUvFrontSide === "yes") list.push({ label: "Spot UV", value: "yes" });

    return list;
  };

  const getBackProcesses = () => {
    const list = [];
    const colors = salesOrderBooking.printingBackSide?.colors;
    const colorNames = [];
    if (colors?.c) colorNames.push("Cyan");
    if (colors?.m) colorNames.push("Magenta");
    if (colors?.y) colorNames.push("Yellow");
    if (colors?.k) colorNames.push("Black");
    if (colors?.pantone) {
      colorNames.push("Pantone");
      const pantoneIds = salesOrderBooking.printingBackSide?.pantoneInkCodes;
      const pantoneNames = (pantoneIds || []).map(id => {
        if (typeof id === "object" && id !== null) return id.materialName || id.PANTONENAME || "";
        const found = (inkAndChemicalsState || []).find(item => String(item._id) === String(id));
        return found ? (found.materialName || found.PANTONENAME || "Unknown") : "";
      }).filter(Boolean);
      if (pantoneNames.length > 0) colorNames.push(`Inks: ${pantoneNames.join(", ")}`);
    }
    if (colorNames.length > 0) list.push({ label: "Colors", value: colorNames.join(", ") });

    const coatingsNames = (salesOrderBooking.backCoating || []).map(id => {
      if (typeof id === "object" && id !== null) return id.name || "";
      const found = (coatings || []).find(c => String(c._id) === String(id));
      return found?.name || "";
    }).filter(Boolean);
    if (coatingsNames.length > 0) list.push({ label: "Coating", value: coatingsNames.join(", ") });

    const lamNames = (salesOrderBooking.backLamination || []).map(val => getLaminationName(val, laminationsState)).filter(Boolean);
    if (lamNames.length > 0) list.push({ label: "Lamination", value: lamNames.join(", ") });

    const foilNames = (salesOrderBooking.foilsBackSideDetails || []).map(f => {
      if (!FOIL_DETAIL_OPTIONS.includes(f)) return `Other (${f})`;
      return f.charAt(0).toUpperCase() + f.slice(1);
    }).filter(Boolean);
    if (foilNames.length > 0) list.push({ label: "Foils", value: foilNames.join(", ") });

    if (salesOrderBooking.spotUvBackSide === "yes") list.push({ label: "Spot UV", value: "yes" });

    return list;
  };

  const getOtherProcesses = () => {
    const list = [];
    if (salesOrderBooking.dieCut === "yes") list.push({ label: "Die Cut", value: "yes" });
    if (salesOrderBooking.emboss && salesOrderBooking.emboss !== "no") list.push({ label: "Emboss", value: salesOrderBooking.emboss });
    if (salesOrderBooking.pesting && salesOrderBooking.pesting !== "no") list.push({ label: "Pesting", value: salesOrderBooking.pesting });
    if (salesOrderBooking.backToBackPesting === "yes") list.push({ label: "Back to Back Pesting", value: "yes" });
    if (salesOrderBooking.windowPesting === "yes") list.push({ label: "Window Pesting", value: "yes" });
    if (salesOrderBooking.binding && salesOrderBooking.binding !== "no") list.push({ label: "Binding", value: salesOrderBooking.binding });
    if (salesOrderBooking.folding === "yes") list.push({ label: "Folding", value: "yes" });
    if (salesOrderBooking.cutting === "yes") list.push({ label: "Cutting", value: "yes" });
    return list;
  };

  const handleSubmit = () => submit(salesOrderBooking);

  return (
    <>
      <Helmet>
        <title>
          {isReadOnly ? "View" : id ? "Update" : "Create"} Sales Order Booking | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <Grid templateColumns={{ base: "repeat(1, 1fr)", sm: "repeat(2, 1fr)", md: "repeat(4, 1fr)", lg: "repeat(16, 1fr)" }} gap={2} w="100%">
            {/* ---- Date ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Date</CustomFormLabel>
                <CustomInput
                  placeholder="DD/MM/YYYY"
                  type="text"
                  value={toDDMMYYYY(salesOrderBooking.date)}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                    padding: "0 4px",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- P.O. Date ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>P.O. Date</CustomFormLabel>
                <CustomInput
                  placeholder="DD/MM/YYYY"
                  type="text"
                  value={toDDMMYYYY(salesOrderBooking.poDate)}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                    padding: "0 4px",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Order Mode ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Order Mode</CustomFormLabel>
                <input
                  type="text"
                  value={
                    orderModes?.find((o) => o._id === salesOrderBooking.orderMode)
                      ?.name || salesOrderBooking.orderModeLabel || ""
                  }
                  readOnly
                  style={{
                    width: "100%",
                    padding: "0 8px",
                    borderRadius: "8px",
                    border: "1px solid #CBD5E0",
                    backgroundColor: "#E2E8F0",
                    color: "black",
                    cursor: "not-allowed",
                    height: "1.5rem",
                    fontSize: "0.75rem",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- P.O. NO ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>P.O. NO</CustomFormLabel>
                <CustomInput
                  placeholder="Enter P.O. NO"
                  value={salesOrderBooking.poNo}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Client Name ---- */}
            <GridItem colSpan={3}>
              <FormControl>
                <CustomFormLabel>Client Name</CustomFormLabel>
                <CustomInput
                  type="text"
                  value={
                    clients?.find((o) => o._id === salesOrderBooking.client)?.clientName ||
                    salesOrderBooking.clientLabel ||
                    (typeof salesOrderBooking.client === 'object' ? salesOrderBooking.client?.clientName : "") ||
                    ""
                  }
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Category ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Category</CustomFormLabel>
                <input
                  type="text"
                  value={
                    selectedCategory?.name || salesOrderBooking.categoryLabel || ""
                  }
                  readOnly
                  style={{
                    width: "100%",
                    padding: "0 8px",
                    borderRadius: "8px",
                    border: "1px solid #CBD5E0",
                    backgroundColor: "#E2E8F0",
                    color: "black",
                    cursor: "not-allowed",
                    height: "1.5rem",
                    fontSize: "0.75rem",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- GSM ---- */}
            <GridItem colSpan={1}>
              <FormControl>
                <CustomFormLabel>GSM</CustomFormLabel>
                <CustomInput
                  placeholder="Enter gsm"
                  value={salesOrderBooking.gsm}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                    padding: "0 4px",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Total Quantity ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Total Quantity</CustomFormLabel>
                <CustomInput
                  placeholder="Enter total quantity"
                  value={
                    salesOrderBooking.totalQuantity
                      ? Number(salesOrderBooking.totalQuantity).toLocaleString(
                        "en-IN"
                      )
                      : ""
                  }
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Product ---- */}
            <GridItem colSpan={4}>
              <FormControl>
                <CustomFormLabel>Product</CustomFormLabel>
                <CustomInput
                  type="text"
                  value={
                    products?.find((o) => o._id === salesOrderBooking.product)
                      ?.productName || salesOrderBooking.productLabel || ""
                  }
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Paper Type ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Paper Type</CustomFormLabel>
                <input
                  type="text"
                  value={
                    paperTypes?.find((o) => o._id === salesOrderBooking.paperType)
                      ?.name || salesOrderBooking.paperTypeLabel || ""
                  }
                  readOnly
                  style={{
                    width: "100%",
                    padding: "0 8px",
                    borderRadius: "8px",
                    border: "1px solid #CBD5E0",
                    backgroundColor: "#E2E8F0",
                    color: "black",
                    cursor: "not-allowed",
                    height: "1.5rem",
                    fontSize: "0.75rem",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- Delivery At ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>Delivery At</CustomFormLabel>
                <CustomSelect isLoading={dropdownsLoading}
                  placeholder="Select Delivery At"
                  value={salesOrderBooking.deliveryAt || ""}
                  isReadOnly={true}
                  style={{
                    height: "1.5rem",
                    fontSize: "0.75rem",
                    backgroundColor: "#E2E8F0",
                    color: "black",
                  }}
                >
                  <option value="office">Office</option>
                  <option value="factory">Factory</option>
                  <option value="consignee">Consignee</option>
                  <option value="other">Other</option>
                </CustomSelect>
              </FormControl>
            </GridItem>

            {/* ---- Deliver At Address ---- */}
            <GridItem colSpan={4}>
              <FormControl>
                <CustomFormLabel>Address</CustomFormLabel>
                <input
                  value={salesOrderBooking.deliveryAtAddress || ""}
                  readOnly
                  style={{
                    width: "100%",
                    padding: "0 8px",
                    borderRadius: "8px",
                    border: "1px solid #CBD5E0",
                    backgroundColor: "#E2E8F0",
                    color: "black",
                    cursor: "not-allowed",
                    fontSize: "0.75rem",
                    height: "1.5rem",
                  }}
                />
              </FormControl>
            </GridItem>

            {/* ---- ETC (Days) ---- */}
            <GridItem colSpan={2}>
              <FormControl>
                <CustomFormLabel>ETC (Days)</CustomFormLabel>
                <CustomInput
                  value={salesOrderBooking.etc || salesOrderBooking.orderReceivedId?.etc || "-"}
                  readOnly={true}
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
            </GridItem>

            {/* ---- ArtWork Number ---- */}
            <GridItem colSpan={2}>
              {(() => {
                const currentSobStatus = String(salesOrderBooking?.salesOrderBookingStatus || "").toLowerCase().trim();
                const isSobStatusComplete = ["complete", "completed", "done"].includes(currentSobStatus);
                return (
                  <FormControl isRequired={isSobStatusComplete} isInvalid={errors.artWorkNumber}>
                    <CustomFormLabel>ArtWork Number</CustomFormLabel>
                    <CustomInput
                      placeholder="Enter ArtWork Number"
                      value={salesOrderBooking.artWorkNumber || ""}
                      onChange={(e) => {
                        setSalesOrderBooking({ ...salesOrderBooking, artWorkNumber: e.target.value });
                        if (errors.artWorkNumber) {
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next.artWorkNumber;
                            return next;
                          });
                        }
                      }}
                      isReadOnly={isReadOnly}
                      style={{
                        height: "1.5rem",
                        fontSize: "0.75rem",
                      }}
                    />
                    {errors.artWorkNumber && (
                      <FormErrorMessage>{errors.artWorkNumber}</FormErrorMessage>
                    )}
                  </FormControl>
                );
              })()}
            </GridItem>
          </Grid>
        </SectionLayout>

        {/* ---- Batches Section (Read-Only) ---- */}
        {(() => {
          const batchesList = Array.isArray(salesOrderBooking.batches) && salesOrderBooking.batches.length > 0
            ? salesOrderBooking.batches
            : (Array.isArray(salesOrderBooking.orderReceivedId?.batches) ? salesOrderBooking.orderReceivedId.batches : []);
          const isBatchReq = salesOrderBooking.isBatchRequired === "true" || salesOrderBooking.isBatchRequired === true || salesOrderBooking.orderReceivedId?.isBatchRequired === "true" || batchesList.length > 0;

          if (!isBatchReq || batchesList.length === 0) return null;

          const formatMonthYearSafe = (val) => {
            if (!val) return "";
            if (typeof val === "string" && /^\d{2}\/\d{4}$/.test(val.trim())) return val.trim();
            const d = new Date(val);
            if (isNaN(d.getTime())) return String(val);
            const mm = String(d.getMonth() + 1).padStart(2, "0");
            const yyyy = d.getFullYear();
            return `${mm}/${yyyy}`;
          };

          return (
            <Box mt={3} mb={3} w="100%">
              <Flex align="center" justify="flex-start" mt={1} mb={2}>
                <Text
                  fontSize="11px"
                  fontWeight="bold"
                  color="blue.600"
                  bg="blue.50"
                  px={2}
                  py={0.5}
                  borderRadius="md"
                  border="1px solid"
                  borderColor="blue.200"
                >
                  {(salesOrderBooking.batchCreationMode || salesOrderBooking.orderReceivedId?.batchCreationMode) === "manual"
                    ? "Manual Batch"
                    : "Auto Batch"}
                </Text>
              </Flex>

              <Box
                className="erp-scrollbar"
                maxH="180px"
                overflowY="auto"
                overflowX="hidden"
                w="100%"
                pr="4px"
                sx={{
                  scrollbarWidth: "thin !important",
                  scrollbarColor: "#718096 #EDF2F7 !important",
                  "&::-webkit-scrollbar": {
                    display: "block !important",
                    width: "8px !important",
                  },
                  "&::-webkit-scrollbar-track": {
                    background: "#EDF2F7 !important",
                    borderRadius: "4px !important",
                  },
                  "&::-webkit-scrollbar-thumb": {
                    background: "#718096 !important",
                    borderRadius: "4px !important",
                  },
                  "&::-webkit-scrollbar-thumb:hover": {
                    background: "#4A5568 !important",
                  },
                }}
              >
                <Table size="sm" borderRadius="md" w="100%" border="1px solid #CBD5E0">
                  <Thead position="sticky" top={0} zIndex={1} bg="#F7FAFC">
                    <Tr bg="#F7FAFC">
                      <Th border="1px solid #4C585B" bg="#F7FAFC">Batch No</Th>
                      <Th border="1px solid #4C585B" bg="#F7FAFC">Qty</Th>
                      <Th border="1px solid #4C585B" bg="#F7FAFC">Mfg Date</Th>
                      <Th border="1px solid #4C585B" bg="#F7FAFC">Exp Date</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {batchesList.map((batch, index) => (
                      <Tr key={batch._id || index}>
                        <Td border="1px solid #4C585B">
                          <CustomInput
                            value={batch.batchName || ""}
                            readOnly={true}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#f9f9f9",
                              cursor: "not-allowed",
                            }}
                          />
                        </Td>
                        <Td border="1px solid #4C585B">
                          <CustomInput
                            value={batch.qty !== undefined && batch.qty !== null ? batch.qty : ""}
                            readOnly={true}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#f9f9f9",
                              cursor: "not-allowed",
                            }}
                          />
                        </Td>
                        <Td border="1px solid #4C585B">
                          <CustomInput
                            value={formatMonthYearSafe(batch.mfgDate)}
                            readOnly={true}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#f9f9f9",
                              cursor: "not-allowed",
                            }}
                          />
                        </Td>
                        <Td border="1px solid #4C585B">
                          <CustomInput
                            value={formatMonthYearSafe(batch.expDate)}
                            readOnly={true}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#f9f9f9",
                              cursor: "not-allowed",
                            }}
                          />
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            </Box>
          );
        })()}


        {selectedCategory && (
          <>

            <Heading size="sm" mt="30px" mb={4} color="#4C585B">
              Product Specifications - {selectedCategory?.name}
            </Heading>
            <SectionLayout>
              <Box w="100%">
                {(() => {
                  const readOnlyStyle = isReadOnly ? { backgroundColor: "transparent", opacity: 1, color: "#000" } : {};
                  return (
                    <Grid
                      templateColumns={{
                        base: "1fr",
                        sm: "repeat(2, 1fr)",
                        md: "repeat(3, 1fr)",
                        lg: "repeat(20, 1fr)",
                      }}
                      gap={2}
                      w="100%"
                    >
                      {/* ---- Artwork ---- */}
                      <FormControl gridColumn={{ lg: "span 3" }} mb={4}>
                        <CustomFormLabel>Artwork</CustomFormLabel>
                        <CustomSelect
                          placeholder="Select Artwork"
                          value={salesOrderBooking.artWork || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            handleArtworkTypeChange(val);
                            if (val === "new" && errors.referenceId) {
                              setErrors((prev) => {
                                const next = { ...prev };
                                delete next.referenceId;
                                return next;
                              });
                            }
                          }}
                          isReadOnly={isReadOnly}
                          style={{ ...readOnlyStyle }}
                        >
                          <option value={"new"}>New</option>
                          <option value={"repeat"}>Repeat</option>
                        </CustomSelect>
                      </FormControl>

                      {salesOrderBooking.artWork === "repeat" && (
                        <FormControl isRequired isInvalid={errors.referenceId} gridColumn={{ lg: "span 2" }}>
                          <CustomFormLabel>Reference Id</CustomFormLabel>
                          <CustomInput
                            placeholder="Enter Reference Id"
                            value={salesOrderBooking.referenceId || ""}
                            onChange={(e) => {
                              setSalesOrderBooking({
                                ...salesOrderBooking,
                                referenceId: e.target.value,
                              });
                              if (errors.referenceId) {
                                setErrors((prev) => {
                                  const next = { ...prev };
                                  delete next.referenceId;
                                  return next;
                                });
                              }
                            }}
                            isReadOnly={isReadOnly}
                            style={{ height: "1.5rem", fontSize: "0.75rem", ...readOnlyStyle }}
                          />
                          {errors.referenceId && (
                            <FormErrorMessage>{errors.referenceId}</FormErrorMessage>
                          )}
                        </FormControl>
                      )}

                      {/* ---- Rate ---- */}
                      <FormControl isRequired isInvalid={errors.rate} gridColumn={{ lg: "span 2" }}>
                        <CustomFormLabel>Rate</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Rate"
                          value={salesOrderBooking.rate}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === "" || /^\d*\.?\d{0,4}$/.test(val)) {
                              if (val.length <= 9) {
                                setSalesOrderBooking({
                                  ...salesOrderBooking,
                                  rate: val,
                                });
                              }
                            }
                          }}
                          onBlur={() => {
                            if (salesOrderBooking.rate !== undefined && salesOrderBooking.rate !== null && salesOrderBooking.rate !== "") {
                              setSalesOrderBooking((prev) => ({
                                ...prev,
                                rate: formatRate(prev.rate),
                              }));
                            }
                          }}
                          isReadOnly={isReadOnly}
                          style={{ height: "1.5rem", fontSize: "0.75rem", ...readOnlyStyle }}
                        />
                        {rateChanged && !isReadOnly && (
                          <HStack mt={1} spacing={1}>
                            <Select size="xs" aria-label="Reason for the rate change" placeholder="Reason for the change" value={rateReason} onChange={(e) => setRateReason(e.target.value)}>
                              {RATE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                            </Select>
                            {rateReason === "Other" && (
                              <Input size="xs" aria-label="Other reason" placeholder="Which reason" value={rateReasonOther} onChange={(e) => setRateReasonOther(e.target.value)} />
                            )}
                          </HStack>
                        )}
                        {rateMoved && !isReadOnly && <Text fontSize="10px" color="gray.500" mt={0.5}>Saved on the order {loadedRate.current ? `(was ₹${loadedRate.current})` : "(it had no rate)"}</Text>}
                        {errors.rate && (
                          <FormErrorMessage fontSize="xs" whiteSpace="nowrap">{errors.rate}</FormErrorMessage>
                        )}
                      </FormControl>
                      {/* ---- Size in mm ---- */}
                      <FormControl gridColumn={{ md: "span 2", lg: "span 4" }} isRequired isInvalid={errors.sizeInMm}>
                        <CustomFormLabel>
                          Size in mm {isThreeDimensional ? "(LxBxH)" : "(LxW)"}
                        </CustomFormLabel>
                        <HStack align="center">
                          <CustomInput
                            placeholder="L"
                            value={dimensions.length}
                            onChange={(e) => {
                              const newVal = e.target.value.replace(/[^0-9.]/g, "");
                              setIsSizeManuallyEdited(true);
                              setDimensions(prev => {
                                const newDims = { ...prev, length: newVal };
                                const sizeStr = isThreeDimensional
                                  ? `${newDims.length}x${newDims.width}x${newDims.height}`
                                  : `${newDims.length}x${newDims.width}`;
                                setSalesOrderBooking(s => ({ ...s, sizeInMm: sizeStr }));
                                return newDims;
                              });
                            }}
                            isReadOnly={isReadOnly}
                            style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px", ...readOnlyStyle }}
                          />
                          <Text>x</Text>
                          <CustomInput
                            placeholder={isThreeDimensional ? "B" : "W"}
                            value={dimensions.width}
                            onChange={(e) => {
                              const newVal = e.target.value.replace(/[^0-9.]/g, "");
                              setIsSizeManuallyEdited(true);
                              setDimensions(prev => {
                                const newDims = { ...prev, width: newVal };
                                const sizeStr = isThreeDimensional
                                  ? `${newDims.length}x${newDims.width}x${newDims.height}`
                                  : `${newDims.length}x${newDims.width}`;
                                setSalesOrderBooking(s => ({ ...s, sizeInMm: sizeStr }));
                                return newDims;
                              });
                            }}
                            isReadOnly={isReadOnly}
                            style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px", ...readOnlyStyle }}
                          />
                          {isThreeDimensional && (
                            <>
                              <Text>x</Text>
                              <CustomInput
                                placeholder="H"
                                value={dimensions.height}
                                onChange={(e) => {
                                  const newVal = e.target.value.replace(/[^0-9.]/g, "");
                                  setIsSizeManuallyEdited(true);
                                  setDimensions(prev => {
                                    const newDims = { ...prev, height: newVal };
                                    const sizeStr = `${newDims.length}x${newDims.width}x${newDims.height}`;
                                    setSalesOrderBooking(s => ({ ...s, sizeInMm: sizeStr }));
                                    return newDims;
                                  });
                                }}
                                isReadOnly={isReadOnly}
                                style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px", ...readOnlyStyle }}
                              />
                            </>
                          )}
                        </HStack>
                        {errors.sizeInMm && (
                          <FormErrorMessage>{errors.sizeInMm}</FormErrorMessage>
                        )}
                      </FormControl>

                      {/* ---- Box Style (Box only) ---- */}
                      {selectedCategory?.name === "Box" && (
                        <FormControl gridColumn={{ lg: "span 3" }}>
                          <CustomFormLabel>Box Style</CustomFormLabel>
                          <CustomSelect
                            placeholder="Select Box Style"
                            value={salesOrderBooking.boxStyle || ""}
                            onChange={(e) => {
                              setSalesOrderBooking({
                                ...salesOrderBooking,
                                boxStyle: e.target.value,
                              });
                            }}
                            isReadOnly={isReadOnly}
                            style={{ ...readOnlyStyle }}
                          >
                            <option value="RTI">RTI</option>
                            <option value="Auto Lock Bottom">Auto Lock Bottom</option>
                            <option value="Crash Lock Bottom">Crash Lock Bottom</option>
                            <option value="Universal">Universal</option>
                            <option value="Mailer Box">Mailer Box</option>
                            <option value="Other">Other</option>
                          </CustomSelect>
                        </FormControl>
                      )}

                      {/* ---- Board direction: the grain against the carton ---- */}
                      <FormControl gridColumn={{ lg: "span 3" }} data-testid="sob-board-direction">
                        <CustomFormLabel>Board Direction</CustomFormLabel>
                        <CustomSelect
                          placeholder="Select Board Direction"
                          value={salesOrderBooking.boardDirection || ""}
                          onChange={(e) => setSalesOrderBooking({ ...salesOrderBooking, boardDirection: e.target.value })}
                          isReadOnly={isReadOnly}
                          style={{ ...readOnlyStyle }}
                        >
                          <option value="along_length">Grain along length</option>
                          <option value="along_width">Grain along width</option>
                        </CustomSelect>
                      </FormControl>

                      {/* ---- Type (Label only) ---- */}
                      {selectedCategory?.name === "Label" && (
                        <FormControl gridColumn={{ lg: "span 3" }}>
                          <CustomFormLabel>Type</CustomFormLabel>
                          <CustomSelect
                            placeholder="Select Type"
                            value={salesOrderBooking.type || ""}
                            onChange={(e) => {
                              const value = e.target.value;
                              setSalesOrderBooking({
                                ...salesOrderBooking,
                                type: value,
                              });
                            }}
                            isReadOnly={isReadOnly}
                            style={{ ...readOnlyStyle }}
                          >
                            <option value={"normal"}>Normal</option>
                            <option value={"sticker"}>Sticker</option>
                          </CustomSelect>
                        </FormControl>
                      )}

                      {/* ---- Brochure Pages ---- */}
                      {selectedCategory?.name === "Brochure" && (
                        <>
                          <FormControl isInvalid={errors.frontPages} gridColumn={{ lg: "span 3" }}>
                            <CustomFormLabel>Front Pages</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Front Page"
                              value={salesOrderBooking.frontPages || ""}
                              maxLength={15}
                              onChange={(e) => {
                                const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                                setSalesOrderBooking((prev) => ({
                                  ...prev,
                                  frontPages: val,
                                }));
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem", padding: "0 6px", ...readOnlyStyle }}
                              isReadOnly={isReadOnly}
                            />
                            {errors.frontPages && (
                              <FormErrorMessage>{errors.frontPages}</FormErrorMessage>
                            )}
                          </FormControl>
                          <FormControl isInvalid={errors.backPages} gridColumn={{ lg: "span 3" }}>
                            <CustomFormLabel>Back Pages</CustomFormLabel>
                            <CustomInput
                              placeholder="Enter Back Page"
                              value={salesOrderBooking.backPages || ""}
                              maxLength={15}
                              onChange={(e) => {
                                const val = e.target.value.replace(/[^a-zA-Z0-9]/g, "");
                                setSalesOrderBooking((prev) => ({
                                  ...prev,
                                  backPages: val,
                                }));
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem", padding: "0 6px", ...readOnlyStyle }}
                              isReadOnly={isReadOnly}
                            />
                            {errors.backPages && (
                              <FormErrorMessage>{errors.backPages}</FormErrorMessage>
                            )}
                          </FormControl>
                        </>
                      )}

                      {/* ---- Process Selection button — opens modal with all
                     printing/coating/lamination/foils/spotUV/other-process
                     fields. Shown whenever a category is selected. */}
                      {selectedCategory && (
                        <>
                          {!isReadOnly && (
                            <FormControl gridColumn={{ lg: "span 3" }} isInvalid={!!errors.processSelection}>
                              <CustomFormLabel>&nbsp;</CustomFormLabel>
                              <Button
                                ref={processSelectionBtnRef}
                                size="sm"
                                colorScheme="blue"
                                onClick={handleProcessSelectionButtonClick}
                                style={{ height: "1.7rem", fontSize: "0.75rem", width: "100%", borderColor: errors.processSelection ? "var(--chakra-colors-red-500)" : undefined, borderWidth: errors.processSelection ? "1.5px" : undefined }}
                              >
                                Process Selection
                              </Button>
                              {errors.processSelection && (
                                <FormErrorMessage style={{ fontSize: "0.75rem", marginTop: "4px" }}>{errors.processSelection}</FormErrorMessage>
                              )}
                            </FormControl>
                          )}

                          {isAdminOrSuperAdmin && id && ["complete", "done"].includes(salesOrderBooking.salesOrderBookingStatus?.toLowerCase()) && (
                            <FormControl gridColumn={{ lg: "span 3" }}>
                              <CustomFormLabel>&nbsp;</CustomFormLabel>
                              <Button
                                size="sm"
                                colorScheme="purple"
                                bg="#6B46C1"
                                color="white"
                                _hover={{ bg: "#553C9A" }}
                                leftIcon={<BiRevision fontSize="14px" />}
                                onClick={() => setIsQtyModalOpen(true)}
                                style={{ height: "1.7rem", fontSize: "0.75rem", width: "100%" }}
                              >
                                {isReadOnly ? "View Quantity" : "Update Quantity"}
                              </Button>
                            </FormControl>
                          )}
                        </>
                      )}
                    </Grid>
                  );
                })()}

                {/* ===== Process ReadOnly Details ===== */}
                {isReadOnly && (
                  <Box w="100%" mt={4}>
                    {(() => {
                      const frontProcs = getFrontProcesses();
                      const backProcs = getBackProcesses();

                      const showFront = salesOrderBooking.processSide === "front" || salesOrderBooking.processSide === "both" || (!salesOrderBooking.processSide && frontProcs.length > 0);
                      const showBack = salesOrderBooking.processSide === "back" || salesOrderBooking.processSide === "both" || (!salesOrderBooking.processSide && backProcs.length > 0);

                      const frontCoating = frontProcs.find(p => p.label === "Coating")?.value || "";
                      const frontLam = frontProcs.find(p => p.label === "Lamination")?.value || "";
                      const frontFoils = frontProcs.find(p => p.label === "Foils")?.value || "";
                      const frontSpot = frontProcs.find(p => p.label === "Spot UV")?.value || "";

                      const backCoating = backProcs.find(p => p.label === "Coating")?.value || "";
                      const backLam = backProcs.find(p => p.label === "Lamination")?.value || "";
                      const backFoils = backProcs.find(p => p.label === "Foils")?.value || "";
                      const backSpot = backProcs.find(p => p.label === "Spot UV")?.value || "";

                      const getPantoneInks = (side) => {
                        const pantoneIds = side === "front"
                          ? salesOrderBooking.printingFrontSide?.pantoneInkCodes
                          : salesOrderBooking.printingBackSide?.pantoneInkCodes;
                        return (pantoneIds || []).map(id => {
                          const found = (inkAndChemicalsState || []).find(item => String(item._id) === String(id));
                          return found ? (found.materialName || found.PANTONENAME || "Unknown") : "";
                        }).filter(Boolean).join(", ");
                      };

                      const frontPantoneInks = getPantoneInks("front");
                      const backPantoneInks = getPantoneInks("back");

                      const renderColors = (side) => {
                        const colorsData = side === "front" ? salesOrderBooking.printingFrontSide?.colors : salesOrderBooking.printingBackSide?.colors;
                        return (
                          <Box display="flex" alignItems="center" gap={3}>
                            {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                              const cs = colorKey === "c" ? "cyan" : colorKey === "m" ? "pink" : colorKey === "y" ? "yellow" : colorKey === "k" ? "gray" : "blue";
                              const bg = colorKey === "c" ? "cyan.500" : colorKey === "m" ? "pink.500" : colorKey === "y" ? "yellow.400" : colorKey === "k" ? "black" : "blue.500";
                              const sx = {
                                "& span.chakra-checkbox__control[data-checked]": {
                                  bg: `${bg} !important`,
                                  borderColor: `${bg} !important`,
                                },
                              };
                              const isChecked = !!colorsData?.[colorKey];
                              return (
                                <Box key={colorKey} display="flex" alignItems="center" opacity={isChecked ? 1 : 0.3}>
                                  <Checkbox
                                    size="md"
                                    colorScheme={cs}
                                    sx={sx}
                                    isChecked={isChecked}
                                    isReadOnly={true}
                                    style={{ pointerEvents: "none" }}
                                  />
                                  <Text ml={1} fontSize="13px" fontWeight="semibold" color="#A0AEC0">{colorKey === "pantone" ? "PANTONE" : colorKey.toUpperCase()}</Text>
                                </Box>
                              );
                            })}
                          </Box>
                        );
                      };

                      const renderSelectInput = (label, value, colSpan = 1, isFlex = false) => {
                        if (!value) return null;
                        const items = typeof value === "string"
                          ? value.split(",").map(item => item.trim()).filter(Boolean)
                          : [value];

                        return (
                          <FormControl gridColumn={isFlex ? undefined : { lg: `span ${colSpan}` }} w={isFlex ? "fit-content" : "100%"} minW="8rem">
                            <CustomFormLabel>{label}</CustomFormLabel>
                            <Box
                              minH="1.85rem"
                              py={1}
                              px={2}
                              border="1px solid"
                              borderColor="#CBD5E0"
                              borderRadius="md"
                              bg="#F8FAFC"
                              w={isFlex ? "fit-content" : "100%"}
                              minW="8rem"
                              h="auto"
                            >
                              <Wrap spacing={1.5} align="center">
                                {items.map((item, idx) => (
                                  <WrapItem key={idx}>
                                    <Tag
                                      size="sm"
                                      bg="white"
                                      border="1px solid"
                                      borderColor="#E2E8F0"
                                      color="gray.700"
                                      fontSize="0.7rem"
                                      fontWeight="medium"
                                      py={0.5}
                                      px={2}
                                      borderRadius="full"
                                      whiteSpace="normal"
                                      wordBreak="break-word"
                                      textAlign="left"
                                    >
                                      {item}
                                    </Tag>
                                  </WrapItem>
                                ))}
                              </Wrap>
                            </Box>
                          </FormControl>
                        );
                      };

                      const hasOtherProcesses =
                        salesOrderBooking.cutting === "yes" ||
                        salesOrderBooking.folding === "yes" ||
                        (salesOrderBooking.binding && salesOrderBooking.binding !== "no") ||
                        salesOrderBooking.dieCut === "yes" ||
                        (salesOrderBooking.emboss && salesOrderBooking.emboss !== "no") ||
                        (salesOrderBooking.pesting && salesOrderBooking.pesting !== "no") ||
                        salesOrderBooking.backToBackPesting === "yes" ||
                        salesOrderBooking.windowPesting === "yes";

                      return (
                        <Box w="100%">
                          <Divider mt={6} mb={6} borderColor="gray.200" />
                          <Stack direction={{ base: "column", lg: showFront && showBack ? "row" : "column" }} divider={showFront && showBack ? <StackDivider borderColor="gray.200" /> : undefined} spacing={8} align="stretch" w="100%">
                            {showFront && (
                              <Box flex="1" minW="0">
                                <Text fontWeight="bold" fontSize="sm" color="#4C585B" mb={3}>
                                  Printing Front Side
                                </Text>
                                {renderColors("front")}

                                <Grid templateColumns={{ base: "repeat(2, minmax(0, 1fr))", lg: (showFront && showBack) ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))" }} gap={4} mt={6}>
                                  {renderSelectInput("Front Pantone Colors", frontPantoneInks, 2)}
                                  {renderSelectInput("Front Coating", frontCoating)}
                                  {renderSelectInput("Front Lamination", frontLam)}
                                  {renderSelectInput("Foils Front Side", frontFoils)}
                                  {renderSelectInput("Spot UV Front Side", frontSpot)}
                                </Grid>
                              </Box>
                            )}

                            {showBack && (
                              <Box flex="1" minW="0">
                                <Text fontWeight="bold" fontSize="sm" color="#4C585B" mb={3}>
                                  Printing Back Side
                                </Text>
                                {renderColors("back")}

                                <Grid templateColumns={{ base: "repeat(2, minmax(0, 1fr))", lg: (showFront && showBack) ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))" }} gap={4} mt={6}>
                                  {renderSelectInput("Back Pantone Colors", backPantoneInks, 2)}
                                  {renderSelectInput("Back Coating", backCoating)}
                                  {renderSelectInput("Back Lamination", backLam)}
                                  {renderSelectInput("Foils Back Side", backFoils)}
                                  {renderSelectInput("Spot UV Back Side", backSpot)}
                                </Grid>
                              </Box>
                            )}
                          </Stack>

                          {hasOtherProcesses && (
                            <>
                              <Divider mt={6} mb={6} borderColor="gray.200" />
                              <Text fontWeight="bold" fontSize="sm" color="#4C585B" mb={3}>
                                Other Processes
                              </Text>
                              <Flex wrap="wrap" gap={6}>
                                {renderSelectInput("Cutting", salesOrderBooking.cutting === "yes" ? "Yes" : "", 1, true)}
                                {renderSelectInput("Folding", salesOrderBooking.folding === "yes" ? "Yes" : "", 1, true)}
                                {renderSelectInput("Binding", salesOrderBooking.binding && salesOrderBooking.binding !== "no" ? salesOrderBooking.binding : "", 1, true)}
                                {renderSelectInput("Die Cut", salesOrderBooking.dieCut === "yes" ? "Yes" : "", 1, true)}
                                {renderSelectInput("Emboss", salesOrderBooking.emboss && salesOrderBooking.emboss !== "no" ? (salesOrderBooking.emboss === "yes" ? "Yes" : salesOrderBooking.emboss) : "", 1, true)}
                                {renderSelectInput("Pesting", salesOrderBooking.pesting && salesOrderBooking.pesting !== "no" ? salesOrderBooking.pesting : "", 1, true)}
                                {renderSelectInput("Back to Back Pesting", salesOrderBooking.backToBackPesting === "yes" ? "Yes" : "", 1, true)}
                                {renderSelectInput("Window Pesting", salesOrderBooking.windowPesting === "yes" ? "Yes" : "", 1, true)}
                              </Flex>
                            </>
                          )}
                        </Box>
                      );
                    })()}
                  </Box>
                )}
              </Box>
            </SectionLayout>
          </>
        )}
        <SectionLayout>
          <Grid templateColumns={{ base: "1fr", sm: "repeat(2, 1fr)", md: "repeat(3, 1fr)", lg: "1.2fr 1fr 2fr 2fr" }} gap={8} mt={6} mb={4} w="100%">
            {/* ---- Sales Order Booking Status ---- */}
            <FormControl>
              <CustomFormLabel>Sales Order Booking Status</CustomFormLabel>
              <CustomSelect
                value={salesOrderBooking.salesOrderBookingStatus || ""}
                onChange={(e) => {
                  setSalesOrderBooking({
                    ...salesOrderBooking,
                    salesOrderBookingStatus: e.target.value,
                  });
                }}
                isReadOnly={isReadOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <option value={"pending"}>Pending</option>
                <option value={"complete"}>Complete</option>
              </CustomSelect>
            </FormControl>

            {/* ---- Status ---- */}
            <StatusSelect
              formData={salesOrderBooking}
              setFormData={setSalesOrderBooking}
              errors={errors}
              isReadOnly={isReadOnly}
            />

            {/* ---- Extra Notes ---- */}
            <FormControl>
              <CustomFormLabel>Extra Notes</CustomFormLabel>
              <CustomInput
                placeholder="Enter extra notes"
                as={"textarea"}
                value={salesOrderBooking.extraNotes}
                onChange={(e) =>
                  setSalesOrderBooking({
                    ...salesOrderBooking,
                    extraNotes: e.target.value,
                  })
                }
                isReadOnly={isReadOnly}
                style={{ height: "3rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            {/* ---- Comment (only in edit/view) ---- */}
            <FormControl>
              <CustomFormLabel>Comment</CustomFormLabel>
              <CustomInput
                placeholder="Enter comment"
                as={"textarea"}
                value={salesOrderBooking.comment || ""}
                onChange={(e) =>
                  setSalesOrderBooking({
                    ...salesOrderBooking,
                    comment: e.target.value,
                  })
                }
                isReadOnly={isReadOnly}
                maxLength={1000}
                style={{ height: "3rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            {id && (
              <CreatedInfoFields
                createdAt={salesOrderBooking.createdAt}
                createdBy={salesOrderBooking.createdBy || salesOrderBooking.orderReceivedId?.createdBy}
                colSpan={2}
              />
            )}
          </Grid>
        </SectionLayout>

        {/* ---- Quantity Change History Section ---- */}
        {salesOrderBooking.quantityLogs && salesOrderBooking.quantityLogs.length > 0 && (
          <SectionLayout>
            <Box w="100%" mt={2} mb={2}>
              <Text fontWeight="bold" fontSize="sm" color="#275B9B" mb={3}>
                Quantity Change History ({salesOrderBooking.quantityLogs.length})
              </Text>
              <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
                <Table size="sm" variant="simple" bg="white">
                  <Thead bg="gray.50">
                    <Tr>
                      <Th fontSize="11px">Date & Time</Th>
                      <Th fontSize="11px">Updated By</Th>
                      <Th fontSize="11px">Quantity Change</Th>
                      <Th fontSize="11px">Quantity Adjustment</Th>
                      <Th fontSize="11px">Reason</Th>
                      <Th fontSize="11px">Remark / Note</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {salesOrderBooking.quantityLogs.slice().reverse().map((log, idx) => {
                      const prevTotal = Number(log.previousQuantity || 0);
                      const newTotal = Number(log.newQuantity || 0);
                      const totalDiff = newTotal - prevTotal;

                      return (
                        <Tr key={idx} _hover={{ bg: "gray.50" }}>
                          <Td fontSize="xs" color="gray.600" whiteSpace="nowrap">
                            {log.updatedAt ? formatDateTimeWithSecondsForDisplay(log.updatedAt) : "-"}
                          </Td>
                          <Td fontSize="xs" fontWeight="semibold" color="gray.800">
                            {log.updatedByName || "SuperAdmin"}
                          </Td>
                          <Td fontSize="xs" py={2}>
                            <VStack align="start" spacing={1.5}>
                              <HStack spacing={1}>
                                {/* <Badge colorScheme="purple" fontSize="10px" px={2} borderRadius="sm">Total</Badge> */}
                                <Tag size="sm" colorScheme="red" variant="subtle">{prevTotal.toLocaleString()} Pcs</Tag>
                                <Text fontSize="xs" color="gray.500">→</Text>
                                <Tag size="sm" colorScheme="green" variant="subtle">{newTotal.toLocaleString()} Pcs</Tag>
                              </HStack>
                              {log.batchBreakdown && log.batchBreakdown.length > 0 && (
                                <VStack align="start" spacing={1} mt={0.5} pl={2} borderLeft="2px solid" borderColor="blue.100">
                                  {log.batchBreakdown.map((b, bIdx) => {
                                    const prev = Number(b.previousQuantity || b.previousQty || 0);
                                    const next = Number(b.newQty || 0);

                                    // Skip unchanged batches to keep history clean
                                    if (b.action === "unchanged" || (prev === next && prev > 0 && b.action !== "added" && b.action !== "removed")) {
                                      return null;
                                    }

                                    if (b.action === "removed" || next === 0) {
                                      return (
                                        <Tag key={bIdx} size="xs" colorScheme="red" variant="subtle" borderRadius="sm">
                                          {b.batchName} Removed {prev > 0 ? `(${prev.toLocaleString()} Pcs)` : ""}
                                        </Tag>
                                      );
                                    }
                                    if (b.action === "added" || prev === 0) {
                                      return (
                                        <Tag key={bIdx} size="xs" colorScheme="green" variant="subtle" borderRadius="sm">
                                          {b.batchName} Added ({next.toLocaleString()} Pcs)
                                        </Tag>
                                      );
                                    }
                                    return (
                                      <Tag key={bIdx} size="xs" colorScheme="blue" variant="subtle" borderRadius="sm">
                                        {b.batchName}: {prev.toLocaleString()} Pcs → {next.toLocaleString()} Pcs
                                      </Tag>
                                    );
                                  })}
                                </VStack>
                              )}
                            </VStack>
                          </Td>

                          {/* Quantity Adjustment Column */}
                          <Td fontSize="xs" py={2} verticalAlign="top">
                            <VStack align="start" spacing={1.5}>
                              {totalDiff > 0 ? (
                                <Tag size="sm" colorScheme="green" variant="solid" borderRadius="sm" fontWeight="bold">
                                  +{totalDiff.toLocaleString()} Pcs
                                </Tag>
                              ) : totalDiff < 0 ? (
                                <Tag size="sm" colorScheme="red" variant="solid" borderRadius="sm" fontWeight="bold">
                                  {totalDiff.toLocaleString()} Pcs
                                </Tag>
                              ) : (
                                <Tag size="sm" colorScheme="gray" variant="subtle" borderRadius="sm" fontWeight="bold">
                                  0 Pcs
                                </Tag>
                              )}

                              {log.batchBreakdown && log.batchBreakdown.length > 0 && (
                                <VStack align="start" spacing={1} mt={0.5} pl={2} borderLeft="2px solid" borderColor="blue.100">
                                  {log.batchBreakdown.map((b, bIdx) => {
                                    const prev = Number(b.previousQuantity || b.previousQty || 0);
                                    const next = Number(b.newQty || 0);
                                    const batchDiff = next - prev;

                                    if (b.action === "unchanged" || (prev === next && prev > 0 && b.action !== "added" && b.action !== "removed")) {
                                      return null;
                                    }

                                    if (b.action === "removed" || next === 0) {
                                      return (
                                        <Tag key={bIdx} size="xs" colorScheme="red" variant="subtle" borderRadius="sm">
                                          -{prev.toLocaleString()} Pcs
                                        </Tag>
                                      );
                                    }
                                    if (b.action === "added" || prev === 0) {
                                      return (
                                        <Tag key={bIdx} size="xs" colorScheme="green" variant="subtle" borderRadius="sm">
                                          +{next.toLocaleString()} Pcs
                                        </Tag>
                                      );
                                    }
                                    return (
                                      <Tag key={bIdx} size="xs" colorScheme={batchDiff > 0 ? "green" : batchDiff < 0 ? "red" : "gray"} variant="subtle" borderRadius="sm">
                                        {batchDiff > 0 ? `+${batchDiff.toLocaleString()}` : batchDiff.toLocaleString()} Pcs
                                      </Tag>
                                    );
                                  })}
                                </VStack>
                              )}
                            </VStack>
                          </Td>

                          <Td fontSize="xs" fontWeight="medium" color="blue.700">
                            {log.reason || "-"}
                          </Td>
                          <Td fontSize="xs" color="gray.700">
                            {log.remark || "-"}
                          </Td>
                        </Tr>
                      );
                    })}
                  </Tbody>
                </Table>
              </Box>
            </Box>
          </SectionLayout>
        )}

        {/* ---- Process Selection History Section (Option 3: Expandable Row / View Details) ---- */}
        {salesOrderBooking.processSelectionLogs && salesOrderBooking.processSelectionLogs.length > 0 && (
          <SectionLayout>
            <Box w="100%" mt={2} mb={2}>
              <Text fontWeight="bold" fontSize="sm" color="#275B9B" mb={3}>
                Process Selection Change History ({salesOrderBooking.processSelectionLogs.length})
              </Text>
              <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
                <Table size="sm" variant="simple" bg="white">
                  <Thead bg="gray.50">
                    <Tr>
                      <Th fontSize="11px">Date & Time</Th>
                      <Th fontSize="11px">Updated By</Th>
                      <Th fontSize="11px">Process Changes</Th>
                      <Th fontSize="11px">Reason</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {salesOrderBooking.processSelectionLogs.slice().reverse().map((log, idx) => {
                      const isExpanded = !!expandedLogIndexes[idx];

                      const isCleanTag = (str) => {
                        if (!str) return false;
                        const s = String(str).trim().toLowerCase();
                        return s !== "-" && s !== "none" && s !== "no" && !s.endsWith(": no") && !s.endsWith(": false") && !s.endsWith(": none");
                      };

                      const cleanLabel = (str) => {
                        if (!str) return "";
                        return String(str)
                          .replace(/ Coating \(\d+\)/gi, " Coating")
                          .replace(/: yes$/gi, "")
                          .replace(/: true$/gi, "");
                      };

                      const parseToMap = (list) => {
                        const map = {};
                        if (!Array.isArray(list)) return map;
                        list.filter(isCleanTag).forEach(item => {
                          const cleaned = cleanLabel(item);
                          const parts = cleaned.split(":");
                          if (parts.length >= 2) {
                            const cat = parts[0].trim();
                            const val = parts.slice(1).join(":").trim();
                            const vals = val.split(",").map(v => v.trim()).filter(Boolean);
                            if (!map[cat]) map[cat] = [];
                            map[cat].push(...vals);
                          } else {
                            const cat = cleaned.trim();
                            if (!map[cat]) map[cat] = [];
                            map[cat].push("Selected");
                          }
                        });
                        Object.keys(map).forEach(k => {
                          map[k] = Array.from(new Set(map[k]));
                        });
                        return map;
                      };

                      const prevMap = parseToMap(log.previousSelection);
                      const newMap = parseToMap(log.newSelection);

                      const allCategories = Array.from(new Set([...Object.keys(prevMap), ...Object.keys(newMap)]));
                      const diffs = [];

                      allCategories.forEach(cat => {
                        const oldList = prevMap[cat] || [];
                        const newList = newMap[cat] || [];
                        const oldStr = oldList.length > 0 ? oldList.join(", ") : "None";
                        const newStr = newList.length > 0 ? newList.join(", ") : "None";

                        if (oldStr !== newStr) {
                          if (oldStr === "None" && newStr !== "None") {
                            diffs.push({
                              category: cat,
                              type: "added",
                              oldVal: "None",
                              newVal: newStr
                            });
                          } else if (oldStr !== "None" && newStr === "None") {
                            diffs.push({
                              category: cat,
                              type: "removed",
                              oldVal: oldStr,
                              newVal: "None"
                            });
                          } else {
                            diffs.push({
                              category: cat,
                              type: "changed",
                              oldVal: oldStr,
                              newVal: newStr
                            });
                          }
                        }
                      });

                      return (
                        <React.Fragment key={idx}>
                          <Tr _hover={{ bg: "gray.50" }}>
                            <Td fontSize="xs" color="gray.600" whiteSpace="nowrap" verticalAlign="middle">
                              {log.updatedAt ? formatDateTimeWithSecondsForDisplay(log.updatedAt) : "-"}
                            </Td>
                            <Td fontSize="xs" fontWeight="semibold" color="gray.800" verticalAlign="middle">
                              {log.updatedByName || "SuperAdmin"}
                            </Td>
                            <Td fontSize="xs" py={2} verticalAlign="middle">
                              {diffs.length > 0 ? (
                                <Button
                                  size="xs"
                                  colorScheme="blue"
                                  variant={isExpanded ? "solid" : "outline"}
                                  rightIcon={isExpanded ? <BiChevronUp /> : <BiChevronDown />}
                                  onClick={() => toggleLogExpand(idx)}
                                  borderRadius="md"
                                >
                                  {isExpanded ? "Hide Details" : `View Details (${diffs.length} ${diffs.length === 1 ? "Change" : "Changes"})`}
                                </Button>
                              ) : (
                                <Text fontSize="xs" color="gray.400" fontStyle="italic">No changes detected</Text>
                              )}
                            </Td>
                            <Td fontSize="xs" fontWeight="medium" color="gray.800" verticalAlign="middle">
                              {log.reason}
                            </Td>
                          </Tr>

                          {/* Option 3: Expandable Breakdown Card */}
                          {isExpanded && diffs.length > 0 && (
                            <Tr bg="blue.50/40">
                              <Td colSpan={4} p={3}>
                                <Box border="1px solid" borderColor="blue.200" borderRadius="md" bg="white" p={3} shadow="sm">
                                  <Text fontSize="xs" fontWeight="bold" color="#275B9B" mb={2.5}>
                                    Process Selection Old vs New Comparison ({diffs.length})
                                  </Text>
                                  <Table size="xs" variant="simple">
                                    <Thead bg="gray.100">
                                      <Tr>
                                        <Th fontSize="10px">Process / Category</Th>
                                        <Th fontSize="10px">Previous Value</Th>
                                        <Th fontSize="10px">New Value</Th>
                                        <Th fontSize="10px">Action Status</Th>
                                      </Tr>
                                    </Thead>
                                    <Tbody>
                                      {diffs.map((diff, dIdx) => (
                                        <Tr key={dIdx}>
                                          <Td fontSize="xs" fontWeight="semibold" color="gray.700">
                                            {diff.category}
                                          </Td>
                                          <Td fontSize="xs">
                                            <Tag size="sm" colorScheme={diff.oldVal === "None" ? "gray" : "purple"} variant="subtle">
                                              {diff.oldVal}
                                            </Tag>
                                          </Td>
                                          <Td fontSize="xs">
                                            <Tag size="sm" colorScheme={diff.newVal === "None" ? "gray" : "teal"} variant="subtle" fontWeight="semibold">
                                              {diff.newVal}
                                            </Tag>
                                          </Td>
                                          <Td fontSize="xs">
                                            {diff.type === "changed" && (
                                              <Badge colorScheme="blue" variant="subtle" fontSize="10px">Modified</Badge>
                                            )}
                                            {diff.type === "added" && (
                                              <Badge colorScheme="green" variant="solid" fontSize="10px">+ Added</Badge>
                                            )}
                                            {diff.type === "removed" && (
                                              <Badge colorScheme="red" variant="solid" fontSize="10px">- Removed</Badge>
                                            )}
                                          </Td>
                                        </Tr>
                                      ))}
                                    </Tbody>
                                  </Table>
                                </Box>
                              </Td>
                            </Tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </Tbody>
                </Table>
              </Box>
            </Box>
          </SectionLayout>
        )}

        {/* The order grew after its Job Card / MR: grow the Job Card and ask for the extra paper (2026-10-23).
            Keyed on the quantity so it reads again after "Update Quantity" changes it */}
        {id && <OrderIncreasePanel key={`oi-${salesOrderBooking.totalQuantity ?? ""}`} sobId={id} />}
        {/* An approval rule set: who the SOB waits for, and Approve or Reject for that person (nothing waits without one) */}
        {id && <SobApprovalPanel sobId={id} isReadOnly={isReadOnly} onDecided={fetchFreshSobData} />}
        {id && !isReadOnly && savedComplete && ["complete", "completed", "done"].includes(String(salesOrderBooking?.salesOrderBookingStatus || "").toLowerCase().trim()) && (
          <SectionLayout>
            <FormControl isRequired isInvalid={!!errors.changeReason} maxW="40rem">
              <CustomFormLabel>Why does the approved SOB change?</CustomFormLabel>
              <Textarea size="sm" rows={2} aria-label="Why does the approved SOB change?" data-testid="sob-change-reason" value={changeReason} onChange={(e) => setChangeReason(e.target.value)} />
              <FormErrorMessage>{errors.changeReason}</FormErrorMessage>
            </FormControl>
          </SectionLayout>
        )}
        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={!isDirty}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Update Sales Order Booking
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
              onClick={onClose || (() => navigate(-1))}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Close
            </CustomButton>
          )}
        </ButtonsLayout>
      </FormLayout>

      {/* ---- All Modals ---- */}
      <CustomModal
        isOpen={isLaminationOpen}
        onClose={() => setIsLaminationOpen(false)}
        onSubmit={async (name) => {
          try {
            const response = await laminationService.create({ name, status: 1 });
            if (response.status === true) {
              setLaminationsState((prev) => [...prev, response.data.data]);
              setIsLaminationOpen(false);
            }
          } catch (error) {
            // Silently handled
          }
        }}
        modelName="Lamination"
        textLabel="Lamination Name"
        placeHolder="Enter Lamination Name"
      />

      <CustomModal
        isOpen={isPestingOpen}
        onClose={() => setIsPestingOpen(false)}
        onSubmit={async (name) => {
          try {
            const response = await pestingService.create({ name, status: 1 });
            if (response.status === true) {
              // The lists come from the dropdowns: read again, the new one with them (no list of its own here)
              await refetchDropdowns();
              setIsPestingOpen(false);
            }
          } catch (error) {
            showError("Pesting not added", error?.response?.data?.message || error?.message);
          }
        }}
        modelName="Pesting"
        textLabel="Pesting Name"
        placeHolder="Enter Pesting Name"
      />

      <CustomModal
        isOpen={isBindingOpen}
        onClose={() => setIsBindingOpen(false)}
        onSubmit={async (name) => {
          try {
            const response = await bindingService.create({ name, status: 1 });
            if (response.status === true) {
              await refetchDropdowns();
              setIsBindingOpen(false);
            }
          } catch (error) {
            showError("Binding not added", error?.response?.data?.message || error?.message);
          }
        }}
        modelName="Binding"
        textLabel="Binding Name"
        placeHolder="Enter Binding Name"
      />

      <CustomInkAndChemical
        isOpen={isInkAndChemicalOpen}
        onClose={() => setIsInkAndChemicalOpen(false)}
        onSuccess={async (newInk) => {
          try {
            await refetchDropdowns();
            const response = await inkAndChemicalService.getAll({ status: "all", limit: 20000 });
            if (response.status) {
              const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
              setInkAndChemicalsState(Array.isArray(respData) ? respData : []);
            }

            const newInkId = newInk?._id || newInk?.data?._id || newInk?.data?.data?._id;
            if (newInkId) {
              setSalesOrderBooking((prev) => {
                const next = { ...prev };

                // Auto-select for Front if Front Pantone checkbox is checked
                if (next.printingFrontSide?.colors?.pantone) {
                  const frontCodes = Array.isArray(next.printingFrontSide.pantoneInkCodes)
                    ? [...next.printingFrontSide.pantoneInkCodes]
                    : [];
                  if (!frontCodes.includes(newInkId)) {
                    frontCodes.push(newInkId);
                  }
                  next.printingFrontSide = {
                    ...next.printingFrontSide,
                    pantoneInkCodes: frontCodes,
                  };
                }

                // Auto-select for Back if Back Pantone checkbox is checked
                if (next.printingBackSide?.colors?.pantone) {
                  const backCodes = Array.isArray(next.printingBackSide.pantoneInkCodes)
                    ? [...next.printingBackSide.pantoneInkCodes]
                    : [];
                  if (!backCodes.includes(newInkId)) {
                    backCodes.push(newInkId);
                  }
                  next.printingBackSide = {
                    ...next.printingBackSide,
                    pantoneInkCodes: backCodes,
                  };
                }

                return next;
              });

              // Clear errors if any
              setErrors((prev) => {
                const next = { ...prev };
                delete next.frontPantoneInkCodes;
                delete next.backPantoneInkCodes;
                return next;
              });
            }
          } catch (err) {
            console.error("Error updating ink chemicals: ", err);
          }
          setIsInkAndChemicalOpen(false);
        }}
      />

      {/* ==================== Process Side Selection Modal ==================== */}
      <Modal
        isOpen={isProcessSideModalOpen}
        onClose={() => {
          setIsProcessSideModalOpen(false);
          setProcessSideError("");
        }}
        size="md"
        isCentered
        finalFocusRef={processSelectionBtnRef}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader bg="#275B9B" color="white" borderTopRadius="md" fontSize="md">
            Select Process Side
          </ModalHeader>
          <ModalCloseButton color="white" />
          <ModalBody py={6} onClick={tickFromName}>
            <Stack spacing={4}>
              <HStack spacing={2} align="center" width="fit-content">
                <Checkbox
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setSalesOrderBooking((prev) => ({
                        ...prev,
                        processSide: "front",
                        printingBackSide: { colors: {}, pantoneInkCodes: [] },
                        backCoating: [],
                        backLamination: [],
                        foilsBackSideDetails: [],
                        foilsBackSide: "",
                      }));
                      setIsBackOtherChecked(false);
                      setProcessSideError("");
                      setIsProcessSideModalOpen(false);
                      setTimeout(() => setIsProcessSelectionOpen(true), 50);
                    }
                  }}
                  isChecked={salesOrderBooking.processSide === "front"}
                  onChange={() => {
                    setSalesOrderBooking((prev) => ({
                      ...prev,
                      processSide: "front",
                      // Clear all Back-side process data since Back is no longer selected
                      printingBackSide: { colors: {}, pantoneInkCodes: [] },
                      backCoating: [],
                      backLamination: [],
                      foilsBackSideDetails: [],
                      foilsBackSide: "",
                    }));
                    setIsBackOtherChecked(false); // reset Back "Other foils" UI flag
                  }}
                />
                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                  Front Process
                </Text>
              </HStack>
              <HStack spacing={2} align="center" width="fit-content">
                <Checkbox
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setSalesOrderBooking((prev) => ({
                        ...prev,
                        processSide: "back",
                        printingFrontSide: { colors: {}, pantoneInkCodes: [] },
                        frontCoating: [],
                        frontLamination: [],
                        foilsFrontSideDetails: [],
                        foilsFrontSide: "",
                      }));
                      setIsFrontOtherChecked(false);
                      setProcessSideError("");
                      setIsProcessSideModalOpen(false);
                      setTimeout(() => setIsProcessSelectionOpen(true), 50);
                    }
                  }}
                  isChecked={salesOrderBooking.processSide === "back"}
                  onChange={() => {
                    setSalesOrderBooking((prev) => ({
                      ...prev,
                      processSide: "back",
                      // Clear all Front-side process data since Front is no longer selected
                      printingFrontSide: { colors: {}, pantoneInkCodes: [] },
                      frontCoating: [],
                      frontLamination: [],
                      foilsFrontSideDetails: [],
                      foilsFrontSide: "",
                    }));
                    setIsFrontOtherChecked(false); // reset Front "Other foils" UI flag
                  }}
                />
                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                  Back Process
                </Text>
              </HStack>
              <HStack spacing={2} align="center" width="fit-content">
                <Checkbox
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setSalesOrderBooking((prev) => ({
                        ...prev,
                        processSide: "both",
                      }));
                      setProcessSideError("");
                      setIsProcessSideModalOpen(false);
                      setTimeout(() => setIsProcessSelectionOpen(true), 50);
                    }
                  }}
                  isChecked={salesOrderBooking.processSide === "both"}
                  onChange={() => setSalesOrderBooking((prev) => ({
                    ...prev,
                    processSide: "both",
                    // "Both" retains all Front and Back process data — no cleanup needed
                  }))}
                />
                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                  Both
                </Text>
              </HStack>
              {processSideError && (
                <Text color="red.500" fontSize="sm">
                  {processSideError}
                </Text>
              )}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <CustomButton
              designType={3}
              onClick={() => {
                setIsProcessSideModalOpen(false);
                setProcessSideError("");
              }}
              style={{ height: "2rem", fontSize: "0.875rem", marginRight: "0.5rem" }}
            >
              Cancel
            </CustomButton>
            <CustomButton
              onClick={() => {
                if (!salesOrderBooking.processSide) {
                  setProcessSideError("Please select at least one process side.");
                  return;
                }
                setProcessSideError("");
                setIsProcessSideModalOpen(false);
                setIsProcessSelectionOpen(true);
              }}
              style={{ height: "2rem", fontSize: "0.875rem" }}
            >
              Continue
            </CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* ==================== Process Selection Modal ====================
          Consolidates Printing F/B colors, Pantone ink, Coating, Lamination,
          Foils, Spot UV, and category-aware Other Processes into one modal.
          Each control writes to the SAME state field/type as the previous
          inline inputs, so the save handler is unchanged. */}
      <Modal
        isOpen={isProcessSelectionOpen}
        onClose={() => setIsProcessSelectionOpen(false)}
        size="3xl"
        scrollBehavior="inside"
        preserveScrollBarGap={true}
        blockScrollOnMount={false}
        finalFocusRef={processSelectionBtnRef}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader bg="#275B9B" color="white" borderTopRadius="md" fontSize="md">
            Process Selection
          </ModalHeader>
          <ModalCloseButton color="white" />

          <ModalBody py={4} sx={{ overflowAnchor: "none" }} onClick={tickFromName}>
            {(() => {
              const renderSection = (title, showFront, showBack) => (
                <Box mb={8}>
                  {title && (
                    <Heading size="md" color="#275B9B" mb={4} borderBottom="2px solid #275B9B" pb={2}>
                      {title}
                    </Heading>
                  )}

                  {/* Header row for columns */}
                  <Grid
                    templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"}
                    gap={2}
                    mb={2}
                    pb={1}
                    borderBottom="1px solid #E2E8F0"
                    px={2}
                  >
                    <Box>
                      <Text fontWeight="bold" fontSize="xs" color="#275B9B">
                        Process Name
                      </Text>
                    </Box>
                    {showFront && (
                      <Heading size="xs" color="#275B9B" textAlign="center" fontSize="xs" fontWeight="bold">
                        Front Process
                      </Heading>
                    )}
                    {showBack && (
                      <Heading size="xs" color="#275B9B" textAlign="center" fontSize="xs" fontWeight="bold">
                        Back Process
                      </Heading>
                    )}
                  </Grid>

                  {/* ===== Colors ===== */}
                  <Box mb={2}>
                    <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Colors</Text>
                    {["c", "m", "y", "k", "pantone"].map((colorKey) => {
                      const cs = colorKey === "c" ? "cyan" : colorKey === "m" ? "pink" : colorKey === "y" ? "yellow" : colorKey === "k" ? "gray" : "blue";
                      const bg = colorKey === "c" ? "cyan.500" : colorKey === "m" ? "pink.500" : colorKey === "y" ? "yellow.400" : colorKey === "k" ? "black" : "blue.500";
                      const sx = {
                        "& span.chakra-checkbox__control[data-checked]": {
                          bg: `${bg} !important`,
                          borderColor: `${bg} !important`,
                        },
                      };
                      return (
                        <Grid
                          key={`color-row-${colorKey}`}
                          templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"}
                          gap={2}
                          alignItems="center"
                          py={1}
                          px={2}
                          borderBottom="1px solid #E2E8F0"
                          mb={1}
                        >
                          <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">{colorKey === "pantone" ? "Pantone" : colorKey.toUpperCase()}</Text>
                          <Box display={showFront ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              colorScheme={cs}
                              sx={sx}
                              isChecked={!!salesOrderBooking.printingFrontSide?.colors?.[colorKey]}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setSalesOrderBooking((prev) => {
                                  const front = { ...(prev.printingFrontSide || {}) };
                                  front.colors = { ...(front.colors || {}), [colorKey]: checked };
                                  if (colorKey === "pantone" && !checked) {
                                    front.pantoneInkCodes = [];
                                  }
                                  return { ...prev, printingFrontSide: front };
                                });
                                if (colorKey === "pantone" && !checked && errors.frontPantoneInkCodes) {
                                  setErrors((prev) => {
                                    const { frontPantoneInkCodes, ...rest } = prev;
                                    return rest;
                                  });
                                }
                              }}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                          <Box display={showBack ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              colorScheme={cs}
                              sx={sx}
                              isChecked={!!salesOrderBooking.printingBackSide?.colors?.[colorKey]}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setSalesOrderBooking((prev) => {
                                  const back = { ...(prev.printingBackSide || {}) };
                                  back.colors = { ...(back.colors || {}), [colorKey]: checked };
                                  if (colorKey === "pantone" && !checked) {
                                    back.pantoneInkCodes = [];
                                  }
                                  return { ...prev, printingBackSide: back };
                                });
                                if (colorKey === "pantone" && !checked && errors.backPantoneInkCodes) {
                                  setErrors((prev) => {
                                    const { backPantoneInkCodes, ...rest } = prev;
                                    return rest;
                                  });
                                }
                              }}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                        </Grid>
                      );
                    })}
                  </Box>

                  {/* ===== Pantone Ink Code ===== */}
                  {(salesOrderBooking.printingFrontSide?.colors?.pantone || salesOrderBooking.printingBackSide?.colors?.pantone) && (
                    <Box mb={2}>
                      <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Pantone Ink Code</Text>
                      <Grid templateColumns={showFront && showBack ? "150px 1fr 1fr" : "150px 1fr"} gap={3} alignItems="start" px={2}>
                        <Text fontSize="xs" fontWeight="bold" color="gray.700" pt={2}>Select Ink Chemical <span style={{ color: "red" }}>*</span></Text>
                        <Box minW={0} display={showFront ? "block" : "none"}>
                          {salesOrderBooking.printingFrontSide?.colors?.pantone ? (
                            <FormControl isInvalid={!!errors.frontPantoneInkCodes}>
                              <CustomMultiSelect isLoading={dropdownsLoading}
                                placeholder="Front Ink"
                                value={salesOrderBooking.printingFrontSide.pantoneInkCodes || []}
                                options={inkAndChemicalOptions}
                                onChange={(e) => setSalesOrderBooking((prev) => ({
                                  ...prev,
                                  printingFrontSide: {
                                    ...(prev.printingFrontSide || {}),
                                    pantoneInkCodes: Array.isArray(e) ? e.filter(Boolean) : [],
                                  },
                                }))}
                                isReadOnly={isReadOnly}
                                chipsOutside
                              />
                              {errors.frontPantoneInkCodes && (
                                <FormErrorMessage>{errors.frontPantoneInkCodes}</FormErrorMessage>
                              )}
                            </FormControl>
                          ) : (<Text fontSize="xs" color="#ccc" textAlign="center">—</Text>)}
                        </Box>
                        <Box minW={0} display={showBack ? "block" : "none"}>
                          {salesOrderBooking.printingBackSide?.colors?.pantone ? (
                            <FormControl isInvalid={!!errors.backPantoneInkCodes}>
                              <CustomMultiSelect isLoading={dropdownsLoading}
                                placeholder="Back Ink"
                                value={salesOrderBooking.printingBackSide.pantoneInkCodes || []}
                                options={inkAndChemicalOptions}
                                onChange={(e) => setSalesOrderBooking((prev) => ({
                                  ...prev,
                                  printingBackSide: {
                                    ...(prev.printingBackSide || {}),
                                    pantoneInkCodes: Array.isArray(e) ? e.filter(Boolean) : [],
                                  },
                                }))}
                                isReadOnly={isReadOnly}
                                chipsOutside
                              />
                              {errors.backPantoneInkCodes && (
                                <FormErrorMessage>{errors.backPantoneInkCodes}</FormErrorMessage>
                              )}
                            </FormControl>
                          ) : (<Text fontSize="xs" color="#ccc" textAlign="center">—</Text>)}
                        </Box>
                      </Grid>
                      {!isReadOnly && (
                        <CustomButton
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          mt={2}
                          onClick={() => setIsInkAndChemicalOpen(true)}
                        >
                          + Add New Ink And Chemical
                        </CustomButton>
                      )}
                    </Box>
                  )}

                  {selectedCategory?.name !== "Leaflet" && (
                    <>
                      {/* ===== Coating ===== */}
                      <Box mb={2}>
                        <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Coating</Text>
                        {(coatings || []).filter(c => c.name?.toLowerCase() !== "no").map(coating => {
                          const fc = (salesOrderBooking.frontCoating || []).includes(coating._id);
                          const bc = (salesOrderBooking.backCoating || []).includes(coating._id);
                          return (
                            <Grid key={`coat-row-${coating._id}`} templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="center" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                              <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">{coating.name}</Text>
                              <Box display={showFront ? "flex" : "none"} justifyContent="center">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={fc}
                                  onChange={(e) => {
                                    const cur = salesOrderBooking.frontCoating || [];
                                    const next = e.target.checked ? [...cur, coating._id] : cur.filter(id => id !== coating._id);
                                    setSalesOrderBooking({ ...salesOrderBooking, frontCoating: next });
                                  }}
                                  isDisabled={isReadOnly}
                                />
                              </Box>
                              <Box display={showBack ? "flex" : "none"} justifyContent="center">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={bc}
                                  onChange={(e) => {
                                    const cur = salesOrderBooking.backCoating || [];
                                    const next = e.target.checked ? [...cur, coating._id] : cur.filter(id => id !== coating._id);
                                    setSalesOrderBooking({ ...salesOrderBooking, backCoating: next });
                                  }}
                                  isDisabled={isReadOnly}
                                />
                              </Box>
                            </Grid>
                          );
                        })}
                      </Box>

                      {/* ===== Lamination ===== */}
                      {/* ===== Lamination (radio-behavior, preserves static/dynamic split) ===== */}
                      <Box mb={2}>
                        <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Lamination</Text>
                        {(() => {
                          const STATIC = ["Gloss", "Gloss Thermal", "Matte", "Matte Thermal", "Silver", "Golden", "Pearl", "3D Silver", "3D Transparent", "Velvet"];
                          const isStaticBackCat = ["Brochure", "Catch Cover", "Box", "Label"].includes(selectedCategory?.name) || showConditionalBinding;
                          const dynLam = (laminationsState || []).filter(l => l?.name);
                          const rows = [
                            ...STATIC.map(name => ({ name, _id: dynLam.find(l => l.name === name)?._id })),
                            ...dynLam.filter(l => !STATIC.includes(l.name)).map(l => ({ name: l.name, _id: l._id })),
                          ];
                          return rows.map(row => {
                            const frontValues = toArray(salesOrderBooking.frontLamination);
                            const backValues = toArray(salesOrderBooking.backLamination);
                            const fChecked = frontValues.includes(row.name);
                            const bValue = (isStaticBackCat || STATIC.includes(row.name)) ? row.name : (row._id || row.name);
                            const bChecked = backValues.includes(bValue);
                            const isBackSupported = showBack && (STATIC.includes(row.name) || !!row._id || true);

                            const handleLaminationChange = (side, checked, value, valueName) => {
                              let current = salesOrderBooking[side] || [];
                              if (!Array.isArray(current)) current = current ? [current] : [];

                              let next = [];
                              if (checked) {
                                if (isParentLaminationName(valueName)) {
                                  // If a parent (e.g., Silver) is selected, remove any existing selection
                                  next = [value];
                                } else if (isDependentLaminationName(valueName)) {
                                  if (hasLaminationParent(current, laminationsState)) {
                                    // If Parent is selected, allow multi-select for dependents (like it worked in the past)
                                    next = [
                                      ...current.filter((v) =>
                                        isParentLaminationName(getLaminationName(v, laminationsState)) ||
                                        isDependentLaminationName(getLaminationName(v, laminationsState))
                                      ),
                                      value,
                                    ];
                                  } else {
                                    // If NO Parent is selected, single-select (replace everything)
                                    next = [value];
                                  }
                                } else {
                                  // Any normal lamination replaces everything
                                  next = [value];
                                }
                              } else {
                                if (isParentLaminationName(valueName)) {
                                  // If parent is unchecked, clear the parent and all dependent laminations
                                  next = current.filter(v =>
                                    v !== value &&
                                    !isDependentLaminationName(getLaminationName(v, laminationsState))
                                  );
                                } else {
                                  next = current.filter(v => v !== value);
                                }
                              }
                              // Remove duplicates just in case
                              next = cleanLaminationSelection(next, laminationsState);
                              setSalesOrderBooking({ ...salesOrderBooking, [side]: next });
                            };

                            return (
                              <Grid key={`lam-row-${row.name}`} templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="center" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">{row.name}</Text>
                                <Box display={showFront ? "flex" : "none"} justifyContent="center">
                                  <Checkbox
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                    size="lg"
                                    isChecked={fChecked}
                                    onChange={(e) => handleLaminationChange("frontLamination", e.target.checked, row.name, row.name)}
                                    isDisabled={isReadOnly}
                                  />
                                </Box>
                                <Box display={showBack ? "flex" : "none"} justifyContent="center">
                                  {isBackSupported ? (
                                    <Checkbox
                                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                      size="lg"
                                      isChecked={bChecked}
                                      onChange={(e) => handleLaminationChange("backLamination", e.target.checked, bValue, row.name)}
                                      isDisabled={isReadOnly}
                                    />
                                  ) : (<Text fontSize="xs" color="#ccc">—</Text>)}
                                </Box>
                              </Grid>
                            );
                          });
                        })()}
                        {!isReadOnly && !["Brochure", "Catch Cover", "Box", "Label"].includes(selectedCategory?.name) && (
                          <CustomButton
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            mt={2}
                            onClick={() => setIsLaminationOpen(true)}
                          >
                            + Add New Lamination
                          </CustomButton>
                        )}
                        {errors.frontLamination && (
                          <Text color="red.500" fontSize="xs" mt={1}>{errors.frontLamination}</Text>
                        )}
                        {errors.backLamination && (
                          <Text color="red.500" fontSize="xs" mt={1}>{errors.backLamination}</Text>
                        )}
                      </Box>

                      {/* ===== Foils ===== */}
                      <Box mb={2}>
                        <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Foils</Text>
                        {FOIL_DETAIL_OPTIONS.map(opt => (
                          <Grid key={`foil-row-${opt}`} templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="center" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                            <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">{opt.charAt(0).toUpperCase() + opt.slice(1)}</Text>
                            <Box display={showFront ? "flex" : "none"} justifyContent="center">
                              <Checkbox
                                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                size="lg"
                                isChecked={Array.isArray(salesOrderBooking.foilsFrontSideDetails) && salesOrderBooking.foilsFrontSideDetails.includes(opt)}
                                onChange={() => toggleFoil("foilsFrontSideDetails", opt)}
                                isDisabled={isReadOnly}
                              />
                            </Box>
                            <Box display={showBack ? "flex" : "none"} justifyContent="center">
                              <Checkbox
                                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                size="lg"
                                isChecked={Array.isArray(salesOrderBooking.foilsBackSideDetails) && salesOrderBooking.foilsBackSideDetails.includes(opt)}
                                onChange={() => toggleFoil("foilsBackSideDetails", opt)}
                                isDisabled={isReadOnly}
                              />
                            </Box>
                          </Grid>
                        ))}
                        {/* Other row */}
                        <Grid templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="center" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                          <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">Other</Text>
                          <Box display={showFront ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              isChecked={isFrontOtherChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setIsFrontOtherChecked(checked);
                                if (!checked) updateOtherFoilValue("foilsFrontSideDetails", "");
                              }}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                          <Box display={showBack ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              isChecked={isBackOtherChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setIsBackOtherChecked(checked);
                                if (!checked) updateOtherFoilValue("foilsBackSideDetails", "");
                              }}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                        </Grid>

                        {(isFrontOtherChecked || isBackOtherChecked) && (
                          <Grid templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="start" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                            <Text fontSize="xs" fontWeight="bold" color="gray.700" pt={2}>Other Detail</Text>
                            <Box display={showFront ? "block" : "none"}>
                              {isFrontOtherChecked ? (
                                <FormControl isInvalid={errors.foilsFrontSideDetails}>
                                  <CustomInput
                                    value={getOtherFoilValue("foilsFrontSideDetails")}
                                    placeholder="Front Other"
                                    onChange={(e) => updateOtherFoilValue("foilsFrontSideDetails", e.target.value)}
                                    isReadOnly={isReadOnly}
                                  />
                                  {errors.foilsFrontSideDetails && (
                                    <FormErrorMessage>{errors.foilsFrontSideDetails}</FormErrorMessage>
                                  )}
                                </FormControl>
                              ) : (<Text fontSize="xs" color="#ccc" textAlign="center">—</Text>)}
                            </Box>
                            <Box display={showBack ? "block" : "none"}>
                              {isBackOtherChecked ? (
                                <FormControl isInvalid={errors.foilsBackSideDetails}>
                                  <CustomInput
                                    value={getOtherFoilValue("foilsBackSideDetails")}
                                    placeholder="Back Other"
                                    onChange={(e) => updateOtherFoilValue("foilsBackSideDetails", e.target.value)}
                                    isReadOnly={isReadOnly}
                                  />
                                  {errors.foilsBackSideDetails && (
                                    <FormErrorMessage>{errors.foilsBackSideDetails}</FormErrorMessage>
                                  )}
                                </FormControl>
                              ) : (<Text fontSize="xs" color="#ccc" textAlign="center">—</Text>)}
                            </Box>
                          </Grid>
                        )}
                      </Box>

                      {/* ===== Spot UV ===== */}
                      <Box mb={2}>
                        <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2} mt={2}>Spot UV</Text>
                        <Grid templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"} gap={2} alignItems="center" py={1} px={2} borderBottom="1px solid #E2E8F0" mb={1}>
                          <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700">Spot UV</Text>
                          <Box display={showFront ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              isChecked={salesOrderBooking.spotUvFrontSide === "yes"}
                              onChange={(e) => setSalesOrderBooking({
                                ...salesOrderBooking,
                                spotUvFrontSide: e.target.checked ? "yes" : "no",
                              })}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                          <Box display={showBack ? "flex" : "none"} justifyContent="center">
                            <Checkbox
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                              size="lg"
                              isChecked={salesOrderBooking.spotUvBackSide === "yes"}
                              onChange={(e) => setSalesOrderBooking({
                                ...salesOrderBooking,
                                spotUvBackSide: e.target.checked ? "yes" : "no",
                              })}
                              isDisabled={isReadOnly}
                            />
                          </Box>
                        </Grid>
                      </Box>
                    </>
                  )}

                </Box>
              );


              return (
                <>
                  {salesOrderBooking.processSide === "front" && renderSection("Front Process Selection", true, false)}
                  {salesOrderBooking.processSide === "back" && renderSection("Back Process Selection", false, true)}
                  {salesOrderBooking.processSide === "both" && renderSection("Both Side Process Selection", true, true)}
                  {/* ===== Other Processes — category-aware ===== */}
                  {selectedCategory && (
                    <Box mt={4} pt={4}>
                      <Text fontWeight="semibold" fontSize="sm" color="#275B9B" mb={3}>
                        Other Processes
                      </Text>
                      <SimpleGrid
                        columns={{
                          base: 1,
                          md:
                            selectedCategory?.name === "Box" ? 3 :
                              selectedCategory?.name === "Brochure" ? 4 :
                                selectedCategory?.name === "Catch Cover" ? 3 :
                                  showConditionalBinding ? 3 :
                                    2,
                        }}
                        spacing={4}
                        alignItems="start"
                      >
                        {/* Leaflet — Cutting + Folding only */}
                        {selectedCategory?.name === "Leaflet" && (
                          <>
                            <Box>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.cutting === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    cutting: e.target.checked ? "yes" : "no",
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Cutting
                                </Text>
                              </HStack>
                            </Box>
                            <Box>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.folding === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    folding: e.target.checked ? "yes" : "no",
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Folding
                                </Text>
                              </HStack>
                            </Box>
                          </>
                        )}

                        {/* The factory's own process types (Setup › Process Types, owner 2026-11-17), every category */}
                        <OtherProcesses
                          value={salesOrderBooking.otherOperations}
                          onChange={(otherOperations) => setSalesOrderBooking({ ...salesOrderBooking, otherOperations })}
                          isDisabled={isReadOnly}
                        />

                        {/* Box + conditional categories layout — Back to Back Pesting + Window Pesting (+ Binding for conditional categories) */}
                        {(selectedCategory?.name === "Box" || showConditionalBinding) && (
                          <Box>
                            <VStack align="stretch" spacing={1}>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.backToBackPesting === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    backToBackPesting: e.target.checked ? "yes" : "no",
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Back to Back Pesting
                                </Text>
                              </HStack>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.windowPesting === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    windowPesting: e.target.checked ? "yes" : "no",
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Window Pesting
                                </Text>
                              </HStack>

                              {/* Binding — Conditional (Wall Calendar / Table Calendar / Visual-Ad + specific paper types) */}
                              {showConditionalBinding && (
                                <Box pt={4}>
                                  <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Binding</Text>
                                  <VStack align="stretch" spacing={1}>
                                    {["Spiral Binding", "Wire-O Binding", "Hard Board Binding", "Tin Patti Binding"].map((opt) => {
                                      const currentBindingList = typeof salesOrderBooking.binding === "string" && salesOrderBooking.binding !== "no"
                                        ? salesOrderBooking.binding.split(",").map((s) => s.trim()).filter(Boolean)
                                        : (Array.isArray(salesOrderBooking.binding) ? salesOrderBooking.binding : []);
                                      const isChecked = currentBindingList.includes(opt);

                                      return (
                                        <HStack key={`binding-${opt}`} spacing={2} align="center" width="fit-content">
                                          <Checkbox
                                            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                            size="lg"
                                            isChecked={isChecked}
                                            onChange={(e) => {
                                              let newList = typeof salesOrderBooking.binding === "string" && salesOrderBooking.binding !== "no"
                                                ? salesOrderBooking.binding.split(",").map((s) => s.trim()).filter(Boolean)
                                                : (Array.isArray(salesOrderBooking.binding) ? salesOrderBooking.binding : []);

                                              if (e.target.checked) {
                                                if (!newList.includes(opt)) {
                                                  newList.push(opt);
                                                }
                                              } else {
                                                newList = newList.filter((item) => item !== opt);
                                              }

                                              setSalesOrderBooking({
                                                ...salesOrderBooking,
                                                binding: newList.length > 0 ? newList.join(", ") : "",
                                              });
                                            }}
                                            isDisabled={isReadOnly}
                                          />
                                          <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                            {opt}
                                          </Text>
                                        </HStack>
                                      );
                                    })}
                                  </VStack>
                                </Box>
                              )}
                            </VStack>
                          </Box>
                        )}

                        {(selectedCategory?.name === "Box" || showConditionalBinding) && (
                          <Box>
                            <VStack align="stretch" spacing={1}>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.dieCut === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    dieCut: e.target.checked ? "yes" : "no"
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Die Cut
                                </Text>
                              </HStack>
                              <Box pt={4}>
                                <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Emboss</Text>
                                <VStack align="stretch" spacing={1}>
                                  {["Brand Name", "Brail", "Picture"].map((type) => (
                                    <HStack key={`emboss-type-box-${type}`} spacing={2} align="center" width="fit-content">
                                      <Checkbox
                                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                        size="lg"
                                        isChecked={getEmbossTypes(salesOrderBooking.emboss).includes(type)}
                                        onChange={(e) => handleEmbossTypeToggle(type, e.target.checked)}
                                        isDisabled={isReadOnly}
                                      />
                                      <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                        {type}
                                      </Text>
                                    </HStack>
                                  ))}
                                </VStack>
                              </Box>
                            </VStack>
                          </Box>
                        )}

                        {selectedCategory?.name === "Box" && (
                          <Box>
                            <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Pesting</Text>
                            <VStack align="stretch" spacing={1}>
                              {["Side", "Bottom", "Side+Bottom", "Four Corner", "Pocket Type"].map(opt => (
                                <HStack key={`pesting-${opt}`} spacing={2} align="center" width="fit-content">
                                  <Checkbox
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                    size="lg"
                                    isChecked={salesOrderBooking.pesting === opt}
                                    onChange={(e) => setSalesOrderBooking({
                                      ...salesOrderBooking,
                                      pesting: e.target.checked ? opt : "",
                                    })}
                                    isDisabled={isReadOnly}
                                  />
                                  <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                    {opt}
                                  </Text>
                                </HStack>
                              ))}
                            </VStack>
                          </Box>
                        )}

                        {/* Non-Leaflet non-Box non-conditional: Die Cut + Emboss as separate cells */}
                        {selectedCategory?.name !== "Leaflet" && selectedCategory?.name !== "Box" && !showConditionalBinding && (
                          <>
                            <Box>
                              <HStack spacing={2} align="center" width="fit-content">
                                <Checkbox
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                  size="lg"
                                  isChecked={salesOrderBooking.dieCut === "yes"}
                                  onChange={(e) => setSalesOrderBooking({
                                    ...salesOrderBooking,
                                    dieCut: e.target.checked ? "yes" : "no"
                                  })}
                                  isDisabled={isReadOnly}
                                />
                                <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                  Die Cut
                                </Text>
                              </HStack>
                            </Box>
                            <Box>
                              <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Emboss</Text>
                              <VStack align="stretch" spacing={1}>
                                {["Brand Name", "Brail", "Picture"].map((type) => (
                                  <HStack key={`emboss-type-other-${type}`} spacing={2} align="center" width="fit-content">
                                    <Checkbox
                                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                      size="lg"
                                      isChecked={getEmbossTypes(salesOrderBooking.emboss).includes(type)}
                                      onChange={(e) => handleEmbossTypeToggle(type, e.target.checked)}
                                      isDisabled={isReadOnly}
                                    />
                                    <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                      {type}
                                    </Text>
                                  </HStack>
                                ))}
                              </VStack>
                            </Box>

                          </>
                        )}

                        {/* Pesting — non-Leaflet, non-Box, non-Label */}
                        {selectedCategory?.name !== "Leaflet" && selectedCategory?.name !== "Label" && selectedCategory?.name !== "Box" && (
                          <Box>
                            <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Pesting</Text>
                            <VStack align="stretch" spacing={1}>
                              {["Side", "Bottom", "Side+Bottom", "Four Corner", "Pocket Type"].map(opt => (
                                <HStack key={`pesting-${opt}`} spacing={2} align="center" width="fit-content">
                                  <Checkbox
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                    size="lg"
                                    isChecked={salesOrderBooking.pesting === opt}
                                    onChange={(e) => setSalesOrderBooking({
                                      ...salesOrderBooking,
                                      pesting: e.target.checked ? opt : "",
                                    })}
                                    isDisabled={isReadOnly}
                                  />
                                  <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                    {opt}
                                  </Text>
                                </HStack>
                              ))}
                            </VStack>
                          </Box>
                        )}

                        {/* Binding — Brochure only */}
                        {selectedCategory?.name === "Brochure" && (
                          <Box>
                            <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Binding</Text>
                            <VStack align="stretch" spacing={1}>
                              {["Back to Back", "Center Pin", "Side Pin", "Stiching"].map((opt) => (
                                <HStack key={`binding-${opt}`} spacing={2} align="center" width="fit-content">
                                  <Checkbox
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                                    size="lg"
                                    isChecked={salesOrderBooking.binding === opt}
                                    onChange={(e) => setSalesOrderBooking({
                                      ...salesOrderBooking,
                                      binding: e.target.checked ? opt : "",
                                    })}
                                    isDisabled={isReadOnly}
                                  />
                                  <Text data-process-label fontSize="sm" fontWeight="medium" color="gray.700" cursor="default" userSelect="none">
                                    {opt}
                                  </Text>
                                </HStack>
                              ))}
                            </VStack>
                          </Box>
                        )}


                      </SimpleGrid>
                    </Box>
                  )}



                </>
              );

            })()}
          </ModalBody>

          <ModalFooter>
            {isReadOnly ? (
              <Button colorScheme="blue" onClick={() => setIsProcessSelectionOpen(false)}>
                Close
              </Button>
            ) : (
              <Button
                colorScheme="blue"
                onClick={() => {
                  // Pantone validation: when Pantone color is checked on a side,
                  // that side must have at least one ink chemical picked.
                  const next = { ...errors };
                  let hasError = false;
                  if (salesOrderBooking.printingFrontSide?.colors?.pantone
                    && (!salesOrderBooking.printingFrontSide.pantoneInkCodes
                      || salesOrderBooking.printingFrontSide.pantoneInkCodes.length === 0)) {
                    next.frontPantoneInkCodes = "Ink Chemical is required.";
                    hasError = true;
                  } else {
                    delete next.frontPantoneInkCodes;
                  }
                  if (salesOrderBooking.printingBackSide?.colors?.pantone
                    && (!salesOrderBooking.printingBackSide.pantoneInkCodes
                      || salesOrderBooking.printingBackSide.pantoneInkCodes.length === 0)) {
                    next.backPantoneInkCodes = "Ink Chemical is required.";
                    hasError = true;
                  } else {
                    delete next.backPantoneInkCodes;
                  }
                  setErrors(next);
                  if (hasError) return;

                  const sobStatus = String(salesOrderBooking?.salesOrderBookingStatus || "").toLowerCase().trim();
                  const isSobComplete = ["complete", "completed", "done"].includes(sobStatus);

                  // Only log process change history if SOB status is complete and a reason was provided
                  if (isSobComplete && pendingProcessReasonInfo) {
                    const prevSnapshot = (previousProcessSnapshot && previousProcessSnapshot.length > 0)
                      ? previousProcessSnapshot
                      : extractProcessSummary(initialSalesOrderBooking);
                    const newProcessSnapshot = extractProcessSummary(salesOrderBooking);

                    const reasonText = pendingProcessReasonInfo?.reasonText || "Process Selection Updated";
                    const otherReasonText = pendingProcessReasonInfo?.otherReasonText || "";

                    const newLog = {
                      processName: "Process Selection Updated",
                      action: "Updated",
                      reason: reasonText,
                      otherReasonText: otherReasonText,
                      previousSelection: prevSnapshot,
                      newSelection: newProcessSnapshot,
                      updatedByName: user?.name || user?.userName || user?.username || "SuperAdmin",
                      updatedAt: new Date().toISOString()
                    };

                    setSalesOrderBooking(prev => ({
                      ...prev,
                      processSelectionLogs: [...(prev.processSelectionLogs || []), newLog]
                    }));
                  }

                  setPendingProcessReasonInfo(null);
                  setIsProcessSelectionOpen(false);
                }}
              >
                Save
              </Button>
            )}
          </ModalFooter>
        </ModalContent>
      </Modal>

      {isQtyModalOpen && (
        <UpdateQuantityModal
          isOpen={isQtyModalOpen}
          onClose={() => setIsQtyModalOpen(false)}
          sobData={salesOrderBooking}
          isReadOnly={isReadOnly}
          onSuccess={(freshData) => {
            if (freshData) {
              setSalesOrderBooking((prev) => ({
                ...prev,
                totalQuantity: Number(freshData.totalQuantity ?? prev.totalQuantity),
                batches: Array.isArray(freshData.batches) ? freshData.batches : prev.batches,
                noOfBatches: freshData.noOfBatches || (freshData.batches ? freshData.batches.length : prev.noOfBatches),
                isBatchRequired: freshData.isBatchRequired || prev.isBatchRequired,
                quantityLogs: Array.isArray(freshData.quantityLogs) ? freshData.quantityLogs : prev.quantityLogs,
                salesOrderBookingStatus: freshData.salesOrderBookingStatus || prev.salesOrderBookingStatus,
                updatedAt: freshData.updatedAt || prev.updatedAt,
              }));
            }
            fetchFreshSobData();
          }}
        />
      )}
      {/* ==================== Process Selection Reason Modal ==================== */}
      <Modal
        isOpen={isProcessReasonModalOpen}
        onClose={() => {
          setIsProcessReasonModalOpen(false);
        }}
        isCentered
        size="md"
        scrollBehavior="inside"
      >
        <ModalOverlay bg="blackAlpha.500" backdropFilter="blur(2px)" />
        <ModalContent borderRadius="xl" shadow="2xl" bg="white" maxH="85vh">
          <ModalHeader bg="#275B9B" color="white" borderTopRadius="xl" fontSize="md" fontWeight="bold">
            Process Selection – Reason Capture
          </ModalHeader>
          <ModalCloseButton color="white" />
          <ModalBody py={5} px={6} bg="white">
            <Text fontSize="xs" color="gray.600" mb={4}>
              Please select a reason for updating process selection on this Sales Order Booking:
            </Text>

            <FormControl isInvalid={!!processReasonError} mb={3}>
              <CustomFormLabel fontSize="xs" fontWeight="bold" color="gray.800">
                Select Reason <Text as="span" color="red.500">*</Text>
              </CustomFormLabel>
              <CustomMultiSelect
                placeholder="Select Reason"
                options={REASON_OPTIONS}
                value={Array.isArray(selectedProcessReason) ? selectedProcessReason : (selectedProcessReason ? [selectedProcessReason] : [])}
                otherValue={otherProcessReasonText}
                onOtherValueChange={(val) => {
                  setOtherProcessReasonText(val);
                  if (processReasonError) setProcessReasonError("");
                }}
                otherPlaceholder="Enter Other Reason"
                customDisplayLabel={(val) => val === "Other" ? otherProcessReasonText : undefined}
                onChange={(selected) => {
                  const nextIncludesOther = Array.isArray(selected) && selected.includes("Other");
                  setSelectedProcessReason(selected);
                  if (!nextIncludesOther) setOtherProcessReasonText("");
                  if (processReasonError) setProcessReasonError("");
                }}
                w="100%"
                usePortal={true}
                placement="bottom-start"
                menuListProps={{ maxH: "200px", overflowY: "auto" }}
              />

              {processReasonError && (
                <Text color="red.500" fontSize="11px" mt={2} fontWeight="bold">
                  ⚠️ {processReasonError}
                </Text>
              )}
            </FormControl>
          </ModalBody>
          <ModalFooter gap={2} pt={2} pb={4} bg="gray.50" borderBottomRadius="xl">
            <CustomButton
              designType={3}
              onClick={() => {
                setIsProcessReasonModalOpen(false);
              }}
              style={{ height: "2rem", fontSize: "0.875rem" }}
            >
              Cancel
            </CustomButton>
            <CustomButton
              onClick={handleConfirmProcessReason}
              style={{ height: "2rem", fontSize: "0.875rem" }}
            >
              Confirm Reason
            </CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>

    </>
  );
};
