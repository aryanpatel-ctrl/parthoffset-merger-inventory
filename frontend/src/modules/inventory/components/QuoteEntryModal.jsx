/**
 * QuoteEntryModal Component
 * Modal for entering supplier quote details for an RFQ
 */
import useCompanyProfile from "../../../hooks/useCompanyProfile";
import { useState, useEffect, Fragment } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  FormControl,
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
  VStack,
  HStack,
  Divider,
  InputGroup,
  InputLeftAddon,
  Checkbox,
  Tooltip,
  Icon,
  Collapse,
} from "@chakra-ui/react";
import { FiAlertCircle } from "react-icons/fi";
import { FiSave, FiX } from "react-icons/fi";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import DateInputField from "../../../components/forms/DateInputField";
import { formatDateForInput, getTodayForInput } from "../../../utils/dateHelpers";
import { inStockWords } from "../../../shared/doc/format";
import { useQuery } from "@tanstack/react-query";
import { inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { calculateDocument } from "../utils/gstEngine";
import { companyStateOf, isInterStateSupplier } from "../utils/poCalc";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { defaultGst } from "../utils/gstEngine";
import { useFormDefaults } from "../../../hooks/useFormDefaults";

const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;

// RFQ line a quote line answers: by its rfqItemId, else its rfqItemIndex, else its position
const rfqLineIndex = (quoteItem, rfqItems, position) => {
  const id = idOf(quoteItem.rfqItemId);
  if (id) {
    const byId = rfqItems.findIndex((i) => i._id && String(i._id) === String(id));
    if (byId !== -1) return byId;
  }
  return quoteItem.rfqItemIndex ?? position;
};

export default function QuoteEntryModal({
  isOpen,
  onClose,
  supplier,
  rfqItems = [],
  onSave,
  saving = false,
  editingQuote = null, // Existing quote data for editing
  paymentTerms = "", // The RFQ's payment terms: every quote is on them (shown, not chosen)
}) {
  const { gstOptions, labelOf } = useInventoryEnums();
  // A line's days to deliver until the supplier says: the factory's usual (owner 2026-11-22: was a typed 7)
  const leadDays = useFormDefaults()?.leadDays ?? "";

  const isEditing = !!editingQuote;
  // Same GST options as the server (round_off_gst_values) and the supplier's state (IGST or CGST + SGST)
  const gstSettings = useQuery({ queryKey: ["inventory", "settings", "gst"], queryFn: () => inventorySettingsService.getGst(), staleTime: 60 * 1000, enabled: !!isOpen });
  // GST basis of the preview: an existing quotation's own (frozen when it was recorded: what the server re-prices it
  // on); a new one: the supplier's registration and state now. The server reads the place of supply from the GSTIN
  // first, so for a new quotation the figures are an estimate until it is saved
  const basis = editingQuote?.taxBasis?.at ? editingQuote.taxBasis : null;
  const gstEstimate = !basis;
  // Our GST state from the company master (owner 2026-11-21)
  const companyState = companyStateOf(useCompanyProfile());
  const roundOff = basis ? !!basis.roundOff : !!gstSettings.data?.data?.roundOff;
  const chargesGst = basis ? basis.chargesGst !== false : !["unregistered", "composition", "overseas"].includes(supplier?.gstRegistrationType);
  const isInterState = basis ? !!basis.isInterState : supplier?.gstRegistrationType === "sez" || (supplier?.gstRegistrationType !== "overseas" && isInterStateSupplier(supplier, {}, companyState));
  const priceQuote = (data) => calculateDocument({
    items: (data.items || []).map((item) => ({
      quantity: item.isAvailable === false ? 0 : item.quotedQty,
      rate: item.rate,
      // A supplier that may not charge GST (composition / unregistered / import) is saved with 0%
      gstPercent: chargesGst ? item.gstPercent : 0,
    })),
    freightCharges: data.freightCharges,
    packingCharges: data.packingCharges,
    otherCharges: data.otherCharges,
    isInterState,
    roundOff,
  });
  const [quoteData, setQuoteData] = useState({
    supplierRefNumber: "",
    quoteDate: getTodayForInput(),
    validUntil: "",
    deliveryTerms: "",
    freightCharges: 0,
    packingCharges: 0,
    otherCharges: 0,
    remarks: "",
    items: [],
  });

  const [errors, setErrors] = useState({});

  // Initialize items from RFQ items or existing quote when modal opens
  useEffect(() => {
    if (isOpen) {
      if (editingQuote) {
        // Pre-fill with existing quote data for editing
        setQuoteData({
          supplierRefNumber: editingQuote.supplierRefNumber || "",
          quoteDate: editingQuote.quoteDate ? formatDateForInput(editingQuote.quoteDate) : getTodayForInput(),
          validUntil: editingQuote.validUntil ? formatDateForInput(editingQuote.validUntil) : "",
          deliveryTerms: editingQuote.deliveryTerms || "",
          freightCharges: editingQuote.freightCharges || 0,
          packingCharges: editingQuote.packingCharges || 0,
          otherCharges: editingQuote.otherCharges || 0,
          remarks: editingQuote.remarks || "",
          items: (editingQuote.items || []).map((item, index) => {
            // Get requested specs from rfqItems if available
            const lineIndex = rfqLineIndex(item, rfqItems, index);
            const rfqItem = rfqItems[lineIndex] || {};
            return {
              rfqItemIndex: lineIndex,
              rfqItemId: idOf(item.rfqItemId) || rfqItem._id || null,
              itemName: item.itemName,
              itemType: item.itemType,
              requestedQty: item.requestedQty,
              quotedQty: item.quotedQty,
              unit: item.unit,
              stockUom: rfqItem.stockUom,
              conversionFactor: rfqItem.conversionFactor,
              rate: item.rate || 0,
              gstPercent: item.gstPercent ?? defaultGst(),
              amount: item.amount || 0,
              gstAmount: item.gstAmount || 0,
              totalAmount: item.totalAmount || 0,
              deliveryDays: item.deliveryDays || leadDays,
              isAvailable: item.isAvailable !== false,
              remarks: item.remarks || "",
              // Requested specs (from RFQ)
              requestedGsm: item.requestedGsm || rfqItem.requestedGsm || null,
              requestedSizeLength: item.requestedSizeLength || rfqItem.requestedSizeLength || "",
              requestedSizeWidth: item.requestedSizeWidth || rfqItem.requestedSizeWidth || "",
              // Alternate specs (supplier's offer)
              hasAlternateSpec: item.hasAlternateSpec || false,
              offeredGsm: item.offeredGsm || null,
              offeredSizeLength: item.offeredSizeLength || "",
              offeredSizeWidth: item.offeredSizeWidth || "",
              alternateSpecReason: item.alternateSpecReason || "",
            };
          }),
        });
      } else if (rfqItems.length > 0) {
        // New quote - initialize from RFQ items
        setQuoteData((prev) => ({
          ...prev,
          supplierRefNumber: "",
          quoteDate: getTodayForInput(),
          validUntil: "",
          deliveryTerms: "",
          freightCharges: 0,
          packingCharges: 0,
          otherCharges: 0,
          remarks: "",
          items: rfqItems.map((item, index) => ({
            rfqItemIndex: index,
            rfqItemId: item._id || null,
            itemName: item.itemName,
            itemType: item.itemType,
            requestedQty: item.quantity,
            quotedQty: item.quantity, // Default to requested qty
            unit: item.unit,
            stockUom: item.stockUom,
            conversionFactor: item.conversionFactor,
            rate: 0,
            gstPercent: defaultGst(), // the company's default GST (its setting)
            amount: 0,
            gstAmount: 0,
            totalAmount: 0,
            deliveryDays: leadDays, // the factory's usual days (setting stock.default_lead_days)
            isAvailable: true,
            remarks: "",
            // Requested specs (from RFQ)
            requestedGsm: item.requestedGsm || null,
            requestedSizeLength: item.requestedSizeLength || "",
            requestedSizeWidth: item.requestedSizeWidth || "",
            // Alternate specs (supplier's offer) - initially empty
            hasAlternateSpec: false,
            offeredGsm: null,
            offeredSizeLength: "",
            offeredSizeWidth: "",
            alternateSpecReason: "",
          })),
        }));
      }
    }
  }, [isOpen, rfqItems, editingQuote]);

  // Calculate item amounts when rate or qty changes
  const updateItemAmount = (index, field, value) => {
    setQuoteData((prev) => {
      const updatedItems = [...prev.items];
      updatedItems[index] = { ...updatedItems[index], [field]: value, ...(field === "rate" ? { rateFromSibling: false } : {}) };
      // The same item asked for several jobs (an RFQ of several MRs): its rate and GST go to its other lines not typed yet
      // (2026-11-26: the supplier quotes one paper once; the lines stay apart only for each job's pegging)
      if (field === "rate" || field === "gstPercent") {
        const me = updatedItems[index];
        updatedItems.forEach((it, i) => {
          if (i === index || it.itemName !== me.itemName || it.unit !== me.unit) return;
          if (field === "rate" && Number(it.rate) > 0 && it.rateFromSibling !== true) return;
          updatedItems[i] = { ...it, [field]: value, ...(field === "rate" ? { rateFromSibling: true } : {}) };
        });
      }

      // Line amounts: the whole quote through the GST engine (GST is rounded on the total and split over the lines)
      const money = priceQuote({ ...prev, items: updatedItems });
      return { ...prev, items: updatedItems.map((item, i) => ({ ...item, amount: money.items[i].taxableAmount, gstAmount: money.items[i].gstAmount, totalAmount: money.items[i].amount })) };
    });
  };

  // Grand total: the GST engine, as the server saves the quote (IGST for a supplier in another state)
  const calculateTotals = () => {
    const money = priceQuote(quoteData);
    return { subtotal: money.taxableAmount, totalGst: money.totalGstAmount, additionalCharges: money.chargesAmount, grandTotal: money.totalAmount, lines: money.items };
  };

  const validate = () => {
    const newErrors = {};

    if (!quoteData.quoteDate) newErrors.quoteDate = "Quote date is required";
    if (!quoteData.validUntil) newErrors.validUntil = "Validity date is required";

    // Per available line (same rules as the supplier's page and the server): quantity more than 0 and not more
    // than the RFQ asks for (less = partial supply), and a rate
    const rowErrors = {};
    quoteData.items.forEach((item, index) => {
      if (item.isAvailable === false) return;
      const qty = parseFloat(item.quotedQty);
      const requested = parseFloat(item.requestedQty);
      const rowError = {};
      if (!(qty > 0)) rowError.qty = "Required";
      else if (requested > 0 && qty > requested) rowError.qty = `Max ${requested} ${item.unit || ""}`.trim();
      if (!(parseFloat(item.rate) > 0)) rowError.rate = "Required";
      if (Object.keys(rowError).length) rowErrors[index] = rowError;
    });
    if (Object.keys(rowErrors).length) {
      newErrors.rows = rowErrors;
      newErrors.items = "Check the lines marked in red: quote qty (not more than requested) and rate are needed for every available item (set Available to No for items the supplier cannot supply).";
    }
    if (!quoteData.items.some((item) => item.isAvailable !== false)) newErrors.items = "At least one item must be available";

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSave = () => {
    if (!validate()) return;

    const totals = calculateTotals();

    onSave({
      supplier: supplier._id,
      supplierRefNumber: quoteData.supplierRefNumber,
      quoteDate: quoteData.quoteDate,
      validUntil: quoteData.validUntil,
      deliveryTerms: quoteData.deliveryTerms,
      freightCharges: parseFloat(quoteData.freightCharges) || 0,
      packingCharges: parseFloat(quoteData.packingCharges) || 0,
      otherCharges: parseFloat(quoteData.otherCharges) || 0,
      subtotal: totals.subtotal,
      totalGst: totals.totalGst,
      grandTotal: totals.grandTotal,
      remarks: quoteData.remarks,
      items: quoteData.items.map((item) => ({
        rfqItemIndex: item.rfqItemIndex,
        // RFQ line id (preferred by the backend over the index)
        rfqItemId: item.rfqItemId || null,
        itemType: item.itemType,
        itemName: item.itemName,
        requestedQty: item.requestedQty,
        quotedQty: parseFloat(item.quotedQty) || 0,
        unit: item.unit,
        rate: parseFloat(item.rate) || 0,
        gstPercent: Number.isFinite(parseFloat(item.gstPercent)) ? parseFloat(item.gstPercent) : defaultGst(),
        amount: item.amount,
        gstAmount: item.gstAmount,
        totalAmount: item.totalAmount,
        deliveryDays: parseInt(item.deliveryDays) || 7,
        isAvailable: item.isAvailable,
        remarks: item.remarks,
        // Requested specs
        requestedGsm: item.requestedGsm || null,
        requestedSizeLength: item.requestedSizeLength || "",
        requestedSizeWidth: item.requestedSizeWidth || "",
        // Alternate specs
        hasAlternateSpec: item.hasAlternateSpec || false,
        offeredGsm: item.hasAlternateSpec ? (parseFloat(item.offeredGsm) || null) : null,
        offeredSizeLength: item.hasAlternateSpec ? (item.offeredSizeLength || "") : "",
        offeredSizeWidth: item.hasAlternateSpec ? (item.offeredSizeWidth || "") : "",
        alternateSpecReason: item.hasAlternateSpec ? (item.alternateSpecReason || "") : "",
      })),
    });
  };

  const totals = calculateTotals();

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="6xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md" pb={2}>
          <HStack>
            <Text>{isEditing ? "Edit Quote from" : "Record Quote from"}</Text>
            <Badge colorScheme="blue" fontSize="sm">
              {supplier?.supplierName || "Supplier"}
            </Badge>
            {isEditing && editingQuote?.quoteNumber && (
              <Badge colorScheme="purple" fontSize="xs">
                {editingQuote.quoteNumber}
              </Badge>
            )}
          </HStack>
        </ModalHeader>
        <ModalCloseButton />

        <ModalBody>
          <VStack spacing={4} align="stretch">
            {/* Quote Header Info */}
            <SimpleGrid columns={{ base: 1, md: 4 }} spacing={3}>
              <FormControl>
                <CustomFormLabel>Supplier Ref. No.</CustomFormLabel>
                <CustomInput
                  placeholder="Supplier's quote number"
                  value={quoteData.supplierRefNumber}
                  onChange={(e) =>
                    setQuoteData((prev) => ({ ...prev, supplierRefNumber: e.target.value }))
                  }
                  style={{ height: "1.75rem", fontSize: "0.8rem" }}
                />
              </FormControl>

              <DateInputField
                label="Quote Date"
                value={quoteData.quoteDate}
                onChange={(val) => setQuoteData((prev) => ({ ...prev, quoteDate: val }))}
                isRequired
                error={errors.quoteDate}
              />

              <DateInputField
                label="Valid Until"
                value={quoteData.validUntil}
                onChange={(val) => setQuoteData((prev) => ({ ...prev, validUntil: val }))}
                isRequired
                minDate={quoteData.quoteDate}
                error={errors.validUntil}
              />

              <FormControl>
                <CustomFormLabel>Payment Terms</CustomFormLabel>
                <CustomInput
                  value={labelOf("paymentTerms", paymentTerms) || "Not set on the RFQ"}
                  isReadOnly
                  bg="gray.50"
                  title="Set on the RFQ; every supplier quotes on these terms"
                  style={{ height: "1.75rem", fontSize: "0.8rem" }}
                />
                <Text fontSize="10px" color="fg.muted" mt={0.5}>From the RFQ (not chosen per quote)</Text>
              </FormControl>
            </SimpleGrid>

            <Divider />

            {/* Items Table */}
            <Box>
              <Text fontWeight="medium" fontSize="sm" mb={2}>
                Quote Items
              </Text>
              {errors.items && (
                <Text color="red.500" fontSize="xs" mb={2}>
                  {errors.items}
                </Text>
              )}
              <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
                <Table size="sm" variant="simple">
                  <Thead bg="gray.50">
                    <Tr>
                      <Th fontSize="xs" py={1} minW="150px">Item</Th>
                      <Th fontSize="xs" py={1} isNumeric minW="80px">Req. Qty</Th>
                      <Th fontSize="xs" py={1} isNumeric minW="80px">Quote Qty</Th>
                      <Th fontSize="xs" py={1}>Unit</Th>
                      <Th fontSize="xs" py={1} isNumeric minW="100px">Rate (₹)</Th>
                      <Th fontSize="xs" py={1} minW="70px">GST %</Th>
                      <Th fontSize="xs" py={1} isNumeric minW="100px">Amount (₹)</Th>
                      <Th fontSize="xs" py={1} minW="80px">Lead Time</Th>
                      <Th fontSize="xs" py={1} minW="80px">Available</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {quoteData.items.map((item, index) => (
                      <Fragment key={index}>
                        <Tr bg={item.hasAlternateSpec ? "orange.50" : undefined}>
                          <Td py={1}>
                            <VStack align="start" spacing={0}>
                              <HStack spacing={1}>
                                <Text fontSize="xs" fontWeight="medium">{item.itemName}</Text>
                                {item.hasAlternateSpec && (
                                  <Tooltip label="Offering alternate specification" fontSize="xs">
                                    <Badge colorScheme="orange" fontSize="9px">ALT</Badge>
                                  </Tooltip>
                                )}
                              </HStack>
                              <Text fontSize="xs" color="gray.500">{item.itemType}</Text>
                              {/* Show requested specs for paper items */}
                              {item.itemType === "paper" && (item.requestedGsm || item.requestedSizeLength) && (
                                <Text fontSize="9px" color="blue.600">
                                  Req: {item.requestedGsm ? `${item.requestedGsm} GSM` : ""}
                                  {item.requestedSizeLength && item.requestedSizeWidth ? ` | ${item.requestedSizeLength}" x ${item.requestedSizeWidth}"` : ""}
                                </Text>
                              )}
                            </VStack>
                          </Td>
                          <Td py={1} isNumeric>
                            <Text fontSize="xs">{item.requestedQty}</Text>
                          </Td>
                          <Td py={1}>
                            <CustomInput
                              type="number"
                              value={item.quotedQty}
                              onChange={(e) => updateItemAmount(index, "quotedQty", e.target.value)}
                              min={0}
                              max={item.requestedQty || undefined}
                              isInvalid={!!errors.rows?.[index]?.qty || (parseFloat(item.requestedQty) > 0 && parseFloat(item.quotedQty) > parseFloat(item.requestedQty))}
                              style={{ height: "1.5rem", fontSize: "0.75rem", width: "70px" }}
                            />
                            {(errors.rows?.[index]?.qty || (parseFloat(item.requestedQty) > 0 && parseFloat(item.quotedQty) > parseFloat(item.requestedQty))) && (
                              <Text fontSize="10px" color="red.600" mt="2px">
                                {errors.rows?.[index]?.qty || `Max ${item.requestedQty} ${item.unit || ""}`}
                              </Text>
                            )}
                          </Td>
                          <Td py={1}>
                            <Text fontSize="xs">{item.unit}</Text>
                            {inStockWords({ ...item, quantity: item.quotedQty }) && <Text fontSize="10px" color="gray.500" whiteSpace="nowrap">{inStockWords({ ...item, quantity: item.quotedQty })}</Text>}
                          </Td>
                          <Td py={1}>
                            <CustomInput
                              type="number"
                              value={item.rate}
                              onChange={(e) => updateItemAmount(index, "rate", e.target.value)}
                              min={0}
                              step={0.01}
                              isInvalid={!!errors.rows?.[index]?.rate}
                              style={{ height: "1.5rem", fontSize: "0.75rem", width: "90px" }}
                            />
                            {errors.rows?.[index]?.rate && (
                              <Text fontSize="10px" color="red.600" mt="2px">{errors.rows[index].rate}</Text>
                            )}
                          </Td>
                          <Td py={1}>
                            <CustomSelect
                              value={item.gstPercent}
                              onChange={(e) => updateItemAmount(index, "gstPercent", e.target.value)}
                              style={{ height: "1.5rem", fontSize: "0.75rem", width: "65px" }}
                            >
                              {gstOptions(item.gstPercent).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                            </CustomSelect>
                          </Td>
                          <Td py={1} isNumeric>
                            <Text fontSize="xs" fontWeight="medium">
                              ₹{(totals.lines[index]?.amount ?? 0).toLocaleString()}
                            </Text>
                          </Td>
                          <Td py={1}>
                            <HStack spacing={1}>
                              <CustomInput
                                type="number"
                                value={item.deliveryDays}
                                onChange={(e) =>
                                  updateItemAmount(index, "deliveryDays", e.target.value)
                                }
                                min={1}
                                style={{ height: "1.5rem", fontSize: "0.75rem", width: "50px" }}
                              />
                              <Text fontSize="xs">days</Text>
                            </HStack>
                          </Td>
                          <Td py={1}>
                            <CustomSelect
                              value={item.isAvailable ? "yes" : "no"}
                              onChange={(e) =>
                                updateItemAmount(index, "isAvailable", e.target.value === "yes")
                              }
                              style={{ height: "1.5rem", fontSize: "0.75rem", width: "65px" }}
                            >
                              <option value="yes">Yes</option>
                              <option value="no">No</option>
                            </CustomSelect>
                          </Td>
                        </Tr>
                        {/* Alternate Specification Row - Only for paper items */}
                        {item.itemType === "paper" && (
                          <Tr key={`${index}-alt`} bg={item.hasAlternateSpec ? "orange.50" : "gray.25"}>
                            <Td colSpan={9} py={2} borderBottom="2px solid" borderColor="gray.200">
                              <Box pl={2}>
                                <HStack spacing={4} align="flex-start">
                                  <Checkbox
                                    size="sm"
                                    colorScheme="orange"
                                    isChecked={item.hasAlternateSpec}
                                    onChange={(e) => updateItemAmount(index, "hasAlternateSpec", e.target.checked)}
                                  >
                                    <Text fontSize="xs" fontWeight="medium">Offering Alternate Specification</Text>
                                  </Checkbox>

                                  <Collapse in={item.hasAlternateSpec} animateOpacity>
                                    <HStack spacing={3} flexWrap="wrap">
                                      <FormControl w="auto">
                                        <HStack spacing={1}>
                                          <Text fontSize="9px" color="gray.600">Offered GSM:</Text>
                                          <CustomInput
                                            type="number"
                                            value={item.offeredGsm || ""}
                                            onChange={(e) => updateItemAmount(index, "offeredGsm", e.target.value)}
                                            placeholder="GSM"
                                            style={{ height: "1.25rem", fontSize: "0.7rem", width: "60px" }}
                                          />
                                        </HStack>
                                      </FormControl>
                                      <FormControl w="auto">
                                        <HStack spacing={1}>
                                          <Text fontSize="9px" color="gray.600">Offered Size:</Text>
                                          <CustomInput
                                            value={item.offeredSizeLength || ""}
                                            onChange={(e) => updateItemAmount(index, "offeredSizeLength", e.target.value)}
                                            placeholder="L"
                                            style={{ height: "1.25rem", fontSize: "0.7rem", width: "45px" }}
                                          />
                                          <Text fontSize="9px">x</Text>
                                          <CustomInput
                                            value={item.offeredSizeWidth || ""}
                                            onChange={(e) => updateItemAmount(index, "offeredSizeWidth", e.target.value)}
                                            placeholder="W"
                                            style={{ height: "1.25rem", fontSize: "0.7rem", width: "45px" }}
                                          />
                                        </HStack>
                                      </FormControl>
                                      <FormControl w="auto" flex={1} minW="150px">
                                        <HStack spacing={1}>
                                          <Text fontSize="9px" color="gray.600">Reason:</Text>
                                          <CustomInput
                                            value={item.alternateSpecReason || ""}
                                            onChange={(e) => updateItemAmount(index, "alternateSpecReason", e.target.value)}
                                            placeholder="Why alternate spec?"
                                            style={{ height: "1.25rem", fontSize: "0.7rem", width: "100%" }}
                                          />
                                        </HStack>
                                      </FormControl>
                                    </HStack>
                                  </Collapse>
                                </HStack>
                              </Box>
                            </Td>
                          </Tr>
                        )}
                      </Fragment>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            </Box>

            <Divider />

            {/* Additional Charges & Totals */}
            <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
              <Box>
                <Text fontWeight="medium" fontSize="sm" mb={2}>
                  Additional Charges
                </Text>
                <SimpleGrid columns={3} spacing={2}>
                  <FormControl>
                    <CustomFormLabel>Freight (₹)</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={quoteData.freightCharges}
                      onChange={(e) =>
                        setQuoteData((prev) => ({ ...prev, freightCharges: e.target.value }))
                      }
                      min={0}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Packing (₹)</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={quoteData.packingCharges}
                      onChange={(e) =>
                        setQuoteData((prev) => ({ ...prev, packingCharges: e.target.value }))
                      }
                      min={0}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Other (₹)</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={quoteData.otherCharges}
                      onChange={(e) =>
                        setQuoteData((prev) => ({ ...prev, otherCharges: e.target.value }))
                      }
                      min={0}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  </FormControl>
                </SimpleGrid>

                <FormControl mt={2}>
                  <CustomFormLabel>Remarks</CustomFormLabel>
                  <CustomInput
                    placeholder="Any remarks about this quote..."
                    value={quoteData.remarks}
                    onChange={(e) =>
                      setQuoteData((prev) => ({ ...prev, remarks: e.target.value }))
                    }
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>
              </Box>

              <Box bg="gray.50" p={3} borderRadius="md">
                <Text fontWeight="medium" fontSize="sm" mb={2}>
                  Quote Summary
                </Text>
                <VStack spacing={1} align="stretch">
                  <HStack justify="space-between">
                    <Text fontSize="xs" color="gray.600">Subtotal:</Text>
                    <Text fontSize="xs">₹{totals.subtotal.toLocaleString()}</Text>
                  </HStack>
                  <HStack justify="space-between">
                    <Text fontSize="xs" color="gray.600" title={gstEstimate ? "From the supplier's registration and state now; the saved quotation is priced on its GSTIN and registration" : "On the GST basis the quotation was recorded with"}>
                      GST{gstEstimate ? " (estimate)" : ""}{!chargesGst ? " · supplier charges no GST" : isInterState ? " · IGST" : " · CGST + SGST"}:
                    </Text>
                    <Text fontSize="xs">₹{totals.totalGst.toLocaleString()}</Text>
                  </HStack>
                  <HStack justify="space-between">
                    <Text fontSize="xs" color="gray.600">Additional Charges:</Text>
                    <Text fontSize="xs">₹{totals.additionalCharges.toLocaleString()}</Text>
                  </HStack>
                  <Divider my={1} />
                  <HStack justify="space-between">
                    <Text fontSize="sm" fontWeight="bold">Grand Total:</Text>
                    <Text fontSize="sm" fontWeight="bold" color="green.600">
                      ₹{totals.grandTotal.toLocaleString()}
                    </Text>
                  </HStack>
                </VStack>
              </Box>
            </SimpleGrid>
          </VStack>
        </ModalBody>

        <ModalFooter pt={2} pb={3}>
          <HStack spacing={2}>
            <CustomButton
              onClick={handleSave}
              isLoading={saving}
              style={{ height: "1.75rem", fontSize: "0.8rem" }}
            >
              <FiSave style={{ marginRight: "4px" }} /> {isEditing ? "Update Quote" : "Save Quote"}
            </CustomButton>
            <CustomButton
              designType={3}
              onClick={onClose}
              style={{ height: "1.75rem", fontSize: "0.8rem" }}
            >
              <FiX style={{ marginRight: "4px" }} /> Cancel
            </CustomButton>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
