const mongoose = require('mongoose');

/**
 * Outbox event: a side effect (e-mail, WhatsApp, a status write on another module's document) recorded INSIDE the
 * transaction of the business write that causes it, and carried out by the worker afterwards (core/utils/outbox.js).
 * The business write and the promise of the side effect commit together; a crash after the commit loses nothing,
 * a failed send is retried, and a rolled-back transaction leaves no event behind.
 */
const outboxEventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true, index: true },
    payload: { type: mongoose.Schema.Types.Mixed },
    status: { type: String, enum: ['pending', 'processing', 'done', 'failed'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    runAfter: { type: Date, default: Date.now },
    lockedAt: { type: Date },
    lastError: { type: String },
    doneAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

outboxEventSchema.index({ status: 1, runAfter: 1, createdAt: 1 });

module.exports = mongoose.model('OutboxEvent', outboxEventSchema);
