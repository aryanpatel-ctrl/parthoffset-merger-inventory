/**
 * Header fields of a Purchase Order page (FieldGrid columns): the same fields, sections and order in read and
 * edit, so the page does not move when it switches. Read lists every field ("—" when empty, FieldGrid
 * emptyText); edit makes the fields the PO allows editable (usePoEditor flags) and keeps the others as text.
 */
import { Link, Select, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { formatDate } from "../../../../shared/doc";
import { getTodayForInput } from "../../../../utils/dateHelpers";
import { amendedFromOf, docUrlOf, viewUrlOf } from "../../utils/docLifecycle";
import { jobCardNoOf } from "./poForm";
import { poSourceOf } from "../../utils/poSource";
import PoSupplierSelect from "./PoSupplierSelect";

const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;

/**
 * @param {Object} o
 * @param {Object} o.po - the saved PO
 * @param {Object|null} o.editor - usePoEditor() while editing, else null
 * @param {Function} o.labelOf / o.options - useInventoryEnums
 * @param {Function} o.onAddSupplier - opens the new-supplier popup
 * @returns {{ header: Array<Array>, delivery: Array<Array>, notes: Array<Array>, charges: Array<Array> }}
 */
export function poFieldColumns({ po, editor, labelOf, options, onAddSupplier }) {
  const editing = !!editor?.form;
  const form = editor?.form || {};
  const flags = editor?.flags || {};
  const value = (field) => (editing ? form[field] : po[field]);
  // Edit: an input for a field the PO allows to change; read (and fixed fields): the saved value
  const can = (allowed = true) => editing && allowed;
  const fromRfqLocked = flags.fromQuote;
  // A PO made from a quotation (this RFQ's or an earlier one's) keeps the RFQ's payment terms; only a manual PO chooses them
  const termsLocked = flags.fromQuote || !!po.sourceQuote;

  const mr = po.materialRequisition && typeof po.materialRequisition === "object" ? po.materialRequisition : null;
  const source = poSourceOf(po);
  const amendedFrom = amendedFromOf(po, "po");
  const picked = editor?.jobCard?.pickedMr;
  const jobCardNo = picked?.jobCardNo || jobCardNoOf(mr?.jobCard);
  const mrId = idOf(po.materialRequisition);

  // Job Card: read-only once the PO has an MR or an RFQ; a direct PO may pick one (its MR's lines are loaded)
  const jobCardField = editor?.flags?.canPickJobCard && !picked
    ? {
      name: "jobCard", label: "Job Card No", type: "custom",
      render: () => (
        <CustomSelect
          placeholder={editor.jobCard.loading ? "Loading…" : editor.jobCard.list.length ? "Select Job Card" : "No Job Card with items to buy"}
          value={editor.jobCard.picked}
          onChange={(e) => e.target.value && editor.jobCard.pickJobCard(e.target.value)}
          isSearchable
          isLoading={editor.jobCard.loading}
        >
          {editor.jobCard.list.map((jc) => <option key={jc._id} value={jc._id}>{jc.jobCardNo}</option>)}
        </CustomSelect>
      ),
    }
    : { name: "jobCard", label: "Job Card No", editable: false, value: jobCardNo };
  // Several MRs on the Job Card picked: the MR to order against
  const mrField = editing && editor.jobCard.picked && !picked && editor.jobCard.mrs.length > 1
    ? {
      name: "materialRequisition", label: "Material Requisition", type: "custom",
      render: () => (
        <Select aria-label="Material Requisition" placeholder="Select MR" value="" onChange={(e) => e.target.value && editor.jobCard.pickMr(e.target.value)}>
          {editor.jobCard.mrs.map((m) => (
            <option key={m._id} value={m._id}>{m.requisitionNo || m.mrNumber}{m.requiredDate ? ` · needed ${formatDate(m.requiredDate)}` : ""}</option>
          ))}
        </Select>
      ),
    }
    : {
      name: "materialRequisition", label: "Material Requisition", editable: false,
      display: picked ? picked.requisitionNo : mr ? link(viewUrlOf("mr", mr._id), mr.requisitionNo || "Open") : mrId ? link(viewUrlOf("mr", mrId), "Open") : null,
    };

  // The supplier's name as the PO has it (its own copy, point-in-time rule 2026-10-24); the master only for an older PO
  const supplierName = po.supplierSnapshot?.name || po.supplierName || po.supplier?.supplierName || "";
  const signatoryOptions = (editor?.users || []).map((u) => ({ value: String(u._id), label: u.name }));
  const savedSignatory = idOf(po.authorizedSignatory);
  if (editing && form.authorizedSignatory && !signatoryOptions.some((o) => o.value === String(form.authorizedSignatory))) {
    signatoryOptions.unshift({ value: String(form.authorizedSignatory), label: idOf(form.authorizedSignatory) === savedSignatory ? nameOf(po.authorizedSignatory) || "Selected" : "Selected" });
  }

  // Options with the saved value kept (an older PO may hold a value no longer in the list, e.g. "Net 30 Days"),
  // so the select never shows another option than what will be saved
  const withCurrent = (path, current) => {
    const list = options(path);
    return current && !list.some((o) => o.value === current) ? [{ value: current, label: labelOf(path, current) }, ...list] : list;
  };

  const header = [
    [
      {
        name: "supplier", label: "Supplier", required: true, editable: can(!flags.supplierLocked), type: "custom",
        display: supplierName,
        render: () => <PoSupplierSelect editor={editor} value={idOf(form.supplier)} onAddNew={editor?.flags?.hasItemsLoaded ? onAddSupplier : undefined} />,
      },
      // Read-only on a PO from an RFQ (the quotation's supplier)
      { name: "supplierGstNo", label: "Supplier GSTIN", editable: can(!fromRfqLocked), value: value("supplierGstNo"), placeholder: "From the supplier" },
      { name: "supplierAddress", label: "Supplier address", editable: can(!fromRfqLocked), value: value("supplierAddress"), placeholder: "From the supplier" },
      { name: "contactPerson", label: "Contact person", editable: can(!fromRfqLocked), value: value("contactPerson"), placeholder: "Contact person name" },
      { name: "contactPhone", label: "Contact phone", editable: can(!fromRfqLocked), value: value("contactPhone"), placeholder: "Contact phone" },
    ],
    [
      {
        name: "expectedDeliveryDate", label: "Expected delivery", required: true, editable: can(), type: "date",
        value: form.expectedDeliveryDate, display: formatDate(po.expectedDeliveryDate), min: getTodayForInput(),
      },
      // The supplier's promise (from its confirmation), only once there is one
      { name: "confirmedDeliveryDate", label: "Promised by supplier", editable: false, hideEmpty: true, value: formatDate(po.confirmedDeliveryDate) },
      {
        name: "modeOfTransport", label: "Mode of transport", required: true, editable: can(), type: "select",
        value: form.modeOfTransport, display: labelOf("transportModes", po.modeOfTransport), placeholder: "Select mode", options: withCurrent("transportModes", form.modeOfTransport),
      },
      {
        name: "paymentTerms", label: "Payment terms", editable: can(!termsLocked), type: "select",
        value: form.paymentTerms, display: labelOf("paymentTerms", po.paymentTerms), options: withCurrent("paymentTerms", form.paymentTerms),
      },
      {
        name: "poValidity", label: "PO validity (days)", editable: can(), type: "number", min: 0,
        value: form.poValidity, display: po.poValidity ? `${po.poValidity} days` : "", placeholder: "30",
      },
      {
        name: "authorizedSignatory", label: "Authorized signatory", editable: can(), type: "select",
        value: form.authorizedSignatory ? String(form.authorizedSignatory) : "", display: nameOf(po.authorizedSignatory),
        placeholder: editor?.usersLoading ? "Loading…" : "Select signatory", options: signatoryOptions,
      },
    ],
    [
      jobCardField,
      mrField,
      // This RFQ, or an earlier RFQ whose quotation was reused (re-order / order increase), or how it was made without one
      {
        name: "linkedRfq", label: source.rfq ? "From RFQ" : "Source", editable: false,
        display: source.rfq ? (
          <span>
            {link(viewUrlOf("rfq", source.rfq.id), source.rfq.number || "Open")}
            {source.earlier && <Text as="span" fontSize="xs" color="fg.muted">{` (${source.note})`}</Text>}
          </span>
        ) : source.label || null,
      },
      { name: "sourceQuote", label: "Quotation", editable: false, value: po.sourceQuote?.quoteNumber },
      { name: "vendorReferenceNo", label: "Supplier's reference", editable: false, value: po.vendorReferenceNo },
      { name: "revision", label: "Revision", editable: false, value: po.revision ? `${po.revision}${po.revisionReason ? ` · ${po.revisionReason}` : ""}` : "" },
      { name: "amendedFrom", label: "Amended from", editable: false, hideEmpty: true, display: amendedFrom ? link(docUrlOf("po", amendedFrom.id), amendedFrom.number) : null },
      { name: "approvalReason", label: "Needs approval because", editable: false, hideEmpty: true, value: po.poStatus === "pending_approval" ? po.approvalReason : "" },
    ],
  ];
  const delivery = [[
    { name: "deliveryAddress", label: "Delivery address", editable: can(), value: value("deliveryAddress"), placeholder: "Where the goods are delivered", fullWidth: true },
  ]];
  const notes = [[
    { name: "termsAndConditions", label: "Terms and conditions", editable: can(), type: "textarea", value: value("termsAndConditions"), placeholder: "Terms and conditions" },
    { name: "specialInstructions", label: "Special instructions", editable: can(), type: "textarea", value: value("specialInstructions"), placeholder: "Special instructions for the supplier" },
    { name: "remarks", label: "Remarks", editable: can(), type: "textarea", value: value("remarks"), placeholder: "Additional notes" },
  ]];
  // Final amounts, added after GST (₹)
  const money = (v) => (Number(v) ? `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "");
  const charges = [
    [{ name: "freightCharges", label: "Freight (₹)", editable: can(), type: "number", min: 0, value: form.freightCharges ?? 0, display: money(po.freightCharges) }],
    [{ name: "packingCharges", label: "Packing (₹)", editable: can(), type: "number", min: 0, value: form.packingCharges ?? 0, display: money(po.packingCharges) }],
    [{ name: "otherCharges", label: "Other (₹)", editable: can(), type: "number", min: 0, value: form.otherCharges ?? 0, display: money(po.otherCharges) }],
  ];
  return { header, delivery, notes, charges };
}

export default poFieldColumns;
