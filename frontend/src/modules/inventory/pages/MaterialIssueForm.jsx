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
  TableContainer,
  Text,
  Spinner,
  Alert,
  AlertIcon,
  Box,
  HStack,
  Textarea,
  Badge,
  Tooltip,
  Select,
} from "@chakra-ui/react";
import { useFormState } from "../../../hooks/useFormState";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { qk, useFormDocQuery, useDocActions } from "../../../api/query";
import { FiSave, FiCheck, FiX, FiXCircle } from "react-icons/fi";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";
import { getTodayForInput } from "../../../utils/dateHelpers";
import { materialIssueService, materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import DateInputField from "../../../components/forms/DateInputField";
import { StepBar, DocumentInfoCard, ReasonDialog } from "../components";
import useStepView from "../hooks/useStepView";
import useUnsavedChanges from "../hooks/useUnsavedChanges";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { snapshotOf } from "../utils/unsavedChanges.js";
import { getStepForStatus, reachedStepOf } from "../utils/stepView.js";
import { isDraftDoc, viewUrlOf, docUrlOf, returnedDocId } from "../utils/docLifecycle";
import { getErrorMessage } from "../../../api/query/queryClient";
import { issueMaxOf, remainingOf, stockHint } from "../utils/materialIssue.js";

// Helper function to get Job Card number from nested structure
const getJobCardNumber = (jobCard) => {
  if (!jobCard) return null;
  // Handle nested structure: jobCard.jobCardNo.jobCardNo (JobCardGenerate → JobSheetPreparation → string)
  if (typeof jobCard.jobCardNo === "object" && jobCard.jobCardNo?.jobCardNo) {
    return jobCard.jobCardNo.jobCardNo;
  }
  // Handle direct string: jobCard.jobCardNo
  if (typeof jobCard.jobCardNo === "string") {
    return jobCard.jobCardNo;
  }
  // Handle alternate field name
  if (jobCard.jobCardNumber) {
    return jobCard.jobCardNumber;
  }
  return null;
};

// Server message for a failed request (the one reader: api/query getErrorMessage)
const serverMessage = (error, fallback) => getErrorMessage(error, fallback);

const idOf = (v) => (v && typeof v === "object" ? v._id : v) || "";

// Stepper: Create -> Issued -> Returned (StatusFlowStepper "issue"); a partial return shows on the last step
const stepsFor = (issueStatus) =>
  issueStatus === "partially_returned"
    ? [
        { step: 1, label: "Create", status: "draft" },
        { step: 2, label: "Issued", status: "issued" },
        { step: 3, label: "Partly Returned", status: "partially_returned" },
      ]
    : null;

// Master item model only when the line has a master item (films / packing / other have none: null)
const itemModelOf = (line) => {
  if (!line.itemId) return null;
  if (line.itemModel) return line.itemModel;
  if (line.itemType === "paper") return "Paper";
  if (line.itemType === "ink") return "InkAndChemical";
  return null;
};

/**
 * Issue lines from the MR: one per MR line with something left to issue.
 * `draftItems` (edit mode): the saved draft's quantities are put on their MR lines (matched by MR line, else by
 * master item) and every other line starts at 0, so a skipped line can be added back.
 */
const linesFromMr = (mr, draftItems = null) => {
  const lines = (mr?.items || []).map((item, idx) => {
    const requestedQty = Number(item.quantity) || 0;
    const alreadyIssuedQty = Number(item.issuedQty) || 0;
    // Same figure as the server's cap: quantity − handed to a re-order MR − issued (B8)
    const remainingQty = remainingOf(item);
    return {
      mrItemIndex: idx,
      itemType: item.itemType,
      itemId: idOf(item.item),
      itemModel: item.itemModel || null,
      itemCode: item.itemCode || item.item?.itemCode || "",
      itemName: item.item?.paperName || item.item?.inkName || item.itemName || "Item",
      specification: item.specification || "",
      // The line is issued in the MR line's unit; the server converts to the stock unit (B8)
      unit: item.unit || "Pcs",
      stockUom: item.stockUom || "",
      conversionFactor: Number(item.conversionFactor) || 1,
      requestedQuantity: requestedQty,
      alreadyIssuedQuantity: alreadyIssuedQty,
      remainingQuantity: remainingQty,
      // The most it may take now: the remaining and the over-issue allowance (0% unless set)
      maxQuantity: issueMaxOf(item),
      issuedQuantity: draftItems ? 0 : remainingQty, // New issue: default to the remaining qty
      // From: a place picked ("": the item's issue location first, then the other places for what it is short of)
      fromLocation: "",
      locationName: "",
    };
  });
  if (!draftItems) return lines.filter((line) => line.remainingQuantity > 0);

  const used = new Set();
  draftItems.forEach((d) => {
    let line = Number.isInteger(d.mrItemIndex) ? lines[d.mrItemIndex] : null;
    if (!line && idOf(d.item)) line = lines.find((l) => l.itemId && l.itemId === idOf(d.item));
    // Drafts saved before lines carried their MR line: fall back to the name, only to show them
    if (!line) line = lines.find((l) => l.itemName.trim().toLowerCase() === String(d.itemName || "").trim().toLowerCase());
    if (!line) return;
    line.issuedQuantity = (Number(line.issuedQuantity) || 0) + (Number(d.issuedQty) || 0);
    line.fromLocation = idOf(d.askedLocation) || "";
    line.locationName = d.locationName || "";
    used.add(line.mrItemIndex);
  });
  return lines.filter((line) => line.remainingQuantity > 0 || used.has(line.mrItemIndex));
};

/** "1,000" / "0.25": a place's stock, as the store reads it */
const formatPlaceQty = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/** The From picker's first choice: the server's rule, said in words (the item's issue location first) */
const autoFromLabel = (lineplaces) => (lineplaces?.issueLocation?.name
  ? `${lineplaces.issueLocation.name} first (issue location)`
  : "Oldest lot first (any place)");

export default function MaterialIssueForm({ id: propId, isReadOnly, onClose }) {
  const { offered } = useInventoryEnums();
  // Where a return goes: the one chosen, else the first offered (Master › Reasons may turn "stock" off)
  const returnTargetOf = (v) => {
    const list = offered("issueReturnTargets");
    return list.some((o) => o.value === v) ? v : list[0]?.value || v;
  };

  // Use centralized form state hook
  const {
    id,
    navigate,
    location,
    searchParams,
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
  const { user } = useUser();
  const { hasPermission } = usePermission();
  const [issueData, setIssueData] = useState(null);

  const isReturnRoute = location.pathname.includes("/return/");
  const mrIdFromUrl = searchParams.get("mrId");

  // Fetch dropdowns
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    materialRequisitions: {
      endpoint: "/inventory/material-requisition/approved",
      params: { limit: 500 },
    },
    users: { endpoint: "/user", params: { status: 1, limit: 500 } },
    // Live, not a master's list: an MR just approved or a job just submitted shows at once
  }, { useCache: false });

  const { materialRequisitions = [], users = [] } = dropdowns;
  const [selectedMR, setSelectedMR] = useState(null);
  const [selectedJobCard, setSelectedJobCard] = useState("");

  // Extract unique Job Cards from approved MRs (exclude fully issued ones). Material goes to a job submitted to production
  // (manufacturing F3): one not submitted yet (or stopped) isn't offered, and the form says how many wait for that
  const { jobCardsWithMR, notSubmitted } = useMemo(() => {
    const jobCardMap = new Map();
    const waiting = new Set();
    (Array.isArray(materialRequisitions) ? materialRequisitions : []).forEach((mr) => {
      if (mr.jobCard && mr.jobCard._id) {
        // Check if this MR has any items with remaining quantity to issue
        const hasRemainingItems = (mr.items || []).some(item => {
          const quantity = item.quantity || 0;
          const issuedQty = item.issuedQty || 0;
          return quantity > issuedQty;
        });

        if (hasRemainingItems && mr.jobCard.jobCardStatus && !["not_started", "in_process"].includes(mr.jobCard.jobCardStatus)) {
          waiting.add(mr.jobCard._id);
        } else if (hasRemainingItems) {
          const jobCardNo = getJobCardNumber(mr.jobCard);
          if (!jobCardMap.has(mr.jobCard._id)) {
            jobCardMap.set(mr.jobCard._id, {
              _id: mr.jobCard._id,
              jobCardNo: jobCardNo || "Unknown",
              jobCard: mr.jobCard,
            });
          }
        }
      }
    });
    return { jobCardsWithMR: Array.from(jobCardMap.values()), notSubmitted: waiting.size };
  }, [materialRequisitions]);

  // Filter MRs based on selected Job Card
  const filteredMRs = useMemo(() => {
    if (!selectedJobCard) return [];
    return (Array.isArray(materialRequisitions) ? materialRequisitions : []).filter(
      (mr) => mr.jobCard && mr.jobCard._id === selectedJobCard
    );
  }, [materialRequisitions, selectedJobCard]);

  const [formData, setFormData] = useState({
    materialRequisition: "",
    jobCard: "",
    issueDate: getTodayForInput(),
    issuedTo: "",
    remarks: "",
    items: [],
  });

  // For return mode
  const [returnData, setReturnData] = useState({
    returnDate: getTodayForInput(),
    returnReason: "",
    returnTo: "stock",
    items: [],
  });
  // Return form as opened (unsaved-changes check before an earlier step is opened)
  const [returnSnapshot, setReturnSnapshot] = useState(null);

  // Step bar: finished steps open read-only (?step=<n>; in the list's popup, in state). A past step shows the
  // whole issue read-only with "Viewing: <step> · <date> by <user>" under the step bar. From the return
  // page the issue opens on its edit route (read-only once issued) and "Back to current step" returns here.
  const issueStatus = issueData?.issueStatus || "draft";
  const isReturnDirty = useUnsavedChanges(returnData, isReturnRoute ? returnSnapshot : null);
  const stepView = useStepView({
    currentStep: getStepForStatus(issueStatus, "issue"),
    maxStep: 3,
    reachedStep: reachedStepOf("issue", issueData),
    isCancelled: issueStatus === "cancelled",
    isCreate: !id,
    loaded: !!issueData,
    isDirty: isReturnDirty,
    onDiscard: () => returnSnapshot && setReturnData(snapshotOf(returnSnapshot)),
    viewPath: isReturnRoute ? location.pathname.replace("/return/", "/edit/") : undefined,
    local: !!propId,
  });

  // Mode detection. Only a draft can be edited: an issued / returned / cancelled issue opens read-only
  // (returns still go through the return route); a finished step being viewed is read-only too
  const isReturnMode = isReturnRoute && !stepView.isViewingPast;
  const isLocked = !!issueData && (!isDraftDoc(issueData, "issue") || issueData.issueStatus !== "draft");
  const isViewMode = isReadOnly || location.pathname.includes("/view/") || (isLocked && !isReturnMode) || stepView.isViewingPast;
  const isEditMode = !isReadOnly && !!id && !isViewMode && !isReturnMode;

  // Field mappings for data transformation
  const fieldMap = useMemo(() => ({
    materialRequisition: { type: "id" },
    jobCard: { type: "id" },
    issueDate: { type: "date" },
    issuedTo: { type: "id" },
    remarks: { default: "" },
    items: {
      type: "array",
      default: [],
      itemMap: {
        itemType: { default: "" },
        itemId: { transform: (val, item) => idOf(item?.item) || idOf(val) },
        itemModel: { transform: (val) => val || null },
        mrItemIndex: { transform: (val) => (Number.isInteger(val) ? val : null) },
        itemCode: { default: "" },
        itemName: { transform: (val, item) => item?.item?.paperName || item?.item?.inkName || val || "Item" },
        specification: { default: "" },
        unit: { default: "Pcs" },
        requestedQuantity: { transform: (val, item) => val ?? item?.requestedQty ?? 0 },
        issuedQuantity: { transform: (val, item) => val ?? item?.issuedQty ?? 0 },
        returnedQuantity: { transform: (val, item) => val ?? item?.returnedQty ?? 0 },
        // Where it was taken from (a draft: where it will be), as the server says
        locationName: { transform: (val) => val || "" },
        fromLocation: { transform: (val, item) => idOf(item?.askedLocation) || "" },
      },
    },
  }), []);

  // Load issue data for edit/view mode
  useFormDocQuery({
    entity: qk.inventory.issue,
    id,
    fetchFn: materialIssueService.getById,
    onDoc: (raw) => {
      setIssueData(raw);
      setSelectedMR(raw.materialRequisition);
      // Set Job Card selection for edit/view mode
      const jobCardId = raw.jobCard?._id || raw.materialRequisition?.jobCard?._id;
      if (jobCardId) {
        setSelectedJobCard(jobCardId);
      }
      if (isReturnRoute && raw.items) {
        const opened = {
          returnDate: getTodayForInput(),
          returnReason: "",
          returnTo: "stock",
          items: raw.items.map((item, idx) => ({
            itemIndex: idx,
            returnQuantity: 0,
            maxReturn: Math.max(
              0,
              (item.issuedQty || 0) - (item.returnedQty || 0) - (item.sentToJobWorkQty || 0)
            ),
          })),
        };
        setReturnData(opened);
        setReturnSnapshot(snapshotOf(opened));
      }
    },
    setFormData,
    setLoading,
    onError: (msg) => showError("Issue not loaded", msg),
    fieldMap,
    enabled: !!id,
  });

  // Edit mode: load the MR so every line knows what is still left to issue (the draft is not counted on it yet)
  useEffect(() => {
    if (!isEditMode || !issueData) return;
    const mrId = idOf(issueData.materialRequisition);
    if (!mrId) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await materialRequisitionService.getById(mrId);
        const mr = response?.data?.data || response?.data;
        if (cancelled || !mr?.items) return;
        setSelectedMR(mr);
        // What was typed while the MR was loading stays (2026-12-04: a quantity typed in the draft's first second was
        // put back to the draft's): only lines nobody touched take the draft's figures
        setFormData((prev) => ({
          ...prev,
          items: linesFromMr(mr, issueData.items || []).map((line) => {
            const typed = (prev.items || []).find((x) => x.touched && x.mrItemIndex === line.mrItemIndex);
            return typed ? { ...line, issuedQuantity: typed.issuedQuantity, fromLocation: typed.fromLocation, locationName: typed.locationName, touched: true } : line;
          }),
        }));
      } catch (error) {
        if (!cancelled) showError("MR not loaded", serverMessage(error, "Failed to load the Material Requisition"));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditMode, issueData]);

  // Load MR details when creating from URL param
  useEffect(() => {
    if (!id && mrIdFromUrl) {
      loadMRDetails(mrIdFromUrl);
    }
  }, [id, mrIdFromUrl]);

  const loadMRDetails = async (mrId) => {
    setLoading(true);
    try {
      const response = await materialRequisitionService.getById(mrId);
      if (response?.status && response.data) {
        const mr = response.data;
        setSelectedMR(mr);

        // Also set the Job Card selection
        if (mr.jobCard?._id) {
          setSelectedJobCard(mr.jobCard._id);
        }

        // Lines with something left to issue (each keeps its MR line index)
        const itemsWithRemaining = linesFromMr(mr);

        if (itemsWithRemaining.length === 0) {
          showWarning("Nothing left to issue", "All items from this MR have already been fully issued");
          setFormData((prev) => ({
            ...prev,
            materialRequisition: mr._id,
            jobCard: mr.jobCard?._id || "",
            items: [],
          }));
        } else {
          setFormData((prev) => ({
            ...prev,
            materialRequisition: mr._id,
            jobCard: mr.jobCard?._id || "",
            items: itemsWithRemaining,
          }));
        }
      }
    } catch (error) {
      showError("MR not loaded", serverMessage(error, "Failed to load MR details"));
    } finally {
      setLoading(false);
    }
  };

  // Handle Job Card selection
  const handleJobCardChange = async (jobCardId) => {
    setSelectedJobCard(jobCardId);
    // Clear MR selection when Job Card changes
    setSelectedMR(null);
    setFormData((prev) => ({
      ...prev,
      materialRequisition: "",
      jobCard: jobCardId,
      items: []
    }));
    if (errors.jobCard) {
      setErrors((prev) => ({ ...prev, jobCard: null }));
    }

    // Auto-select MR if only one MR exists for this Job Card
    if (jobCardId) {
      const mrsForJobCard = (Array.isArray(materialRequisitions) ? materialRequisitions : []).filter(
        (mr) => mr.jobCard && mr.jobCard._id === jobCardId
      );
      if (mrsForJobCard.length === 1) {
        // Auto-select the only MR
        await loadMRDetails(mrsForJobCard[0]._id);
      }
    }
  };

  const handleMRChange = async (mrId) => {
    if (!mrId) {
      setSelectedMR(null);
      setFormData((prev) => ({ ...prev, materialRequisition: "", items: [] }));
      return;
    }
    await loadMRDetails(mrId);
  };

  // Where each open MR line can be issued from (the From picker): the item's issue location and the stock by place
  const [places, setPlaces] = useState([]);
  const placesMrId = formData.materialRequisition || idOf(issueData?.materialRequisition) || "";
  useEffect(() => {
    if (!placesMrId || isViewMode || isReturnMode) return undefined;
    let cancelled = false;
    materialIssueService.getPlaces(placesMrId)
      .then((res) => { if (!cancelled) setPlaces(Array.isArray(res?.data) ? res.data : []); })
      .catch(() => { if (!cancelled) setPlaces([]); });
    return () => { cancelled = true; };
  }, [placesMrId, isViewMode, isReturnMode]);
  const placesOf = (item) => places.find((p) => p.mrItemIndex === item.mrItemIndex) || null;
  // Floor stock (inks, glue): not issued, its use is recorded at the job's Operation Card (manufacturing D4)
  const atStep = (item) => !!placesOf(item)?.atStep;

  const handleItemChange = (index, field, value) => {
    const updatedItems = [...formData.items];

    // Issue Qty: a negative value becomes 0; more than the remaining quantity stays as typed and is refused
    // under the field (nothing is silently lowered: the storekeeper sees what was asked for)
    if (field === "issuedQuantity" && value < 0) value = 0;

    updatedItems[index] = { ...updatedItems[index], [field]: value, touched: true };
    setFormData((prev) => ({ ...prev, items: updatedItems }));
  };

  const handleReturnItemChange = (index, value) => {
    const updatedItems = [...returnData.items];
    updatedItems[index] = {
      ...updatedItems[index],
      returnQuantity: Math.max(0, Math.min(value, updatedItems[index].maxReturn)),
    };
    setReturnData((prev) => ({ ...prev, items: updatedItems }));
  };

  // Validate form
  const validateForm = () => {
    const newErrors = {};
    if (!selectedJobCard && !formData.jobCard) newErrors.jobCard = "Job Card is required";
    if (!formData.materialRequisition) newErrors.materialRequisition = "Material Requisition is required";
    if (!formData.issueDate) newErrors.issueDate = "Issue Date is required";
    if (!formData.issuedTo) newErrors.issuedTo = "Please select who the material is issued to";
    const qty = (item) => Number(item.issuedQuantity) || 0;
    if (formData.items.length === 0) newErrors.items = "At least one item is required";
    else if (!formData.items.some((item) => !atStep(item) && qty(item) > 0)) {
      newErrors.items = "Enter an Issue Qty for at least one item (leave 0 to skip a line)";
    }

    const negative = formData.items.filter((item) => qty(item) < 0);
    if (negative.length > 0) {
      newErrors.items = `Issue Qty cannot be negative for: ${negative.map((i) => i.itemName).join(", ")}`;
    }

    // Validate each item's issue qty doesn't exceed remaining qty
    const invalidItems = formData.items.filter((item) => !atStep(item) && qty(item) > (item.maxQuantity ?? item.remainingQuantity ?? 0));
    if (invalidItems.length > 0) {
      newErrors.items = `Issue Qty cannot be more than the line may take (its remaining, with the over-issue allowance) for: ${invalidItems.map((i) => i.itemName).join(", ")}`;
    }

    setErrors(newErrors);
    return newErrors;
  };

  // Transform form data for API
  const transformData = (data) => {
    // Only lines with a quantity are issued; a line left at 0 is skipped
    const transformedItems = data.items
      .filter((item) => !atStep(item) && (parseFloat(item.issuedQuantity) || 0) > 0)
      .map((item) => ({
        itemType: item.itemType,
        item: item.itemId || null,
        itemModel: itemModelOf(item),
        itemCode: item.itemCode || null,
        itemName: item.itemName,
        specification: item.specification || null,
        requestedQty: parseFloat(item.requestedQuantity) || 0,
        issuedQty: parseFloat(item.issuedQuantity) || 0,
        unit: item.unit,
        mrItemIndex: Number.isInteger(item.mrItemIndex) ? item.mrItemIndex : null,
        fromLocation: item.fromLocation || null,
      }));

    return {
      materialRequisition: data.materialRequisition || undefined,
      jobCard: data.jobCard || undefined,
      issueDate: data.issueDate,
      issuedTo: data.issuedTo,
      items: transformedItems,
      remarks: data.remarks || undefined,
    };
  };

  // Form submission - Save Draft only
  // Saves / confirm / returns run as mutations that invalidate issues, stock, the stock ledger and
  // the MR (every action here navigates back to the list, so nothing waits for a refetch)
  const save = useDocActions(qk.inventory.issue, null, "issue");
  // Actions on this issue (cancel): the form refetches it and shows the new state
  const act = useDocActions(qk.inventory.issue, id, "issue");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const canCancelIssue = !isReturnMode && issueData?.issueStatus === "issued" && hasPermission("materialIssue_cancel");

  // Cancel an issued issue: the issued material goes back into stock (ReasonDialog shows a failure)
  const handleCancelIssue = async (reason) => {
    setCancelling(true);
    try {
      await act(materialIssueService.cancel, id, { reason });
      showSuccess("Cancelled", `${issueData?.issueNumber || "Issue"} cancelled - the material is back in stock`);
      setCancelOpen(false);
    } finally {
      setCancelling(false);
    }
  };

  // Double submit guard: a synchronous lock (state updates are not seen by a second click in the same frame); the
  // buttons are disabled while it saves
  const busyRef = useRef(false);

  const { submitDraft } = useFormSubmit({
    createFn: (data) => save(materialIssueService.create, data),
    // The copy it was opened on (__v): a save after someone else's is refused, never silently over theirs
    updateFn: (docId, data) => save(materialIssueService.update, docId, { ...data, ...(issueData?.__v !== undefined ? { __v: issueData.__v } : {}) }),
    id,
    setSubmitting: setSaving,
    setErrors,
    validate: () => validateForm(),
    transformData,
    onSuccess: (res) => {
      showSuccess("Saved as draft", `${issueData?.issueNumber || "The issue"} is saved: Issue it when the goods leave the store`);
      // The saved draft opens on its document page (issuing it is the next click there)
      const savedId = id || returnedDocId(res);
      navigate(savedId ? docUrlOf("issue", savedId) : "/admin/inventory/material-issue", { replace: !id });
    },
    onError: (msg) => showError("Issue not saved", msg),
  });

  // A new issue saved as draft by a Confirm that then failed: later clicks update that draft, never create another
  const [savedDraftId, setSavedDraftId] = useState(null);

  // Handle Save Record (Confirm Issue) - takes the material out of stock
  const handleConfirmIssue = async () => {
    if (saving) return;
    // Validate form first
    const errors = validateForm();
    if (Object.keys(errors).length > 0) {
      showError("Not confirmed", "Please fix the errors before confirming");
      return;
    }

    setSaving(true);
    try {
      let issueId = id || savedDraftId;

      // If new record, first create as draft
      if (!issueId) {
        const createResponse = await save(materialIssueService.create, transformData(formData, "draft"));
        if (!createResponse?.status) {
          throw new Error(createResponse?.message || "Failed to create issue");
        }
        issueId = createResponse.data?._id || createResponse.data?.data?._id;
        if (!issueId) {
          throw new Error("Failed to get issue ID after creation");
        }
        setSavedDraftId(issueId);
      } else {
        // Update existing draft first
        const updateResponse = await save(materialIssueService.update, issueId, { ...transformData(formData, "draft"), ...(id && issueData?.__v !== undefined ? { __v: issueData.__v } : {}) });
        if (!updateResponse?.status) {
          throw new Error(updateResponse?.message || "Failed to update issue");
        }
      }

      // Now confirm the issue - this takes the material out of stock
      const confirmResponse = await save(materialIssueService.confirmIssue, issueId);
      if (confirmResponse?.status) {
        showSuccess("Issued", "Material Issue confirmed - stock deducted");
        navigate(docUrlOf("issue", issueId), { replace: !id });
      } else {
        throw new Error(confirmResponse?.message || "Failed to confirm issue");
      }
    } catch (error) {
      showError("Not issued", serverMessage(error, "Failed to confirm issue"));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (asDraft = true) => {
    if (saving || busyRef.current) return;
    busyRef.current = true;
    try {
      await submitOnce(asDraft);
    } finally {
      busyRef.current = false;
    }
  };

  const submitOnce = async (asDraft) => {
    if (asDraft) {
      if (savedDraftId && !id) {
        // Already saved as a draft by a failed Confirm: update that draft instead of creating a second one
        if (Object.keys(validateForm()).length > 0) return;
        setSaving(true);
        try {
          await save(materialIssueService.update, savedDraftId, transformData(formData, "draft"));
          showSuccess("Saved as draft", "The issue is saved: Issue it when the goods leave the store");
          navigate(docUrlOf("issue", savedDraftId), { replace: true });
        } catch (error) {
          showError("Not saved", serverMessage(error, "Failed to save"));
        } finally {
          setSaving(false);
        }
        return;
      }
      await submitDraft(formData);
    } else {
      // Confirm issue - this reserves stock
      await handleConfirmIssue();
    }
  };

  const handleRecordReturn = async () => {
    if (saving || busyRef.current) return;
    const hasReturn = returnData.items.some((item) => item.returnQuantity > 0);
    if (!hasReturn) {
      showError("Not recorded", "Please enter return quantity for at least one item");
      return;
    }

    setSaving(true);
    busyRef.current = true;
    try {
      const response = await save(materialIssueService.recordReturn, id, {
        returnDate: returnData.returnDate,
        returnReason: returnData.returnReason,
        // Rejected at the machine: the goods go to quarantine, not back to the usable lot (#45)
        returnTo: returnTargetOf(returnData.returnTo || "stock"),
        items: returnData.items.filter((item) => item.returnQuantity > 0),
      });

      if (response?.status) {
        showSuccess("Recorded", "Return recorded successfully");
        navigate(docUrlOf("issue", id));
      }
    } catch (error) {
      showError("Not recorded", serverMessage(error, "Failed to record return"));
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };

  // Spinner only while the issue / source MR loads; dropdown lists load inside their own selects
  if (loading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minH="400px">
        <Spinner size="xl" />
      </Box>
    );
  }

  return (
    <>

      <FormLayout>
        {/* The next step on top (owner 2026-11-17: as the Work Order's Edit): save the draft, or issue the material */}
        {!isViewMode && !isReturnMode && (
          <HStack justify="flex-end" spacing={2} mb={2} data-testid="issue-next-step">
            <CustomButton
              leftIcon={<FiSave />}
              onClick={() => handleSubmit(true)}
              isLoading={saving}
              isDisabled={saving}
              designType={3}
              style={{ height: "1.75rem", fontSize: "0.8rem" }}
            >
              Save Draft
            </CustomButton>
            {/* Stock leaves the store: the server needs materialIssue_issue */}
            {hasPermission("materialIssue_issue") && (
              <CustomButton
                leftIcon={<FiCheck />}
                onClick={() => handleSubmit(false)}
                isLoading={saving}
                isDisabled={saving || formData.items.some((item) => (Number(item.issuedQuantity) || 0) > (item.maxQuantity ?? item.remainingQuantity ?? 0))}
                colorScheme="green"
                style={{ height: "1.75rem", fontSize: "0.8rem" }}
              >
                Confirm Issue
              </CustomButton>
            )}
          </HStack>
        )}
        {/* Step bar: click a finished step to see it (read-only) */}
        <StepBar stepView={stepView} docType="issue" currentStatus={issueStatus} steps={stepsFor(issueStatus)} doc={issueData} />

        {/* Document Info Card */}
        {issueData && (
          <DocumentInfoCard
            document={issueData}
            docType="issue"
            status={issueData.issueStatus || "draft"}
            onBeforeNavigate={onClose}
            onLinkClick={(field) => {
              const mrId = idOf(issueData.materialRequisition);
              if (field.label === "Linked MRN" && mrId) window.open(viewUrlOf("mr", mrId), "_blank");
            }}
          />
        )}

        {/* Job Card & MR Info Alert (new issue; a saved one shows them on the info card) */}
        {!issueData && (selectedJobCard || selectedMR) && (
          <Alert status="info" borderRadius="md" mb={3} py={2}>
            <AlertIcon />
            <Text fontSize="0.75rem">
              Job Card: <strong>{getJobCardNumber(selectedMR?.jobCard) || jobCardsWithMR.find(jc => jc._id === selectedJobCard)?.jobCardNo || "-"}</strong>
              {selectedMR && (
                <> | MR: <strong>{selectedMR.requisitionNo || selectedMR.mrNumber}</strong></>
              )}
            </Text>
          </Alert>
        )}

        {/* Form Fields */}
        {!isReturnMode && (
          <SectionLayout>
            <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={2} w="100%">
              {/* Job Card Dropdown - First */}
              <FormControl isRequired isInvalid={errors.jobCard} isDisabled={isViewMode || isEditMode}>
                <CustomFormLabel>Job Card</CustomFormLabel>
                {isViewMode || isEditMode ? (
                  <CustomInput
                    value={getJobCardNumber(selectedMR?.jobCard) || getJobCardNumber(issueData?.jobCard) || "-"}
                    isReadOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                ) : (
                  <CustomSelect
                    placeholder="Select Job Card"
                    value={selectedJobCard}
                    onChange={(e) => handleJobCardChange(e.target.value)}
                    isLoading={dropdownsLoading}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {jobCardsWithMR.map((jc) => (
                      <option key={jc._id} value={jc._id}>
                        {jc.jobCardNo}
                      </option>
                    ))}
                  </CustomSelect>
                )}
                {!id && notSubmitted > 0 && (
                  <Text fontSize="xs" color="fg.subtle" mt={1} data-testid="issue-not-submitted">
                    {notSubmitted} more {notSubmitted > 1 ? "jobs have" : "job has"} an approved MR but {notSubmitted > 1 ? "are" : "is"} not submitted to production yet: submit in Manufacturing, Production Jobs first.
                  </Text>
                )}
                {errors.jobCard && (
                  <FormErrorMessage fontSize="xs">{errors.jobCard}</FormErrorMessage>
                )}
              </FormControl>

              {/* Material Requisition Dropdown - Second (filtered by Job Card) */}
              <FormControl isRequired isInvalid={errors.materialRequisition} isDisabled={isViewMode || isEditMode || !selectedJobCard}>
                <CustomFormLabel>Material Requisition</CustomFormLabel>
                {isViewMode || isEditMode ? (
                  <CustomInput
                    value={selectedMR?.requisitionNo || issueData?.materialRequisition?.requisitionNo || issueData?.materialRequisition?.mrNumber || "-"}
                    isReadOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                ) : (
                  <CustomSelect
                    placeholder={selectedJobCard ? "Select MR" : "Select Job Card first"}
                    value={formData.materialRequisition}
                    onChange={(e) => {
                      handleMRChange(e.target.value);
                      if (errors.materialRequisition) {
                        setErrors((prev) => ({ ...prev, materialRequisition: null }));
                      }
                    }}
                    isLoading={dropdownsLoading}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {filteredMRs.map((mr) => (
                      <option key={mr._id} value={mr._id}>
                        {mr.requisitionNo || mr.mrNumber}
                      </option>
                    ))}
                  </CustomSelect>
                )}
                {errors.materialRequisition && (
                  <FormErrorMessage fontSize="xs">{errors.materialRequisition}</FormErrorMessage>
                )}
              </FormControl>

              <DateInputField
                label="Issue Date"
                value={formData.issueDate}
                onChange={(val) => {
                  setFormData((prev) => ({ ...prev, issueDate: val }));
                  if (errors.issueDate) {
                    setErrors((prev) => ({ ...prev, issueDate: null }));
                  }
                }}
                isRequired
                isDisabled={isViewMode}
                error={errors.issueDate}
                maxW="160px"
              />

              <FormControl isRequired isInvalid={errors.issuedTo}>
                <CustomFormLabel>Issued To</CustomFormLabel>
                {isViewMode ? (
                  <CustomInput
                    value={issueData?.issuedTo?.name || issueData?.issuedTo?.username || "-"}
                    isReadOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                ) : (
                  <CustomSelect
                    placeholder="Select Person"
                    value={formData.issuedTo}
                    onChange={(e) => {
                      setFormData((prev) => ({ ...prev, issuedTo: e.target.value }));
                      if (errors.issuedTo) {
                        setErrors((prev) => ({ ...prev, issuedTo: null }));
                      }
                    }}
                    isLoading={dropdownsLoading}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    {(Array.isArray(users) ? users : []).map((u) => (
                      <option key={u._id} value={u._id}>
                        {u.name || u.username || u.email}
                      </option>
                    ))}
                  </CustomSelect>
                )}
                {errors.issuedTo && (
                  <FormErrorMessage fontSize="xs">{errors.issuedTo}</FormErrorMessage>
                )}
              </FormControl>

              <FormControl>
                <CustomFormLabel>Issued By</CustomFormLabel>
                <CustomInput
                  value={
                    issueData && isViewMode
                      ? issueData.issuedBy?.name || issueData.createdBy?.name || "-"
                      : user?.name || user?.username || "Current User"
                  }
                  isReadOnly
                  style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f7fafc" }}
                />
              </FormControl>
            </SimpleGrid>
          </SectionLayout>
        )}

        {/* Return Mode Fields */}
        {isReturnMode && (
          <SectionLayout>
            <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2} w="100%">
              <DateInputField
                label="Return Date"
                value={returnData.returnDate}
                onChange={(val) => setReturnData((prev) => ({ ...prev, returnDate: val }))}
                maxDate={getTodayForInput()}
                isRequired
                maxW="160px"
              />

              <FormControl>
                <CustomFormLabel>Return To</CustomFormLabel>
                <CustomSelect
                  value={returnTargetOf(returnData.returnTo || "stock")}
                  onChange={(e) => setReturnData((prev) => ({ ...prev, returnTo: e.target.value }))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {offered("issueReturnTargets").map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </CustomSelect>
              </FormControl>
              <FormControl isRequired={returnTargetOf(returnData.returnTo || "stock") === "quarantine"}>
                <CustomFormLabel>Return Reason</CustomFormLabel>
                <CustomInput
                  value={returnData.returnReason}
                  onChange={(e) => setReturnData((prev) => ({ ...prev, returnReason: e.target.value }))}
                  placeholder={returnTargetOf(returnData.returnTo || "stock") === "quarantine" ? "Why the goods are rejected (required)" : "Reason for return"}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                />
              </FormControl>
            </SimpleGrid>
          </SectionLayout>
        )}

        {/* Items Table - Simplified */}
        <Box mt={4} w="100%">
          <SectionLayout>
            <Box w="100%">
              <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                <Text fontSize="0.85rem" fontWeight="semibold">
                  {isReturnMode ? "Items to Return" : "Items"}
                </Text>
              </HStack>
              <TableContainer borderRadius="md" border="1px solid" borderColor="gray.200">
                <Table size="sm" variant="simple">
                  <Thead bg="blue.50">
                    <Tr>
                      <Th fontSize="0.7rem">Item</Th>
                      <Th fontSize="0.7rem">Unit</Th>
                      <Th fontSize="0.7rem" isNumeric>Requested</Th>
                      {isReturnMode ? (
                        <>
                          <Th fontSize="0.7rem" isNumeric>Issued</Th>
                          <Th fontSize="0.7rem" isNumeric>Already Returned</Th>
                          <Th fontSize="0.7rem" isNumeric>Return Qty</Th>
                        </>
                      ) : (
                        <>
                          <Th fontSize="0.7rem" isNumeric>Already Issued</Th>
                          <Th fontSize="0.7rem" isNumeric>Remaining</Th>
                          <Th fontSize="0.7rem" isNumeric>Issue Qty</Th>
                          <Th fontSize="0.7rem">From</Th>
                        </>
                      )}
                    </Tr>
                  </Thead>
                  <Tbody>
                    {formData.items.length === 0 ? (
                      <Tr>
                        <Td colSpan={isReturnMode ? 6 : 7} textAlign="center" py={8}>
                          <Text color="gray.500" fontSize="0.75rem">
                            {formData.materialRequisition ? "No items found or all items fully issued" : "Select a Material Requisition to load items"}
                          </Text>
                        </Td>
                      </Tr>
                    ) : (
                      formData.items.map((item, index) => (
                        <Tr key={index}>
                          <Td>
                            <Text fontWeight="medium" fontSize="0.75rem">{item.itemName}</Text>
                            <Text fontSize="0.65rem" color="gray.500">
                              {item.itemCode ? `${item.itemCode} | ` : ""}{item.itemType}
                            </Text>
                          </Td>
                          <Td fontSize="0.75rem">{item.unit}</Td>
                          <Td isNumeric fontSize="0.75rem">{item.requestedQuantity}</Td>
                          {isReturnMode ? (
                            <>
                              <Td isNumeric fontSize="0.75rem">{item.issuedQuantity}</Td>
                              <Td isNumeric fontSize="0.75rem">{item.returnedQuantity || 0}</Td>
                              <Td isNumeric>
                                <CustomInput
                                  type="number"
                                  w="80px"
                                  value={returnData.items[index]?.returnQuantity || 0}
                                  onChange={(e) => handleReturnItemChange(index, parseFloat(e.target.value) || 0)}
                                  max={returnData.items[index]?.maxReturn || 0}
                                  min={0}
                                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                />
                              </Td>
                            </>
                          ) : (
                            <>
                              <Td isNumeric fontSize="0.75rem" color="gray.600">{item.alreadyIssuedQuantity || 0}</Td>
                              <Td isNumeric fontSize="0.75rem" fontWeight="semibold" color={item.remainingQuantity > 0 ? "orange.600" : "green.600"}>
                                {item.remainingQuantity || 0}
                              </Td>
                              <Td isNumeric>
                                {!isViewMode && atStep(item) ? (
                                  <Text fontSize="0.7rem" color="purple.600" whiteSpace="nowrap" data-testid={`issue-at-step-${index}`}>Used at its Operation Card</Text>
                                ) : isViewMode ? (
                                  <Text fontSize="0.75rem">{item.issuedQuantity}</Text>
                                ) : (
                                  <Tooltip
                                    label={`Max: ${item.maxQuantity ?? item.remainingQuantity} ${item.unit}`}
                                    fontSize="xs"
                                    placement="top"
                                  >
                                    <CustomInput
                                      type="number"
                                      w="80px"
                                      value={item.issuedQuantity}
                                      onChange={(e) => handleItemChange(index, "issuedQuantity", parseFloat(e.target.value) || 0)}
                                      min={0}
                                      max={item.maxQuantity ?? item.remainingQuantity}
                                      style={{
                                        height: "1.5rem",
                                        fontSize: "0.75rem",
                                        borderColor: item.issuedQuantity > (item.maxQuantity ?? item.remainingQuantity) ? "red" : undefined,
                                      }}
                                    />
                                  </Tooltip>
                                )}
                                {stockHint(item.issuedQuantity, item) && (
                                  <Text fontSize="0.65rem" color="gray.500" whiteSpace="nowrap">
                                    {stockHint(item.issuedQuantity, item)} from stock
                                  </Text>
                                )}
                                {!isViewMode && item.issuedQuantity > (item.maxQuantity ?? item.remainingQuantity) && (
                                  <Text fontSize="0.65rem" color="red.500" whiteSpace="nowrap" role="alert">
                                    Only {item.remainingQuantity} {item.unit} requested on this line{(item.maxQuantity ?? 0) > item.remainingQuantity ? ` (${item.maxQuantity} with the allowance)` : ""}
                                  </Text>
                                )}
                                {!isViewMode && item.issuedQuantity > item.remainingQuantity && item.issuedQuantity <= (item.maxQuantity ?? item.remainingQuantity) && (
                                  <Text fontSize="0.65rem" color="orange.600" whiteSpace="nowrap" data-testid={`issue-over-${index}`}>
                                    {+(item.issuedQuantity - item.remainingQuantity).toFixed(3)} {item.unit} over what is asked (allowed)
                                  </Text>
                                )}
                              </Td>
                              <Td data-testid={`issue-from-${index}`}>
                                {!isViewMode && atStep(item) ? (
                                  <Text fontSize="0.65rem" color="gray.500">On the floor</Text>
                                ) : isViewMode ? (
                                  <Text fontSize="0.75rem">{item.locationName || "—"}</Text>
                                ) : (
                                  <>
                                    <Select
                                      size="xs"
                                      w="190px"
                                      aria-label={`Issue ${item.itemName} from`}
                                      value={item.fromLocation || ""}
                                      onChange={(e) => handleItemChange(index, "fromLocation", e.target.value)}
                                    >
                                      <option value="">{autoFromLabel(placesOf(item))}</option>
                                      {(placesOf(item)?.places || []).map((p) => (
                                        <option key={p._id} value={p._id}>{`${p.name}: ${formatPlaceQty(p.quantity)} ${placesOf(item)?.unit || item.stockUom || ""}`}</option>
                                      ))}
                                    </Select>
                                    {item.locationName && !item.fromLocation && (
                                      <Text fontSize="0.65rem" color="gray.500">Saved draft takes it from {item.locationName}</Text>
                                    )}
                                  </>
                                )}
                              </Td>
                            </>
                          )}
                        </Tr>
                      ))
                    )}
                  </Tbody>
                </Table>
              </TableContainer>
            </Box>
          </SectionLayout>
        </Box>

        {/* Remarks */}
        {!isReturnMode && (
          <Box w="100%" mt={3}>
            <FormControl>
              <CustomFormLabel>Remarks</CustomFormLabel>
              <Textarea
                value={formData.remarks}
                onChange={(e) => setFormData((prev) => ({ ...prev, remarks: e.target.value }))}
                placeholder="Enter any remarks..."
                rows={2}
                isReadOnly={isViewMode}
                fontSize="0.75rem"
                size="sm"
              />
            </FormControl>
          </Box>
        )}

        {/* Action Buttons */}
        <ButtonsLayout>
          {canCancelIssue && (
            <CustomButton
              leftIcon={<FiXCircle />}
              onClick={() => setCancelOpen(true)}
              isDisabled={saving || cancelling}
              colorScheme="red"
              variant="outline"
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Cancel Issue
            </CustomButton>
          )}
          {isReturnMode && ["issued", "partially_returned"].includes(issueData?.issueStatus) && hasPermission("materialIssue_issue") && (
            <CustomButton
              leftIcon={<FiCheck />}
              onClick={handleRecordReturn}
              isLoading={saving}
              isDisabled={saving}
              colorScheme="green"
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Record Return
            </CustomButton>
          )}
          <CustomButton
            leftIcon={<FiX />}
            designType={3}
            onClick={() => onClose ? onClose() : navigate("/admin/inventory/material-issue")}
            style={{ height: "1.5rem", fontSize: "0.75rem" }}
          >
            {isViewMode ? "Close" : "Cancel"}
          </CustomButton>
        </ButtonsLayout>

        <ReasonDialog
          isOpen={cancelOpen}
          title={`Cancel ${issueData?.issueNumber || "issue"}?`}
          prompt="Everything issued on this document goes back into stock and the issue becomes read-only. This cannot be undone."
          placeholder="Why is this issue cancelled?"
          confirmLabel="Cancel Issue"
          closeLabel="Keep Issue"
          minLength={5}
          onConfirm={handleCancelIssue}
          onClose={() => setCancelOpen(false)}
          isLoading={cancelling}
        />
      </FormLayout>
    </>
  );
}
