/**
 * "Add New Supplier" popup used by Vendor RFQ, Purchase Order and Ink & Chemical.
 * It is the Master > Supplier form itself (same fields, automatic supplier code, duplicate checks);
 * the old separate copy of the form was removed so the two can never differ again.
 *
 * Props: isOpen, onClose, onSuccess(createdSupplier), initialValues (e.g. { itemTypes: ["paper"] })
 */
export { default } from "../../../modules/master/pages/Supplier/SupplierFormModal";
