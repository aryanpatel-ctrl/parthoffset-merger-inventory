/**
 * Header fields of a Purchase Order page (FieldGrid columns): the same fields, sections and order in read and
 * edit, so the page does not move when it switches. Read lists every field ("—" when empty, FieldGrid
 * emptyText); edit makes the fields the PO allows editable (usePoEditor flags) and keeps the others as text.
 */
import { Link, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { formatDate } from "../../../../shared/doc";
import { getTodayForInput } from "../../../../utils/dateHelpers";
import { amendedFromOf, docUrlOf, viewUrlOf } from "../../utils/docLifecycle";
import PoSupplierSelect from "./PoSupplierSelect";
import PoDeliverTo from "./PoDeliverTo";
import { vendorStockLabel } from "../../../../shared/vendorStock";

const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");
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
  // A PO made from a quotation (this RFQ's or an earlier one's) keeps the RFQ's payment terms; only a manual PO chooses them
  const termsLocked = flags.fromQuote || !!po.sourceQuote;

  const mr = po.materialRequisition && typeof po.materialRequisition === "object" ? po.materialRequisition : null;
  const amendedFrom = amendedFromOf(po, "po");
  const picked = editor?.mrPick?.pickedMr;
  const mrId = idOf(po.materialRequisition);

  // Material Requisition: read-only once the PO has an MR or an RFQ; a direct PO may pick an approved MR (its lines are loaded)
  const mrField = editor?.flags?.canPickMr && !picked
    ? {
      name: "materialRequisition", label: "Material Requisition", type: "custom",
      render: () => (
        <CustomSelect
          placeholder={editor.mrPick.loading ? "Loading…" : editor.mrPick.list.length ? "Select MR" : "No MR with items to buy"}
          value=""
          onChange={(e) => e.target.value && editor.mrPick.pickMr(e.target.value)}
          isSearchable
          isLoading={editor.mrPick.loading}
        >
          {editor.mrPick.list.map((m) => (
            <option key={m._id} value={m._id}>{m.requisitionNo || m.mrNumber}{m.requiredDate ? ` · needed ${formatDate(m.requiredDate)}` : ""}</option>
          ))}
        </CustomSelect>
      ),
    }
    : {
      name: "materialRequisition", label: "Material Requisition", editable: false,
      display: picked ? picked.requisitionNo : mr ? link(viewUrlOf("mr", mr._id), mr.requisitionNo || "Open") : mrId ? link(viewUrlOf("mr", mrId), "Open") : null,
    };

  // The supplier's name as the PO has it (its own copy, point-in-time rule 2026-10-24); the master only for an older PO
  const supplierName = po.supplierSnapshot?.name || po.supplierName || po.supplier?.supplierName || "";

  // Options with the saved value kept (an older PO may hold a value no longer in the list, e.g. "Net 30 Days"),
  // so the select never shows another option than what will be saved
  const termWords = (code) => {
    const t = options("paymentTerms").find((o) => o.value === code);
    const name = labelOf("paymentTerms", code);
    // The template's name with its schedule, as the PO's print and email: "Net 30 days (100% 30 days after invoice date)"
    return t?.scheduleWords ? `${name} (${t.scheduleWords})` : name;
  };
  const withCurrent = (path, current) => {
    const list = options(path);
    return current && !list.some((o) => o.value === current) ? [{ value: current, label: labelOf(path, current) }, ...list] : list;
  };

  // Only what a PO's reader needs (owner 2026-11-16: "remove many things"): the supplier, when and how it comes, the
  // payment terms; the rest shows only when it has something (the supplier's promise, a revision, the supplier's
  // reference, the PO it was amended from, why it needs approval). The supplier's GSTIN / address / contact come from
  // the supplier (kept on the PO and its print), the MR, RFQ and Quotation Review are linked in the head; while editing
  // a PO made by hand, its MR can still be picked
  const header = [
    [
      {
        name: "supplier", label: "Supplier", required: true, editable: can(!flags.supplierLocked), type: "custom",
        display: supplierName,
        render: () => <PoSupplierSelect editor={editor} value={idOf(form.supplier)} onAddNew={editor?.flags?.hasItemsLoaded ? onAddSupplier : undefined} />,
      },
      {
        name: "expectedDeliveryDate", label: "Expected delivery", required: true, editable: can(), type: "date",
        value: form.expectedDeliveryDate, display: formatDate(po.expectedDeliveryDate), min: getTodayForInput(),
      },
      {
        name: "deliverToVendor", label: "Deliver to", editable: can(), type: "custom",
        display: po.deliverToVendor ? `${po.deliverToVendor.supplierName} (${vendorStockLabel(po.deliverToKind)})` : "Our store",
        render: () => <PoDeliverTo vendor={idOf(form.deliverToVendor)} kind={form.deliverToKind} saved={po.deliverToVendor} onChange={(v) => editor.setForm((prev) => ({ ...prev, ...v }))} />,
      },
      // The supplier's promise (from its confirmation), only once there is one
      { name: "confirmedDeliveryDate", label: "Promised by supplier", editable: false, hideEmpty: true, value: formatDate(po.confirmedDeliveryDate) },
      editing && mrField.type === "custom" ? mrField : null,
    ].filter(Boolean),
    [
      {
        name: "modeOfTransport", label: "Mode of transport", required: true, editable: can(), type: "select",
        value: form.modeOfTransport, display: labelOf("transportModes", po.modeOfTransport), placeholder: "Select mode", options: withCurrent("transportModes", form.modeOfTransport),
      },
      {
        name: "paymentTerms", label: "Payment Terms Template", editable: can(!termsLocked), type: "select",
        // With its credit days or advance when its name does not say them (Master › Payment Terms)
        value: form.paymentTerms, display: termWords(po.paymentTerms), options: withCurrent("paymentTerms", form.paymentTerms).map((o) => ({ ...o, label: termWords(o.value) })),
      },
      { name: "vendorReferenceNo", label: "Supplier's reference", editable: false, hideEmpty: true, value: po.vendorReferenceNo },
      { name: "revision", label: "Revision", editable: false, hideEmpty: true, value: po.revision ? `${po.revision}${po.revisionReason ? ` · ${po.revisionReason}` : ""}` : "" },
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
