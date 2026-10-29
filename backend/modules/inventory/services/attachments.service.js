/**
 * Files attached to an MR, RFQ or PO (user decision 2026-10-24): drawings, specifications, the supplier's own
 * documents. Kept in core/utils/fileStorage (Cloudinary on the live system, the server disk otherwise); the document
 * holds the list. Not on a cancelled document (it is frozen). A file removed from one document is deleted from the
 * storage only when no other document still lists it (an amendment copies its document's list).
 */
const mongoose = require('mongoose');
const path = require('path');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const storage = require('../../../core/utils/fileStorage');
const { STATUS } = require('../../../core/config/constants');
const { poLabel } = require('./poLabel');

const MAX_FILE_MB = 10; // Cloudinary's free plan takes raw files up to 10 MB
const MAX_FILES = 20;
// Office / PDF / images, and the artwork formats a printing factory uses
const EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.cdr', '.ai', '.eps', '.psd', '.zip'];

// write: the rights that may add / remove files; writeAny (+ owner): with only the other write right, the files of
// one's own document only (review finding 2026-10-29: the MR create right let anyone change, and delete, the files
// of every MR)
const DOC_TYPES = {
  mr: { model: 'MaterialRequisition', label: (d) => d.requisitionNo, read: ['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read'], write: ['materialRequisition_update', 'materialRequisition_create'], writeAny: 'materialRequisition_update', owner: 'requestedBy' },
  rfq: { model: 'VendorRFQ', label: (d) => d.rfqNumber, read: ['vendorRFQ_read'], write: ['vendorRFQ_update'] },
  po: { model: 'PurchaseOrder', label: (d) => poLabel(d), read: ['purchaseOrder_read'], write: ['purchaseOrder_update'] },
};
const isCancelled = (doc) => doc.docstatus === 2 || ['cancelled'].includes(doc.mrStatus || doc.rfqStatus || doc.poStatus);

const typeOf = (docType) => {
  const type = DOC_TYPES[docType];
  if (!type) throw ApiError.notFound('Unknown document type');
  return type;
};
const load = async (docType, id) => {
  const type = typeOf(docType);
  const doc = await mongoose.model(type.model).findOne({ _id: id, status: { $ne: STATUS.DELETED } })
    .select('attachments docstatus mrStatus rfqStatus poStatus requisitionNo rfqNumber poNumber').lean();
  if (!doc) throw ApiError.notFound('Document not found');
  return { type, doc };
};
const view = (a) => ({ _id: a._id, fileName: a.fileName, mimeType: a.mimeType, size: a.size, uploadedBy: a.uploadedBy, uploadedAt: a.uploadedAt, provider: a.provider });

/** A user without the type's writeAny right changes files only on his own document (an MR he requested) */
const assertOwnDocument = async (docType, id, userId) => {
  const type = typeOf(docType);
  if (!type.owner) return;
  const doc = await mongoose.model(type.model).findOne({ _id: id, status: { $ne: STATUS.DELETED } })
    .select(`${type.owner} requisitionNo rfqNumber poNumber`).lean();
  if (!doc) throw ApiError.notFound('Document not found');
  if (String(doc[type.owner] || '') !== String(userId?._id || userId || '')) {
    throw ApiError.forbidden(`You can add or remove files only on your own ${docType.toUpperCase()}: ${type.label(doc) || 'this one'} was requested by someone else.`);
  }
};

/** The document's files, newest first (with who uploaded them) */
const list = async (docType, id) => {
  const type = typeOf(docType);
  const doc = await mongoose.model(type.model).findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('attachments')
    .populate('attachments.uploadedBy', 'name').lean();
  if (!doc) throw ApiError.notFound('Document not found');
  return [...(doc.attachments || [])].reverse().map(view);
};

/** Attach one uploaded file ({ originalname, mimetype, size, buffer }) */
const add = async (docType, id, file, userId) => {
  if (!file?.buffer?.length) throw ApiError.badRequest('Choose a file to attach.');
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!EXTENSIONS.includes(ext)) throw ApiError.badRequest(`"${file.originalname}" cannot be attached: use PDF, an image, Word / Excel, CSV, text, CorelDRAW / Illustrator / Photoshop / EPS, or ZIP.`);
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw ApiError.badRequest(`"${file.originalname}" is larger than ${MAX_FILE_MB} MB.`);
  const { type, doc } = await load(docType, id);
  if (isCancelled(doc)) throw ApiError.badRequest(`${type.label(doc) || 'This document'} is cancelled: files cannot be attached any more.`);
  if ((doc.attachments || []).length >= MAX_FILES) throw ApiError.badRequest(`At most ${MAX_FILES} files per document. Remove one first.`);
  const stored = await storage.put({ buffer: file.buffer, fileName: file.originalname }, `attachments/${docType}/${id}`);
  const entry = {
    _id: new mongoose.Types.ObjectId(), fileName: String(file.originalname).slice(0, 150), mimeType: file.mimetype, size: stored.size,
    provider: stored.provider, key: stored.key, uploadedBy: userId, uploadedAt: new Date(),
  };
  // Conditional: the document may have been cancelled / reached the limit meanwhile
  const res = await mongoose.model(type.model).updateOne(
    { _id: id, status: { $ne: STATUS.DELETED }, [`attachments.${MAX_FILES - 1}`]: { $exists: false } },
    { $push: { attachments: entry } }
  );
  if (!res.modifiedCount) {
    await storage.remove(stored);
    throw ApiError.conflict('The document changed in the meantime. Reload and try again.');
  }
  logger.info('File attached', { docType, id, fileName: entry.fileName, provider: entry.provider, userId });
  return list(docType, id);
};

/** Remove one file from the document (and from the storage when no other document lists it) */
const removeOne = async (docType, id, attachmentId, userId) => {
  const { type, doc } = await load(docType, id);
  if (isCancelled(doc)) throw ApiError.badRequest(`${type.label(doc) || 'This document'} is cancelled: its files stay as they are.`);
  const file = (doc.attachments || []).find((a) => String(a._id) === String(attachmentId));
  if (!file) throw ApiError.notFound('File not found');
  await mongoose.model(type.model).updateOne({ _id: id }, { $pull: { attachments: { _id: file._id } } });
  const stillUsed = (await Promise.all(Object.values(DOC_TYPES).map((t) => mongoose.model(t.model).countDocuments({ 'attachments.key': file.key })))).some((n) => n > 0);
  if (!stillUsed) await storage.remove(file);
  logger.info('File removed', { docType, id, fileName: file.fileName, userId });
  return list(docType, id);
};

/** Stream one file to the user */
const download = async (docType, id, attachmentId, res) => {
  const { doc } = await load(docType, id);
  const file = (doc.attachments || []).find((a) => String(a._id) === String(attachmentId));
  if (!file) throw ApiError.notFound('File not found');
  try {
    await storage.send(res, file);
  } catch (error) {
    if (error.statusCode === 404) throw ApiError.notFound(error.message);
    throw error;
  }
};

module.exports = { DOC_TYPES, MAX_FILE_MB, MAX_FILES, EXTENSIONS, list, add, removeOne, download, assertOwnDocument };
