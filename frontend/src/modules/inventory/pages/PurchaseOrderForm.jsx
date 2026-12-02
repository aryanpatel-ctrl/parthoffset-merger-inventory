import { formatRate } from "../../../shared/doc";
import useCompanyProfile from "../../../hooks/useCompanyProfile";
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
  Spinner,
  Flex,
  HStack,
  Tooltip,
  useDisclosure,
  Button,
} from "@chakra-ui/react";
import { useFormState } from "../../../hooks/useFormState";
import { useArrayField } from "../../../hooks/useArrayField";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { qk, useFormDocQuery, useDocActions, useInvalidate } from "../../../api/query";
import { FiPlus, FiTrash2, FiSend, FiTruck, FiPackage, FiCopy, FiSlash } from "react-icons/fi";
import { calculatePoTotals, companyStateOf, priceLine, isInterStateSupplier, openQtyOf } from "../utils/poCalc";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { PrintButton } from "../../../shared/components/PrintButton";
import DateInputField from "../../../components/forms/DateInputField";
import SupplierFormModal from "../../master/pages/Supplier/SupplierFormModal";
import { useQuery } from "@tanstack/react-query";
import { supplierTermsService, purchaseOrderService, materialRequisitionService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { supplierService } from "../../../api/services/master.service";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { useRemoteSearch, mergeById } from "../../../hooks/useRemoteSearch";
import { StepBar, DocumentInfoCard, POSummaryBox, PoSupplierPanel, ActivityTimeline, ShortCloseDialog, DeliveryScheduleEditor, SendPoDialog } from "../components";
import useStepView from "../hooks/useStepView";
import useUnsavedChanges from "../hooks/useUnsavedChanges";
import { snapshotOf } from "../utils/unsavedChanges.js";
import { getStepForStatus, reachedStepOf } from "../utils/stepView.js";
import { usePermission } from "../../../hooks/usePermission";
import { getTodayForInput } from "../../../utils/dateHelpers";
import { isApprovedPoEditable, isCancelledDoc, poSubmitMessage, docUrlOf, viewUrlOf, returnedDocId, isPoOpenForReceipt } from "../utils/docLifecycle";
import { useAmend } from "../utils/useAmend";
import { defaultGst } from "../utils/gstEngine";
import { useFormDefaults } from "../../../hooks/useFormDefaults";

// Empty item template
const emptyItem = {
  itemType: "",
  item: "",           // ObjectId reference to Paper or InkAndChemical
  itemName: "",
  specification: "",
  hsnCode: "",
  quantity: "",
  mrOriginalQty: "",   // Original quantity requested in MR
  mrPendingQty: "",    // Pending quantity (not yet ordered via PO)
  unit: "Pcs",
  unitPrice: "",
  discount: 0,
  taxPercent: "", // the company's default GST (newItem)
  cgstAmount: 0,
  sgstAmount: 0,
  igstAmount: 0,
  amount: 0,
};

// onSaved (optional): called after a workflow action so a parent list (popup view) can reload
// PO line status is derived by the server (#24): open → partially received → received / closed short
/**
 * A chosen item's starting unit and rate (report 2026-12-01): its purchase unit (ERPNext purchase_uom) when it has one,
 * else `fallback` (the unit its rate is for, else its stock unit); its purchase rate turned into that unit through its
 * own conversions, left empty when they are not known
 */
const boughtIn = (item, fallback) => {
  const perUnit = (uom) => (uom === item.stockUom || uom === item.unitSymbol ? 1 : Number((item.purchaseUoms || []).find((u) => u.uom === uom)?.conversionFactor) || null);
  const rateUnit = item.purchaseRateUom || item.purchaseUnit || item.stockUom || item.unitSymbol;
  const unit = item.purchaseUom || fallback;
  if (!item.purchaseRate || unit === rateUnit || !rateUnit) return { unit, unitPrice: item.purchaseRate || "" };
  const from = perUnit(rateUnit);
  const to = perUnit(unit);
  return { unit, unitPrice: from && to ? Math.round((Number(item.purchaseRate) / from) * to * 10000) / 10000 : "" };
};

const LINE_STATUS_LABEL = { open: "Open", partially_received: "Partly received", received: "Received", closed_short: "Closed short", cancelled: "Cancelled" };
const LINE_STATUS_COLOR = { open: "gray", partially_received: "orange", received: "green", closed_short: "purple", cancelled: "red" };

export default function PurchaseOrderForm({ id: propId, isReadOnly, onClose, onSaved }) {
  const { options: enumOptions, unitOptions, gstOptions } = useInventoryEnums();

  // Use centralized form state hook
  const {
    id,
    navigate,
    isViewMode: isViewRoute,
    isEditMode: isEditRoute,
    isCreateMode,
    loading,
    setLoading,
    submitting,
    setSubmitting,
    errors,
    setErrors,
    showSuccess,
    showError,
    showWarning,
    searchParams,
  } = useFormState({ propId, isReadOnly });

  const [scheduleFor, setScheduleFor] = useState(null); // index of the line whose delivery schedule is open (#26)
  const [actionLoading, setActionLoading] = useState(false);

  // Fetch dropdowns using centralized hook with caching
  // For MRs: use dedicated dropdown endpoint (returns approved + partially_fulfilled, excludes fulfilled)
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    approvedMRs: {
      endpoint: "/inventory/material-requisition/dropdown-for-po",
      params: {},
    },
    users: { endpoint: "/user/dropdown", params: {} },
  });

  const {
    approvedMRs = [],
    users = [],
  } = dropdowns;

  // Suppliers, papers and inks are searched on the server as the user types (search-as-you-type);
  // rows found, and the selected supplier of the loaded PO / RFQ, are remembered for labels and details
  const { found: foundSuppliers, search: searchSuppliers, remember: rememberSupplier, fetchByIds: fetchSuppliersByIds } =
    useRemoteSearch("/supplier/dropdown");
  const { found: foundPapers, search: searchPapers } = useRemoteSearch("/paper/dropdown");
  const { found: foundInks, search: searchInks } = useRemoteSearch("/ink-and-chemical/dropdown");

  // Add New Supplier modal
  const supplierModal = useDisclosure();

  // Handler for new supplier created successfully
  // New supplier from the popup: refresh the lists and select it on this PO
  const handleNewSupplierSuccess = (created) => {
    refetchDropdowns();
    rememberSupplier(created);
    if (created?._id) {
      setFormData((prev) => ({
        ...prev,
        supplier: created._id,
        supplierGstNo: created.gstNo || "",
        supplierAddress: created.officeAddress || created.address || created.factoryAddress || "",
        contactPerson: created.concernPersonName || created.mailingName || "",
        contactPhone: created.concernPersonPhoneNo || created.phoneNo || "",
      }));
      setErrors((prev) => ({ ...prev, supplier: null }));
    }
  };

  const [formData, setFormData] = useState({
    supplier: "",
    materialRequisition: "",
    linkedRfq: "",
    expectedDeliveryDate: "",
    // The factory's starting terms (setting purchasing.default_payment_terms), filled once the settings load
    paymentTerms: "",
    deliveryAddress: "",
    modeOfTransport: "",
    supplierGstNo: "",
    supplierAddress: "",
    contactPerson: "",
    contactPhone: "",
    specialInstructions: "",
    termsAndConditions: "",
    authorizedSignatory: "",
    poValidity: "",
    remarks: "",
    items: [{ ...emptyItem, taxPercent: defaultGst() }],
  });
  // A new PO starts on the factory's payment terms (owner 2026-11-22: was a typed net_30)
  const formDefaults = useFormDefaults();
  useEffect(() => {
    if (isEditRoute || isViewRoute || !formDefaults?.paymentTerms) return;
    setFormData((prev) => (prev.paymentTerms ? prev : { ...prev, paymentTerms: formDefaults.paymentTerms }));
  }, [formDefaults, isEditRoute, isViewRoute]);

  // Array field management for items
  const {
    addItem: addItemToArray,
    removeItem: removeItemFromArray,
    getHelpers,
  } = useArrayField({
    setFormData,
    fieldName: "items",
    emptyItem,
    minItems: 1,
  });

  const { canRemove } = getHelpers(formData);

  const [poData, setPoData] = useState(null);
  // Form as loaded (unsaved-changes check before an earlier step is opened)
  const [snapshot, setSnapshot] = useState(null);

  // State for filtered suppliers based on item types (for Direct PO from MR)
  const [filteredSuppliers, setFilteredSuppliers] = useState([]);
  const [suppliersLoading, setSuppliersLoading] = useState(false);
  // Item types the filtered list above was fetched for (null = not fetched yet)
  const [filteredForKey, setFilteredForKey] = useState(null);

  // State to store MR info when creating Direct PO
  const [linkedMRInfo, setLinkedMRInfo] = useState(null);

  // State for Job Card selection (standalone PO creation)
  const [selectedJobCard, setSelectedJobCard] = useState("");
  const [linkedJobCardInfo, setLinkedJobCardInfo] = useState(null);

  // Helper to extract job card number from nested structure
  const getJobCardNumber = (jobCard) => {
    if (!jobCard) return "Unknown";
    // Handle nested structure: jobCard.jobCardNo.jobCardNo (JobCardGenerate → JobSheetPreparation → string)
    if (typeof jobCard.jobCardNo === "object" && jobCard.jobCardNo?.jobCardNo) {
      return jobCard.jobCardNo.jobCardNo;
    }
    // Handle direct string: jobCard.jobCardNo
    if (typeof jobCard.jobCardNo === "string" && jobCard.jobCardNo.length < 30) {
      return jobCard.jobCardNo;
    }
    // Fallback
    return "Unknown";
  };

  // Get unique Job Cards that have MRs with pending items (for dropdown)
  const jobCardsWithMR = useMemo(() => {
    const jobCardMap = new Map();

    approvedMRs.forEach((mr) => {
      if (mr.jobCard && (mr.jobCard._id || mr.jobCard)) {
        const jobCardId = mr.jobCard._id || mr.jobCard;
        const jobCardNo = getJobCardNumber(mr.jobCard);

        if (!jobCardMap.has(jobCardId)) {
          jobCardMap.set(jobCardId, {
            _id: jobCardId,
            jobCardNo: jobCardNo,
            jobCard: mr.jobCard,
            mrCount: 1,
          });
        } else {
          jobCardMap.get(jobCardId).mrCount++;
        }
      }
    });

    return Array.from(jobCardMap.values());
  }, [approvedMRs]);

  // Filter MRs by selected Job Card
  const filteredMRsByJobCard = useMemo(() => {
    if (!selectedJobCard) return [];
    return approvedMRs.filter(
      (mr) => mr.jobCard && (mr.jobCard._id || mr.jobCard) === selectedJobCard
    );
  }, [approvedMRs, selectedJobCard]);

  // Define field mappings for data transformation
  const fieldMap = useMemo(() => ({
    supplier: { type: "id" },
    materialRequisition: { type: "id" },
    linkedRfq: { type: "id" },
    authorizedSignatory: { type: "id" },
    expectedDeliveryDate: { type: "date" },
    paymentTerms: { default: "" },
    deliveryAddress: { default: "" },
    modeOfTransport: { default: "" },
    supplierGstNo: { default: "" },
    supplierAddress: { default: "" },
    contactPerson: { default: "" },
    contactPhone: { default: "" },
    specialInstructions: { default: "" },
    termsAndConditions: { default: "" },
    poValidity: { type: "number", default: "" },
    remarks: { default: "" },
    freightCharges: { type: "number", default: 0 },
    packingCharges: { type: "number", default: 0 },
    otherCharges: { type: "number", default: 0 },
    items: {
      type: "array",
      default: [{ ...emptyItem, taxPercent: defaultGst() }],
      itemMap: {
        item: { type: "id" },
        itemType: { default: "" },
        itemName: { default: "" },
        specification: { default: "" },
        hsnCode: { default: "" },
        quantity: { default: "" },
        // Delivery schedule (#26) and the server's derived line figures (#24): shown, never edited here
        deliverySchedule: { default: [] },
        // The line's own delivery date (report 2026-12-01 item 18): empty takes the PO's
        deliveryDate: { type: "date" },
        rateContract: { type: "id" },
        rateContractLineId: { default: null },
        lineStatus: { default: "" },
        nextDue: { default: null },
        receivedQty: { type: "number", default: 0 },
        shortClosedQty: { type: "number", default: 0 },
        mrOriginalQty: { type: "number", default: 0 },
        mrPendingQty: { type: "number", default: 0 },
        mrAlreadyOrdered: { type: "number", default: 0 },
        unit: { default: "Pcs" },
        // Custom transform for unitPrice to handle both unitPrice and rate from backend
        unitPrice: {
          transform: (val, item) => val || item?.rate || "",
        },
        // Line discount % (stored as discountPercent)
        discount: {
          transform: (val, item) => val ?? item?.discountPercent ?? 0,
        },
        // GST %: 0% stays 0% (only a missing value becomes 18)
        taxPercent: {
          transform: (val, item) => {
            const v = val ?? item?.gstPercent;
            return v === undefined || v === null || v === "" ? 18 : v;
          },
        },
        mrItemIndex: { transform: (val) => (val === undefined ? null : val) },
        mrItemId: { transform: (val) => (val ? String(val._id || val) : null) },
        quotedQty: { transform: (val) => (val === undefined ? null : val) },
        cgstAmount: { type: "number", default: 0 },
        sgstAmount: { type: "number", default: 0 },
        igstAmount: { type: "number", default: 0 },
        amount: { type: "number", default: 0 },
      },
    },
  }), []);

  // Load the PO through the shared query cache (instant when seen recently, refreshed quietly)
  useFormDocQuery({
    entity: qk.inventory.po,
    id,
    fetchFn: purchaseOrderService.getById,
    // Raw document kept for display (status, totals, revisions)
    onDoc: (raw) => setPoData(raw),
    setFormData,
    setInitialData: (values) => setSnapshot(snapshotOf(values)),
    setLoading,
    onError: (msg) => showError("PO not loaded", msg),
    fieldMap,
    enabled: !!id,
  });

  // Step bar: finished steps open read-only (?step=<n>; in the list's popup, in state). A past step shows the
  // whole PO read-only with "Viewing: <step> · <date> by <user>" under the step bar.
  const poStatus = poData?.poStatus || "draft";
  const isDirty = useUnsavedChanges(formData, isEditRoute ? snapshot : null);
  const stepView = useStepView({
    currentStep: getStepForStatus(poStatus, "po"),
    maxStep: 4,
    reachedStep: reachedStepOf("po", poData),
    isCancelled: poStatus === "cancelled",
    isCreate: !id,
    loaded: !!poData,
    isDirty,
    onDiscard: () => snapshot && setFormData(snapshotOf(snapshot)),
    local: !!propId,
  });
  const isViewMode = isViewRoute || stepView.isViewingPast;
  const isEditMode = isEditRoute && !stepView.isViewingPast;

  // The item types on the PO as one stable string ("ink,paper"): typing a quantity or price changes
  // formData.items but not this, so the supplier lookup no longer runs on every keystroke
  const itemTypesKey = useMemo(
    () => [...new Set((formData.items || []).map((item) => item.itemType).filter(Boolean))].sort().join(","),
    [formData.items]
  );
  const supplierRequestRef = useRef(0);

  // Fetch suppliers filtered by item types (for Direct PO from MR)
  const fetchSuppliersByItemTypes = async (typesKey = itemTypesKey) => {
    const requestId = ++supplierRequestRef.current;
    if (!typesKey) {
      setFilteredSuppliers([]);
      setFilteredForKey(null);
      return;
    }

    setSuppliersLoading(true);
    try {
      const response = await supplierService.getByItemTypes(typesKey);
      if (requestId !== supplierRequestRef.current) return; // a newer lookup superseded this one
      if (response?.status && response.data) {
        setFilteredSuppliers(Array.isArray(response.data) ? response.data : []);
      } else {
        setFilteredSuppliers([]);
      }
      setFilteredForKey(typesKey);
    } catch (error) {
      if (requestId !== supplierRequestRef.current) return;
      console.error("Failed to fetch suppliers by item types:", error);
      setFilteredSuppliers([]);
      setFilteredForKey(typesKey);
    } finally {
      if (requestId === supplierRequestRef.current) setSuppliersLoading(false);
    }
  };

  // Fetch filtered suppliers when the item types change (for any MR-linked PO, not from RFQ)
  // This works for both: Direct PO from MR (via URL) AND manual PO creation (via Job Card selection)
  // Not in view mode: the supplier cannot be changed there (its name comes from the saved PO)
  const firstItemType = formData.items?.[0]?.itemType;
  useEffect(() => {
    if (!isViewMode && !formData.linkedRfq && firstItemType && itemTypesKey) {
      fetchSuppliersByItemTypes(itemTypesKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemTypesKey, firstItemType, formData.linkedRfq, isViewMode]);

  // First pages of the searchable lists, loaded only when that picker can be used (typing searches the rest):
  // - suppliers: no supplier is set up for the PO's item types (else the filtered list above is the list)
  // - papers / inks: a line of that type that is not locked to the MR
  // A PO made from an RFQ ("Create purchase order" on the RFQ page) keeps the awarded supplier and lines
  const isFromRfqSource = !!formData.linkedRfq;
  const needSupplierPage = !isViewMode && !isFromRfqSource && !!firstItemType && !suppliersLoading &&
    filteredForKey === itemTypesKey && filteredSuppliers.length === 0;
  const needItemPage = (type) => !isViewMode && !formData.materialRequisition &&
    (formData.items || []).some((item) => item.itemType === type);
  const { data: supplierPage, loading: supplierPageLoading } = useMultipleDropdowns(
    { rows: { endpoint: "/supplier", params: { status: 1, limit: 30 } } },
    { enabled: needSupplierPage }
  );
  const { data: paperPage, loading: paperPageLoading } = useMultipleDropdowns(
    // All active papers (light dropdown endpoint, cached 5 min) so the list can be scrolled; typing also searches the server
    { rows: { endpoint: "/paper", params: { status: 1 } } },
    { enabled: needItemPage("paper") }
  );
  // First 100 only (3,000+ exist)
  const { data: inkPage, loading: inkPageLoading } = useMultipleDropdowns(
    { rows: { endpoint: "/ink-and-chemical", params: { status: 1, limit: 100 } } },
    { enabled: needItemPage("ink") }
  );
  const suppliers = useMemo(() => mergeById(supplierPage.rows || [], foundSuppliers), [supplierPage.rows, foundSuppliers]);
  const paperItems = useMemo(() => mergeById(paperPage.rows || [], foundPapers), [paperPage.rows, foundPapers]);
  const inkAndChemicalItems = useMemo(() => mergeById(inkPage.rows || [], foundInks), [inkPage.rows, foundInks]);
  // Every supplier row the form knows (item-type list, first page, searches, saved PO / RFQ)
  const supplierById = (supplierId) => {
    const key = String(supplierId?._id || supplierId || "");
    if (!key) return undefined;
    return [...filteredSuppliers, ...suppliers].find((s) => String(s._id) === key) ||
      (poData?.supplier?._id && String(poData.supplier._id) === key ? poData.supplier : undefined);
  };

  // The saved PO's supplier (populated with name, GST No., state) is the selected option's label
  useEffect(() => {
    if (poData?.supplier && typeof poData.supplier === "object") rememberSupplier(poData.supplier);
  }, [poData, rememberSupplier]);

  // A supplier set without its details (from an RFQ: name only) is fetched by id once, for its state (IGST)
  const supplierToLoad = (() => {
    const supplierId = String(formData.supplier?._id || formData.supplier || "");
    if (!supplierId || isViewMode) return "";
    const known = supplierById(supplierId);
    return known && known.state !== undefined ? "" : supplierId;
  })();
  useEffect(() => {
    if (supplierToLoad) fetchSuppliersByIds([supplierToLoad]);
  }, [supplierToLoad, fetchSuppliersByIds]);

  // Our GST state from the company master (owner 2026-11-21)
  const companyState = companyStateOf(useCompanyProfile());
  // IGST when the supplier is in another state (from the supplier master; the saved PO knows it too)
  const isInterState = useMemo(() => {
    const supplierId = formData.supplier?._id || formData.supplier;
    const supplier = [...filteredSuppliers, ...suppliers].find((s) => String(s._id) === String(supplierId));
    // GSTIN first (the one on the form, which is what the PO saves and is priced on), as the server decides it
    const own = { gstNo: formData.supplierGstNo };
    if (supplier && supplier.state !== undefined) return isInterStateSupplier(supplier, own, companyState);
    if (poData && String(poData.supplier?._id || poData.supplier) === String(supplierId)) {
      return poData.supplier?.state !== undefined ? isInterStateSupplier(poData.supplier, { ...own, placeOfSupply: poData.placeOfSupply }, companyState) : !!poData.isInterState;
    }
    return false;
  }, [formData.supplier, formData.supplierGstNo, filteredSuppliers, suppliers, poData, companyState]);

  // An unregistered, composition or overseas supplier charges no GST: the server saves every line at 0 %
  // (supplierTax applyTaxProfile), so the live total does the same instead of showing GST that is never billed
  const chargesGst = useMemo(() => {
    const supplierId = formData.supplier?._id || formData.supplier;
    const supplier = [...filteredSuppliers, ...suppliers].find((s) => String(s._id) === String(supplierId))
      || (poData && String(poData.supplier?._id || poData.supplier) === String(supplierId) ? poData.supplier : null);
    return !["unregistered", "composition", "overseas"].includes(supplier?.gstRegistrationType);
  }, [formData.supplier, filteredSuppliers, suppliers, poData]);

  // A PO made from an RFQ follows the accepted quotation: item, rate and GST are locked
  const isFromQuote = !!(poData?.linkedRfq || formData.linkedRfq) && !isCreateMode;
  // A revision (change order) of a PO already sent: supplier fixed; rate and GST may change with the reason given
  const revisionNo = poData?.revision || 0;
  const isRevisionOpen = revisionNo > 0 && ["draft", "pending_approval", "approved"].includes(poData?.poStatus);
  const lastSentVersion = isRevisionOpen ? (poData?.revisions || [])[(poData?.revisions || []).length - 1] : null;
  const [discarding, setDiscarding] = useState(false);
  const handleDiscardRevision = async () => {
    if (discarding) return;
    setDiscarding(true);
    try {
      const res = await act(purchaseOrderService.discardRevision, poData._id);
      showSuccess("Revision discarded", res.message);
      navigate(docUrlOf("po", poData._id));
    } catch (error) {
      showError("Not discarded", error.message);
    } finally {
      setDiscarding(false);
    }
  };

  // GST round-off setting (round_off_gst_values): the preview must use the same option as the server
  // Active rate contracts of the chosen supplier (#27): a line drawing on one takes its rate
  const supplierKey = String(formData.supplier?._id || formData.supplier || "");
  const contracts = useQuery({
    queryKey: ["inventory", "supplierTerms", "contracts", supplierKey],
    queryFn: async ({ signal }) => (await supplierTermsService.listContracts({ supplier: supplierKey, contractStatus: "active" }, { signal }))?.data ?? [],
    enabled: !!supplierKey,
    staleTime: 60 * 1000,
  });
  const contractLinesFor = (item) => (Array.isArray(contracts.data) ? contracts.data : []).flatMap((c) => (c.items || [])
    .filter((l) => (l.item && item.item ? String(l.item) === String(item.item?._id || item.item) : String(l.itemName || "").trim().toLowerCase() === String(item.itemName || "").trim().toLowerCase()))
    .map((l) => ({ contract: c, line: l })));
  const gstSettings = useQuery({ queryKey: ["inventory", "settings", "gst"], queryFn: () => inventorySettingsService.getGst(), staleTime: 60 * 1000 });
  const roundOffGst = !!gstSettings.data?.data?.roundOff;

  // Totals derived during render (was an effect + setTotals, i.e. an extra render per keystroke)
  const totals = useMemo(() => {
    // Viewing a saved PO: show exactly what was stored
    if (poData && isViewMode) {
      return {
        subtotal: poData.subtotal || 0,
        discountAmount: poData.discountAmount || 0,
        taxableAmount: poData.taxableAmount || 0,
        totalGstAmount: poData.totalGstAmount || 0,
        cgstAmount: poData.cgstAmount || 0,
        sgstAmount: poData.sgstAmount || 0,
        igstAmount: poData.igstAmount || 0,
        chargesAmount: poData.chargesAmount ?? ((poData.freightCharges || 0) + (poData.packingCharges || 0) + (poData.otherCharges || 0)),
        totalAmount: poData.totalAmount || 0,
        isInterState: !!poData.isInterState,
      };
    }
    // Creating or editing: the same formula the server uses, live
    // Both fields (2026-11-26: the totals read taxPercent first, so an unregistered supplier's form showed 18% GST the
    // server never saved)
    const lines = chargesGst ? formData.items || [] : (formData.items || []).map((l) => ({ ...l, gstPercent: 0, taxPercent: 0 }));
    return calculatePoTotals(lines, {
      // PO-level discount: not on the form; an existing PO keeps its stored one (as the server does)
      discountPercent: formData.discountPercent ?? poData?.discountPercent,
      freightCharges: formData.freightCharges,
      packingCharges: formData.packingCharges,
      otherCharges: formData.otherCharges,
      isInterState,
      roundOff: roundOffGst,
    });
  }, [formData.items, formData.discountPercent, formData.freightCharges, formData.packingCharges, formData.otherCharges, isInterState, roundOffGst, poData, isViewMode, chargesGst]);

  // "Create PO ▸ Paper" on the Vendor RFQ list: only that item type's lines (a supplier rarely sells every type)
  const itemTypeFromUrl = searchParams?.get("itemType") || "";

  const fetchMRData = async (mrId) => {
    try {
      setLoading(true);

      // The MR, and its lines still to buy as the server prices them: the item master's purchase unit (locked on
      // the line, quantity converted into it), the master's purchase rate, and the last purchase rate
      const [mrResponse, prefillResponse] = await Promise.all([
        materialRequisitionService.getById(mrId),
        purchaseOrderService.prefillFromMr(mrId, itemTypeFromUrl),
      ]);

      if (mrResponse?.status) {
        const mrData = mrResponse.data?.data || mrResponse.data;

        // Store MR info
        setLinkedMRInfo({
          _id: mrId,
          requisitionNo: mrData.requisitionNo || mrData.mrNumber,
        });

        // Store Job Card info from MR
        if (mrData.jobCard) {
          const jobCardData = mrData.jobCard;
          setLinkedJobCardInfo({
            _id: jobCardData._id || jobCardData,
            jobCardNo: jobCardData.jobCardNo?.jobCardNo || jobCardData.jobCardNo || "N/A",
          });
          setSelectedJobCard(jobCardData._id || jobCardData);
        }

        const prefill = prefillResponse?.data?.data || prefillResponse?.data || {};
        const mappedItems = (prefill.lines || []).map((line) => ({
          mrItemIndex: line.mrItemIndex,  // MR line this PO line orders
          mrItemId: line.mrItemId || null, // ... by its line id (preferred by the server)
          item: line.item || "",
          itemType: line.itemType || "",
          itemName: line.itemName || "",
          specification: line.specification || "",
          hsnCode: line.hsnCode || "",
          quantity: line.quantity,        // Still to buy, in the locked purchase unit
          mrOriginalQty: line.mrQty,      // ... as the MR counts it
          mrPendingQty: line.quantity,
          mrAlreadyOrdered: 0,
          unit: line.unit,                // Locked: the master's purchase-rate unit
          conversionFactor: line.conversionFactor,
          unitPrice: line.rate != null ? line.rate : "", // Master's purchase rate; editable
          lastPurchase: line.lastPurchase || null,
          discount: 0,
          // The item's own GST, else the company's default (owner 2026-11-22: was a typed 18)
          taxPercent: line.gstPercent ?? line.gstRate ?? defaultGst(),
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          amount: 0,
        }));

        // Count skipped items
        const totalItems = (mrData.items || []).length;
        const skippedItems = totalItems - mappedItems.length;

        if (mappedItems.length === 0) {
          showWarning("Nothing left to order", "All items from this MR are either available in stock or already have PO created");
          setFormData((prev) => ({
            ...prev,
            materialRequisition: mrId,
            items: [{ ...emptyItem, taxPercent: defaultGst() }],
          }));
        } else {
          setFormData((prev) => ({
            ...prev,
            materialRequisition: mrId,
            items: mappedItems,
          }));
          const message = skippedItems > 0
            ? `${mappedItems.length} item(s) need PO (${skippedItems} available/already ordered)`
            : `${mappedItems.length} item(s) loaded for PO`;
          showSuccess("MR Loaded", message);
        }
      }
    } catch (error) {
      console.error("Error fetching MR:", error);
      showError("MR not loaded", error?.message || "Failed to load MR data");
    } finally {
      setLoading(false);
    }
  };

  // "Create PO" on the Vendor RFQ list opens /purchase-order/new?mr=<MR>: the MR is loaded straight away
  const mrFromUrl = searchParams?.get("mr");
  useEffect(() => {
    if (isCreateMode && mrFromUrl) fetchMRData(mrFromUrl);
  }, [isCreateMode, mrFromUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: null }));

    // Auto-populate supplier details when supplier is selected
    if (field === "supplier" && value) {
      const selectedSupplier = supplierById(value);
      if (selectedSupplier) {
        setFormData((prev) => ({
          ...prev,
          supplier: value,
          supplierGstNo: selectedSupplier.gstNo || selectedSupplier.gstNumber || "",
          supplierAddress: selectedSupplier.officeAddress || selectedSupplier.address || selectedSupplier.factoryAddress || "",
          contactPerson: selectedSupplier.concernPersonName || selectedSupplier.mailingName || "",
          contactPhone: selectedSupplier.concernPersonPhoneNo || selectedSupplier.phoneNo || "",
        }));
      }
    }

    // When MR is selected from dropdown, load MR data
    if (field === "materialRequisition" && value) {
      fetchMRData(value);
    }

    // When MR is cleared, reset items to empty
    if (field === "materialRequisition" && !value) {
      setFormData((prev) => ({
        ...prev,
        materialRequisition: "",
        items: [{ ...emptyItem, taxPercent: defaultGst() }],
      }));
    }
  };

  // Helper to get display name for paper
  const getPaperDisplayName = (paper) => {
    const parts = [];
    if (paper.quality) parts.push(paper.quality);
    if (paper.gsm) parts.push(`${paper.gsm} GSM`);
    if (paper.sizeWidth && paper.sizeLength) parts.push(`${paper.sizeWidth}×${paper.sizeLength}`);
    if (paper.mill) parts.push(paper.mill);
    return parts.join(" - ") || paper._id;
  };

  // Helper to get display name for ink/chemical
  const getInkDisplayName = (item) => {
    const parts = [];
    if (item.materialName) parts.push(item.materialName);
    if (item.materialQuality) parts.push(item.materialQuality);
    if (item.itemCode) parts.push(`(${item.itemCode})`);
    return parts.join(" - ") || item._id;
  };

  // Functional update: fast consecutive edits each build on the latest items (no lost keystrokes)
  const handleItemChange = (index, field, value) => setFormData((prev) => {
    const newItems = [...(prev.items || [])];
    newItems[index] = { ...newItems[index], [field]: value };

    // When itemType changes, clear item-related fields
    if (field === "itemType") {
      newItems[index] = {
        ...newItems[index],
        itemType: value,
        item: "",
        itemName: "",
        specification: "",
      };
    }

    // When item is selected from master data, populate related fields
    if (field === "item" && value) {
      const itemType = newItems[index].itemType;

      if (itemType === "paper") {
        const selectedPaper = paperItems.find(p => p._id === value);
        if (selectedPaper) {
          newItems[index] = {
            ...newItems[index],
            itemName: getPaperDisplayName(selectedPaper),
            specification: `${selectedPaper.mill || ""} ${selectedPaper.quality || ""}`.trim(),
            // Report 2026-12-01: the unit it is bought in (its purchase unit), else (owner 2026-11-21) the unit its rate
            // is for, else its stock unit (the item master's), never a typed one; the rate in that unit
            ...boughtIn(selectedPaper, selectedPaper.purchaseRateUom || selectedPaper.stockUom || ""),
          };
        }
      } else if (itemType === "ink") {
        const selectedItem = inkAndChemicalItems.find(i => i._id === value);
        if (selectedItem) {
          newItems[index] = {
            ...newItems[index],
            itemName: getInkDisplayName(selectedItem),
            specification: selectedItem.materialQuality || "",
            ...boughtIn(selectedItem, selectedItem.purchaseUnit || selectedItem.purchaseRateUom || selectedItem.unitSymbol || selectedItem.stockUom || ""),
          };
        }
      }
    }

    // Line amounts with the same formula as the server
    const line = priceLine(newItems[index], isInterState, roundOffGst);
    newItems[index] = {
      ...newItems[index],
      cgstAmount: line.cgstAmount,
      sgstAmount: line.sgstAmount,
      igstAmount: line.igstAmount,
      amount: line.amount,
    };

    return { ...prev, items: newItems };
  });

  // Add new item row (using useArrayField hook)
  const addItem = () => addItemToArray();

  // Remove item row (using useArrayField hook)
  const removeItem = (index) => {
    if (!canRemove) {
      showWarning("Add an item", "At least one item is required");
      return;
    }
    removeItemFromArray(index);
  };

  // Validate form - returns errors object for useFormSubmit
  const validateForm = () => {
    const newErrors = {};

    // Main form required fields
    if (!formData.supplier) newErrors.supplier = "Supplier is required";
    if (!formData.expectedDeliveryDate) newErrors.expectedDeliveryDate = "Expected delivery date is required";
    if (!formData.modeOfTransport) newErrors.modeOfTransport = "Mode of Transport is required";

    // Validate items - at least one complete item required
    const items = formData.items || [];
    if (items.length === 0) {
      newErrors.items = "At least one item is required";
    } else {
      // Check each item for required fields
      const itemErrors = [];
      items.forEach((item, index) => {
        const errs = {};
        if (!item.itemType) errs.itemType = "Item type is required";
        if (!item.itemName?.trim()) errs.itemName = "Item name is required";
        if (!item.quantity || parseFloat(item.quantity) <= 0) errs.quantity = "Quantity must be positive";
        if (!item.unit?.trim()) errs.unit = "Unit is required";
        if (!item.unitPrice && !item.rate) errs.unitPrice = "Price is required";
        else if ((parseFloat(item.unitPrice) || parseFloat(item.rate) || 0) < 0) errs.unitPrice = "Price cannot be negative";

        if (Object.keys(errs).length > 0) {
          itemErrors[index] = errs;
        }
      });

      if (itemErrors.length > 0 || items.every(item => !item.itemName?.trim())) {
        newErrors.items = "Please fill all required fields for items (Type, Name, Qty, Unit, Price)";
        newErrors.itemErrors = itemErrors;
      }
    }

    setErrors(newErrors);
    return newErrors; // Return errors object for useFormSubmit
  };

  // Transform form data for API
  const transformData = (data) => {
    const validItems = (data.items || [])
      .filter((item) => item.itemName && item.quantity && (item.unitPrice || item.rate))
      .map((item) => {
        // Ensure item ObjectId is properly set (not empty string)
        const itemObjectId = item.item && item.item !== "" ? item.item : null;

        return {
          ...item,
          item: itemObjectId,  // ObjectId reference to Paper/InkAndChemical
          itemModel: item.itemType === "paper" ? "Paper" :
                     item.itemType === "ink" ? "InkAndChemical" : null,
          rate: parseFloat(item.unitPrice) || parseFloat(item.rate) || 0,
          // 0% GST is a valid rate; only an empty value takes the company's default
          gstPercent: Number.isFinite(parseFloat(item.taxPercent)) ? parseFloat(item.taxPercent) : (Number.isFinite(parseFloat(item.gstPercent)) ? parseFloat(item.gstPercent) : defaultGst()),
          discountPercent: parseFloat(item.discount) || 0,
          mrItemIndex: Number.isInteger(item.mrItemIndex) ? item.mrItemIndex : null,
          // MR line id (the server matches by it first)
          mrItemId: item.mrItemId ? String(item.mrItemId._id || item.mrItemId) : null,
        };
      });
    // Amounts are calculated by the server; only the inputs are sent
    return {
      ...data,
      items: validItems,
      // A cleared validity is "not set", never ""
      poValidity: data.poValidity === "" || data.poValidity === null || data.poValidity === undefined ? null : Number(data.poValidity),
      // No signatory chosen is "none", never an empty id
      authorizedSignatory: data.authorizedSignatory || null,
      freightCharges: parseFloat(data.freightCharges) || 0,
      packingCharges: parseFloat(data.packingCharges) || 0,
      otherCharges: parseFloat(data.otherCharges) || 0,
    };
  };

  // Workflow actions run as mutations: the PO is refreshed in the cache (awaited) and the PO lists,
  // MR / RFQ / GRN data that depend on it are invalidated
  const act = useDocActions(qk.inventory.po, id, "po");
  // Saves: same invalidation, without waiting for the refetch (the form navigates away)
  const save = useDocActions(qk.inventory.po, null, "po");
  const invalidate = useInvalidate();
  const { hasPermission } = usePermission();

  // Lifecycle: a cancelled PO is final (Amend makes a corrected draft copy); a partially received PO can be
  // closed short when the supplier will not deliver the rest
  const isCancelled = isCancelledDoc(poData, "po");
  const { amend, amending } = useAmend({ docType: "po", amendFn: purchaseOrderService.amend, invalidate: "po", onBeforeNavigate: onClose });
  const canAmend = isCancelled && !!poData?._id && hasPermission("purchaseOrder_create");
  // Approved, not sent yet, nothing received: still editable; saving sends it back to draft (submit again)
  const canEditApproved = isApprovedPoEditable(poData) && hasPermission("purchaseOrder_update");
  const canShortClose = poData?.poStatus === "partially_received" && hasPermission("purchaseOrder_update")
    && (poData.items || []).some((line) => openQtyOf(line) > 0);
  const [shortCloseOpen, setShortCloseOpen] = useState(false);
  const [shortClosing, setShortClosing] = useState(false);
  const handleShortClose = async (payload) => {
    setShortClosing(true);
    try {
      const response = await act(purchaseOrderService.shortClose, id, payload);
      showSuccess("PO closed short", response?.message || `${poData.poNumber}: the open quantity is no longer expected`);
      setShortCloseOpen(false);
      onSaved?.();
    } finally {
      setShortClosing(false);
    }
  };

  // useFormSubmit hook for standardized form submission
  const { submitDraft, submitForApproval } = useFormSubmit({
    // Its alert above the lines shows the items' message (no toast as well)
    inline: ["items"],
    createFn: (data) => save(purchaseOrderService.create, data),
    updateFn: (docId, data) => save(purchaseOrderService.update, docId, data),
    submitFn: (docId) => save(purchaseOrderService.submit, docId),
    id,
    setSubmitting,
    setErrors,
    validate: () => validateForm(),
    transformData,
    onSuccess: (res, msg, mode) => {
      showSuccess(mode === "submit" ? "Submitted" : !isEditMode ? "Created" : poData?.poStatus === "approved" ? "Saved" : "Updated",
        mode === "submit"
        ? poSubmitMessage(res)
        : !isEditMode ? "PO created successfully"
          : poData?.poStatus === "approved" ? "PO saved as draft. Submit it again for approval." : "PO updated successfully");
      // Stay on the document (UI standard §3.11): its page shows the next step
      const savedId = id || returnedDocId(res);
      navigate(savedId ? docUrlOf("po", savedId) : "/admin/inventory/purchase-order");
    },
    // Saved but the submit-for-approval call failed: continue on the saved record (edit URL) so a retry doesn't duplicate it
    onCreated: (newId) => {
      if (!propId) navigate(`/admin/inventory/purchase-order/edit/${newId}`, { replace: true });
    },
    onError: (msg) => showError("PO not saved", msg),
  });

  // Handler functions for buttons
  const handleSave = () => submitDraft(formData);
  const handleSubmitForApproval = () => submitForApproval(formData);

  // After a workflow action (the mutation already refreshed this PO): let a parent list refresh
  const reloadAfterAction = async () => {
    onSaved?.();
  };

  // Send to supplier: the channel is chosen in the same dialog as on the list (email + confirm link, WhatsApp,
  // or "Mark as sent"). Without a channel the server records a manual send and emails nobody.
  const [sendOpen, setSendOpen] = useState(false);
  const handleSendToVendor = async (sendVia, { cc = [] } = {}) => {
    try {
      setActionLoading(true);
      const response = await act(purchaseOrderService.sendToVendor, id, { sendVia, cc });
      if (response?.status) {
        if (response.data?.emailResult && !response.data.emailResult.success) showWarning("Sent, email failed", response.message);
        else showSuccess("PO sent", response.message || "PO sent to supplier");
        setSendOpen(false);
        await reloadAfterAction();
      }
    } catch (error) {
      showError("PO not sent", error.message || "Failed to send PO to supplier");
    } finally {
      setActionLoading(false);
    }
  };

  const lifecycleButtons = (
    <>
      {canShortClose && (
        <CustomButton
          colorScheme="orange"
          onClick={() => setShortCloseOpen(true)}
          style={{ height: "1.5rem", fontSize: "0.75rem" }}
        >
          <FiSlash style={{ marginRight: "4px" }} /> Short close
        </CustomButton>
      )}
      {canAmend && (
        <CustomButton
          designType={2}
          onClick={() => amend(poData._id)}
          isLoading={amending}
          style={{ height: "1.5rem", fontSize: "0.75rem" }}
        >
          <FiCopy style={{ marginRight: "4px" }} /> Amend
        </CustomButton>
      )}
    </>
  );

  // Spinner only while the PO / source MR / RFQ loads; dropdown lists load inside their own selects
  if (loading) {
    return (
      <Flex justify="center" align="center" minH="200px">
        <Spinner size="lg" color="blue.500" />
      </Flex>
    );
  }

  return (
    <>

      <FormLayout>
        {/* Step bar: click a finished step to see it (read-only) */}
        <StepBar stepView={stepView} docType="po" currentStatus={poStatus} doc={poData} />

        {/* Document Info Card - Shows key details in view/edit mode */}
        {(isViewMode || isEditMode) && poData && (
          <DocumentInfoCard
            document={poData}
            docType="po"
            status={poData.poStatus || "draft"}
            onBeforeNavigate={onClose}
            onLinkClick={(field) => {
              if (field.label === "Linked MRN" && poData.materialRequisition?._id) {
                window.open(viewUrlOf("mr", poData.materialRequisition._id), "_blank");
              }
            }}
          />
        )}

        {/* Approved, not sent: editing is allowed, but saving takes the approval away */}
        {isEditMode && canEditApproved && (
          <Box mt={2} w="100%" border="1px solid" borderColor="orange.200" bg="orange.50" borderRadius="md" px={4} py={2} data-testid="po-approved-edit-notice">
            <Text fontSize="sm" color="orange.800">
              This PO is approved. Saving changes sends it back to draft — submit it again for approval.
            </Text>
          </Box>
        )}

        {/* Needs approval for a reason besides its value (a re-order dearer than the rejected PO) */}
        {poData?.poStatus === "pending_approval" && poData?.approvalReason && (
          <Box mt={2} w="100%" border="1px solid" borderColor="orange.200" bg="orange.50" borderRadius="md" px={4} py={2} data-testid="po-approval-reason">
            <Text fontSize="sm" color="orange.800">Needs approval: {poData.approvalReason}</Text>
          </Box>
        )}

        {/* Order Details */}
        <SectionLayout title="Order Details">
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            {/* Job Card No - Show as read-only if linked from MR, otherwise selectable */}
            {(formData.linkedRfq || formData.materialRequisition) ? (
              // Linked Job Card - Show as read-only info
              <FormControl>
                <CustomFormLabel>Job Card No</CustomFormLabel>
                <CustomInput
                  value={
                    linkedJobCardInfo?.jobCardNo ||
                    poData?.materialRequisition?.jobCard?.jobCardNo?.jobCardNo ||
                    "N/A"
                  }
                  isReadOnly={true}
                  style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f7fafc" }}
                />
              </FormControl>
            ) : (
              // Standalone PO - Show selectable dropdown (only Job Cards with MRs that have pending items)
              <FormControl isRequired>
                <CustomFormLabel>Job Card No</CustomFormLabel>
                <CustomSelect
                  placeholder="Select Job Card"
                  value={selectedJobCard}
                  onChange={(e) => {
                    const jobCardId = e.target.value;
                    setSelectedJobCard(jobCardId);

                    // Clear previous selections
                    setFormData((prev) => ({
                      ...prev,
                      materialRequisition: "",
                      items: [{ ...emptyItem, taxPercent: defaultGst() }],
                    }));
                    setLinkedMRInfo(null);
                    setLinkedJobCardInfo(null);

                    // Auto-select MR if only one MR exists for this Job Card
                    if (jobCardId) {
                      const mrsForJobCard = approvedMRs.filter(
                        (mr) => mr.jobCard && (mr.jobCard._id || mr.jobCard) === jobCardId
                      );

                      if (mrsForJobCard.length === 1) {
                        // Auto-populate MR
                        const mr = mrsForJobCard[0];
                        setLinkedMRInfo({
                          _id: mr._id,
                          requisitionNo: mr.requisitionNo || mr.mrNumber,
                        });
                        setLinkedJobCardInfo({
                          _id: jobCardId,
                          jobCardNo: getJobCardNumber(mr.jobCard),
                        });
                        // Fetch MR data to populate items
                        fetchMRData(mr._id);
                      }
                    }
                  }}
                  isReadOnly={isViewMode}
                  isLoading={dropdownsLoading}
                >
                  {jobCardsWithMR.map((jc) => (
                    <option key={jc._id} value={jc._id}>
                      {jc.jobCardNo}
                    </option>
                  ))}
                </CustomSelect>
              </FormControl>
            )}

            {/* MR Reference: picked here when the Job Card has more than one MR to order against */}
            {isCreateMode && !formData.linkedRfq && filteredMRsByJobCard.length > 1 ? (
              <FormControl isRequired>
                <CustomFormLabel>
                  MR Reference
                  <Text as="span" fontSize="xs" color="gray.500" fontWeight="normal" ml={1}>
                    ({filteredMRsByJobCard.length} MRs on this Job Card)
                  </Text>
                </CustomFormLabel>
                <CustomSelect
                  placeholder="Select MR"
                  value={formData.materialRequisition || ""}
                  onChange={(e) => {
                    const mrId = e.target.value;
                    const mr = filteredMRsByJobCard.find((m) => m._id === mrId);
                    if (!mr) {
                      setLinkedMRInfo(null);
                      handleChange("materialRequisition", "");
                      return;
                    }
                    setLinkedMRInfo({ _id: mr._id, requisitionNo: mr.requisitionNo || mr.mrNumber });
                    setLinkedJobCardInfo({ _id: selectedJobCard, jobCardNo: getJobCardNumber(mr.jobCard) });
                    // Loads the MR's lines that still need buying (and sets materialRequisition)
                    fetchMRData(mr._id);
                  }}
                >
                  {filteredMRsByJobCard.map((mr) => (
                    <option key={mr._id} value={mr._id}>
                      {mr.requisitionNo || mr.mrNumber}
                      {mr.requiredDate ? ` · needed ${new Date(mr.requiredDate).toLocaleDateString("en-IN")}` : ""}
                    </option>
                  ))}
                </CustomSelect>
              </FormControl>
            ) : (
            <FormControl>
              <CustomFormLabel>
                MR Reference
                {!formData.linkedRfq && linkedMRInfo && (
                  <Text as="span" fontSize="xs" color="green.500" fontWeight="normal" ml={1}>
                    (auto-selected)
                  </Text>
                )}
              </CustomFormLabel>
              <CustomInput
                value={
                  poData?.materialRequisition?.requisitionNo ||
                  linkedMRInfo?.requisitionNo ||
                  approvedMRs.find(mr => mr._id === formData.materialRequisition)?.requisitionNo ||
                  (selectedJobCard ? "Loading..." : "Select Job Card first")
                }
                isReadOnly={true}
                style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f7fafc" }}
              />
            </FormControl>
            )}

            {formData.linkedRfq && (
              <FormControl>
                <CustomFormLabel>Linked RFQ No.</CustomFormLabel>
                <CustomInput
                  value={poData?.linkedRfq?.rfqNumber || formData.linkedRfq}
                  isReadOnly={true}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
              </FormControl>
            )}

            {/* Supplier - Read-only ONLY when linked from RFQ (has selected supplier) */}
            {/* For Direct PO from MR, supplier should be selectable with filtering by item types */}
            {(() => {
              // Check if items are loaded with valid item types
              const hasItemsLoaded = formData.items && formData.items.length > 0 && formData.items[0].itemType;
              // Disable supplier until MR items are loaded (for non-RFQ POs)
              const isSupplierDisabled = (!formData.linkedRfq && !hasItemsLoaded) || revisionNo > 0;

              return (
                <FormControl isInvalid={errors.supplier} isRequired isDisabled={isSupplierDisabled}>
                  <CustomFormLabel>
                    Supplier
                    {hasItemsLoaded && filteredSuppliers.length > 0 && (
                      <Text as="span" fontSize="xs" color="gray.500" fontWeight="normal" ml={1}>
                        (filtered by item types)
                      </Text>
                    )}
                  </CustomFormLabel>
                  {formData.linkedRfq ? (
                    // From RFQ - Show as read-only (supplier already selected in RFQ)
                    <CustomInput
                      value={supplierById(formData.supplier)?.supplierName || (formData.supplier ? "Loading…" : "")}
                      isReadOnly={true}
                      style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f7fafc" }}
                    />
                  ) : (
                    // Standalone PO or Direct PO from MR - Show selectable dropdown
                    // Suppliers set up for the item types are the whole list (searched in the browser);
                    // otherwise the full supplier master is searched on the server as the user types
                    (() => {
                      const useFiltered = hasItemsLoaded && filteredSuppliers.length > 0;
                      const list = useFiltered ? filteredSuppliers : suppliers;
                      const selectedId = String(formData.supplier?._id || formData.supplier || "");
                      // The selected supplier keeps its name even when it is not in this list / search page
                      const selected = selectedId && !list.some((s) => String(s._id) === selectedId)
                        ? supplierById(selectedId)
                        : null;
                      return (
                        <CustomSelect
                          placeholder={
                            isSupplierDisabled
                              ? "Select Job Card first"
                              : suppliersLoading
                                ? "Loading suppliers..."
                                : "Select Supplier"
                          }
                          value={formData.supplier?._id || formData.supplier}
                          onChange={(e) => {
                            if (e.target.value === "__add_new__") {
                              e.target.value = formData.supplier || "";
                              supplierModal.onOpen();
                            } else {
                              handleChange("supplier", e.target.value);
                            }
                          }}
                          isReadOnly={isViewMode}
                          isDisabled={isSupplierDisabled || suppliersLoading}
                          isSearchable={!isViewMode}
                          onSearch={useFiltered ? undefined : searchSuppliers}
                          isLoading={!useFiltered && supplierPageLoading}
                        >
                          {!isViewMode && hasItemsLoaded && (
                            <option value="__add_new__" style={{ color: "#3182ce", fontWeight: 500 }}>
                              ➕ Add New Supplier
                            </option>
                          )}
                          {selectedId && !list.some((s) => String(s._id) === selectedId) && (
                            <option value={selectedId}>{selected?.supplierName || selected?.name || "Loading…"}</option>
                          )}
                          {list.map((s) => (
                            <option key={s._id} value={s._id}>{s.supplierName || s.name}</option>
                          ))}
                        </CustomSelect>
                      );
                    })()
                  )}
                  {errors.supplier && <FormErrorMessage>{errors.supplier}</FormErrorMessage>}
                </FormControl>
              );
            })()}

            {/* Supplier GST No. - Read-only only when from RFQ */}
            <FormControl>
              <CustomFormLabel>Supplier GST No.</CustomFormLabel>
              <CustomInput
                placeholder="Auto-populated from supplier"
                value={formData.supplierGstNo}
                onChange={(e) => handleChange("supplierGstNo", e.target.value)}
                isReadOnly={isViewMode || !!formData.linkedRfq}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  backgroundColor: formData.linkedRfq ? "#f7fafc" : undefined
                }}
              />
            </FormControl>

            {/* Supplier Address - Read-only only when from RFQ */}
            <FormControl>
              <CustomFormLabel>Supplier Address</CustomFormLabel>
              <CustomInput
                placeholder="Auto-populated from supplier"
                value={formData.supplierAddress}
                onChange={(e) => handleChange("supplierAddress", e.target.value)}
                isReadOnly={isViewMode || !!formData.linkedRfq}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  backgroundColor: formData.linkedRfq ? "#f7fafc" : undefined
                }}
              />
            </FormControl>

            {/* Contact Person - Read-only only when from RFQ */}
            <FormControl>
              <CustomFormLabel>Contact Person</CustomFormLabel>
              <CustomInput
                placeholder="Contact person name"
                value={formData.contactPerson}
                onChange={(e) => handleChange("contactPerson", e.target.value)}
                isReadOnly={isViewMode || !!formData.linkedRfq}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  backgroundColor: formData.linkedRfq ? "#f7fafc" : undefined
                }}
              />
            </FormControl>

            {/* Contact Phone - Read-only only when from RFQ */}
            <FormControl>
              <CustomFormLabel>Contact Phone</CustomFormLabel>
              <CustomInput
                placeholder="Contact phone"
                value={formData.contactPhone}
                onChange={(e) => handleChange("contactPhone", e.target.value)}
                isReadOnly={isViewMode || !!formData.linkedRfq}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  backgroundColor: formData.linkedRfq ? "#f7fafc" : undefined
                }}
              />
            </FormControl>

            <DateInputField
              label="Expected Delivery"
              value={formData.expectedDeliveryDate}
              onChange={(val) => handleChange("expectedDeliveryDate", val)}
              isRequired
              isDisabled={isViewMode}
              minDate={getTodayForInput()}
              error={errors.expectedDeliveryDate}
              onClearError={() => setErrors((prev) => ({ ...prev, expectedDeliveryDate: null }))}
              maxW="160px"
            />

            <FormControl isRequired isInvalid={errors.modeOfTransport}>
              <CustomFormLabel>Mode of Transport</CustomFormLabel>
              <CustomSelect
                placeholder="Select Mode"
                value={formData.modeOfTransport}
                onChange={(e) => handleChange("modeOfTransport", e.target.value)}
                isReadOnly={isViewMode}
              >
                {enumOptions("transportModes").map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </CustomSelect>
              {errors.modeOfTransport && <FormErrorMessage>{errors.modeOfTransport}</FormErrorMessage>}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Payment Terms</CustomFormLabel>
              <CustomSelect
                value={formData.paymentTerms}
                onChange={(e) => handleChange("paymentTerms", e.target.value)}
                isReadOnly={isViewMode}
              >
                {enumOptions("paymentTerms").map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </CustomSelect>
            </FormControl>

            <FormControl>
              <CustomFormLabel>PO Validity (Days)</CustomFormLabel>
              <CustomInput
                type="number"
                placeholder="30"
                value={formData.poValidity}
                onChange={(e) => handleChange("poValidity", e.target.value)}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Authorized Signatory</CustomFormLabel>
              <CustomSelect
                placeholder="Select Signatory"
                value={formData.authorizedSignatory}
                onChange={(e) => handleChange("authorizedSignatory", e.target.value)}
                isReadOnly={isViewMode}
                isLoading={dropdownsLoading}
              >
                {users.map((u) => (
                  <option key={u._id} value={u._id}>{u.name}</option>
                ))}
              </CustomSelect>
            </FormControl>

            <FormControl>
              <CustomFormLabel>Delivery Address</CustomFormLabel>
              <CustomInput
                placeholder="Enter delivery address"
                value={formData.deliveryAddress}
                onChange={(e) => handleChange("deliveryAddress", e.target.value)}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl gridColumn={{ md: "span 2" }}>
              <CustomFormLabel>Terms & Conditions</CustomFormLabel>
              <CustomInput
                placeholder="Enter terms and conditions..."
                value={formData.termsAndConditions}
                onChange={(e) => handleChange("termsAndConditions", e.target.value)}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl gridColumn={{ md: "span 2" }}>
              <CustomFormLabel>Special Instructions</CustomFormLabel>
              <CustomInput
                placeholder="Special instructions for supplier..."
                value={formData.specialInstructions}
                onChange={(e) => handleChange("specialInstructions", e.target.value)}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Remarks</CustomFormLabel>
              <CustomInput
                placeholder="Additional notes..."
                value={formData.remarks}
                onChange={(e) => handleChange("remarks", e.target.value)}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
          </SimpleGrid>
        </SectionLayout>

        {/* Revision (change order) in progress */}
        {isRevisionOpen && (
          <Box mt={4} w="100%" border="1px solid" borderColor="orange.200" bg="orange.50" borderRadius="md" px={4} py={3}>
            <Flex justify="space-between" align={{ base: "stretch", md: "center" }} direction={{ base: "column", md: "row" }} gap={3}>
              <Box minW={0}>
                <Text fontSize="sm" fontWeight="600" color="orange.800">
                  Revision {revisionNo} of {poData.poNumber}
                  {poData.poStatus === "draft" ? " · not sent yet" : poData.poStatus === "pending_approval" ? " · waiting for approval" : " · approved, not sent yet"}
                </Text>
                <Text fontSize="xs" color="orange.800" mt={0.5}>Reason: {poData.revisionReason || "-"}</Text>
                <Text fontSize="xs" color="gray.600" mt={0.5}>
                  The supplier still has {revisionNo > 1 ? `revision ${revisionNo - 1}` : "the original order"}
                  {lastSentVersion?.totalAmount != null ? ` (₹${Number(lastSentVersion.totalAmount).toLocaleString("en-IN", { minimumFractionDigits: 2 })})` : ""}.
                  {poData.poStatus === "draft" ? " Make the changes, save, then Submit and Send to Supplier again." : ""}
                  {" "}Approval is needed again only if the new total is higher and above the approval limit.
                </Text>
              </Box>
              {!isViewMode && (
                <Button size="sm" variant="outline" colorScheme="orange" onClick={handleDiscardRevision} isLoading={discarding} flexShrink={0}>
                  Discard revision
                </Button>
              )}
            </Flex>
          </Box>
        )}

        {/* Items Table */}
        <Box mt={4} w="100%">
          <SectionLayout>
            <Box w="100%">
              <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                <HStack spacing={2}>
                  <Text fontWeight="medium" fontSize="sm">Order Items</Text>
                  {/* Show indicator when MR is linked (create mode only) */}
                  {!isViewMode && isFromQuote && (
                    <Badge colorScheme="purple" fontSize="xs" px={2} py={0.5} textTransform="none">
                      From {poData?.linkedRfq?.rfqNumber || "RFQ"}{poData?.sourceQuote?.quoteNumber ? ` · quotation ${poData.sourceQuote.quoteNumber}` : ""}
                      {isRevisionOpen ? " · revision: rate and GST can change · quantity up to the quote" : " · item, rate and GST locked · quantity can only be lowered"}
                    </Badge>
                  )}
                  {!isViewMode && !isFromQuote && formData.materialRequisition && (
                    <Badge colorScheme="blue" fontSize="xs" px={2} py={0.5}>
                      🔗 Linked to MR • Items locked • MR Req = Original qty • Pending = Remaining to order
                    </Badge>
                  )}
                </HStack>
              {/* Hide Add button when MR is linked */}
              {!isViewMode && !formData.materialRequisition && !isFromQuote && (
                <CustomButton onClick={addItem} style={{ height: "1.5rem", fontSize: "0.75rem" }}>
                  <FiPlus style={{ marginRight: "4px" }} /> Add Item
                </CustomButton>
              )}
            </HStack>

            <Box overflowX="auto">
            <Table size="sm" variant="simple">
              <Thead>
                <Tr>
                  <Th fontSize="xs" py={1}>#</Th>
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">Type {!isViewMode && <Text as="span" color="red.500">*</Text>}</Th>
                  <Th fontSize="xs" py={1}>Select Item</Th>
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">Item Name {!isViewMode && <Text as="span" color="red.500">*</Text>}</Th>
                  <Th fontSize="xs" py={1}>Spec</Th>
                  <Th fontSize="xs" py={1}>HSN</Th>
                  {/* Show MR columns only in create mode when MR is linked */}
                  {!isViewMode && formData.materialRequisition && (
                    <>
                      <Th fontSize="xs" py={1}>MR Req</Th>
                      <Th fontSize="xs" py={1}>Pending</Th>
                    </>
                  )}
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">Qty {!isViewMode && <Text as="span" color="red.500">*</Text>}</Th>
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">Unit {!isViewMode && <Text as="span" color="red.500">*</Text>}</Th>
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">{isViewMode ? "Status · Required By" : "Required By"}</Th>
                  <Th fontSize="xs" py={1} whiteSpace="nowrap">Price {!isViewMode && <Text as="span" color="red.500">*</Text>}</Th>
                  <Th fontSize="xs" py={1}>GST %</Th>
                  <Th fontSize="xs" py={1}>{isInterState ? "IGST" : "CGST"}</Th>
                  <Th fontSize="xs" py={1}>{isInterState ? "-" : "SGST"}</Th>
                  <Th fontSize="xs" py={1}>Amount</Th>
                  {!isViewMode && !formData.materialRequisition && <Th fontSize="xs" py={1}>Action</Th>}
                </Tr>
              </Thead>
              <Tbody>
                {(formData.items || []).map((item, index) => {
                  // Check if MR is linked - lock item structure fields
                  const isMRLinked = !!formData.materialRequisition;
                  // In a revision the rate and GST may change; the quantity stays capped at the quote
                  const lockedByQuote = isFromQuote && !isRevisionOpen;
                  // Row amounts from the whole-PO calculation (GST rounded on the total and split exactly over the
                  // rows, as the server saves it); CGST+SGST vs IGST follows a supplier change
                  const shown = isViewMode ? item : { ...item, ...(totals.items?.[index] || {}) };

                  return (
                  <Tr key={index}>
                    <Td py={1} fontSize="xs">{index + 1}</Td>
                    <Td py={1}>
                      <CustomSelect
                        placeholder="Type"
                        value={item.itemType}
                        onChange={(e) => handleItemChange(index, "itemType", e.target.value)}
                        isDisabled={isViewMode || isMRLinked}
                        style={{ minWidth: "80px" }}
                      >
                        {enumOptions("itemTypes").map((t) => (
                          <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                      </CustomSelect>
                    </Td>
                    <Td py={1}>
                      {item.itemType === "paper" ? (
                        <CustomSelect
                          placeholder="Select Paper"
                          value={item.item?._id || item.item || ""}
                          onChange={(e) => handleItemChange(index, "item", e.target.value)}
                          isDisabled={isViewMode || isMRLinked}
                          isSearchable={!(isViewMode || isMRLinked)}
                          onSearch={searchPapers}
                          isLoading={paperPageLoading}
                          style={{ minWidth: "120px" }}
                        >
                          {/* The line's paper even when it is not among the loaded / found ones */}
                          {item.item && !paperItems.some((p) => String(p._id) === String(item.item?._id || item.item)) && (
                            <option value={item.item?._id || item.item}>{item.itemName || "Selected paper"}</option>
                          )}
                          {paperItems.map((p) => (
                            <option key={p._id} value={p._id}>{getPaperDisplayName(p)}</option>
                          ))}
                        </CustomSelect>
                      ) : item.itemType === "ink" ? (
                        <CustomSelect
                          placeholder="Select Item"
                          value={item.item || ""}
                          onChange={(e) => handleItemChange(index, "item", e.target.value)}
                          isDisabled={isViewMode || isMRLinked}
                          isSearchable={!(isViewMode || isMRLinked)}
                          onSearch={searchInks}
                          isLoading={inkPageLoading}
                          style={{ minWidth: "120px" }}
                        >
                          {/* The line's item even when it is not among the loaded ones */}
                          {item.item && !inkAndChemicalItems.some((i) => String(i._id) === String(item.item?._id || item.item)) && (
                            <option value={item.item?._id || item.item}>{item.itemName || "Selected item"}</option>
                          )}
                          {inkAndChemicalItems.map((i) => (
                            <option key={i._id} value={i._id}>{getInkDisplayName(i)}</option>
                          ))}
                        </CustomSelect>
                      ) : (
                        <Text fontSize="xs" color="gray.400">{isMRLinked ? "-" : "Select type first"}</Text>
                      )}
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Item"
                        value={item.itemName}
                        onChange={(e) => handleItemChange(index, "itemName", e.target.value)}
                        isReadOnly={isViewMode || isMRLinked || item.itemType === "paper" || item.itemType === "ink"}
                        style={{ height: "1.5rem", fontSize: "0.75rem", minWidth: "100px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="Spec"
                        value={item.specification}
                        onChange={(e) => handleItemChange(index, "specification", e.target.value)}
                        isReadOnly={isViewMode || isMRLinked}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                      />
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        placeholder="HSN"
                        value={item.hsnCode}
                        onChange={(e) => handleItemChange(index, "hsnCode", e.target.value)}
                        isReadOnly={isViewMode}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                      />
                    </Td>
                    {/* Show MR Original Qty and Pending Qty only in create mode when MR is linked */}
                    {!isViewMode && isMRLinked && (
                      <>
                        <Td py={1}>
                          <Tooltip label="Original quantity requested in MR" placement="top">
                            <Text fontSize="xs" color="gray.500" textAlign="center">
                              {item.mrOriginalQty || "-"}
                            </Text>
                          </Tooltip>
                        </Td>
                        <Td py={1}>
                          <Tooltip label={item.mrAlreadyOrdered > 0 ? `${item.mrAlreadyOrdered} already ordered in previous PO(s)` : "No previous orders"} placement="top">
                            <Text fontSize="xs" color={item.mrAlreadyOrdered > 0 ? "orange.500" : "green.500"} fontWeight="medium" textAlign="center">
                              {item.mrPendingQty || "-"}
                            </Text>
                          </Tooltip>
                        </Td>
                      </>
                    )}
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Qty"
                        value={item.quantity}
                        onChange={(e) => handleItemChange(index, "quantity", e.target.value)}
                        isReadOnly={isViewMode}
                        title={lockedByQuote && item.quotedQty ? `Quoted: ${item.quotedQty} (cannot order more)` : undefined}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "60px" }}
                      />
                      {isRevisionOpen && (Number(item.receivedQty) || 0) + (Number(item.shortClosedQty) || 0) > 0 && (
                        <Text fontSize="0.65rem" color={Number(item.quantity) < (Number(item.receivedQty) || 0) + (Number(item.shortClosedQty) || 0) ? "red.500" : "gray.500"} whiteSpace="nowrap">
                          {item.receivedQty > 0 ? `${item.receivedQty} received` : ""}{item.shortClosedQty > 0 ? `${item.receivedQty > 0 ? ", " : ""}${item.shortClosedQty} closed short` : ""} · min {(Number(item.receivedQty) || 0) + (Number(item.shortClosedQty) || 0)}
                        </Text>
                      )}
                    </Td>
                    <Td py={1}>
                      <CustomSelect
                        value={item.unit}
                        onChange={(e) => handleItemChange(index, "unit", e.target.value)}
                        isDisabled={isViewMode || isMRLinked}
                        style={{ minWidth: "70px" }}
                      >
                        {unitOptions(item.itemType || "other", item.unit).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                      </CustomSelect>
                    </Td>
                    <Td py={1} whiteSpace="nowrap">
                      {isViewMode ? (
                        // Derived line status (#24) and the next due date of the schedule (#26)
                        <Box>
                          <Badge fontSize="0.6rem" colorScheme={LINE_STATUS_COLOR[item.lineStatus] || "gray"}>{LINE_STATUS_LABEL[item.lineStatus] || item.lineStatus || "—"}</Badge>
                          {(item.deliveryDate || item.nextDue) && (
                            <Text display="block" fontSize="xs" color="gray.600" mt={1} data-testid={`po-line-due-${index}`}>
                              {`Due ${new Date(item.deliveryDate || item.nextDue).toLocaleDateString("en-IN")}`}
                            </Text>
                          )}
                          {(item.deliverySchedule || []).length > 0 && (
                            <Text as="button" type="button" display="block" fontSize="xs" color="blue.600" mt={1} onClick={() => setScheduleFor(index)}>
                              {`Schedule (${item.deliverySchedule.length})`}
                            </Text>
                          )}
                        </Box>
                      ) : (
                        // The line's own delivery date (report 2026-12-01 item 18): empty takes the PO's Expected Delivery
                        <CustomInput
                          type="date"
                          aria-label={`Delivery date of line ${index + 1}`}
                          title="Required By: this line's date (empty: the PO's Expected Delivery)"
                          value={item.deliveryDate ? String(item.deliveryDate).slice(0, 10) : ""}
                          min={new Date().toLocaleDateString("en-CA")}
                          onChange={(e) => handleItemChange(index, "deliveryDate", e.target.value)}
                          style={{ height: "1.5rem", fontSize: "0.7rem", minWidth: "120px" }}
                        />
                      )}
                    </Td>
                    <Td py={1}>
                      <CustomInput
                        type="number"
                        placeholder="Price"
                        value={item.unitPrice || item.rate || ""}
                        onChange={(e) => handleItemChange(index, "unitPrice", e.target.value)}
                        isReadOnly={isViewMode || lockedByQuote}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                      />
                      {/* Rate contract (#27): the line takes the contract rate; the server checks validity and quantity left */}
                      {!isViewMode && !lockedByQuote && contractLinesFor(item).length > 0 && (
                        <select
                          style={{ fontSize: "0.65rem", marginTop: 2, maxWidth: 110 }}
                          value={item.rateContractLineId || ""}
                          onChange={(e) => {
                            const hit = contractLinesFor(item).find((x) => String(x.line._id) === e.target.value);
                            handleItemChange(index, "rateContract", hit ? hit.contract._id : null);
                            handleItemChange(index, "rateContractLineId", hit ? hit.line._id : null);
                            if (hit) handleItemChange(index, "unitPrice", hit.line.rate);
                          }}
                        >
                          <option value="">No contract</option>
                          {contractLinesFor(item).map((x) => <option key={x.line._id} value={x.line._id}>{x.contract.contractNumber} ₹{x.line.rate}{x.line.balanceQty != null ? ` (${x.line.balanceQty} left)` : ""}</option>)}
                        </select>
                      )}
                      {isViewMode && item.rateContract && <Text fontSize="0.6rem" color="blue.600">Rate contract</Text>}
                      {/* Last purchase rate: the newest PO for this item (no GST), per this line's unit */}
                      {!isViewMode && item.lastPurchase && (
                        <Tooltip
                          hasArrow
                          label={`Last purchase rate: ${formatRate(item.lastPurchase.rate)} per ${item.lastPurchase.unit} · ${item.lastPurchase.poNumber}${item.lastPurchase.supplierName ? ` · ${item.lastPurchase.supplierName}` : ""}${item.lastPurchase.date ? ` · ${new Date(item.lastPurchase.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}`}
                        >
                          <Text fontSize="0.6rem" color="gray.500" whiteSpace="nowrap" mt={0.5} cursor="help">
                            Last {formatRate(item.lastPurchase.rate)}/{item.lastPurchase.unit} · {item.lastPurchase.poNumber}
                          </Text>
                        </Tooltip>
                      )}
                    </Td>
                    <Td py={1}>
                      {!chargesGst && !isViewMode ? (
                        <Text fontSize="xs" title="This supplier charges no GST (unregistered, composition or overseas): the PO is saved at 0%" data-testid="po-line-no-gst">0%</Text>
                      ) : (
                      <CustomSelect
                        value={String(item.taxPercent ?? item.gstPercent ?? "")}
                        onChange={(e) => handleItemChange(index, "taxPercent", e.target.value)}
                        isReadOnly={isViewMode || lockedByQuote}
                        style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                      >
                        {gstOptions(item.taxPercent ?? item.gstPercent).map((r) => <option key={r.value} value={String(r.value)}>{r.label}</option>)}
                      </CustomSelect>
                      )}
                    </Td>
                    <Td py={1} fontSize="xs">₹{(isInterState ? (shown.igstAmount || 0) : (shown.cgstAmount || 0)).toFixed(2)}</Td>
                    <Td py={1} fontSize="xs">₹{(isInterState ? 0 : (shown.sgstAmount || 0)).toFixed(2)}</Td>
                    <Td py={1} fontSize="xs" fontWeight="medium">₹{(shown.amount || 0).toFixed(2)}</Td>
                    {/* Hide delete button when MR is linked */}
                    {!isViewMode && !isMRLinked && (
                      <Td py={1}>
                        <IconButton
                          size="xs"
                          icon={<FiTrash2 />}
                          colorScheme="red"
                          variant="ghost"
                          onClick={() => removeItem(index)}
                          isDisabled={(formData.items || []).length <= 1}
                          aria-label="Remove"
                        />
                      </Td>
                    )}
                  </Tr>
                  );
                })}
              </Tbody>
            </Table>
          </Box>

          {/* Items validation error message */}
          {errors.items && (
            <Text color="red.500" fontSize="xs" mt={2}>
              {errors.items}
            </Text>
          )}

          {/* Charges + PO Summary Box */}
          <Flex justify="space-between" align="flex-start" mt={4} gap={4} wrap="wrap">
            <Box minW="260px" flex="1" maxW="520px">
              <Text fontWeight="medium" fontSize="sm" mb={2}>Other charges (₹)</Text>
              <SimpleGrid columns={3} spacing={2}>
                {[["freightCharges", "Freight"], ["packingCharges", "Packing"], ["otherCharges", "Other"]].map(([field, label]) => (
                  <FormControl key={field}>
                    <CustomFormLabel>{label}</CustomFormLabel>
                    <CustomInput
                      type="number"
                      min={0}
                      value={formData[field] ?? 0}
                      onChange={(e) => handleChange(field, e.target.value)}
                      isReadOnly={isViewMode}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </FormControl>
                ))}
              </SimpleGrid>
              <Text fontSize="xs" color="gray.500" mt={1}>Final amounts, added after GST.</Text>
            </Box>
            <POSummaryBox
              subtotal={totals.subtotal}
              discountAmount={totals.discountAmount}
              taxableAmount={totals.taxableAmount}
              cgstAmount={totals.cgstAmount}
              sgstAmount={totals.sgstAmount}
              igstAmount={totals.igstAmount}
              totalGstAmount={totals.totalGstAmount}
              otherCharges={totals.chargesAmount || 0}
              grandTotal={totals.totalAmount}
              isInterState={totals.isInterState ?? isInterState}
              showGstBreakdown={true}
            />
          </Flex>
            </Box>
          </SectionLayout>
        </Box>

        {/* Supplier side (email, link opened, confirmation) and the PO's activity */}
        {(isViewMode || isEditMode) && poData?._id && (
          <>
            <PoSupplierPanel po={poData} onChanged={() => invalidate("po")} showEdit={isViewMode} />
            <ActivityTimeline docType="po" docId={poData._id} refreshKey={poData.updatedAt} />
          </>
        )}

        {/* Action Buttons */}
        <ButtonsLayout>
          {isViewMode ? (
            <>
              {/* View mode: Print, Close and the lifecycle actions (workflow actions are done via Edit) */}
              <PrintButton template="po" data={poData} size="xs" />
              {lifecycleButtons}
              <CustomButton
                designType={3}
                onClick={() => onClose ? onClose() : navigate("/admin/inventory/purchase-order")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Close
              </CustomButton>
            </>
          ) : (
            <>
              {/* Edit mode: Show action buttons based on status */}

              {/* Draft Status: Save/Submit (also an approved PO not sent yet: saving sends it back to draft) */}
              {(!poData || poData?.poStatus === "draft" || canEditApproved) && (
                <>
                  <CustomButton
                    onClick={handleSave}
                    isLoading={submitting}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    Save as Draft
                  </CustomButton>
                  <CustomButton
                    designType={2}
                    onClick={handleSubmitForApproval}
                    isLoading={submitting}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    <FiSend style={{ marginRight: "4px" }} /> Submit for Approval
                  </CustomButton>
                </>
              )}

              {/* Pending approval: the approver decides on the PO page (Actions ▸ Approve / Reject…) */}

              {/* Approved: Send to Supplier (the approved version: save or discard unsaved changes first); the server needs purchaseOrder_send */}
              {poData?.poStatus === "approved" && hasPermission("purchaseOrder_send") && (
                <CustomButton
                  colorScheme="blue"
                  onClick={() => setSendOpen(true)}
                  isLoading={actionLoading}
                  isDisabled={isDirty}
                  title={isDirty ? "You have unsaved changes: save them (back to draft) or discard them before sending" : undefined}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  <FiTruck style={{ marginRight: "4px" }} /> Send to Supplier
                </CustomButton>
              )}

              {/* Goods can be received (same rule as the PO page and list) and the user may make a GRN */}
              {isPoOpenForReceipt(poData) && hasPermission("grn_create") && (
                <CustomButton
                  colorScheme="teal"
                  onClick={() => navigate(`/admin/inventory/grn/create?poId=${id}`)}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  <FiPackage style={{ marginRight: "4px" }} /> Create GRN
                </CustomButton>
              )}

              {lifecycleButtons}

              {/* Cancel button always shown in Edit mode */}
              <CustomButton
                designType={3}
                onClick={() => navigate("/admin/inventory/purchase-order")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          )}
        </ButtonsLayout>

        {/* Short close a partially received PO */}
        <ShortCloseDialog
          isOpen={shortCloseOpen}
          po={poData}
          onClose={() => setShortCloseOpen(false)}
          onConfirm={handleShortClose}
          isLoading={shortClosing}
        />

        {/* Add New Supplier Modal */}
        <SupplierFormModal
          isOpen={supplierModal.isOpen}
          onClose={supplierModal.onClose}
          onSuccess={handleNewSupplierSuccess}
          initialValues={{ itemTypes: [...new Set((formData.items || []).map((i) => i.itemType).filter(Boolean))] }}
        />
      </FormLayout>
      {/* Send to supplier: choose email / WhatsApp / mark as sent */}
      <SendPoDialog
        isOpen={sendOpen}
        onClose={() => setSendOpen(false)}
        po={sendOpen ? poData : null}
        onConfirm={handleSendToVendor}
        sending={sendOpen && actionLoading}
      />
      {/* Delivery schedule of one line (#26) */}
      <DeliveryScheduleEditor
        isOpen={scheduleFor !== null}
        onClose={() => setScheduleFor(null)}
        itemName={scheduleFor !== null ? (formData.items?.[scheduleFor]?.itemName || `Line ${scheduleFor + 1}`) : ""}
        quantity={scheduleFor !== null ? formData.items?.[scheduleFor]?.quantity : 0}
        unit={scheduleFor !== null ? formData.items?.[scheduleFor]?.unit : ""}
        value={scheduleFor !== null ? formData.items?.[scheduleFor]?.deliverySchedule || [] : []}
        readOnly={isViewMode}
        onSave={(rows) => handleItemChange(scheduleFor, "deliverySchedule", rows)}
      />
    </>
  );
}
