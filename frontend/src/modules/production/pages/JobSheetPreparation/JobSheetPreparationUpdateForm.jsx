import _ from "../../../../utils/lodashLite";
import { coatingNeedsPlate } from "../../../../shared/processOptionRules";
import { processFormOf } from "../../../../shared/categoryRules";
import { fetchCachedDropdown } from "../../../../hooks/useDropdownData";
import { jobSheetService } from "../../../../api/services";
import apiClient from "../../../../api/client";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import { useEffect, useState, useMemo, useRef } from "react";
import { useFormDefaults } from "../../../../hooks/useFormDefaults";
import { artworkReadiness, isArtworkReady } from "../../utils/artworkReadiness";
import { Helmet } from "react-helmet";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import InkCalculatorPanel from "./InkCalculatorPanel";
import FinishCalculatorPanel from "./FinishCalculatorPanel";
import SheetChecks from "./SheetChecks";
import PaperPicker from "./PaperPicker";
import CoatingPlatesModal from "./CoatingPlatesModal";
import { fetchStoredFile } from "../../../../hooks/useStoredFile";
import {
  Box,
  Flex,
  Button,
  Center,
  FormControl,
  FormErrorMessage,
  HStack,
  IconButton,
  Image,
  Input,
  InputGroup,
  InputRightElement,
  Radio,
  RadioGroup,
  SimpleGrid,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  useDisclosure,
  VStack,
  Tooltip,
  Badge,
} from "@chakra-ui/react";
import { DeleteIcon } from "@chakra-ui/icons";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomMultiSelect from "../../../../shared/components/forms/CustomMultiSelect";
import noImage from "../../../../assets/noimage.png";
import ArtworkSelectionModal, { normalizeBatchNameForKey } from "../../../../Admin/components/ArtworkSelectionModal";
import ArtworkBatchDropdown from "../../../../Admin/components/ArtworkBatchDropdown";
import { useUser } from "../../../../Admin/context/UserContext";
import { normalizeId } from "../../../../utils/dataUtils";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../../shared/doc";
import PlanSidePanel from "./PlanSidePanel";

// Helper: Format pending/exceed quantity to match UI mock:
// - pending > 0  => "X pending" (red)
// - pending < 0  => "−X exceeded" (green) (note: typographic minus)
const formatPendingExceedQty = (orderQty, productionQty) => {
  const difference = Number(productionQty || 0) - Number(orderQty || 0);
  if (difference > 0) return { value: difference, display: `+${difference}`, color: "green.600" }; // Exceeded
  if (difference < 0) return { value: difference, display: `${difference}`, color: "orange.500" }; // Still pending
  return { value: 0, display: "0", color: "gray.600" }; // Exact
};

const normalizeCompleteStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "completed" ? "complete" : status;
};

const isCompleteStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "complete" || status === "completed";
};

const isMongoId = (val) => typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim());

/**
 * Job Sheet Quantity (printing sheets), as the server works it out (owner decision 2026-10-30): the most any position
 * needs, ceil(its production ÷ its UPS), a position being a row or each batch of a row in batches. Total production ÷
 * total UPS under-plans a sheet whose artworks need different counts (10,000 at 4 UPS with 6,000 at 1 UPS needs 6,000).
 */
const MAX_PDF_MB = 100;
const DUPLICATE_JOB_CARD_MESSAGE = "A Job Card with this number already exists.";
// The server's rule for a typed document number (DocumentService.typedNumber): a letter or digit first, then letters,
// digits and / _ . - only
const JOB_CARD_NO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;
const isPdf = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

const printingSheetsOf = (rows) =>
  (rows || [])
    .flatMap((row) => (Array.isArray(row?.artWorkBatches) && row.artWorkBatches.length > 0 ? row.artWorkBatches : [row]))
    .reduce((most, p) => {
      const ups = Number(p?.ups) || 0;
      const qty = Number(p?.productionQty) || 0;
      return ups > 0 && qty > 0 ? Math.max(most, Math.ceil(qty / ups)) : most;
    }, 0);

const getCleanPaperName = (p) => {
  if (!p) return null;
  if (typeof p === "object") {
    const name = p?.name || p?.paperTypeName || p?.label;
    return name && !isMongoId(name) ? String(name).trim() : null;
  }
  if (typeof p === "string") {
    const trimmed = p.trim();
    return trimmed && trimmed !== "-" && !isMongoId(trimmed) ? trimmed : null;
  }
  return null;
};

// The Order Qty cell's line, as the old team's form: "(Closed)" when its pending was closed, else what was pending
// before this sheet ("(0 Pending)" when the sheets before it planned it all); a new row falls back to its pending now
const pendingTextOf = (item, parentDetail = null) => {
  const oQty = Number(item?.orderQty ?? item?.orderQuantity ?? item?.totalQuantity ?? item?.qty ?? item?.originalQty ?? 0);
  if (item?.pendingQtyManuallyClosed || parentDetail?.pendingQtyManuallyClosed) return { oQty, text: "(Closed)" };
  const given = (v) => v !== undefined && v !== null && v !== "";
  const opening = given(item?.openingPendingQty) ? Number(item.openingPendingQty) : null;
  if (opening !== null) return { oQty, text: opening >= 0 && opening < oQty ? `(${opening.toLocaleString()} Pending)` : null };
  const pQty = Number(item?.pendingQty ?? item?.remainingPendingQty ?? 0);
  return { oQty, text: pQty > 0 && pQty < oQty ? `(${pQty.toLocaleString()} Pending)` : null };
};

export default function JobSheetPreparationUpdateForm({ id: propId, isReadOnly = false, onClose }) {
  const { permission } = useUser();
  const compactThStyle = {
    px: "2px", // Reduced padding to 2px
    py: "4px",
    fontSize: "0.75rem",
    border: "1px solid #4C585B",
    whiteSpace: "normal",
    textAlign: "left",
    lineHeight: "1.2",
  };

  const compactTdStyle = {
    px: "2px", // Reduced padding to 2px
    py: "2px",
    border: "1px solid #4C585B",
    whiteSpace: "normal",
    textAlign: "left",
  };

  const getCompactInputStyles = (isEditableField = false, hasError = false) => {
    const isEditable = isEditableField && !isReadOnly;
    return {
      h: "1.5rem",
      fontSize: "0.75rem",
      border: hasError
        ? "1px solid var(--chakra-colors-red-500)"
        : (isEditable ? "1px solid #CBD5E0" : "none"),
      borderWidth: (hasError || isEditable) ? "1px" : "0px",
      borderColor: hasError
        ? "red.500"
        : (isEditable ? "#CBD5E0" : "transparent"),
      bg: isEditable ? "white" : "transparent",
      px: "2px", // Reduced padding to 2px
      py: "0px",
      borderRadius: "md",
      boxSizing: "border-box", // Add border-box to include padding/border in width
      _focus: isEditable ? {
        border: hasError ? "1px solid var(--chakra-colors-red-500)" : "1px solid #3182ce",
        boxShadow: hasError ? "0 0 0 1px var(--chakra-colors-red-500)" : "0 0 0 1px #3182ce",
        bg: "white",
      } : {
        border: "none",
        boxShadow: "none",
        bg: "transparent",
      },
      _hover: isEditable ? {
        border: hasError ? "1px solid var(--chakra-colors-red-500)" : "1px solid #A0AEC0",
        bg: "white",
      } : {
        border: "none",
        bg: "transparent",
      },
      _readOnly: {
        bg: "transparent",
        border: "none",
        pointerEvents: "none",
        color: "black",
      },
      _disabled: {
        bg: "transparent",
        border: "none",
        pointerEvents: "none",
        color: "black",
      },
    };
  };

  const CompactReadOnlyField = ({ value, minW, maxW = minW || "220px", color, bg, border, whiteSpace = "normal", textAlign }) => {
    const parts = typeof value === "string" && value.includes(",")
      ? value.split(",").map(item => item.trim()).filter(Boolean)
      : Array.isArray(value)
        ? value.filter(Boolean)
        : [value];

    // Left align everything, only center "-" if we want, but user said left align all values!
    const computedTextAlign = textAlign || "left";
    return (
      <Box display="inline-block" minW={minW} maxW={maxW} px="4px" py="4px" bg={bg} border={border} whiteSpace={whiteSpace} overflowWrap={whiteSpace === "normal" ? "break-word" : "normal"} verticalAlign="top" borderRadius="md">
        <Text fontSize="0.75rem" color={color} whiteSpace={whiteSpace} wordBreak={whiteSpace === "normal" ? "break-word" : "normal"} lineHeight="1.2" textAlign={computedTextAlign}>
          {parts.map((part, idx) => (
            <span key={idx} style={{ display: "block" }}>
              {part}
            </span>
          ))}
        </Text>
      </Box>
    );
  };

  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
  } = useFormState({ propId, isReadOnly });
  const [jobSheetPreparation, setJobSheetPreparation] = useState({
    status: "1",
    category: "",
    categoryLabel: "",
    paperType: "",
    paperTypeLabel: "",
    paperTypes: [],
    paperTypesLabels: [],
    jobSheetQuantity: "",
    populatedArtWork: [], // Store populated artwork objects for deleted items
    isSaleOrder: "no", // Add sale order toggle
    poDate: "",
  });
  // How many pieces a row may plan above its pending (the setting production.max_over_order): the saved sheet's plant's,
  // else the factory's; null while it loads (the server checks it anyway)
  const formDefaults = useFormDefaults();
  const maxOverRaw = jobSheetPreparation?.maxOverOrder ?? formDefaults?.maxOverOrder;
  const maxOverOrder = maxOverRaw === null || maxOverRaw === undefined || !Number.isFinite(Number(maxOverRaw)) ? null : Number(maxOverRaw);
  // The most a row or batch may plan: the setting's pieces above its pending before this sheet (the server's figure on
  // a saved row; a row just picked: its pending, else its order quantity)
  const productionLimitOf = (p, orderQty) => {
    if (maxOverOrder === null) return null;
    const opening = p?.openingPendingQty;
    if (opening !== undefined && opening !== null && opening !== "" && Number.isFinite(Number(opening))) {
      const max = Number(opening) + maxOverOrder;
      return { max, message: `Max limit is ${max} (+${maxOverOrder} of Pending Qty).` };
    }
    const pendingQty = Number(p?.pendingQty ?? p?.remainingPendingQty ?? 0);
    const hasPending = !p?.pendingQtyManuallyClosed && pendingQty > 0 && pendingQty < orderQty;
    const max = (hasPending ? pendingQty : orderQty) + maxOverOrder;
    return { max, message: `Max limit is ${max} (+${maxOverOrder} of ${hasPending ? "Pending Qty" : "Order Qty"}).` };
  };
  const [approvalLoading, setApprovalLoading] = useState(null);
  const [fileImages, setFileImages] = useState({});
  const [presses, setPresses] = useState([]);
  const [inkBusy, setInkBusy] = useState({});
  const [inkErrors, setInkErrors] = useState({});
  const [initialJobSheetPreparation, setInitialJobSheetPreparation] = useState(null);
  const [initialArtWorkDetails, setInitialArtWorkDetails] = useState([]);
  const [categories, setCategories] = useState([]);
  const [paperTypes, setPaperTypes] = useState([]);
  const [artWorks, setArtWorks] = useState([]);
  const [artWorkDetails, setArtWorkDetails] = useState([]);
  const [allInks, setAllInks] = useState([]);
  const [allLaminations, setAllLaminations] = useState([]);
  const [allPestings, setAllPestings] = useState([]);
  const [allCoatings, setAllCoatings] = useState([]);
  const [jobPaperSizeDimensions, setJobPaperSizeDimensions] = useState({ length: "", width: "" });
  const [fetchedJobSheets, setFetchedJobSheets] = useState([]);
  const [selectedArtWorkBatches, setSelectedArtWorkBatches] = useState([]);
  const { isOpen: isArtModalOpen, onOpen: onArtModalOpen, onClose: onArtModalClose } = useDisclosure();
  // ERPNext's Sales Order › Create › Production Plan (production planning Phase 3): opened with ?fromOrder= (or
  // ?fromCustomerPo=), a new sheet takes the order's category, paper types and ArtWorks, and the picker opens on them;
  // an order not available for production is refused with its reason
  const fromOrderDone = useRef(false);
  useEffect(() => {
    if (id || isReadOnly || fromOrderDone.current) return;
    const q = new URLSearchParams(window.location.search);
    const orderId = q.get("fromOrder");
    const cpoId = q.get("fromCustomerPo");
    if (!orderId && !cpoId) return;
    fromOrderDone.current = true;
    (async () => {
      try {
        const res = await apiClient.get(orderId ? `/job-sheet-preparation/from-order/${orderId}` : `/job-sheet-preparation/from-customer-po/${cpoId}`);
        const draft = res?.data ?? {};
        setJobSheetPreparation((prev) => ({
          ...prev,
          ...(draft.categoryIds?.[0] ? { category: draft.categoryIds[0] } : {}),
          paperTypes: draft.paperTypeIds ?? prev.paperTypes,
          artWork: draft.artworkIds ?? prev.artWork,
        }));
        setTimeout(() => onArtModalOpen(), 300);
      } catch (e) {
        showError("Job Sheet not started", e?.message || "Something went wrong. Please try again.");
      }
    })();
  }, [id, isReadOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const batchNamesMatch = (a, b) =>
    normalizeBatchNameForKey(a) === normalizeBatchNameForKey(b);

  const artworkModalFetchParams = useMemo(() => {
    const catGroup = categories.find(c => (c.allIds || []).includes(normalizeId(jobSheetPreparation.category)));
    const categoryIds = catGroup?.allIds?.length
      ? catGroup.allIds
      : (jobSheetPreparation.category ? [normalizeId(jobSheetPreparation.category)].filter(Boolean) : []);

    const selectedPtIds =
      (Array.isArray(jobSheetPreparation.paperTypes) && jobSheetPreparation.paperTypes.length > 0)
        ? jobSheetPreparation.paperTypes.map(normalizeId).filter(Boolean)
        : (jobSheetPreparation.paperType ? [normalizeId(jobSheetPreparation.paperType)] : []);

    const ptGroups = selectedPtIds
      .map((ptId) => paperTypes.find((p) => (p.allIds || []).includes(ptId)))
      .filter(Boolean);

    const paperTypeIds = Array.from(new Set([
      ...selectedPtIds,
      ...ptGroups.flatMap((g) => g.allIds || []),
    ])).filter(Boolean);

    return { categoryIds, paperTypeIds };
  }, [categories, paperTypes, jobSheetPreparation.category, jobSheetPreparation.paperType, jobSheetPreparation.paperTypes]);


  const deriveSelectedBatchesFromDetails = (details) => {
    const result = [];
    (details || []).forEach((row) => {
      const artWorkId = normalizeId(row.artWorkId);
      if (!artWorkId) return;
      if (Array.isArray(row.artWorkBatches) && row.artWorkBatches.length > 0) {
        row.artWorkBatches.forEach((b) => {
          result.push({ artWorkId, batchName: b.batchName || "", batchId: b.batchId || b._id || "" });
        });
      } else {
        result.push({ artWorkId, batchName: "", batchId: "" });
      }
    });
    return result;
  };

  const isBatchSelectedForArtwork = (artWorkId, batchName, batchId) => {
    const matches = selectedArtWorkBatches.filter(
      (s) => normalizeId(s.artWorkId) === normalizeId(artWorkId)
    );
    if (matches.length === 0) return true;
    return matches.some((s) => {
      const sId = s.batchId || s._id || "";
      const targetId = batchId || "";

      const sBatchNameNorm = normalizeBatchNameForKey(s.batchName);
      const batchNameNorm = normalizeBatchNameForKey(batchName);
      if (sBatchNameNorm !== batchNameNorm) return false;

      const DEFAULT_BATCH_KEY = "__default__";
      if (batchNameNorm === DEFAULT_BATCH_KEY) {
        if (!sId || !targetId) return true;
        return String(sId) === String(targetId);
      }

      // For named batches: if names match, consider it a match even if ids don't (ids may be synthetic/fake)
      return true;
    });
  };

  const artworkFieldDisabled =
    !(Array.isArray(jobSheetPreparation?.paperTypes) && jobSheetPreparation.paperTypes.length > 0) &&
    !jobSheetPreparation?.paperType;

  const applyArtworkSelection = (selection) => {
    const artworkIds = Array.isArray(selection)
      ? selection
      : (selection?.artworkIds || []);
    const batches = Array.isArray(selection)
      ? artworkIds.map((artWorkId) => ({ artWorkId, batchName: "" }))
      : (selection?.selectedBatches || []);
    const incomingArtworks = selection?.selectedArtWorks || [];
    // Owner 2026-12-02: no gang jobs: a Job Sheet is for one product (one ArtWork; its batches may be several)
    if (new Set(artworkIds.map((a) => String(normalizeId(a)))).size > 1) {
      showError("One product a Job Sheet", "A Job Sheet is for one product: pick one ArtWork, and make another Job Sheet for the next product.");
      return;
    }

    if (artworkIds.length > 0) {
      setErrors((prev) => {
        const newErrors = { ...prev };
        delete newErrors.artWork;
        return newErrors;
      });
    }

    if (Array.isArray(incomingArtworks) && incomingArtworks.length > 0) {
      setArtWorks((prev) => {
        const byId = new Map((prev || []).map((a) => [normalizeId(a._id), a]));
        incomingArtworks.forEach((a) => {
          byId.set(normalizeId(a._id), a);
        });
        return Array.from(byId.values());
      });
    }

    setSelectedArtWorkBatches(batches);
    setJobSheetPreparation((prev) => {
      const updated = {
        ...prev,
        artWork: artworkIds,
        populatedArtWork: incomingArtworks.length > 0 ? incomingArtworks : prev.populatedArtWork,
      };
      if (!updated.poDate && artworkIds.length > 0) {
        const allKnown = [
          ...incomingArtworks,
          ...(artWorks || []),
          ...(jobSheetPreparation?.populatedArtWork || []),
        ];
        const firstArt = allKnown.find(
          (a) => normalizeId(a._id) === normalizeId(artworkIds[0])
        );
        updated.poDate =
          firstArt?.poDate ||
          firstArt?.salesOrderBookingId?.poDate ||
          firstArt?.salesOrderBookingId?.orderReceivedId?.poDate ||
          "";
      }
      return updated;
    });
  };

  const { showSuccess, showError } = useCustomToast();

  const photoUrl = import.meta.env.VITE_PHOTO_URL;
  const frontImageInputRef = useRef(null);
  const backImageInputRef = useRef(null);
  const duplicateJobCardTimeoutRef = useRef(null);
  // No duplicate check left running after the form is closed
  useEffect(() => () => { if (duplicateJobCardTimeoutRef.current) clearTimeout(duplicateJobCardTimeoutRef.current); }, []);
  const artWorkFetchSeqRef = useRef(0);

  const normalizeNvzList = (value) => {
    if (Array.isArray(value)) {
      return value.map((v) => String(v || "").trim()).filter(Boolean);
    }
    if (typeof value === "string") {
      return value.split(",").map((v) => v.trim()).filter(Boolean);
    }
    return [];
  };

  const resolveNvzList = (value, otherValue) => {
    const customOther = String(otherValue || "").trim();
    const values = normalizeNvzList(value);

    return values
      .map((option) => {
        const normalized = String(option || "").trim().toLowerCase();
        if (normalized === "other") return customOther ? `Other (${customOther})` : option;
        return option;
      })
      .filter(Boolean);
  };

  const isRelevantNvzOption = (option) => {
    const normalized = String(option || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    if (!normalized || normalized === "-" || normalized === "not selected" || normalized === "no") {
      return false;
    }
    return normalized !== "other";
  };

  const getRelevantNvzList = (value, otherValue) =>
    resolveNvzList(value, otherValue).filter(isRelevantNvzOption);

  // True only when imagePath is a real, non-empty file reference.
  const hasValidImage = (imagePath) => {
    if (imagePath == null) return false;
    const s = String(imagePath).trim().toLowerCase();
    if (!s) return false;
    if (s === "null" || s === "undefined" || s === "-") return false;
    return true;
  };

  // An upload is served to its signed-in reader only, so an <img> can't load it by its path: it is fetched here
  useEffect(() => {
    const paths = [jobSheetPreparation?.frontImage, jobSheetPreparation?.backImage].filter((p) => typeof p === "string" && p.startsWith("files/") && !fileImages[p]);
    paths.forEach(async (path) => {
      try {
        const url = await fetchStoredFile(path);
        if (url) setFileImages((prev) => ({ ...prev, [path]: url }));
      } catch { /* the placeholder stays */ }
    });
  }, [jobSheetPreparation?.frontImage, jobSheetPreparation?.backImage, fileImages]);

  // The Pantones its rows name, as a Job Card reads them: a plate with a designer's own name is matched to them
  const jobPantones = useMemo(() => [...new Set((artWorkDetails || []).flatMap((row) => [
    ...(row?.printingFrontSide?.pantoneInkCodes || []), ...(row?.printingBackSide?.pantoneInkCodes || []), ...(row?.frontPantoneInkCode || []), ...(row?.backPantoneInkCode || []),
  ]).map((p) => String(normalizeId(p) || "")).filter(Boolean))], [artWorkDetails]);

  /**
   * The job's PDF on Front or Back: its plates give the ink, its picture becomes that side's image. A saved sheet keeps
   * them at once, so a refresh does not lose them; a new sheet keeps them when it is created.
   */
  const readJobPdf = async (side, file) => {
    const imageField = side === "front" ? "frontImage" : "backImage";
    const inkField = side === "front" ? "frontInkReading" : "backInkReading";
    setInkErrors((prev) => ({ ...prev, [side]: null }));
    if (!isPdf(file)) {
      setInkErrors((prev) => ({ ...prev, [side]: "Only a PDF can be uploaded" }));
      return;
    }
    if (file.size > MAX_PDF_MB * 1024 * 1024) {
      setInkErrors((prev) => ({ ...prev, [side]: `The PDF must be under ${MAX_PDF_MB} MB` }));
      return;
    }
    setInkBusy((prev) => ({ ...prev, [side]: true }));
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiClient.upload("/job-sheet-preparation/ink-read", form);
      const reading = res?.data ?? null;
      const fields = { [inkField]: reading, ...(reading?.preview ? { [imageField]: reading.preview } : {}) };
      if (id && reading) {
        await apiClient.put(`/job-sheet-preparation/${id}`, { ...fields, [inkField]: reading._id });
        setInitialJobSheetPreparation((prev) => (prev ? { ...prev, ...fields } : prev));
      }
      setJobSheetPreparation((prev) => ({ ...prev, ...fields }));
      if (reading?.preview) setErrors((prev) => { const { [imageField]: _done, ...rest } = prev; return rest; });
    } catch (err) {
      setInkErrors((prev) => ({ ...prev, [side]: err?.message || "The PDF could not be read" }));
    } finally {
      setInkBusy((prev) => ({ ...prev, [side]: false }));
    }
  };

  const getImageSrc = (imagePath) => {
    if (!hasValidImage(imagePath)) return noImage;
    const rawPath = String(imagePath).trim();
    if (fileImages[rawPath]) return fileImages[rawPath];

    if (
      rawPath.startsWith("http://") ||
      rawPath.startsWith("https://") ||
      rawPath.startsWith("data:") ||
      rawPath.startsWith("blob:")
    ) {
      return rawPath;
    }

    const base = String(photoUrl || "").replace(/\/+$/, "");
    const normalizedPath = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
    return base ? `${base}/${normalizedPath}` : normalizedPath;
  };

  const hasSavedValue = (value) => {
    if (value === null || value === undefined) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "string") return value.trim() !== "";
    if (typeof value === "object") return Object.keys(value).length > 0;
    return true;
  };

  const preferSavedValue = (savedValue, fallbackValue) =>
    hasSavedValue(savedValue) ? savedValue : fallbackValue;

  const asArray = (value) => (Array.isArray(value) ? value : []);

  const hasData = (value) => {
    if (value === null || value === undefined) return false;

    // Check for object with name like "No" or "Not Selected"
    if (typeof value === "object" && !Array.isArray(value)) {
      const name = value.name || value.materialName || value.PANTONENAME || "";
      if (name) return hasData(name);
      return Object.keys(value).length > 0;
    }

    const strVal = String(value).toLowerCase().trim();
    if (strVal === "" || strVal === "-" || strVal === "no" || strVal === "notselected" || strVal === "not selected") return false;
    if (Array.isArray(value)) return value.length > 0 && value.some(item => hasData(item));
    return strVal.length > 0;
  };

  const hasAnyBackProcess = useMemo(() => {
    const checkBackProcess = (item) => {
      if (!item) return false;
      const c = item.printingBackSide?.colors;
      if (c && (c.c || c.m || c.y || c.k || c.pantone)) return true;
      return false;
    };

    if (checkBackProcess(jobSheetPreparation)) return true;
    for (const aw of artWorkDetails) {
      if (checkBackProcess(aw)) return true;
    }
    return false;
  }, [jobSheetPreparation, artWorkDetails]);

  // The machines that print: the job's press is chosen here
  useEffect(() => {
    apiClient.get("/machine?status=1&limit=200&withOutside=1").then((res) => {
      const rows = res?.data?.data ?? res?.data ?? [];
      setPresses(rows.filter((m) => (m.operationKinds || []).includes("printing")).map((m) => m.machineName).filter(Boolean));
    }).catch(() => setPresses([]));
  }, []);

  useEffect(() => {
    const getAllCategory = async () => {

      try {
        const response = await apiClient.get("/category?limit=500");
        if (response.status) {
          const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
          const uniqueCategories = [];
          const seenNames = new Set();

          (Array.isArray(respData) ? respData : []).forEach((cat) => {
            const nameRaw = String(cat?.name || "").replace(/\s+/g, " ").trim();
            const nameKey = nameRaw.toLowerCase();
            if (!nameKey) return;

            const catId = normalizeId(cat?._id);
            const canonicalName =
              nameRaw.length > 0
                ? nameRaw.charAt(0).toUpperCase() + nameRaw.slice(1)
                : nameRaw;

            if (!seenNames.has(nameKey)) {
              seenNames.add(nameKey);
              uniqueCategories.push({
                ...cat,
                name: canonicalName,
                allIds: catId ? [catId] : [],
              });
              return;
            }

            const existing = uniqueCategories.find(
              (c) => String(c?.name || "").toLowerCase() === nameKey
            );
            if (existing && catId && !existing.allIds.includes(catId)) {
              existing.allIds.push(catId);
            }
          });

          const sortedCategories = uniqueCategories.sort((a, b) =>
            (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase())
          );
          setCategories(sortedCategories);
        }
      } catch (error) {
        console.error("Error fetching categories:", error);
      }
    };

    const getAllPaperType = async () => {
      try {
        const response = await apiClient.get("/paper-type?limit=1000");
        if (response.status) {
          const respData = response?.data?.data?.data || response?.data?.data || response?.data || [];
          // The Paper Type master's rows as they are, one option each (a misspelt or doubled row is fixed in the master)
          const papers = (Array.isArray(respData) ? respData : [])
            .filter((paper) => String(paper?.name || "").trim())
            .map((paper) => ({ ...paper, name: String(paper.name).trim(), allIds: normalizeId(paper?._id) ? [normalizeId(paper._id)] : [] }));

          const sortedPapers = papers.sort((a, b) =>
            (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase())
          );
          setPaperTypes(sortedPapers);
        }
      } catch (error) {
        console.error("Error fetching paper types:", error);
      }
    };

    getAllCategory();
    getAllPaperType();

    // Load inks and coatings independently on mount so saved artWorkDetails can resolve names
    const loadInksAndCoatings = async () => {
      try {
        const [inkResponse, laminationResponse, pestingResponse, coatingResponse] = await Promise.all([
          // Every ink (over 3,000) from the dropdown list cached for every form, not downloaded again on each open (C2)
          fetchCachedDropdown("/ink-and-chemical", { status: "all" }).then((rows) => ({ status: true, data: rows })),
          apiClient.get("/lamination?status=all&limit=1000"),
          apiClient.get("/pesting?status=all&limit=1000"),
          apiClient.get("/coating?status=all&limit=1000"),
        ]);
        if (inkResponse.status) {
          const allInksData = inkResponse?.data?.data?.data || inkResponse?.data?.data || inkResponse?.data || [];
          setAllInks(Array.isArray(allInksData) ? allInksData : []);
        }
        if (laminationResponse.status) {
          const laminationData = laminationResponse?.data?.data?.data || laminationResponse?.data?.data || laminationResponse?.data || [];
          setAllLaminations(Array.isArray(laminationData) ? laminationData : []);
        }
        if (pestingResponse.status) {
          const pestingData = pestingResponse?.data?.data?.data || pestingResponse?.data?.data || pestingResponse?.data || [];
          setAllPestings(Array.isArray(pestingData) ? pestingData : []);
        }
        if (coatingResponse.status) {
          const allCoatingsData = coatingResponse?.data?.data?.data || coatingResponse?.data?.data || coatingResponse?.data || [];
          setAllCoatings(Array.isArray(allCoatingsData) ? allCoatingsData : []);
        }
      } catch (error) {
        console.error("Error fetching inks/coatings on mount:", error);
      }
    };
    loadInksAndCoatings();
  }, []);

  useEffect(() => {
    const mySeq = ++artWorkFetchSeqRef.current;
    const isStale = () => mySeq !== artWorkFetchSeqRef.current;

    const selectedArtworkIds = (jobSheetPreparation?.artWork || []).map(normalizeId).filter(Boolean);
    const populated = jobSheetPreparation?.populatedArtWork || [];

    if (selectedArtworkIds.length === 0) {
      if (!isStale()) {
        setFetchedJobSheets([]);
        setArtWorks(populated);
      }
      return;
    }

    const populatedIds = new Set(populated.map(p => normalizeId(p._id)).filter(Boolean));
    const knownIds = new Set([
      ...populatedIds,
      ...(artWorks || []).filter(a => a?.salesOrderBookingId).map(a => normalizeId(a._id))
    ].filter(Boolean));
    const idsToFetch = selectedArtworkIds.filter(id => !knownIds.has(id));

    if (idsToFetch.length === 0) {
      if (!isStale()) {
        const byId = new Map();
        [...(artWorks || []), ...populated].forEach(a => {
          const k = normalizeId(a._id);
          if (k && !byId.has(k)) byId.set(k, a);
        });
        setArtWorks(selectedArtworkIds.map(id => byId.get(id)).filter(Boolean));
      }
      return;
    }

    const loadSelected = async () => {
      try {
        const artWorkPopulate = encodeURIComponent(JSON.stringify([
          { path: 'product', status: 'all' },
          { path: 'paperType', status: 'all' },
          { path: 'client', status: 'all' },
          { path: 'category', status: 'all' },
          {
            path: 'salesOrderBookingId',
            status: 'all',
            populate: [
              { path: 'client', status: 'all' },
              { path: 'product', status: 'all' },
              { path: 'paperType', status: 'all' },
              { path: 'frontCoating', status: 'all' },
              { path: 'backCoating', status: 'all' },
              { path: 'printingFrontSide.pantoneInkCodes', status: 'all' },
              { path: 'printingBackSide.pantoneInkCodes', status: 'all' }
            ]
          }
        ]));

        const filter = { _id: { $in: idsToFetch } };
        const url = `/art-work?limit=${idsToFetch.length}&status=all&populate=${artWorkPopulate}&filter=${encodeURIComponent(JSON.stringify(filter))}`;
        const res = await apiClient.get(url);
        if (isStale()) return;
        const fetched = res?.data?.data?.data || res?.data?.data || res?.data || [];
        const isMongoId = (val) => typeof val === 'string' && /^[a-f\d]{24}$/i.test(val.trim());
        const extractId = (val) => {
          if (!val) return null;
          if (typeof val === 'object') return String(val._id || val.id || '');
          return String(val);
        };
        const replacePantoneIds = (ids) =>
          (ids || []).map((id) => {
            if (!id) return null;
            if (typeof id === 'object' && id !== null) {
              const name = id.materialName || id.PANTONENAME || id.name;
              if (name) return id;
            }
            const targetId = extractId(id);
            if (targetId) {
              const cleanTarget = String(targetId).replace(/\s+/g, "").toLowerCase();
              const found = allInks.find((ink) => {
                const inkId = extractId(ink._id || ink.id || ink);
                const inkName = String(ink?.materialName || ink?.PANTONENAME || ink?.name || "").replace(/\s+/g, "").toLowerCase();
                return (inkId && inkId === targetId) || (cleanTarget && inkName === cleanTarget);
              });
              if (found) return found;
            }
            const idStr = String(id).trim();
            if (idStr !== "" && !isMongoId(idStr)) {
              return { _id: idStr, materialName: idStr };
            }
            return id;
          }).filter(Boolean);
        const replaceCoatingIds = (ids) =>
          (ids || []).map((id) => {
            if (typeof id === 'object' && id !== null) {
              const name = id.name || id.materialName;
              if (name) return id;
            }
            const targetId = extractId(id);
            if (targetId) {
              const found = allCoatings.find((coating) =>
                extractId(coating._id || coating.id || coating) === targetId ||
                String(coating._id || coating.id || '').toLowerCase() === targetId.toLowerCase()
              );
              if (found) return found;
              return id;
            }
            if (typeof id === 'string' && id.trim() !== '' && !isMongoId(id)) {
              return { _id: id, name: id };
            }
            return id;
          }).filter(Boolean);

        const resolved = fetched.map((artWork) => {
          const salesOrder = artWork?.salesOrderBookingId || {};
          return {
            ...artWork,
            salesOrderBookingId: {
              ...salesOrder,
              printingFrontSide: {
                ...(salesOrder.printingFrontSide || {}),
                pantoneInkCodes: replacePantoneIds(salesOrder.printingFrontSide?.pantoneInkCodes || []),
              },
              printingBackSide: {
                ...(salesOrder.printingBackSide || {}),
                pantoneInkCodes: replacePantoneIds(salesOrder.printingBackSide?.pantoneInkCodes || []),
              },
              frontCoating: replaceCoatingIds(salesOrder.frontCoating || []),
              backCoating: replaceCoatingIds(salesOrder.backCoating || []),
            },
          };
        });

        const byId = new Map();
        [...(artWorks || []), ...populated, ...resolved].forEach(a => {
          const k = normalizeId(a._id);
          if (k) {
            const existing = byId.get(k);
            if (existing) {
              byId.set(k, {
                ...a,
                calculatedPendingQty: a.calculatedPendingQty ?? existing.calculatedPendingQty,
                batches: (a.batches || []).map(b => {
                  const eb = (existing.batches || []).find(x => batchNamesMatch(x.batchName, b.batchName));
                  return {
                    ...b,
                    calculatedPendingQty: b.calculatedPendingQty ?? eb?.calculatedPendingQty,
                    pendingQty: b.pendingQty ?? eb?.pendingQty,
                  };
                }),
              });
            } else {
              byId.set(k, a);
            }
          }
        });
        const merged = selectedArtworkIds.map(id => byId.get(id)).filter(Boolean);
        setArtWorks(merged);
      } catch (error) {
        console.error("Error fetching selected artworks:", error);
      }
    };

    loadSelected();
  }, [
    JSON.stringify(jobSheetPreparation?.artWork || []),
    JSON.stringify(jobSheetPreparation?.populatedArtWork || []),
    allInks?.length,
    allCoatings?.length
  ]);

  // Centralized data fetching using useFormData hook


  // Centralized data fetching using useFormData hook
  useFormData({
    id,
    fetchFn: (docId) => {
      const fullPopulate = encodeURIComponent(JSON.stringify([
        {
          path: 'artWork',
          status: 'all',
          populate: [
            {
              path: 'salesOrderBookingId',
              status: 'all',
              populate: [
                { path: 'client', status: 'all' },
                { path: 'product', status: 'all' },
                { path: 'paperType', status: 'all' },
                { path: 'frontCoating', status: 'all' },
                { path: 'backCoating', status: 'all' },
                { path: 'printingFrontSide.pantoneInkCodes', status: 'all' },
                { path: 'printingBackSide.pantoneInkCodes', status: 'all' },
                { path: 'orderReceivedId', status: 'all' }
              ]
            },
            { path: 'product', status: 'all' },
            { path: 'client', status: 'all' },
            { path: 'paperType', status: 'all' },
            { path: 'category', status: 'all' }
          ]
        },
        { path: 'artWorkDetails.frontPantoneInkCode', status: 'all' },
        { path: 'artWorkDetails.backPantoneInkCode', status: 'all' },
        { path: 'artWorkDetails.frontCoating', status: 'all' },
        { path: 'artWorkDetails.backCoating', status: 'all' }
      ]));

      return apiClient.get(`/job-sheet-preparation/${docId}?join=category,paperType,paperTypes,artWork,createdBy&populate=${fullPopulate}&status=all`);
    },
    setFormData: (data) => {
      // Pre-calculate jobSheetQuantity to avoid triggering isDirty on load
      const calculatedQty = printingSheetsOf(data.artWorkDetails);

      const artworkIdsFromArtWork = (data.artWork || []).map(normalizeId).filter(Boolean);
      const artworkIdsFromDetails = (data.artWorkDetails || [])
        .map((row) => normalizeId(row?.artWorkId))
        .filter(Boolean);
      const artworkIds = Array.from(new Set([...artworkIdsFromArtWork, ...artworkIdsFromDetails]));

      const fetchedData = {
        ...data,
        category: normalizeId(data.category),
        categoryLabel: data.category?.name || "",
        jobSheetStatus: normalizeCompleteStatus(data.jobSheetStatus) || "pending",
        paperType: normalizeId(data.paperType),
        paperTypeLabel: data.paperType?.name || "",
        paperTypes: (() => {
          if (Array.isArray(data.paperTypes) && data.paperTypes.length > 0) {
            return data.paperTypes.map(normalizeId).filter(Boolean);
          }
          return data.paperType ? [normalizeId(data.paperType)].filter(Boolean) : [];
        })(),
        paperTypesLabels: (() => {
          if (Array.isArray(data.paperTypes) && data.paperTypes.length > 0) {
            return data.paperTypes
              .map((pt) => (pt && typeof pt === "object" ? pt.name : "") || "")
              .filter(Boolean);
          }
          return data.paperType?.name ? [data.paperType.name] : [];
        })(),
        artWork: artworkIds,
        populatedArtWork: (data.artWork || []).filter(a => typeof a === "object" && a._id),
        // Use the saved database value if it exists; only fall back to
        // the derived value when nothing has been persisted yet.
        jobSheetQuantity: data.jobSheetQuantity
          ? String(data.jobSheetQuantity)
          : calculatedQty > 0
            ? String(calculatedQty)
            : "",
        poDate: data.poDate || (data.artWork && data.artWork[0]?.poDate) || (data.artWork && data.artWork[0]?.salesOrderBookingId?.poDate) || (data.artWork && data.artWork[0]?.salesOrderBookingId?.orderReceivedId?.poDate) || data.date || "",
      };

      lastArtworkIdsRef.current = artworkIds;

      setJobSheetPreparation(_.cloneDeep(fetchedData));
      setInitialJobSheetPreparation(_.cloneDeep(fetchedData));

      // ✅ Set artwork details from saved data while merging live statuses
      if (Array.isArray(data.artWorkDetails)) {
        const normalizedDetails = data.artWorkDetails.map((row, index) => {
          const rowArtWorkId = normalizeId(row.artWorkId);
          const liveAW = (data.artWork || []).find(a =>
            (rowArtWorkId && normalizeId(a._id) === rowArtWorkId) ||
            (a.salesOrderBookingId?.artWorkNumber === row.artWorkNo && String(a.product?._id || a.product) === String(row.productId)) ||
            (a.artWorkNumber === row.artWorkNo && String(a.product?._id || a.product) === String(row.productId)) ||
            (a.artWorkNo === row.artWorkNo && String(a.product?._id || a.product) === String(row.productId))
          ) || (data.artWork && data.artWork[index]);

          // Robust quantity extractor for rehydration
          const getPersistedTotal = (r, l) => {
            const rQty = Number(r?.orderQuantity || r?.totalQuantity || r?.orderQty || 0);
            if (rQty > 0) return rQty;

            const lQty = Number(l?.totalQuantity || l?.orderQuantity || 0);
            if (lQty > 0) return lQty;

            if (Array.isArray(l?.batches) && l.batches.length > 0) {
              const bSum = l.batches.reduce((sum, b) => sum + (Number(b.qty || b.orderQuantity || b.orderQty) || 0), 0);
              if (bSum > 0) return bSum;
            }

            return Number(l?.salesOrderBookingId?.totalQuantity) || 0;
          };

          const totalForThisRow = getPersistedTotal(row, liveAW);
          const savedNvz = getRelevantNvzList(row?.nvz, row?.otherNvz);
          const liveNvz = getRelevantNvzList(liveAW?.nvz, liveAW?.otherNvz);
          const hasLiveNvzData = Boolean(liveAW && (Array.isArray(liveAW.nvz) || liveAW.otherNvz !== undefined));
          const normalizedNvz = hasLiveNvzData ? liveNvz : (savedNvz.length > 0 ? savedNvz : liveNvz);
          const normalizedOtherNvz = String(hasLiveNvzData ? (liveAW?.otherNvz || "") : (row?.otherNvz || liveAW?.otherNvz || "")).trim();
          const resolvedArtWorkId =
            normalizeId(row.artWorkId) ||
            normalizeId(liveAW?._id) ||
            artworkIds[index] ||
            "";

          const liveSob = (liveAW?.salesOrderBookingId && typeof liveAW.salesOrderBookingId === 'object') ? liveAW.salesOrderBookingId : {};
          const liveSobNo = liveAW?.sobNo || liveSob?.sobNo;
          const livePoNo = liveAW?.poNo || liveSob?.poNo || liveSob?.orderReceivedId?.poNo;
          const liveArtWorkNo = liveAW?.artWorkNumber || liveSob?.artWorkNumber;

          const livePaper =
            getCleanPaperName(liveSob?.paperType) ||
            getCleanPaperName(liveSob?.orderReceivedId?.paperType) ||
            getCleanPaperName(liveAW?.paperType) ||
            (fetchedData.paperTypesLabels && fetchedData.paperTypesLabels[index]) ||
            fetchedData.paperTypeLabel ||
            (fetchedData.paperTypesLabels && fetchedData.paperTypesLabels[0]) ||
            getCleanPaperName(row.paper) ||
            "-";

          return {
            ...row,
            artWorkId: resolvedArtWorkId,
            artWorkNo: (liveArtWorkNo && liveArtWorkNo !== "-") ? liveArtWorkNo : (row.artWorkNumber || row.artWorkNo || "-"),
            sobNo: liveSobNo || row.sobNo || "-",
            poNo: livePoNo || row.poNo || "-",
            paper: livePaper,
            nvz: normalizedNvz,
            otherNvz: normalizedOtherNvz,
            orderQuantity: totalForThisRow,
            artWorkStatus: liveAW?.artWorkStatus || row.artWorkStatus,
            markAsFinalRevision: liveAW?.correctionInformation?.markAsFinalRevision ?? liveAW?.markAsFinalRevision ?? row.markAsFinalRevision,
            printingFrontSide: liveSob.printingFrontSide || liveAW?.printingFrontSide || row.printingFrontSide,
            frontPantoneInkCode: (liveSob.printingFrontSide?.pantoneInkCodes && liveSob.printingFrontSide.pantoneInkCodes.length > 0)
              ? liveSob.printingFrontSide.pantoneInkCodes
              : (liveAW?.printingFrontSide?.pantoneInkCodes || row.frontPantoneInkCode),
            printingBackSide: liveSob.printingBackSide || liveAW?.printingBackSide || row.printingBackSide,
            backPantoneInkCode: (liveSob.printingBackSide?.pantoneInkCodes && liveSob.printingBackSide.pantoneInkCodes.length > 0)
              ? liveSob.printingBackSide.pantoneInkCodes
              : (liveAW?.printingBackSide?.pantoneInkCodes || row.backPantoneInkCode),
            frontCoating: (liveSob.frontCoating && liveSob.frontCoating.length > 0) ? liveSob.frontCoating : (liveAW?.frontCoating || row.frontCoating),
            backCoating: (liveSob.backCoating && liveSob.backCoating.length > 0) ? liveSob.backCoating : (liveAW?.backCoating || row.backCoating),
            frontLamination: (liveSob.frontLamination && liveSob.frontLamination.length > 0) ? liveSob.frontLamination : (liveAW?.frontLamination || row.frontLamination),
            backLamination: (liveSob.backLamination && liveSob.backLamination.length > 0) ? liveSob.backLamination : (liveAW?.backLamination || row.backLamination),
            frontUv: liveSob.spotUvFrontSide ?? liveAW?.spotUvFrontSide ?? row.frontUv,
            backUv: liveSob.spotUvBackSide ?? liveAW?.spotUvBackSide ?? row.backUv,
            frontFoils: liveSob.foilsFrontSide ?? liveAW?.foilsFrontSide ?? row.frontFoils,
            frontFoilsDetails: liveSob.foilsFrontSideDetails ?? liveAW?.foilsFrontSideDetails ?? row.frontFoilsDetails,
            backFoils: liveSob.foilsBackSide ?? liveAW?.foilsBackSide ?? row.backFoils,
            backFoilsDetails: liveSob.foilsBackSideDetails ?? liveAW?.foilsBackSideDetails ?? row.backFoilsDetails,
            emboss: liveSob.emboss ?? liveAW?.emboss ?? row.emboss,
            dieCut: liveSob.dieCut ?? liveAW?.dieCut ?? row.dieCut,
            pesting: (liveSob.pasting || liveSob.pesting) ?? (liveAW?.pasting || liveAW.pesting) ?? row.pesting,
            backToBackPesting: liveSob.backToBackPesting ?? liveAW?.backToBackPesting ?? row.backToBackPesting,
            windowPesting: liveSob.windowPesting ?? liveAW?.windowPesting ?? row.windowPesting,
            binding: liveSob.binding ?? liveAW?.binding ?? row.binding,
            ups: (row.ups !== undefined && row.ups !== null && row.ups !== "" && Number(row.ups) !== 0) ? Number(row.ups) : "",
            productionQty: (row.productionQty !== undefined && row.productionQty !== null && row.productionQty !== "" && Number(row.productionQty) !== 0) ? Number(row.productionQty) : "",
            pendingQty: (row.openingPendingQty !== undefined && row.openingPendingQty !== null && row.openingPendingQty !== "")
              ? Number(row.openingPendingQty)
              : (row.pendingQty !== undefined && row.pendingQty !== null && row.pendingQty !== ""
                ? (Number(row.pendingQty) === 0 && !row.pendingQtyManuallyClosed
                  ? Number(row.orderQuantity || row.totalQuantity || row.orderQty || 0)
                  : ((Number(row.pendingQty) + Number(row.productionQty || 0)) <= Number(row.orderQuantity || row.totalQuantity || row.orderQty || 0)
                    ? (Number(row.pendingQty) + Number(row.productionQty || 0))
                    : Number(row.pendingQty)))
                : Number(row.orderQuantity || row.totalQuantity || row.orderQty || 0)),
            artWorkBatches: (() => {
              const liveBatches = liveAW?.batches || [];
              const usedLiveIndices = new Set();
              return (row.artWorkBatches || []).map((b, bIdx) => {
                let bId = b.batchId || b._id || "";
                if (!bId) {
                  let bestMatchIdx = liveBatches.findIndex((live, i) =>
                    !usedLiveIndices.has(i) &&
                    batchNamesMatch(live.batchName, b.batchName) &&
                    Number(live.qty || live.orderQty || live.orderQuantity || 0) === Number(b.orderQty || b.qty || 0)
                  );
                  if (bestMatchIdx === -1) {
                    bestMatchIdx = liveBatches.findIndex((live, i) =>
                      !usedLiveIndices.has(i) &&
                      batchNamesMatch(live.batchName, b.batchName)
                    );
                  }
                  if (bestMatchIdx !== -1) {
                    usedLiveIndices.add(bestMatchIdx);
                    const live = liveBatches[bestMatchIdx];
                    bId = live._id || live.batchId || "";
                  }
                  if (!bId) {
                    bId = String(bIdx);
                  }
                }
                return {
                  ...b,
                  batchId: bId,
                  orderQty: Number(b.orderQty || b.qty || b.orderQuantity || 0) || (totalForThisRow / (row.artWorkBatches.length || 1)),
                  ups: (b.ups !== undefined && b.ups !== null && b.ups !== "" && Number(b.ups) !== 0) ? Number(b.ups) : "",
                  productionQty: (b.productionQty !== undefined && b.productionQty !== null && b.productionQty !== "" && Number(b.productionQty) !== 0) ? Number(b.productionQty) : "",
                  pendingQty: (b.openingPendingQty !== undefined && b.openingPendingQty !== null && b.openingPendingQty !== "")
                    ? Number(b.openingPendingQty)
                    : (b.pendingQty !== undefined && b.pendingQty !== null && b.pendingQty !== ""
                      ? (Number(b.pendingQty) === 0 && !b.pendingQtyManuallyClosed
                        ? (Number(b.orderQty || b.qty || b.orderQuantity || 0) || (totalForThisRow / (row.artWorkBatches.length || 1)))
                        : ((Number(b.pendingQty) + Number(b.productionQty || 0)) <= (Number(b.orderQty || b.qty || b.orderQuantity || 0) || totalForThisRow)
                          ? (Number(b.pendingQty) + Number(b.productionQty || 0))
                          : Number(b.pendingQty)))
                      : (Number(b.orderQty || b.qty || b.orderQuantity || 0) || (totalForThisRow / (row.artWorkBatches.length || 1)))),
                };
              });
            })()
          };
        });

        setArtWorkDetails(_.cloneDeep(normalizedDetails));
        setInitialArtWorkDetails(_.cloneDeep(normalizedDetails));
        setSelectedArtWorkBatches(deriveSelectedBatchesFromDetails(normalizedDetails));
      }

      if (data.jobPaperSize) {
        const parts = data.jobPaperSize.toLowerCase().split("x");
        setJobPaperSizeDimensions({
          length: parts[0] || "",
          width: parts[1] || "",
        });
      }
    },
    enabled: !!id,
  });

  // Tracking selected artwork IDs to avoid redundant re-mappings
  const lastArtworkIdsRef = useRef([]);
  const hasFirstMappingRunRef = useRef(false);

  // PERFORMANCE FIX: Pre-calculate production totals from fetched job sheets to avoid O(N*M) loops in effect
  const productionMap = useMemo(() => {
    const prodMap = new Map(); // Key: "arNo::sobNo::batchName", Value: { produced: number, isClosed: boolean }

    (fetchedJobSheets || []).forEach(js => {
      if (normalizeId(js._id) === normalizeId(id)) return;

      (js.artWorkDetails || []).forEach(d => {
        const ar = String(d.artWorkNo || d.artWorkNumber || "").trim().toLowerCase();
        const sob = String(d.sobNo || "").trim().toLowerCase();
        const artId = normalizeId(d.artWorkId);

        const addProd = (bName, qty, closed, bId) => {
          const normB = String(bName || "").trim().toLowerCase();
          const keys = [];
          if (artId && bId) keys.push(`${artId}::batchId::${bId}`);
          if (artId) keys.push(`${artId}::${normB}`);
          if (ar && sob) keys.push(`${ar}::${sob}::${normB}`);

          keys.forEach(k => {
            const current = prodMap.get(k) || { produced: 0, isClosed: false };
            current.produced += qty;
            if (closed) current.isClosed = true;
            prodMap.set(k, current);
          });
        };

        const aw = artWorks?.find(a => normalizeId(a._id) === artId);
        const liveBatches = aw?.batches || [];

        if (Array.isArray(d.artWorkBatches) && d.artWorkBatches.length > 0) {
          const usedLiveIndices = new Set();
          d.artWorkBatches.forEach((b) => {
            const pQty = Math.max(Number(b.completedProductionQty) || 0, Number(b.productionQty) || 0);
            let bId = b.batchId || b._id || "";

            if (!bId && liveBatches.length > 0) {
              let bestMatchIdx = liveBatches.findIndex((live, i) =>
                !usedLiveIndices.has(i) &&
                batchNamesMatch(live.batchName, b.batchName) &&
                Number(live.qty || live.orderQty || live.orderQuantity || 0) === Number(b.orderQty || b.qty || 0)
              );
              if (bestMatchIdx === -1) {
                bestMatchIdx = liveBatches.findIndex((live, i) =>
                  !usedLiveIndices.has(i) &&
                  batchNamesMatch(live.batchName, b.batchName)
                );
              }
              if (bestMatchIdx !== -1) {
                usedLiveIndices.add(bestMatchIdx);
                bId = liveBatches[bestMatchIdx]._id || liveBatches[bestMatchIdx].batchId || "";
              }
            }

            addProd(b.batchName, pQty, !!b.pendingQtyManuallyClosed, bId);
          });
        } else {
          const pQty = Math.max(Number(d.completedProductionQty) || 0, Number(d.productionQty) || 0);
          addProd("", pQty, !!d.pendingQtyManuallyClosed, "");
        }
      });
    });
    return prodMap;
  }, [fetchedJobSheets, id, artWorks]);

  useEffect(() => {
    const currentArtworkIds = (jobSheetPreparation?.artWork || []).map(normalizeId);
    const artworksLoaded = (artWorks?.length > 0 || jobSheetPreparation?.populatedArtWork?.length > 0);

    if (artworksLoaded) {
      hasFirstMappingRunRef.current = true;
      lastArtworkIdsRef.current = currentArtworkIds;

      if (currentArtworkIds.length === 0) {
        setArtWorkDetails((prev) => (prev && prev.length === 0) ? prev : []);
        setSelectedArtWorkBatches((prev) => (prev && prev.length === 0) ? prev : []);
        return;
      }

      const allAvailableArtWorks = [
        ...(artWorks || []),
        ...(jobSheetPreparation?.populatedArtWork || []).filter(pa => !artWorks?.find(a => normalizeId(a._id) === normalizeId(pa._id)))
      ];

      setArtWorkDetails((prevDetails) => {
        const emptyDetailIdentity = ":::";
        const getDetailIdentity = (detail) => {
          const artWorkId = normalizeId(detail?.artWorkId);
          const artWorkNo = String(detail?.artWorkNo || detail?.artWorkNumber || "").trim().toLowerCase();
          const sobNo = String(detail?.sobNo || "").trim().toLowerCase();
          const productId = normalizeId(detail?.productId);
          const productName = String(detail?.productName || "").trim().toLowerCase();
          return [artWorkId, artWorkNo, sobNo, productId || productName].join("::");
        };

        const newDetails = currentArtworkIds.map((awId, index) => {
          const targetId = normalizeId(awId);
          const batchesForTarget = (selectedArtWorkBatches || []).filter(
            (s) => normalizeId(s.artWorkId) === targetId
          );
          const selectedBatchObj = batchesForTarget[0];
          const batchSobNo = selectedBatchObj?.sobNo || selectedBatchObj?.sob?.sobNo || selectedBatchObj?.aw?.sobNo;
          const batchPoNo = selectedBatchObj?.poNo || selectedBatchObj?.sob?.poNo || selectedBatchObj?.aw?.poNo;

          let aw = allAvailableArtWorks.find((a) => normalizeId(a?._id) === targetId);

          if (!aw && targetId && (initialArtWorkDetails || []).length > 0) {
            const existingSnap = (initialArtWorkDetails || []).find(d => normalizeId(d.artWorkId || d._id) === targetId);
            if (existingSnap?.artWorkNo && existingSnap?.sobNo) {
              aw = allAvailableArtWorks.find(a =>
                String(a.artWorkNumber || a.salesOrderBookingId?.artWorkNumber || a.artWorkNo).trim() === String(existingSnap.artWorkNo).trim() &&
                String(a.salesOrderBookingId?.sobNo || a.sobNo).trim() === String(existingSnap.sobNo).trim()
              );
            }
          }

          const awProdId = aw ? normalizeId(aw.product) : null;
          const awNo = aw ? (aw.artWorkNumber || aw.salesOrderBookingId?.artWorkNumber || aw.artWorkNo) : null;

          const salesOrder = (aw?.salesOrderBookingId && typeof aw.salesOrderBookingId === "object") ? aw.salesOrderBookingId : {};
          const targetSobNo = String(salesOrder?.sobNo || aw?.sobNo || batchSobNo || "").trim().toLowerCase();
          const targetBatchName = String(selectedBatchObj?.batchName || selectedBatchObj?.batchNumber || "").trim().toLowerCase();

          // Strict matching for existing saved details:
          // Must match targetId if both present, or awNo + sobNo for legacy data.
          // NEVER match another artwork!
          const isDetailMatch = (d) => {
            if (!d) return false;
            const dAwId = normalizeId(d?.artWorkId || d?._id);
            if (targetId && dAwId) {
              return targetId === dAwId;
            }
            const dAwNo = String(d?.artWorkNo || d?.artWorkNumber || "").trim().toLowerCase();
            const dSob = String(d?.sobNo || "").trim().toLowerCase();
            if (awNo && dAwNo && dAwNo !== "-" && String(awNo).trim().toLowerCase() === dAwNo) {
              if (targetSobNo && dSob && dSob !== "-") {
                return targetSobNo === dSob;
              }
              return true;
            }
            return false;
          };

          const existing = (initialArtWorkDetails || []).find(isDetailMatch) ||
            (prevDetails || []).find(isDetailMatch) ||
            null;

          if (!aw && !existing) return null;

          const awProduct = (aw?.product && typeof aw.product === "object") ? aw.product : {};
          const sobProduct = (salesOrder?.product && typeof salesOrder.product === "object") ? salesOrder.product : {};

          const resolvedProductName = existing?.productName || awProduct?.productName || sobProduct?.productName || aw?.productName || salesOrder?.productName || "-";
          const resolvedClientName = existing?.clientName || (salesOrder?.client?.clientName) || (aw?.client?.clientName) || (salesOrder?.clientName) || (aw?.clientName) || "-";
          const liveMasterPaper =
            getCleanPaperName(salesOrder?.paperType) ||
            getCleanPaperName(salesOrder?.orderReceivedId?.paperType) ||
            getCleanPaperName(aw?.paperType) ||
            (jobSheetPreparation?.paperTypesLabels && jobSheetPreparation.paperTypesLabels[index]) ||
            jobSheetPreparation?.paperTypeLabel ||
            (jobSheetPreparation?.paperTypesLabels && jobSheetPreparation.paperTypesLabels[0]) ||
            null;
          const resolvedPaper = liveMasterPaper || existing?.paper || (aw?.paper) || (salesOrder?.paper) || "-";
          const resolvedGsm = (existing?.gsm !== undefined && existing?.gsm !== null && String(existing.gsm).trim() !== "" && String(existing.gsm).trim() !== "-")
            ? existing.gsm
            : (aw?.gsm !== undefined && aw?.gsm !== null && String(aw.gsm).trim() !== "" && String(aw.gsm).trim() !== "-")
              ? aw.gsm
              : (salesOrder?.gsm !== undefined && salesOrder?.gsm !== null && String(salesOrder.gsm).trim() !== "" && String(salesOrder.gsm).trim() !== "-")
                ? salesOrder.gsm
                : ((awProduct?.gsm !== undefined && awProduct?.gsm !== null && String(awProduct.gsm).trim() !== "")
                  ? awProduct.gsm
                  : ((sobProduct?.gsm !== undefined && sobProduct?.gsm !== null && String(sobProduct.gsm).trim() !== "")
                    ? sobProduct.gsm
                    : "-"));
          const resolvedPoNo = salesOrder?.poNo || salesOrder?.orderReceivedId?.poNo || aw?.poNo || batchPoNo || existing?.poNo || "-";
          const resolvedBoxStyle = salesOrder?.boxStyle || aw?.boxStyle || existing?.boxStyle || "";
          const savedNvz = getRelevantNvzList(existing?.nvz, existing?.otherNvz);
          const liveNvz = getRelevantNvzList(aw?.nvz, aw?.otherNvz);
          const hasLiveNvzData = Boolean(aw && (Array.isArray(aw.nvz) || aw.otherNvz !== undefined));
          const resolvedNvz = hasLiveNvzData ? liveNvz : (savedNvz.length > 0 ? savedNvz : liveNvz);
          const resolvedOtherNvz = String(hasLiveNvzData ? (aw?.otherNvz || "") : (existing?.otherNvz || aw?.otherNvz || "")).trim();

          const getRootTotal = (art, sales) => {
            if (Number(art?.totalQuantity) > 0) return Number(art.totalQuantity);
            if (Number(art?.orderQuantity) > 0) return Number(art.orderQuantity);
            if (Array.isArray(art?.batches) && art.batches.length > 0) {
              const sum = art.batches.reduce((s, b) => s + (Number(b.qty || b.orderQuantity || b.orderQty) || 0), 0);
              if (sum > 0) return sum;
            }
            if (Number(sales?.totalQuantity) > 0) return Number(sales.totalQuantity);
            if (Number(sales?.orderReceivedId?.totalQuantity) > 0) return Number(sales.orderReceivedId.totalQuantity);
            return Number(existing?.orderQuantity) || 0;
          };

          const calculatedTotal = getRootTotal(aw || existing, salesOrder || aw?.salesOrderBookingId);

          const getProdData = (ar, sob, bName, bId) => {
            const normB = String(bName || "").trim().toLowerCase();
            const batchIdKey = (targetId && bId) ? `${targetId}::batchId::${bId}` : null;
            if (batchIdKey && productionMap.has(batchIdKey)) {
              return { ...productionMap.get(batchIdKey), isExact: true };
            }

            if (normB === "") {
              const emptyBatchCount = (aw?.batches || []).filter(b => String(b.batchName || "").trim() === "").length;
              if (emptyBatchCount > 1) {
                return { produced: 0, isClosed: false, isExact: false };
              }
            }

            const idK = targetId ? `${targetId}::${normB}` : null;
            const nameK = (ar && sob) ? `${String(ar).trim().toLowerCase()}::${String(sob).trim().toLowerCase()}::${normB}` : null;
            const data = (idK && productionMap.has(idK)) ? productionMap.get(idK) : ((nameK && productionMap.has(nameK)) ? productionMap.get(nameK) : { produced: 0, isClosed: false });
            return { ...data, isExact: false };
          };

          const arNum = aw?.artWorkNumber || aw?.salesOrderBookingId?.artWorkNumber || existing?.artWorkNo || existing?.artWorkNumber;
          const sobNum = salesOrder?.sobNo || aw?.sobNo || existing?.sobNo;
          const awPending =
            (aw?.calculatedPendingQty !== undefined && aw?.calculatedPendingQty !== null)
              ? Number(aw.calculatedPendingQty)
              : (aw?.pendingQty !== undefined && aw?.pendingQty !== null)
                ? Number(aw.pendingQty)
                : null;
          const alreadyProducedTotal = getProdData(arNum, sobNum, "").produced;
          const dynamicInitialQty = (awPending !== null && awPending >= 0)
            ? awPending
            : Math.max(0, calculatedTotal - alreadyProducedTotal);

          const liveBatches = aw?.batches || [];

          const usedLiveIndicesExisting = new Set();
          const alignedExistingBatches = (existing?.artWorkBatches || []).map((b) => {
            if (!b.batchId && !b._id) {
              let bestMatchIdx = liveBatches.findIndex((live, i) =>
                !usedLiveIndicesExisting.has(i) &&
                batchNamesMatch(live.batchName, b.batchName) &&
                Number(live.qty || live.orderQty || live.orderQuantity || 0) === Number(b.orderQty || b.qty || 0)
              );
              if (bestMatchIdx === -1) {
                bestMatchIdx = liveBatches.findIndex((live, i) =>
                  !usedLiveIndicesExisting.has(i) &&
                  batchNamesMatch(live.batchName, b.batchName)
                );
              }
              if (bestMatchIdx !== -1) {
                usedLiveIndicesExisting.add(bestMatchIdx);
                const live = liveBatches[bestMatchIdx];
                return { ...b, batchId: live._id || live.batchId };
              }
            }
            return b;
          });

          const sourceBatchesMap = new Map();
          alignedExistingBatches.forEach((b, idx) => {
            const bId = b.batchId || b._id || String(idx);
            const key = `${normalizeBatchNameForKey(b?.batchName)}::${bId}`;
            sourceBatchesMap.set(key, { ...b, batchId: bId });
          });
          liveBatches.forEach((b, idx) => {
            const bId = b.batchId || b._id || String(idx);
            const key = `${normalizeBatchNameForKey(b?.batchName)}::${bId}`;
            if (!sourceBatchesMap.has(key)) {
              sourceBatchesMap.set(key, { ...b, batchId: bId });
            }
          });

          // Ensure selected batches from modal for this artwork are present in sourceBatchesMap if not already added
          if (sourceBatchesMap.size === 0 && batchesForTarget.length > 0) {
            batchesForTarget.forEach((b, idx) => {
              const bId = b.batchId || b._id || String(idx);
              const key = `${normalizeBatchNameForKey(b?.batchName)}::${bId}`;
              if (!sourceBatchesMap.has(key)) {
                sourceBatchesMap.set(key, {
                  ...b,
                  batchId: bId,
                  batchName: b.batchName || "",
                  orderQty: b.orderQty || b.qty || b.orderQuantity || calculatedTotal,
                  qty: b.qty || b.orderQty || calculatedTotal,
                });
              }
            });
          }

          if (sourceBatchesMap.size === 0) {
            sourceBatchesMap.set("__default__::0", {
              batchId: "",
              batchName: "",
              orderQty: calculatedTotal,
              qty: calculatedTotal,
            });
          }

          const sourceBatches = Array.from(sourceBatchesMap.values());
          const totalAllBatchQty = sourceBatches.reduce((sum, b) => sum + Number(b.qty || b.orderQty || b.orderQuantity || 0), 0);
          const displayOrderQty = totalAllBatchQty > 0 ? totalAllBatchQty : calculatedTotal;

          const filteredBatches = sourceBatches.filter((b) =>
            isBatchSelectedForArtwork(targetId, b?.batchName, b.batchId || b._id)
          );

          const expectedCount = batchesForTarget.length;
          let finalFilteredBatches = filteredBatches;
          if (expectedCount > 0 && expectedCount < filteredBatches.length) {
            finalFilteredBatches = filteredBatches.slice(0, expectedCount);
          }

          const batchesToMap = finalFilteredBatches.length > 0 ? finalFilteredBatches : sourceBatches;

          const producedTracker = new Map();

          const artWorkBatches = batchesToMap.map((b) => {
            const bId = b.batchId || b._id || "";
            const savedBatch =
              alignedExistingBatches.find((oldBatch) => {
                const oldId = oldBatch.batchId || oldBatch._id || "";
                return batchNamesMatch(oldBatch?.batchName, b?.batchName) && (!oldId || !bId || String(oldId) === String(bId));
              }) ||
              alignedExistingBatches.find((oldBatch) => batchNamesMatch(oldBatch?.batchName, b?.batchName)) ||
              b;

            const liveBatch =
              liveBatches.find((lb) => {
                const lbId = lb.batchId || lb._id || "";
                return batchNamesMatch(lb.batchName, b?.batchName) && (!lbId || !bId || String(lbId) === String(bId));
              }) ||
              liveBatches.find((lb) => batchNamesMatch(lb.batchName, b?.batchName)) ||
              b;

            const masterQty = Number(liveBatch.qty || liveBatch.orderQty || liveBatch.orderQuantity || 0);

            const savedPending = (savedBatch?.pendingQty !== undefined && savedBatch?.pendingQty !== null)
              ? Number(savedBatch.pendingQty)
              : (savedBatch?.orderQty !== undefined && savedBatch?.orderQty !== null)
                ? Number(savedBatch.orderQty)
                : null;

            const originalQty = (savedPending !== null && savedPending > 0)
              ? savedPending
              : (masterQty > 0 ? masterQty : (Number(savedBatch.qty || savedBatch.orderQty || savedBatch.orderQuantity || 0) || displayOrderQty / (sourceBatches.length || 1)));

            const normB = String(savedBatch.batchName || "").trim().toLowerCase();
            const rawResult = getProdData(arNum, sobNum, savedBatch.batchName, bId);

            let bResult;
            if (rawResult.isExact) {
              bResult = { produced: rawResult.produced, closed: rawResult.isClosed };
            } else {
              bResult = producedTracker.get(normB);
              if (!bResult) {
                bResult = { produced: rawResult.produced, closed: rawResult.isClosed };
                producedTracker.set(normB, bResult);
              }
            }

            const allocatedProduced = Math.min(originalQty, bResult.produced);
            bResult.produced -= allocatedProduced;

            const bRemaining = Math.max(0, originalQty - allocatedProduced);

            const selBatch = selectedArtWorkBatches?.find((s) =>
              normalizeId(s.artWorkId) === targetId &&
              batchNamesMatch(s.batchName, b?.batchName)
            );

            const livePending =
              (liveBatch.calculatedPendingQty !== undefined && liveBatch.calculatedPendingQty !== null)
                ? Number(liveBatch.calculatedPendingQty)
                : (liveBatch.pendingQty !== undefined && liveBatch.pendingQty !== null)
                  ? Number(liveBatch.pendingQty)
                  : (selBatch?.calculatedPendingQty !== undefined && selBatch?.calculatedPendingQty !== null)
                    ? Number(selBatch.calculatedPendingQty)
                    : (selBatch?.pendingQty !== undefined && selBatch?.pendingQty !== null)
                      ? Number(selBatch.pendingQty)
                      : null;

            const effectivePending = (livePending !== null && livePending >= 0)
              ? livePending
              : (bRemaining > 0 ? bRemaining : masterQty);

            const batchTotalOrderQty = masterQty > 0
              ? masterQty
              : (Number(savedBatch?.qty || savedBatch?.orderQty || savedBatch?.orderQuantity || 0) || (sourceBatches.length > 0 ? calculatedTotal / sourceBatches.length : calculatedTotal));

            const finalBatchOrderQty = (Number(savedBatch?.orderQty) > 0 && existing)
              ? Number(savedBatch.orderQty)
              : batchTotalOrderQty;

            const isBatchClosed = Boolean(savedBatch?.pendingQtyManuallyClosed || bResult.closed);
            const savedBatchPending = (savedBatch?.openingPendingQty !== undefined && savedBatch?.openingPendingQty !== null)
              ? Number(savedBatch.openingPendingQty)
              : (savedBatch?.pendingQty !== undefined && savedBatch?.pendingQty !== null)
                ? Number(savedBatch.pendingQty)
                : null;
            const finalBatchPendingQty = isBatchClosed
              ? 0
              : ((savedBatchPending !== null && savedBatchPending > 0)
                ? savedBatchPending
                : effectivePending);

            const finalBatchName = (savedBatch?.batchName && savedBatch.batchName !== "N/A" && savedBatch.batchName !== "-") ? savedBatch.batchName : "";
            const finalUps = preferSavedValue(savedBatch?.ups, existing?.ups || aw?.ups || "");

            return {
              ...b,
              batchId: bId,
              batchName: finalBatchName,
              // Total original order quantity
              orderQty: finalBatchOrderQty,
              totalQuantity: finalBatchOrderQty,
              productionQty: preferSavedValue(savedBatch?.productionQty, existing?.productionQty || ""),
              pendingQty: finalBatchPendingQty,
              remainingPendingQty: effectivePending,
              pendingQtyManuallyClosed: Boolean(savedBatch?.pendingQtyManuallyClosed || bResult.closed),
              ups: finalUps === "-" ? "" : finalUps,
            };
          });

          const selectedBatchOrderQtySum = artWorkBatches.reduce((sum, b) => sum + Number(b.orderQty || 0), 0);
          const finalRowOrderQty = (Number(existing?.orderQuantity) > 0 || Number(existing?.orderQty) > 0)
            ? Number(existing.orderQuantity || existing.orderQty)
            : (selectedBatchOrderQtySum > 0 ? selectedBatchOrderQtySum : calculatedTotal);

          const selectedBatchPendingSum = artWorkBatches.reduce((sum, b) => sum + Number(b.pendingQty || 0), 0);
          const isRowClosed = Boolean(existing?.pendingQtyManuallyClosed);
          const savedRowPending = (existing?.openingPendingQty !== undefined && existing?.openingPendingQty !== null)
            ? Number(existing.openingPendingQty)
            : (existing?.pendingQty !== undefined && existing?.pendingQty !== null)
              ? Number(existing.pendingQty)
              : null;
          const fallbackRowPending = artWorkBatches.length > 0 ? selectedBatchPendingSum : dynamicInitialQty;
          const finalRowPendingQty = isRowClosed
            ? 0
            : ((savedRowPending !== null && savedRowPending > 0)
              ? savedRowPending
              : fallbackRowPending);



          return {
            ...existing,
            _id: existing?._id,
            artWorkId: targetId,
            productId: existing?.productId || awProdId || normalizeId(sobProduct?._id),
            sobNo: aw?.sobNo || salesOrder?.sobNo || batchSobNo || existing?.sobNo || "-",
            artWorkNo: aw?.artWorkNumber || aw?.salesOrderBookingId?.artWorkNumber || existing?.artWorkNumber || existing?.artWorkNo || aw?.artWorkNo || "-",
            artWork: aw?.artWork || salesOrder?.artWork || existing?.artWork || existing?.jobType || "new",
            jobType: aw?.artWork || salesOrder?.artWork || existing?.artWork || existing?.jobType || "new",
            productName: resolvedProductName,
            clientName: resolvedClientName,
            poNo: resolvedPoNo,
            paper: resolvedPaper,
            boxStyle: resolvedBoxStyle,
            nvz: resolvedNvz,
            otherNvz: resolvedOtherNvz,
            gsm: resolvedGsm,
            ups: existing?.ups ?? (aw?.ups || ""),
            productionQty: existing?.productionQty ?? "",
            orderQty: finalRowOrderQty,
            orderQuantity: finalRowOrderQty,
            totalQuantity: finalRowOrderQty,
            pendingQty: finalRowPendingQty,
            remainingPendingQty: artWorkBatches.length > 0 ? selectedBatchPendingSum : dynamicInitialQty,
            pendingQtyManuallyClosed: Boolean(existing?.pendingQtyManuallyClosed),
            artWorkBatches,
            printingFrontSide: preferSavedValue(existing?.printingFrontSide, salesOrder?.printingFrontSide),
            frontPantoneInkCode: preferSavedValue(asArray(existing?.frontPantoneInkCode), asArray(salesOrder.printingFrontSide?.pantoneInkCodes)).filter(Boolean),
            printingBackSide: preferSavedValue(existing?.printingBackSide, salesOrder?.printingBackSide),
            backPantoneInkCode: preferSavedValue(asArray(existing?.backPantoneInkCode), asArray(salesOrder.printingBackSide?.pantoneInkCodes)).filter(Boolean),
            frontCoating: preferSavedValue(asArray(existing?.frontCoating), asArray(salesOrder.frontCoating || salesOrder.printingFrontSide?.coatingIds || salesOrder.printingFrontSide?.coating)).filter(Boolean),
            backCoating: preferSavedValue(asArray(existing?.backCoating), asArray(salesOrder.backCoating || salesOrder.printingBackSide?.coatingIds || salesOrder.printingBackSide?.coating)).filter(Boolean),
            frontUv: preferSavedValue(existing?.frontUv, salesOrder?.spotUvFrontSide || salesOrder?.frontUv),
            backUv: preferSavedValue(existing?.backUv, salesOrder?.spotUvBackSide || salesOrder?.backUv),
            frontFoils: preferSavedValue(existing?.frontFoils, salesOrder?.foilsFrontSide || salesOrder?.frontFoils),
            frontFoilsDetails: preferSavedValue(existing?.frontFoilsDetails, salesOrder?.foilsFrontSideDetails || salesOrder?.frontFoilsDetails),
            frontLamination: preferSavedValue(existing?.frontLamination, salesOrder?.frontLamination),
            backFoils: preferSavedValue(existing?.backFoils, salesOrder?.foilsBackSide || salesOrder?.backFoils),
            backFoilsDetails: preferSavedValue(existing?.backFoilsDetails, salesOrder?.foilsBackSideDetails || salesOrder?.backFoilsDetails),
            backLamination: preferSavedValue(existing?.backLamination, salesOrder?.backLamination),
            emboss: preferSavedValue(existing?.emboss, salesOrder?.emboss),
            dieCut: preferSavedValue(existing?.dieCut, salesOrder?.dieCut),
            pesting: preferSavedValue(existing?.pesting, salesOrder?.pesting || salesOrder?.pasting),
            backToBackPesting: preferSavedValue(existing?.backToBackPesting, salesOrder?.backToBackPesting || salesOrder?.backToBackPasting),
            windowPesting: preferSavedValue(existing?.windowPesting, salesOrder?.windowPesting || salesOrder?.windowPasting),
            cutting: preferSavedValue(existing?.cutting, salesOrder?.cutting),
            folding: preferSavedValue(existing?.folding, salesOrder?.folding),
            binding: preferSavedValue(existing?.binding, salesOrder?.binding),
            artWorkStatus: aw?.artWorkStatus || existing?.artWorkStatus,
            markAsFinalRevision: aw?.correctionInformation?.markAsFinalRevision ?? aw?.markAsFinalRevision ?? (existing?.markAsFinalRevision || false),
            sendForApprovalStatus: (aw?.sendForApproval?.status) || (existing?.sendForApprovalStatus) || "no",
            correctionRequire: (aw?.correctionInformation?.correctionRequire) || (existing?.correctionRequire) || "no",
          };
        }).filter(Boolean);

        const finalDetails = newDetails;

        if (!_.isEqual(finalDetails, prevDetails)) return finalDetails;
        return prevDetails;
      });

      // Aggregate colors and Pantone codes
      const combinedFrontColors = { c: false, m: false, y: false, k: false, pantone: false };
      const combinedBackColors = { c: false, m: false, y: false, k: false, pantone: false };
      const combinedFrontPantone = new Map();
      const combinedBackPantone = new Map();

      currentArtworkIds.forEach((awId) => {
        const aw = allAvailableArtWorks.find((a) => normalizeId(a?._id) === normalizeId(awId));
        const salesOrder = aw?.salesOrderBookingId || {};

        if (salesOrder.printingFrontSide) {
          const f = salesOrder.printingFrontSide;
          if (f.colors) {
            if (f.colors.c) combinedFrontColors.c = true;
            if (f.colors.m) combinedFrontColors.m = true;
            if (f.colors.y) combinedFrontColors.y = true;
            if (f.colors.k) combinedFrontColors.k = true;
            if (f.colors.pantone) combinedFrontColors.pantone = true;
          }
          (f.pantoneInkCodes || []).forEach((pic) => {
            const pid = normalizeId(pic);
            if (pid && !combinedFrontPantone.has(pid)) combinedFrontPantone.set(pid, pic);
          });
        }

        if (salesOrder.printingBackSide) {
          const b = salesOrder.printingBackSide;
          if (b.colors) {
            if (b.colors.c) combinedBackColors.c = true;
            if (b.colors.m) combinedBackColors.m = true;
            if (b.colors.y) combinedBackColors.y = true;
            if (b.colors.k) combinedBackColors.k = true;
            if (b.colors.pantone) combinedBackColors.pantone = true;
          }
          (b.pantoneInkCodes || []).forEach((pic) => {
            const pid = normalizeId(pic);
            if (pid && !combinedBackPantone.has(pid)) combinedBackPantone.set(pid, pic);
          });
        }
      });

      setJobSheetPreparation((prev) => {
        const updated = {
          ...prev,
          printingFrontSide: { ...prev.printingFrontSide, colors: combinedFrontColors, pantoneInkCodes: Array.from(combinedFrontPantone.values()) },
          printingBackSide: { ...prev.printingBackSide, colors: combinedBackColors, pantoneInkCodes: Array.from(combinedBackPantone.values()) },
        };
        if (!_.isEqual(prev.printingFrontSide, updated.printingFrontSide) || !_.isEqual(prev.printingBackSide, updated.printingBackSide)) return updated;
        return prev;
      });

      lastArtworkIdsRef.current = currentArtworkIds;
    }
  }, [jobSheetPreparation.artWork, artWorks, selectedArtWorkBatches, productionMap]);

  const checkDuplicateJobCardNo = async (value) => {
    const trimmedValue = String(value || "").trim();

    if (!trimmedValue) {
      // Only the duplicate message goes: a "required" message shown by a press of Update stays (this runs on a timer)
      setErrors((prev) => {
        if (prev.jobCardNo !== DUPLICATE_JOB_CARD_MESSAGE) return prev;
        const next = { ...prev };
        delete next.jobCardNo;
        return next;
      });
      return false;
    }

    // A saved sheet keeps its number (the document's own): nothing to check
    if (isReadOnly || id) return false;

    try {
      // The Job Sheets with that number (the list's search, then the exact number); the save still refuses one the
      // user can't see (another plant's) with its own message
      const response = await apiClient.get(`/job-sheet-preparation/rows?q=${encodeURIComponent(trimmedValue)}&limit=50`);
      const rows = response?.data?.data ?? [];
      const duplicate = rows.some((r) => String(r.number || "").trim().toLowerCase() === trimmedValue.toLowerCase());
      if (duplicate) {
        setErrors((prev) => ({
          ...prev,
          jobCardNo: DUPLICATE_JOB_CARD_MESSAGE,
        }));
        return true;
      }

      setErrors((prev) => {
        const next = { ...prev };
        if (next.jobCardNo === DUPLICATE_JOB_CARD_MESSAGE) {
          delete next.jobCardNo;
        }
        return next;
      });
      return false;
    } catch (err) {
      // Don't block on network/server hiccups; allow save to surface server-side validation.
      return false;
    }
  };

  const validate = () => {
    let newErrors = {};

    // Checked when the sheet is made: a saved sheet's number is not changed here (and a moved one may be older)
    const jobCardNo = String(jobSheetPreparation.jobCardNo || "").trim();
    if (id) {
      // nothing to check
    } else if (!jobCardNo) {
      newErrors.jobCardNo = "Job Card No is required.";
    } else if (jobCardNo.length > 20) {
      newErrors.jobCardNo = "Maximum 20 characters allowed.";
    } else if (!JOB_CARD_NO_PATTERN.test(jobCardNo)) {
      newErrors.jobCardNo = "Job Card No starts with a letter or number and has only letters, numbers and / _ . - (no spaces).";
    }

    if (!jobSheetPreparation.category) {
      newErrors.category = "Category is required.";
    }

    const selectedPtCount =
      (Array.isArray(jobSheetPreparation.paperTypes) && jobSheetPreparation.paperTypes.length > 0)
        ? jobSheetPreparation.paperTypes.length
        : (jobSheetPreparation.paperType ? 1 : 0);
    if (selectedPtCount === 0) {
      newErrors.paperType = "Paper Type is required.";
    }

    if (!jobSheetPreparation.artWork || !Array.isArray(jobSheetPreparation.artWork) || jobSheetPreparation.artWork.length === 0) {
      newErrors.artWork = "Artwork is required.";
    }

    if (!jobSheetPreparation.paperItemId) {
      newErrors.jobPaperSize = "Paper is required.";
    } else {
      // A paper of another Paper Type than the sheet's is not saved (it stays shown, in red, until chosen again)
      const labels = (Array.isArray(jobSheetPreparation.paperTypesLabels) && jobSheetPreparation.paperTypesLabels.length > 0
        ? jobSheetPreparation.paperTypesLabels
        : [jobSheetPreparation.paperTypeLabel]).map((l) => String(l || "").trim().toLowerCase()).filter(Boolean);
      const paperQuality = String(jobSheetPreparation.quality || "").trim().toLowerCase();
      if (labels.length > 0 && paperQuality && !labels.includes(paperQuality)) {
        newErrors.jobPaperSize = `The chosen paper is ${jobSheetPreparation.quality}, not the Paper Type: choose the paper again.`;
      }
    }

    if (
      jobSheetPreparation.jobSheetQuantity === undefined ||
      jobSheetPreparation.jobSheetQuantity === null ||
      jobSheetPreparation.jobSheetQuantity === ""
    ) {
      newErrors.jobSheetQuantity = "Job Sheet Quantity is required: fill UPS and Production Quantity in each row.";
    } else if (!/^\d+$/.test(String(jobSheetPreparation.jobSheetQuantity))) {
      newErrors.jobSheetQuantity = "Only numbers allowed.";
    } else if (String(jobSheetPreparation.jobSheetQuantity).length > 9) {
      newErrors.jobSheetQuantity = "Maximum 9 digits allowed.";
    }

    // Not given: a paper sheet is one printing sheet (cut 1), no wastage yet
    const cut = jobSheetPreparation.paperCut;
    if (cut !== undefined && cut !== null && cut !== "" && !(Number.isInteger(Number(cut)) && Number(cut) >= 1 && Number(cut) <= 100)) {
      newErrors.paperCut = "Paper Cut is a whole number from 1 to 100.";
    }
    const waste = jobSheetPreparation.wastage;
    if (waste !== undefined && waste !== null && waste !== "" && !(Number.isInteger(Number(waste)) && Number(waste) >= 0 && Number(waste) <= 1000000)) {
      newErrors.wastage = "Wastage is a whole number of sheets, 0 to 1,000,000.";
    }

    if (!jobSheetPreparation.frontImage) {
      newErrors.frontImage = "Front PDF is required.";
    }

    if (hasAnyBackProcess && !jobSheetPreparation.backImage) {
      newErrors.backImage = "Back PDF is required.";
    }

    // Ups validation in table
    let hasAnyUps = false;

    artWorkDetails.forEach((aw) => {
      if (Array.isArray(aw.artWorkBatches) && aw.artWorkBatches.length > 0) {
        aw.artWorkBatches.forEach(b => {
          if (b.ups !== undefined && b.ups !== null && b.ups !== "" && Number(b.ups) !== 0) hasAnyUps = true;
        });
      } else {
        if (aw.ups !== undefined && aw.ups !== null && aw.ups !== "" && Number(aw.ups) !== 0) hasAnyUps = true;
      }
    });

    artWorkDetails.forEach((aw, index) => {
      if (Array.isArray(aw.artWorkBatches) && aw.artWorkBatches.length > 0) {
        aw.artWorkBatches.forEach((b, bIndex) => {
          const hasUps = b.ups !== undefined && b.ups !== null && b.ups !== "" && Number(b.ups) !== 0;
          if (!hasUps) {
            newErrors[`ups_${index}_${bIndex}`] = "UPS is required.";
          } else if (String(b.ups).length > 5) {
            newErrors[`ups_${index}_${bIndex}`] = "UPS can have at most 5 digits.";
          }
          const prodQty = typeof b.productionQty === 'string' ? b.productionQty.trim() : b.productionQty;
          if (prodQty === undefined || prodQty === null || prodQty === "") {
            newErrors[`productionQty_${index}_${bIndex}`] = "Production Quantity is required.";
          } else if (Number(prodQty) === 0) {
            newErrors[`productionQty_${index}_${bIndex}`] = "Production Quantity must be more than 0.";
          }
        });
      } else {
        const hasUps = aw.ups !== undefined && aw.ups !== null && aw.ups !== "" && Number(aw.ups) !== 0;
        if (!hasUps) {
          newErrors[`ups_${index}`] = "UPS is required.";
        } else if (String(aw.ups).length > 5) {
          newErrors[`ups_${index}`] = "UPS can have at most 5 digits.";
        }
        const prodQty = typeof aw.productionQty === 'string' ? aw.productionQty.trim() : aw.productionQty;
        if (prodQty === undefined || prodQty === null || prodQty === "") {
          newErrors[`productionQty_${index}`] = "Production Quantity is required.";
        } else if (Number(prodQty) === 0) {
          newErrors[`productionQty_${index}`] = "Production Quantity must be more than 0.";
        }
      }
    });

    // Technical Checks: the pieces in a pack, and a ganged row's separated sheet (all three or none)
    artWorkDetails.forEach((aw, index) => {
      const given = (v) => v !== undefined && v !== null && String(v).trim() !== "";
      const pieces = aw.piecesPerPack;
      if (given(pieces)) {
        if (!/^\d+$/.test(String(pieces).trim()) || Number(pieces) < 1) newErrors[`check_${index}_pieces`] = "Pieces in one pack must be a whole number, more than 0.";
        else if (Number(pieces) > 1000000000) newErrors[`check_${index}_pieces`] = "Pieces in one pack cannot be more than 1,000,000,000.";
      }
      if (artWorkDetails.length < 2) return;
      const parts = [["width", aw.separatedWidthIn], ["length", aw.separatedLengthIn], ["sheets", aw.separatedSheetsPerParent]];
      const filled = parts.filter(([, v]) => given(v));
      if (filled.length === 0) return;
      if (filled.length < 3) {
        parts.filter(([, v]) => !given(v)).forEach(([key]) => { newErrors[`check_${index}_${key}`] = "Give all three, or leave all three empty."; });
      }
      ["width", "length"].forEach((key, k) => {
        const v = k === 0 ? aw.separatedWidthIn : aw.separatedLengthIn;
        if (given(v) && !(Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 200)) newErrors[`check_${index}_${key}`] = `${key === "width" ? "Width" : "Length"} must be more than 0 and at most 200 inches.`;
      });
      if (given(aw.separatedSheetsPerParent) && !(/^\d+$/.test(String(aw.separatedSheetsPerParent).trim()) && Number(aw.separatedSheetsPerParent) >= 1 && Number(aw.separatedSheetsPerParent) <= 100)) {
        newErrors[`check_${index}_sheets`] = "Sheets from one printed sheet must be a whole number from 1 to 100.";
      }
    });

    if (!jobSheetPreparation.status) {
      newErrors.status = "Status is required.";
    }

    // Status validation removed to allow flexible deactivation/deletion

    // Block save when Job Sheet Status = Complete but artworks are still pending.
    const jsStatus = normalizeCompleteStatus(jobSheetPreparation?.jobSheetStatus);
    if (jsStatus === "complete") {
      if (!(artWorkDetails || []).every(isArtworkReady)) {
        newErrors.jobSheetStatus = "Cannot mark Complete: all artworks must be approved, and approved as final if sent.";
      }
    }

    setErrors(newErrors);
    return newErrors;
  };

  const isDirty = useMemo(() => {
    if (!id) return true;

    const customCompare = (val1, val2, key) => {
      // Ignore minor type differences for numeric fields
      if (
        key === "ups" ||
        key === "productionQty" ||
        key === "pendingQty" ||
        key === "orderQty" ||
        key === "orderQuantity" ||
        key === "jobSheetQuantity" ||
        key === "gsm"
      ) {
        return String(val1 || 0) === String(val2 || 0);
      }
      // Return undefined to let lodash handle other types
      return undefined;
    };

    return (
      !_.isEqualWith(jobSheetPreparation, initialJobSheetPreparation, customCompare) ||
      !_.isEqualWith(artWorkDetails, initialArtWorkDetails, customCompare)
    );
  }, [id, jobSheetPreparation, initialJobSheetPreparation, artWorkDetails, initialArtWorkDetails]);

  // A printed side with no imposed PDF read: the server refuses Complete (its ink would only be estimated, not measured)
  // until a reason is given; the dialog asks it and the save goes again with it
  const NO_PDF_REFUSAL = /can't be completed: the (front|back) has no PDF read/;
  const noPdfReasonRef = useRef(null);
  const [noPdfAsk, setNoPdfAsk] = useState(null);
  // A complete sheet set back to Pending is reopened, which needs its reason (the server refuses it without)
  const reopenReasonRef = useRef(null);
  const [reopenAsk, setReopenAsk] = useState(false);

  // useFormSubmit hook for create/update
  const { submit, isSubmitting } = useFormSubmit({
    createFn: jobSheetService.create,
    updateFn: jobSheetService.update,
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => ({
      ...data,
      ...(noPdfReasonRef.current ? { withoutPdfReason: noPdfReasonRef.current } : {}),
      ...(reopenReasonRef.current ? { reason: reopenReasonRef.current } : {}),
      poDate: data.poDate || null,
      category: normalizeId(data.category) || null,
      paperType: normalizeId(data.paperType) || null,
      paperTypes: asArray(data.paperTypes).map(normalizeId).filter(Boolean),
      artWork: asArray(data.artWork).map(normalizeId).filter(Boolean),
      jobSheetQuantity: data.jobSheetQuantity != null ? String(data.jobSheetQuantity) : null,
      artWorkDetails: (artWorkDetails || []).map(detail => {
        const productionQty = detail.productionQty ? Number(detail.productionQty) : null;
        const openingQty = detail.pendingQty ? Number(detail.pendingQty) : null;

        const ensureStringArray = (val) => {
          if (Array.isArray(val)) return val.filter(Boolean);
          if (typeof val === 'string') return val.split(',').map(s => s.trim()).filter(Boolean);
          return val ? [String(val)] : [];
        };

        const artWorkVal = detail.artWork || detail.jobType || "new";
        return {
          ...detail,
          artWork: artWorkVal,
          jobType: artWorkVal,
          artWorkId: normalizeId(detail.artWorkId) || null,
          productId: normalizeId(detail.productId) || null,
          ups: detail.ups ? Number(detail.ups) : null,
          productionQty,
          orderQty: detail.orderQty ? Number(detail.orderQty) : null,
          pendingQty: detail.pendingQtyManuallyClosed ? 0 : (openingQty !== null ? openingQty : (detail.pendingQty ? Number(detail.pendingQty) : null)),
          openingPendingQty: detail.pendingQtyManuallyClosed ? 0 : (openingQty !== null ? openingQty : (detail.pendingQty ? Number(detail.pendingQty) : null)),
          pendingQtyManuallyClosed: Boolean(detail.pendingQtyManuallyClosed),
          frontPantoneInkCode: asArray(detail.frontPantoneInkCode).map(normalizeId).filter(Boolean),
          backPantoneInkCode: asArray(detail.backPantoneInkCode).map(normalizeId).filter(Boolean),
          frontCoating: asArray(detail.frontCoating).map(normalizeId).filter(Boolean),
          backCoating: asArray(detail.backCoating).map(normalizeId).filter(Boolean),
          frontFoilsDetails: ensureStringArray(detail.frontFoilsDetails),
          backFoilsDetails: ensureStringArray(detail.backFoilsDetails),
          frontLamination: ensureStringArray(detail.frontLamination),
          backLamination: ensureStringArray(detail.backLamination),
          artWorkBatches: (detail.artWorkBatches || []).map((batch) => {
            const batchProd = batch.productionQty ? Number(batch.productionQty) : null;
            const batchOpening = batch.pendingQty ? Number(batch.pendingQty) : null;

            return {
              ...batch,
              batchId: batch.batchId || batch._id || null,
              ups: (batch.ups !== undefined && batch.ups !== null && batch.ups !== "") ? Number(batch.ups) : null,
              orderQty: (batch.orderQty !== undefined && batch.orderQty !== null && batch.orderQty !== "") ? Number(batch.orderQty) : null,
              productionQty: batchProd,
              pendingQty: batch.pendingQtyManuallyClosed ? 0 : (batchOpening !== null ? batchOpening : (batch.pendingQty ? Number(batch.pendingQty) : null)),
              openingPendingQty: batch.pendingQtyManuallyClosed ? 0 : (batchOpening !== null ? batchOpening : (batch.pendingQty ? Number(batch.pendingQty) : null)),
              pendingQtyManuallyClosed: Boolean(batch.pendingQtyManuallyClosed),
            };
          }),
        };
      }),
    }),
    onSuccess: (res, msg) => {
      showSuccess(id ? "Job Sheet saved" : "Job Sheet made", msg || `${jobSheetPreparation?.jobCardNo || "The Job Sheet"} is saved.`);
      navigate(-1);
    },
    onError: (msg) => (NO_PDF_REFUSAL.test(msg || "") && !noPdfReasonRef.current ? setNoPdfAsk(msg) : showError("Job Sheet not saved", msg || "The server did not save it. Try again.")),
  });

  const handleSubmit = async () => {
    // The duplicate check runs now: a timer left from typing must not run after the checks below
    if (duplicateJobCardTimeoutRef.current) clearTimeout(duplicateJobCardTimeoutRef.current);
    const hasDuplicate = await checkDuplicateJobCardNo(jobSheetPreparation?.jobCardNo);
    if (hasDuplicate) return;

    const validationErrors = {};
    for (let i = 0; i < (artWorkDetails || []).length; i++) {
      const row = artWorkDetails[i];
      if (Array.isArray(row?.artWorkBatches) && row.artWorkBatches.length > 0) {
        row.artWorkBatches.forEach((batch, bIndex) => {
          const numVal = Number(batch.productionQty || 0);
          const limit = productionLimitOf(batch, Number(batch.orderQty ?? batch.totalQuantity ?? batch.qty ?? batch.orderQuantity ?? 0));
          if (limit && numVal > limit.max) validationErrors[`productionQty_${i}_${bIndex}`] = limit.message;
        });
      } else if (row) {
        const numVal = Number(row.productionQty || 0);
        const limit = productionLimitOf(row, Number(row.orderQuantity || row.totalQuantity || row.orderQty || row.originalQty || 0));
        if (limit && numVal > limit.max) validationErrors[`productionQty_${i}`] = limit.message;
      }
    }

    if (Object.keys(validationErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...validationErrors }));
      return;
    }

    // Complete → Pending is a reopen: its reason first
    if (id && isCompleteStatus(initialJobSheetPreparation?.jobSheetStatus) && !isCompleteStatus(jobSheetPreparation?.jobSheetStatus) && !reopenReasonRef.current) {
      setReopenAsk(true);
      return;
    }

    return submit(jobSheetPreparation);
  };

  const handleSendToProcessApproval = async (processType, extra = {}) => {
    try {
      setApprovalLoading(processType);
      const response = await apiClient.post(`/job-sheet-preparation/send-to-process-approval/${id}`, { processType, ...extra });
      if (response.status) {
        // The server's words, and its notes (what was made, what was skipped and why)
        const notes = [response?.data?.notes].flat().filter(Boolean).join(" ");
        showSuccess("Sent for process approval", [response.message || `Sent to ${processType}.`, notes].filter(Boolean).join(" "));
        // Refresh local state to disable button
        const fieldName = `is${processType.split("-").map(p => p.charAt(0).toUpperCase() + p.slice(1)).join("")}Sent`;
        setJobSheetPreparation(prev => ({ ...prev, [fieldName]: true }));
      }
    } catch (error) {
      console.error(`Error sending to ${processType}:`, error);
      showError(`Not sent to ${processType}`, error?.message || "The server did not make the step. Try again.");
    } finally {
      setApprovalLoading(null);
    }
  };


  const selectedCategory = categories.find((c) => c._id === jobSheetPreparation.category);
  // Owner 2026-11-21: the category's Process form (Master › Category), never its name
  const isLeaflet = processFormOf(selectedCategory) === "leaflet";
  const isBox = processFormOf(selectedCategory) === "box";
  const isBrochure = processFormOf(selectedCategory) === "brochure";
  const isConditionalBindingCategory = processFormOf(selectedCategory) === "calendar";

  // Check if any artwork has boxStyle data - only show column if Box category AND at least one has boxStyle
  const hasAnyBoxStyle = isBox && artWorkDetails.some((row) => row.boxStyle && row.boxStyle !== "-");

  // Check if any artwork has NVZ data - only show column if at least one has nvz
  const hasAnyNvz = artWorkDetails.some((row) => getRelevantNvzList(row?.nvz, row?.otherNvz).length > 0);

  // Filter paper types based on selected category's allowedPaperTypes
  const filteredPaperTypes = useMemo(() => {
    if (!selectedCategory?.allowedPaperTypes || selectedCategory.allowedPaperTypes.length === 0) {
      return paperTypes; // Show all if no mapping defined
    }
    const allowedIds = selectedCategory.allowedPaperTypes.map((id) =>
      typeof id === "object" ? id._id?.toString() : id?.toString()
    );
    const allowedSet = new Set(allowedIds.filter(Boolean));
    return (paperTypes || []).filter((pt) => {
      const ptId = pt?._id?.toString();
      if (ptId && allowedSet.has(ptId)) return true;
      const groupIds = (pt?.allIds || []).map((x) => String(x));
      return groupIds.some((x) => allowedSet.has(x));
    });
  }, [paperTypes, selectedCategory]);

  const resolveInkIds = (ids = []) => {
    if (!Array.isArray(ids)) return [];
    return ids
      .map((id) => {
        if (!id) return null;
        // Already a populated object with a name
        if (typeof id === "object" && id !== null && (id.materialName || id.PANTONENAME || id.name)) return id;

        const targetId = normalizeId(id);
        if (!targetId) return null;
        const cleanTarget = String(targetId).replace(/\s+/g, "").toLowerCase();

        const item = (allInks || []).find((ink) => {
          const inkId = normalizeId(ink);
          const inkName = String(ink?.materialName || ink?.PANTONENAME || ink?.name || "").replace(/\s+/g, "").toLowerCase();
          return (inkId && inkId === targetId) || (cleanTarget && inkName === cleanTarget);
        });

        if (item) return item;
        // Fallback: If it's a string name (like "301"), use it
        const idStr = String(id).trim();
        const isMongoId = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val.trim());
        if (idStr !== "" && !isMongoId(idStr)) return { materialName: idStr };
        return null;
      })
      .filter(Boolean);
  };

  const resolveCoatingIds = (ids = []) => {
    if (!Array.isArray(ids)) return [];
    return ids
      .map((id) => {
        const targetId = normalizeId(id);
        const item = (allCoatings || []).find((c) => normalizeId(c) === targetId);
        if (!item && typeof id === "object" && id.name) return id;
        return item;
      })
      .filter(Boolean);
  };

  // The Coating Plate's popup (the old team's Drip Off / UV Matte): each coating on the sheet that needs its own plate
  // (its master's tick, never its name), asked how many plates it takes
  const [coatingPlatesOpen, setCoatingPlatesOpen] = useState(false);
  const plateCoatings = useMemo(() => {
    const seen = new Map();
    for (const row of artWorkDetails || []) {
      for (const c of [...(resolveCoatingIds(row.frontCoating) || []), ...(resolveCoatingIds(row.backCoating) || [])]) {
        const cid = normalizeId(c);
        if (cid && !seen.has(cid) && coatingNeedsPlate(allCoatings, c)) seen.set(cid, { _id: cid, name: c.name || c.coatingName || "Coating" });
      }
    }
    return [...seen.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artWorkDetails, allCoatings]);
  const sendCoatingPlates = async (coatingPlates) => {
    await handleSendToProcessApproval("coating-plate", { coatingPlates });
    setCoatingPlatesOpen(false);
  };

  const openJobSheetImageWithDetails = (imagePath, title) => {
    if (!hasValidImage(imagePath)) return;
    const imageUrl = getImageSrc(imagePath);
    if (!imageUrl || imageUrl === noImage) return;

    const selectedPaperTypeIds =
      (Array.isArray(jobSheetPreparation.paperTypes) && jobSheetPreparation.paperTypes.length > 0)
        ? jobSheetPreparation.paperTypes
        : (jobSheetPreparation.paperType ? [jobSheetPreparation.paperType] : []);

    const paperTypeName = (() => {
      const names = selectedPaperTypeIds
        .map((ptId) => paperTypes?.find((p) => normalizeId(p) === normalizeId(ptId))?.name)
        .filter(Boolean);
      if (names.length > 0) return names.join(", ");
      const labels =
        (jobSheetPreparation.paperTypesLabels && jobSheetPreparation.paperTypesLabels.length > 0)
          ? jobSheetPreparation.paperTypesLabels.join(", ")
          : jobSheetPreparation.paperTypeLabel;
      return labels || "-";
    })();

    // Aggregate processes + colors across all selected artworks
    const allColors = { c: false, m: false, y: false, k: false };
    const pantoneNames = [];
    const seenPantone = new Set();
    const addPantones = (ids) => {
      resolveInkIds(ids || []).forEach((ink) => {
        const name = ink?.materialName || ink?.PANTONENAME || ink?.name;
        if (name && !seenPantone.has(name)) {
          seenPantone.add(name);
          pantoneNames.push(name);
        }
      });
    };

    let hasFoil = false;
    let hasSpotUv = false;
    const allProcessText = [];

    const nvzSet = new Map();
    const bindingSet = new Map();
    const cuttingSet = new Map();
    const foldingSet = new Map();
    let hasEmboss = false;
    const embossSet = new Map();
    const addUnique = (map, value) => {
      const v = String(value || "").trim();
      if (!v) return;
      v.split(",").forEach((part) => {
        const item = part.trim();
        if (!item) return;
        const key = item.toLowerCase();
        if (!map.has(key)) map.set(key, item);
      });
    };

    const isFront = title?.toLowerCase().includes("front");
    const isBack = title?.toLowerCase().includes("back");

    (artWorkDetails || []).forEach((row) => {
      // CMYK - Filter by side
      if (isFront && row?.printingFrontSide?.colors) {
        if (row.printingFrontSide.colors.c) allColors.c = true;
        if (row.printingFrontSide.colors.m) allColors.m = true;
        if (row.printingFrontSide.colors.y) allColors.y = true;
        if (row.printingFrontSide.colors.k) allColors.k = true;
      }
      if (isBack && row?.printingBackSide?.colors) {
        if (row.printingBackSide.colors.c) allColors.c = true;
        if (row.printingBackSide.colors.m) allColors.m = true;
        if (row.printingBackSide.colors.y) allColors.y = true;
        if (row.printingBackSide.colors.k) allColors.k = true;
      }

      // Pantone - Filter by side
      if (isFront) addPantones(row?.frontPantoneInkCode || row?.printingFrontSide?.pantoneInkCodes);
      if (isBack) addPantones(row?.backPantoneInkCode || row?.printingBackSide?.pantoneInkCodes);

      // Coating - Filter by side
      if (isFront) {
        const fc = (resolveCoatingIds(row?.frontCoating) || []).map((c) => c?.name).filter(Boolean);
        allProcessText.push(...fc);
      }
      if (isBack) {
        const bc = (resolveCoatingIds(row?.backCoating) || []).map((c) => c?.name).filter(Boolean);
        allProcessText.push(...bc);
      }

      // Lamination - Filter by side
      if (isFront && hasData(row?.frontLamination)) {
        allProcessText.push(String(row.frontLamination).replace(/,/g, ", "));
      }
      if (isBack && hasData(row?.backLamination)) {
        allProcessText.push(String(row.backLamination).replace(/,/g, ", "));
      }

      // Foils - Filter by side
      if (isFront && String(row?.frontFoils).toLowerCase() === "yes") {
        hasFoil = true;
      }
      if (isBack && String(row?.backFoils).toLowerCase() === "yes") {
        hasFoil = true;
      }

      // Spot UV - Filter by side
      if (isFront) {
        if (String(row?.frontUv).toLowerCase() === "yes") hasSpotUv = true;
        else if (hasData(row?.frontUv) && String(row?.frontUv).toLowerCase() !== "no") allProcessText.push(row.frontUv);
      }
      if (isBack) {
        if (String(row?.backUv).toLowerCase() === "yes") hasSpotUv = true;
        else if (hasData(row?.backUv) && String(row?.backUv).toLowerCase() !== "no") allProcessText.push(row.backUv);
      }

      // Common
      if (hasData(row?.emboss)) {
        hasEmboss = true;
        const val = String(row.emboss).trim();
        val.split(",").forEach(part => {
          const trimmedPart = part.trim();
          if (trimmedPart && trimmedPart.toLowerCase() !== "yes" && trimmedPart.toLowerCase() !== "no") {
            addUnique(embossSet, trimmedPart);
          }
        });
      }
      if (String(row?.dieCut).toLowerCase() === "yes") allProcessText.push("DIECUT");
      if (hasData(row?.backToBackPesting)) allProcessText.push("B2B PEST");
      if (hasData(row?.windowPesting)) allProcessText.push("WINDOW PEST");
      if (hasData(row?.pesting)) allProcessText.push(row.pesting);

      // NVZ aggregated
      getRelevantNvzList(row?.nvz, row?.otherNvz).forEach((v) => addUnique(nvzSet, v));

      // Collect binding for Brochure category and conditional SOB binding categories
      if ((isBrochure || isConditionalBindingCategory) && hasData(row?.binding)) {
        addUnique(bindingSet, row.binding);
      }
      if (hasData(row?.cutting)) {
        addUnique(cuttingSet, row.cutting);
      }
      if (hasData(row?.folding)) {
        addUnique(foldingSet, row.folding);
      }
    });

    if (hasFoil) allProcessText.push("FOIL");
    if (hasSpotUv) allProcessText.push("SPOT UV");
    if (embossSet.size > 0) {
      allProcessText.push(`EMBOSS: ${Array.from(embossSet.values()).join(", ")}`);
    } else if (hasEmboss) {
      allProcessText.push("EMBOSS");
    }
    if (nvzSet.size > 0) allProcessText.push(`NVZ:${Array.from(nvzSet.values()).join(", ")}`);

    if (cuttingSet.size > 0) {
      allProcessText.push(...Array.from(cuttingSet.values()).map(v =>
        String(v).toLowerCase() === "yes" ? "CUTTING" : v
      ));
    }
    if (foldingSet.size > 0) {
      allProcessText.push(...Array.from(foldingSet.values()).map(v =>
        String(v).toLowerCase() === "yes" ? "FOLDING" : v
      ));
    }

    if (bindingSet.size > 0) {
      allProcessText.push(`${Array.from(bindingSet.values()).join(", ")}`);
    }

    const uniqueProcessStr = [...new Set(allProcessText)].join(" + ").toUpperCase();

    const hasCmyk = allColors.c || allColors.m || allColors.y || allColors.k;
    const cmykHtml =
      `<span style="color:#00FFFF;font-weight:bold;">${allColors.c ? "C" : ""}</span>` +
      `<span style="color:#FF00FF;font-weight:bold;">${allColors.m ? "M" : ""}</span>` +
      `<span style="color:#FFFF00;font-weight:bold;">${allColors.y ? "Y" : ""}</span>` +
      `<span style="color:#000000;font-weight:bold;">${allColors.k ? "K" : ""}</span>`;
    const pantoneHtml = pantoneNames.length > 0
      ? `<span style="font-weight:bold;">${hasCmyk ? " + " : ""}${pantoneNames.join(" + ")}</span>`
      : "";
    const colorHtml = `${cmykHtml}${pantoneHtml}`;

    const jobSheetQuantity = jobSheetPreparation?.jobSheetQuantity
      ? Number(jobSheetPreparation.jobSheetQuantity).toLocaleString()
      : "0";

    const gsmValues = [...new Set((artWorkDetails || []).map(r => r.gsm).filter(v => v && String(v).trim() !== "" && String(v) !== "-"))];
    const displayGsm = gsmValues.length > 0 ? gsmValues.join("/") : "0";

    const viewWindow = window.open("", "_blank", "width=1200,height=900");
    if (!viewWindow) {
      alert("Please allow popups to view the job sheet details.");
      return;
    }

    viewWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>${title} - ${jobSheetPreparation?.jobCardNo || "Job Sheet"}</title>
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; font-family: Arial, sans-serif; background: #fff; color: #000; }
            .header-nav { display:flex; justify-content:flex-end; align-items:center; padding:4px 12px; background:#f8fafc; border-bottom:1px solid #e2e8f0; position:sticky; top:0; z-index:100; gap:6px; }
            .btn { padding:4px 10px; border-radius:4px; font-weight:600; cursor:pointer; margin-left:4px; border:1px solid #cbd5e0; background:#fff; font-size:12px; }
            .btn-print { background:#2b6cb0; color:#fff; border-color:#2b6cb0; }
            .btn-zoom { background:#fff; border:1px solid #a0aec0; color:#2d3748; min-width:26px; padding:2px 6px; font-size:14px; font-weight:700; line-height:1; border-radius:4px; cursor:pointer; }
            .btn-zoom:hover { background:#edf2f7; }
            .btn-zoom:disabled { opacity:0.4; cursor:default; }
            .zoom-label { font-size:12px; font-weight:600; color:#4a5568; min-width:38px; text-align:center; user-select:none; }
            .zoom-separator { width:1px; height:16px; background:#cbd5e0; margin:0 4px; }
            .main-content { display:flex; flex-direction:column; align-items:center; padding:10px 20px; min-height:100vh; }
            .scroll-container { width:100%; max-width:1100px; overflow:auto; }
            .image-wrapper { width:100%; border:1px solid #000; position:relative; background:#fff; transition: width 0.15s ease; transform-origin: top left; }
            .main-image { width:100%; display:block; }
            .details-bar { width:100%; border-top:2px solid #000; padding:12px 15px; display:flex; justify-content:space-between; align-items:center; gap:12px; font-size:14px; font-weight:bold; background:#fff; text-transform:uppercase; }
            .details-left { flex:1; }
            .details-center-1 { flex:3; text-align:left; word-break:break-word; }
            .details-center-2 { flex:1; text-align:center; }
            .details-right { flex:2; text-align:right; }
            @media print {
              @page { size: auto; margin: 10mm; }
              body, html { padding: 0; margin: 0; height: auto; overflow: visible; }
              .header-nav { display: none; }
              .main-content { padding: 0; height: auto; box-sizing: border-box; display: block; }
              .scroll-container { overflow: visible; width: 100%; height: auto; display: block; }
              .image-wrapper { border: none; width: 100% !important; max-width: 100%; height: auto; display: block; page-break-inside: avoid; margin: 0 auto; padding-bottom: 5px; box-sizing: border-box; }
              .main-image { width: 100%; max-height: calc(95vh - 60px) !important; height: auto; display: block; margin: 0 auto; object-fit: contain; }
              .details-bar { border-top: 1px solid #000; border-bottom: 1px solid #000; width: 100%; min-width: 100%; box-sizing: border-box; display: flex; justify-content: space-between; align-items: center; margin: 10px 0 0 0; padding: 10px 5px; font-size: 11px; }
              .details-left { flex: 1; text-align: left; }
              .details-center-1 { flex: 3; text-align: left; word-break: break-word; padding: 0 10px; }
              .details-center-2 { flex: 1; text-align: center; }
              .details-right { flex: 2; text-align: right; word-break: break-word; }
            }
          </style>
        </head>
        <body>
          <div class="header-nav">
            <button id="btnZoomOut" class="btn-zoom" onclick="handleZoom(-1)" title="Zoom Out">&#8722;</button>
            <span class="zoom-label" id="zoomLabel">100%</span>
            <button id="btnZoomIn" class="btn-zoom" onclick="handleZoom(1)" title="Zoom In">&#43;</button>
            <div class="zoom-separator"></div>
            ${(id || isReadOnly) ? '<button class="btn btn-print" onclick="window.print()">Print</button>' : ''}
            <button class="btn" onclick="window.close()">Close</button>
          </div>
          <div class="main-content">
            <div class="scroll-container" id="scrollContainer">
              <div class="image-wrapper" id="imageWrapper">
                <img src="${imageUrl}" class="main-image" id="mainImage" />
                <div class="details-bar">
                  <div class="details-left">${jobSheetPreparation?.jobCardNo || "-"}</div>
                  <div class="details-center-1">${uniqueProcessStr || ""}</div>
                  <div class="details-center-2">${colorHtml}</div>
                  <div class="details-right">
                    ${jobSheetPreparation?.jobPaperSize || "-"}_${displayGsm}_${paperTypeName}_${jobSheetQuantity}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <script>
            var zoomLevels = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
            var currentZoomIdx = 0;

            function applyZoom() {
              var wrapper = document.getElementById('imageWrapper');
              var label = document.getElementById('zoomLabel');
              var btnIn = document.getElementById('btnZoomIn');
              var btnOut = document.getElementById('btnZoomOut');
              var level = zoomLevels[currentZoomIdx];
              wrapper.style.width = (level * 100) + '%';
              label.textContent = Math.round(level * 100) + '%';
              btnIn.disabled = currentZoomIdx >= zoomLevels.length - 1;
              btnOut.disabled = currentZoomIdx <= 0;
            }

            function handleZoom(dir) {
              var next = currentZoomIdx + dir;
              if (next < 0 || next >= zoomLevels.length) return;
              currentZoomIdx = next;
              applyZoom();
            }

            window.addEventListener('wheel', function(e) {
              if (e.ctrlKey) {
                e.preventDefault();
                if (e.deltaY < 0) {
                  handleZoom(1);
                } else {
                  handleZoom(-1);
                }
              }
            }, { passive: false });

            window.addEventListener('keydown', function(e) {
              if (e.ctrlKey) {
                if (e.key === '=' || e.key === '+' || e.key === 'NumpadAdd') {
                  e.preventDefault();
                  handleZoom(1);
                } else if (e.key === '-' || e.key === 'NumpadSubtract') {
                  e.preventDefault();
                  handleZoom(-1);
                } else if (e.key === '0' || e.key === 'Numpad0') {
                  e.preventDefault();
                  currentZoomIdx = 0;
                  applyZoom();
                }
              }
            }, { passive: false });

            applyZoom();
          </script>
        </body>
      </html>
    `);
    viewWindow.document.close();

  };

  const checkPrinting = (side) => {
    return artWorkDetails.some(row => {
      const colors = row?.[side]?.colors;
      if (!colors || typeof colors !== 'object') return false;
      return Object.values(colors).some(val => val === true);
    });
  };

  const checkPantone = (field) => {
    return artWorkDetails.some(row => {
      const ids = row?.[field];
      if (!Array.isArray(ids) || ids.length === 0) return false;
      return ids.some(id => hasData(id));
    });
  };

  const checkCoating = (field) => {
    return artWorkDetails.some(row => {
      const ids = row?.[field];
      if (Array.isArray(ids)) {
        return ids.length > 0 && ids.some(id => hasData(id));
      }
      return hasData(ids);
    });
  };

  const visibleColumns = (artWorkDetails.length === 0) ? {
    printingFront: true,
    printingBack: true,
    frontCoating: true,
    backCoating: true,
    frontUv: true,
    backUv: true,
    frontFoils: true,
    backFoils: true,
    dieCut: !isLeaflet,
    emboss: !isLeaflet,
    pesting: !isLeaflet,
    backToBackPesting: isBox || isConditionalBindingCategory,
    windowPesting: isBox || isConditionalBindingCategory,
    cutting: isLeaflet,
    folding: isLeaflet,
    binding: isBrochure || isConditionalBindingCategory,
  } : {
    printingFront: checkPrinting("printingFrontSide"),
    printingBack: checkPrinting("printingBackSide"),
    frontPantoneInkCode: checkPantone("frontPantoneInkCode"),
    backPantoneInkCode: checkPantone("backPantoneInkCode"),
    frontCoating: checkCoating("frontCoating"),
    backCoating: checkCoating("backCoating"),
    frontUv: artWorkDetails.some(row => hasData(row?.frontUv)),
    backUv: artWorkDetails.some(row => hasData(row?.backUv)),
    frontFoils: artWorkDetails.some(row => hasData(row?.frontFoils)),
    frontLamination: artWorkDetails.some(row => hasData(row?.frontLamination)),
    backFoils: artWorkDetails.some(row => hasData(row?.backFoils)),
    backLamination: artWorkDetails.some(row => hasData(row?.backLamination)),
    dieCut: !isLeaflet && artWorkDetails.some(row => hasData(row?.dieCut)),
    emboss: !isLeaflet && artWorkDetails.some(row => hasData(row?.emboss)),
    pesting: !isLeaflet && artWorkDetails.some(row => hasData(row?.pesting)),
    backToBackPesting: (isBox || isConditionalBindingCategory) && artWorkDetails.some(row => hasData(row?.backToBackPesting)),
    windowPesting: (isBox || isConditionalBindingCategory) && artWorkDetails.some(row => hasData(row?.windowPesting)),
    cutting: artWorkDetails.some(row => hasData(row?.cutting)),
    folding: artWorkDetails.some(row => hasData(row?.folding)),
    binding: artWorkDetails.some(row => hasData(row?.binding)),
  };

  // const artWorkTableDetails = artWorks?.filter((artWork) =>
  //   jobSheetPreparation?.artWork?.includes(artWork._id)
  // );

  const handleInputChange = (index, batchIndex, key, value) => {
    const newDetails = [...artWorkDetails];
    if (
      !newDetails[index] ||
      !Array.isArray(newDetails[index].artWorkBatches) ||
      !newDetails[index].artWorkBatches[batchIndex]
    ) {
      console.warn("Invalid batch access", index, batchIndex);
      return;
    }

    // Only update productionQty; dynamic rendering handles the remaining calculation
    if (key === "productionQty") {
      newDetails[index].artWorkBatches[batchIndex].productionQty = value;
    } else {
      newDetails[index].artWorkBatches[batchIndex][key] = value;
    }
    setArtWorkDetails(newDetails);
  };

  const calculateTotals = (batches = []) => {
    if (!Array.isArray(batches) || batches.length === 0) {
      return { orderQty: 0, productionQty: 0, pendingQty: 0, ups: 0 };
    }
    return batches.reduce(
      (totals, batch) => {
        // Use the same fallback logic as the table row display
        const currentOrderQty = Number(batch.orderQty ?? batch.qty ?? batch.orderQuantity ?? batch.pendingQty ?? 0);
        const currentUps = Number(batch.ups || 0);
        const currentProdQty = Number(batch.productionQty || 0);

        const orderQty = totals.orderQty + currentOrderQty;
        const productionQty = totals.productionQty + currentProdQty;
        const pendingQty = Math.max(0, orderQty - productionQty);
        const ups = totals.ups + currentUps;

        return {
          orderQty,
          productionQty,
          pendingQty,
          ups
        };
      },
      { orderQty: 0, productionQty: 0, pendingQty: 0, ups: 0 }
    );
  };

  const { totalUps, totalOrderQty, totalProductionQty } = useMemo(() => {
    return (artWorkDetails || []).reduce(
      (acc, row) => {
        let rowUps = 0;
        let rowTotals = { orderQty: 0, productionQty: 0 };

        if (Array.isArray(row?.artWorkBatches) && row.artWorkBatches.length > 0) {
          rowTotals = calculateTotals(row.artWorkBatches);
          rowUps = rowTotals.ups;
        } else {
          rowUps = parseInt(row?.ups) || 0;
          // Sync with the actual display logic used in the table row
          const displayOrderQty = Number(row.orderQty ?? row.orderQuantity ?? row.totalQuantity ?? row.originalQty ?? row.pendingQty ?? 0);

          rowTotals = {
            orderQty: displayOrderQty,
            productionQty: Number(row?.productionQty) || 0,
          };
        }

        acc.totalUps += rowUps;
        acc.totalOrderQty += rowTotals.orderQty;
        acc.totalProductionQty += rowTotals.productionQty;
        return acc;
      },
      { totalUps: 0, totalOrderQty: 0, totalProductionQty: 0 }
    );
  }, [artWorkDetails]);

  // The last worked-out value: the saved one stays on load, a change of UPS or production works it out again
  const lastCalculatedRef = useRef(null);

  /**
   * Job Sheet Quantity, worked out as the server does (printingSheetsOf): never typed, the server saves its own
   */
  useEffect(() => {
    const sheets = printingSheetsOf(artWorkDetails);
    const calculatedQuantity = sheets > 0 ? sheets : ""; // Use empty string — never default to 0
    if (lastCalculatedRef.current !== null && lastCalculatedRef.current !== calculatedQuantity) {
      setJobSheetPreparation((prev) => ({
        ...prev,
        jobSheetQuantity: calculatedQuantity,
      }));
      // A quantity again: the "comes from the rows" message has done its job
      if (calculatedQuantity !== "") {
        setErrors((prevErr) => {
          if (!prevErr.jobSheetQuantity) return prevErr;
          const { jobSheetQuantity: _done, ...rest } = prevErr;
          return rest;
        });
      }
    }
    lastCalculatedRef.current = calculatedQuantity;
  }, [artWorkDetails, setErrors]);

  const { isAllArtworkReady, isApprovalPending, pendingArtworks } = useMemo(() => {
    const { allReady, awaitingClient } = artworkReadiness(artWorkDetails);
    const pending = [...new Set(artWorkDetails.filter((aw) => !isArtworkReady(aw)).map((aw) => aw.artWorkNo || aw.artWorkNumber || aw.productName || "(unnamed)"))];
    return { isAllArtworkReady: allReady, isApprovalPending: awaitingClient, pendingArtworks: pending };
  }, [artWorkDetails]);

  const hasJobSheetStatusConflict = useMemo(() => {
    // Never show conflict error in View mode
    if (isReadOnly) return false;
    const status = normalizeCompleteStatus(jobSheetPreparation?.jobSheetStatus);
    // Only flag conflict if artWorkDetails has actually loaded (length > 0)
    if (status !== "complete") return false;
    return !isAllArtworkReady || isApprovalPending;
  }, [isReadOnly, jobSheetPreparation?.jobSheetStatus, isAllArtworkReady, isApprovalPending]);

  return (
    <>
      <Helmet>
        <title>{`${isReadOnly ? "View" : id ? "Update" : "Create"} Job Sheet Preparation | Parthoffset`}</title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w={"100%"}>
            <FormControl isRequired isInvalid={errors.jobCardNo}>
              <CustomFormLabel>Job Card No.</CustomFormLabel>
              {/* The number is the saved sheet's own: typed once, when the sheet is made */}
              <CustomInput
                placeholder="Enter Job Card No."
                value={jobSheetPreparation?.jobCardNo || ""}
                maxLength={20}
                isReadOnly={isReadOnly || !!id}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.length <= 20) {
                    setErrors((prev) => {
                      const newErrs = { ...prev };
                      delete newErrs.jobCardNo;
                      return newErrs;
                    });
                    setJobSheetPreparation((prev) => ({
                      ...prev,
                      jobCardNo: val,
                    }));

                    if (duplicateJobCardTimeoutRef.current) {
                      clearTimeout(duplicateJobCardTimeoutRef.current);
                    }
                    duplicateJobCardTimeoutRef.current = setTimeout(() => {
                      void checkDuplicateJobCardNo(val);
                    }, 400);
                  }
                }}
                onBlur={(e) => {
                  void checkDuplicateJobCardNo(e.target.value);
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {errors.jobCardNo && (
                <FormErrorMessage>{errors.jobCardNo}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.category}>
              <CustomFormLabel>Category</CustomFormLabel>
              <CustomSelect
                isReadOnly={isReadOnly}
                placeholder="Select Category"
                value={jobSheetPreparation.category || ""}
                onChange={(e) => {
                  const categoryId = e.target.value;
                  if (categoryId && errors.category) {
                    setErrors((prev) => {
                      const newErrs = { ...prev };
                      delete newErrs.category;
                      return newErrs;
                    });
                  }
                  setJobSheetPreparation({
                    ...(jobSheetPreparation || {}),
                    category: categoryId,
                    paperTypes: [],
                    paperTypesLabels: [],
                    paperType: "", // Keep legacy single-value field in sync
                    paperTypeLabel: "",
                    artWork: [], // Clear artwork on category change
                    // The paper was of the old Paper Type: chosen again for the new one
                    paperItemId: "",
                    paperCode: "",
                    jobPaperSize: "",
                    quality: "",
                    mill: "",
                  });
                  setJobPaperSizeDimensions({ length: "", width: "" });
                  setArtWorkDetails([]); // Clear details on category change
                  setSelectedArtWorkBatches([]);
                }}
              >
                {categories?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
                {jobSheetPreparation.category && !categories?.find(c => c._id === jobSheetPreparation.category) && (
                  <option value={jobSheetPreparation.category}>{jobSheetPreparation.categoryLabel || "Unknown Category"}</option>
                )}
              </CustomSelect>
              {errors.category && (
                <FormErrorMessage>{errors.category}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={errors.paperType}>
              <CustomFormLabel>Paper Type</CustomFormLabel>
              <CustomMultiSelect
                isReadOnly={isReadOnly}
                isdisabled={isReadOnly || !jobSheetPreparation.category}
                placeholder="Select Paper Type"
                options={(filteredPaperTypes || []).map((o) => ({
                  value: String(o._id),
                  label: o.name,
                }))}
                value={(() => {
                  if (Array.isArray(jobSheetPreparation.paperTypes) && jobSheetPreparation.paperTypes.length > 0) {
                    return jobSheetPreparation.paperTypes.map((ptId) => String(normalizeId(ptId)));
                  }
                  return jobSheetPreparation.paperType ? [String(normalizeId(jobSheetPreparation.paperType))] : [];
                })()}
                initialLabels={
                  (jobSheetPreparation.paperTypesLabels && jobSheetPreparation.paperTypesLabels.length > 0)
                    ? jobSheetPreparation.paperTypesLabels
                    : (jobSheetPreparation.paperTypeLabel ? [jobSheetPreparation.paperTypeLabel] : [])
                }
                onChange={(selected) => {
                  if (selected.length > 0 && errors.paperType) {
                    setErrors((prev) => {
                      const newErrs = { ...prev };
                      delete newErrs.paperType;
                      return newErrs;
                    });
                  }

                  // Build remaining ID set including grouped variants
                  const remainingGroups = selected
                    .map((id) => (filteredPaperTypes || []).find((p) => (p.allIds || []).includes(String(id))))
                    .filter(Boolean);

                  const remainingPtIdSet = new Set([
                    ...selected.map((id) => String(id)),
                    ...remainingGroups.flatMap((g) => (g.allIds || []).map((x) => String(x))),
                  ]);

                  // Keep already selected artworks whose paperType remains selected
                  const allKnownArtworks = [
                    ...(artWorks || []),
                    ...((jobSheetPreparation.populatedArtWork || [])),
                  ];
                  const currentArtWorkIds = (jobSheetPreparation.artWork || []).map((x) => String(normalizeId(x)));

                  const keptArtWorkIds = selected.length === 0
                    ? []
                    : currentArtWorkIds.filter((awId) => {
                      const awObj = allKnownArtworks.find((a) => String(normalizeId(a?._id)) === awId);
                      if (!awObj) return true; // don't drop due to stale list
                      const awPtId = String(normalizeId(awObj.paperType));
                      return remainingPtIdSet.has(awPtId);
                    });

                  const droppedAny = keptArtWorkIds.length < currentArtWorkIds.length;

                  setJobSheetPreparation((prev) => ({
                    ...prev,
                    paperTypes: selected,
                    paperTypesLabels: selected.map((id) => (filteredPaperTypes || []).find((p) => String(p._id) === String(id))?.name || ""),
                    paperType: selected[0] || "",
                    paperTypeLabel: selected[0] ? ((filteredPaperTypes || []).find((p) => String(p._id) === String(selected[0]))?.name || "") : "",
                    artWork: keptArtWorkIds,
                  }));

                  if (droppedAny) {
                    const keptSet = new Set(keptArtWorkIds);
                    setArtWorkDetails((prev) => (prev || []).filter((d) => keptSet.has(String(normalizeId(d?.artWorkId)))));
                    setSelectedArtWorkBatches((prev) =>
                      (prev || []).filter((b) => keptSet.has(String(normalizeId(b.artWorkId))))
                    );
                  }
                }}
                forceClose={isArtModalOpen}
              />
              {errors.paperType && (
                <FormErrorMessage>{errors.paperType}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={errors.artWork} gridColumn={{ lg: "span 2" }}>
              <CustomFormLabel>Artwork</CustomFormLabel>

              <InputGroup>
                <CustomInput
                  placeholder="Select Artwork"
                  readOnly
                  pr="2rem"
                  cursor={isReadOnly ? "default" : "pointer"}
                  onClick={isReadOnly ? undefined : onArtModalOpen}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      onArtModalOpen();
                    }
                  }}
                  value={
                    (() => {
                      const artCount = Math.max(
                        jobSheetPreparation?.artWork?.length || 0,
                        artWorkDetails?.length || 0
                      );
                      if (artCount === 0) return "";
                      return `${artCount} product${artCount === 1 ? "" : "s"} selected`;
                    })()
                  }
                  isDisabled={artworkFieldDisabled}
                />
                <InputRightElement width="2rem" h="100%">
                  <ArtworkBatchDropdown
                    artWorks={artWorks}
                    selectedArtWorkBatches={selectedArtWorkBatches}
                    onSelectionChange={applyArtworkSelection}
                    isDisabled={artworkFieldDisabled}
                    isReadOnly={isReadOnly}
                  />
                </InputRightElement>
              </InputGroup>
              <CoatingPlatesModal
                isOpen={coatingPlatesOpen}
                onClose={() => setCoatingPlatesOpen(false)}
                coatings={plateCoatings}
                onConfirm={sendCoatingPlates}
                isLoading={approvalLoading === "coating-plate"}
              />
              <ArtworkSelectionModal
                isOpen={isArtModalOpen}
                onClose={onArtModalClose}
                artWorks={artWorks}
                selectedArtWorks={jobSheetPreparation?.artWork || []}
                selectedArtWorkBatches={selectedArtWorkBatches}
                batchWiseSelection
                allCoatings={allCoatings}
                allLaminations={allLaminations}
                allPestings={allPestings}
                allInks={allInks}
                viewOnly={isReadOnly}
                forceShowPaperColumn={(jobSheetPreparation?.paperTypes?.length > 1)}
                onSelect={applyArtworkSelection}
                serverSide={true}
                fetchParams={artworkModalFetchParams}
                pageSize={10}
              />
              {errors.artWork && (
                <FormErrorMessage>{errors.artWork}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl isRequired isInvalid={errors.jobPaperSize}>
              {/* The paper picked from the paper master, by its size (owner 2026-11-11): not a size typed in */}
              <CustomFormLabel>Paper (Job Paper Size, inch)</CustomFormLabel>
              <PaperPicker
                // Its Paper Type's name; a sheet started from an order has only the id (owner 2026-12-02): read from the list
                quality={jobSheetPreparation.paperTypesLabels?.[0] || jobSheetPreparation.paperTypeLabel
                  || paperTypes.find((t) => (jobSheetPreparation.paperTypes || []).map((x) => String(normalizeId(x))).includes(String(normalizeId(t))))?.name}
                gsm={(artWorkDetails || []).map((r) => Number(r.gsm)).find((g) => g > 0)}
                value={jobSheetPreparation.paperItemId}
                code={jobSheetPreparation.paperCode}
                isReadOnly={isReadOnly}
                isDisabled={!jobSheetPreparation.artWork}
                onPick={(paper) => {
                  const size = `${paper.widthIn}x${paper.lengthIn}`;
                  setJobPaperSizeDimensions({ length: String(paper.widthIn), width: String(paper.lengthIn) });
                  setJobSheetPreparation((s) => ({ ...s, paperItemId: paper.id, paperCode: paper.code, jobPaperSize: size, quality: paper.quality, mill: paper.mill, gsm: paper.gsm }));
                  if (errors.jobPaperSize) {
                    setErrors((prevErr) => {
                      const newErrs = { ...prevErr };
                      delete newErrs.jobPaperSize;
                      return newErrs;
                    });
                  }
                }}
              />
              {errors.jobPaperSize && (
                <FormErrorMessage>{errors.jobPaperSize}</FormErrorMessage>
              )}
              {/* The papers are listed by the first row's GSM: a row asking another GSM than the chosen paper is said here
                  (completing the sheet warns too, or stops by the setting production.paper_gsm_match) */}
              {(() => {
                const paperGsm = jobSheetPreparation.paperItemId ? Number(jobSheetPreparation.gsm) || null : null;
                const off = paperGsm ? (artWorkDetails || []).filter((r) => Number(r.gsm) > 0 && Number(r.gsm) !== paperGsm) : [];
                return off.length ? (
                  // A mark, the rows on hover (owner 2026-12-04: no warning text on screens)
                  <Tooltip hasArrow placement="top" label={`${off.map((r) => `${r.orderNo || r.artWorkNo || "A row"} asks ${r.gsm} GSM`).join(", ")}; the paper is ${paperGsm} GSM`}>
                    <Badge colorScheme="orange" fontSize="9px" mt="2px" w="fit-content" cursor="default" data-testid="paper-gsm-mismatch">GSM differs</Badge>
                  </Tooltip>
                ) : null;
              })()}
            </FormControl>
            <FormControl ml={{ lg: "0" }}>
              <CustomFormLabel>Job Paper Size (cm)</CustomFormLabel>
              <HStack align="center" w="100%" spacing={1}>
                <CustomInput
                  placeholder="L"
                  value={
                    jobPaperSizeDimensions.length
                      ? (Number(jobPaperSizeDimensions.length) * 2.54).toFixed(2)
                      : ""
                  }
                  isReadOnly={true}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
                <Box color="#4C585B">x</Box>
                <CustomInput
                  placeholder="B"
                  value={
                    jobPaperSizeDimensions.width
                      ? (Number(jobPaperSizeDimensions.width) * 2.54).toFixed(2)
                      : ""
                  }
                  isReadOnly={true}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
              </HStack>
            </FormControl>
            <FormControl isRequired isInvalid={errors.jobSheetQuantity}>
              <CustomFormLabel>Job Sheet Quantity</CustomFormLabel>
              {/* Worked out from each row's UPS and production (the most sheets any row or batch needs): not typed */}
              <CustomInput
                placeholder="From UPS and production"
                value={jobSheetPreparation.jobSheetQuantity || ""}
                isReadOnly
                type="number"
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                collection={"jobSheetPreparation"}
                objectId={id}
              />
              {errors.jobSheetQuantity && (
                <FormErrorMessage>{errors.jobSheetQuantity}</FormErrorMessage>
              )}
            </FormControl>
            <FormControl>
              <CustomFormLabel>Machine</CustomFormLabel>
              <CustomSelect
                isReadOnly={isReadOnly}
                aria-label="Machine"
                value={jobSheetPreparation.machineName || ""}
                onChange={(e) => setJobSheetPreparation((prev) => ({ ...prev, machineName: e.target.value }))}
              >
                <option value="">Select Machine</option>
                {/* A saved machine stays on show, even one no longer listed */}
                {[...new Set([...(jobSheetPreparation.machineName ? [jobSheetPreparation.machineName] : []), ...presses])].map((name) => <option key={name} value={name}>{name}</option>)}
              </CustomSelect>
            </FormControl>
            {/* The sheet's paper cut and wastage (the Job Card starts with them) */}
            <FormControl isInvalid={!!errors.paperCut}>
              <CustomFormLabel>Paper Cut</CustomFormLabel>
              <CustomInput
                placeholder="1"
                type="number"
                value={jobSheetPreparation.paperCut ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/[^0-9]/.test(val)) return;
                  setErrors((prev) => { const next = { ...prev }; delete next.paperCut; return next; });
                  setJobSheetPreparation((prev) => ({ ...prev, paperCut: val === "" ? "" : Number(val) }));
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {errors.paperCut && <FormErrorMessage>{errors.paperCut}</FormErrorMessage>}
            </FormControl>
            <FormControl isInvalid={!!errors.wastage}>
              <CustomFormLabel>Wastage (sheets)</CustomFormLabel>
              <CustomInput
                placeholder="0"
                type="number"
                value={jobSheetPreparation.wastage ?? ""}
                isReadOnly={isReadOnly}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/[^0-9]/.test(val)) return;
                  setErrors((prev) => { const next = { ...prev }; delete next.wastage; return next; });
                  setJobSheetPreparation((prev) => ({ ...prev, wastage: val === "" ? "" : Number(val) }));
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {errors.wastage && <FormErrorMessage>{errors.wastage}</FormErrorMessage>}
            </FormControl>
            {id && (
              <FormControl isInvalid={!isReadOnly && (hasJobSheetStatusConflict || !!errors.jobSheetStatus)}>
                <CustomFormLabel>Job Sheet Status</CustomFormLabel>
                <CustomSelect
                  isReadOnly={isReadOnly}
                  // placeholder="Select Job Sheet Status"
                  value={jobSheetPreparation.jobSheetStatus || "pending"}
                  onChange={(e) => {
                    const value = e.target.value;

                    if (value === "complete") {
                      if (!isAllArtworkReady || isApprovalPending) {
                        setErrors((prev) => ({ ...prev, jobSheetStatus: "Cannot mark Complete: all artworks must be approved." }));
                        return;
                      }
                    }

                    if (errors.jobSheetStatus) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next.jobSheetStatus;
                        return next;
                      });
                    }

                    setJobSheetPreparation((prev) => ({
                      ...prev,
                      jobSheetStatus: value,
                      status: value === "pending" ? 1 : prev.status,
                    }));
                  }}
                  style={
                    !isReadOnly && (hasJobSheetStatusConflict || errors.jobSheetStatus)
                      ? { borderColor: "var(--chakra-colors-red-500)", borderWidth: "1.5px" }
                      : undefined
                  }
                >
                  <option value="pending">Pending</option>
                  <option value="complete" disabled={!isReadOnly && (!isAllArtworkReady || isApprovalPending)}>
                    Complete {(!isReadOnly && (!isAllArtworkReady || isApprovalPending)) ? "(all artworks must be approved)" : ""}
                  </option>
                </CustomSelect>
                {!isReadOnly && (hasJobSheetStatusConflict || errors.jobSheetStatus) && (
                  <FormErrorMessage style={{ fontSize: "0.7rem", lineHeight: 1.3 }}>
                    {errors.jobSheetStatus ||
                      (pendingArtworks.length > 0
                        ? `Cannot mark Complete — pending: ${pendingArtworks.slice(0, 3).join(", ")}${pendingArtworks.length > 3 ? ` and ${pendingArtworks.length - 3} more` : ""}`
                        : "Cannot mark Complete — some artworks are still pending or awaiting final approval.")}
                  </FormErrorMessage>
                )}
              </FormControl>
            )}
            {/* The front and back images on the left, the ink calculator's result on the right */}
            <Flex gridColumn={{ base: "span 2", md: "1 / -1" }} direction={{ base: "column", lg: "row" }} gap={6} align="flex-start">
            <HStack flexShrink={0} spacing={10} align="flex-start">
              {/* Front PDF */}
              <FormControl w="auto" isRequired isInvalid={!!errors.frontImage}>
                <CustomFormLabel whiteSpace="nowrap">Front PDF</CustomFormLabel>
                <HStack spacing={2} align="center">
                  <Box
                    w="80px"
                    h="60px"
                    border="1px solid #CBD5E0"
                    borderRadius="md"
                    overflow="hidden"
                    title={hasValidImage(jobSheetPreparation?.frontImage) ? ((id || isReadOnly) ? "Click to preview and print" : "Click to preview") : "No image uploaded"}
                    cursor={hasValidImage(jobSheetPreparation?.frontImage) ? "pointer" : "not-allowed"}
                    onClick={hasValidImage(jobSheetPreparation?.frontImage) ? () => openJobSheetImageWithDetails(jobSheetPreparation?.frontImage, "Front Image") : undefined}
                    bg="gray.50"
                    opacity={hasValidImage(jobSheetPreparation?.frontImage) ? 1 : 0.5}
                  >
                    <Image
                      src={getImageSrc(jobSheetPreparation?.frontImage)}
                      fallbackSrc={noImage}
                      alt="Front Image"
                      objectFit="cover"
                      w="100%"
                      h="100%"
                    />
                  </Box>
                  {!isReadOnly && (
                    <HStack spacing={1}>
                      <Button
                        size="xs"
                        onClick={() => frontImageInputRef.current?.click()}
                        colorScheme="blue"
                        variant="outline"
                        fontSize="0.75rem"
                        p={2}
                        height="1.5rem"
                      >
                        {jobSheetPreparation?.frontImage ? "Change" : "Upload"}
                      </Button>
                      {jobSheetPreparation?.frontImage && (
                        <IconButton
                          aria-label="Remove"
                          icon={<DeleteIcon />}
                          size="xs"
                          colorScheme="red"
                          variant="ghost"
                          h="1.5rem"
                          minW="1.5rem"
                          onClick={() => {
                            setJobSheetPreparation({ ...jobSheetPreparation, frontImage: "", frontInkReading: null });
                            if (frontImageInputRef.current) frontImageInputRef.current.value = "";
                          }}
                        />
                      )}
                    </HStack>
                  )}
                </HStack>
                <Text fontSize="10px" color="gray.500" mt={1}>
                  PDF only.
                </Text>
                {errors.frontImage && (
                  <FormErrorMessage fontSize="xs">{errors.frontImage}</FormErrorMessage>
                )}
                <Input
                  id="front"
                  ref={frontImageInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  display="none"
                  onChange={async (e) => {
                    const file = e.target.files[0];
                    e.target.value = null;
                    if (file) await readJobPdf("front", file);
                  }}
                />
              </FormControl>

              {/* Back PDF: only for a job printed on the back (owner 2026-12-04); one kept from before the SOB changed shows
                  only to be removed */}
              {(hasAnyBackProcess || !!jobSheetPreparation?.backImage) && (
              <FormControl w="auto" isRequired={hasAnyBackProcess} isInvalid={!!errors.backImage}>
                <CustomFormLabel whiteSpace="nowrap">Back PDF</CustomFormLabel>
                <HStack spacing={2} align="center">
                  <Box
                    w="80px"
                    h="60px"
                    border="1px solid #CBD5E0"
                    borderRadius="md"
                    overflow="hidden"
                    title={hasValidImage(jobSheetPreparation?.backImage) ? ((id || isReadOnly) ? "Click to preview and print" : "Click to preview") : "No image uploaded"}
                    cursor={hasValidImage(jobSheetPreparation?.backImage) ? "pointer" : "not-allowed"}
                    onClick={hasValidImage(jobSheetPreparation?.backImage) ? () => openJobSheetImageWithDetails(jobSheetPreparation?.backImage, "Back Image") : undefined}
                    bg="gray.50"
                    opacity={hasValidImage(jobSheetPreparation?.backImage) ? 1 : 0.5}
                  >
                    <Image
                      src={getImageSrc(jobSheetPreparation?.backImage)}
                      fallbackSrc={noImage}
                      alt="Back Image"
                      objectFit="cover"
                      w="100%"
                      h="100%"
                    />
                  </Box>
                  {!isReadOnly && (
                    <HStack spacing={1}>
                      {hasAnyBackProcess && (
                      <Button
                        size="xs"
                        onClick={() => backImageInputRef.current?.click()}
                        colorScheme="blue"
                        variant="outline"
                        fontSize="0.75rem"
                        p={2}
                        height="1.5rem"
                      >
                        {jobSheetPreparation?.backImage ? "Change" : "Upload"}
                      </Button>
                      )}
                      {jobSheetPreparation?.backImage && (
                        <IconButton
                          aria-label="Remove"
                          icon={<DeleteIcon />}
                          size="xs"
                          colorScheme="red"
                          variant="ghost"
                          h="1.5rem"
                          minW="1.5rem"
                          onClick={() => {
                            setJobSheetPreparation({ ...jobSheetPreparation, backImage: "", backInkReading: null });
                            if (backImageInputRef.current) backImageInputRef.current.value = "";
                          }}
                        />
                      )}
                    </HStack>
                  )}
                </HStack>
                <Text fontSize="10px" color="gray.500" mt={1}>
                  PDF only.
                </Text>
                {errors.backImage && (
                  <FormErrorMessage fontSize="xs">{errors.backImage}</FormErrorMessage>
                )}
                <Input
                  id="back"
                  ref={backImageInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  display="none"
                  onChange={async (e) => {
                    const file = e.target.files[0];
                    e.target.value = null;
                    if (file) await readJobPdf("back", file);
                  }}
                />
              </FormControl>
              )}
            </HStack>
            <InkCalculatorPanel
              readings={{ frontInkReading: jobSheetPreparation.frontInkReading, backInkReading: jobSheetPreparation.backInkReading }}
              busy={inkBusy}
              errors={inkErrors}
              sheets={jobSheetPreparation.jobSheetQuantity}
              wastage={jobSheetPreparation.wastage}
              quality={jobSheetPreparation.quality || jobSheetPreparation.paperTypesLabels?.[0] || jobSheetPreparation.paperTypeLabel}
              paperItemId={jobSheetPreparation.paperItemId}
              plantId={jobSheetPreparation.plantId}
              pantones={jobPantones}
              rows={artWorkDetails}
            />
            <FinishCalculatorPanel
              readings={{ frontInkReading: jobSheetPreparation.frontInkReading, backInkReading: jobSheetPreparation.backInkReading }}
              sheets={jobSheetPreparation.jobSheetQuantity}
              wastage={jobSheetPreparation.wastage}
              paperItemId={jobSheetPreparation.paperItemId}
              paperCut={jobSheetPreparation.paperCut}
              plantId={jobSheetPreparation.plantId}
              rows={artWorkDetails}
            />
            </Flex>
            {id && (
              <CreatedInfoFields
                createdAt={jobSheetPreparation.createdAt}
                createdBy={jobSheetPreparation.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>
        <Box
          className="show-scrollbar"
          w="100%"
          mt={8}
          pb={4}
          sx={{
            "&::-webkit-scrollbar": {
              height: "12px",
              display: "block !important",
            },
            "&::-webkit-scrollbar-track": {
              background: "#EDF2F7",
              borderRadius: "10px",
            },
            "&::-webkit-scrollbar-thumb": {
              background: "#4A5568 !important",
              borderRadius: "10px",
              border: "2px solid #EDF2F7",
            },
            "&::-webkit-scrollbar-thumb:hover": {
              background: "#2D3748 !important",
            },
          }}
        >
          <Table size="sm" borderRadius="md" style={{ width: "100%", minWidth: "max-content", tableLayout: "auto" }}>
            <Thead>
              <Tr>
                <Th {...compactThStyle}>
                  Artwork<br />No.
                </Th>
                <Th {...compactThStyle}>
                  SOB<br />No.
                </Th>
                <Th {...compactThStyle}>
                  Product Name
                </Th>
                <Th {...compactThStyle}>
                  Paper
                </Th>
                {hasAnyBoxStyle && (
                  <Th {...compactThStyle}>
                    Box<br />Style
                  </Th>
                )}
                {hasAnyNvz && (
                  <Th {...compactThStyle}>
                    NVZ
                  </Th>
                )}
                <Th {...compactThStyle} style={{ width: "40px", minWidth: "40px", maxWidth: "40px" }}>
                  GSM
                </Th>
                <Th {...compactThStyle}>
                  PO<br />No.
                </Th>
                <Th {...compactThStyle} style={{ width: "50px", minWidth: "50px", maxWidth: "50px" }}>
                  Ups
                </Th>
                <Th {...compactThStyle}>
                  Batch<br />No.
                </Th>
                <Th {...compactThStyle} style={{ width: "95px", minWidth: "95px", maxWidth: "110px" }}>
                  Order<br />Qty
                </Th>
                <Th {...compactThStyle} style={{ width: "100px", minWidth: "100px", maxWidth: "100px" }}>
                  Production<br />Quantity
                </Th>

                {permission?.some(p => p.startsWith("pendingQty_") || p.startsWith("pendingQtyReportUpdated_")) && (
                  <Th {...compactThStyle} title="- = Pending (needs more production), + = Exceeded (over-produced)">
                    Pend/<br />Exceed
                  </Th>
                )}

                {visibleColumns.printingFront && (
                  <Th {...compactThStyle}>
                    Printing<br />Front
                  </Th>
                )}
                {visibleColumns.frontPantoneInkCode && (
                  <Th {...compactThStyle}>
                    Front Pantone<br />ink-code
                  </Th>
                )}
                {visibleColumns.printingBack && (
                  <Th {...compactThStyle}>
                    Printing<br />Back
                  </Th>
                )}
                {visibleColumns.backPantoneInkCode && (
                  <Th {...compactThStyle}>
                    Back Pantone<br />ink-code
                  </Th>
                )}
                {visibleColumns.frontCoating && (
                  <Th {...compactThStyle}>
                    Front<br />Coating
                  </Th>
                )}
                {visibleColumns.backCoating && (
                  <Th {...compactThStyle}>
                    Back<br />Coating
                  </Th>
                )}
                {visibleColumns.frontLamination && (
                  <Th {...compactThStyle}>
                    Front<br />Lamination
                  </Th>
                )}
                {visibleColumns.backLamination && (
                  <Th {...compactThStyle}>
                    Back<br />Lamination
                  </Th>
                )}
                {visibleColumns.frontUv && (
                  <Th {...compactThStyle}>
                    Front<br />UV
                  </Th>
                )}
                {visibleColumns.backUv && (
                  <Th {...compactThStyle}>
                    Back<br />UV
                  </Th>
                )}
                {visibleColumns.frontFoils && (
                  <Th {...compactThStyle}>
                    Front<br />Foils
                  </Th>
                )}
                {visibleColumns.backFoils && (
                  <Th {...compactThStyle}>
                    Back<br />Foils
                  </Th>
                )}
                {visibleColumns.dieCut && (
                  <Th {...compactThStyle}>
                    Die<br />Cut
                  </Th>
                )}
                {visibleColumns.emboss && (
                  <Th {...compactThStyle}>
                    Emboss
                  </Th>
                )}
                {visibleColumns.pesting && (
                  <Th {...compactThStyle}>
                    Pesting
                  </Th>
                )}
                {visibleColumns.backToBackPesting && (
                  <Th {...compactThStyle}>
                    B2B<br />Pesting
                  </Th>
                )}
                {visibleColumns.windowPesting && (
                  <Th {...compactThStyle}>
                    Window<br />Pesting
                  </Th>
                )}
                {visibleColumns.cutting && (
                  <Th {...compactThStyle}>
                    Cutting
                  </Th>
                )}
                {visibleColumns.folding && (
                  <Th {...compactThStyle}>
                    Folding
                  </Th>
                )}
                {visibleColumns.binding && (
                  <Th {...compactThStyle}>
                    Binding
                  </Th>
                )}
                <Th {...compactThStyle}>
                  Artwork<br />Status
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {artWorkDetails?.map((row, index) => (
                <Tr key={index}>
                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField value={row.artWorkNo || "-"} />
                  </Td>
                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField value={row.sobNo || "-"} />
                  </Td>
                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField value={row.productName || "-"} minW="80px" maxW="300px" whiteSpace="nowrap" />
                  </Td>
                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField
                      value={
                        getCleanPaperName(row.paper) ||
                        (jobSheetPreparation?.paperTypesLabels && jobSheetPreparation.paperTypesLabels[index]) ||
                        jobSheetPreparation?.paperTypeLabel ||
                        (jobSheetPreparation?.paperTypesLabels && jobSheetPreparation.paperTypesLabels[0]) ||
                        "-"
                      }
                      minW="60px"
                    />
                  </Td>
                  {hasAnyBoxStyle && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={row.boxStyle || "-"} minW="60px" maxW="150px" />
                    </Td>
                  )}
                  {hasAnyNvz && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const values = getRelevantNvzList(row?.nvz, row?.otherNvz);
                        return values.length > 0 ? values.join(", ") : "-";
                      })()} minW="60px" maxW="150px" />
                    </Td>
                  )}
                  <Td {...compactTdStyle} style={{ width: "40px", minWidth: "40px", maxWidth: "40px" }}>
                    <CompactReadOnlyField value={row.gsm} minW="30px" maxW="40px" />
                  </Td>
                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField value={row.poNo || ""} minW="60px" maxW="150px" />
                  </Td>
                  {/* UPS */}
                  <Td {...compactTdStyle} style={{ width: "50px", minWidth: "50px", maxWidth: "50px" }}>
                    {Array.isArray(row.artWorkBatches) &&
                      row.artWorkBatches.length > 0 ? (
                      <Box>
                        {row.artWorkBatches.map((batch, bIndex) => (
                          <Box key={bIndex} mb={1}>
                            <CustomInput
                              type="number"
                              value={batch.ups !== undefined && batch.ups !== null && batch.ups !== "-" ? batch.ups : ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (/[^0-9]/.test(val)) return;
                                if (val.length <= 5) {
                                  const updatedValue = val === "" ? "" : Number(val);
                                  const newDetails = [...artWorkDetails];
                                  newDetails[index].artWorkBatches[bIndex].ups = updatedValue;
                                  setArtWorkDetails(newDetails);
                                  if (errors[`ups_${index}_${bIndex}`]) {
                                    setErrors((prev) => {
                                      const newErrs = { ...prev };
                                      delete newErrs[`ups_${index}_${bIndex}`];
                                      return newErrs;
                                    });
                                  }
                                }
                              }}
                              isReadOnly={isReadOnly}
                              {...getCompactInputStyles(true, !!errors[`ups_${index}_${bIndex}`])}
                              collection="jobSheetPreparation"
                              objectId={id}
                              minW="46px"
                              w="100%"
                              maxW="50px"
                            />
                            {errors[`ups_${index}_${bIndex}`] && (
                              <Text color="red.500" fontSize="10px" mt={1} maxW="70px" whiteSpace="normal" lineHeight="1">
                                {errors[`ups_${index}_${bIndex}`]}
                              </Text>
                            )}
                          </Box>
                        ))}
                      </Box>
                    ) : (
                      <Box>
                        <CustomInput
                          type="number"
                          value={row.ups !== undefined && row.ups !== null && row.ups !== "-" ? row.ups : ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (/[^0-9]/.test(val)) return;
                            if (val.length <= 5) {
                              const updatedValue = val === "" ? "" : Number(val);
                              const newDetails = [...artWorkDetails];
                              newDetails[index].ups = updatedValue;
                              setArtWorkDetails(newDetails);
                              if (errors[`ups_${index}`]) {
                                setErrors((prev) => {
                                  const newErrs = { ...prev };
                                  delete newErrs[`ups_${index}`];
                                  return newErrs;
                                });
                              }
                            }
                          }}
                          isReadOnly={isReadOnly}
                          {...getCompactInputStyles(true, !!errors[`ups_${index}`])}
                          collection="jobSheetPreparation"
                          objectId={id}
                          minW="46px"
                          w="100%"
                          maxW="50px"
                        />
                        {errors[`ups_${index}`] && (
                          <Text color="red.500" fontSize="10px" mt={1} maxW="70px" whiteSpace="normal" lineHeight="1">
                            {errors[`ups_${index}`]}
                          </Text>
                        )}
                      </Box>
                    )}
                  </Td>

                  {/* Batch No. */}
                  <Td {...compactTdStyle}>
                    {Array.isArray(row.artWorkBatches) &&
                      row.artWorkBatches.length > 0 ? (
                      <>
                        {row.artWorkBatches.map((batch, bIndex) => {
                          const hasBatch = !!batch.batchName;
                          return (
                            <Box key={bIndex} mb={1}>
                              <CompactReadOnlyField
                                value={hasBatch ? batch.batchName : "-"}
                                bg={!hasBatch ? "gray.200" : "transparent"}
                                border={!hasBatch ? "1px solid #A0AEC0" : "1px solid #CBD5E0"}
                                color={!hasBatch ? "gray.500" : "inherit"}
                                minW="100px"
                                textAlign="left"
                              />
                            </Box>
                          )
                        })}
                      </>
                    ) : (
                      <CompactReadOnlyField
                        value="-"
                        bg="gray.200"
                        border="1px solid #A0AEC0"
                        color="gray.500"
                        minW="100px"
                        textAlign="left"
                      />
                    )}
                  </Td>

                  {/* Total Qty / Order Qty */}
                  <Td {...compactTdStyle} style={{ width: "95px", minWidth: "95px", maxWidth: "110px" }}>
                    {Array.isArray(row.artWorkBatches) &&
                      row.artWorkBatches.length > 0 ? (
                      <>
                        {row.artWorkBatches.map((batch, bIndex) => {
                          const info = pendingTextOf(batch, row);
                          return (
                            <Box key={bIndex} mb={1}>
                              <Text fontSize="0.75rem" fontWeight="600" color="gray.800" lineHeight="1.2">
                                {info.oQty || "-"}
                              </Text>
                              {info.text && (
                                <Text fontSize="10px" color="orange.600" fontWeight="bold" lineHeight="1" mt="2px">
                                  {info.text}
                                </Text>
                              )}
                            </Box>
                          );
                        })}
                      </>
                    ) : (
                      (() => {
                        const info = pendingTextOf(row);
                        return (
                          <Box>
                            <Text fontSize="0.75rem" fontWeight="600" color="gray.800" lineHeight="1.2">
                              {info.oQty || "-"}
                            </Text>
                            {info.text && (
                              <Text fontSize="10px" color="orange.600" fontWeight="bold" lineHeight="1" mt="2px">
                                {info.text}
                              </Text>
                            )}
                          </Box>
                        );
                      })()
                    )}
                  </Td>

                  {/* Production Quantity */}
                  <Td {...compactTdStyle} style={{ width: "100px", minWidth: "100px", maxWidth: "100px" }}>
                    {Array.isArray(row.artWorkBatches) &&
                      row.artWorkBatches.length > 0 ? (
                      <Box>
                        {row.artWorkBatches.map((batch, bIndex) => (
                          <Box key={bIndex} mb={1}>
                            <CustomInput
                              value={batch.productionQty !== undefined && batch.productionQty !== null ? batch.productionQty : ""}
                              type="number"
                              minW="90px"
                              w="90px"
                              {...getCompactInputStyles(true, !!errors[`productionQty_${index}_${bIndex}`])}
                              onFocus={(e) => {
                                if (Number(e.target.value) === 0) {
                                  handleInputChange(index, bIndex, "productionQty", "");
                                }
                              }}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (/[^0-9]/.test(val)) return;
                                const numVal = Number(val);
                                const limit = productionLimitOf(batch, Number(batch.orderQty ?? batch.totalQuantity ?? batch.qty ?? batch.orderQuantity ?? 0));

                                if (limit && numVal > limit.max) {
                                  setErrors((prev) => ({
                                    ...prev,
                                    [`productionQty_${index}_${bIndex}`]: limit.message
                                  }));
                                  return; // Prevent entering
                                }
                                handleInputChange(index, bIndex, "productionQty", val);

                                if (errors[`productionQty_${index}_${bIndex}`]) {
                                  setErrors((prev) => {
                                    const newErrs = { ...prev };
                                    delete newErrs[`productionQty_${index}_${bIndex}`];
                                    return newErrs;
                                  });
                                }
                              }}
                              collection="jobSheetPreparation"
                              objectId={id}
                              isReadOnly={isReadOnly}
                            />
                            {errors[`productionQty_${index}_${bIndex}`] && (
                              <Text color="red.500" fontSize="10px" mt={1} maxW="110px" whiteSpace="normal" lineHeight="1">
                                {errors[`productionQty_${index}_${bIndex}`]}
                              </Text>
                            )}
                          </Box>
                        ))}
                      </Box>
                    ) : (
                      <Box>
                        <CustomInput
                          value={row.productionQty !== undefined && row.productionQty !== null ? row.productionQty : ""}
                          type="number"
                          minW="90px"
                          w="90px"
                          onFocus={(e) => {
                            if (Number(e.target.value) === 0) {
                              const newDetails = [...artWorkDetails];
                              newDetails[index].productionQty = "";
                              setArtWorkDetails(newDetails);
                            }
                          }}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (/[^0-9]/.test(val)) return;
                            const numVal = Number(val);
                            const limit = productionLimitOf(row, Number(row.orderQuantity || row.totalQuantity || row.orderQty || row.originalQty || 0));

                            if (limit && numVal > limit.max) {
                              setErrors((prev) => ({
                                ...prev,
                                [`productionQty_${index}`]: limit.message
                              }));
                              return; // Prevent entering
                            }
                            const updatedValue = val === "" ? "" : Number(val);
                            const newDetails = [...artWorkDetails];
                            newDetails[index].productionQty = updatedValue;
                            setArtWorkDetails(newDetails);

                            if (errors[`productionQty_${index}`]) {
                              setErrors((prev) => {
                                const newErrs = { ...prev };
                                delete newErrs[`productionQty_${index}`];
                                return newErrs;
                              });
                            }
                          }}
                          collection="jobSheetPreparation"
                          objectId={id}
                          {...getCompactInputStyles(true, !!errors[`productionQty_${index}`])}
                          isReadOnly={isReadOnly}
                        />
                        {errors[`productionQty_${index}`] && (
                          <Text color="red.500" fontSize="10px" mt={1} maxW="110px" whiteSpace="normal" lineHeight="1">
                            {errors[`productionQty_${index}`]}
                          </Text>
                        )}
                      </Box>
                    )}
                  </Td>

                  {/* Pending/Exceed Quantity (- = pending, + = exceeded) */}
                  {permission?.some(p => p.startsWith("pendingQty_") || p.startsWith("pendingQtyReportUpdated_")) && (
                    <Td {...compactTdStyle}>
                      {Array.isArray(row.artWorkBatches) &&
                        row.artWorkBatches.length > 0 ? (
                        <>
                          {row.artWorkBatches.map((batch, bIndex) => {
                            const oQty = Number(batch.orderQty ?? batch.totalQuantity ?? batch.qty ?? batch.orderQuantity ?? 0);
                            const pQty = Number(batch.pendingQty ?? batch.remainingPendingQty ?? 0);
                            const hasPending = !batch.pendingQtyManuallyClosed && pQty > 0 && pQty < oQty;
                            const baseQty = hasPending ? pQty : oQty;
                            const result = formatPendingExceedQty(
                              baseQty,
                              batch.productionQty || 0
                            );
                            return (
                              <Box key={bIndex} mb={1}>
                                <Text
                                  fontWeight="bold"
                                  color={result.color}
                                  fontSize="0.75rem"
                                  textAlign="center"
                                  minW="80px"
                                  p={1}
                                  bg={result.value > 0 ? "red.50" : result.value < 0 ? "green.50" : "gray.50"}
                                  borderRadius="md"
                                >
                                  {result.display}
                                </Text>
                              </Box>
                            );
                          })}
                        </>
                      ) : (
                        (() => {
                          const oQty = Number(row.orderQty ?? row.orderQuantity ?? row.totalQuantity ?? row.originalQty ?? 0);
                          const pQty = Number(row.pendingQty ?? row.remainingPendingQty ?? 0);
                          const hasPending = !row.pendingQtyManuallyClosed && pQty > 0 && pQty < oQty;
                          const baseQty = hasPending ? pQty : oQty;
                          const result = formatPendingExceedQty(
                            baseQty,
                            row.productionQty || 0
                          );
                          return (
                            <Text
                              fontWeight="bold"
                              color={result.color}
                              fontSize="0.75rem"
                              textAlign="center"
                              minW="80px"
                              p={1}
                              bg={result.value > 0 ? "red.50" : result.value < 0 ? "green.50" : "gray.50"}
                              borderRadius="md"
                            >
                              {result.display}
                            </Text>
                          );
                        })()
                      )}
                    </Td>
                  )}

                  {visibleColumns.printingFront && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const normalColors = Object.entries(row?.printingFrontSide?.colors || {})
                          .filter(([key, val]) => val === true && key !== "pantone")
                          .map(([color]) => color.toUpperCase());
                        return normalColors.join(", ") || "-";
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.frontPantoneInkCode && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const pantoneColors = resolveInkIds(row?.frontPantoneInkCode)
                          .map((ink) => ink?.materialName || ink?.PANTONENAME || ink?.name)
                          .filter(Boolean);
                        return pantoneColors.join(", ") || "-";
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.printingBack && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const normalColors = Object.entries(row?.printingBackSide?.colors || {})
                          .filter(([key, val]) => val === true && key !== "pantone")
                          .map(([color]) => color.toUpperCase());
                        return normalColors.join(", ") || "-";
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.backPantoneInkCode && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const pantoneColors = resolveInkIds(row?.backPantoneInkCode)
                          .map((ink) => ink?.materialName || ink?.PANTONENAME || ink?.name)
                          .filter(Boolean);
                        return pantoneColors.join(", ") || "-";
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.frontCoating && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={
                        (resolveCoatingIds(row?.frontCoating) || [])
                          .map((coating) => coating?.name)
                          .filter(hasData)
                          .join(", ") || "-"
                      } />
                    </Td>
                  )}

                  {visibleColumns.backCoating && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={
                        (resolveCoatingIds(row?.backCoating) || [])
                          .map((coating) => coating?.name)
                          .filter(hasData)
                          .join(", ") || "-"
                      } />
                    </Td>
                  )}
                  {visibleColumns.frontLamination && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.frontLamination) ? row?.frontLamination : "-"} />
                    </Td>
                  )}
                  {visibleColumns.backLamination && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.backLamination) ? row?.backLamination : "-"} />
                    </Td>
                  )}
                  {visibleColumns.frontUv && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.frontUv) ? row?.frontUv : "-"} />
                    </Td>
                  )}

                  {visibleColumns.backUv && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.backUv) ? row?.backUv : "-"} />
                    </Td>
                  )}

                  {visibleColumns.frontFoils && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const val = row?.frontFoils;
                        if (!val || val === "-" || String(val).toLowerCase() === "no") return "-";
                        if (String(val).toLowerCase() === "yes") return row?.frontFoilsDetails || "Yes";
                        return val;
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.backFoils && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={(() => {
                        const val = row?.backFoils;
                        if (!val || val === "-" || String(val).toLowerCase() === "no") return "-";
                        if (String(val).toLowerCase() === "yes") return row?.backFoilsDetails || "Yes";
                        return val;
                      })()} />
                    </Td>
                  )}

                  {visibleColumns.dieCut && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.dieCut) ? row?.dieCut : "-"} />
                    </Td>
                  )}

                  {visibleColumns.emboss && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.emboss) ? row?.emboss : "-"} />
                    </Td>
                  )}

                  {visibleColumns.pesting && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.pesting) ? row?.pesting : "-"} whiteSpace="nowrap" />
                    </Td>
                  )}

                  {visibleColumns.backToBackPesting && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.backToBackPesting) ? row?.backToBackPesting : "-"} />
                    </Td>
                  )}

                  {visibleColumns.windowPesting && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.windowPesting) ? row?.windowPesting : "-"} />
                    </Td>
                  )}

                  {visibleColumns.cutting && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.cutting) ? row?.cutting : "-"} />
                    </Td>
                  )}

                  {visibleColumns.folding && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.folding) ? row?.folding : "-"} />
                    </Td>
                  )}

                  {visibleColumns.binding && (
                    <Td {...compactTdStyle}>
                      <CompactReadOnlyField value={hasData(row?.binding) ? row?.binding : "-"} />
                    </Td>
                  )}

                  <Td {...compactTdStyle}>
                    <CompactReadOnlyField value={(() => {
                      const status = row?.artWorkStatus || "Pending";
                      if (status === "approval_pending") return "Approval Pending";
                      if (status === "client_review") return "Approval Pending";
                      if (status === "correction_required") return "Correction Required";
                      return status.charAt(0).toUpperCase() + status.slice(1);
                    })()} color={["approved"].includes(row?.artWorkStatus?.toLowerCase()) ? "green" : "orange"} />
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>


        <Box overflowX="auto" maxW="fit-content" mt={6}>
          <Table size="md" variant="simple" border="1px solid #4C585B">
            <Thead>
              <Tr>
                <Th border="1px solid #4C585B" whiteSpace="normal" maxW="70px" lineHeight="1.2" fontSize="0.75rem" color="black" textAlign="center">
                  Total UPS
                </Th>
                <Th border="1px solid #4C585B" whiteSpace="normal" maxW="100px" lineHeight="1.2" fontSize="0.75rem" color="black" textAlign="center">
                  Total Order Quantity
                </Th>
                <Th border="1px solid #4C585B" whiteSpace="normal" maxW="110px" lineHeight="1.2" fontSize="0.75rem" color="black" textAlign="center">
                  Total Production Quantity
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              <Tr>
                <Td border="1px solid #4C585B" p={1}>
                  <CustomInput
                    value={totalUps || 0}
                    readOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center", border: "none" }}
                  />
                </Td>
                <Td border="1px solid #4C585B" p={1}>
                  <CustomInput
                    value={totalOrderQty ? totalOrderQty.toLocaleString() : 0}
                    readOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center", border: "none" }}
                  />
                </Td>
                <Td border="1px solid #4C585B" p={1}>
                  <CustomInput
                    value={totalProductionQty ? totalProductionQty.toLocaleString() : 0}
                    readOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center", border: "none" }}
                  />
                </Td>
              </Tr>
            </Tbody>
          </Table>
        </Box>

        {isReadOnly && isCompleteStatus(jobSheetPreparation.jobSheetStatus) && (
          <Box mt={6} overflowX="auto">
            <Table variant="simple" size="sm" style={{ borderCollapse: "collapse", width: "100%" }}>
              <Thead>
                <Tr>
                  {artWorkDetails.some(row => row.frontFoils === "yes" || row.backFoils === "yes") && (
                    <Th textAlign="center" fontSize="xs" fontWeight="semibold" color="gray.600" border="1px solid" borderColor="black" px={4} py={3} whiteSpace="normal" maxW="70px" lineHeight="1.2">Foils</Th>
                  )}
                  {artWorkDetails.some(row => hasData(row?.emboss)) && (
                    <Th textAlign="center" fontSize="xs" fontWeight="semibold" color="gray.600" border="1px solid" borderColor="black" px={4} py={3} whiteSpace="normal" maxW="70px" lineHeight="1.2">Emboss</Th>
                  )}
                  {artWorkDetails.some(row => row.dieCut === "yes") && (
                    <Th textAlign="center" fontSize="xs" fontWeight="semibold" color="gray.600" border="1px solid" borderColor="black" px={4} py={3} whiteSpace="normal" maxW="90px" lineHeight="1.2">Die Drawing</Th>
                  )}
                  {artWorkDetails.some(row => {
                    const hasFront = Object.values(row.printingFrontSide?.colors || {}).some(v => v === true) || (row.frontPantoneInkCode && row.frontPantoneInkCode.length > 0);
                    const hasBack = Object.values(row.printingBackSide?.colors || {}).some(v => v === true) || (row.backPantoneInkCode && row.backPantoneInkCode.length > 0);
                    return hasFront || hasBack;
                  }) && (
                      <Th textAlign="center" fontSize="xs" fontWeight="semibold" color="gray.600" border="1px solid" borderColor="black" px={4} py={3} whiteSpace="normal" maxW="90px" lineHeight="1.2">Printing Plate</Th>
                    )}
                  {artWorkDetails.some(row => {
                    // Owner 2026-11-21: a coating whose master says it needs its own plate, never its name
                    return [...(resolveCoatingIds(row.frontCoating) || []), ...(resolveCoatingIds(row.backCoating) || [])].some((c) => coatingNeedsPlate(allCoatings, c));
                  }) && (
                      <Th textAlign="center" fontSize="xs" fontWeight="semibold" color="gray.600" border="1px solid" borderColor="black" px={4} py={3} whiteSpace="normal" maxW="90px" lineHeight="1.2">Coating Plate</Th>
                    )}
                </Tr>
              </Thead>
              <Tbody>
                <Tr>
                  {artWorkDetails.some(row => row.frontFoils === "yes" || row.backFoils === "yes") && (
                    <Td textAlign="center" border="1px solid" borderColor="black" px={4} py={3}>
                      {jobSheetPreparation.isFoilsSent ? (
                        <Text fontSize="xs" color="green.600" fontWeight="semibold">✓ Ready to Send</Text>
                      ) : (
                        <Button size="xs" colorScheme="green" onClick={() => handleSendToProcessApproval("foils")} isLoading={approvalLoading === "foils"} borderRadius="md">
                          Move to Process
                        </Button>
                      )}
                    </Td>
                  )}
                  {artWorkDetails.some(row => hasData(row?.emboss)) && (
                    <Td textAlign="center" border="1px solid" borderColor="black" px={4} py={3}>
                      {jobSheetPreparation.isEmbossSent ? (
                        <Text fontSize="xs" color="green.600" fontWeight="semibold">✓ Ready to Send</Text>
                      ) : (
                        <Button size="xs" colorScheme="green" onClick={() => handleSendToProcessApproval("emboss")} isLoading={approvalLoading === "emboss"} borderRadius="md">
                          Move to Process
                        </Button>
                      )}
                    </Td>
                  )}
                  {artWorkDetails.some(row => row.dieCut === "yes") && (
                    <Td textAlign="center" border="1px solid" borderColor="black" px={4} py={3}>
                      {jobSheetPreparation.isDieDrawingSent ? (
                        <Text fontSize="xs" color="green.600" fontWeight="semibold">✓ Ready to Send</Text>
                      ) : (
                        <Button size="xs" colorScheme="green" onClick={() => handleSendToProcessApproval("die-drawing")} isLoading={approvalLoading === "die-drawing"} borderRadius="md">
                          Move to Process
                        </Button>
                      )}
                    </Td>
                  )}
                  {artWorkDetails.some(row => {
                    const hasFront = Object.values(row.printingFrontSide?.colors || {}).some(v => v === true) || (row.frontPantoneInkCode && row.frontPantoneInkCode.length > 0);
                    const hasBack = Object.values(row.printingBackSide?.colors || {}).some(v => v === true) || (row.backPantoneInkCode && row.backPantoneInkCode.length > 0);
                    return hasFront || hasBack;
                  }) && (
                      <Td textAlign="center" border="1px solid" borderColor="black" px={4} py={3}>
                        {jobSheetPreparation.isPrintingPlateSent ? (
                          <Text fontSize="xs" color="green.600" fontWeight="semibold">✓ Ready to Send</Text>
                        ) : (
                          <Button size="xs" colorScheme="green" onClick={() => handleSendToProcessApproval("printing-plate")} isLoading={approvalLoading === "printing-plate"} borderRadius="md">
                            Move to Process
                          </Button>
                        )}
                      </Td>
                    )}
                  {artWorkDetails.some(row => {
                    // Owner 2026-11-21: a coating whose master says it needs its own plate, never its name
                    return [...(resolveCoatingIds(row.frontCoating) || []), ...(resolveCoatingIds(row.backCoating) || [])].some((c) => coatingNeedsPlate(allCoatings, c));
                  }) && (
                      <Td textAlign="center" border="1px solid" borderColor="black" px={4} py={3}>
                        <VStack spacing={1} align="center">
                          {jobSheetPreparation.isCoatingPlateSent ? (
                            <Text fontSize="xs" color="green.600" fontWeight="semibold">✓ Ready to Send</Text>
                          ) : (
                            <Button size="xs" colorScheme="green" onClick={() => (plateCoatings.length ? setCoatingPlatesOpen(true) : handleSendToProcessApproval("coating-plate"))} isLoading={approvalLoading === "coating-plate"} borderRadius="md" data-testid="coating-plate-move">
                              Move to Process
                            </Button>
                          )}
                          {/* As the old team's cell: the coatings that need a plate, under the button */}
                          {plateCoatings.length > 0 && (
                            <Text fontSize="10px" color={jobSheetPreparation.isCoatingPlateSent ? "gray.500" : "gray.600"} fontWeight="semibold">
                              {plateCoatings.map((c) => c.name).join(", ")}
                            </Text>
                          )}
                        </VStack>
                      </Td>
                    )}
                </Tr>
              </Tbody>
            </Table>
          </Box>
        )}

        {artWorkDetails.length > 0 && (
          <SheetChecks
            id={id}
            rows={artWorkDetails}
            readOnly={isReadOnly || isCompleteStatus(initialJobSheetPreparation?.jobSheetStatus)}
            watch={`${normalizeId(jobSheetPreparation.frontInkReading)}-${normalizeId(jobSheetPreparation.backInkReading)}`}
            errors={errors}
            onChange={(index, key, value) => {
              setArtWorkDetails((prev) => prev.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
              // The row's checks are looked at again on the next Update: its messages go (all three of a separated sheet go together)
              setErrors((prev) => {
                const next = { ...prev };
                ["pieces", "width", "length", "sheets"].forEach((k) => delete next[`check_${index}_${k}`]);
                return next;
              });
            }}
          />
        )}

        <ButtonsLayout>
          {!isReadOnly ? (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading || isSubmitting}
                isDisabled={id ? !isDirty : false}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id
                  ? "Update Job Sheet Preparation"
                  : "Create Job Sheet Preparation +"}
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
      {/* ERPNext's Production Plan side of the sheet (production planning Phase 3): status, totals, progress, its Sales
          Orders and rows, connections, the summary and Download Required Materials; a saved sheet only */}
      {id && <PlanSidePanel sheetId={id} />}
      <ReasonDialog
        isOpen={reopenAsk}
        title="Reopen this Job Sheet?"
        prompt="It goes back to Pending so its plan can change. Say why it is reopened."
        placeholder="e.g. The client changed the quantity"
        confirmLabel="Reopen with the reason"
        closeLabel="Back"
        colorScheme="orange"
        onClose={() => setReopenAsk(false)}
        onConfirm={async (reason) => {
          reopenReasonRef.current = reason;
          try {
            const res = await submit(jobSheetPreparation);
            if (!res?.success) throw new Error(res?.message || "The Job Sheet was not reopened");
            setReopenAsk(false);
          } finally {
            reopenReasonRef.current = null;
          }
        }}
      />
      <ReasonDialog
        isOpen={!!noPdfAsk}
        title="Complete without the PDF?"
        prompt={noPdfAsk}
        placeholder="e.g. The client sends the back PDF with the next proof"
        confirmLabel="Complete with the reason"
        closeLabel="Back"
        colorScheme="orange"
        onClose={() => setNoPdfAsk(null)}
        onConfirm={async (reason) => {
          noPdfReasonRef.current = reason;
          try {
            const res = await submit(jobSheetPreparation);
            if (!res?.success) throw new Error(res?.message || "The Job Sheet was not completed");
            setNoPdfAsk(null);
          } finally {
            noPdfReasonRef.current = null;
          }
        }}
      />
    </>
  );
}