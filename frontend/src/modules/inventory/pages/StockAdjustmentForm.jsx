import { useState, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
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
  IconButton,
  Spinner,
  Flex,
  HStack,
  VStack,
  Textarea,
} from "@chakra-ui/react";
import { useRemoteSearch } from "../../../hooks/useRemoteSearch";
import { useFormState } from "../../../hooks/useFormState";
import { useArrayField } from "../../../hooks/useArrayField";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { qk, useFormDocQuery, useDocActions } from "../../../api/query";
import { FiPlus, FiTrash2, FiXCircle, FiCopy } from "react-icons/fi";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import DateInputField from "../../../components/forms/DateInputField";
import { useUser } from "../../../Admin/context/UserContext";
import { stockAdjustmentService, inventoryStockService, inventoryLocationService } from "../../../api/services/inventoryModule.service";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { usePermission } from "../../../hooks/usePermission";
import { getTodayForInput, formatDateForDisplay } from "../../../utils/dateHelpers";
import { StepBar, DocumentInfoCard, ReasonDialog } from "../components";
import useStepView from "../hooks/useStepView";
import { getStepForStatus, reachedStepOf } from "../utils/stepView.js";
import { isDraftDoc, isCancelledDoc, returnedDocId, docUrlOf } from "../utils/docLifecycle";
import { useAmend } from "../utils/useAmend";
import {
  signRuleOf, applyTyped, directionOf, withQty, retype, rateEditable, qtyColumnLabel, payloadItems, belowZero,
} from "../utils/stockAdjustment.js";


// Empty item template for stock adjustment
const emptyItem = {
  stock: "",
  itemCode: "",
  itemName: "",
  itemType: "",
  specification: "",
  unit: "Pcs",
  rate: 0,
  currentQuantity: 0,
  adjustmentQuantity: 0, // signed: + adds, − removes (see utils/stockAdjustment.js)
  direction: "add",
  newQuantity: 0,
  value: 0,
  location: "",
  batchNumber: "",
  notes: "",
};

export default function StockAdjustmentForm({ id: propId, isReadOnly, onClose }) {
  const { options: enumOptions, labelOf } = useInventoryEnums();

  // Use centralized form state hook
  const {
    id,
    navigate,
    searchParams,
    isViewMode: isViewRoute,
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
  const { permission } = useUser();
  const { hasPermission } = usePermission();

  const stockIdFromUrl = searchParams.get("stockId");

  // Bins from the cached dropdowns; the lots fresh from the server (the quantities the below-zero check reads), never
  // from the day-long dropdown cache, and every lot with stock, not the first 500
  const { data: dropdowns, loading: locationsLoading } = useMultipleDropdowns({
    locations: { endpoint: "/inventory/locations/dropdown", params: {} },
  });
  const lotsQuery = useQuery({
    queryKey: [...qk.inventory.stock.all, "for-adjustment"],
    queryFn: async ({ signal }) => (await inventoryStockService.getAll({ limit: 100000 }, { signal }))?.data ?? [],
  });
  const stockItems = useMemo(() => { const list = lotsQuery.data?.data || lotsQuery.data || []; return Array.isArray(list) ? list : []; }, [lotsQuery.data]);
  const dropdownsLoading = locationsLoading || lotsQuery.isLoading;
  const { locations = [] } = dropdowns;
  // Found stock (an empty lot, a new batch): any item of the master, the empty ones too (Stock Balance rows)
  const masterItemsQuery = useQuery({
    queryKey: [...qk.inventory.stock.all, "items-for-adjustment"],
    queryFn: async ({ signal }) => (await inventoryStockService.getItems({ limit: 20000 }, { signal }))?.data ?? [],
    enabled: !isReadOnly,
  });
  const masterItems = useMemo(() => {
    const list = masterItemsQuery.data?.data || masterItemsQuery.data || [];
    return (Array.isArray(list) ? list : []).slice().sort((a, b) => String(a.itemName || "").localeCompare(String(b.itemName || "")));
  }, [masterItemsQuery.data]);

  // A found or opening stock line: any item of the master, in stock before or never yet, searched on the server
  const { found: anyItems, search: searchItems, browse: browseItems } = useRemoteSearch("/inventory/stock/all-items", {}, 50);
  useEffect(() => { if (!isReadOnly) browseItems(30); }, [isReadOnly, browseItems]);

  const [formData, setFormData] = useState({
    adjustmentType: "correction",
    adjustmentDate: getTodayForInput(),
    reasonCode: "",
    reasonDescription: "",
    inventoryAudit: "", // Reference to audit if applicable
    remarks: "",
    items: [],
  });

  // Array field management for items
  const {
    addItem: addItemToArray,
    removeItem: removeItemFromArray,
  } = useArrayField({
    setFormData,
    fieldName: "items",
    emptyItem,
    minItems: 0, // Can have zero items
  });

  const [adjustmentData, setAdjustmentData] = useState(null);

  // Define field mappings for data transformation
  const fieldMap = useMemo(() => ({
    adjustmentType: { default: "correction" },
    adjustmentDate: { type: "date" },
    reasonCode: { default: "" },
    reasonDescription: { default: "" },
    inventoryAudit: { type: "id" },
    remarks: { default: "" },
    items: {
      type: "array",
      default: [],
      itemMap: {
        // Handle stock which can come from multiple fields
        stock: {
          transform: (val, item) =>
            val?._id || item?.inventoryStock?._id || val || "",
        },
        itemCode: { default: "" },
        // Handle itemName with fallback from nested stock data
        itemName: {
          transform: (val, item) =>
            item?.stock?.itemId?.paperName
            || item?.stock?.itemId?.inkName
            || val
            || "Item",
        },
        // Handle itemType from stock or item
        itemType: {
          transform: (val, item) => item?.stock?.itemType || val || "",
        },
        specification: { default: "" },
        unit: { default: "Pcs" },
        rate: { type: "number", default: 0 },
        // Handle currentQuantity with systemQty fallback
        currentQuantity: {
          transform: (val, item) => val ?? item?.systemQty ?? 0,
        },
        // The stored signed quantity, exactly (an audit's mixed-sign correction keeps every − line)
        adjustmentQuantity: {
          transform: (val, item) => Number(val ?? item?.adjustmentQty ?? 0) || 0,
        },
        direction: {
          transform: (val, item) => directionOf(item?.adjustmentQty ?? item?.adjustmentQuantity),
        },
        // Handle newQuantity with newQty fallback
        newQuantity: {
          transform: (val, item) => val ?? item?.newQty ?? 0,
        },
        value: { type: "number", default: 0 },
        location: { type: "id" },
        batchNumber: { default: "" },
        // Handle notes with remarks fallback
        notes: {
          transform: (val, item) => val || item?.remarks || "",
        },
      },
    },
  }), []);

  // Use centralized form data loading hook for edit/view mode
  const { dataLoaded } = useFormDocQuery({
    entity: qk.inventory.adjustment,
    id,
    fetchFn: stockAdjustmentService.getById,
    onDoc: (raw) => setAdjustmentData(raw),
    setFormData,
    setLoading,
    onError: (msg) => showError("Stock Reconciliation not loaded", msg),
    fieldMap,
    enabled: !!id,
  });

  // Step bar: finished steps open read-only (?step=<n>; in the list's popup, in state). Only a draft is
  // editable and a draft has no finished step, so there is nothing to discard. A past step shows the whole
  // adjustment read-only with "Viewing: <step> · <date> by <user>" under the step bar.
  const adjustmentStatus = adjustmentData?.adjustmentStatus || "draft";
  const stepView = useStepView({
    currentStep: getStepForStatus(adjustmentStatus, "adjustment"),
    maxStep: 4,
    reachedStep: reachedStepOf("adjustment", adjustmentData),
    isCancelled: adjustmentStatus === "cancelled",
    isCreate: !id,
    loaded: !!adjustmentData,
    local: !!propId,
  });
  const isViewMode = isViewRoute || stepView.isViewingPast;

  // Load stock item when creating from stock page (separate from adjustment loading)
  useEffect(() => {
    if (!id && stockIdFromUrl) {
      loadStockItem(stockIdFromUrl);
    }
  }, [id, stockIdFromUrl]);

  const loadStockItem = async (stockId) => {
    setLoading(true);
    try {
      const response = await inventoryStockService.getById(stockId);
      if (response?.status && response.data) {
        const stock = response.data;
        const currentQty = stock.quantity || stock.currentQuantity || 0;
        setFormData((prev) => ({
          ...prev,
          items: [{
            stock: stock._id,
            itemCode: stock.itemCode || "",
            itemName: stock.itemName || "Item",
            itemType: stock.itemType || "other",
            specification: stock.specification || "",
            unit: stock.unit || "Pcs",
            rate: stock.rate || 0,
            currentQuantity: currentQty,
            adjustmentQuantity: 0,
            newQuantity: currentQty,
            value: 0,
            location: stock.location?._id || stock.location || "",
            batchNumber: stock.batchNumber || "",
            notes: "",
          }],
        }));
      }
    } catch (error) {
      showError("Stock item not loaded", "Failed to load stock item");
    } finally {
      setLoading(false);
    }
  };

  // The sign of a line (B5): increase / opening always +, decrease / write off always −, a correction (or an
  // audit's adjustment) per line. The quantity in the form is signed; "New qty" and the value follow it.
  const lineSigned = signRuleOf(formData.adjustmentType) === "line";

  const handleItemChange = (index, field, value) => {
    const updatedItems = [...formData.items];
    const item = updatedItems[index];
    if (field === "adjustmentQuantity") {
      // `value` is the text typed: a "line" type takes a typed − / +, else the line's Add / Remove
      updatedItems[index] = withQty(item, applyTyped(formData.adjustmentType, item.direction, value));
    } else if (field === "direction") {
      const amount = Math.abs(parseFloat(item.adjustmentQuantity) || 0);
      updatedItems[index] = withQty(item, value === "remove" ? -amount : amount, value);
    } else if (field === "rate") {
      updatedItems[index] = withQty({ ...item, rate: value }, item.adjustmentQuantity);
    } else {
      updatedItems[index] = { ...item, [field]: value };
    }
    setFormData((prev) => ({ ...prev, items: updatedItems }));
  };

  // A type that fixes the sign forces it on every line; a correction keeps each line's own
  const handleAdjustmentTypeChange = (newType) => {
    setFormData((prev) => ({ ...prev, adjustmentType: newType, items: retype(prev.items, newType) }));
  };

  // Add new item row (using useArrayField hook)
  const addItem = () => addItemToArray();
  // A found-stock line: no stock row yet; its item, bin and batch are chosen on the line
  const addFoundItem = () => setFormData((prev) => ({ ...prev, items: [...prev.items, { ...emptyItem, found: true }] }));
  const isFoundLine = (item) => !!item.found || (!item.stock && !!item.location);

  const handleFoundItemSelect = (index, ref) => {
    const row = anyItems.find((r) => String(r._id) === String(ref));
    const known = masterItems.find((r) => r.item === ref);
    const updatedItems = [...formData.items];
    const line = updatedItems[index];
    updatedItems[index] = withQty({
      ...line,
      found: true,
      stock: "",
      item: row?._id || "",
      itemCode: row?.code || "",
      itemName: row?.said || "",
      itemType: row?.itemType || "",
      unit: row?.stockUom || "Pcs",
      rate: line.rate || known?.rate || 0,
      currentQuantity: 0,
    }, line.adjustmentQuantity);
    setFormData((prev) => ({ ...prev, items: updatedItems }));
  };

  // Remove item row (using useArrayField hook)
  const removeItem = (index) => removeItemFromArray(index);

  const handleStockSelect = (index, stockId) => {
    const stockItem = stockItems.find((s) => s._id === stockId);
    if (stockItem) {
      const currentQty = stockItem.quantity || stockItem.currentQuantity || 0;
      const updatedItems = [...formData.items];
      updatedItems[index] = {
        ...updatedItems[index],
        stock: stockItem._id,
        itemCode: stockItem.itemCode || "",
        itemName: stockItem.itemName || "Item",
        itemType: stockItem.itemType || "other",
        specification: stockItem.specification || "",
        unit: stockItem.unit || "Pcs",
        rate: stockItem.rate || 0,
        currentQuantity: currentQty,
        adjustmentQuantity: 0,
        direction: updatedItems[index].direction || "add",
        newQuantity: currentQty,
        value: 0,
        location: stockItem.location?._id || stockItem.location || "",
        batchNumber: stockItem.batchNumber || "",
      };
      setFormData((prev) => ({ ...prev, items: updatedItems }));
    }
  };

  // Validate form - returns errors object for useFormSubmit
  const validateForm = () => {
    const newErrors = {};
    if (!formData.reasonCode) newErrors.reasonCode = "Reason is required";
    if (formData.items.length === 0) newErrors.items = "At least one item is required";

    // A line adjusts a stock row, or is found stock: its item and the bin it was found in
    const hasInvalidItems = formData.items.some((item) => (isFoundLine(item) ? !item.itemName || !item.location : !item.stock) || !(parseFloat(item.adjustmentQuantity) || 0));
    if (hasInvalidItems) newErrors.items = "Please select stock items (or a found item and its bin) and enter adjustment quantities";

    // No line may take its stock below zero (any type: a correction line can remove too)
    const negative = belowZero(formData.adjustmentType, formData.items);
    if (negative.length > 0) {
      newErrors.items = `Cannot take stock below zero: ${negative.map((i) => i.itemName).join(", ")}. Please check adjustment quantities.`;
    }

    setErrors(newErrors);
    return newErrors;
  };

  // Transform form data for API
  const transformData = (data) => {
    // Signed by the type (increase +, decrease / write off −) or, for a correction, by each line's own sign
    const transformedItems = payloadItems(data.adjustmentType, data.items);

    return {
      adjustmentType: data.adjustmentType,
      adjustmentDate: data.adjustmentDate ? new Date(data.adjustmentDate).toISOString() : new Date().toISOString(),
      reasonCode: data.reasonCode,
      reasonDescription: data.reasonDescription || null,
      inventoryAudit: data.inventoryAudit || null,
      remarks: data.remarks || null,
      items: transformedItems,
      // Status is not sent: "Submit for Approval" saves, then calls the submit endpoint
    };
  };

  // useFormSubmit hook for standardized form submission
  // Saves run as mutations that invalidate adjustments, stock and the stock ledger
  // (the form navigates to the document page, so nothing waits for a refetch)
  const save = useDocActions(qk.inventory.adjustment, null, "adjustment");

  const { submitDraft, submitForApproval } = useFormSubmit({
    createFn: (data) => save(stockAdjustmentService.create, data),
    updateFn: (docId, data) => save(stockAdjustmentService.update, docId, data),
    submitFn: (docId) => save(stockAdjustmentService.submit, docId), // save, then POST /:id/submit
    id,
    setSubmitting: setSaving,
    validate: () => validateForm(),
    transformData,
    onSuccess: (res, msg, mode) => {
      // Within the approval limit the server approves on submit; above it the adjustment waits for approval
      const submitted = res?.data?.adjustmentStatus === "approved"
        ? "Stock Reconciliation approved (within the approval limit). Submit it to change the stock."
        : "Stock Reconciliation submitted for approval";
      showSuccess(mode === "draft" ? "Saved" : "Submitted", mode === "draft" ? "Stock Reconciliation saved as draft" : submitted);
      // Stay on the document (UI standard §3.11): its page shows the next step
      const savedId = id || returnedDocId(res);
      navigate(savedId ? docUrlOf("adjustment", savedId) : "/admin/inventory/stock-adjustment");
    },
    // Saved but the submit call failed: continue on the saved record (edit URL) so a retry doesn't duplicate it
    onCreated: (newId) => {
      if (!propId) navigate(`/admin/inventory/stock-adjustment/edit/${newId}`, { replace: true });
    },
    onError: (msg) => showError("Stock Reconciliation not saved", msg),
  });

  // Only a draft can be edited (the server refuses the rest): any other adjustment opens read-only
  const isLocked =
    !!adjustmentData && (!isDraftDoc(adjustmentData, "adjustment") || adjustmentData.adjustmentStatus !== "draft");
  const readOnly = isViewMode || isLocked;

  // Cancel a posted adjustment (its stock change is reversed) / amend a cancelled one
  const act = useDocActions(qk.inventory.adjustment, id, "adjustment");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const canCancel = adjustmentData?.adjustmentStatus === "posted" && hasPermission("stockAdjustment_update");
  const canAmend = isCancelledDoc(adjustmentData, "adjustment") && hasPermission("stockAdjustment_create");
  const { amend, amending } = useAmend({
    docType: "adjustment",
    amendFn: stockAdjustmentService.amend,
    invalidate: "adjustment",
    onBeforeNavigate: onClose,
  });

  // ReasonDialog shows a failure
  const handleCancel = async (reason) => {
    setCancelling(true);
    try {
      await act(stockAdjustmentService.cancel, id, { reason });
      showSuccess("Cancelled", `${adjustmentData?.adjustmentNumber || "Stock Reconciliation"} cancelled - its stock change was reversed`);
      setCancelOpen(false);
    } finally {
      setCancelling(false);
    }
  };

  // Handler for legacy button pattern
  const handleSubmit = (asDraft = true) => {
    if (asDraft) {
      submitDraft(formData);
    } else {
      submitForApproval(formData);
    }
  };

  // Spinner only while the adjustment / source stock item loads; the stock list loads inside its select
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
        <StepBar stepView={stepView} docType="adjustment" currentStatus={adjustmentStatus} doc={adjustmentData} />

        {/* Document Info Card */}
        {adjustmentData && (
          <DocumentInfoCard
            document={adjustmentData}
            docType="adjustment"
            lifecycleType="adjustment"
            status={adjustmentData.adjustmentStatus || "draft"}
            statusLabel={labelOf("statuses.adjustment", adjustmentData.adjustmentStatus || "draft")}
            onBeforeNavigate={onClose}
            fields={[
              { label: "ID", value: adjustmentData.adjustmentNumber },
              { label: "Type", value: labelOf("adjustmentTypes", adjustmentData.adjustmentType) },
              {
                label: "Reason",
                value: labelOf("adjustmentReasons", adjustmentData.reasonCode),
              },
              { label: "Posting Date", value: formatDateForDisplay(adjustmentData.adjustmentDate) },
              { label: "Items", value: `${adjustmentData.items?.length || 0} items` },
              { label: "Created By", value: adjustmentData.createdBy?.name },
            ]}
          />
        )}

        {/* Main Form Section */}
        <SectionLayout title="Stock Reconciliation Details">
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            <FormControl isRequired>
              <CustomFormLabel>Purpose</CustomFormLabel>
              <CustomSelect
                value={formData.adjustmentType}
                onChange={(e) => handleAdjustmentTypeChange(e.target.value)}
                isReadOnly={readOnly}
              >
                {/* ERPNext's purposes: Stock Reconciliation and Opening Stock; a stock count's is made by its count (one loaded here keeps it).
                    Stock added or taken out by hand is a Stock Entry (Material Receipt / Material Issue) */}
                {enumOptions("adjustmentTypes").filter((o) => o.value !== "audit" || o.value === formData.adjustmentType).map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </CustomSelect>
            </FormControl>

            <DateInputField
              label="Posting Date"
              value={formData.adjustmentDate}
              onChange={(val) => setFormData((prev) => ({ ...prev, adjustmentDate: val }))}
              isRequired
              isDisabled={readOnly}
              maxW="160px"
            />

            <FormControl isRequired isInvalid={errors.reasonCode}>
              <CustomFormLabel>Reason Code</CustomFormLabel>
              <CustomSelect
                placeholder="Select reason"
                value={formData.reasonCode}
                onChange={(e) => {
                  setFormData((prev) => ({ ...prev, reasonCode: e.target.value }));
                  if (errors.reasonCode) setErrors((prev) => ({ ...prev, reasonCode: null }));
                }}
                isReadOnly={readOnly}
              >
                {enumOptions("adjustmentReasons").map((reason) => (
                  <option key={reason.value} value={reason.value}>
                    {reason.label}
                  </option>
                ))}
              </CustomSelect>
              {errors.reasonCode && (
                <FormErrorMessage fontSize="xs">{errors.reasonCode}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Reason Description</CustomFormLabel>
              <CustomInput
                placeholder="Detailed reason description..."
                value={formData.reasonDescription}
                onChange={(e) => setFormData((prev) => ({ ...prev, reasonDescription: e.target.value }))}
                isReadOnly={readOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Remarks</CustomFormLabel>
              <CustomInput
                placeholder="Enter any additional remarks..."
                value={formData.remarks}
                onChange={(e) => setFormData((prev) => ({ ...prev, remarks: e.target.value }))}
                isReadOnly={readOnly}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
          </SimpleGrid>
        </SectionLayout>

        {/* Items Table Section */}
        <Box mt={4} w="100%">
          <SectionLayout>
            <Box w="100%">
              <HStack justifyContent="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                <Text fontWeight="medium" fontSize="sm">Adjustment Items</Text>
              {!readOnly && (
                <HStack spacing={2}>
                  {/* Stock found where the books have none (an empty lot, a new batch): only an adjustment that adds */}
                  {signRuleOf(formData.adjustmentType) !== "minus" && (
                    <CustomButton
                      designType={3}
                      onClick={addFoundItem}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      data-testid="add-found-stock"
                    >
                      <FiPlus style={{ marginRight: "4px" }} /> Found Stock
                    </CustomButton>
                  )}
                  <CustomButton
                    onClick={addItem}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  >
                    <FiPlus style={{ marginRight: "4px" }} /> Add Item
                  </CustomButton>
                </HStack>
              )}
            </HStack>

            <Box overflowX="auto">
            <Table size="sm" variant="simple">
              <Thead>
                <Tr>
                  <Th fontSize="xs" py={1}>Stock Item</Th>
                  <Th fontSize="xs" py={1}>Unit</Th>
                  <Th fontSize="xs" py={1} isNumeric>Current Qty</Th>
                  <Th fontSize="xs" py={1} isNumeric>
                    {qtyColumnLabel(formData.adjustmentType)}
                  </Th>
                  <Th fontSize="xs" py={1} isNumeric>New Qty</Th>
                  {/* The draft's figures are estimates: posting writes the ledger's rate and value onto the lines */}
                  <Th fontSize="xs" py={1} isNumeric>{readOnly ? "Rate" : "Estimated rate (until posted)"}</Th>
                  <Th fontSize="xs" py={1} isNumeric>{readOnly ? "Value" : "Estimated value"}</Th>
                  <Th fontSize="xs" py={1}>Notes</Th>
                  {!readOnly && <Th fontSize="xs" py={1}>Action</Th>}
                </Tr>
              </Thead>
              <Tbody>
                {formData.items.length === 0 ? (
                  <Tr>
                    <Td colSpan={readOnly ? 8 : 9} textAlign="center" py={8}>
                      <Text color="gray.500" fontSize="sm">No items added. Click "Add Item" to start.</Text>
                    </Td>
                  </Tr>
                ) : (
                  formData.items.map((item, index) => (
                    <Tr key={index}>
                      <Td py={1}>
                        {readOnly ? (
                          <>
                            <Text fontWeight="medium" fontSize="xs">{item.itemName}</Text>
                            <Text fontSize="xs" color="gray.500">
                              {item.itemCode ? `${item.itemCode} | ` : ""}{item.itemType}{item.specification ? ` - ${item.specification}` : ""}
                            </Text>
                          </>
                        ) : isFoundLine(item) ? (
                          // Found stock: the item from the master, the bin it was found in, its batch (none: no batch)
                          <VStack spacing={1} align="stretch" minW="220px" data-testid="found-stock-line">
                            <CustomSelect
                              aria-label="Found item"
                              value={item.item || ""}
                              onChange={(e) => handleFoundItemSelect(index, e.target.value)}
                              placeholder={item.itemName && !item.item ? item.itemName : "Select item"}
                              isSearchable
                              onSearch={searchItems}
                            >
                              {(item.item && !anyItems.some((r) => String(r._id) === String(item.item)) ? [{ _id: item.item, said: item.itemName, code: item.itemCode, stockUom: item.unit }, ...anyItems] : anyItems).map((r) => (
                                <option key={r._id} value={r._id}>
                                  {[r.said, r.code].filter(Boolean).join(" · ")} ({r.stockUom || ""})
                                </option>
                              ))}
                            </CustomSelect>
                            <CustomSelect
                              aria-label="Found in bin"
                              value={item.location || ""}
                              onChange={(e) => handleItemChange(index, "location", e.target.value)}
                              placeholder="Bin it was found in"
                              isSearchable
                              isLoading={locationsLoading}
                            >
                              {locations.map((l) => <option key={l._id} value={l._id}>{l.fullName || l.locationCode}</option>)}
                            </CustomSelect>
                            <CustomInput
                              aria-label="Batch"
                              value={item.batchNumber || ""}
                              onChange={(e) => handleItemChange(index, "batchNumber", e.target.value)}
                              placeholder="Batch (none: leave empty)"
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                          </VStack>
                        ) : (
                          <CustomSelect
                            value={item.stock}
                            onChange={(e) => handleStockSelect(index, e.target.value)}
                            placeholder="Select stock"
                            isSearchable
                            isLoading={dropdownsLoading}
                          >
                            {stockItems.map((s) => (
                              <option key={s._id} value={s._id}>
                                {/* Item · bin · batch: two lots of one item told apart */}
                                {[s.itemName || "Item", s.locationName || s.location?.fullName, s.batchNumber ? `batch ${s.batchNumber}` : null].filter(Boolean).join(" · ")} ({s.quantity || 0} {s.unit || ""})
                              </option>
                            ))}
                          </CustomSelect>
                        )}
                      </Td>
                      <Td py={1} fontSize="xs">{item.unit}</Td>
                      <Td py={1} isNumeric fontSize="xs">{item.currentQuantity}</Td>
                      <Td py={1} isNumeric>
                        {readOnly ? (
                          <Text
                            color={item.adjustmentQuantity >= 0 ? "green.600" : "red.600"}
                            fontWeight="medium"
                            fontSize="xs"
                          >
                            {item.adjustmentQuantity >= 0 ? "+" : ""}{item.adjustmentQuantity}
                          </Text>
                        ) : (
                          <HStack spacing={1} justify="flex-end">
                            {lineSigned && (
                              <CustomSelect
                                aria-label="Add or remove"
                                value={item.direction || directionOf(item.adjustmentQuantity)}
                                onChange={(e) => handleItemChange(index, "direction", e.target.value)}
                                style={{ height: "1.5rem", fontSize: "0.75rem", width: "84px" }}
                              >
                                <option value="add">Add +</option>
                                <option value="remove">Remove −</option>
                              </CustomSelect>
                            )}
                            <CustomInput
                              type="number"
                              min={0}
                              value={Math.abs(item.adjustmentQuantity) || ""}
                              onChange={(e) => handleItemChange(index, "adjustmentQuantity", e.target.value)}
                              placeholder={lineSigned ? "Qty" : signRuleOf(formData.adjustmentType) === "minus" ? "Qty to remove" : "Qty to add"}
                              style={{ height: "1.5rem", fontSize: "0.75rem", width: "90px" }}
                            />
                          </HStack>
                        )}
                      </Td>
                      <Td py={1} isNumeric fontWeight="medium" color={item.newQuantity < item.currentQuantity ? "red.600" : "green.600"} fontSize="xs">
                        {item.newQuantity}
                      </Td>
                      <Td py={1} isNumeric>
                        {readOnly || !rateEditable(item) ? (
                          // An existing stock row adjusts at its own rate (the server ignores a typed one)
                          <Text fontSize="xs" title={readOnly ? undefined : "The stock row's rate: an adjustment does not change it"}>
                            ₹{(item.rate || 0).toLocaleString()}
                          </Text>
                        ) : (
                          <CustomInput
                            type="number"
                            min={0}
                            value={item.rate || ""}
                            onChange={(e) => handleItemChange(index, "rate", parseFloat(e.target.value) || 0)}
                            placeholder="Rate"
                            style={{ height: "1.5rem", fontSize: "0.75rem", width: "80px" }}
                          />
                        )}
                      </Td>
                      <Td py={1} isNumeric fontSize="xs" fontWeight="medium">₹{(item.value || 0).toLocaleString()}</Td>
                      <Td py={1}>
                        {readOnly ? (
                          <Text fontSize="xs">{item.notes || "-"}</Text>
                        ) : (
                          <CustomInput
                            value={item.notes}
                            onChange={(e) => handleItemChange(index, "notes", e.target.value)}
                            placeholder="Notes"
                            style={{ height: "1.5rem", fontSize: "0.75rem", width: "100px" }}
                          />
                        )}
                      </Td>
                      {!readOnly && (
                        <Td py={1}>
                          <IconButton
                            size="xs"
                            icon={<FiTrash2 />}
                            colorScheme="red"
                            variant="ghost"
                            onClick={() => removeItem(index)}
                            aria-label="Remove item"
                          />
                        </Td>
                      )}
                    </Tr>
                  ))
                )}
              </Tbody>
            </Table>
            </Box>
          </Box>
        </SectionLayout>
        </Box>

        {/* View Mode - Additional Info */}
        {readOnly && adjustmentData && (
          <SectionLayout title="Additional Information">
            <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
              <Box>
                <Text fontSize="xs" color="gray.500">Created By</Text>
                <Text fontSize="sm" fontWeight="medium">{adjustmentData.createdBy?.name || "-"}</Text>
              </Box>
              <Box>
                <Text fontSize="xs" color="gray.500">Created At</Text>
                <Text fontSize="sm" fontWeight="medium">
                  {adjustmentData.createdAt
                    ? new Date(adjustmentData.createdAt).toLocaleString()
                    : "-"}
                </Text>
              </Box>
              {adjustmentData.approvedBy && (
                <Box>
                  <Text fontSize="xs" color="gray.500">Approved By</Text>
                  <Text fontSize="sm" fontWeight="medium">{adjustmentData.approvedBy?.name || "-"}</Text>
                </Box>
              )}
              {adjustmentData.approvalDate && (
                <Box>
                  <Text fontSize="xs" color="gray.500">Approval Date</Text>
                  <Text fontSize="sm" fontWeight="medium">
                    {new Date(adjustmentData.approvalDate).toLocaleString()}
                  </Text>
                </Box>
              )}
            </SimpleGrid>
          </SectionLayout>
        )}

        {/* Action Buttons */}
        <ButtonsLayout>
          {readOnly ? (
            <>
              {canCancel && (
                <CustomButton
                  leftIcon={<FiXCircle />}
                  onClick={() => setCancelOpen(true)}
                  isDisabled={cancelling}
                  colorScheme="red"
                  variant="outline"
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Cancel Adjustment
                </CustomButton>
              )}
              {canAmend && (
                <CustomButton
                  leftIcon={<FiCopy />}
                  onClick={() => amend(id)}
                  isLoading={amending}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Amend
                </CustomButton>
              )}
              <CustomButton
                designType={3}
                onClick={() => onClose ? onClose() : navigate("/admin/inventory/stock-adjustment")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Close
              </CustomButton>
            </>
          ) : (
            <>
              <CustomButton
                onClick={() => handleSubmit(true)}
                isLoading={saving}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Save Draft
              </CustomButton>
              <CustomButton
                designType={2}
                onClick={() => handleSubmit(false)}
                isLoading={saving}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Submit for Approval
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate("/admin/inventory/stock-adjustment")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          )}
        </ButtonsLayout>

        <ReasonDialog
          isOpen={cancelOpen}
          title={`Cancel ${adjustmentData?.adjustmentNumber || "adjustment"}?`}
          prompt="The stock change this adjustment made is reversed (the opposite quantity is booked on every item) and the adjustment becomes read-only. Amend it afterwards to make a corrected one."
          placeholder="Why is this adjustment cancelled?"
          confirmLabel="Cancel Adjustment"
          closeLabel="Keep Adjustment"
          minLength={5}
          onConfirm={handleCancel}
          onClose={() => setCancelOpen(false)}
          isLoading={cancelling}
        />
      </FormLayout>
    </>
  );
}
