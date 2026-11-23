import { useState, useEffect, useMemo, useRef } from "react";
import {
  FormControl,
  FormErrorMessage,
  SimpleGrid,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Box,
  Text,
  Badge,
  IconButton,
  Alert,
  AlertIcon,
  Spinner,
  Flex,
  HStack,
  Textarea,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  Icon,
} from "@chakra-ui/react";
import { useFormState } from "../../../hooks/useFormState";
import { useTheme } from "../../../Admin/context/ThemeContext";
import { qk, useDocActions } from "../../../api/query";
import { useMultipleDropdowns, clearDropdownCache } from "../../../hooks/useDropdownData";
import { useRemoteSearch, mergeById } from "../../../hooks/useRemoteSearch";
import { FiPlus, FiTrash2, FiFileText, FiDroplet, FiFilm, FiPackage, FiTool } from "react-icons/fi";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import DateInputField from "../../../components/forms/DateInputField";
import { materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { FALLBACK_DEPARTMENTS } from "../../../config/inventoryConstants";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { useLeaveGuard } from "../../../shared/doc/useLeaveGuard";
import { StatusFlowStepper } from "../components";
import { usePermission } from "../../../hooks/usePermission";
import PaperFormModal from "../../master/pages/Paper/PaperFormModal";
import CustomInkAndChemical from "../../../shared/components/modals/CustomInkAndChemical";
import { mrStepOf } from "../utils/stepView.js";
import { docUrlOf } from "../utils/docLifecycle";
import { inchToCm } from "../utils/materialRequisition";
import { duplicateLines, quantityProblem } from "../components/mr/mrForm";
import { ProjectedHint } from "../components/reorder/ProjectedStock";
import { getTodayForInput, formatDateForInput } from "../../../utils/dateHelpers";

// Item type options for multi-select dropdown
const ITEM_TYPE_OPTIONS = [
  { key: "paper", label: "Paper" },
  { key: "ink", label: "Ink & Chemicals" },
  { key: "films", label: "Films" },
  { key: "packing", label: "Packing Material" },
  { key: "other", label: "Other" },
];

// Item type tabs configuration (with Chakra/Feather icons)
const ITEM_TYPE_TABS = [
  { key: "paper", label: "Paper", Icon: FiFileText },
  { key: "ink", label: "Ink & Chemicals", Icon: FiDroplet },
  { key: "films", label: "Films", Icon: FiFilm },
  { key: "packing", label: "Packing Material", Icon: FiPackage },
  { key: "other", label: "Other", Icon: FiTool },
];

// Select value for a paper row's saved name when the row isn't linked to an active Paper
const SAVED_PAPER_OPTION = "__saved_paper__";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const sameText = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
// Fixed department value for a saved text ("Printing" / "printing" -> "printing"), else null
const fixedDepartmentOf = (value) =>
  FALLBACK_DEPARTMENTS.find((d) => sameText(d.value, value) || sameText(d.label, value))?.value || null;

// A new row's own key: rows keyed by their place would hand a removed row's typed state to the one below it
let rowSeq = 0;
const newRow = (itemType) => ({ ...emptyItemTemplates[itemType], _k: `r${++rowSeq}` });

// Empty item templates per type
const emptyItemTemplates = {
  paper: {
    itemType: "paper",
    item: "",
    itemName: "",
    paperType: "",
    length: "",
    width: "",
    gsm: "",
    quantity: "",
    unit: "Sheets",
    availableStock: 0,
    remarks: "",
  },
  ink: {
    itemType: "ink",
    item: "",
    itemName: "",
    itemCode: "",
    specification: "",
    colour: "",
    quantity: "",
    unit: "Kg",
    availableStock: 0,
    remarks: "",
  },
  films: {
    itemType: "films",
    item: "",
    itemName: "",
    filmType: "",
    width: "",
    quantity: "",
    unit: "Pcs",
    remarks: "",
  },
  packing: {
    itemType: "packing",
    item: "",
    itemName: "",
    specification: "",
    quantity: "",
    unit: "Pcs",
    remarks: "",
  },
  other: {
    itemType: "other",
    item: "",
    itemName: "",
    description: "",
    quantity: "",
    unit: "Pcs",
    remarks: "",
  },
};

/**
 * Under a line's quantity: the item's projected stock (Free · Coming · Projected, user decision 2026-10-26) and, when
 * the item is already on another line, where (the same item twice is refused by the server too)
 */
const LineHints = ({ line, duplicate }) => (
  <>
    <ProjectedHint line={line} mt={0.5} />
    {duplicate && <Text fontSize="xs" color="red.600" mt={0.5} maxW="260px" whiteSpace="normal" data-testid="duplicate-line-error">{duplicate}</Text>}
  </>
);

// Why an advance purchase (an MR without a Job Card or Sales Order) is needed
const PURPOSE_OPTIONS = [
  { value: "price_increase", label: "Price increase expected" },
  { value: "bulk_discount", label: "Bulk discount" },
  { value: "safety_stock", label: "Safety stock" },
  { value: "long_lead_time", label: "Long lead time" },
  { value: "other", label: "Other" },
];

/**
 * New Material Requisition (classic create form). Routed only at /admin/inventory/material-requisition/new
 * (routesRegistry: inventoryDoc CreateForm, rendered without props), so it only ever creates: once saved, the MR
 * opens on its document page (MaterialRequisitionDoc), where it is edited, submitted, approved and followed up.
 * The requester is the signed-in user (the server sets it; there is no "Requested By" field).
 */
export default function MaterialRequisitionForm() {
  const { options: enumOptions, unitOptions } = useInventoryEnums();
  // The Item Type box and Remarks take the colours of the shared select / text boxes (not their own greys)
  const { getStyles } = useTheme();
  const focusColor = getStyles("select").focusBorderColor;

  // Use centralized form state hook
  const {
    navigate,
    searchParams,
    submitting,
    setSubmitting,
    errors,
    setErrors,
    showSuccess,
    showError,
    showWarning,
  } = useFormState();

  // Check if MR was created from Job Card (via URL param)
  const jobCardIdFromUrl = searchParams.get("jobCardId");

  // Active tab state
  const [activeTabIndex, setActiveTabIndex] = useState(0);

  // Selected item types for filtering tabs
  const [selectedItemTypes, setSelectedItemTypes] = useState([]);

  // Fetch all dropdowns in parallel using useMultipleDropdowns hook
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    departments: {
      endpoint: "/department",
      params: { status: 1, limit: 500 },
      filter: (d) => d.status === 1,
    },
  });
  // Papers (all active) and inks (first page); what the user types is also searched on the server (search-as-you-type)
  const { data: itemPages, loading: itemPagesLoading } = useMultipleDropdowns({
    paperItems: {
      endpoint: "/paper",
      // All active papers (light dropdown endpoint, cached 5 min) so the list can be scrolled; typing also searches the server
      params: { status: 1 },
    },
    // First 100 only (3,000+ exist)
    inkAndChemicalItems: {
      endpoint: "/ink-and-chemical",
      params: { status: 1, limit: 100 },
    },
  });

  // Destructure dropdown data with defaults
  const { departments = [] } = dropdowns;
  const {
    paperItems: loadedPaperItems = [],
    inkAndChemicalItems: loadedInkItems = [],
  } = itemPages;

  const [formData, setFormData] = useState({
    jobCard: "",
    requestingDepartment: "",
    urgencyLevel: "normal",
    requiredDate: "",
    remarks: "",
    items: [], // Flat array, filtered by itemType for each tab
  });

  // Quick-add of master data from the item tables ("+ Add new" in the Paper Type / Color dropdowns)
  const { hasPermission } = usePermission();
  const canAddPaper = hasPermission("paper_create");
  const canAddInk = hasPermission("inkAndChemical_create");
  const [quickAdd, setQuickAdd] = useState(null); // { type: "paper" | "ink", idx, initialName }
  const [pendingSelection, setPendingSelection] = useState(null); // { type, idx, value } to select on next render
  // Records created via quick-add are added to the lists directly (no reload, not limited by the
  // dropdown page size) and merged with what the dropdowns loaded
  const [addedInks, setAddedInks] = useState([]);
  const [addedPapers, setAddedPapers] = useState([]);
  const { found: foundInks, search: searchInks } = useRemoteSearch("/ink-and-chemical/dropdown");
  const { found: foundPapers, search: searchPapers } = useRemoteSearch("/paper/dropdown");
  const inkAndChemicalItems = useMemo(() => mergeById(loadedInkItems, foundInks, addedInks), [loadedInkItems, foundInks, addedInks]);
  const paperItems = useMemo(() => mergeById(loadedPaperItems, foundPapers, addedPapers), [loadedPaperItems, foundPapers, addedPapers]);
  const [jobCardLoading, setJobCardLoading] = useState(false);
  // A new MR for a Job Card that already has its main MR is a supplementary MR (extra material, reason required)
  const [mainMrOfJobCard, setMainMrOfJobCard] = useState(null);
  const [suppReason, setSuppReason] = useState({ category: "", text: "" });
  // A new MR without a Job Card is an advance purchase (with its purpose); material for an order comes from its Job Card
  const [purpose, setPurpose] = useState({ category: "", text: "" });

  // A new MR from a Job Card (?jobCardId=) takes its items from the Job Card: item editing is locked
  const isJobCardLinked = !!jobCardIdFromUrl;

  // New MR with no Job Card: an advance purchase, which needs its purpose
  const needsOrigin = !formData.jobCard && !jobCardIdFromUrl;

  // New MR for a Job Card: does it already have its main MR? Then this one is supplementary
  useEffect(() => {
    if (!formData.jobCard) { setMainMrOfJobCard(null); return undefined; }
    let active = true;
    materialRequisitionService.getByJobCard(formData.jobCard)
      .then((res) => {
        const list = Array.isArray(res?.data) ? res.data : res?.data?.data || [];
        const main = list.find((m) => m.mrStatus !== "cancelled" && m.mrType !== "supplementary" && !m.isReorder);
        if (active) setMainMrOfJobCard(main ? { _id: main._id, requisitionNo: main.requisitionNo, mrStatus: main.mrStatus } : null);
      })
      .catch(() => { if (active) setMainMrOfJobCard(null); });
    return () => { active = false; };
  }, [formData.jobCard]);

  // Supplementary MR (the Job Card already has its main MR): the lines are the Job Card's materials, but only the
  // EXTRA quantity is asked, so each quantity starts blank and is typed; a line left blank / 0 is not requested.
  // A main MR from a Job Card keeps the Job Card's quantities, locked.
  const isSupplementary = isJobCardLinked && !!mainMrOfJobCard;
  const quantityLocked = isJobCardLinked && !mainMrOfJobCard;
  const wanted = (item) => !isSupplementary || parseFloat(item.quantity) > 0;
  const clearedForExtra = useRef(false);
  useEffect(() => {
    if (!isSupplementary || clearedForExtra.current || formData.items.length === 0) return;
    clearedForExtra.current = true;
    setFormData((prev) => ({ ...prev, items: prev.items.map((item) => ({ ...item, quantity: "" })) }));
  }, [isSupplementary, formData.items.length]);

  // Auto-populate jobCard and items from URL when created from Job Card Scheduling
  useEffect(() => {
    if (jobCardIdFromUrl && formData.items.length === 0) {
      // Fetch job card data and pre-fill items
      const fetchJobCardData = async () => {
        setJobCardLoading(true);
        try {
          // The Job Card's lines as the server builds them for "Create Material Requisition": the paper named and
          // linked like every receipt (Quality - GSM - Mill, its master), so it meets the same stock
          const response = await materialRequisitionService.jobCardLines(jobCardIdFromUrl);
          const lines = Array.isArray(response?.data) ? response.data : response?.data?.data || [];
          const mrItems = lines.map((line) => ({
            ...line,
            item: line.item || null,
            ...(line.itemType === "ink" ? { colour: line.itemName } : {}),
          }));
          const selectedTypes = [...new Set(mrItems.map((item) => item.itemType))];

          // Update form data with pre-filled items
          // Set default required date to 7 days from now
          const defaultRequiredDate = new Date();
          defaultRequiredDate.setDate(defaultRequiredDate.getDate() + 7);
          const formattedDate = formatDateForInput(defaultRequiredDate);

          setFormData((prev) => ({
            ...prev,
            jobCard: jobCardIdFromUrl,
            requiredDate: prev.requiredDate || formattedDate, // Use existing or default
            items: mrItems,
            remarks: `Auto-generated from Job Card`,
          }));

          // Auto-select item types
          setSelectedItemTypes(selectedTypes);

          showSuccess("Job Card loaded", "Review the items, then save the requisition.");
        } catch (error) {
          console.error("Failed to fetch job card data:", error);
          showError("Job Card not loaded", error?.message || "Failed to load Job Card data");
          // Still set the jobCard ID even if fetch fails
          setFormData((prev) => ({ ...prev, jobCard: jobCardIdFromUrl }));
        } finally {
          setJobCardLoading(false);
        }
      };

      fetchJobCardData();
    }
  }, [jobCardIdFromUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  // A line the person has typed something into (an untouched row is nothing to lose)
  const lineHasData = (it) => !!(it.item || it.itemName || it.paperType || it.quantity || it.remarks || it.specification || it.description || it.filmType || it.colour || it.length || it.width || it.gsm);
  const [confirm, confirmDialog] = useConfirm();
  const togglingRef = useRef(false);

  // The Item Type box (the shared multi-select) gives the new list of types. Un-ticking a type takes its lines out of the
  // MR (they used to stay in it, hidden, and were saved): lines with something typed in them are asked about first.
  const handleItemTypesChange = async (newTypes) => {
    if (togglingRef.current) return;
    const removed = selectedItemTypes.filter((t) => !newTypes.includes(t));
    const added = newTypes.filter((t) => !selectedItemTypes.includes(t));
    togglingRef.current = true;
    try {
      const filled = formData.items.filter((it) => removed.includes(it.itemType) && lineHasData(it));
      if (filled.length) {
        const labels = removed.map((t) => ITEM_TYPE_OPTIONS.find((o) => o.key === t)?.label || t).join(", ");
        const yes = await confirm({
          title: `Remove ${labels}?`,
          text: `The ${filled.length === 1 ? "line" : `${filled.length} lines`} you filled in under ${labels} will be removed from this requisition.`,
          action: "Remove",
          danger: true,
        });
        if (!yes) return;
      }
      clearItemErrors();
      setFormData((prev) => {
        const kept = prev.items.filter((it) => !removed.includes(it.itemType));
        // A type just ticked gets one empty row to start with
        const fresh = added.filter((t) => kept.every((it) => it.itemType !== t)).map((t) => newRow(t));
        return { ...prev, items: [...kept, ...fresh] };
      });
      const shownTabs = ITEM_TYPE_TABS.filter((tab) => newTypes.includes(tab.key));
      if (activeTabIndex >= shownTabs.length) setActiveTabIndex(Math.max(0, shownTabs.length - 1));
      setSelectedItemTypes(newTypes);
    } finally {
      togglingRef.current = false;
    }
  };

  // Get visible tabs based on selection
  const visibleTabs = useMemo(() => {
    if (selectedItemTypes.length === 0) return [];
    return ITEM_TYPE_TABS.filter((tab) => selectedItemTypes.includes(tab.key));
  }, [selectedItemTypes]);

  // Handle form field changes
  const handleChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: null }));
    }
  };

  // Helper to get display name for paper dropdown (detailed for identification)
  const getPaperDisplayName = (paper) => {
    const parts = [];
    if (paper.quality) parts.push(paper.quality);
    if (paper.gsm) parts.push(`${paper.gsm} GSM`);
    if (paper.sizeWidth && paper.sizeLength) parts.push(`${paper.sizeWidth}×${paper.sizeLength}`);
    if (paper.mill) parts.push(paper.mill);
    return parts.join(" - ") || paper._id;
  };

  // Helper to get short name for paper (stored as itemName)
  const getPaperShortName = (paper) => {
    const parts = [];
    if (paper.quality) parts.push(paper.quality);
    if (paper.gsm) parts.push(`${paper.gsm} GSM`);
    if (paper.mill) parts.push(paper.mill);
    return parts.join(" - ") || paper.quality || "Paper";
  };

  // Helper to extract numeric value from size string (e.g., "23.00 (584.20 mm)" -> "23.00")
  const extractNumericSize = (sizeStr) => {
    if (!sizeStr) return "";
    const match = String(sizeStr).match(/^[\d.]+/);
    return match ? match[0] : String(sizeStr);
  };

  // Helper to get display name for ink/chemical dropdown (detailed for identification)
  const getInkDisplayName = (item) => {
    const parts = [];
    if (item.materialName) parts.push(item.materialName);
    if (item.materialQuality) parts.push(item.materialQuality);
    if (item.itemCode) parts.push(`(${item.itemCode})`);
    return parts.join(" - ") || item._id;
  };

  // Helper to get short name for ink/chemical (stored as itemName)
  const getInkShortName = (item) => {
    const parts = [];
    if (item.materialName) parts.push(item.materialName);
    if (item.materialQuality) parts.push(item.materialQuality);
    return parts.join(" - ") || item.materialName || "Ink/Chemical";
  };

  // Fetch available stock from InventoryStock collection
  // Uses the real inventory stock API to get current stock levels
  const fetchAvailableStock = async (itemType, itemId) => {
    try {
      // Free stock: on hand minus what is reserved for open Job Card MRs (not the raw stock rows)
      const response = await materialRequisitionService.getFreeStock({ itemType, item: itemId });
      return Number(response?.data?.free) || 0;
    } catch (error) {
      console.error("Failed to fetch stock:", error);
      return 0;
    }
  };

  // Get items for a specific type
  const getItemsByType = (itemType) => {
    return formData.items.filter((item) => item.itemType === itemType);
  };

  // The same item twice (user decision 2026-10-26): the later line says on which row of its tab the item already is,
  // before Save (a supplementary line left blank is not requested, so it does not count)
  const duplicates = useMemo(() => {
    const rowInTab = (i) => formData.items.slice(0, i + 1).filter((it) => it.itemType === formData.items[i].itemType).length;
    return duplicateLines(formData.items.map((it) => (wanted(it) ? it : null)), rowInTab);
  }, [formData.items, isSupplementary]); // eslint-disable-line react-hooks/exhaustive-deps
  // A line's red messages go as soon as the lines change (they are keyed by the line's place, which a removal shifts)
  const clearItemErrors = () => setErrors((prev) => {
    const keys = Object.keys(prev || {}).filter((k) => k === "items" || /^item_\d+_/.test(k));
    if (!keys.length) return prev;
    const next = { ...prev };
    keys.forEach((k) => delete next[k]);
    return next;
  });

  /** The red message of the idx-th line of a type: the same item twice, else its own problem (shown under its Qty) */
  const lineMessage = (itemType, idx) => {
    let n = -1;
    const flat = formData.items.findIndex((it) => it.itemType === itemType && (n += 1) === idx);
    if (flat === -1) return "";
    return duplicates[flat] || ["item", "itemName", "quantity", "unit"].map((f) => errors[`item_${flat}_${f}`]).find(Boolean) || "";
  };

  // Add new item row for a specific type
  const addItemRow = (itemType) => {
    clearItemErrors();
    const newItem = newRow(itemType);
    setFormData((prev) => ({
      ...prev,
      items: [...prev.items, newItem],
    }));
  };

  // Check if can remove item (more than 1 item in category)
  const canRemoveItem = (itemType) => {
    return getItemsByType(itemType).length > 1;
  };

  // Remove item row
  const removeItemRow = (itemType, indexInType) => {
    if (!canRemoveItem(itemType)) return;
    clearItemErrors();

    // Find the actual index in the flat array
    let count = 0;
    let actualIndex = -1;
    for (let i = 0; i < formData.items.length; i++) {
      if (formData.items[i].itemType === itemType) {
        if (count === indexInType) {
          actualIndex = i;
          break;
        }
        count++;
      }
    }

    if (actualIndex !== -1) {
      setFormData((prev) => ({
        ...prev,
        items: prev.items.filter((_, idx) => idx !== actualIndex),
      }));
    }
  };

  // Handle item changes
  const handleItemChange = (itemType, indexInType, field, value) => {
    // Find the actual index in the flat array
    let count = 0;
    let actualIndex = -1;
    for (let i = 0; i < formData.items.length; i++) {
      if (formData.items[i].itemType === itemType) {
        if (count === indexInType) {
          actualIndex = i;
          break;
        }
        count++;
      }
    }

    if (actualIndex === -1) return;
    if (errors.items || Object.keys(errors).some((k) => /^item_\d+_/.test(k))) clearItemErrors();

    const newItems = [...formData.items];
    newItems[actualIndex] = { ...newItems[actualIndex], [field]: value };

    // When item is selected from dropdown, populate related fields
    if (field === "item" && value) {
      if (itemType === "paper") {
        const selectedPaper = paperItems.find(p => p._id === value);
        if (selectedPaper) {
          newItems[actualIndex] = {
            ...newItems[actualIndex],
            itemName: getPaperShortName(selectedPaper), // Short name without size
            itemCode: selectedPaper.otherStockCode || "",
            length: extractNumericSize(selectedPaper.sizeLength), // Extract numeric part
            width: extractNumericSize(selectedPaper.sizeWidth), // Extract numeric part
            gsm: selectedPaper.gsm || "",
            paperType: selectedPaper.quality || "",
            finish: selectedPaper.finish || "",
            packing: selectedPaper.packing || "",
            availableStock: 0, // Will be updated async
          };
          // Set state first, then fetch stock asynchronously
          setFormData((prev) => ({ ...prev, items: [...newItems] }));
          fetchAvailableStock("paper", value).then((availableStock) => {
            setFormData((prev) => {
              const updatedItems = [...(prev.items || [])];
              if (updatedItems[actualIndex]) {
                updatedItems[actualIndex].availableStock = availableStock;
              }
              return { ...prev, items: updatedItems };
            });
          });
          return; // Early return since we already set state
        }
      } else if (itemType === "ink") {
        const selectedItem = inkAndChemicalItems.find(i => i._id === value);
        if (selectedItem) {
          newItems[actualIndex] = {
            ...newItems[actualIndex],
            itemName: getInkShortName(selectedItem), // Short name without code
            itemCode: selectedItem.itemCode || "",
            specification: selectedItem.materialQuality || "",
            unit: selectedItem.unitSymbol || "Kg",
            availableStock: 0, // Will be updated async
          };
          // Set state first, then fetch stock asynchronously
          setFormData((prev) => ({ ...prev, items: [...newItems] }));
          fetchAvailableStock("ink", value).then((availableStock) => {
            setFormData((prev) => {
              const updatedItems = [...(prev.items || [])];
              if (updatedItems[actualIndex]) {
                updatedItems[actualIndex].availableStock = availableStock;
              }
              return { ...prev, items: updatedItems };
            });
          });
          return; // Early return since we already set state
        }
      }
    }

    setFormData((prev) => ({ ...prev, items: newItems }));
  };

  // Validate form - returns errors object for useFormSubmit
  const validateForm = () => {
    const newErrors = {};

    // Required field validations
    if (!formData.requestingDepartment) {
      newErrors.requestingDepartment = "Requesting Department is required";
    }

    if (!formData.urgencyLevel) {
      newErrors.urgencyLevel = "Urgency Level is required";
    }

    if (!formData.requiredDate) {
      newErrors.requiredDate = "Required Date is required";
    } else if (String(formData.requiredDate).slice(0, 10) < getTodayForInput()) {
      // A typed past day passes the picker's min; the server refuses it
      newErrors.requiredDate = "Required Date can't be in the past";
    }

    if (selectedItemTypes.length === 0) {
      newErrors.itemTypes = "Please select at least one item type";
    }

    // Extra material for a Job Card that has its main MR: why (both boxes are marked required)
    if (mainMrOfJobCard && !suppReason.category) newErrors.suppCategory = "Choose why extra material is needed";
    if (mainMrOfJobCard && !suppReason.text.trim()) newErrors.suppText = "Say why it is needed";

    // No Job Card: why the material is bought in advance
    if (needsOrigin && !purpose.category) {
      newErrors.purpose = "Choose why this material is bought in advance";
    }

    // Validate items - at least one complete item across all types
    const validItems = formData.items.filter(
      (item) => item.itemType && (item.item || item.itemName || item.paperType) && item.quantity && wanted(item)
    );

    if (validItems.length === 0 && selectedItemTypes.length > 0) {
      newErrors.items = isSupplementary ? "Enter the extra quantity for at least one item" : "At least one complete item is required";
    }

    // Validate individual items
    formData.items.forEach((item, index) => {
      // Only validate items that have been partially filled
      // A supplementary line left blank / 0 is simply not requested
      if (!wanted(item)) return;
      const isPartiallyFilled = item.item || item.itemName || item.paperType || item.quantity;

      if (isPartiallyFilled) {
        // For paper type: paperType OR item is required
        if (item.itemType === "paper" && !item.item && !item.paperType) {
          newErrors[`item_${index}_item`] = "Paper is required";
        }
        // For ink type: item OR itemName is required (itemName for static colors like C,M,Y,K)
        if (item.itemType === "ink" && !item.item && !item.itemName) {
          newErrors[`item_${index}_item`] = "Color selection is required";
        }
        // For other types, itemName is required
        if (item.itemType && item.itemType !== "paper" && item.itemType !== "ink" && !item.itemName) {
          newErrors[`item_${index}_itemName`] = "Item name is required";
        }
        // Quantity validation (the server's: more than 0, at most 1,00,00,000, the decimals its unit keeps)
        const qtyProblem = quantityProblem(item.quantity, item.unit);
        if (qtyProblem) newErrors[`item_${index}_quantity`] = qtyProblem;
        // Unit validation
        if (!item.unit) {
          newErrors[`item_${index}_unit`] = "Unit is required";
        }
      }
    });

    // The same item twice: refused (the line says where the item already is)
    const repeated = Object.entries(duplicates);
    if (repeated.length) {
      repeated.forEach(([index, message]) => { newErrors[`item_${index}_item`] = message; });
    }

    setErrors(newErrors);
    return newErrors;
  };

  // Department for the API: a Department master id goes as `department`, a fixed value (pre-press, printing...)
  // as `requestingDepartment`. Older MRs made from a Job Card saved free text ("Production"), which the API
  // rejects: it is matched to a department by name, else "other".
  const departmentPayload = (value) => {
    if (!value) return { department: undefined, requestingDepartment: undefined };
    if (OBJECT_ID.test(value)) return { department: value, requestingDepartment: undefined };
    const fixed = fixedDepartmentOf(value);
    if (fixed) return { department: undefined, requestingDepartment: fixed };
    const byName = departments.find((d) => sameText(d.name, value));
    if (byName) return { department: byName._id, requestingDepartment: undefined };
    return { department: undefined, requestingDepartment: "other" };
  };

  // Transform form data for API
  const transformData = (data) => {
    const validItems = data.items
      .filter((item) => item.itemType && (item.item || item.itemName || item.paperType) && item.quantity && wanted(item))
      .map((item) => {
        // Check if item has a valid ObjectId reference
        const hasValidItemRef = item.item && /^[0-9a-fA-F]{24}$/.test(item.item);

        // Build clean item object - only include fields with actual values
        const cleanItem = {
          itemType: item.itemType,
          itemName: item.itemName || item.paperType || '',
          quantity: item.quantity,
          unit: item.unit,
          colour: item.colour || item.color || '',
          availableStock: item.availableStock || 0,
          remarks: item.remarks || '',
        };

        // Only include item and itemModel if we have a valid ObjectId
        if (hasValidItemRef) {
          cleanItem.item = item.item;
          cleanItem.itemModel = item.itemType === "paper" ? "Paper" :
                                item.itemType === "ink" ? "InkAndChemical" : undefined;
        }

        // Add type-specific fields
        if (item.itemType === 'paper') {
          cleanItem.paperType = item.paperType || '';
          cleanItem.gsm = item.gsm || undefined;
          cleanItem.length = item.length || '';
          cleanItem.width = item.width || '';
        }
        if (item.itemType === 'paper') {
          cleanItem.itemCode = item.itemCode || '';
          cleanItem.finish = item.finish || '';
          cleanItem.packing = item.packing || '';
        }
        if (item.itemType === 'ink') {
          cleanItem.itemCode = item.itemCode || '';
          cleanItem.specification = item.specification || '';
        }
        if (item.itemType === 'films') {
          cleanItem.filmType = item.filmType || '';
          cleanItem.width = item.width || '';
          // The server keeps a line's item, quantity, unit and specification: the film's type and width go in the specification
          cleanItem.specification = [item.filmType, item.width ? `${item.width} mm` : ""].filter(Boolean).join(" · ");
        }
        if (item.itemType === 'packing') {
          cleanItem.specification = item.specification || '';
        }
        if (item.itemType === 'other') {
          cleanItem.description = item.description || '';
          cleanItem.specification = String(item.description || "").trim();
        }

        return cleanItem;
      });

    return {
      ...data,
      items: validItems,
      selectedItemTypes, // Include selected types for reference
      jobCard: data.jobCard || undefined,
      ...(mainMrOfJobCard ? { mrType: "supplementary", supplementaryReason: { category: suppReason.category, text: suppReason.text.trim() } } : {}),
      ...(needsOrigin ? { origin: "advance_purchase", purpose: { category: purpose.category, text: purpose.text.trim() } } : {}),
      ...departmentPayload(data.requestingDepartment),
    };
  };

  // Saves run as mutations: the MR lists, review queue, RFQ and stock data that depend on it are invalidated
  // (without waiting for a refetch: the form navigates away)
  const save = useDocActions(qk.inventory.mr, null, "mr");

  // useFormSubmit hook for standardized form submission
  const { submitDraft } = useFormSubmit({
    // Its alert above the lines shows the items' message (no toast as well)
    inline: ["items"],
    createFn: (data) => save(materialRequisitionService.create, data),
    updateFn: (docId, data) => save(materialRequisitionService.update, docId, data),
    submitFn: (docId) => save(materialRequisitionService.submit, docId),
    setSubmitting,
    setErrors,
    validate: () => validateForm(),
    transformData,
    onSuccess: (res, msg, mode) => {
      const mrNo = res?.data?.data?.requisitionNo || res?.data?.requisitionNo;
      showSuccess(mode === "submit" ? "Submitted" : "Saved", `${mrNo ? `${mrNo} was` : "The Material Requisition was"} ${mode === "submit" ? "sent for approval" : "saved as a draft"}`);

      // The saved MR opens on its own page
      savedRef.current = true;
      const createdMrId = res?.data?.data?._id || res?.data?._id || res?._id;
      navigate(createdMrId ? docUrlOf("mr", createdMrId) : "/admin/inventory/material-requisition");
    },
    // Saved but the submit-for-approval call failed: continue on the saved MR's page so a retry doesn't duplicate it
    onCreated: (newId) => navigate(docUrlOf("mr", newId), { replace: true }),
    onError: (msg) => {
      // A refusal that belongs to the date or to the lines is shown there (the alert above the lines), not as a toast
      const text = String(msg || "");
      if (/required (by )?date|required by|in the past/i.test(text)) { setErrors((prev) => ({ ...prev, requiredDate: text })); return; }
      if (/^Line \d+|repeats line|quantity|is inactive/i.test(text)) { setErrors((prev) => ({ ...prev, items: text })); return; }
      showError("Not saved", text);
    },
  });

  // Anything typed here is lost on Cancel / Back / a link: asked first (a saved MR goes on to its own page unasked)
  const savedRef = useRef(false);
  const dirty = !!(
    formData.requestingDepartment || (formData.requiredDate && !isJobCardLinked) || selectedItemTypes.length > 0 && !isJobCardLinked ||
    (formData.remarks && formData.remarks !== "Auto-generated from Job Card") || purpose.category || purpose.text || suppReason.category || suppReason.text
  );
  const leaveDialog = useLeaveGuard(dirty && !submitting, { passing: () => savedRef.current });

  const handleSave = () => submitDraft(formData);

  // Called by the quick-add modals with the created (or existing) record: add it to the list, then fill the row
  const handleQuickAddSuccess = (created) => {
    const target = quickAdd;
    setQuickAdd(null);
    if (!target || !created?._id) return;
    // Other screens should load the new record instead of a cached list
    clearDropdownCache();

    // The paper and ink dropdowns list active items only
    if (Number(created.status) !== 1) {
      showWarning("Not selected", "The new item was saved as inactive, so it can't be selected here.");
      return;
    }
    if (target.type === "paper") setAddedPapers((prev) => [...prev, created]);
    else setAddedInks((prev) => [...prev, created]);
    setPendingSelection({ ...target, value: String(created._id) });
  };

  // Runs on the render after the record was added, so handleItemChange sees the new option
  useEffect(() => {
    if (!pendingSelection) return;
    const { type, idx, value } = pendingSelection;
    setPendingSelection(null);
    handleItemChange(type, idx, "item", value);
  }, [pendingSelection]); // eslint-disable-line react-hooks/exhaustive-deps

  // Render Paper/Board table
  const renderPaperTable = () => {
    const items = getItemsByType("paper");
    return (
      <Box>
        <HStack justifyContent="space-between" mb={3}>
          <Text fontWeight="medium" fontSize="xs" color="blue.500">Paper Items</Text>
          {!isJobCardLinked && (
            <CustomButton onClick={() => addItemRow("paper")} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              <FiPlus style={{ marginRight: "4px" }} /> Add Row
            </CustomButton>
          )}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50">
              <Tr>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">#</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">PAPER TYPE *</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">LENGTH (IN)</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">WIDTH (IN)</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">GSM</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">QTY *</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">UNIT</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">ACTION</Th>
              </Tr>
            </Thead>
            <Tbody>
              {items.length === 0 ? (
                <Tr>
                  <Td colSpan={8} textAlign="center" py={4}>
                    <Text fontSize="sm" color="gray.500">No paper items added. Click "+ Add Row" to add items.</Text>
                  </Td>
                </Tr>
              ) : (
                items.map((item, idx) => (
                  <Tr key={item._k ?? idx}>
                    <Td py={1} fontSize="xs">{idx + 1}</Td>
                    <Td py={1}>
                      {/* Papers come from Master > Material > Paper; picking one fills size and GSM */}
                      {(() => {
                        const itemId = item.item ? String(item.item) : "";
                        const inList = itemId && paperItems.some((p) => String(p._id) === itemId);
                        // Rows saved earlier with only a paper type name (e.g. from a Job Card), or whose
                        // paper is no longer active, keep showing their saved name
                        // A paper not in the first page / searches yet keeps its own id with the saved name
                        const savedLabel = !inList && (item.itemName || item.paperType);
                        const savedValue = itemId || SAVED_PAPER_OPTION;
                        return (
                          <CustomSelect
                            placeholder="Select Paper"
                            value={inList ? itemId : savedLabel ? savedValue : ""}
                            onChange={(e) => {
                              if (e.target.value && e.target.value !== SAVED_PAPER_OPTION) {
                                handleItemChange("paper", idx, "item", e.target.value);
                              }
                            }}
                            isReadOnly={isJobCardLinked}
                            isSearchable={!isJobCardLinked}
                            onSearch={searchPapers}
                            onAddNew={canAddPaper ? () => setQuickAdd({ type: "paper", idx }) : undefined}
                            addNewLabel="Add new Paper"
                            isLoading={itemPagesLoading}
                            style={{ minWidth: "220px" }}
                          >
                            {savedLabel && <option value={savedValue}>{savedLabel}</option>}
                            {paperItems.map((paper) => (
                              <option key={paper._id} value={paper._id}>{getPaperDisplayName(paper)}</option>
                            ))}
                          </CustomSelect>
                        );
                      })()}
                    </Td>
                    <Td py={1}>
                      <HStack spacing={2}>
                        <CustomInput
                          type="number"
                          placeholder="Length"
                          value={item.length}
                          onChange={(e) => handleItemChange("paper", idx, "length", e.target.value)}
                          isReadOnly={isJobCardLinked || !!item.item}
                          style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                        />
                        {inchToCm(item.length) && <Text fontSize="xs" color="gray.500" whiteSpace="nowrap">{inchToCm(item.length)} cm</Text>}
                      </HStack>
                    </Td>
                    <Td py={1}>
                      <HStack spacing={2}>
                        <CustomInput
                          type="number"
                          placeholder="Width"
                          value={item.width}
                          onChange={(e) => handleItemChange("paper", idx, "width", e.target.value)}
                          isReadOnly={isJobCardLinked || !!item.item}
                          style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                        />
                        {inchToCm(item.width) && <Text fontSize="xs" color="gray.500" whiteSpace="nowrap">{inchToCm(item.width)} cm</Text>}
                      </HStack>
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="GSM"
                        value={item.gsm}
                        onChange={(e) => handleItemChange("paper", idx, "gsm", e.target.value)}
                        isReadOnly={isJobCardLinked || !!item.item}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange("paper", idx, "quantity", e.target.value)}
                        isReadOnly={quantityLocked}
                        isInvalid={!!lineMessage("paper", idx)}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                      <LineHints line={item} duplicate={lineMessage("paper", idx)} />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange("paper", idx, "unit", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {unitOptions("paper", item.unit).map((u) => (
                          <option key={u.value} value={u.value}>{u.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <IconButton
                        size="xs"
                        icon={<FiTrash2 />}
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeItemRow("paper", idx)}
                        isDisabled={!canRemoveItem("paper") || isJobCardLinked}
                        cursor={!canRemoveItem("paper") ? "not-allowed" : "pointer"}
                        opacity={!canRemoveItem("paper") ? 0.4 : 1}
                        aria-label="Remove item"
                        title={!canRemoveItem("paper") ? "At least one item required" : "Remove item"}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </Box>
      </Box>
    );
  };

  // Check if ink item is a static color (C, M, Y, K)
  const isStaticColor = (item) => {
    return !item.item && item.specification === 'Process Color';
  };

  // Render Ink & Chemicals table
  const renderInkTable = () => {
    const items = getItemsByType("ink");
    return (
      <Box>
        <HStack justifyContent="space-between" mb={3}>
          <Text fontWeight="medium" fontSize="xs" color="blue.500">Ink & Chemicals Items</Text>
          {!isJobCardLinked && (
            <CustomButton onClick={() => addItemRow("ink")} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              <FiPlus style={{ marginRight: "4px" }} /> Add Row
            </CustomButton>
          )}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50">
              <Tr>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">#</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">COLOR *</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">ITEM CODE</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">SPECIFICATION</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">QTY *</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">UNIT</Th>
                <Th fontSize="xs" py={2} whiteSpace="nowrap">ACTION</Th>
              </Tr>
            </Thead>
            <Tbody>
              {items.length === 0 ? (
                <Tr>
                  <Td colSpan={7} textAlign="center" py={4}>
                    <Text fontSize="sm" color="gray.500">No ink/chemical items added. Click "+ Add Row" to add items.</Text>
                  </Td>
                </Tr>
              ) : (
                items.map((item, idx) => (
                  <Tr key={item._k ?? idx}>
                    <Td py={1} fontSize="xs">{idx + 1}</Td>
                    <Td py={1}>
                      {/* Static colors (C,M,Y,K) show as text, Pantone colors show as dropdown */}
                      {isStaticColor(item) ? (
                        <Text fontSize="xs" fontWeight="500" color="blue.600">
                          {item.itemName || item.colour}
                        </Text>
                      ) : (
                        /* Check if item exists in dropdown or has itemName from backend */
                        (() => {
                          const itemId = item.item?._id?.toString?.() || item.item?.toString?.() || "";
                          const existsInDropdown = itemId && inkAndChemicalItems.some(i => (i._id?.toString?.() || i._id) === itemId);
                          const hasItemName = item.itemName && !['', 'Select Pantone Color'].includes(item.itemName);

                          return (
                            <CustomSelect
                              placeholder="Select Pantone Color"
                              value={itemId}
                              onChange={(e) => handleItemChange("ink", idx, "item", e.target.value)}
                              isSearchable={true}
                              onSearch={searchInks}
                              isReadOnly={isJobCardLinked}
                              onAddNew={canAddInk ? (typed) => setQuickAdd({ type: "ink", idx, initialName: typed }) : undefined}
                              addNewLabel="Add new Ink / Chemical"
                              isLoading={itemPagesLoading}
                              style={{ minWidth: "150px" }}
                            >
                              {/* If item exists but not in dropdown, add it as an option */}
                              {hasItemName && !existsInDropdown && (
                                <option value={itemId}>{item.itemName} {item.specification ? `- ${item.specification}` : ''} {item.itemCode ? `- (${item.itemCode})` : ''}</option>
                              )}
                              {inkAndChemicalItems.map((i) => (
                                <option key={i._id} value={i._id?.toString?.() || i._id}>{getInkDisplayName(i)}</option>
                              ))}
                            </CustomSelect>
                          );
                        })()
                      )}
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Code"
                        value={item.itemCode || ""}
                        onChange={(e) => handleItemChange("ink", idx, "itemCode", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Specification" maxLength={200}
                        value={item.specification}
                        onChange={(e) => handleItemChange("ink", idx, "specification", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "120px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange("ink", idx, "quantity", e.target.value)}
                        isReadOnly={quantityLocked}
                        isInvalid={!!lineMessage("ink", idx)}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                      <LineHints line={item} duplicate={lineMessage("ink", idx)} />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange("ink", idx, "unit", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {unitOptions("ink", item.unit).map((u) => (
                          <option key={u.value} value={u.value}>{u.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <IconButton
                        size="xs"
                        icon={<FiTrash2 />}
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeItemRow("ink", idx)}
                        isDisabled={!canRemoveItem("ink") || isJobCardLinked}
                        cursor={!canRemoveItem("ink") ? "not-allowed" : "pointer"}
                        opacity={!canRemoveItem("ink") ? 0.4 : 1}
                        aria-label="Remove item"
                        title={!canRemoveItem("ink") ? "At least one item required" : "Remove item"}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </Box>
      </Box>
    );
  };

  // Render Films table
  const renderFilmsTable = () => {
    const items = getItemsByType("films");
    return (
      <Box>
        <HStack justifyContent="space-between" mb={3}>
          <Text fontWeight="medium" fontSize="xs" color="blue.500">Films Items</Text>
          {!isJobCardLinked && (
            <CustomButton onClick={() => addItemRow("films")} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              <FiPlus style={{ marginRight: "4px" }} /> Add Row
            </CustomButton>
          )}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50">
              <Tr>
                <Th fontSize="xs" py={2}>#</Th>
                <Th fontSize="xs" py={2}>ITEM NAME *</Th>
                <Th fontSize="xs" py={2}>FILM TYPE</Th>
                <Th fontSize="xs" py={2}>WIDTH (MM)</Th>
                <Th fontSize="xs" py={2}>QTY *</Th>
                <Th fontSize="xs" py={2}>UNIT</Th>
                <Th fontSize="xs" py={2}>ACTION</Th>
              </Tr>
            </Thead>
            <Tbody>
              {items.length === 0 ? (
                <Tr>
                  <Td colSpan={7} textAlign="center" py={4}>
                    <Text fontSize="sm" color="gray.500">No films items added. Click "+ Add Row" to add items.</Text>
                  </Td>
                </Tr>
              ) : (
                items.map((item, idx) => (
                  <Tr key={item._k ?? idx}>
                    <Td py={1} fontSize="xs">{idx + 1}</Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Enter item name" maxLength={200}
                        // An item is named as typed ("Binding glue", "Board 23×36", "Form  GLUE"): no title case, only its first letter a capital
                        isName={false}
                        value={item.itemName}
                        onChange={(e) => handleItemChange("films", idx, "itemName", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", minWidth: "150px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        placeholder="Select"
                        value={item.filmType}
                        onChange={(e) => handleItemChange("films", idx, "filmType", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "100px" }}
                      >
                        <option value="Gloss">Gloss</option>
                        <option value="Matte">Matte</option>
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Width"
                        value={item.width}
                        onChange={(e) => handleItemChange("films", idx, "width", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange("films", idx, "quantity", e.target.value)}
                        isReadOnly={quantityLocked}
                        isInvalid={!!lineMessage("films", idx)}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                      <LineHints line={item} duplicate={lineMessage("films", idx)} />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange("films", idx, "unit", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {unitOptions("films", item.unit).map((u) => (
                          <option key={u.value} value={u.value}>{u.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <IconButton
                        size="xs"
                        icon={<FiTrash2 />}
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeItemRow("films", idx)}
                        isDisabled={!canRemoveItem("films") || isJobCardLinked}
                        cursor={!canRemoveItem("films") ? "not-allowed" : "pointer"}
                        opacity={!canRemoveItem("films") ? 0.4 : 1}
                        aria-label="Remove item"
                        title={!canRemoveItem("films") ? "At least one item required" : "Remove item"}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </Box>
      </Box>
    );
  };

  // Render Packing Material table
  const renderPackingTable = () => {
    const items = getItemsByType("packing");
    return (
      <Box>
        <HStack justifyContent="space-between" mb={3}>
          <Text fontWeight="medium" fontSize="xs" color="blue.500">Packing Material Items</Text>
          {!isJobCardLinked && (
            <CustomButton onClick={() => addItemRow("packing")} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              <FiPlus style={{ marginRight: "4px" }} /> Add Row
            </CustomButton>
          )}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50">
              <Tr>
                <Th fontSize="xs" py={2}>#</Th>
                <Th fontSize="xs" py={2}>ITEM NAME *</Th>
                <Th fontSize="xs" py={2}>SPECIFICATION</Th>
                <Th fontSize="xs" py={2}>QTY *</Th>
                <Th fontSize="xs" py={2}>UNIT</Th>
                <Th fontSize="xs" py={2}>ACTION</Th>
              </Tr>
            </Thead>
            <Tbody>
              {items.length === 0 ? (
                <Tr>
                  <Td colSpan={6} textAlign="center" py={4}>
                    <Text fontSize="sm" color="gray.500">No packing material items added. Click "+ Add Row" to add items.</Text>
                  </Td>
                </Tr>
              ) : (
                items.map((item, idx) => (
                  <Tr key={item._k ?? idx}>
                    <Td py={1} fontSize="xs">{idx + 1}</Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Enter item name" maxLength={200}
                        // An item is named as typed ("Binding glue", "Board 23×36", "Form  GLUE"): no title case, only its first letter a capital
                        isName={false}
                        value={item.itemName}
                        onChange={(e) => handleItemChange("packing", idx, "itemName", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", minWidth: "150px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Specification" maxLength={200}
                        value={item.specification}
                        onChange={(e) => handleItemChange("packing", idx, "specification", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "120px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange("packing", idx, "quantity", e.target.value)}
                        isReadOnly={quantityLocked}
                        isInvalid={!!lineMessage("packing", idx)}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                      <LineHints line={item} duplicate={lineMessage("packing", idx)} />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange("packing", idx, "unit", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {unitOptions("packing", item.unit).map((u) => (
                          <option key={u.value} value={u.value}>{u.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <IconButton
                        size="xs"
                        icon={<FiTrash2 />}
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeItemRow("packing", idx)}
                        isDisabled={!canRemoveItem("packing") || isJobCardLinked}
                        cursor={!canRemoveItem("packing") ? "not-allowed" : "pointer"}
                        opacity={!canRemoveItem("packing") ? 0.4 : 1}
                        aria-label="Remove item"
                        title={!canRemoveItem("packing") ? "At least one item required" : "Remove item"}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </Box>
      </Box>
    );
  };

  // Render Other items table
  const renderOthersTable = () => {
    const items = getItemsByType("other");
    return (
      <Box>
        <HStack justifyContent="space-between" mb={3}>
          <Text fontWeight="medium" fontSize="xs" color="blue.500">Other Items</Text>
          {!isJobCardLinked && (
            <CustomButton onClick={() => addItemRow("other")} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
              <FiPlus style={{ marginRight: "4px" }} /> Add Row
            </CustomButton>
          )}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" variant="simple">
            <Thead bg="gray.50">
              <Tr>
                <Th fontSize="xs" py={2}>#</Th>
                <Th fontSize="xs" py={2}>ITEM NAME *</Th>
                <Th fontSize="xs" py={2}>DESCRIPTION</Th>
                <Th fontSize="xs" py={2}>QTY *</Th>
                <Th fontSize="xs" py={2}>UNIT</Th>
                <Th fontSize="xs" py={2}>ACTION</Th>
              </Tr>
            </Thead>
            <Tbody>
              {items.length === 0 ? (
                <Tr>
                  <Td colSpan={6} textAlign="center" py={4}>
                    <Text fontSize="sm" color="gray.500">No other items added. Click "+ Add Row" to add items.</Text>
                  </Td>
                </Tr>
              ) : (
                items.map((item, idx) => (
                  <Tr key={item._k ?? idx}>
                    <Td py={1} fontSize="xs">{idx + 1}</Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Enter item name" maxLength={200}
                        // An item is named as typed ("Binding glue", "Board 23×36", "Form  GLUE"): no title case, only its first letter a capital
                        isName={false}
                        value={item.itemName}
                        onChange={(e) => handleItemChange("other", idx, "itemName", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", minWidth: "150px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Description" maxLength={200}
                        value={item.description}
                        onChange={(e) => handleItemChange("other", idx, "description", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "200px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange("other", idx, "quantity", e.target.value)}
                        isReadOnly={quantityLocked}
                        isInvalid={!!lineMessage("other", idx)}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                      <LineHints line={item} duplicate={lineMessage("other", idx)} />
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange("other", idx, "unit", e.target.value)}
                        isReadOnly={isJobCardLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {unitOptions("other", item.unit).map((u) => (
                          <option key={u.value} value={u.value}>{u.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      <IconButton
                        size="xs"
                        icon={<FiTrash2 />}
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeItemRow("other", idx)}
                        isDisabled={!canRemoveItem("other") || isJobCardLinked}
                        cursor={!canRemoveItem("other") ? "not-allowed" : "pointer"}
                        opacity={!canRemoveItem("other") ? 0.4 : 1}
                        aria-label="Remove item"
                        title={!canRemoveItem("other") ? "At least one item required" : "Remove item"}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </Tbody>
          </Table>
        </Box>
      </Box>
    );
  };

  // Get render function for a tab type
  const getTableRenderer = (tabKey) => {
    switch (tabKey) {
      case "paper": return renderPaperTable;
      case "ink": return renderInkTable;
      case "films": return renderFilmsTable;
      case "packing": return renderPackingTable;
      case "other": return renderOthersTable;
      default: return () => null;
    }
  };

  // Department options; a saved value that is not one of them (inactive department, older free text such as
  // "Production") is kept as an extra option so it still shows
  // Only the Department master's: a built-in name with no department of that name saved nothing (the department was lost)
  const deptOptions = departments.map((d) => ({ value: d._id, label: d.name }));
  const savedDept = formData.requestingDepartment;
  const savedDeptOption = savedDept && !deptOptions.some((o) => String(o.value) === String(savedDept))
    ? {
        value: savedDept,
        label: FALLBACK_DEPARTMENTS.find((d) => d.value === savedDept)?.label
          || savedDept,
      }
    : null;

  // Get item count for each type (for tab badges)
  const getItemCount = (itemType) => getItemsByType(itemType).length;

  // Loading state (includes jobCardLoading: creating from a Job Card fills the items from it, so it is
  // the source document, not a dropdown list). Dropdown lists load inside their own selects.
  if (jobCardLoading) {
    return (
      <Flex justify="center" align="center" minH="200px" direction="column" gap={3}>
        <Spinner size="lg" color="blue.500" />
        {jobCardLoading && <Text fontSize="sm" color="gray.600">Loading Job Card data...</Text>}
      </Flex>
    );
  }

  return (
    <>

      <FormLayout>
        {/* Step bar. This form only creates MRs (/new): with no document yet the steps are not clickable;
            an existing MR opens on MaterialRequisitionDoc, where finished steps can be viewed */}
        <StatusFlowStepper docType="mr" currentStatus="draft" currentStep={mrStepOf(null)} />

        {/* The Job Card already has its main MR: this one can only be a supplementary MR, with the reason */}
        {mainMrOfJobCard && (
          <Alert status="info" borderRadius="md" alignItems="flex-start" mb={4}>
            <AlertIcon mt={1} />
            <Box flex="1">
              <Text fontSize="sm" fontWeight="600">This Job Card already has {mainMrOfJobCard.requisitionNo} ({String(mainMrOfJobCard.mrStatus || "").replace(/_/g, " ")}).</Text>
              <Text fontSize="sm" mb={3}>This MR will be a supplementary MR for extra material, linked to {mainMrOfJobCard.requisitionNo} and approved like any MR. Say why it is needed.</Text>
              <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
                <FormControl isRequired isInvalid={!!errors.suppCategory}>
                  <CustomFormLabel>Reason</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select reason"
                    value={suppReason.category}
                    onChange={(e) => { setSuppReason((r) => ({ ...r, category: e.target.value })); setErrors((prev) => ({ ...prev, suppCategory: null })); }}
                  >
                    {enumOptions("supplementaryReasons").map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </CustomSelect>
                  {errors.suppCategory && <FormErrorMessage>{errors.suppCategory}</FormErrorMessage>}
                </FormControl>
                <FormControl isRequired isInvalid={!!errors.suppText} gridColumn={{ md: "span 2" }}>
                  <CustomFormLabel>Why is it needed?</CustomFormLabel>
                  <Textarea
                    size="sm"
                    rows={2}
                    maxLength={500}
                    value={suppReason.text}
                    onChange={(e) => { setSuppReason((r) => ({ ...r, text: e.target.value })); setErrors((prev) => ({ ...prev, suppText: null })); }}
                    placeholder="e.g. 300 sheets spoiled in make-ready on the press"
                  />
                  {errors.suppText && <FormErrorMessage>{errors.suppText}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>
            </Box>
          </Alert>
        )}

        {/* Main Form Section */}
        <SectionLayout title="Requisition Details">
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            {/* No Job Card: an advance purchase, with why it is bought in advance */}
            {needsOrigin && (
              <>
                <FormControl isRequired isInvalid={!!errors.purpose}>
                  <CustomFormLabel>Purpose</CustomFormLabel>
                  <CustomSelect placeholder="Why buy in advance?" value={purpose.category} onChange={(e) => { setPurpose((p) => ({ ...p, category: e.target.value })); setErrors((prev) => ({ ...prev, purpose: null })); }}>
                    {PURPOSE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </CustomSelect>
                  {errors.purpose && <FormErrorMessage>{errors.purpose}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Purpose note</CustomFormLabel>
                  <CustomInput value={purpose.text} maxLength={500} onChange={(e) => setPurpose((p) => ({ ...p, text: e.target.value }))} placeholder="e.g. mill price rise from 1 Nov" />
                </FormControl>
              </>
            )}
            <FormControl isRequired isInvalid={errors.requestingDepartment}>
              <CustomFormLabel>Requesting Department</CustomFormLabel>
              <CustomSelect
                placeholder="Select Department"
                value={formData.requestingDepartment}
                onChange={(e) => handleChange("requestingDepartment", e.target.value)}
                isLoading={dropdownsLoading}
              >
                {savedDeptOption && (
                  <option value={savedDeptOption.value}>{savedDeptOption.label}</option>
                )}
                {deptOptions.map((dept) => (
                  <option key={dept.value} value={dept.value}>
                    {dept.label}
                  </option>
                ))}
              </CustomSelect>
              {errors.requestingDepartment && (
                <FormErrorMessage>{errors.requestingDepartment}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.urgencyLevel}>
              <CustomFormLabel>Urgency Level</CustomFormLabel>
              <CustomSelect
                value={formData.urgencyLevel}
                onChange={(e) => handleChange("urgencyLevel", e.target.value)}
              >
                {enumOptions("urgencyLevels").map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </CustomSelect>
              {errors.urgencyLevel && (
                <FormErrorMessage>{errors.urgencyLevel}</FormErrorMessage>
              )}
            </FormControl>

            <DateInputField
              label="Required Date"
              value={formData.requiredDate}
              onChange={(val) => handleChange("requiredDate", val)}
              isRequired
              minDate={getTodayForInput()}
              error={errors.requiredDate}
              onClearError={() => setErrors((prev) => ({ ...prev, requiredDate: null }))}
              maxW="160px"
            />


            {/* Item Type Multi-Select Dropdown */}
            <FormControl isRequired isInvalid={errors.itemTypes}>
              <CustomFormLabel>
                Item Type
                {isJobCardLinked && (
                  <Badge ml={2} colorScheme="orange" fontSize="xs">{isSupplementary ? "From Job Card · enter the extra quantity" : "Locked · from Job Card"}</Badge>
                )}
              </CustomFormLabel>
              <CustomMultiSelect
                options={ITEM_TYPE_OPTIONS.map((o) => ({ label: o.label, value: o.key }))}
                value={selectedItemTypes}
                onChange={handleItemTypesChange}
                placeholder="Select Item Types"
                isdisabled={isJobCardLinked}
                hideSelectAll
              />
              {errors.itemTypes && (
                <FormErrorMessage>{errors.itemTypes}</FormErrorMessage>
              )}
            </FormControl>

            {/* Remarks - Full Width */}
            <FormControl gridColumn="1 / -1">
              <CustomFormLabel>Remarks</CustomFormLabel>
              <Textarea
                placeholder="Add any notes or special instructions..."
                value={formData.remarks}
                onChange={(e) => handleChange("remarks", e.target.value)}
                rows={2}
                resize="none"
                fontSize="0.75rem"
                size="sm"
                bg="white"
                borderColor="#e2e8f0"
                _hover={{ borderColor: "#cbd5e0" }}
                _focus={{ borderColor: focusColor, boxShadow: `0 0 0 1px ${focusColor}` }}
              />
            </FormControl>
          </SimpleGrid>
        </SectionLayout>

        {/* Items Tabbed Section - Only show if item types are selected */}
        {selectedItemTypes.length > 0 && (
          <Box mt={4} w="100%">
            <SectionLayout>
              <Box w="100%">
                {errors.items && (
                  <Alert status="error" mb={3} py={1} fontSize="xs">
                    <AlertIcon boxSize="14px" />
                    {errors.items}
                  </Alert>
                )}

                <Box border="1px solid" borderColor="gray.200" borderRadius="md" overflow="hidden">
                  <Tabs
                    index={activeTabIndex}
                    onChange={setActiveTabIndex}
                    variant="unstyled"
                    size="sm"
                  >
                    <TabList bg="gray.50" borderBottom="1px solid" borderColor="gray.200">
                      {visibleTabs.map((tab) => (
                        <Tab
                          key={tab.key}
                          fontSize="xs"
                          fontWeight="medium"
                          py={2}
                          px={4}
                          borderRight="1px solid"
                          borderColor="gray.200"
                          color="gray.600"
                          _selected={{
                            color: "blue.600",
                            bg: "white",
                            borderBottom: "2px solid",
                            borderBottomColor: "blue.500",
                            marginBottom: "-1px",
                          }}
                          _hover={{ bg: "gray.100" }}
                        >
                          <HStack spacing={1}>
                            <Icon as={tab.Icon} boxSize="14px" />
                            <Text>{tab.label}</Text>
                            {getItemCount(tab.key) > 0 && (
                              <Badge colorScheme="blue" fontSize="10px" ml={1}>
                                {getItemCount(tab.key)}
                              </Badge>
                            )}
                          </HStack>
                        </Tab>
                      ))}
                    </TabList>

                    <TabPanels>
                      {visibleTabs.map((tab) => (
                        <TabPanel
                          key={tab.key}
                          p={4}
                          bg="white"
                        >
                          {getTableRenderer(tab.key)()}
                        </TabPanel>
                      ))}
                    </TabPanels>
                  </Tabs>
                </Box>
              </Box>
            </SectionLayout>
          </Box>
        )}

        {/* Message when no item types selected */}
        {selectedItemTypes.length === 0 && (
          <Box mt={4} w="100%">
            <SectionLayout>
              <Alert status="info" py={3}>
                <AlertIcon />
                <Text fontSize="sm">Please select at least one Item Type from the dropdown above to add materials.</Text>
              </Alert>
            </SectionLayout>
          </Box>
        )}
        {/* Action Buttons: the new MR is saved as a draft and opens on its own page, where it is checked and
            submitted for approval (user decision 2026-10-22: no submit from this form) */}
        <ButtonsLayout>
          <CustomButton
            onClick={handleSave}
            isLoading={submitting}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            Save as Draft
          </CustomButton>
          <CustomButton
            designType={3}
            onClick={() => navigate("/admin/inventory/material-requisition")}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            Cancel
          </CustomButton>
        </ButtonsLayout>

        {confirmDialog}
        {leaveDialog}

        {/* Quick-add modals for the item tables (mounted only while open) */}
        {quickAdd?.type === "paper" && (
          <PaperFormModal
            isOpen
            onClose={() => setQuickAdd(null)}
            onSuccess={handleQuickAddSuccess}
          />
        )}
        {quickAdd?.type === "ink" && (
          <CustomInkAndChemical
            isOpen
            onClose={() => setQuickAdd(null)}
            onSuccess={handleQuickAddSuccess}
            initialName={quickAdd.initialName}
          />
        )}
      </FormLayout>
    </>
  );
}
