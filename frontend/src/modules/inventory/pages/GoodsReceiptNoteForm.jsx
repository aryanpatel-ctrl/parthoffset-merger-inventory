import { useState, useEffect, useMemo } from "react";
import { Navigate, Link as RouterLink } from "react-router-dom";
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
  TableContainer,
  IconButton,
  Text,
  Link,
  Spinner,
  Alert,
  AlertIcon,
  HStack,
  VStack,
  Box,
  Input,
  Flex,
  Button,
  Image,
  useDisclosure,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
} from "@chakra-ui/react";
import { DeleteIcon, CloseIcon } from "@chakra-ui/icons";
import { FiArrowLeft, FiSave, FiCornerDownRight, FiXCircle, FiRotateCcw } from "react-icons/fi";
import noImage from "../../../assets/noimage.png";
import { useFormState } from "../../../hooks/useFormState";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { qk, useFormDocQuery, useDocActions } from "../../../api/query";
import { fileUpload } from "../../../Admin/utils/fileUpload";
import { useUser } from "../../../Admin/context/UserContext";
import { grnService, purchaseOrderService, inventorySettingsService, gateEntryService } from "../../../api/services/inventoryModule.service";
import { useQuery } from "@tanstack/react-query";
import FormLayout from "../../../Admin/layouts/FormLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import { StepBar, DocumentInfoCard, getStepForStatus, ReasonDialog } from "../components";
import { grnPageStepsOf } from "../utils/stepView.js";
import useStepView from "../hooks/useStepView";
import useUnsavedChanges from "../hooks/useUnsavedChanges";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { snapshotOf } from "../utils/unsavedChanges.js";
import { reachedStepOf } from "../utils/stepView.js";
import { docstatusOf, docUrlOf, viewUrlOf, DOCSTATUS } from "../utils/docLifecycle";
import useAmend from "../utils/useAmend";
import { usePermission } from "../../../hooks/usePermission";
import { getTodayForInput, formatDateForInput } from "../../../utils/dateHelpers";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import GetItemsFromPos from "../components/GetItemsFromPos";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { PrintButton } from "../../../shared/components/PrintButton";
import DateInputField from "../../../components/forms/DateInputField";
import { fromSheets, isPaperLine, n, sheetRate, toSheets } from "../pallets/sheets";

// Reusable Card Section Component
const CardSection = ({ title, children, bg = "white" }) => (
  <Box
    w="100%"
    bg={bg}
    border="1px solid"
    borderColor="gray.200"
    borderRadius="md"
    p={4}
    mb={4}
  >
    {title && (
      <Text fontWeight="semibold" fontSize="sm" mb={3} pb={2} borderBottom="1px solid" borderColor="gray.100">
        {title}
      </Text>
    )}
    {children}
  </Box>
);

// Info Box Component
const InfoBox = ({ label, value, color }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" mb={1}>{label}</Text>
    <Text fontSize="sm" fontWeight="medium" color={color}>{value || "-"}</Text>
  </Box>
);

// How much of a PO line this receipt may still take: ordered (less what was closed short) × (1 + over-receipt
// tolerance %) in all, less what was received before. The same figure while typing and on save, and the one the
// server checks against (setting over_receipt_tolerance_percent). Less what other GRNs not checked yet (a draft, at
// QC) already hold of the line: the server counts those too (owner 2026-11-16)
const maxReceivableOf = (item, tolerancePercent) => {
  const orderedQty = parseFloat(item.orderedQuantity) || 0;
  const previousReceived = parseFloat(item.previousReceivedQuantity) || 0;
  const inOtherGrns = parseFloat(item.inOtherGrnsQuantity) || 0;
  const expected = Math.max(0, orderedQty - (parseFloat(item.shortClosedQuantity) || 0));
  const allowedInAll = Math.round(expected * (1 + (Number(tolerancePercent) || 0) / 100) * 1e6) / 1e6;
  return Math.max(0, Math.round((allowedInAll - previousReceived - inOtherGrns) * 1e6) / 1e6);
};
// Rows of one PO line stand together: its pallets
const samePoLine = (a, b) => !!a && !!b && a.poItem === b.poItem && (a.poItemId || "") === (b.poItemId || "") && (a.poNumber || "") === (b.poNumber || "");
// A line's date as sent to the server ("" = not given)
const dateOrNull = (value) => (value ? new Date(value).toISOString() : null);

const getDerivedQCStatus = (row) => {
  if (row?.grnStatus === "draft") return "not_started";
  if (row?.grnStatus === "pending_qc") return "pending_qc";
  if (row?.grnStatus === "qc_failed") return "qc_failed";

  const itemStatuses = (row?.items || [])
    .map((item) => item?.qcStatus)
    .filter(Boolean);

  if (!itemStatuses.length) {
    return row?.grnStatus === "cancelled" ? "not_started" : "pending";
  }

  if (itemStatuses.includes("partial")) return "partial";
  if (itemStatuses.includes("pending")) return "pending";

  const uniqueStatuses = new Set(itemStatuses);
  if (uniqueStatuses.size === 1) {
    const [onlyStatus] = uniqueStatuses;
    if (onlyStatus === "passed") return row?.grnStatus === "posted" ? "qc_passed" : "passed";
    if (onlyStatus === "failed") return "failed";
  }

  if (uniqueStatuses.has("passed") && uniqueStatuses.has("failed")) {
    return "partial";
  }

  return row?.grnStatus === "posted" ? "qc_passed" : "passed";
};

// onSaved (optional): called after a workflow action so a parent list (popup view) can reload
export default function GoodsReceiptNoteForm({ id: propId, isReadOnly, onClose, onSaved }) {
  const { options: enumOptions } = useInventoryEnums();

  const {
    id,
    navigate,
    isViewMode: isViewRoute,
    isEditMode: isEditRoute,
    loading,
    setLoading,
    saving,
    setSaving,
    errors,
    setErrors,
    showSuccess,
    showError,
    showWarning,
  } = useFormState({ propId, isReadOnly });
  const { permission: _permission } = useUser(); // eslint-disable-line
  const { hasPermission } = usePermission();


  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    purchaseOrders: {
      // All POs open for receipt (sent/acknowledged/partial); the paginated pending-receipt list stopped at 10
      endpoint: "/inventory/purchase-order/dropdown-for-grn",
      params: {},
    },
    locations: { endpoint: "/inventory/locations/dropdown", params: {} },
  });

  const { purchaseOrders = [], locations = [] } = dropdowns;
  const [selectedPO, setSelectedPO] = useState(null);
  // GRNs of the chosen PO not checked yet (a draft, at QC): they hold part of it, so only the rest is offered here
  const openGrnsOfPo = (selectedPO?.grns || []).filter((g) => ["draft", "pending_qc", "qc_passed", "qc_failed"].includes(g.grnStatus));
  const heldText = (selectedPO?.items || []).filter((l) => (l.inOpenGrnsQty || 0) > 0)
    .map((l) => `${isPaperLine(l) ? `${n(toSheets(l, l.inOpenGrnsQty))} ${l.stockUom}` : `${Number(l.inOpenGrnsQty).toLocaleString("en-IN")} ${l.unit || ""}`} of ${l.itemName}`).join(", ");
  const [grnData, setGrnData] = useState(null);
  // Form as loaded (unsaved-changes check before an earlier step is opened)
  const [snapshot, setSnapshot] = useState(null);

  const [formData, setFormData] = useState({
    purchaseOrder: "",
    receiptDate: getTodayForInput(),
    challanNumber: "",
    challanDate: "",
    vehicleNumber: "",
    transporterName: "",
    lrNumber: "",
    lotNumber: "",
    supplierInvoiceNo: "",
    supplierInvoiceDate: "",
    driverName: "",
    numberOfPackages: "",
    receivingWarehouse: "",
    gateEntry: "",
    dcChallan: null,
    qcStatus: "pending",
    qcInspector: "",
    qcDate: "",
    qcRemarks: "",
    remarks: "",
    items: [],
    attachments: [],
    // More POs of the same supplier and plant on this receipt (report 2026-12-01 item 18); the first is purchaseOrder
    purchaseOrders: [],
    // Why more than a PO line's allowance is received (ERPNext's Role Allowed to Over Deliver/Receive; report 2026-12-01 item 20)
    overReceiptReason: "",
  });

  const photoUrl = import.meta.env.VITE_PHOTO_URL;
  const dcChallanModal = useDisclosure();

  const fieldMap = useMemo(() => ({
    purchaseOrder: { type: "id" },
    receiptDate: { type: "date" },
    challanNumber: { default: "" },
    challanDate: { type: "date" },
    vehicleNumber: { default: "" },
    transporterName: { default: "" },
    lrNumber: { default: "" },
    lotNumber: { default: "" },
    supplierInvoiceNo: { default: "" },
    supplierInvoiceDate: { type: "date" },
    driverName: { default: "" },
    numberOfPackages: { default: "" },
    receivingWarehouse: { type: "id" },
    dcChallan: { default: null },
    qcStatus: { transform: (val, ctx) => val || ctx?.grnStatus || "pending" },
    qcInspector: { transform: (val, ctx) => ctx?.qualityCheckedBy?._id || val || "" },
    qcDate: {
      transform: (val, ctx) => {
        const date = ctx?.qualityCheckDate || val;
        if (!date) return "";
        return formatDateForInput(date);
      },
    },
    qcRemarks: { transform: (val, ctx) => ctx?.qualityCheckNotes || val || "" },
    remarks: { transform: (val, ctx) => ctx?.remarks || val || "" },
    attachments: {
      type: "array",
      default: [],
      transform: (val, ctx) => {
        // Handle attachments from either direct field or ctx
        const attachments = val || ctx?.attachments || [];
        return Array.isArray(attachments) ? attachments : [];
      },
    },
    items: {
      type: "array",
      default: [],
      itemMap: {
        poItem: { transform: (val, item) => val ?? item?.poItemIndex ?? 0 },
        itemType: { default: "" },
        // Backend uses 'item' field for ObjectId reference
        item: { transform: (val, item) => val?._id || val || item?.item?._id || item?.item || "" },
        itemId: { transform: (val, item) => val?._id || val || item?.item?._id || item?.item || "" },
        itemModel: { transform: (val, item) => val || item?.itemModel || "" },
        itemCode: { default: "" },
        itemName: { transform: (val, item) => item?.item?.paperName || item?.item?.inkName || item?.item?.materialName || val || "Item" },
        specification: { default: "" },
        unit: { default: "Pcs" },
        rate: { type: "number", default: 0 },
        orderedQuantity: { transform: (val, item) => val ?? item?.orderedQty ?? 0 },
        previousReceivedQuantity: { transform: (val, item) => val ?? item?.previousReceivedQty ?? 0 },
        receivedQuantity: { transform: (val, item) => val ?? item?.receivedQty ?? 0 },
        acceptedQuantity: { transform: (val, item) => val ?? item?.acceptedQty ?? 0 },
        rejectedQuantity: { transform: (val, item) => val ?? item?.rejectedQty ?? 0 },
        challanQuantity: { transform: (val, item) => val ?? item?.challanQty ?? "" },
        // Paper, a row a pallet: the sheets counted, and the challan's sheets on the first row of its PO line
        stockUom: { transform: (val, item) => val ?? item?.stockUom ?? "" },
        conversionFactor: { transform: (val, item) => val ?? item?.conversionFactor ?? 1 },
        poItemId: { transform: (val) => val || null },
        sheets: { transform: (val, item) => val ?? item?.countedSheets ?? "" },
        challanSheets: { transform: (val) => val ?? "" },
        orderedSheets: { transform: (val, item) => val ?? item?.orderedStockQty ?? 0 },
        varianceCode: { transform: (val, item) => val ?? item?.varianceReason?.code ?? "" },
        rejectionReason: { default: "" },
        rejectionReasonCode: { default: "" },
        amount: { type: "number", default: 0 },
        batchNumber: { default: "" },
        expiryDate: { type: "date" },
        manufacturingDate: { type: "date" },
        retestDate: { type: "date" },
        storageLocation: { type: "id" },
        qcStatus: { default: "pending" },
        qcNotes: { transform: (val, item) => val || item?.qcRemarks || "" },
      },
    },
  }), []);

  // Load the GRN through the shared query cache (instant when seen recently, refreshed quietly)
  useFormDocQuery({
    entity: qk.inventory.grn,
    id,
    fetchFn: grnService.getById,
    onDoc: (raw) => {
      setGrnData(raw);
      setSelectedPO(raw.purchaseOrder);
    },
    setFormData,
    setInitialData: (values) => setSnapshot(snapshotOf(values)),
    setLoading,
    onError: (msg) => showError("GRN not loaded", msg),
    fieldMap,
    enabled: !!id,
  });

  // Step bar: finished steps open read-only (?step=<n>; in the list's popup, in state)
  const grnStatus = grnData?.grnStatus || "draft";
  const currentStatusStep = getStepForStatus(grnStatus, "grn");
  const isDirty = useUnsavedChanges(formData, isEditRoute ? snapshot : null);
  const stepView = useStepView({
    currentStep: currentStatusStep,
    maxStep: 4,
    reachedStep: reachedStepOf("grn", grnData),
    isCancelled: grnStatus === "cancelled",
    isCreate: !id,
    loaded: !!grnData,
    isDirty,
    onDiscard: () => snapshot && setFormData(snapshotOf(snapshot)),
    local: !!propId,
  });
  // Viewing an earlier step: the page is read-only, whichever route it is on
  const isViewMode = isViewRoute || stepView.isViewingPast;
  const isEditMode = isEditRoute && !stepView.isViewingPast;
  const viewStep = stepView.viewStep ?? currentStatusStep;

  // GRN actions run as mutations. They invalidate the GRN lists, the PO (received qty), stock,
  // the stock ledger and purchase returns. `act` also waits for this GRN's fresh copy (the form
  // stays open); `save` does not (the form navigates away).
  const act = useDocActions(qk.inventory.grn, id, "grn");
  const save = useDocActions(qk.inventory.grn, null, "grn");

  const isQCMode = grnData?.grnStatus === "pending_qc";
  const isQCComplete = ["qc_passed", "qc_failed"].includes(grnData?.grnStatus);
  const isPosted = grnData?.grnStatus === "posted";
  // docstatus 1 (posted) / 2 (cancelled): content frozen, the form is read-only
  const docstatus = grnData ? docstatusOf(grnData, "grn") : DOCSTATUS.DRAFT;
  const isCancelled = docstatus === DOCSTATUS.CANCELLED;
  // Sent to QC (pending / QC done): what was received is fixed (the server takes only attachments then); the
  // receiver changes it back in draft (Reset QC) or cancels the GRN
  const isLocked = !!id && (isPosted || docstatus !== DOCSTATUS.DRAFT || (!!grnData && grnData.grnStatus !== "draft"));
  const readOnly = isViewMode || isLocked;
  // Cancel after the draft stage (a draft is deleted instead); Amend a cancelled GRN
  // Beyond a PO line's over-receipt allowance, with a reason (report 2026-12-01 item 20)
  const mayOverReceive = hasPermission("overDeliveryReceipt_allow");
  const canCancel = !!id && !!grnData && !isCancelled && grnData.grnStatus !== "draft" && hasPermission("grn_update");
  const canAmend = !!id && isCancelled && hasPermission("grn_create");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { amend, amending } = useAmend({ docType: "grn", amendFn: grnService.amend, invalidate: "grn", onBeforeNavigate: onClose });

  const activeStep = useMemo(() => {
    if (!id) return 1;
    if (isViewMode && viewStep) return viewStep;
    if (isQCMode) return 2;
    if (isQCComplete) return 3;
    if (isPosted) return 4;
    return 1;
  }, [id, isViewMode, viewStep, isQCMode, isQCComplete, isPosted]);

  // One PO line as a receipt line (its PO's number kept: one GRN may take several POs of the supplier)
  const lineOfPo = (po, item, index) => {
    const orderedQty = item.quantity || 0;
    const previousReceivedQty = item.receivedQty || 0;
    // Closed short by a debit note = will never come
    const shortClosedQty = item.shortClosedQty || 0;
    // Still open: less what GRNs not checked yet already hold (the server's openToReceiveQty)
    const inOtherGrns = item.inOpenGrnsQty || 0;
    const pendingQty = item.openToReceiveQty ?? Math.max(0, orderedQty - previousReceivedQty - shortClosedQty - inOtherGrns);
    // Backend uses 'item' field, support both for compatibility
    const itemRef = item.item || item.itemId;
    // Same rate the server stores: taxable value per unit (after discounts)
    const unitRate = item.quantity > 0 && item.taxableAmount != null
      ? Math.round((item.taxableAmount / item.quantity) * 100) / 100
      : item.rate || item.unitPrice || 0;
    return {
      poItem: index,
      poItemId: item._id,
      poNumber: po.poNumber || "",
      itemType: item.itemType,
      item: itemRef?._id || itemRef || "",  // ObjectId reference for backend
      itemId: itemRef?._id || itemRef || "", // Keep for display/compatibility
      itemModel: item.itemModel || (item.itemType === "paper" ? "Paper" : "InkAndChemical"),
      itemCode: item.itemCode || "",
      itemName: itemRef?.paperName || itemRef?.inkName || itemRef?.materialName || item.itemName || "Item",
      specification: item.specification || "",
      unit: item.unit || "Pcs",
      stockUom: item.stockUom || "",
      conversionFactor: item.conversionFactor || 1,
      sheets: item.itemType === "paper" && item.stockUom ? toSheets(item, pendingQty) : "",
      challanSheets: "",
      orderedSheets: toSheets(item, orderedQty),
      rate: unitRate,
      orderedQuantity: orderedQty,
      previousReceivedQuantity: previousReceivedQty,
      shortClosedQuantity: shortClosedQty,
      inOtherGrnsQuantity: inOtherGrns,
      otherGrnNumbers: item.openGrnNumbers || "",
      receivedQuantity: pendingQty,
      acceptedQuantity: pendingQty,
      rejectedQuantity: 0,
      amount: pendingQty * unitRate,
      batchNumber: "",
      manufacturingDate: "",
      expiryDate: "",
      retestDate: "",
      storageLocation: "",
      qcStatus: "pending",
    };
  };

  const loadPODetails = async (poId) => {
    setLoading(true);
    try {
      const response = await purchaseOrderService.getById(poId);
      if (response?.status && response.data) {
        const po = response.data?.data || response.data;
        setSelectedPO(po);
        // The same PO loaded again (the opening effect run twice) changes nothing: what was already typed on its lines stays
        setFormData((prev) => (prev.purchaseOrder === po._id && prev.items?.length ? prev : {
          ...prev,
          purchaseOrder: po._id,
          items: po.items?.map((item, index) => lineOfPo(po, item, index)) || [],
        }));
      }
    } catch {
      showError("PO not loaded", "Failed to load Purchase Order details");
    } finally {
      setLoading(false);
    }
  };

  const handlePOChange = async (poId) => {
    if (!poId) {
      setSelectedPO(null);
      setFormData((prev) => ({ ...prev, purchaseOrder: "", purchaseOrders: [], items: [] }));
      return;
    }
    setFormData((prev) => ({ ...prev, purchaseOrders: [] }));
    await loadPODetails(poId);
  };

  // Get items from POs (report 2026-12-01 item 18): another open PO of the same supplier and plant on this receipt,
  // its lines added below the first PO's (each keeps its own PO line)
  const addMorePo = async (poId) => {
    if (!poId) return;
    try {
      const response = await purchaseOrderService.getById(poId);
      const po = response?.data?.data || response?.data;
      if (!po?._id) return;
      setFormData((prev) => ((prev.purchaseOrders || []).includes(String(po._id)) || String(prev.purchaseOrder) === String(po._id) ? prev : {
        ...prev,
        purchaseOrders: [...(prev.purchaseOrders || []), String(po._id)],
        items: [...prev.items, ...(po.items || []).map((item, index) => lineOfPo(po, item, index))],
      }));
    } catch (e) {
      showError("PO not loaded", e?.message || "Could not load the PO's lines");
    }
  };
  const dropMorePo = (poId) => setFormData((prev) => {
    const number = (poOptions.find((p) => String(p._id) === String(poId)) || {}).poNumber;
    return { ...prev, purchaseOrders: (prev.purchaseOrders || []).filter((x) => x !== String(poId)), items: prev.items.filter((it) => !number || it.poNumber !== number) };
  });

  // Over-receipt tolerance from the server, so the cap here is the one the GRN is checked against
  // Open, ordered gate entries of the chosen PO (#29): choosing one fills the header and the challan quantities
  const gateEntries = useQuery({
    queryKey: ["inventory", "gateEntry", "open", String(formData.purchaseOrder || "")],
    queryFn: async ({ signal }) => (await gateEntryService.getAll({ entryStatus: "open", unordered: "false", limit: 100 }, { signal }))?.data?.data ?? [],
    enabled: !!formData.purchaseOrder && !id,
  });
  const gateEntriesForPo = (gateEntries.data || []).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder || "") === String(formData.purchaseOrder || ""));
  const applyGateEntry = async (geId) => {
    const ge = gateEntriesForPo.find((g) => String(g._id) === String(geId));
    // A lorry of several POs: their lines come onto the GRN first (the entry's goods are received together)
    for (const p of ge?.purchaseOrders || []) {
      if (String(p._id) !== String(formData.purchaseOrder) && !(formData.purchaseOrders || []).includes(String(p._id))) await addMorePo(String(p._id));
    }
    setFormData((prev) => {
      if (!ge) return { ...prev, gateEntry: "" };
      const pick = (k) => (ge[k] !== undefined && ge[k] !== null && ge[k] !== "" ? ge[k] : prev[k]);
      const challan = new Map((ge.items || []).filter((l) => l.poItemId).map((l) => [String(l.poItemId), l.challanQty]));
      return {
        ...prev,
        gateEntry: ge._id,
        vehicleNumber: pick("vehicleNumber"), transporterName: pick("transporterName"), driverName: pick("driverName"), lrNumber: pick("lrNumber"),
        challanNumber: pick("challanNumber"), challanDate: ge.challanDate ? String(ge.challanDate).slice(0, 10) : prev.challanDate,
        supplierInvoiceNo: pick("supplierInvoiceNo"), supplierInvoiceDate: ge.supplierInvoiceDate ? String(ge.supplierInvoiceDate).slice(0, 10) : prev.supplierInvoiceDate,
        numberOfPackages: pick("numberOfPackages"),
        items: prev.items.map((it) => (challan.has(String(it.poItemId)) ? { ...it, challanQuantity: fromSheets(it, challan.get(String(it.poItemId))), ...(isPaperLine(it) && !it.extraPallet ? { challanSheets: challan.get(String(it.poItemId)) } : {}) } : it)),
      };
    });
  };

  // Opened from a gate entry ("Make GRN"): choose its PO, then apply the entry once the PO lines are loaded
  const fromGate = new URLSearchParams(location.search);
  const gateParam = fromGate.get("gateEntry");
  const poParam = fromGate.get("poId");
  useEffect(() => {
    if (!id && poParam && !formData.purchaseOrder) handlePOChange(poParam);
  }, [poParam]); // eslint-disable-line react-hooks/exhaustive-deps
  // From a gate entry of several POs: their lines too, once the first PO's are in
  const morePosParam = fromGate.get("morePos");
  useEffect(() => {
    if (id || !morePosParam || !formData.purchaseOrder || !formData.items.length) return;
    for (const pid of morePosParam.split(",").filter(Boolean)) if (!(formData.purchaseOrders || []).includes(pid)) addMorePo(pid);
  }, [morePosParam, formData.purchaseOrder, formData.items.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!id && gateParam && formData.items.length && !formData.gateEntry && gateEntriesForPo.some((g) => String(g._id) === gateParam)) applyGateEntry(gateParam);
  }, [gateParam, formData.items.length, gateEntriesForPo.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const settingsQuery = useQuery({ queryKey: ["inventory", "settings", "gst"], queryFn: () => inventorySettingsService.getGst(), staleTime: 60 * 1000 });
  const overReceiptTolerance = Number(settingsQuery.data?.data?.overReceiptTolerance) || 0;

  const handleItemChange = (index, field, value) => {
    setFormData((prev) => {
      // Create a new array with a properly cloned item at the target index
      const updatedItems = prev.items.map((item, i) => {
        if (i !== index) return item;

        // Clone the item to avoid mutation
        let updatedItem = { ...item };

        // Paper: the sheets counted; the PO's Kg follows them
        if (field === "sheets") {
          updatedItem.sheets = value === "" ? "" : Math.max(0, Math.floor(parseFloat(value) || 0));
          updatedItem.receivedQuantity = fromSheets(updatedItem, updatedItem.sheets);
          updatedItem.acceptedQuantity = updatedItem.receivedQuantity;
          updatedItem.amount = Math.round(updatedItem.receivedQuantity * (parseFloat(updatedItem.rate) || 0) * 100) / 100;
          return updatedItem;
        }

        // Validate received quantity does not exceed ordered quantity
        if (field === "receivedQuantity") {
          const orderedQty = parseFloat(updatedItem.orderedQuantity) || 0;
          const previousReceived = parseFloat(updatedItem.previousReceivedQuantity) || 0;
          // Over-receipt tolerance (setting over_receipt_tolerance_percent): the line may take ordered × (1 + %) in all
          const maxReceivable = maxReceivableOf(updatedItem, overReceiptTolerance);
          let receivedValue = parseFloat(value) || 0;

          // Cap received quantity at maximum receivable
          // Above the plant's allowance: kept as typed and said; the server takes it within the item's own allowance,
          // or from whoever holds the over-receipt right with a reason (report 2026-12-01 item 20)
          if (receivedValue > maxReceivable && (parseFloat(item.receivedQuantity) || 0) <= maxReceivable) {
            const held = parseFloat(updatedItem.inOtherGrnsQuantity) || 0;
            showWarning("More than the PO line allows", `Up to ${maxReceivable} is allowed here (Ordered: ${orderedQty}, Previously Received: ${previousReceived}${held > 0 ? `, in ${updatedItem.otherGrnNumbers || "other GRNs"} not checked yet: ${held}` : ""}). More is taken only within the item's own allowance, or with the over-receipt right and a reason.`);
          }
          if (receivedValue < 0) {
            receivedValue = 0;
          }
          updatedItem[field] = receivedValue;
        } else {
          updatedItem[field] = value;
        }

        if (field === "receivedQuantity" || field === "rejectedQuantity") {
          const received = parseFloat(updatedItem.receivedQuantity) || 0;
          const rejected = parseFloat(updatedItem.rejectedQuantity) || 0;
          updatedItem.acceptedQuantity = Math.max(0, received - rejected);
        }

        if (["receivedQuantity", "rejectedQuantity", "rate"].includes(field)) {
          const accepted = parseFloat(updatedItem.acceptedQuantity) || 0;
          const rate = parseFloat(updatedItem.rate) || 0;
          updatedItem.amount = accepted * rate;
        }

        return updatedItem;
      });

      return { ...prev, items: updatedItems };
    });
  };

  // Paper comes on pallets: each is a row of its own, counted by itself, and becomes its own batch with its label
  const addPallet = (index) => setFormData((prev) => {
    const row = prev.items[index];
    let last = index;
    while (samePoLine(prev.items[last + 1], row)) last += 1;
    const pallet = { ...row, extraPallet: true, sheets: "", challanSheets: "", challanQuantity: "", receivedQuantity: 0, acceptedQuantity: 0, amount: 0, batchNumber: "" };
    return { ...prev, items: [...prev.items.slice(0, last + 1), pallet, ...prev.items.slice(last + 1)] };
  });
  const dropPallet = (index) => setFormData((prev) => ({ ...prev, items: prev.items.filter((_, i) => i !== index) }));

  // Quick fill: "Accept all" / "Reject all" put the numbers in the same way as typing them; the line status
  // always follows the quantities. Replacing a partial rejection already
  // typed asks first, so a click never silently throws away what the inspector entered.
  // QC line status from the quantities (same rule as the server): nothing rejected = passed (all accepted),
  // nothing accepted = failed, otherwise partial. No line has to be clicked to count as checked.

  const validateForm = (data) => {
    const newErrors = {};
    if (!data.purchaseOrder) newErrors.purchaseOrder = "Purchase Order is required";
    if (!data.receiptDate) newErrors.receiptDate = "Receipt Date is required";
    if (data.items.length === 0) newErrors.items = "No items to receive";

    // Validate received quantities don't exceed ordered quantities
    const itemErrors = [];
    data.items.forEach((item) => {
      const receivedQty = parseFloat(item.receivedQuantity) || 0;
      // Beyond the plant's allowance: the server decides (the item's own %, or the right with a reason) and says why
      if (receivedQty < 0) {
        itemErrors.push(`${item.itemName}: Received qty cannot be negative`);
      }
      // Received goods need a bin (the line's Location, else the Receiving Warehouse above)
      if (receivedQty > 0 && !item.storageLocation && !data.receivingWarehouse) {
        itemErrors.push(`${item.itemName}: choose the Location (bin), or a Receiving Warehouse above`);
      }
      if (receivedQty > 0 && item.manufacturingDate && item.expiryDate && item.expiryDate < item.manufacturingDate) {
        itemErrors.push(`${item.itemName}: the expiry date is before the manufacturing date`);
      }
    });

    // Lines left at 0 are not part of this delivery, but at least one line must arrive
    if (data.items.length > 0 && !data.items.some((item) => (parseFloat(item.receivedQuantity) || 0) > 0)) {
      itemErrors.push("Enter the received quantity for at least one item");
    }

    if (itemErrors.length > 0) {
      newErrors.items = itemErrors.join("; ");
    }

    setErrors(newErrors);
    return newErrors;
  };

  const transformData = (data, mode) => {
    const payload = {
      purchaseOrder: data.purchaseOrder,
      // The other POs of the supplier on this receipt (report 2026-12-01 item 18)
      ...(data.purchaseOrders?.length ? { purchaseOrders: data.purchaseOrders } : {}),
      ...(data.overReceiptReason?.trim() ? { overReceiptReason: data.overReceiptReason.trim() } : {}),
      receiptDate: data.receiptDate ? new Date(data.receiptDate).toISOString() : new Date().toISOString(),
      challanNumber: data.challanNumber || null,
      challanDate: data.challanDate ? new Date(data.challanDate).toISOString() : null,
      vehicleNumber: data.vehicleNumber || null,
      transporterName: data.transporterName || null,
      lrNumber: data.lrNumber || null,
      lotNumber: data.lotNumber || null,
      supplierInvoiceNo: data.supplierInvoiceNo || null,
      supplierInvoiceDate: data.supplierInvoiceDate ? new Date(data.supplierInvoiceDate).toISOString() : null,
      driverName: data.driverName || null,
      numberOfPackages: data.numberOfPackages === "" || data.numberOfPackages === null || data.numberOfPackages === undefined ? null : parseInt(data.numberOfPackages, 10),
      receivingWarehouse: data.receivingWarehouse || null,
      // Made from a gate entry (#29): header details and challan quantities come from it
      gateEntry: data.gateEntry || null,
      dcChallan: data.dcChallan || null,
      // Only lines that arrived in this delivery (0 = not received now; the backend refuses 0)
      items: data.items.filter((item) => (parseFloat(item.receivedQuantity) || 0) > 0 || (isPaperLine(item) && Number(item.challanSheets) > 0)).map((item) => ({
        poItemIndex: item.poItem ?? item.poItemIndex,
        // Its PO line by id (lines of several POs: the index alone is not enough)
        poItemId: item.poItemId || null,
        item: item.item || item.itemId || null,  // ObjectId reference to Paper/InkAndChemical
        itemModel: item.itemModel || (item.itemType === "paper" ? "Paper" : "InkAndChemical"),
        itemType: item.itemType || null,
        itemName: item.itemName || null,
        itemCode: item.itemCode || null,
        specification: item.specification || null,
        unit: item.unit || "Pcs",
        rate: parseFloat(item.rate) || 0,
        receivedQty: parseFloat(item.receivedQuantity) || 0,
        acceptedQty: parseFloat(item.acceptedQuantity) || 0,
        rejectedQty: parseFloat(item.rejectedQuantity) || 0,
        // Challan vs counted (#35): a difference carries its reason
        challanQty: item.challanQuantity === "" || item.challanQuantity === undefined || item.challanQuantity === null ? null : parseFloat(item.challanQuantity),
        // Paper in sheets: the server works out the PO's Kg and why the challan differs
        ...(isPaperLine(item) ? { inSheets: true, countedSheets: item.sheets === "" ? 0 : Number(item.sheets), challanSheets: item.challanSheets === "" || item.challanSheets === null ? null : Number(item.challanSheets) } : {}),
        varianceReason: item.varianceCode ? { code: item.varianceCode, text: item.varianceText || null } : null,
        rejectionReason: item.rejectionReason || null,
        rejectionReasonCode: item.rejectionReasonCode || null,
        batchNumber: item.batchNumber || null,
        // Shelf life of the lot (ink, chemicals, coated paper): kept on its stock row
        manufacturingDate: dateOrNull(item.manufacturingDate),
        expiryDate: dateOrNull(item.expiryDate),
        retestDate: dateOrNull(item.retestDate),
        storageLocation: item.storageLocation || null,
        qcStatus: item.qcStatus || "pending",
      })),
      remarks: data.remarks || null,
      attachments: data.attachments || [],
    };
    // Only set grnStatus for draft saves; submitQC endpoint handles the transition
    if (mode === "draft") {
      payload.grnStatus = "draft";
    }

    return payload;
  };

  // Custom submit handler - backend always creates as DRAFT, need separate submitQC call
  const handleSubmit = async (asDraft = true) => {
    // Validate
    const errors = validateForm(formData);
    if (Object.keys(errors).length > 0) {
      showError("Not saved", Object.values(errors)[0]);
      return;
    }

    setSaving(true);
    try {
      const payload = transformData(formData, asDraft ? "draft" : "pending_qc");

      let grnId = id;
      if (id) {
        // Update existing GRN
        await save(grnService.update, id, payload);
      } else {
        // Create new GRN (always as DRAFT in backend)
        const response = await save(grnService.create, payload);
        grnId = response?.data?._id || response?.data?.data?._id;
      }

      // If submitting for QC and we have a GRN ID, call submitQC. A new GRN is saved by now: if sending it to QC is
      // refused, its page opens (as a draft) so another click can't make a second GRN
      if (!asDraft && grnId) {
        try {
          await save(grnService.submitQC, grnId);
        } catch (sendError) {
          showError(id ? "Not sent to QC" : "GRN saved as a draft, not sent to QC", sendError.message || "Sending to QC was refused");
          navigate(docUrlOf("grn", grnId), { replace: !id });
          return;
        }
        showSuccess("Submitted", "GRN submitted for QC");
      } else {
        showSuccess(id ? "Updated" : "Saved", id ? "GRN updated" : "GRN saved as draft");
      }

      // Stay on the GRN (UI standard §3.11): its document page shows the next step
      if (grnId) navigate(docUrlOf("grn", grnId), { replace: !id });
    } catch (error) {
      showError("GRN not saved", error.message || "Failed to save GRN");
    } finally {
      setSaving(false);
    }
  };


  const handleCancelGRN = async (reason) => {
    // Throws on failure: the dialog shows the error
    setCancelling(true);
    try {
      await act(grnService.cancel, id, { reason });
    } finally {
      setCancelling(false);
    }
    setCancelOpen(false);
    showSuccess("GRN cancelled", `${grnData?.grnNumber || "GRN"} cancelled`);
    // A cancelled GRN has no workflow step: show the receipt details
    if (stepView.isViewingPast) stepView.backToCurrent();
    onSaved?.();
  };

  // Location name for a line (dropdown, else the populated / saved name)
  const locationLabel = (item, index) => {
    const saved = grnData?.items?.[index];
    return locations.find((l) => String(l._id) === String(item.storageLocation))?.fullName
      || saved?.storageLocation?.fullName || saved?.locationName || "";
  };

  // The GRN's own PO stays selectable even when it is no longer open for receipt
  const poOptions = selectedPO?._id && !purchaseOrders.some((po) => String(po._id) === String(selectedPO._id))
    ? [selectedPO, ...purchaseOrders]
    : purchaseOrders;

  // Spinner only while the GRN / source PO loads; dropdown lists load inside their own selects
  if (loading) {
    return (
      <Flex justify="center" align="center" minH="400px">
        <Spinner size="xl" />
      </Flex>
    );
  }

  // Cancel GRN / Amend (shown in view and edit mode: a posted or cancelled GRN opens only in view)
  const lifecycleButtons = (
    <>
      {canCancel && (
        <CustomButton
          leftIcon={<FiXCircle />}
          onClick={() => setCancelOpen(true)}
          isDisabled={saving}
          colorScheme="red"
          variant="outline"
          style={{ height: "1.5rem", fontSize: "0.75rem" }}
        >
          Cancel GRN
        </CustomButton>
      )}
      {canAmend && (
        <CustomButton
          leftIcon={<FiRotateCcw />}
          onClick={() => amend(id)}
          isLoading={amending}
          colorScheme="blue"
          style={{ height: "1.5rem", fontSize: "0.75rem" }}
        >
          Amend
        </CustomButton>
      )}
    </>
  );

  const getTitle = () => (id ? "GRN Details" : "Create GRN");

  // This form records the receipt (a draft). Once sent, the GRN is inspected and posted in Quality Check, and read
  // on its own page: an old edit link of a sent GRN opens the right one of those
  if (id && grnData && grnData.grnStatus !== "draft") {
    const inQualityCheck = ["pending_qc", "qc_passed", "qc_failed"].includes(grnData.grnStatus) && !grnData.postedToInventory;
    return <Navigate to={inQualityCheck ? `/admin/inventory/quality-check/${id}` : docUrlOf("grn", id)} replace />;
  }

  return (
    <>

      <FormLayout>
        {/* Step bar: click a finished step to see it (read-only) */}
        {/* The GRN's own two steps (user decision 2026-10-25): Create GRN → Sent to QC; QC is on its own tab */}
        <StepBar stepView={stepView} docType="grn" currentStatus={grnStatus} steps={grnPageStepsOf(grnData || { grnStatus }).steps} doc={grnData} />

        {/* Document Info Card */}
        {(isViewMode || isEditMode) && grnData && (
          <DocumentInfoCard
            document={{
              ...grnData,
              grnNumber: grnData.grnNumber,
              purchaseOrder: selectedPO || grnData.purchaseOrder,
              supplierName: selectedPO?.supplier?.supplierName || selectedPO?.vendor?.vendorName || grnData.purchaseOrder?.supplier?.supplierName || grnData.purchaseOrder?.vendor?.vendorName,
              qcStatus: getDerivedQCStatus(grnData),
              receivedBy: grnData.receivedBy || grnData.createdBy,
            }}
            docType="grn"
            status={grnData.grnStatus}
            onBeforeNavigate={onClose}
          />
        )}

        {/* Header */}
        <HStack mb={4}>
          <IconButton
            icon={<FiArrowLeft />}
            variant="ghost"
            size="xs"
            onClick={() => navigate(id ? docUrlOf("grn", id) : "/admin/inventory/grn")}
          />
          <Text fontWeight="semibold" fontSize="sm">{getTitle()}</Text>
        </HStack>

        {/* ======== STEP 1: CREATE GRN ======== */}
        {activeStep === 1 && (
          <VStack spacing={4} align="stretch" w="100%">
            {selectedPO && (
              <Alert status="info" borderRadius="md">
                <AlertIcon />
                <Box fontSize="sm">
                  <Text>
                    PO: <strong>{selectedPO.poNumber}</strong> | Supplier: <strong>{selectedPO.supplier?.supplierName || selectedPO.vendor?.vendorName}</strong>
                  </Text>
                  {/* GRNs of this PO not checked yet hold part of it: only the rest is offered here (owner 2026-11-16) */}
                  {!id && openGrnsOfPo.length > 0 && (
                    <Text mt={1} data-testid="grn-open-on-po">
                      Already on {openGrnsOfPo.map((g, i) => (
                        <span key={g._id}>{i > 0 && ", "}<Link as={RouterLink} to={docUrlOf("grn", g._id)} textDecoration="underline">{g.grnNumber}</Link>{` (${g.grnStatus === "draft" ? "draft" : "not checked yet"})`}</span>
                      ))}: {heldText}. Only the rest is filled in below; to change what is there, open that GRN.
                    </Text>
                  )}
                </Box>
              </Alert>
            )}

            <CardSection title="Receipt Details">
              <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={4}>
                <FormControl isRequired isInvalid={errors.purchaseOrder}>
                  <CustomFormLabel>Purchase Order</CustomFormLabel>
                  <CustomSelect
                    placeholder="Select PO"
                    value={formData.purchaseOrder}
                    onChange={(e) => {
                      handlePOChange(e.target.value);
                      if (errors.purchaseOrder) {
                        setErrors((prev) => ({ ...prev, purchaseOrder: null }));
                      }
                    }}
                    isDisabled={isViewMode || isEditMode}
                    isLoading={dropdownsLoading}
                  >
                    {poOptions.map((po) => (
                      <option key={po._id} value={po._id}>
                        {po.poNumber} - {po.supplier?.supplierName || po.vendor?.vendorName}
                      </option>
                    ))}
                  </CustomSelect>
                  {errors.purchaseOrder && (
                    <FormErrorMessage fontSize="xs">{errors.purchaseOrder}</FormErrorMessage>
                  )}
                </FormControl>

                {/* ERPNext's Get Items From ▸ Purchase Order (report 2026-12-01 item 18): more open POs of this supplier and plant */}
                {!readOnly && !isEditMode && formData.purchaseOrder && (() => {
                  const first = poOptions.find((p) => String(p._id) === String(formData.purchaseOrder)) || selectedPO;
                  const supplierOf = (p) => String(p?.supplier?._id || p?.supplier || p?.vendor?._id || "");
                  const more = poOptions.filter((p) => String(p._id) !== String(formData.purchaseOrder) && !(formData.purchaseOrders || []).includes(String(p._id))
                    && supplierOf(p) === supplierOf(first) && (!p.plantId || !first?.plantId || String(p.plantId) === String(first.plantId)));
                  return (
                    <FormControl alignSelf="flex-end">
                      <GetItemsFromPos
                        testId="grn-more-pos" choices={more}
                        chosen={(formData.purchaseOrders || []).map((pid) => ({ _id: pid, poNumber: (poOptions.find((p) => String(p._id) === pid) || {}).poNumber }))}
                        onGet={async (ids) => { for (const pid of ids) await addMorePo(pid); }} onRemove={dropMorePo}
                      />
                    </FormControl>
                  );
                })()}

                {/* From a gate entry (#29): header and challan quantities come over */}
                {!readOnly && !id && gateEntriesForPo.length > 0 && (
                  <FormControl>
                    <CustomFormLabel>Gate Entry</CustomFormLabel>
                    <CustomSelect value={formData.gateEntry || ""} onChange={(e) => applyGateEntry(e.target.value)}>
                      <option value="">Not from a gate entry</option>
                      {gateEntriesForPo.map((g) => <option key={g._id} value={g._id}>{g.gateEntryNumber} · {g.vehicleNumber || "—"} · {g.challanNumber || "no challan"}</option>)}
                    </CustomSelect>
                  </FormControl>
                )}

                <DateInputField
                  label="Receipt Date"
                  value={formData.receiptDate}
                  onChange={(val) => {
                    setFormData((prev) => ({ ...prev, receiptDate: val }));
                    if (errors.receiptDate) {
                      setErrors((prev) => ({ ...prev, receiptDate: null }));
                    }
                  }}
                  isRequired
                  isDisabled={readOnly}
                  maxDate={getTodayForInput()}
                  error={errors.receiptDate}
                />

                <FormControl>
                  <CustomFormLabel>Challan Number</CustomFormLabel>
                  <CustomInput
                    value={formData.challanNumber}
                    onChange={(e) => setFormData((prev) => ({ ...prev, challanNumber: e.target.value }))}
                    placeholder="DC Number"
                    isReadOnly={readOnly}
                  />
                </FormControl>

                <DateInputField
                  label="Challan Date"
                  value={formData.challanDate}
                  onChange={(val) => setFormData((prev) => ({ ...prev, challanDate: val }))}
                  isDisabled={readOnly}
                />

                <FormControl>
                  <CustomFormLabel>Vehicle Number</CustomFormLabel>
                  <CustomInput
                    value={formData.vehicleNumber}
                    onChange={(e) => setFormData((prev) => ({ ...prev, vehicleNumber: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>

                <FormControl>
                  <CustomFormLabel>Transporter</CustomFormLabel>
                  <CustomInput
                    value={formData.transporterName}
                    onChange={(e) => setFormData((prev) => ({ ...prev, transporterName: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>

                <FormControl>
                  <CustomFormLabel>LR/GR Number</CustomFormLabel>
                  <CustomInput
                    value={formData.lrNumber}
                    onChange={(e) => setFormData((prev) => ({ ...prev, lrNumber: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>

                {/* Supplier invoice, driver, packages, receiving warehouse (B5): saved with the GRN */}
                <FormControl>
                  <CustomFormLabel>Supplier Invoice No</CustomFormLabel>
                  <CustomInput
                    value={formData.supplierInvoiceNo}
                    onChange={(e) => setFormData((prev) => ({ ...prev, supplierInvoiceNo: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>
                <DateInputField
                  label="Supplier Invoice Date"
                  value={formData.supplierInvoiceDate}
                  onChange={(value) => setFormData((prev) => ({ ...prev, supplierInvoiceDate: value }))}
                  isReadOnly={readOnly}
                />
                <FormControl>
                  <CustomFormLabel>Driver Name</CustomFormLabel>
                  <CustomInput
                    value={formData.driverName}
                    onChange={(e) => setFormData((prev) => ({ ...prev, driverName: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>No. of Packages</CustomFormLabel>
                  <CustomInput
                    type="number"
                    min="0"
                    value={formData.numberOfPackages}
                    onChange={(e) => setFormData((prev) => ({ ...prev, numberOfPackages: e.target.value }))}
                    isReadOnly={readOnly}
                  />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Receiving Warehouse</CustomFormLabel>
                  <CustomSelect
                    value={formData.receivingWarehouse}
                    // The warehouse also fills every line that has no bin yet (each line can still be changed)
                    onChange={(e) => {
                      const value = e.target.value;
                      setFormData((prev) => ({ ...prev, receivingWarehouse: value, items: value ? prev.items.map((it) => (it.storageLocation ? it : { ...it, storageLocation: value })) : prev.items }));
                    }}
                    isDisabled={readOnly}
                  >
                    <option value="">Select warehouse</option>
                    {locations.map((l) => (
                      <option key={l._id} value={l._id}>{l.fullName || l.locationName || l.name}</option>
                    ))}
                  </CustomSelect>
                </FormControl>

                <FormControl>
                  <CustomFormLabel>Lot No</CustomFormLabel>
                  <CustomInput
                    value={formData.lotNumber}
                    onChange={(e) => setFormData((prev) => ({ ...prev, lotNumber: e.target.value }))}
                    isReadOnly={readOnly}
                    placeholder="Enter lot number"
                  />
                </FormControl>

                <FormControl w="auto">
                  <CustomFormLabel>DC Challan</CustomFormLabel>
                  <HStack spacing={2} align="center">
                    <Box
                      w="80px"
                      h="60px"
                      border="1px solid #CBD5E0"
                      borderRadius="md"
                      overflow="hidden"
                      cursor={formData.dcChallan?.path ? "pointer" : "default"}
                      onClick={() => {
                        if (formData.dcChallan?.path) {
                          dcChallanModal.onOpen();
                        }
                      }}
                      bg="gray.50"
                      title={formData.dcChallan?.path ? "Click to view" : ""}
                    >
                      <Image
                        key={formData.dcChallan?.path || "no-file"}
                        src={formData.dcChallan?.path ? `${photoUrl}/${formData.dcChallan.path}` : noImage}
                        fallbackSrc={noImage}
                        alt="DC Challan"
                        objectFit="cover"
                        w="100%"
                        h="100%"
                      />
                    </Box>
                    {!readOnly && (
                      <HStack spacing={1}>
                        <Button
                          size="xs"
                          onClick={() => document.getElementById("dcChallanInput").click()}
                          colorScheme="blue"
                          variant="outline"
                          fontSize="0.75rem"
                          p={2}
                          height="1.5rem"
                        >
                          {formData.dcChallan?.path ? "Change" : "Upload"}
                        </Button>
                        {formData.dcChallan?.path && (
                          <IconButton
                            aria-label="Remove"
                            icon={<DeleteIcon />}
                            size="xs"
                            colorScheme="red"
                            variant="ghost"
                            h="1.5rem"
                            minW="1.5rem"
                            onClick={() => {
                              setFormData((prev) => ({ ...prev, dcChallan: null }));
                              const fileInput = document.getElementById("dcChallanInput");
                              if (fileInput) fileInput.value = "";
                            }}
                          />
                        )}
                      </HStack>
                    )}
                  </HStack>
                  <Text fontSize="10px" color="gray.500" mt={1}>
                    Accepts PDF, JPG, PNG (max 2MB)
                  </Text>
                  <Input
                    id="dcChallanInput"
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    display="none"
                    onChange={async (e) => {
                      const file = e.target.files[0];
                      if (!file) return;
                      if (file.size > 2 * 1024 * 1024) {
                        showError("File too large", "File size must be less than 2MB.");
                        return;
                      }
                      try {
                        const uploaded = await fileUpload(file, "grn");
                        setFormData((prev) => ({
                          ...prev,
                          dcChallan: { name: file.name, path: uploaded[0] },
                        }));
                        showSuccess("Uploaded", "DC Challan uploaded");
                      } catch (err) {
                        showError("Upload failed", err?.message || "Failed to upload DC Challan");
                      }
                      e.target.value = null;
                    }}
                  />
                </FormControl>
              </SimpleGrid>
            </CardSection>

            <CardSection title="Received Items">
              <TableContainer>
                <Table size="sm" variant="simple">
                  <Thead bg="gray.50">
                    <Tr>
                      <Th fontSize="xs" py={1}>Item</Th>
                      <Th fontSize="xs" py={1}>Unit</Th>
                      <Th fontSize="xs" py={1} isNumeric>Ordered</Th>
                      <Th fontSize="xs" py={1} isNumeric>Challan</Th>
                      <Th fontSize="xs" py={1} isNumeric>Received</Th>
                      <Th fontSize="xs" py={1} isNumeric>Rate</Th>
                      <Th fontSize="xs" py={1} isNumeric>Amount</Th>
                      <Th fontSize="xs" py={1}>Batch</Th>
                      <Th fontSize="xs" py={1}>Mfg / Expiry / Retest</Th>
                      {/* Required: received goods always go into a bin */}
                      <Th fontSize="xs" py={1}>Location <Text as="span" color="red.500">*</Text></Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {formData.items.length === 0 ? (
                      <Tr>
                        <Td colSpan={10} textAlign="center" py={8} color="gray.500">
                          Select a Purchase Order to load items
                        </Td>
                      </Tr>
                    ) : (
                      formData.items.map((item, index) => {
                        const paper = isPaperLine(item);
                        const mine = paper ? formData.items.filter((x) => samePoLine(x, item)) : [];
                        const first = !paper || !samePoLine(formData.items[index - 1], item);
                        return (
                        <Tr key={index}>
                          <Td>
                            <Text fontWeight="medium" fontSize="sm">{item.itemName}</Text>
                            <Text fontSize="xs" color="gray.500">{item.itemType}{formData.purchaseOrders?.length > 0 && item.poNumber ? ` · ${item.poNumber}` : ""}{mine.length > 1 ? ` · pallet ${mine.indexOf(item) + 1}` : ""}</Text>
                            {paper && !readOnly && (
                              <HStack spacing={3} mt={1}>
                                {first && <Button variant="link" size="xs" colorScheme="blue" onClick={() => addPallet(index)} data-testid="grn-add-pallet">Add pallet</Button>}
                                {!first && <Button variant="link" size="xs" colorScheme="red" onClick={() => dropPallet(index)}>Remove</Button>}
                              </HStack>
                            )}
                          </Td>
                          <Td>{paper ? item.stockUom : item.unit}</Td>
                          <Td isNumeric>
                            {!paper ? item.orderedQuantity : first ? n(item.orderedSheets) : ""}
                          </Td>
                          <Td isNumeric>
                            {/* What the supplier's challan says (#35); a difference from the count needs a reason */}
                            {paper && (readOnly || !first ? (first && item.challanSheets !== "" ? n(item.challanSheets) : "") : (
                              <Input
                                type="number"
                                w="80px"
                                min={0}
                                aria-label={`Challan sheets ${item.itemName}`}
                                value={item.challanSheets ?? ""}
                                placeholder="—"
                                onChange={(e) => handleItemChange(index, "challanSheets", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            ))}
                            {!paper && (readOnly ? (item.challanQuantity ?? "—") : (
                              <Input
                                type="number"
                                w="70px"
                                min={0}
                                value={item.challanQuantity ?? ""}
                                placeholder="—"
                                onChange={(e) => handleItemChange(index, "challanQuantity", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            ))}
                            {!paper && !readOnly && item.challanQuantity !== "" && item.challanQuantity !== undefined && item.challanQuantity !== null && Number(item.challanQuantity) !== Number(item.receivedQuantity) && (
                              <select
                                style={{ fontSize: "0.65rem", marginTop: 2, maxWidth: 110, borderColor: item.varianceCode ? undefined : "#e53e3e" }}
                                value={item.varianceCode || ""}
                                onChange={(e) => handleItemChange(index, "varianceCode", e.target.value)}
                              >
                                <option value="">Why different?</option>
                                {enumOptions("varianceReasons").map((o) => (
                                  <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                              </select>
                            )}
                          </Td>
                          <Td isNumeric>
                            {paper && (readOnly ? n(item.sheets) : (
                              <Input
                                type="number"
                                w="80px"
                                min={0}
                                aria-label={`Sheets counted ${item.itemName}${mine.length > 1 ? ` pallet ${mine.indexOf(item) + 1}` : ""}`}
                                value={item.sheets ?? ""}
                                onChange={(e) => handleItemChange(index, "sheets", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            ))}
                            {first && mine.length > 1 && <Text fontSize="10px" color="gray.500" whiteSpace="nowrap" data-testid="grn-pallet-total">{n(mine.reduce((t, x) => t + (Number(x.sheets) || 0), 0))} in all</Text>}
                            {!paper && (readOnly ? item.receivedQuantity : (
                              <Input
                                type="number"
                                w="70px"
                                min={0}
                                max={maxReceivableOf(item, overReceiptTolerance)}
                                value={item.receivedQuantity}
                                onChange={(e) => handleItemChange(index, "receivedQuantity", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            ))}
                          </Td>
                          <Td isNumeric whiteSpace="nowrap">₹{(sheetRate(item) || 0).toLocaleString()}</Td>
                          <Td isNumeric fontWeight="medium">₹{(item.amount || 0).toLocaleString()}</Td>
                          <Td>
                            {readOnly ? (item.batchNumber || "-") : (
                              <Input
                                w="80px"
                                aria-label={`Batch ${item.itemName || `line ${index + 1}`}`}
                                value={item.batchNumber}
                                onChange={(e) => handleItemChange(index, "batchNumber", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            )}
                          </Td>
                          <Td>
                            {/* Shelf life of this lot (optional): manufacturing, expiry, and when it must be tested again */}
                            <VStack spacing={1} align="stretch">
                              {[["manufacturingDate", "Mfg"], ["expiryDate", "Expiry"], ["retestDate", "Retest"]].map(([field, label]) => (
                                <HStack key={field} spacing={1}>
                                  <Text fontSize="10px" color="gray.500" w="38px">{label}</Text>
                                  {readOnly ? (
                                    <Text fontSize="xs">{item[field] || "-"}</Text>
                                  ) : (
                                    <Input
                                      type="date"
                                      w="120px"
                                      aria-label={`${label} date ${item.itemName || `line ${index + 1}`}`}
                                      value={item[field] || ""}
                                      onChange={(e) => handleItemChange(index, field, e.target.value)}
                                      style={{ height: "1.5rem", fontSize: "0.7rem" }}
                                    />
                                  )}
                                </HStack>
                              ))}
                            </VStack>
                          </Td>
                          <Td>
                            {readOnly ? (locationLabel(item, index) || "-") : (
                              <CustomSelect
                                w="140px"
                                placeholder="Select location"
                                value={item.storageLocation || ""}
                                onChange={(e) => handleItemChange(index, "storageLocation", e.target.value)}
                                borderColor={errors.items && (parseFloat(item.receivedQuantity) || 0) > 0 && !item.storageLocation ? "#E53E3E" : undefined}
                                isLoading={dropdownsLoading}
                                style={{ minWidth: "130px" }}
                              >
                                {locations.map((loc) => (
                                  <option key={loc._id} value={loc._id}>{loc.fullName || loc.locationCode}</option>
                                ))}
                              </CustomSelect>
                            )}
                          </Td>
                        </Tr>
                        );
                      })
                    )}
                  </Tbody>
                </Table>
              </TableContainer>
              {/* Over-receipt (report 2026-12-01 item 20): a line above what is still due says why; beyond the
                  allowance it goes only for whoever holds the over-receipt right */}
              {!readOnly && (mayOverReceive || formData.items.some((it) => !isPaperLine(it) && (parseFloat(it.receivedQuantity) || 0) > maxReceivableOf(it, 0) + 1e-9)) && (
                <FormControl mt={3} maxW="640px" data-testid="grn-over-receipt">
                  <CustomFormLabel>Over-receipt reason</CustomFormLabel>
                  <CustomInput
                    placeholder="Why more than the PO line still has due is received (e.g. the vendor sent a full bundle)"
                    value={formData.overReceiptReason || ""}
                    onChange={(e) => setFormData((prev) => ({ ...prev, overReceiptReason: e.target.value }))}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>
              )}
            </CardSection>
          </VStack>
        )}

        {/* Action Buttons */}
        <ButtonsLayout>
          {isViewMode ? (
            <>
              {/* View mode: Only Print and Close buttons - all actions done via Edit */}
              <PrintButton template="grn" data={grnData} size="xs" />

              {/* The purchase return made from this GRN's rejected goods */}
              {grnData?.purchaseReturn && (
                <CustomButton
                  leftIcon={<FiCornerDownRight />}
                  colorScheme="purple"
                  variant="outline"
                  onClick={() => navigate(viewUrlOf("purchaseReturn", grnData.purchaseReturn._id || grnData.purchaseReturn))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {grnData.purchaseReturn.returnNumber ? `Purchase Return ${grnData.purchaseReturn.returnNumber}` : "View Purchase Return"}
                </CustomButton>
              )}

              {lifecycleButtons}

              <CustomButton
                designType={3}
                onClick={() => onClose ? onClose() : navigate(id ? docUrlOf("grn", id) : "/admin/inventory/grn")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Close
              </CustomButton>
            </>
          ) : (
            <>
              {/* Edit/Create mode: Show action buttons based on status */}

              {/* Create mode OR Draft status: Save Draft */}
              {(!id || grnData?.grnStatus === "draft") && (
                <>
                  <CustomButton
                    leftIcon={<FiSave />}
                    onClick={() => handleSubmit(true)}
                    isLoading={saving}
                    designType={3}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    Save Draft
                  </CustomButton>
                  {/* No Send to QC here (owner 2026-11-16): the GRN is saved as a draft, checked on its page, and sent
                      to Quality Check from there (one place to send it) */}
                </>
              )}

              {lifecycleButtons}

              {/* Discard: back to the document page (a new GRN: back to the list) */}
              <CustomButton
                designType={3}
                onClick={() => (onClose ? onClose() : navigate(id ? docUrlOf("grn", id) : "/admin/inventory/grn"))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          )}
        </ButtonsLayout>
      </FormLayout>

      {/* Cancel GRN dialog */}
      <ReasonDialog
        isOpen={cancelOpen}
        title={`Cancel ${grnData?.grnNumber || "GRN"}?`}
        prompt={
          isPosted
            ? "The stock received by this GRN is taken back out and the PO's received quantities go back, so the goods can be received again. This cannot be undone."
            : "Nothing was added to stock yet. The GRN is closed and its quantities can be received on a new GRN. This cannot be undone."
        }
        placeholder="Reason for cancelling (at least 5 characters)"
        confirmLabel="Cancel GRN"
        closeLabel="Keep GRN"
        minLength={5}
        onConfirm={handleCancelGRN}
        onClose={() => setCancelOpen(false)}
        isLoading={cancelling}
      />

      {/* DC Challan Preview Modal */}
      <Modal isOpen={dcChallanModal.isOpen} onClose={dcChallanModal.onClose} size="full">
        <ModalOverlay />
        <ModalContent bg="gray.900">
          <ModalHeader color="white" fontSize="sm" py={2}>DC Challan Preview</ModalHeader>
          <HStack position="absolute" top={3} right={3} spacing={3}>
            <Button
              size="xs"
              colorScheme="blue"
              onClick={() => {
                const dcChallanUrl = `${photoUrl}/${formData.dcChallan?.path}`;
                const printWindow = window.open('', '_blank');
                printWindow.document.write(`
                  <html>
                    <head><title>DC Challan</title></head>
                    <body style="margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#000;">
                      <img src="${dcChallanUrl}" style="max-width:100%;max-height:100vh;" onload="window.print();window.close();" />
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
              size="xs"
              variant="ghost"
              color="white"
              _hover={{ bg: "whiteAlpha.200" }}
              onClick={dcChallanModal.onClose}
            />
          </HStack>
          <ModalBody display="flex" alignItems="center" justifyContent="center" p={4}>
            {formData.dcChallan?.path && (
              <Image
                src={`${photoUrl}/${formData.dcChallan.path}`}
                fallbackSrc={noImage}
                alt="DC Challan Preview"
                objectFit="contain"
                maxH="calc(100vh - 100px)"
                maxW="100%"
              />
            )}
          </ModalBody>
        </ModalContent>
      </Modal>

    </>
  );
}
