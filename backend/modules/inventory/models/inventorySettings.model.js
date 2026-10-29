const mongoose = require('mongoose');
const auditPlugin = require("../../../utils/auditPlugin");

/**
 * Inventory Settings Schema
 * Stores configuration settings for the inventory module
 */
const inventorySettingsSchema = new mongoose.Schema(
  {
    // Setting key (unique identifier)
    settingKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Setting value (flexible - can be string, number, boolean, object)
    settingValue: {
      type: mongoose.Schema.Types.Mixed,
    },

    // Category for grouping
    category: {
      type: String,
      enum: ['approval', 'notification', 'numbering', 'stock', 'general'],
      required: true,
    },

    // Description
    description: {
      type: String,
      trim: true,
    },

    // Data type hint for frontend
    valueType: {
      type: String,
      enum: ['string', 'number', 'boolean', 'object', 'array'],
      default: 'string',
    },

    // Is this editable by users?
    isEditable: {
      type: Boolean,
      default: true,
    },

    // Soft delete pattern: 0=inactive, 1=active, 2=deleted
    status: {
      type: Number,
      required: true,
      default: 1,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

// Index
inventorySettingsSchema.index({ category: 1, status: 1 });

// Static method to get setting by key
inventorySettingsSchema.statics.getSetting = async function (key, defaultValue = null) {
  const setting = await this.findOne({ settingKey: key, status: 1 });
  return setting ? setting.settingValue : defaultValue;
};

// Static method to set a setting
inventorySettingsSchema.statics.setSetting = async function (key, value, userId = null) {
  return this.findOneAndUpdate(
    { settingKey: key },
    {
      settingValue: value,
      ...(userId && { updatedBy: userId }),
    },
    { new: true }
  );
};

// Default settings to seed
inventorySettingsSchema.statics.defaultSettings = [
  {
    settingKey: 'po_approval_threshold',
    settingValue: 50000,
    category: 'approval',
    description: 'PO amount above this requires approval (INR)',
    valueType: 'number',
  },
  {
    settingKey: 'mr_auto_approve',
    settingValue: false,
    category: 'approval',
    description: 'Auto-approve material requisitions',
    valueType: 'boolean',
  },
  {
    settingKey: 'mr_advance_purchase_purpose_required',
    settingValue: true,
    category: 'approval',
    description: 'An MR without a Job Card or Sales Order (advance purchase) must say why: price increase, bulk discount, safety stock, long lead time or other',
    valueType: 'boolean',
  },
  {
    settingKey: 'substitute_signoff_required',
    settingValue: false,
    category: 'approval',
    description: 'A substitute material (other GSM / brand) accepted on an MR must be signed off by production (permission materialRequisition_substitute_signoff) before an RFQ or PO can use that line',
    valueType: 'boolean',
  },
  {
    settingKey: 'debit_note_recovered_charges_gst_percent',
    settingValue: 0,
    category: 'general',
    description: 'GST % on freight / unloading recovered from the supplier on a debit note for rejected goods (0 = not creditable, the usual case)',
    valueType: 'number',
  },
  {
    settingKey: 'gst_rates',
    settingValue: [0, 0.25, 3, 5, 12, 18, 28, 40],
    category: 'general',
    description: 'GST % allowed on purchase documents (PO, quotations, rate contracts); any other rate is refused',
    valueType: 'array',
  },
  {
    settingKey: 'reorder_mr_auto_approve',
    settingValue: false,
    category: 'approval',
    description: 'Urgent re-order MR (goods rejected at QC, settled by debit note) is approved at once; off (default) = it goes to Review like any MR',
    valueType: 'boolean',
  },
  {
    settingKey: 'reorder_price_tolerance_percent',
    settingValue: 5,
    category: 'approval',
    description: 'A PO for a re-order MR needs approval when a line costs more than the rejected PO rate by more than this (%)',
    valueType: 'number',
  },
  {
    settingKey: 'quote_revision_price_tolerance_percent',
    settingValue: 5,
    category: 'approval',
    description: 'A PO from a quotation revised after the award needs approval when a line rate rose by more than this (%) over the awarded rate',
    valueType: 'number',
  },
  {
    settingKey: 'quotation_review_required',
    settingValue: true,
    category: 'approval',
    description: 'The supplier of an RFQ is selected in Quotation Review (comparative statement) by a reviewer, who also sends the award for PO; off: the buyer selects on the RFQ',
    valueType: 'boolean',
  },
  {
    settingKey: 'qr_allow_self_review',
    settingValue: false,
    category: 'approval',
    description: 'Not used any more (2026-10-25): reviewing a quotation you sent is a role right, "Review own quotation" (quotationReview_approveOwn)',
    valueType: 'boolean',
  },
  {
    settingKey: 'qc_allow_receiver',
    settingValue: false,
    category: 'approval',
    description: 'Not used any more (2026-10-25): passing the QC of goods you received is a role right, "QC own receipt" (grn_qcOwn)',
    valueType: 'boolean',
  },
  {
    settingKey: 'gate_entry_required',
    settingValue: false,
    category: 'stock',
    description: 'Every GRN must be made from a gate entry (#29)',
    valueType: 'boolean',
  },
  {
    settingKey: 'gst_input_credit_available',
    settingValue: true,
    category: 'stock',
    description: 'GST on purchases is claimed back (input tax credit). Off: GST is part of the landed cost and the stock value (#11, #57)',
    valueType: 'boolean',
  },
  {
    settingKey: 'include_po_charges_in_valuation',
    settingValue: true,
    category: 'stock',
    description: 'Freight / packing / other charges of the PO are spread over its lines and included in the stock value at receipt (#57)',
    valueType: 'boolean',
  },
  {
    settingKey: 'stock_posting_locked_before',
    settingValue: '',
    category: 'stock',
    description: 'Stock postings dated before this date (YYYY-MM-DD) are refused unless the user may back-date stock (#39)',
    valueType: 'string',
  },
  {
    settingKey: 'default_quarantine_location',
    settingValue: '',
    category: 'stock',
    description: 'Location (bin) where rejected goods are kept until returned or scrapped; created as "Quarantine" when empty',
    valueType: 'string',
  },
  {
    settingKey: 'over_receipt_tolerance_percent',
    settingValue: 0,
    category: 'stock',
    description: 'How much more than the PO quantity a GRN may receive on a line (%), e.g. 5 = up to 105% (ERPNext "Over Receipt Allowance"). 0 = nothing above the order',
    valueType: 'number',
  },
  {
    settingKey: 'round_off_gst_values',
    settingValue: false,
    category: 'general',
    description: 'Round each GST total (CGST, SGST, IGST) to whole rupees on POs, quotes, returns and debit notes (CGST Act s.170; same as ERPNext "Round Off GST Values")',
    valueType: 'boolean',
  },
  {
    settingKey: 'low_stock_alert_enabled',
    settingValue: true,
    category: 'notification',
    description: 'Enable low stock alerts',
    valueType: 'boolean',
  },
  {
    settingKey: 'low_stock_alert_threshold_percent',
    settingValue: 20,
    category: 'notification',
    description: 'Alert when stock falls below this % of min level',
    valueType: 'number',
  },
  {
    settingKey: 'mr_number_prefix',
    settingValue: 'MR',
    category: 'numbering',
    description: 'Prefix for Material Requisition numbers',
    valueType: 'string',
  },
  {
    settingKey: 'po_number_prefix',
    settingValue: 'PO',
    category: 'numbering',
    description: 'Prefix for Purchase Order numbers',
    valueType: 'string',
  },
  {
    settingKey: 'grn_number_prefix',
    settingValue: 'GRN',
    category: 'numbering',
    description: 'Prefix for GRN numbers',
    valueType: 'string',
  },
  {
    settingKey: 'issue_number_prefix',
    settingValue: 'ISS',
    category: 'numbering',
    description: 'Prefix for Material Issue numbers',
    valueType: 'string',
  },
  {
    settingKey: 'challan_outward_prefix',
    settingValue: 'JW-OUT',
    category: 'numbering',
    description: 'Prefix for Job Work Outward Challan',
    valueType: 'string',
  },
  {
    settingKey: 'challan_inward_prefix',
    settingValue: 'JW-IN',
    category: 'numbering',
    description: 'Prefix for Job Work Inward Challan',
    valueType: 'string',
  },
  {
    settingKey: 'default_warehouse',
    settingValue: 'Main Store',
    category: 'stock',
    description: 'Default warehouse for new stock entries',
    valueType: 'string',
  },
  {
    settingKey: 'require_batch_number',
    settingValue: false,
    category: 'stock',
    description: 'Require batch number for all items',
    valueType: 'boolean',
  },
];

inventorySettingsSchema.plugin(auditPlugin, { modelName: 'InventorySettings' });

const InventorySettings = mongoose.model('InventorySettings', inventorySettingsSchema);

module.exports = InventorySettings;
