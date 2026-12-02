import { useState, useEffect, useMemo, useRef } from "react";
import { Navigate } from "react-router-dom";
import { formatDateForInput, getTodayForInput } from "../../../utils/dateHelpers";
import { inStockWords } from "../../../shared/doc/format";
import { docUrlOf, viewUrlOf, isRfqDraft } from "../utils/docLifecycle";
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
  Spinner,
  Flex,
  HStack,
  Checkbox,
  Input,
  InputGroup,
  InputLeftElement,
  Icon,
  VStack,
  Tooltip,
  IconButton,
  useDisclosure,
  Button,
  Select,
} from "@chakra-ui/react";
import { FiSearch, FiUser, FiPhone, FiCreditCard, FiSave, FiAlertCircle, FiPlus, FiTrash2 } from "react-icons/fi";
import SupplierFormModal from "../../master/pages/Supplier/SupplierFormModal";
import { useFormState } from "../../../hooks/useFormState";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { qk, useFormDocQuery, useDocActions } from "../../../api/query";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import { StepBar, DocumentInfoCard, getStepForStatus, ActivityTimeline } from "../components";
import useStepView from "../hooks/useStepView";
import useUnsavedChanges from "../hooks/useUnsavedChanges";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { snapshotOf } from "../utils/unsavedChanges.js";
import { reachedStepOf } from "../utils/stepView.js";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import DateInputField from "../../../components/forms/DateInputField";
import { vendorRFQService, materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { useQuery } from "@tanstack/react-query";
import EarlierRfqPanel from "../components/EarlierRfqPanel";
import { supplierService } from "../../../api/services";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { useFormDefaults } from "../../../hooks/useFormDefaults";

// MR RFQ plan line -> RFQ item. Quantity is what still needs an RFQ (computed by the backend).
const inKg = (value) => Math.round(value * 1000) / 1000;
/**
 * What a plan line is asked in: a paper is counted in sheets and bought by the Kg, so it opens in Kg with its sheets kept
 * beside it; the buyer may ask a supplier who sells otherwise in Sheets or Ream (buyUnits), and the sheets never change
 */
const buyingTerms = (item) => {
  const stockQuantity = item.rfqQuantity || item.toRfq || 0;
  const stockUom = item.unit || "Pcs";
  const buyUnits = item.buyUnits || [];
  // The item's purchase unit when it has one (report 2026-12-01: ERPNext purchase_uom), else by the Kg, else in stock
  const own = item.purchaseUom === stockUom ? { unit: stockUom, perUnit: 1 } : buyUnits.find((u) => u.unit === item.purchaseUom);
  const kg = own || buyUnits.find((u) => u.unit === "Kg");
  return { stockQuantity, stockUom, buyUnits, quantity: kg ? inKg(stockQuantity / kg.perUnit) : stockQuantity, unit: kg ? kg.unit : stockUom, conversionFactor: kg?.perUnit ?? 1 };
};
/** The same line asked in another unit: its sources too, each in the line's unit */
const inUnit = (line, unit) => {
  const conversionFactor = line.buyUnits?.find((u) => u.unit === unit)?.perUnit ?? 1;
  const convert = (value) => (unit === line.stockUom ? value * line.conversionFactor : value * line.conversionFactor / conversionFactor);
  return { ...line, unit, conversionFactor, quantity: unit === line.stockUom ? line.stockQuantity : inKg(line.stockQuantity / conversionFactor), sources: line.sources?.map((src) => ({ ...src, quantity: inKg(convert(Number(src.quantity) || 0)) })) };
};

// The plan line is the MR line itself, so its _id is the MR line id (mrItemId).
const mapPlanItemToRfqItem = (item) => ({
  mrItemIndex: item.index,
  mrItemId: item.mrItemId || item._id || null,
  itemType: item.itemType || "other",
  item: item.item?._id || item.item || "",
  itemName: item.item?.paperName || item.item?.materialName || item.itemName || "Item",
  itemCode: item.itemCode || "",
  hsnCode: item.hsnCode || "",
  ...buyingTerms(item),
  specification: item.specification || "",
  deliveryLocation: "",
  requestedGsm: item.itemType === "paper" ? (item.item?.gsm || item.gsm || null) : null,
  requestedSizeLength: item.itemType === "paper" ? (item.item?.sizeLength || item.length || "") : "",
  requestedSizeWidth: item.itemType === "paper" ? (item.item?.sizeWidth || item.width || "") : "",
});

// Several MRs in one RFQ (#9): lines for the same item (master item, else type + name) and unit are combined
const idText = (v) => (v && typeof v === "object" ? v._id || "" : v || "");
// Item types as RFQs group them ("chemical" is the Ink & chemicals master)
const itemTypeKeyOf = (type) => (String(type || "").toLowerCase() === "chemical" ? "ink" : String(type || "").toLowerCase() || "other");

const lineKey = (line) => `${line.itemType}:${idText(line.item) || String(line.itemName || "").trim().toLowerCase()}:${String(line.unit || "").trim().toLowerCase()}`;
/** The MR lines a line serves: its sources, or the RFQ's own MR for a plain line */
const sourcesOfLine = (line, primaryMr) => (line.sources?.length
  ? line.sources
  : primaryMr ? [{ materialRequisition: primaryMr, mrItemId: line.mrItemId, mrItemIndex: line.mrItemIndex, quantity: Number(line.quantity) || 0 }] : []);
/** Add an MR's lines to the RFQ lines: a matching line gets the MR as one more source, otherwise a new line */
const mergeMrLines = (lines, mrId, newLines, primaryMr) => {
  const out = lines.map((line) => ({ ...line, sources: line.sources ? [...line.sources] : undefined }));
  newLines.forEach((add) => {
    const source = { materialRequisition: mrId, mrItemId: add.mrItemId, mrItemIndex: add.mrItemIndex, quantity: Number(add.quantity) || 0 };
    const match = out.find((line) => lineKey(line) === lineKey(add));
    if (match) {
      match.sources = [...sourcesOfLine(match, primaryMr), source];
      match.quantity = match.sources.reduce((t, src) => t + (Number(src.quantity) || 0), 0);
      match.mrItemId = null;
      match.mrItemIndex = null;
    } else {
      out.push({ ...add, mrItemId: null, mrItemIndex: null, sources: [source] });
    }
  });
  return out;
};
/** Take an MR out of the RFQ lines (lines left with nothing are removed) */
const removeMrLines = (lines, mrId, primaryMr) => lines
  .map((line) => {
    const sources = sourcesOfLine(line, primaryMr).filter((src) => idText(src.materialRequisition) !== String(mrId));
    if (!sources.length) return null;
    return { ...line, sources, quantity: sources.reduce((t, src) => t + (Number(src.quantity) || 0), 0) };
  })
  .filter(Boolean);

/**
 * Vendor RFQ form: creates an RFQ (/new) and edits a DRAFT RFQ (/edit/:id). Routed only there (routesRegistry,
 * rendered without props). Once sent, an RFQ lives on its document page (VendorRFQDoc): quotes, comparison,
 * supplier selection and Create PO happen there only; opening /edit/:id of a sent RFQ goes to that page.
 */
export default function VendorRFQForm() {
  const { options: enumOptions, labelOf: enumLabel } = useInventoryEnums();

  // Use centralized form state hook
  const {
    id,
    navigate,
    location,
    loading,
    setLoading,
    saving,
    setSaving,
    errors,
    setErrors,
    showSuccess,
    showError,
    showWarning,
  } = useFormState();

  // Create (/new) or edit a draft (/edit/:id)
  const isEditMode = !!id;
  const isCreateMode = !id;

  // Fetch dropdowns using centralized hook with caching
  // Note: Suppliers are NOT fetched here - they are fetched separately based on item types
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    materialRequisitions: {
      endpoint: "/inventory/material-requisition",
      params: {
        status: "all",
        limit: 500,
        // Purchasing starts after the review decision: approved MRs that are not fully issued
        filter: JSON.stringify({ mrStatus: { $in: ["approved", "partially_fulfilled"] }, approvedAt: { $ne: null } }),
      },
    },
  });
  const { data: freshDropdowns, loading: readyMRsLoading } = useMultipleDropdowns(
    { readyMRs: { endpoint: "/inventory/rfq/ready-for-rfq", params: { limit: 200 } } },
    { useCache: false }
  );

  const { materialRequisitions = [] } = dropdowns;
  const { readyMRs = [] } = freshDropdowns;
  // Suppliers state - fetched separately based on item types
  const [suppliers, setSuppliers] = useState([]);
  const [suppliersLoading, setSuppliersLoading] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState("");
  // Re-order MR (after a debit note): the old RFQ's quotes from other suppliers, carried into this RFQ when ticked
  const [carriedPicked, setCarriedPicked] = useState(() => new Set());

  // Add New Supplier modal
  const supplierModal = useDisclosure();

  // The loaded RFQ as returned by the API
  const [rfqRaw, setRfqRaw] = useState(null);

  // Form as loaded (unsaved-changes check before an earlier step is opened)
  const [snapshot, setSnapshot] = useState(null);

  const [formData, setFormData] = useState({
    rfqNumber: "",
    materialRequisition: "",
    responseDeadline: "",
    expectedDeliveryDate: "",
    // Days the quote should be valid for, and our payment terms, one for every supplier (they quote on them and cannot
    // change them): the factory's settings (purchasing.quote_validity_days, purchasing.default_payment_terms) once loaded
    quotationValidity: "",
    paymentTerms: "",
    deliveryTerms: "",
    specialInstructions: "",
    remarks: "",
    suppliers: [],
    suppliersList: [], // Full supplier data with quote status
    items: [],
    rfqStatus: "draft",
  });
  // A new RFQ starts on the factory's validity and payment terms (owner 2026-11-22: were a typed 30 days and net_30)
  const formDefaults = useFormDefaults();
  useEffect(() => {
    if (isEditMode || !formDefaults) return;
    setFormData((prev) => ({
      ...prev,
      paymentTerms: prev.paymentTerms || formDefaults.paymentTerms || "",
      quotationValidity: prev.quotationValidity === "" ? (formDefaults.quoteValidityDays ?? "") : prev.quotationValidity,
    }));
  }, [formDefaults, isEditMode]);

  // Step bar (1 Draft, 2 Sent, 3 Responses, 4 Compare, 5 PO created): on this form the RFQ is always a draft
  const rfqStatus = formData.rfqStatus || "draft";
  const isDirty = useUnsavedChanges(formData, isEditMode ? snapshot : null);
  const stepView = useStepView({
    currentStep: getStepForStatus(rfqStatus, "rfq"),
    maxStep: 5,
    reachedStep: reachedStepOf("rfq", rfqRaw),
    isCancelled: false,
    isCreate: !id,
    loaded: !!rfqRaw,
    isDirty,
    onDiscard: () => snapshot && setFormData(snapshotOf(snapshot)),
  });

  // MRs added to a new RFQ besides the first one (#9)
  const [extraMrs, setExtraMrs] = useState([]);
  // One RFQ per item type: the type this RFQ asks for, and the MR's types that still have lines to request
  const [rfqType, setRfqType] = useState("");
  const [typeChoices, setTypeChoices] = useState([]);
  // MR number of an MR id on this RFQ (its own MR, the added ones, or the saved RFQ's list)
  const mrLabel = (mrId) => {
    const key = idText(mrId);
    if (key && key === String(formData?.materialRequisition || "")) return formData.materialRequisitionNo || "MR";
    return extraMrs.find((m) => m._id === key)?.requisitionNo
      || (formData?.materialRequisitions || []).find((m) => m._id === key)?.requisitionNo
      || "MR";
  };

  // MR picker: MRs that still need an RFQ (create) or approved MRs (edit/view), plus the selected MR
  const mrPickerOptions = useMemo(() => {
    const list = isCreateMode ? readyMRs : materialRequisitions;
    const selectedId = formData?.materialRequisition;
    if (!selectedId || list.some((mr) => mr._id === selectedId)) return list;
    return [...list, { _id: selectedId, requisitionNo: formData.materialRequisitionNo || "Selected MR" }];
  }, [isCreateMode, readyMRs, materialRequisitions, formData?.materialRequisition, formData?.materialRequisitionNo]);


  // The item types on the RFQ as one stable string ("ink,paper"): editing a quantity changes
  // formData.items but not this, so the supplier lookup no longer runs on every keystroke
  const itemTypesKey = useMemo(
    () => [...new Set((formData.items || []).map((item) => item.itemType).filter(Boolean))].sort().join(","),
    [formData.items]
  );
  const supplierRequestRef = useRef(0);

  // Fetch suppliers based on item types from loaded items
  const fetchSuppliersByItemTypes = async (typesKey = itemTypesKey) => {
    const requestId = ++supplierRequestRef.current;
    if (!typesKey) {
      setSuppliers([]);
      return;
    }

    setSuppliersLoading(true);
    try {
      const response = await supplierService.getByItemTypes(typesKey);
      if (requestId !== supplierRequestRef.current) return; // a newer lookup superseded this one
      if (response?.status && response.data) {
        setSuppliers(Array.isArray(response.data) ? response.data : []);
      } else {
        setSuppliers([]);
      }
    } catch (error) {
      if (requestId !== supplierRequestRef.current) return;
      console.error("Failed to fetch suppliers by item types:", error);
      setSuppliers([]);
    } finally {
      if (requestId === supplierRequestRef.current) setSuppliersLoading(false);
    }
  };

  // Handler for new supplier created successfully
  // New supplier from the popup: refresh the list and tick it for this RFQ
  const handleNewSupplierSuccess = async (created) => {
    await fetchSuppliersByItemTypes();
    if (created?._id) {
      setFormData((prev) => ({
        ...prev,
        suppliers: prev.suppliers.includes(created._id) ? prev.suppliers : [...prev.suppliers, created._id],
      }));
      setErrors((prev) => ({ ...prev, suppliers: null }));
    }
  };

  // Fetch suppliers when the item types change (after MR is selected)
  useEffect(() => {
    fetchSuppliersByItemTypes(itemTypesKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemTypesKey]);

  // Only a draft is edited here (docstatus 0); a sent / cancelled RFQ opens on its page instead (see the render)
  const loadedNotDraft = !!id && !!rfqRaw && !isRfqDraft(rfqRaw);

  // Define field mappings for RFQ data transformation
  const fieldMap = useMemo(() => ({
    materialRequisition: { type: "id" },
    // Shown even when the MR is no longer approved/open (e.g. fulfilled) and so missing from the dropdowns
    // Every MR of a combined RFQ, for the MR numbers on its lines
    materialRequisitions: {
      transform: (val) => (Array.isArray(val) ? val.map((m) => ({ _id: idText(m), requisitionNo: m?.requisitionNo || "" })) : []),
    },
    materialRequisitionNo: {
      transform: (val, ctx) => ctx?.materialRequisition?.requisitionNo || "",
    },
    // Handle responseDeadline with validUntil fallback
    responseDeadline: {
      transform: (val, ctx) => {
        const date = val || ctx?.validUntil;
        if (!date) return "";
        try {
          return formatDateForInput(date);
        } catch { return ""; }
      },
    },
    expectedDeliveryDate: { type: "date" },
    quotationValidity: { type: "number", default: "" },
    paymentTerms: { default: "" },
    deliveryTerms: { default: "" },
    specialInstructions: { default: "" },
    remarks: { default: "" },
    rfqStatus: { default: "draft" },
    rfqNumber: { default: "" },
    // Special handling for suppliers array (extract IDs from nested structure)
    suppliers: {
      // Withdrawn suppliers are no longer part of the RFQ
      transform: (val) =>
        Array.isArray(val) ? val.filter((s) => s?.responseStatus !== "withdrawn").map((s) => s.supplier?._id || s._id || s) : [],
    },
    // Keep full supplier data for response tracking
    suppliersList: {
      default: [],
      transform: (val, ctx) => ctx?.suppliers || [],
    },
    items: {
      type: "array",
      default: [],
      itemMap: {
        mrItemIndex: { transform: (val) => (val === undefined ? null : val) },
        // MR line id this line requests (kept through edits)
        mrItemId: { transform: (val) => (val && typeof val === "object" ? val._id : val) || null },
        // A combined line's MRs (#9)
        sources: {
          transform: (val) => (Array.isArray(val) && val.length
            ? val.map((src) => ({ materialRequisition: idText(src.materialRequisition), mrItemId: idText(src.mrItemId) || null, mrItemIndex: src.mrItemIndex ?? null, quantity: Number(src.quantity) || 0 }))
            : undefined),
        },
        itemType: { default: "" },
        item: { type: "id" },
        itemName: {
          transform: (val, item) =>
            item?.item?.paperName || item?.item?.materialName || val || "Item",
        },
        quantity: { type: "number", default: 0 },
        unit: { default: "Pcs" },
        specification: { default: "" },
        hsnCode: { default: "" },
        deliveryLocation: { default: "" },
        // Paper-specific specs - try to get from item or from stored values
        requestedGsm: {
          transform: (val, item) => val || item?.item?.gsm || null,
        },
        requestedSizeLength: {
          transform: (val, item) => val || item?.item?.sizeLength || "",
        },
        requestedSizeWidth: {
          transform: (val, item) => val || item?.item?.sizeWidth || "",
        },
      },
    },
  }), []);

  // Load the RFQ through the shared query cache (instant when seen recently, refreshed quietly)
  useFormDocQuery({
    entity: qk.inventory.rfq,
    id,
    fetchFn: vendorRFQService.getById,
    onDoc: (raw) => setRfqRaw(raw || null),
    setFormData,
    setInitialData: (values) => setSnapshot(snapshotOf(values)),
    setLoading,
    onError: (msg) => showError("RFQ not loaded", msg),
    fieldMap,
    enabled: !!id,
  });

  // Saves run as mutations: the RFQ lists, MRs and POs that depend on it are invalidated (no refetch wait)
  const save = useDocActions(qk.inventory.rfq, null, "rfq");

  // Auto-populate from MR when coming from the Material Requisition screen or the Ready for RFQ tab (?mrId=...)
  // ?mrIds=a,b,c (Ready for RFQ: several MRs selected): one RFQ combining them
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const ids = [params.get("mrId"), ...(params.get("mrIds") || "").split(",")].map((v) => (v || "").trim()).filter(Boolean);
    const [first, ...rest] = [...new Set(ids)];
    if (first && !id && formData.materialRequisition !== first && !dropdownsLoading) {
      (async () => {
        // ?itemType= (Vendor RFQ list, "Create RFQ ▸ Paper"): only that type's lines
        const loaded = await handleMRChange(first, params.get("itemType") || "");
        for (const mrId of rest) {
          // eslint-disable-next-line no-await-in-loop
          if (loaded) await handleAddMr(mrId, first);
        }
      })();
    }
  }, [location.search, id, dropdownsLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load the MR's RFQ plan: only quantities that still need an RFQ (stock, earlier RFQs and POs excluded), and only
  // of one item type (one RFQ per type: preferredType, else the MR's first type still to request)
  const handleMRChange = async (mrId, preferredType = "") => {
    setExtraMrs([]);
    if (!mrId) {
      setFormData((prev) => ({ ...prev, materialRequisition: "", items: [] }));
      setTypeChoices([]);
      setRfqType("");
      return false;
    }

    try {
      const response = await materialRequisitionService.getRfqPlan(mrId);
      const plan = response?.data?.data || response?.data;
      if (!plan?.summary?.isApproved) {
        setFormData((prev) => ({ ...prev, materialRequisition: "", items: [] }));
        showWarning("Not Approved", "An RFQ can only be raised for an approved Material Requisition.");
        return false;
      }

      const allToRfq = (plan.items || []).filter((item) => item.toRfq > 0);
      if (allToRfq.length === 0) {
        setFormData((prev) => ({ ...prev, materialRequisition: "", items: [] }));
        showWarning("Nothing Left to Request", "Every item of this Material Requisition is in stock or already in an RFQ.");
        return false;
      }
      const choices = (plan.summary?.byType || []).filter((t) => t.toRfq > 0);
      const type = choices.some((t) => t.itemType === preferredType) ? preferredType : (choices[0]?.itemType || itemTypeKeyOf(allToRfq[0].itemType));
      const itemsToRfq = allToRfq.filter((item) => itemTypeKeyOf(item.itemType) === type);
      setTypeChoices(choices);
      setRfqType(type);

      setFormData((prev) => ({
        ...prev,
        materialRequisition: mrId,
        materialRequisitionNo: plan.summary?.requisitionNo || "",
        items: itemsToRfq.map(mapPlanItemToRfqItem),
      }));
      if (errors.items) {
        setErrors((prev) => ({ ...prev, items: null }));
      }
      return true;
    } catch (error) {
      console.error("Failed to load RFQ plan:", error);
      showError("MR items not loaded", error.message || "Failed to load Material Requisition items");
      return false;
    }
  };

  // Another approved MR in the same RFQ (#9): its items join the matching lines, the supplier sees each item once
  const handleAddMr = async (mrId, primaryMr = formData.materialRequisition) => {
    if (!mrId || String(mrId) === String(primaryMr) || extraMrs.some((m) => m._id === mrId)) return;
    try {
      const response = await materialRequisitionService.getRfqPlan(mrId);
      const plan = response?.data?.data || response?.data;
      if (!plan?.summary?.isApproved) {
        showWarning("Not Approved", "Only approved Material Requisitions can be added to an RFQ.");
        return;
      }
      // Only lines of this RFQ's item type join it (one RFQ per type)
      const itemsToRfq = (plan.items || []).filter((item) => item.toRfq > 0 && (!rfqType || itemTypeKeyOf(item.itemType) === rfqType));
      if (!itemsToRfq.length) {
        showWarning("Nothing Left to Request", `${plan.summary?.requisitionNo || "This MR"} has nothing of this item type left that needs an RFQ.`);
        return;
      }
      setExtraMrs((prev) => [...prev, { _id: mrId, requisitionNo: plan.summary?.requisitionNo || "MR" }]);
      setFormData((prev) => ({ ...prev, items: mergeMrLines(prev.items || [], mrId, itemsToRfq.map(mapPlanItemToRfqItem), primaryMr) }));
    } catch (error) {
      showError("MR items not loaded", error.message || "Failed to load Material Requisition items");
    }
  };

  const handleRemoveMr = (mrId) => {
    setExtraMrs((prev) => prev.filter((m) => m._id !== mrId));
    setFormData((prev) => ({ ...prev, items: removeMrLines(prev.items || [], mrId, prev.materialRequisition) }));
  };

  const handleSupplierToggle = (supplierId) => {
    setFormData((prev) => ({
      ...prev,
      suppliers: prev.suppliers.includes(supplierId)
        ? prev.suppliers.filter((s) => s !== supplierId)
        : [...prev.suppliers, supplierId],
    }));
    // Clear suppliers error when selection changes
    if (errors.suppliers) {
      setErrors((prev) => ({ ...prev, suppliers: null }));
    }
  };

  // Re-order MR: the old RFQ's quotes from other suppliers (empty / applies:false for any other MR)
  const carryQuery = useQuery({
    queryKey: [...qk.inventory.mr.detail(formData.materialRequisition || "none"), "shortfall-sourcing"],
    queryFn: async ({ signal }) => {
      const res = await materialRequisitionService.shortfallSourcing(formData.materialRequisition, { signal });
      return res && typeof res === "object" && "data" in res ? res.data : res;
    },
    // Also for a saved draft: the earlier RFQ is shown there too (read only; carried quotes are chosen at create)
    enabled: !!formData.materialRequisition,
    staleTime: 60 * 1000,
    meta: { silent: true },
  });
  const carrySourcing = carryQuery.data;
  // The earlier RFQ in full (only for a re-order / order-increase MR)
  const earlierQuery = useQuery({
    queryKey: [...qk.inventory.mr.detail(formData.materialRequisition || "none"), "earlier-rfq"],
    queryFn: async ({ signal }) => {
      const res = await materialRequisitionService.earlierRfq(formData.materialRequisition, { signal });
      return res && typeof res === "object" && "data" in res ? res.data : res;
    },
    enabled: !!formData.materialRequisition && !!carrySourcing?.applies,
    staleTime: 60 * 1000,
    meta: { silent: true },
  });
  const earlierRfq = earlierQuery.data;
  // A new RFQ for the same need asks on the earlier RFQ's payment terms (still changeable), once per MR
  const termsFromEarlier = useRef(null);
  useEffect(() => {
    const terms = earlierRfq?.rfq?.paymentTerms;
    if (isEditMode || !terms || termsFromEarlier.current === formData.materialRequisition) return;
    termsFromEarlier.current = formData.materialRequisition;
    setFormData((prev) => (prev.paymentTerms && prev.paymentTerms !== formDefaults?.paymentTerms ? prev : { ...prev, paymentTerms: terms }));
  }, [earlierRfq, isEditMode, formData.materialRequisition, formDefaults]);
  // Valid quotes are ticked by default when they arrive (the buyer can untick)
  useEffect(() => {
    const usable = (carrySourcing?.options || []).filter((o) => !o.expired && o.enough).map((o) => String(o.quoteId));
    setCarriedPicked(new Set(usable));
  }, [carrySourcing]);
  // Quotes are carried only when an RFQ is created (a saved draft keeps what it was created with)
  const carriedChosen = isEditMode ? [] : (carrySourcing?.options || []).filter((o) => !o.expired && o.enough && carriedPicked.has(String(o.quoteId)));
  const toggleCarried = (quoteId) => setCarriedPicked((prev) => {
    const next = new Set(prev);
    if (next.has(quoteId)) next.delete(quoteId); else next.add(quoteId);
    return next;
  });

  // Validate form - returns errors object for useFormSubmit
  const validateForm = () => {
    const newErrors = {};
    if (!formData.materialRequisition) newErrors.materialRequisition = "Material Requisition is required";
    // A carried-over quote counts as a supplier
    if ((!formData.suppliers || formData.suppliers.length === 0) && !carriedChosen.length) newErrors.suppliers = "At least one supplier is required";
    if (!formData.responseDeadline) newErrors.responseDeadline = "Response deadline is required";
    if (!formData.paymentTerms) newErrors.paymentTerms = "Payment terms are required: the suppliers quote on them";
    if (!formData.items || formData.items.length === 0) newErrors.items = "At least one item is required";


    setErrors(newErrors);
    return newErrors;
  };

  // Transform form data for API
  const transformData = (data, mode) => {
    // Set rfqDate to today (start of day) for validation comparison
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const rfqDateISO = today.toISOString();

    return {
      materialRequisition: data.materialRequisition || null,
      rfqDate: rfqDateISO,
      validUntil: data.responseDeadline ? new Date(data.responseDeadline + "T23:59:59").toISOString() : null,
      expectedDeliveryDate: data.expectedDeliveryDate ? new Date(data.expectedDeliveryDate).toISOString() : null,
      paymentTerms: data.paymentTerms || null,
      deliveryTerms: data.deliveryTerms || null,
      specialInstructions: data.specialInstructions || null,
      remarks: data.remarks || null,
      rfqStatus: mode === "draft" ? "draft" : "sent",
      // Days the supplier's quote must stay valid
      quotationValidity: parseInt(data.quotationValidity, 10) || formDefaults?.quoteValidityDays || null,
      // The suppliers chosen below plus those of the carried-over quotes (each once)
      suppliers: [...new Set([...data.suppliers, ...carriedChosen.map((o) => String(o.supplier?._id))])].map((supplierId) => ({ supplier: supplierId })),
      ...(!isEditMode && carriedChosen.length ? { carriedQuotes: carriedChosen.map((o) => ({ fromQuote: String(o.quoteId) })) } : {}),
      items: data.items.map((item) => {
        // Extract item ID - handle both object (populated) and string (ObjectId) formats
        const itemId = typeof item.item === 'object' && item.item !== null
          ? (item.item._id || null)
          : (item.item || null);

        return {
          mrItemIndex: item.mrItemIndex ?? null,
          mrItemId: item.mrItemId || null,
          // A combined line (#9): the MR lines it serves and how much each
          ...(item.sources?.length ? {
            sources: item.sources.map((src) => ({
              materialRequisition: idText(src.materialRequisition),
              mrItemId: idText(src.mrItemId) || null,
              mrItemIndex: src.mrItemIndex ?? null,
              quantity: Number(src.quantity) || 0,
            })),
          } : {}),
          itemType: item.itemType || "other",
          item: itemId,
          itemModel: item.itemType === "paper" ? "Paper" :
                     item.itemType === "ink" ? "InkAndChemical" : null,
          itemName: item.itemName,
          itemCode: item.itemCode || null,
          specification: item.specification || null,
          hsnCode: item.hsnCode || null,
          quantity: parseFloat(item.quantity) || 0,
          unit: item.unit || "Pcs",
          deliveryLocation: item.deliveryLocation || null,
          remarks: item.remarks || null,
          // Paper-specific specs
          requestedGsm: item.requestedGsm || null,
          requestedSizeLength: item.requestedSizeLength || null,
          requestedSizeWidth: item.requestedSizeWidth || null,
        };
      }),
    };
  };

  // useFormSubmit hook for standardized form submission
  const { submitDraft } = useFormSubmit({
    // Its alert above the lines shows the items' message (no toast as well)
    inline: ["items"],
    createFn: (data) => save(vendorRFQService.create, data),
    updateFn: (docId, data) => save(vendorRFQService.update, docId, data),
    id,
    setSubmitting: setSaving,
    setErrors,
    validate: () => validateForm(),
    transformData,
    onSuccess: (res) => {
      showSuccess("Saved", "RFQ saved as draft: send it to the suppliers on its page (step 2)");
      // The saved RFQ opens on its document page (one URL per document), on step 2 "Send"
      const savedId = res?.data?.data?._id || res?.data?._id || id;
      navigate(savedId ? docUrlOf("rfq", savedId) : "/admin/inventory/vendor-rfq");
    },
    // Saved but the submit-for-approval call failed: continue on the saved record (edit URL) so a retry doesn't duplicate it
    onCreated: (newId) => navigate(`/admin/inventory/vendor-rfq/edit/${newId}`, { replace: true }),
    onError: (msg) => showError("RFQ not saved", msg),
  });

  // The form only saves a draft (user decision 2026-10-23): it is sent from the RFQ page, step 2 "Send"
  const handleSubmit = () => submitDraft(formData);

  // Spinner only while the RFQ itself loads; the MR lists load inside the MR select
  if (loading) {
    return (
      <Flex justify="center" align="center" minH="200px">
        <Spinner size="lg" color="blue.500" />
      </Flex>
    );
  }

  // A sent / cancelled RFQ is not edited here: its page has the quotes, comparison, selection and Create PO
  // A sent RFQ is worked on its page: opened in edit mode (the RFQ list's pencil)
  if (loadedNotDraft) return <Navigate to={`${docUrlOf("rfq", id)}?edit=1`} replace />;

  return (
    <>

      <FormLayout>
        {/* Step bar: click a finished step to see it (read-only) */}
        <StepBar stepView={stepView} docType="rfq" currentStatus={rfqStatus} doc={rfqRaw} />

        {/* Document Info Card - the draft being edited */}
        {isEditMode && (
          <DocumentInfoCard
            document={{
              ...formData,
              rfqNumber: formData.rfqNumber || `RFQ-${id?.slice(-6)?.toUpperCase()}`,
              materialRequisition: mrPickerOptions.find(mr => mr._id === formData.materialRequisition),
              createdBy: formData.createdBy,
            }}
            docType="rfq"
            status={formData.rfqStatus || "draft"}
            onLinkClick={(field) => {
              if (field.label === "Linked MRN" && formData.materialRequisition) {
                navigate(viewUrlOf("mr", formData.materialRequisition));
              }
            }}
          />
        )}

        {/* The RFQ's fields */}
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            <FormControl isRequired isInvalid={errors.materialRequisition} isDisabled={isEditMode}>
              <CustomFormLabel>Material Requisition</CustomFormLabel>
              <CustomSelect
                placeholder="Select MR"
                value={formData.materialRequisition}
                onChange={(e) => {
                  handleMRChange(e.target.value);
                  if (errors.materialRequisition) {
                    setErrors((prev) => ({ ...prev, materialRequisition: null }));
                  }
                }}
                isReadOnly={isEditMode}
                isLoading={isCreateMode ? readyMRsLoading : dropdownsLoading}
              >
                {mrPickerOptions.map((mr) => (
                  <option key={mr._id} value={mr._id}>
                    {mr.requisitionNo || mr.mrNumber} {mr.urgencyLevel === "critical" ? "⚠️" : mr.urgencyLevel === "high" ? "!" : ""}
                  </option>
                ))}
              </CustomSelect>
              {errors.materialRequisition && (
                <FormErrorMessage fontSize="xs">{errors.materialRequisition}</FormErrorMessage>
              )}
            </FormControl>

            {/* One RFQ per item type: choose which of the MR's types this RFQ asks for (each type its own RFQ) */}
            {isCreateMode && !!formData.materialRequisition && typeChoices.length > 0 && (
              <FormControl>
                <CustomFormLabel>Item type</CustomFormLabel>
                <CustomSelect
                  value={rfqType}
                  onChange={(e) => handleMRChange(formData.materialRequisition, e.target.value)}
                  isReadOnly={typeChoices.length < 2}
                >
                  {typeChoices.map((t) => (
                    <option key={t.itemType} value={t.itemType}>{t.label} ({t.toRfq} item{t.toRfq === 1 ? "" : "s"})</option>
                  ))}
                </CustomSelect>
                {typeChoices.length > 1 && (
                  <Text fontSize="xs" color="gray.500" mt={0.5}>One RFQ per item type: make another RFQ for the other types.</Text>
                )}
              </FormControl>
            )}

            {/* One RFQ for several MRs (#9): the same item from each MR becomes one line for the supplier */}
            {isCreateMode && !!formData.materialRequisition && (
              <FormControl>
                <CustomFormLabel>Add another MR</CustomFormLabel>
                <CustomSelect
                  placeholder="Combine with…"
                  value=""
                  onChange={(e) => e.target.value && handleAddMr(e.target.value)}
                  isLoading={readyMRsLoading}
                >
                  {readyMRs
                    .filter((mr) => mr._id !== formData.materialRequisition && !extraMrs.some((m) => m._id === mr._id))
                    .map((mr) => (
                      <option key={mr._id} value={mr._id}>{mr.requisitionNo || mr.mrNumber}</option>
                    ))}
                </CustomSelect>
                {extraMrs.length > 0 && (
                  <HStack spacing={1} mt={1} flexWrap="wrap">
                    <Text fontSize="xs" color="gray.600">With:</Text>
                    {extraMrs.map((m) => (
                      <Button key={m._id} size="xs" variant="outline" onClick={() => handleRemoveMr(m._id)} title={`Take ${m.requisitionNo} out of this RFQ`}>
                        {m.requisitionNo} ×
                      </Button>
                    ))}
                  </HStack>
                )}
              </FormControl>
            )}

            <DateInputField
              label="Response Deadline"
              value={formData.responseDeadline}
              onChange={(val) => {
                setFormData((prev) => ({ ...prev, responseDeadline: val }));
                if (errors.responseDeadline) {
                  setErrors((prev) => ({ ...prev, responseDeadline: null }));
                }
              }}
              isRequired
              minDate={getTodayForInput()}
              error={errors.responseDeadline}
              maxW="160px"
            />

            <DateInputField
              label="Expected Delivery Date"
              value={formData.expectedDeliveryDate}
              onChange={(val) => setFormData((prev) => ({ ...prev, expectedDeliveryDate: val }))}
              maxW="160px"
            />

            <FormControl>
              <CustomFormLabel>Quotation Validity (Days)</CustomFormLabel>
              <CustomInput
                type="number"
                placeholder={formDefaults?.quoteValidityDays ? String(formDefaults.quoteValidityDays) : ""}
                value={formData.quotationValidity}
                onChange={(e) => setFormData((prev) => ({ ...prev, quotationValidity: parseInt(e.target.value) || "" }))}
                min={1}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl isRequired isInvalid={!!errors.paymentTerms}>
              <CustomFormLabel>Payment Terms Template</CustomFormLabel>
              <CustomSelect
                placeholder="Select a Payment Terms Template"
                value={formData.paymentTerms}
                onChange={(e) => {
                  setFormData((prev) => ({ ...prev, paymentTerms: e.target.value }));
                  if (errors.paymentTerms) setErrors((prev) => ({ ...prev, paymentTerms: null }));
                }}
              >
                {enumOptions("paymentTerms").map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </CustomSelect>
              {errors.paymentTerms ? (
                <Text fontSize="xs" color="red.500" mt={0.5}>{errors.paymentTerms}</Text>
              ) : (
                <Text fontSize="10px" color="fg.muted" mt={0.5}>
                  {enumOptions("paymentTerms").find((o) => o.value === formData.paymentTerms)?.scheduleWords
                    ? `${enumOptions("paymentTerms").find((o) => o.value === formData.paymentTerms).scheduleWords}. `
                    : ""}Every supplier quotes on these terms; they cannot change them
                </Text>
              )}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Delivery Terms</CustomFormLabel>
              <CustomInput
                placeholder="e.g., FOB, CIF, etc."
                value={formData.deliveryTerms}
                onChange={(e) => setFormData((prev) => ({ ...prev, deliveryTerms: e.target.value }))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl gridColumn={{ md: "span 2" }}>
              <CustomFormLabel>Special Instructions</CustomFormLabel>
              <CustomInput
                placeholder="Enter any special instructions..."
                value={formData.specialInstructions}
                onChange={(e) => setFormData((prev) => ({ ...prev, specialInstructions: e.target.value }))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Remarks</CustomFormLabel>
              <CustomInput
                placeholder="Enter any remarks..."
                value={formData.remarks}
                onChange={(e) => setFormData((prev) => ({ ...prev, remarks: e.target.value }))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
          </SimpleGrid>
        </SectionLayout>

        {/* Re-order after a debit note / order increase: the earlier RFQ in full; on a new RFQ its quotes can be carried over */}
        {(formData.items?.length || 0) > 0 && (
          <EarlierRfqPanel sourcing={carrySourcing} context={earlierRfq} picked={carriedPicked} onToggle={toggleCarried} readOnly={isEditMode} />
        )}

        {/* Enhanced Supplier Selection - Only show when items are loaded */}
        {(formData.items?.length || 0) > 0 ? (
        <Box mt={4} w="100%">
          <SectionLayout>
            <Box w="100%">
              <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                <HStack spacing={2}>
                  <Text fontWeight="medium" fontSize="sm">Select Suppliers</Text>
                  {(formData.suppliers?.length || 0) > 0 && (
                    <Badge colorScheme="blue" fontSize="xs">{formData.suppliers.length} selected</Badge>
                  )}
                  {suppliersLoading && (
                    <Spinner size="xs" color="blue.500" />
                  )}
                  {!suppliersLoading && suppliers.length > 0 && (
                    <Badge colorScheme="purple" fontSize="xs">
                      {suppliers.length} matching supplier{suppliers.length !== 1 ? 's' : ''}
                    </Badge>
                  )}
                </HStack>
                <InputGroup maxW="220px" size="sm">
                  <InputLeftElement pointerEvents="none">
                    <Icon as={FiSearch} color="gray.400" boxSize={3} />
                  </InputLeftElement>
                  <Input
                    placeholder="Search suppliers..."
                    value={supplierSearch}
                    onChange={(e) => setSupplierSearch(e.target.value)}
                    fontSize="xs"
                    borderRadius="md"
                  />
                </InputGroup>
              </HStack>

              {/* Supplier Selection Table */}
              <Box overflowX="auto" maxH="280px" overflowY="auto" border="1px solid" borderColor={errors.suppliers ? "red.500" : "gray.200"} borderRadius="md">
                <Table size="sm" variant="simple">
                  <Thead bg="gray.50" position="sticky" top={0} zIndex={1}>
                    <Tr>
                      <Th px={2} py={1} w="40px"></Th>
                      <Th fontSize="xs" py={1}>Supplier</Th>
                      <Th fontSize="xs" py={1}>Contact Person</Th>
                      <Th fontSize="xs" py={1}>Phone</Th>
                      <Th fontSize="xs" py={1}>Payment Terms</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {/* Add New Supplier row - shown at the top */}
                    <Tr
                      _hover={{ bg: "blue.50" }}
                      cursor="pointer"
                      onClick={supplierModal.onOpen}
                    >
                      <Td px={2} py={1}></Td>
                      <Td colSpan={4} py={2}>
                        <HStack spacing={1}>
                          <Icon as={FiPlus} color="blue.500" boxSize={3} />
                          <Text fontSize="xs" color="blue.500" fontWeight="medium">
                            Add New Supplier
                          </Text>
                        </HStack>
                      </Td>
                    </Tr>
                    {(Array.isArray(suppliers) ? suppliers : [])
                      .filter((supplier) => {
                        // Filter by search
                        if (!supplierSearch) return true;
                        const search = supplierSearch.toLowerCase();
                        return (
                          supplier.supplierName?.toLowerCase().includes(search) ||
                          supplier.supplierCode?.toLowerCase().includes(search) ||
                          supplier.concernPersonName?.toLowerCase().includes(search) ||
                          supplier.email?.toLowerCase().includes(search)
                        );
                      })
                      .map((supplier) => {
                        const isSelected = formData.suppliers.includes(supplier._id);
                        return (
                          <Tr
                            key={supplier._id}
                            bg={isSelected ? "blue.50" : undefined}
                            _hover={{ bg: isSelected ? "blue.100" : "gray.50" }}
                            cursor="pointer"
                            onClick={() => handleSupplierToggle(supplier._id)}
                          >
                            <Td px={2} py={1}>
                              <Checkbox
                                isChecked={isSelected}
                                onChange={() => handleSupplierToggle(supplier._id)}
                                colorScheme="blue"
                                size="sm"
                              />
                            </Td>
                            <Td py={1}>
                              <VStack align="start" spacing={0}>
                                <Text fontSize="xs" fontWeight={isSelected ? "semibold" : "normal"}>
                                  {supplier.supplierName}
                                </Text>
                                {/* Re-order after a debit note: who failed, and whose quote is already carried over */}
                                {String(carrySourcing?.failedPo?.supplier || "") === String(supplier._id) && (
                                  <Text fontSize="xs" color="red.600">Debit note on {carrySourcing.failedPo.poNumber}</Text>
                                )}
                                {carriedChosen.some((o) => String(o.supplier?._id) === String(supplier._id)) && (
                                  <Text fontSize="xs" color="green.700">Quote carried over</Text>
                                )}
                                {supplier.supplierCode && (
                                  <Text fontSize="xs" color="gray.500">
                                    {supplier.supplierCode}
                                  </Text>
                                )}
                              </VStack>
                            </Td>
                            <Td py={1}>
                              <HStack spacing={1}>
                                <Icon as={FiUser} boxSize={3} color="gray.400" />
                                <Text fontSize="xs">{supplier.concernPersonName || "-"}</Text>
                              </HStack>
                            </Td>
                            <Td py={1}>
                              <HStack spacing={1}>
                                <Icon as={FiPhone} boxSize={3} color="gray.400" />
                                <Text fontSize="xs">{supplier.concernPersonPhoneNo || supplier.phoneNo || "-"}</Text>
                              </HStack>
                            </Td>
                            <Td py={1}>
                              {(() => {
                                // The supplier's terms in the words of Master › Reasons › Payment terms (an older typed text as it is)
                                const terms = typeof supplier.paymentTerms === 'string'
                                  ? supplier.paymentTerms
                                  : (supplier.paymentTerms?.name || supplier.paymentTerms?.label || '');
                                const displayTerms = terms ? enumLabel("paymentTerms", terms) : "-";
                                return (
                                  <Tooltip label={terms ? displayTerms : "Not specified"} fontSize="xs">
                                    <HStack spacing={1}>
                                      <Icon as={FiCreditCard} boxSize={3} color="gray.400" />
                                      <Text fontSize="xs" maxW="100px" isTruncated>
                                        {displayTerms}
                                      </Text>
                                    </HStack>
                                  </Tooltip>
                                );
                              })()}
                            </Td>
                          </Tr>
                        );
                      })}
                    {/* Empty state */}
                    {((suppliers || []).filter((s) => {
                        if (!supplierSearch) return true;
                        const search = supplierSearch.toLowerCase();
                        return (
                          s.supplierName?.toLowerCase().includes(search) ||
                          s.supplierCode?.toLowerCase().includes(search) ||
                          s.concernPersonName?.toLowerCase().includes(search)
                        );
                      }).length === 0) && (
                      <Tr>
                        <Td colSpan={5} textAlign="center" py={4}>
                          <Text fontSize="xs" color="gray.500">
                            {supplierSearch ? "No suppliers found matching your search" : "No suppliers available"}
                          </Text>
                        </Td>
                      </Tr>
                    )}
                  </Tbody>
                </Table>
              </Box>

              {/* Selected suppliers summary */}
              {(formData.suppliers?.length || 0) > 0 && (
                <Flex flexWrap="wrap" gap={1} mt={2} pt={2} borderTop="1px solid" borderColor="gray.100">
                  <Text fontSize="xs" color="gray.500" mr={1}>Selected:</Text>
                  {(formData.suppliers || []).map((supplierId) => {
                    const supplier = suppliers.find((s) => s._id === supplierId);
                    return (
                      <Badge
                        key={supplierId}
                        colorScheme="blue"
                        px={1.5}
                        py={0.5}
                        borderRadius="sm"
                        display="flex"
                        alignItems="center"
                        fontSize="xs"
                      >
                        {supplier?.supplierName || supplierId}
                        <Box
                          as="button"
                          ml={1}
                          cursor="pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSupplierToggle(supplierId);
                          }}
                          _hover={{ color: "red.500" }}
                        >
                          ×
                        </Box>
                      </Badge>
                    );
                  })}
                </Flex>
              )}

              {/* Suppliers Error Message */}
              {errors.suppliers && (
                <Text color="red.500" fontSize="xs" mt={2}>{errors.suppliers}</Text>
              )}
            </Box>
          </SectionLayout>
        </Box>
        ) : (
          /* Show message when MR/items not yet selected */
          (
            <Box mt={4} w="100%">
              <SectionLayout>
                <Box w="100%" p={4} bg="gray.50" borderRadius="md" border="1px dashed" borderColor="gray.300" textAlign="center">
                  <Icon as={FiAlertCircle} boxSize={6} color="gray.400" mb={2} />
                  <Text fontSize="sm" color="gray.600" fontWeight="medium">
                    Select a Material Requisition to view matching suppliers
                  </Text>
                  <Text fontSize="xs" color="gray.500" mt={1}>
                    Suppliers will be filtered based on the item types in the selected MR
                  </Text>
                </Box>
              </SectionLayout>
            </Box>
          )
        )}

        {(formData.items?.length || 0) === 0 && errors.items && (
          <Box mt={4} w="100%">
            <SectionLayout>
              <Box w="100%">
                <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                  <Text fontWeight="medium" fontSize="sm">RFQ Items</Text>
                </HStack>
                <Text color="gray.500" fontSize="xs">No items selected. Please select a Material Requisition to load items.</Text>
                <Text color="red.500" fontSize="xs" mt={1}>{errors.items}</Text>
              </Box>
            </SectionLayout>
          </Box>
        )}

        {/* Items Table */}
        {(formData.items?.length || 0) > 0 && (
              <Box mt={4} w="100%">
                <SectionLayout>
                  <Box w="100%">
                    <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                      <Text fontWeight="medium" fontSize="sm">RFQ Items</Text>
                    </HStack>
                  <Box overflowX="auto">
                    <Table size="sm" variant="simple">
                      <Thead>
                        <Tr>
                          <Th fontSize="xs" py={1}>Item</Th>
                          <Th fontSize="xs" py={1} isNumeric>Quantity</Th>
                          <Th fontSize="xs" py={1}>Unit</Th>
                          <Th fontSize="xs" py={1}>Specification</Th>
                          <Th fontSize="xs" py={1}>Delivery Location</Th>
                          <Th fontSize="xs" py={1} w="40px"></Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {(formData.items || []).map((item, index) => (
                          <Tr key={index}>
                            <Td py={1}>
                              <Text fontWeight="medium" fontSize="xs">{item.itemName}</Text>
                              <Text fontSize="xs" color="gray.500">{item.itemType}</Text>
                              {/* Combined line (#9): how much each MR asks */}
                              {item.sources?.length > 0 && (
                                <Text fontSize="xs" color="blue.700">
                                  {item.sources.map((src) => `${mrLabel(src.materialRequisition)}: ${src.quantity}`).join(" · ")}
                                </Text>
                              )}
                            </Td>
                            <Td py={1} isNumeric>
                              <Text fontSize="xs" data-testid="rfq-line-quantity">{item.quantity}</Text>
                              {inStockWords(item) && <Text fontSize="xs" color="gray.500" whiteSpace="nowrap" data-testid="rfq-line-stock">{inStockWords(item)}</Text>}
                            </Td>
                            <Td py={1}>
                              {item.buyUnits?.length > 0 ? (
                                <Select
                                  size="xs" w="80px" aria-label="Unit" value={item.unit}
                                  onChange={(e) => setFormData((prev) => ({ ...prev, items: prev.items.map((line, i) => (i === index ? inUnit(line, e.target.value) : line)) }))}
                                >
                                  {[item.stockUom, ...item.buyUnits.map((u) => u.unit)].map((u) => <option key={u} value={u}>{u}</option>)}
                                </Select>
                              ) : <Text fontSize="xs">{item.unit || "Pcs"}</Text>}
                            </Td>
                            <Td py={1}>
                              <CustomInput
                                value={item.specification || ""}
                                onChange={(e) => {
                                  const updatedItems = [...formData.items];
                                  updatedItems[index].specification = e.target.value;
                                  setFormData((prev) => ({ ...prev, items: updatedItems }));
                                }}
                                placeholder="Specification"
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            </Td>
                            <Td py={1}>
                              <CustomInput
                                value={item.deliveryLocation || ""}
                                onChange={(e) => {
                                  const updatedItems = [...formData.items];
                                  updatedItems[index].deliveryLocation = e.target.value;
                                  setFormData((prev) => ({ ...prev, items: updatedItems }));
                                }}
                                placeholder="Location"
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            </Td>
                            {/* Take an item out of the draft (it stays to buy on its MR); an RFQ keeps at least one */}
                            <Td py={1} px={1}>
                              <Tooltip label={formData.items.length > 1 ? `Remove ${item.itemName} from this RFQ (it stays to buy on its MR)` : "An RFQ needs at least one item"}>
                                <span>
                                  <IconButton
                                    size="xs"
                                    variant="ghost"
                                    colorScheme="red"
                                    icon={<FiTrash2 />}
                                    aria-label={`Remove ${item.itemName}`}
                                    isDisabled={formData.items.length <= 1}
                                    onClick={() => setFormData((prev) => ({ ...prev, items: (prev.items || []).filter((_, i) => i !== index) }))}
                                  />
                                </span>
                              </Tooltip>
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                  </Box>
                </Box>
              </SectionLayout>
            </Box>
        )}

        {/* Activity of the draft: who created / changed it */}
        {isEditMode && <ActivityTimeline docType="rfq" docId={id} refreshKey={rfqRaw?.updatedAt} />}

        {/* Action Buttons: save the draft; it is sent to the suppliers from the RFQ page (step 2) */}
        <ButtonsLayout>
          <CustomButton
            onClick={handleSubmit}
            isLoading={saving}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            <FiSave style={{ marginRight: "4px" }} /> Save Draft
          </CustomButton>
          <CustomButton
            designType={3}
            onClick={() => navigate("/admin/inventory/vendor-rfq")}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            Cancel
          </CustomButton>
        </ButtonsLayout>
      </FormLayout>


      {/* Add New Supplier Modal */}
      <SupplierFormModal
        isOpen={supplierModal.isOpen}
        onClose={supplierModal.onClose}
        onSuccess={handleNewSupplierSuccess}
        initialValues={{ itemTypes: [...new Set((formData.items || []).map((i) => i.itemType).filter(Boolean))] }}
      />
    </>
  );
}
