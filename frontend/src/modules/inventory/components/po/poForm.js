import { defaultGst } from "../../utils/gstEngine";
/**
 * Purchase Order editing on its document page (pages/PurchaseOrderDoc.jsx): the saved PO as form values, the
 * checks before saving and the payload for purchaseOrderService.update. Pure (no React); the same rules as the
 * classic create form (pages/PurchaseOrderForm.jsx, fieldMap / validateForm / transformData), so a PO saves the
 * same way whichever screen edited it. The server checks everything again (purchaseOrder.service update()).
 */
import { transformFormData } from "../../../../hooks/useFormData";

/** A new line of a direct PO (no MR, no RFQ) */
/** A new line: its GST % starts at the company's default (the item's own, once chosen) */
export const newLine = () => ({ ...EMPTY_LINE, taxPercent: defaultGst() });
export const EMPTY_LINE = {
  itemType: "",
  item: "", // Paper / InkAndChemical id
  itemName: "",
  specification: "",
  hsnCode: "",
  quantity: "",
  unit: "Pcs",
  unitPrice: "",
  discount: 0,
  taxPercent: "", // the item's GST or the company's default (newLine)
  deliverySchedule: [],
};

// Raw PO -> form values (the create form's fieldMap): ids for references, the line's rate / GST / discount as
// unitPrice / taxPercent / discount; every other field of a line (_id, receivedQty, sources ...) is kept as it is
const FIELD_MAP = {
  supplier: { type: "id" },
  // Straight to a tooling vendor instead of our store, and what it counts there as
  deliverToVendor: { type: "id" },
  deliverToKind: { default: "" },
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
    default: [],
    itemMap: {
      item: { type: "id" },
      itemType: { default: "" },
      itemName: { default: "" },
      specification: { default: "" },
      hsnCode: { default: "" },
      quantity: { default: "" },
      deliverySchedule: { default: [] },
      // The line's own delivery date (report 2026-12-01 item 18): empty takes the PO's
      deliveryDate: { type: "date" },
      rateContract: { type: "id" },
      rateContractLineId: { default: null },
      receivedQty: { type: "number", default: 0 },
      shortClosedQty: { type: "number", default: 0 },
      unit: { default: "Pcs" },
      unitPrice: { transform: (val, item) => val || item?.rate || "" },
      discount: { transform: (val, item) => val ?? item?.discountPercent ?? 0 },
      // 0% GST stays 0% (only a missing value becomes 18)
      taxPercent: {
        transform: (val, item) => {
          const v = val ?? item?.gstPercent;
          return v === undefined || v === null || v === "" ? 18 : v;
        },
      },
      mrItemIndex: { transform: (val) => (val === undefined ? null : val) },
      mrItemId: { transform: (val) => (val ? String(val._id || val) : null) },
      quotedQty: { transform: (val) => (val === undefined ? null : val) },
    },
  },
};

// Only what the page edits (the rest of the PO is shown from the document itself); __v goes back with the save
const FORM_FIELDS = [
  "supplier", "materialRequisition", "linkedRfq", "authorizedSignatory", "expectedDeliveryDate", "paymentTerms",
  "deliveryAddress", "deliverToVendor", "deliverToKind", "modeOfTransport", "supplierGstNo", "supplierAddress", "contactPerson", "contactPhone",
  "specialInstructions", "termsAndConditions", "poValidity", "remarks", "freightCharges", "packingCharges",
  "otherCharges", "discountPercent", "items", "__v",
];

/** The saved PO as form values */
export const poToForm = (po) => {
  const all = transformFormData(po || {}, FIELD_MAP);
  return Object.fromEntries(FORM_FIELDS.filter((k) => k in all).map((k) => [k, all[k]]));
};

/** "Maplitho - 70 GSM - 23×36 - Mill" (the create form's paper label) */
export const paperDisplayName = (paper) => {
  const parts = [];
  if (paper.quality) parts.push(paper.quality);
  if (paper.gsm) parts.push(`${paper.gsm} GSM`);
  if (paper.sizeWidth && paper.sizeLength) parts.push(`${paper.sizeWidth}×${paper.sizeLength}`);
  if (paper.mill) parts.push(paper.mill);
  return parts.join(" - ") || paper._id;
};

/** "Material - Quality - (CODE)" (the create form's ink / chemical label) */
export const inkDisplayName = (item) => {
  const parts = [];
  if (item.materialName) parts.push(item.materialName);
  if (item.materialQuality) parts.push(item.materialQuality);
  if (item.itemCode) parts.push(`(${item.itemCode})`);
  return parts.join(" - ") || item._id;
};

/** A line after picking a paper / ink from the master: name, spec, unit and the master's purchase rate */
export const withMasterItem = (line, record) => {
  if (!record) return line;
  if (line.itemType === "paper") {
    return {
      ...line,
      item: record._id,
      itemName: paperDisplayName(record),
      specification: `${record.mill || ""} ${record.quality || ""}`.trim(),
      // Owner 2026-11-21: the unit its rate is for, else its stock unit (the item master's), never a typed one
      unit: record.purchaseRateUom || record.stockUom || "",
      unitPrice: record.purchaseRate || "",
    };
  }
  if (line.itemType === "ink") {
    return {
      ...line,
      item: record._id,
      itemName: inkDisplayName(record),
      specification: record.materialQuality || "",
      unit: record.purchaseUnit || record.purchaseRateUom || record.unitSymbol || record.stockUom || "",
      unitPrice: record.purchaseRate || "",
    };
  }
  return line;
};

/** Another item type on a line: the item fields are cleared (quantity and price stay) */
export const withItemType = (line, itemType) => ({ ...line, itemType, item: "", itemName: "", specification: "" });

/** Supplier master -> the PO's supplier fields (GSTIN, address, contact), as the create form fills them */
export const supplierDetailsOf = (supplier) => ({
  supplierGstNo: supplier?.gstNo || supplier?.gstNumber || "",
  supplierAddress: supplier?.officeAddress || supplier?.address || supplier?.factoryAddress || "",
  contactPerson: supplier?.concernPersonName || supplier?.mailingName || "",
  contactPhone: supplier?.concernPersonPhoneNo || supplier?.phoneNo || "",
});

/** Received + closed short: a revised line cannot go below it (the server also counts goods in open GRNs) */
export const floorOf = (line) => (Number(line?.receivedQty) || 0) + (Number(line?.shortClosedQty) || 0);

/**
 * Checks before saving (validateForm of the create form, plus the quotation cap the server applies to a PO from
 * an RFQ). Errors: { field: text, items?: text, rows?: { [index]: { field: text } } }.
 * @param {Object} form
 * @param {{ fromQuote?: boolean }} ctx
 */
export const validatePo = (form, { fromQuote = false } = {}) => {
  const errors = {};
  if (!form.supplier) errors.supplier = "Supplier is required";
  if (!form.expectedDeliveryDate) errors.expectedDeliveryDate = "Expected delivery date is required";
  // Mode of transport is needed to send, not to save a draft (user rule 2026-10-23: checked when Send to supplier is
  // clicked; PurchaseOrderDoc sendProblemsOf and the server's submit check it)

  const items = form.items || [];
  if (!items.length) {
    errors.items = "At least one item is required";
    return errors;
  }
  const rows = {};
  items.forEach((item, i) => {
    const e = {};
    if (!item.itemType) e.itemType = "Type is required";
    if (!String(item.itemName || "").trim()) e.itemName = "Item is required";
    if (!item.quantity || parseFloat(item.quantity) <= 0) e.quantity = "Qty must be more than 0";
    else if (fromQuote && Number(item.quotedQty) > 0 && parseFloat(item.quantity) > Number(item.quotedQty) + 1e-9) {
      e.quantity = `the supplier quoted ${item.quotedQty} ${item.unit || ""}`.trim() + "; the PO cannot order more";
    }
    if (!String(item.unit || "").trim()) e.unit = "Unit is required";
    if (!item.unitPrice && !item.rate) e.unitPrice = "Rate is required";
    else if ((parseFloat(item.unitPrice) || parseFloat(item.rate) || 0) < 0) e.unitPrice = "Rate cannot be negative";
    if (Object.keys(e).length) rows[i] = e;
  });
  if (Object.keys(rows).length) {
    errors.rows = rows;
    const first = Number(Object.keys(rows)[0]);
    const firstError = Object.values(rows[first])[0];
    const more = Object.keys(rows).length - 1;
    errors.items = `Row ${first + 1}: ${firstError}${more > 0 ? ` (and ${more} more row${more === 1 ? "" : "s"})` : ""}.`;
  }
  return errors;
};

/** Form -> purchaseOrderService.update payload (transformData of the create form); amounts are the server's */
export const poPayload = (form) => {
  const items = (form.items || [])
    .filter((item) => item.itemName && item.quantity && (item.unitPrice || item.rate))
    .map((item) => ({
      ...item,
      item: item.item && item.item !== "" ? item.item : null,
      itemModel: item.itemType === "paper" ? "Paper" : item.itemType === "ink" ? "InkAndChemical" : null,
      rate: parseFloat(item.unitPrice) || parseFloat(item.rate) || 0,
      // 0% GST is a valid rate; only an empty value becomes 18%
      gstPercent: Number.isFinite(parseFloat(item.taxPercent)) ? parseFloat(item.taxPercent) : (Number.isFinite(parseFloat(item.gstPercent)) ? parseFloat(item.gstPercent) : 18),
      discountPercent: parseFloat(item.discount) || 0,
      mrItemIndex: Number.isInteger(item.mrItemIndex) ? item.mrItemIndex : null,
      mrItemId: item.mrItemId ? String(item.mrItemId._id || item.mrItemId) : null,
      // No rate contract is "none", never an empty id (the form fills a missing one with "")
      rateContract: item.rateContract ? String(item.rateContract._id || item.rateContract) : null,
      rateContractLineId: item.rateContractLineId ? String(item.rateContractLineId) : null,
    }));
  return {
    ...form,
    items,
    deliverToVendor: form.deliverToVendor || null,
    deliverToKind: form.deliverToKind || null,
    // A cleared validity is "not set", never ""
    poValidity: form.poValidity === "" || form.poValidity === null || form.poValidity === undefined ? null : Number(form.poValidity),
    // No signatory chosen is "none", never an empty id
    authorizedSignatory: form.authorizedSignatory || null,
    freightCharges: parseFloat(form.freightCharges) || 0,
    packingCharges: parseFloat(form.packingCharges) || 0,
    otherCharges: parseFloat(form.otherCharges) || 0,
  };
};

/** An MR line prefilled by the server (purchaseOrderService.prefillFromMr) as a form line */
export const lineFromPrefill = (line) => ({
  ...EMPTY_LINE,
  mrItemIndex: line.mrItemIndex,
  mrItemId: line.mrItemId || null,
  item: line.item || "",
  itemType: line.itemType || "",
  itemName: line.itemName || "",
  specification: line.specification || "",
  hsnCode: line.hsnCode || "",
  quantity: line.quantity,
  mrOriginalQty: line.mrQty,
  mrPendingQty: line.quantity,
  unit: line.unit,
  conversionFactor: line.conversionFactor,
  unitPrice: line.rate != null ? line.rate : "",
  lastPurchase: line.lastPurchase || null,
});

/** Job Card number of an MR's populated jobCard (JobCardGenerate -> JobSheetPreparation -> string) */
export const jobCardNoOf = (jobCard) => {
  if (!jobCard || typeof jobCard !== "object") return "";
  if (typeof jobCard.jobCardNo === "object" && jobCard.jobCardNo?.jobCardNo) return jobCard.jobCardNo.jobCardNo;
  if (typeof jobCard.jobCardNo === "string" && jobCard.jobCardNo.length < 30) return jobCard.jobCardNo;
  return "";
};
