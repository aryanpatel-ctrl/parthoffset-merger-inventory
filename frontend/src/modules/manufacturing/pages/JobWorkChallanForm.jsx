import { getToday } from "../../../utils/dateUtils";
import { useState, useEffect, useMemo } from "react";
import { Helmet } from "react-helmet";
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
  Spinner,
  Alert,
  AlertIcon,
  Textarea,
  Box,
  HStack,
  Badge,
  Tooltip,
  useDisclosure,
} from "@chakra-ui/react";
import CustomVendorModel from "../../../shared/components/modals/CustomVendorModel";
import { useFormState } from "../../../hooks/useFormState";
import { useArrayField } from "../../../hooks/useArrayField";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { useFormData } from "../../../hooks/useFormData";
import { FiArrowLeft, FiSave, FiSend, FiPlus, FiTrash2, FiPrinter } from "react-icons/fi";
import { useUser } from "../../../Admin/context/UserContext";
import { jobWorkChallanService } from "../../../api/services/manufacturingModule.service";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../shared/components/forms";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { PrintButton } from "../../../shared/components/PrintButton";
import DateInputField from "../../../components/forms/DateInputField";
import { QUALITY_STATUS_OPTIONS, UNIT_OPTIONS, PROCESS_TYPES } from "../../../config/inventoryConstants";

// Empty item template for job work challan
const emptyItem = {
  itemType: "other",
  itemName: "",
  itemCode: "",
  specification: "",
  unit: "Pcs",
  batchNumber: "",
  availableQty: 0, // From Material Issue reservation
  sentQty: 0,
  receivedQty: 0,
  goodQty: 0,
  rejectedQty: 0,
  shortageQty: 0,
  rate: 0,
  amount: 0,
  fromLocation: "",
  toLocation: "",
  remarks: "",
  // Reservation tracking (only for job card linked challans)
  materialIssueRef: "",
  materialIssueItemIndex: null,
  inventoryStockRef: "",
};

export default function JobWorkChallanForm({ id: propId, isReadOnly, onClose }) {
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
    showSuccess,
    showError,
    showWarning,
  } = useFormState({ propId, isReadOnly });
  const { permission } = useUser();

  // Custom mode detection for Job Work Challan
  const isOutward = location.pathname.includes("/job-work-outward");
  const isViewMode = isReadOnly || location.pathname.includes("/view/");
  const isEditMode = !isReadOnly && !!id && !isViewMode;
  const outwardIdFromUrl = searchParams.get("outwardId");

  // Fetch dropdowns using centralized hook with caching
  const { data: dropdowns, loading: dropdownsLoading, refetch: refetchDropdowns } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    locations: { endpoint: "/inventory/locations/dropdown", params: {} },
  });

  const { vendors = [], locations = [] } = dropdowns;

  // Add New Vendor modal
  const vendorModal = useDisclosure();

  // Handler for new vendor created successfully
  const handleNewVendorSuccess = () => {
    refetchDropdowns();
    showSuccess("Success", "Vendor created successfully");
  };

  // Fetch Job Cards with available items (filtered - only show job cards that have confirmed material issues)
  const [jobCardsWithItems, setJobCardsWithItems] = useState([]);
  const [loadingJobCards, setLoadingJobCards] = useState(false);

  useEffect(() => {
    if (isOutward && !id) {
      // Only fetch for new outward challans
      fetchJobCardsWithItems();
    }
  }, [isOutward, id]);

  const fetchJobCardsWithItems = async () => {
    setLoadingJobCards(true);
    try {
      const response = await jobWorkChallanService.getJobCardsWithItems();
      const data = response?.data?.data || response?.data || [];
      setJobCardsWithItems(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error("Failed to fetch job cards with items:", error);
      setJobCardsWithItems([]);
    } finally {
      setLoadingJobCards(false);
    }
  };
  const [outwardChallan, setOutwardChallan] = useState(null);

  // Job Work Reservation System - State for available items from Material Issue
  const [availableItems, setAvailableItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(false);

  const [formData, setFormData] = useState({
    challanNumber: "",
    challanStatus: "draft",
    challanType: isOutward ? "outward" : "inward",
    outwardChallanRef: outwardIdFromUrl || "",
    jobCard: "",
    jobCardNumber: "", // For display in edit/view mode
    vendor: "",
    process: "",
    processType: "",
    processDescription: "",
    challanDate: getToday(),
    expectedReturnDate: "",
    wastagePercent: 0, // Expected wastage percentage for outward
    jobWorkCharges: 0, // Charges for job work processing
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

  const [errors, setErrors] = useState({});

  // Define field mappings for challan data transformation
  const fieldMap = useMemo(() => ({
    challanNumber: { default: "" },
    challanStatus: { default: "draft" },
    challanType: { default: isOutward ? "outward" : "inward" },
    outwardChallanRef: { type: "id" },
    jobCard: { type: "id" },
    vendor: { type: "id" },
    process: { default: "" },
    processType: { default: "" },
    processDescription: { default: "" },
    challanDate: { type: "date" },
    expectedReturnDate: { type: "date" },
    wastagePercent: { type: "number", default: 0 },
    jobWorkCharges: { type: "number", default: 0 },
    remarks: { default: "" },
    items: {
      type: "array",
      default: [],
      itemMap: {
        itemType: { default: "other" },
        itemName: { default: "Item" },
        itemCode: { default: "" },
        specification: { default: "" },
        unit: { default: "Pcs" },
        batchNumber: { default: "" },
        availableQty: { type: "number", default: 0 }, // From Material Issue reservation
        sentQty: { type: "number", default: 0 },
        receivedQty: { type: "number", default: 0 },
        goodQty: { type: "number", default: 0 },
        rejectedQty: { type: "number", default: 0 },
        shortageQty: { type: "number", default: 0 },
        rate: { type: "number", default: 0 },
        amount: { type: "number", default: 0 },
        fromLocation: { type: "id" },
        toLocation: { type: "id" },
        remarks: { default: "" },
        // Job Work Reservation tracking fields
        materialIssueRef: { type: "id" },
        materialIssueItemIndex: { type: "number" },
        inventoryStockRef: { type: "id" },
      },
    },
  }), [isOutward]);

  // Use centralized form data loading hook
  const { dataLoaded } = useFormData({
    id,
    fetchFn: async (docId) => {
      const response = await jobWorkChallanService.getById(docId);
      const raw = response?.data?.data || response?.data;
      if (raw?.outwardChallanRef) {
        setOutwardChallan(raw.outwardChallanRef);
      }
      // Extract job card number for display in edit/view mode
      if (raw?.jobCard) {
        const jc = raw.jobCard;
        // Handle nested structure: jobCard.jobCardNo.jobCardNo or jobCard.jobCardNo (string)
        let jobCardNumber = "";
        if (typeof jc === "object") {
          if (typeof jc.jobCardNo === "object" && jc.jobCardNo?.jobCardNo) {
            jobCardNumber = jc.jobCardNo.jobCardNo;
          } else if (typeof jc.jobCardNo === "string") {
            jobCardNumber = jc.jobCardNo;
          } else {
            jobCardNumber = jc._id || "";
          }
        }
        // Store job card number in form data for display
        setTimeout(() => {
          setFormData((prev) => ({ ...prev, jobCardNumber }));
        }, 0);
      }
      return response;
    },
    setFormData,
    setLoading,
    onError: (msg) => setErrors({ general: msg }),
    fieldMap,
    enabled: !!id,
  });

  // Load outward details when creating inward challan (separate from challan loading)
  useEffect(() => {
    if (!id && outwardIdFromUrl && !isOutward) {
      loadOutwardDetails(outwardIdFromUrl);
    }
  }, [id, outwardIdFromUrl, isOutward]);

  const loadOutwardDetails = async (outwardId) => {
    setLoading(true);
    try {
      const response = await jobWorkChallanService.getById(outwardId);
      if (response?.status && response.data) {
        const outward = response.data;
        setOutwardChallan(outward);
        setFormData((prev) => ({
          ...prev,
          outwardChallanRef: outward._id,
          jobCard: outward.jobCard?._id || "",
          vendor: outward.vendor?._id || "",
          process: outward.process || "",
          processType: outward.processType || "",
          processDescription: outward.processDescription || "",
          wastagePercent: outward.wastagePercent || 0,
          items: outward.items?.map((item) => ({
            itemType: item.itemType || "other",
            itemName: item.itemName || "Item",
            specification: item.specification || "",
            unit: item.unit || "Pcs",
            batchNumber: item.batchNumber || "",
            sentQty: item.sentQty || 0,
            receivedQty: item.sentQty || 0, // Default received to sent qty
            goodQty: item.sentQty || 0, // Default good to sent qty
            rejectedQty: Math.round((item.sentQty || 0) * (outward.wastagePercent || 0) / 100),
            shortageQty: 0,
            rate: item.rate || 0,
            amount: (item.sentQty || 0) * (item.rate || 0),
            fromLocation: item.fromLocation || "",
            toLocation: item.toLocation || "",
            remarks: "",
          })) || [],
        }));
      }
    } catch (error) {
      setErrors({ general: "Failed to load outward challan" });
    } finally {
      setLoading(false);
    }
  };

  // Job Work Reservation System - Handler for job card selection
  const handleJobCardChange = async (jobCardId) => {
    setFormData((prev) => ({ ...prev, jobCard: jobCardId, items: [] }));

    if (!jobCardId) {
      setAvailableItems([]);
      return;
    }

    setLoadingItems(true);
    try {
      const response = await jobWorkChallanService.getAvailableItems(jobCardId);
      const materialIssues = response?.data?.data || response?.data || [];
      setAvailableItems(materialIssues);

      // Auto-populate items from material issues
      if (materialIssues.length > 0) {
        const autoItems = [];
        materialIssues.forEach((mi) => {
          if (mi.items && mi.items.length > 0) {
            mi.items.forEach((item) => {
              if (item.availableQty > 0) {
                autoItems.push({
                  itemType: item.itemType || "other",
                  itemName: item.itemName || "Item",
                  itemCode: item.itemCode || "",
                  specification: item.specification || "",
                  unit: item.unit || "Pcs",
                  batchNumber: "",
                  availableQty: item.availableQty, // From Material Issue
                  sentQty: 0, // User enters this
                  rate: 0,
                  amount: 0,
                  // Reservation tracking fields
                  materialIssueRef: mi.materialIssueId,
                  materialIssueItemIndex: item.itemIndex,
                  inventoryStockRef: item.inventoryStockRef,
                });
              }
            });
          }
        });

        if (autoItems.length > 0) {
          setFormData((prev) => ({ ...prev, items: autoItems }));
        }
      }
    } catch (error) {
      showError("Error", "Failed to load available items from Material Issue");
      setAvailableItems([]);
    } finally {
      setLoadingItems(false);
    }
  };

  // Validate sent qty against available qty
  const validateSentQty = (index, value) => {
    const item = formData.items[index];
    if (item.availableQty !== undefined && value > item.availableQty) {
      showWarning(
        "Warning",
        `Cannot send more than available (${item.availableQty} ${item.unit})`
      );
      return item.availableQty;
    }
    return value;
  };

  const handleItemChange = (index, field, value) => {
    const updatedItems = [...formData.items];

    // Validate sentQty against availableQty for outward challans
    if (field === "sentQty" && isOutward) {
      const validatedValue = validateSentQty(index, value);
      updatedItems[index][field] = validatedValue;
    } else {
      updatedItems[index][field] = value;
    }

    // Recalculate amount when quantity or rate changes
    if (field === "sentQty" || field === "goodQty" || field === "rate") {
      const qty = isOutward
        ? parseFloat(updatedItems[index].sentQty) || 0
        : parseFloat(updatedItems[index].goodQty) || 0;
      const rate = parseFloat(updatedItems[index].rate) || 0;
      updatedItems[index].amount = qty * rate;
    }

    // Calculate shortage for inward
    if (!isOutward && (field === "receivedQty" || field === "sentQty")) {
      const sent = parseFloat(updatedItems[index].sentQty) || 0;
      const received = parseFloat(updatedItems[index].receivedQty) || 0;
      updatedItems[index].shortageQty = Math.max(0, sent - received);
    }

    setFormData((prev) => ({ ...prev, items: updatedItems }));
  };

  // Add new item row (using useArrayField hook)
  const addItem = () => addItemToArray();

  // Remove item row (using useArrayField hook)
  const removeItem = (index) => removeItemFromArray(index);

  // Validate form - returns errors object for useFormSubmit
  const validate = () => {
    const newErrors = {};
    if (!formData.vendor) newErrors.vendor = "Please select a vendor";
    if (!formData.process) newErrors.process = "Please enter the process name";
    if (!formData.challanDate) newErrors.challanDate = "Please select challan date";
    if (formData.items.length === 0) newErrors.items = "Please add at least one item";
    setErrors(newErrors);
    return newErrors; // Return errors object for useFormSubmit
  };

  // Transform form data for API
  const transformData = (data, mode) => {
    // Clean up empty strings for ObjectId fields to avoid MongoDB cast errors
    const cleanedItems = data.items.map((item) => {
      const cleanItem = { ...item };
      if (!cleanItem.fromLocation) delete cleanItem.fromLocation;
      if (!cleanItem.toLocation) delete cleanItem.toLocation;
      if (!cleanItem.inventoryStock) delete cleanItem.inventoryStock;
      // Clean reservation tracking fields
      if (!cleanItem.materialIssueRef) delete cleanItem.materialIssueRef;
      if (cleanItem.materialIssueItemIndex === null || cleanItem.materialIssueItemIndex === undefined) {
        delete cleanItem.materialIssueItemIndex;
      }
      if (!cleanItem.inventoryStockRef) delete cleanItem.inventoryStockRef;
      return cleanItem;
    });

    const payload = {
      ...data,
      items: cleanedItems,
      challanStatus: mode === "draft" ? "draft" : "pending",
    };

    // Remove empty top-level ObjectId fields
    if (!payload.jobCard) delete payload.jobCard;
    if (!payload.outwardChallanRef) delete payload.outwardChallanRef;

    return payload;
  };

  // Create function wrapper (different for outward vs inward)
  const createFn = isOutward
    ? jobWorkChallanService.createOutward
    : jobWorkChallanService.createInward;

  // useFormSubmit hook for standardized form submission (only for draft saves)
  const { submitDraft } = useFormSubmit({
    createFn,
    updateFn: jobWorkChallanService.update,
    id,
    setSubmitting: setSaving,
    setErrors,
    validate: () => validate(),
    transformData,
    onSuccess: (res, msg, mode) => {
      showSuccess("Success", "Challan saved as draft");
      navigate(isOutward ? "/admin/manufacturing/job-work-outward" : "/admin/manufacturing/job-work-inward");
    },
    onError: (msg) => setErrors({ general: msg }),
  });

  // Handler for "Send to Vendor" / "Record Receipt" - two-step process
  const handleSendOrReceive = async () => {
    // Step 1: Validate
    const validationErrors = validate();
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    setSaving(true);
    try {
      let challanId = id;

      // Step 2: Save as draft first (create or update)
      const dataToSave = transformData(formData, "draft");
      if (!challanId) {
        // Create new challan
        const createResponse = await createFn(dataToSave);
        challanId = createResponse?.data?.data?._id || createResponse?.data?._id;
        if (!challanId) {
          throw new Error("Failed to create challan - no ID returned");
        }
      } else {
        // Update existing challan
        await jobWorkChallanService.update(challanId, dataToSave);
      }

      // Step 3: Call the appropriate workflow action
      if (isOutward) {
        // For outward: call send() which deducts stock and updates status to "sent"
        await jobWorkChallanService.send(challanId);
        showSuccess("Success", "Challan sent to vendor successfully");
      } else {
        // For inward: call receive() which adds stock back and updates status to "received"
        await jobWorkChallanService.receive(challanId);
        showSuccess("Success", "Receipt recorded successfully");
      }

      navigate(isOutward ? "/admin/manufacturing/job-work-outward" : "/admin/manufacturing/job-work-inward");
    } catch (error) {
      console.error("Error in send/receive:", error);
      const errorMsg = error?.response?.data?.message || error?.message || "Operation failed";
      showError("Error", errorMsg);
      setErrors({ general: errorMsg });
    } finally {
      setSaving(false);
    }
  };

  // Handler for legacy button pattern
  const handleSubmit = (asDraft = true) => {
    if (asDraft) {
      submitDraft(formData);
    } else {
      handleSendOrReceive();
    }
  };

  const handlePrint = () => {
    window.open(`/admin/manufacturing/${isOutward ? "job-work-outward" : "job-work-inward"}/print/${id}`, "_blank");
  };

  if (loading || dropdownsLoading || loadingJobCards) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minH="400px">
        <Spinner size="xl" />
      </Box>
    );
  }

  // Build challan data for print template (combine formData with dropdown info)
  const selectedVendor = vendors.find((v) => v._id === formData.vendor);
  const selectedJobCard = jobCardsWithItems.find((jc) => jc._id === formData.jobCard);
  const challanData = {
    ...formData,
    challanNumber: outwardChallan?.challanNumber || formData.challanNumber || id,
    vendor: selectedVendor ? {
      name: selectedVendor.vendorName,
      gstNumber: selectedVendor.gstNo,
      address: selectedVendor.address,
    } : outwardChallan?.vendor || null,
    jobCard: selectedJobCard ? {
      jobCardNumber: selectedJobCard.jobCardNumber,
    } : outwardChallan?.jobCard || null,
  };

  return (
    <>
      <Helmet>
        <title>
          {isViewMode ? "View" : isEditMode ? "Edit" : "Create"} {isOutward ? "Outward" : "Inward"} Challan | Parthoffset
        </title>
      </Helmet>

      <FormLayout>
        {/* Header with Back Button */}
        <HStack justify="space-between" w="100%" mb={2}>
          <HStack>
            <IconButton
              icon={<FiArrowLeft />}
              variant="ghost"
              size="sm"
              onClick={() => navigate(isOutward ? "/admin/manufacturing/job-work-outward" : "/admin/manufacturing/job-work-inward")}
            />
            <Text fontWeight="medium" fontSize="sm">
              {isViewMode ? "View" : isEditMode ? "Edit" : "Create"} Job Work {isOutward ? "Outward" : "Inward"} Challan
            </Text>
          </HStack>
        </HStack>

        {/* Outward Reference for Inward */}
        {!isOutward && outwardChallan && (
          <Alert status="info" borderRadius="md" mb={2} py={2}>
            <AlertIcon />
            <Text fontSize="xs">
              Outward Ref: <strong>{outwardChallan.challanNumber}</strong> |
              Vendor: <strong>{outwardChallan.vendor?.vendorName}</strong> |
              Process: <strong>{outwardChallan.processType}</strong>
            </Text>
          </Alert>
        )}

        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            {isOutward && (
              <FormControl>
                <CustomFormLabel>Job Card</CustomFormLabel>
                {(isViewMode || isEditMode) ? (
                  // In edit/view mode, show the job card as read-only text or disabled input
                  <CustomInput
                    value={formData.jobCardNumber || formData.jobCard || "-"}
                    isReadOnly
                    style={{ height: "1.5rem", fontSize: "0.75rem", backgroundColor: "#f7fafc" }}
                  />
                ) : (
                  // In create mode, show the dropdown
                  <>
                    <CustomSelect isLoading={dropdownsLoading}
                      placeholder={jobCardsWithItems.length === 0 ? "No Job Cards with items available" : "Select Job Card"}
                      value={formData.jobCard}
                      onChange={(e) => handleJobCardChange(e.target.value)}
                      isDisabled={jobCardsWithItems.length === 0}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    >
                      {jobCardsWithItems.map((jc) => (
                        <option key={jc._id} value={jc._id}>
                          {jc.jobCardNumber} ({jc.availableItemsCount} items)
                        </option>
                      ))}
                    </CustomSelect>
                    {jobCardsWithItems.length === 0 && !loadingJobCards && (
                      <Text fontSize="xs" color="orange.500" mt={1}>
                        No Job Cards with confirmed Material Issues. Please confirm a Material Issue first.
                      </Text>
                    )}
                  </>
                )}
              </FormControl>
            )}

            <FormControl isRequired isInvalid={errors.vendor}>
              <CustomFormLabel>Vendor</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Vendor"
                value={formData.vendor}
                onChange={(e) => {
                  if (e.target.value === "__add_new__") {
                    e.target.value = formData.vendor || "";
                    vendorModal.onOpen();
                  } else {
                    setFormData((prev) => ({ ...prev, vendor: e.target.value }));
                    if (errors.vendor) setErrors((prev) => ({ ...prev, vendor: null }));
                  }
                }}
                isDisabled={isViewMode || (!isOutward && outwardChallan)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {!isViewMode && isOutward && (
                  <option value="__add_new__" style={{ color: "#3182ce", fontWeight: 500 }}>
                    ➕ Add New Vendor
                  </option>
                )}
                {vendors.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.vendorName}
                  </option>
                ))}
              </CustomSelect>
              {errors.vendor && (
                <FormErrorMessage fontSize="xs">{errors.vendor}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.process}>
              <CustomFormLabel>Process Name</CustomFormLabel>
              <CustomInput
                placeholder="Enter process name"
                value={formData.process}
                onChange={(e) => {
                  setFormData((prev) => ({ ...prev, process: e.target.value }));
                  if (errors.process) setErrors((prev) => ({ ...prev, process: null }));
                }}
                isReadOnly={isViewMode || (!isOutward && outwardChallan)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
              {errors.process && (
                <FormErrorMessage fontSize="xs">{errors.process}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl>
              <CustomFormLabel>Process Type</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Process Type"
                value={formData.processType}
                onChange={(e) => setFormData((prev) => ({ ...prev, processType: e.target.value }))}
                isDisabled={isViewMode || (!isOutward && outwardChallan)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {PROCESS_TYPES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </CustomSelect>
            </FormControl>

            <DateInputField
              label="Challan Date"
              value={formData.challanDate}
              onChange={(val) => setFormData((prev) => ({ ...prev, challanDate: val }))}
              isRequired
              isDisabled={isViewMode}
              error={errors.challanDate}
              maxW="160px"
            />

            {isOutward && (
              <>
                <DateInputField
                  label="Expected Return Date"
                  value={formData.expectedReturnDate}
                  onChange={(val) => setFormData((prev) => ({ ...prev, expectedReturnDate: val }))}
                  isDisabled={isViewMode}
                  minDate={formData.challanDate}
                  maxW="160px"
                />

                <FormControl>
                  <CustomFormLabel>Expected Wastage %</CustomFormLabel>
                  <CustomInput
                    type="number"
                    value={formData.wastagePercent}
                    onChange={(e) => setFormData((prev) => ({ ...prev, wastagePercent: parseFloat(e.target.value) || 0 }))}
                    isReadOnly={isViewMode}
                    placeholder="0"
                    min={0}
                    max={100}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>
              </>
            )}

            <FormControl>
              <CustomFormLabel>Job Work Charges (₹)</CustomFormLabel>
              <CustomInput
                type="number"
                value={formData.jobWorkCharges}
                onChange={(e) => setFormData((prev) => ({ ...prev, jobWorkCharges: parseFloat(e.target.value) || 0 }))}
                isReadOnly={isViewMode}
                placeholder="0"
                min={0}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>

            <FormControl>
              <CustomFormLabel>Process Description</CustomFormLabel>
              <CustomInput
                placeholder="Enter process details"
                value={formData.processDescription}
                onChange={(e) => setFormData((prev) => ({ ...prev, processDescription: e.target.value }))}
                isReadOnly={isViewMode}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              />
            </FormControl>
            {id && (
              <CreatedInfoFields
                createdAt={formData.createdAt || challanData?.createdAt}
                createdBy={formData.createdBy || challanData?.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>

        {/* Loading indicator for items */}
        {loadingItems && (
          <Alert status="info" borderRadius="md" mt={2} py={2}>
            <AlertIcon />
            <Text fontSize="xs">Loading available items from Material Issue...</Text>
          </Alert>
        )}

        {/* Items Table Section */}
        <Box mt={4} w="100%">
          <SectionLayout>
            <Box w="100%">
              <HStack justify="space-between" mb={2} pb={2} borderBottom="1px solid" borderColor="gray.200">
                <Text fontWeight="medium" fontSize="sm">
                  {isOutward ? "Items to Send" : "Items Received"}
                  {isOutward && formData.jobCard && availableItems.length > 0 && (
                    <Badge ml={2} colorScheme="blue" fontSize="xs">
                      From Material Issue
                    </Badge>
                  )}
                </Text>
              {!isViewMode && isOutward && !formData.jobCard && (
                <CustomButton
                  size="xs"
                  onClick={addItem}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  <FiPlus style={{ marginRight: "4px" }} /> Add Item
                </CustomButton>
              )}
            </HStack>
            <TableContainer borderRadius="md" border="1px solid" borderColor="gray.200">
              <Table size="sm" variant="simple">
                <Thead bg="blue.50">
                  <Tr>
                    <Th fontSize="xs">Item</Th>
                    <Th fontSize="xs">Unit</Th>
                    {isOutward && formData.jobCard && (
                      <Th fontSize="xs" isNumeric>
                        <Tooltip label="Available quantity from Material Issue" fontSize="xs">
                          Available
                        </Tooltip>
                      </Th>
                    )}
                    <Th fontSize="xs" isNumeric>{isOutward ? "Send Qty" : "Sent Qty"}</Th>
                    {!isOutward && (
                      <>
                        <Th fontSize="xs" isNumeric>Received</Th>
                        <Th fontSize="xs" isNumeric>Good Qty</Th>
                        <Th fontSize="xs" isNumeric>Rejected</Th>
                        <Th fontSize="xs" isNumeric>Shortage</Th>
                      </>
                    )}
                    <Th fontSize="xs" isNumeric>Rate</Th>
                    <Th fontSize="xs" isNumeric>Amount</Th>
                    <Th fontSize="xs">Batch No.</Th>
                    {!isViewMode && isOutward && !formData.jobCard && <Th fontSize="xs">Action</Th>}
                  </Tr>
                </Thead>
                <Tbody>
                  {formData.items.length === 0 ? (
                    <Tr>
                      <Td colSpan={isOutward ? (formData.jobCard ? 7 : 6) : 10} textAlign="center" py={4}>
                        <Text color="gray.500" fontSize="xs">
                          {isOutward && !formData.jobCard
                            ? "No items added"
                            : isOutward && formData.jobCard
                              ? "No items available from Material Issue for this Job Card"
                              : "No items added"
                          }
                        </Text>
                      </Td>
                    </Tr>
                  ) : (
                    formData.items.map((item, index) => (
                      <Tr key={index}>
                        <Td>
                          {isViewMode || !isOutward || formData.jobCard ? (
                            <>
                              <Text fontWeight="medium" fontSize="xs">{item.itemName}</Text>
                              <Text fontSize="xs" color="gray.500">
                                {item.itemType}{item.specification ? ` - ${item.specification}` : ""}
                              </Text>
                            </>
                          ) : (
                            <CustomInput
                              value={item.itemName}
                              onChange={(e) => handleItemChange(index, "itemName", e.target.value)}
                              placeholder="Item name"
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                          )}
                        </Td>
                        <Td>
                          {isViewMode || formData.jobCard ? (
                            <Text fontSize="xs">{item.unit}</Text>
                          ) : isOutward ? (
                            <CustomSelect isLoading={dropdownsLoading}
                              value={item.unit}
                              onChange={(e) => handleItemChange(index, "unit", e.target.value)}
                              style={{ height: "1.5rem", fontSize: "0.75rem", minWidth: "80px" }}
                            >
                              {UNIT_OPTIONS.map((u) => (
                                <option key={u.value} value={u.value}>
                                  {u.label}
                                </option>
                              ))}
                            </CustomSelect>
                          ) : (
                            <Text fontSize="xs">{item.unit}</Text>
                          )}
                        </Td>
                        {/* Available Qty column - only for outward with job card */}
                        {isOutward && formData.jobCard && (
                          <Td isNumeric>
                            <Tooltip
                              label={`Available from Material Issue (Issued: ${item.availableQty + (item.sentQty || 0)} - Already Sent: ${item.sentQty || 0})`}
                              fontSize="xs"
                            >
                              <Badge colorScheme={item.availableQty > 0 ? "green" : "red"} fontSize="xs">
                                {item.availableQty || 0}
                              </Badge>
                            </Tooltip>
                          </Td>
                        )}
                        <Td isNumeric>
                          {isViewMode ? (
                            <Text fontSize="xs">{item.sentQty}</Text>
                          ) : isOutward ? (
                            <CustomInput
                              type="number"
                              w="70px"
                              value={item.sentQty}
                              max={item.availableQty || undefined}
                              onChange={(e) => handleItemChange(index, "sentQty", parseFloat(e.target.value) || 0)}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                          ) : (
                            <Text fontSize="xs">{item.sentQty}</Text>
                          )}
                        </Td>
                        {!isOutward && (
                          <>
                            <Td isNumeric>
                              {isViewMode ? (
                                <Text fontSize="xs">{item.receivedQty}</Text>
                              ) : (
                                <CustomInput
                                  type="number"
                                  w="70px"
                                  value={item.receivedQty}
                                  onChange={(e) => handleItemChange(index, "receivedQty", parseFloat(e.target.value) || 0)}
                                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                />
                              )}
                            </Td>
                            <Td isNumeric>
                              {isViewMode ? (
                                <Text fontSize="xs" color="green.500">{item.goodQty}</Text>
                              ) : (
                                <CustomInput
                                  type="number"
                                  w="70px"
                                  value={item.goodQty}
                                  onChange={(e) => handleItemChange(index, "goodQty", parseFloat(e.target.value) || 0)}
                                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                />
                              )}
                            </Td>
                            <Td isNumeric>
                              {isViewMode ? (
                                <Text fontSize="xs" color="red.500">{item.rejectedQty}</Text>
                              ) : (
                                <CustomInput
                                  type="number"
                                  w="70px"
                                  value={item.rejectedQty}
                                  onChange={(e) => handleItemChange(index, "rejectedQty", parseFloat(e.target.value) || 0)}
                                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                />
                              )}
                            </Td>
                            <Td isNumeric>
                              <Text fontSize="xs" color="orange.500">{item.shortageQty}</Text>
                            </Td>
                          </>
                        )}
                        <Td isNumeric>
                          {isViewMode ? (
                            <Text fontSize="xs">₹{(item.rate || 0).toLocaleString()}</Text>
                          ) : isOutward ? (
                            <CustomInput
                              type="number"
                              w="80px"
                              value={item.rate}
                              onChange={(e) => handleItemChange(index, "rate", parseFloat(e.target.value) || 0)}
                              placeholder="0"
                              min={0}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                          ) : (
                            <Text fontSize="xs">₹{(item.rate || 0).toLocaleString()}</Text>
                          )}
                        </Td>
                        <Td isNumeric fontSize="xs" fontWeight="medium">₹{(item.amount || 0).toLocaleString()}</Td>
                        <Td>
                          {isViewMode ? (
                            <Text fontSize="xs">{item.batchNumber || "-"}</Text>
                          ) : (
                            <CustomInput
                              w="80px"
                              value={item.batchNumber}
                              onChange={(e) => handleItemChange(index, "batchNumber", e.target.value)}
                              placeholder="Batch"
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            />
                          )}
                        </Td>
                        {!isViewMode && isOutward && !formData.jobCard && (
                          <Td>
                            <IconButton
                              size="xs"
                              icon={<FiTrash2 />}
                              colorScheme="red"
                              variant="ghost"
                              onClick={() => removeItem(index)}
                            />
                          </Td>
                        )}
                      </Tr>
                    ))
                  )}
                </Tbody>
              </Table>
            </TableContainer>
            {errors.items && (
              <Text color="red.500" fontSize="xs" mt={1}>{errors.items}</Text>
            )}
          </Box>
        </SectionLayout>
        </Box>

        {/* Remarks */}
        <SectionLayout>
          <FormControl w="100%">
            <CustomFormLabel>Remarks</CustomFormLabel>
            <Textarea
              value={formData.remarks}
              onChange={(e) => setFormData((prev) => ({ ...prev, remarks: e.target.value }))}
              placeholder="Enter any remarks..."
              rows={3}
              isReadOnly={isViewMode}
              fontSize="0.75rem"
              size="sm"
            />
          </FormControl>
        </SectionLayout>

        <ButtonsLayout>
          {isViewMode ? (
            <>
              <PrintButton template="jobWorkChallan" data={challanData} size="xs" />
              <CustomButton
                designType={3}
                onClick={() => onClose ? onClose() : navigate(isOutward ? "/admin/manufacturing/job-work-outward" : "/admin/manufacturing/job-work-inward")}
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
                designType={3}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <FiSave style={{ marginRight: "4px" }} /> Save Draft
              </CustomButton>
              <CustomButton
                onClick={() => handleSubmit(false)}
                isLoading={saving}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                <FiSend style={{ marginRight: "4px" }} /> {isOutward ? "Send to Vendor" : "Record Receipt"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate(isOutward ? "/admin/manufacturing/job-work-outward" : "/admin/manufacturing/job-work-inward")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          )}
        </ButtonsLayout>
      </FormLayout>

      {/* Add New Vendor Modal */}
      <CustomVendorModel
        isOpen={vendorModal.isOpen}
        onClose={vendorModal.onClose}
        onSuccess={handleNewVendorSuccess}
      />
    </>
  );
}
