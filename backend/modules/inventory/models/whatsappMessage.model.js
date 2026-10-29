const mongoose = require('mongoose');

/**
 * Every WhatsApp message the ERP sends to a supplier (RFQ, reminder, PO...), with its delivery status as
 * reported by Meta (sent → delivered → read, or failed). Also used for the monthly limit.
 */
const whatsappMessageSchema = new mongoose.Schema(
  {
    // Meta's message id (wamid...), set once Meta accepted the message
    messageId: { type: String, trim: true },
    to: { type: String, trim: true, required: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
    template: { type: String, trim: true, required: true },
    // What it was about
    docType: { type: String, enum: ['rfq', 'po'], required: true },
    docId: { type: mongoose.Schema.Types.ObjectId, required: true },
    supplierEntry: { type: mongoose.Schema.Types.ObjectId }, // RFQ supplier line
    purpose: { type: String, trim: true }, // invitation, reminder, deadline, withdrawn, order, revised, cancelled
    status: { type: String, enum: ['sending', 'sent', 'delivered', 'read', 'failed'], default: 'sending' },
    sentAt: { type: Date },
    deliveredAt: { type: Date },
    readAt: { type: Date },
    failedAt: { type: Date },
    error: { type: String, trim: true },
    errorCode: { type: Number },
    // An email was sent instead after the WhatsApp message failed
    fallbackEmailed: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

whatsappMessageSchema.index({ messageId: 1 }, { unique: true, partialFilterExpression: { messageId: { $type: 'string' } } });
whatsappMessageSchema.index({ createdAt: -1 });
whatsappMessageSchema.index({ docType: 1, docId: 1 });
whatsappMessageSchema.index({ to: 1, createdAt: -1 });

module.exports = mongoose.model('WhatsAppMessage', whatsappMessageSchema);
