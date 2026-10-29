const express = require('express');
const multer = require('multer');
const router = express.Router();

const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validateParams } = require('../../../core/middlewares/validate.middleware');
const { Joi } = require('../../../validators');
const attachments = require('../services/attachments.service');

// ============================================
// FILES ATTACHED TO AN MR / RFQ / PO (user decision 2026-10-24)
// Base path: /admin/inventory/attachments/:docType/:id   (docType: mr | rfq | po)
// ============================================

const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid document id' });
const docParams = Joi.object({ docType: Joi.string().valid(...Object.keys(attachments.DOC_TYPES)).required(), id: objectId });
const fileParams = docParams.keys({ attachmentId: objectId });
const allow = (kind) => (req, res, next) => {
  const type = attachments.DOC_TYPES[req.params.docType];
  if (!type) return next(ApiError.notFound('Unknown document type'));
  return checkPermission(type[kind])(req, res, next);
};
/**
 * Adding / removing files of an MR: the update right for any MR; the create right only for one's own MR (its
 * requester). Review finding 2026-10-29: the create right let anyone change, and delete, the files of every MR.
 * The update right is read as every route reads it (checkPermission: the team's Admin roles pass too).
 */
const ownUnlessWriteAny = (req, res, next) => {
  const type = attachments.DOC_TYPES[req.params.docType];
  if (!type?.writeAny) return next();
  return checkPermission(type.writeAny)(req, res, (err) => {
    if (!err) return next();
    if (err.statusCode !== 403) return next(err);
    return attachments.assertOwnDocument(req.params.docType, req.params.id, req.user).then(() => next(), next);
  });
};
// One file per request, kept in memory until it is stored (Cloudinary / disk)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: attachments.MAX_FILE_MB * 1024 * 1024, files: 1 } });
const oneFile = (req, res, next) => upload.single('file')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return next(ApiError.badRequest(`The file is larger than ${attachments.MAX_FILE_MB} MB.`));
  return next(ApiError.badRequest(err.message || 'The file could not be uploaded'));
});

router.get('/:docType/:id', validateParams(docParams), allow('read'), asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Attachments', await attachments.list(req.params.docType, req.params.id)));
}));
router.post('/:docType/:id', validateParams(docParams), allow('write'), ownUnlessWriteAny, oneFile, asyncHandler(async (req, res) => {
  const files = await attachments.add(req.params.docType, req.params.id, req.file, req.user._id);
  res.json(ApiResponse.success(`${req.file?.originalname || 'The file'} attached`, files));
}));
router.get('/:docType/:id/:attachmentId/download', validateParams(fileParams), allow('read'), asyncHandler(async (req, res) => {
  await attachments.download(req.params.docType, req.params.id, req.params.attachmentId, res);
}));
router.delete('/:docType/:id/:attachmentId', validateParams(fileParams), allow('write'), ownUnlessWriteAny, asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('File removed', await attachments.removeOne(req.params.docType, req.params.id, req.params.attachmentId, req.user._id)));
}));

module.exports = router;
